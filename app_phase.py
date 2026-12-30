#!/usr/bin/env python3
"""
第二阶段扩展API服务
集成自适应推荐引擎、学习分析和复习调度功能
"""

from flask import Flask, g, has_request_context, jsonify, request, make_response, send_from_directory
from flask_cors import CORS
from flask_sqlalchemy import SQLAlchemy
from datetime import datetime, time as clock_time, timedelta, timezone
import os
import sys
import unicodedata
import re
import json
import math
import random
import sqlite3
import time
import rate_limit
import review_round
import same_words
from log_privacy import HideGuestIds, hide_guest_ids
from api_errors import INTERNAL_ERROR_MESSAGE, error_summary as _error_summary, internal_error as _internal_error
import hashlib
import threading
from collections import Counter
from sqlalchemy import and_, case, event as db_event, func, not_, or_, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import aliased
from werkzeug.exceptions import HTTPException

# 导入自适应引擎
try:
    from adaptive_engine import AdaptiveRecommendationEngine, SpacedRepetitionAlgorithm
except ImportError:
    print("⚠️  自适应引擎模块未找到，将使用简化版本")
    AdaptiveRecommendationEngine = None
    SpacedRepetitionAlgorithm = None

# 导入认证模块
try:
    from auth import AuthManager, require_auth
except ImportError:
    print("⚠️  认证模块未找到，将禁用认证功能")
    AuthManager = None
    require_auth = lambda f: f  # 空装饰器

# 导入数据隔离模块
try:
    from user_data_isolation import (
        require_authentication, 
        check_data_ownership,
        get_current_user_from_request,
        get_guest_id,
        user_id_param_allowed,
        GUEST_ID_PATTERN,
        block_deleted_user,
        unblock_deleted_user,
        is_deleted_user,
        AuthBackendUnavailable,
    )
except ImportError:
    class AuthBackendUnavailable(Exception):  # 模块缺失时不会被抛出，只为下面的错误处理有名字可挂
        pass
    print("⚠️  数据隔离模块未找到，将使用基础功能")
    require_authentication = lambda allow_url_param=True, reject_stale_token=False: lambda f: f
    check_data_ownership = lambda: lambda f: f
    get_current_user_from_request = lambda: (None, False)
    get_guest_id = lambda: None
    user_id_param_allowed = lambda: True
    GUEST_ID_PATTERN = re.compile(r'(?!)')  # 认不了访客，也就删不了
    block_deleted_user = unblock_deleted_user = lambda _guest_id: None
    is_deleted_user = lambda _guest_id: False

# 导入易混淆词API模块
try:
    from confusable_api import question_version, register_confusable_apis
except ImportError:
    print("⚠️  易混淆词API模块未找到")
    register_confusable_apis = None

app = Flask(__name__)
# 没被接口接住的异常由 Flask 记日志，里面有请求网址和 SQL 参数：访客编号不写进去
app.logger.addFilter(HideGuestIds())
# 跨域白名单。原来是 CORS(app, supports_credentials=True)：来源默认 '*'，带凭证时 flask-cors 会把任何来源原样
# 回写为允许，等于任何网站都能带凭证调本站接口。现在只列确切来源：
# - 网页版经 Next 的 rewrites 代理到后端，是同源请求，本来就用不到 CORS；
# - React Native App 是原生网络请求，不受浏览器跨域规则约束，也用不到；
# - Capacitor 版 App（已存档，分支 feat/mobile-app）的页面来源是 capacitor://localhost / https://localhost，
#   重新启用它时经 CORS_EXTRA_ORIGINS 加上，本地调试要跨域时同样用它（逗号分隔），生产环境不要设置。
# max_age 让预检结果缓存一天。
CORS_ORIGINS = ['https://learnchinese.kzwbelieve.top'] + [
    o.strip() for o in os.environ.get('CORS_EXTRA_ORIGINS', '').split(',') if o.strip()
]
CORS(  # pyrefly: ignore
    app,
    supports_credentials=True,
    resources={r"/*": {"origins": CORS_ORIGINS}},
    max_age=86400,
)


@app.errorhandler(AuthBackendUnavailable)
def _auth_backend_unavailable(_e):
    # 带着登录凭证、但认证库暂时查不了：回 503 让客户端稍后重试，
    # 不当成未登录（那样会按访客身份读写，App 还会把用户退出登录）
    return jsonify({
        'success': False,
        'error': 'The server is busy. Please try again in a moment.',
        'code': 'AUTH_UNAVAILABLE'
    }), 503


@app.after_request
def _never_cache_answers(response):
    """接口的响应不许缓存。访客的网址现在都一样（/api/…/me/…，/word/<id> 也因人而异：里面有学过哪些字）：浏览器、中间的
    代理要是留着上一个人的，下一个访客会看到，删掉数据以后也还看得见。发音音频自己写了长缓存，不动"""
    if 'Cache-Control' not in response.headers:
        response.headers['Cache-Control'] = 'private, no-store'
    return response


# 配置Session
app.config['SECRET_KEY'] = os.environ.get('SECRET_KEY', 'dev-secret-key-change-in-production')
app.config['SESSION_COOKIE_HTTPONLY'] = True
app.config['SESSION_COOKIE_SAMESITE'] = 'Lax'

# 配置数据库（WORDS_DB_PATH 环境变量可覆盖，供测试/部署使用）
basedir = os.path.abspath(os.path.dirname(__file__))
_db_path = os.environ.get('WORDS_DB_PATH', os.path.join(basedir, 'words_extended.db'))
app.config['SQLALCHEMY_DATABASE_URI'] = 'sqlite:///' + _db_path
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
db = SQLAlchemy(app)


class UserDeleted(Exception):
    """这个访客或账号在请求处理到一半时被删掉了：这次写入作废"""


def _refuse_deleted_user(*_args):
    """验过身份以后、写库以前，这个人可能刚好删掉了自己的数据或账号（另一个请求）。拿到写锁再看一次，不把删掉的人又写回来：
    删除是先记下不认他、再等写锁删，所以晚于删除拿到锁的写入在这里一定看得到"""
    if has_request_context() and (is_deleted_user(g.get('guest_user_id')) or is_deleted_user(g.get('session_user_id'))):
        raise UserDeleted()


# ORM 的写入在 flush 以后持有写锁；直接执行 SQL 的在提交前已经持有
db_event.listen(db.session, 'after_flush', _refuse_deleted_user)
db_event.listen(db.session, 'before_commit', _refuse_deleted_user)

# 数据库模型定义
class Word(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    pinyin = db.Column(db.String(80), nullable=False)
    definition = db.Column(db.String(200), nullable=False)
    # 整词发音的地址（/api/audio/<指纹>.mp3）；字、搭配、例句的 audio 列同此。音频文件见 AUDIO_DIR
    audio = db.Column(db.String(200))
    # 新 HSK 四级、三级词的加权词频排名和档位（高频/中频/低频，论文 5.3.1），见 data/hsk4_frequency_tiers.csv、
    # data/hsk*_frequency_tiers.csv；hsk_level 是它在哪一级的词表里（1 到 6），学习者选了等级后只推荐这一级的新词。
    # 不在两张词表里的词（一二级易混淆词、论文词库里的低等级词）都为空
    freq_rank = db.Column(db.Integer)
    freq_tier = db.Column(db.String(10))
    hsk_level = db.Column(db.Integer)
    # 五级及以上的词才有，JSON：tier（use 会用／know 认得）、tone 语体、use 用法、unlike 和学过的哪个词不同、
    # gloss 看词选意思的短释义、near 不能同题的词；没有的不带（scripts/import_hsk4_batches.py 的 upper_notes）
    notes = db.Column(db.Text)

class ExerciseItem(db.Model):
    """每个词自己的练习题，随素材导入（scripts/import_hsk4_batches.py、import_hsk12.py）。

    干扰项是出题时一道道挑的（同类、形近、义近），远优于从词库随机抽词拼凑出来的选项。
    """
    __tablename__ = 'exercise_item'
    __table_args__ = (
        db.UniqueConstraint('source_deck', 'source_slide', 'question_type', 'stem',
                            name='uq_exercise_item_source'),
    )
    id = db.Column(db.Integer, primary_key=True)
    word_id = db.Column(db.Integer, db.ForeignKey('word.id'), nullable=False, index=True)
    question_type = db.Column(db.String(20), nullable=False)
    stem = db.Column(db.Text, nullable=False)
    options_json = db.Column(db.Text)          # JSON 数组；填词题为空
    correct_answer = db.Column(db.String(100), nullable=False)
    source_deck = db.Column(db.String(100), nullable=False)
    source_slide = db.Column(db.Integer)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    # 只在五级及以上的词的复习里出的两种：sentence 没见过的句子里选词（collocation）、typed 打出整个词（fill_word）；平常的题为空。
    # 按词取题的地方都只要为空的（plain_items），这两种只由 upper_items 取。detail 是整句、英文、录音等，JSON
    face = db.Column(db.String(10))
    detail = db.Column(db.Text)


class Example(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    sentence = db.Column(db.String(200), nullable=False)
    pinyin = db.Column(db.String(200), nullable=False)
    translation = db.Column(db.String(200), nullable=False)
    audio = db.Column(db.String(200), nullable=False)
    word_id = db.Column(db.Integer, db.ForeignKey('word.id'), nullable=False)

class Collocation(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    collocation = db.Column(db.String(200), nullable=False)
    translation = db.Column(db.String(200), nullable=False)
    audio = db.Column(db.String(200), nullable=False)
    word_id = db.Column(db.Integer, db.ForeignKey('word.id'), nullable=False)

class Character(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    character = db.Column(db.String(10), nullable=False)
    pinyin = db.Column(db.String(80), nullable=False)
    definition = db.Column(db.String(200), nullable=False)
    audio = db.Column(db.String(200), nullable=False)
    word_id = db.Column(db.Integer, db.ForeignKey('word.id'), nullable=False)
    # 五级及以上：低级没教过这个字，或教的是别的意思。学过这个字也要看单字页（见 known_characters）；别的词为空
    new_sense = db.Column(db.Boolean)

class UserProfile(db.Model):
    __tablename__ = 'user_profile'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.String(50), unique=True, nullable=False)
    username = db.Column(db.String(100))
    language_level = db.Column(db.String(20))
    native_language = db.Column(db.String(50))  # 2026-12-23 起不再问；以前的账号留着填过的
    # 持久化学习状态（跨设备恢复）
    current_word_id = db.Column(db.Integer)
    current_word = db.Column(db.String(50))
    current_module = db.Column(db.String(30))
    current_vks_level = db.Column(db.String(5))
    # 当前这一轮是照哪条推荐在学：随学习位置一起跨设备同步，换设备续学时
    # 学习会话仍能绑定到这条推荐（推荐效果按绑定算）
    current_recommendation_id = db.Column(db.Integer)
    # 学习者选的等级（1 到 6），没选过为空，按 4。推荐新词、首页进度只看这一级
    hsk_level = db.Column(db.Integer)
    # 学习位置最后一次保存的时间（不带时区的 UTC）。两台设备比谁的位置新就看它；不能用 updated_at：
    # 改等级、用户名等档案里的别的字段也会刷新 updated_at，服务器上旧的位置就被当成新的，盖掉本机更新的进度
    learning_state_updated_at = db.Column(db.DateTime)
    # 这个学习位置是哪个页面（或哪次打开的 App）发来的、是它的第几次保存：同一个来源的保存按顺序号判断先后（见 save_learning_state）
    learning_state_client = db.Column(db.String(64))
    learning_state_seq = db.Column(db.Integer)
    # 学习位置的版本号（空算 0）：每写入一次取「原值 + 1」和「当前时刻的微秒数」中较大的，同一个档案里严格递增，
    # 档案删掉重建（访客并进账号后又用回这个访客）后也不会和以前的相同。客户端保存时带上本机位置依据的版本号
    # （baseVersion），等于库里的说明是在库里这一份之后的操作（见 save_learning_state）
    learning_state_version = db.Column(db.BigInteger)
    # 库里这份位置的操作时刻（服务器时钟，不带时区的 UTC），每写入一次严格往后走：不同来源互相没见过时，按它判断谁先谁后。
    # 客户端按服务器时钟校正后报上来（见 save_learning_state）；旧行为空，用 learning_state_updated_at
    learning_state_action_at = db.Column(db.DateTime)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

class LearningStateSource(db.Model):
    """学习位置的每个来源（一个页面、一次打开的 App）已经判过的最大顺序号。判过的保存（写入了，或判输了）重放时
    不再判一次：服务器每次按收到时间推算，重放时推算出的可能不同，来源交替以后旧保存还可能又写进去（见 save_learning_state）"""
    __tablename__ = 'learning_state_source'
    user_id = db.Column(db.String(50), primary_key=True)
    client_id = db.Column(db.String(64), primary_key=True)
    max_seq = db.Column(db.BigInteger, nullable=False)
    seen_at = db.Column(db.DateTime, nullable=False)


class LearningSession(db.Model):
    __tablename__ = 'learning_session'
    id = db.Column(db.Integer, primary_key=True)
    session_id = db.Column(db.String(100), unique=True, nullable=False)
    user_id = db.Column(db.String(50), nullable=False)
    word_id = db.Column(db.Integer, db.ForeignKey('word.id'), nullable=False)
    session_type = db.Column(db.String(20), nullable=False)
    module_type = db.Column(db.String(30), nullable=False)
    initial_level = db.Column(db.String(1))
    start_time = db.Column(db.DateTime, nullable=False)
    end_time = db.Column(db.DateTime)
    duration_seconds = db.Column(db.Integer)
    active_time_seconds = db.Column(db.Integer)
    completed = db.Column(db.Boolean, default=False)
    interrupted = db.Column(db.Boolean, default=False)
    device_type = db.Column(db.String(20), default='web')
    # 照哪条推荐开始学的（adaptive_recommendation.id）；推荐效果按它算，见
    # score_recommendation_from_session
    recommendation_id = db.Column(db.Integer)
    # 以前的节前日程快照（这节没让进度变化时恢复成它）。12-20 起日程完全由作答历史推出（planned_review），两列不再读写，留着兼容旧库
    prior_next_review = db.Column(db.DateTime)
    prior_review_count = db.Column(db.Integer)
    # 混合复习：取这一轮时的服务器时间（/round 的 startedAt），没带的（练习页、旧版 App）为空。
    # 看这一轮开始以后，这个词有没有先在别的设备上复习完（见 review_state）
    round_started_at = db.Column(db.DateTime)
    # 这一节里判不了分、没入库的题（出题以后题目改过），JSON：{题号: [题型, 作答时间, 时差]}（见 review_state）
    unjudged = db.Column(db.Text)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

class ExerciseRecord(db.Model):
    __tablename__ = 'exercise_record'
    id = db.Column(db.Integer, primary_key=True)
    session_id = db.Column(db.String(100), nullable=False)
    question_id = db.Column(db.String(50), nullable=False)
    question_type = db.Column(db.String(20), nullable=False)
    question_content = db.Column(db.Text)
    user_answer = db.Column(db.String(500))
    correct_answer = db.Column(db.String(500))
    is_correct = db.Column(db.Boolean, nullable=False)
    confidence_level = db.Column(db.Integer)
    question_start_time = db.Column(db.DateTime, nullable=False)
    question_end_time = db.Column(db.DateTime)
    response_time_seconds = db.Column(db.Float)
    hesitation_count = db.Column(db.Integer, default=0)
    attempt_count = db.Column(db.Integer, default=1)
    is_first_attempt = db.Column(db.Boolean, default=True)
    feedback_shown = db.Column(db.Boolean, default=False)
    feedback_view_time_seconds = db.Column(db.Float)
    # 前端给每次作答起的编号，重传沿用同一个：服务器存好了、响应却丢了时，重传不再多记一条
    attempt_id = db.Column(db.String(64))
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    # 学习者答完这道题的时间（服务器时钟，见 answered_at_value）：补传、乱序到达的作答按它排先后、算到期。
    # 客户端没报发送时间（旧版网页、旧版 App）时为空，按 created_at（服务器收到的时间）
    answered_at = db.Column(db.DateTime)
    # 作答时学习者当地和 UTC 差几分钟（getTimezoneOffset()：UTC 减本地，北京是 -480）：下次复习按当地的日期排
    # （见 review_due_at）。旧版客户端没报时为空，按整天数排
    tz_offset = db.Column(db.Integer)
    # 答的是只在复习里出的哪一种（ExerciseItem.face），平常的题为空；打整词时点没点过「给第一个字」
    face = db.Column(db.String(10))
    hint_used = db.Column(db.Boolean)

class ExtraExerciseRecord(db.Model):
    """混合复习里两种新题（听音选词 listen、看词选意思 meaning）的作答。单独一张表：复习次数、掌握度、排期、看板
    都从 exercise_record 推出，新题不算在里面，混在一起就得处处筛掉。按会话归属：访客注册时会话转给账号，它跟着走"""
    __tablename__ = 'extra_exercise_record'
    id = db.Column(db.Integer, primary_key=True)
    session_id = db.Column(db.String(100), nullable=False)
    word_id = db.Column(db.Integer, db.ForeignKey('word.id'), nullable=False)
    question_type = db.Column(db.String(10), nullable=False)
    options = db.Column(db.Text, nullable=False)  # JSON 数组：当时四个选项的文字，按显示的顺序
    selected = db.Column(db.String(200), nullable=False)
    is_correct = db.Column(db.Boolean, nullable=False)
    is_retry = db.Column(db.Boolean, nullable=False, default=False)  # 答错后这一轮末尾再考的
    time_spent_seconds = db.Column(db.Float)
    # 以下几列同 exercise_record
    attempt_id = db.Column(db.String(64))
    answered_at = db.Column(db.DateTime)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow)
    tz_offset = db.Column(db.Integer)
    # 出题时素材文件（data/review_questions.json）的版本
    material_version = db.Column(db.String(40))

class UserProgress(db.Model):
    __tablename__ = 'user_progress'
    __table_args__ = (
        db.UniqueConstraint('user_id', 'word_id', name='uq_user_progress_user_word'),
    )
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.String(50), nullable=False)
    word_id = db.Column(db.Integer, db.ForeignKey('word.id'), nullable=False)
    mastery_level = db.Column(db.Float, default=0.0)
    confidence_score = db.Column(db.Float, default=0.0)
    difficulty_rating = db.Column(db.Float)
    total_study_time_seconds = db.Column(db.Integer, default=0)
    total_sessions = db.Column(db.Integer, default=0)
    total_attempts = db.Column(db.Integer, default=0)
    correct_attempts = db.Column(db.Integer, default=0)
    character_study_count = db.Column(db.Integer, default=0)
    word_study_count = db.Column(db.Integer, default=0)
    collocation_study_count = db.Column(db.Integer, default=0)
    sentence_study_count = db.Column(db.Integer, default=0)
    definition_attempts = db.Column(db.Integer, default=0)
    definition_correct = db.Column(db.Integer, default=0)
    collocation_attempts = db.Column(db.Integer, default=0)
    collocation_correct = db.Column(db.Integer, default=0)
    fill_word_attempts = db.Column(db.Integer, default=0)
    fill_word_correct = db.Column(db.Integer, default=0)
    first_studied = db.Column(db.DateTime)
    last_studied = db.Column(db.DateTime)
    next_review_suggested = db.Column(db.DateTime)
    review_count = db.Column(db.Integer, default=0)
    consecutive_correct = db.Column(db.Integer, default=0)
    consecutive_incorrect = db.Column(db.Integer, default=0)
    learning_efficiency = db.Column(db.Float)
    retention_rate = db.Column(db.Float)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

class AdaptiveRecommendation(db.Model):
    __tablename__ = 'adaptive_recommendation'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.String(50), nullable=False)
    recommendation_type = db.Column(db.String(30), nullable=False)
    target_word_id = db.Column(db.Integer, db.ForeignKey('word.id'))
    target_module = db.Column(db.String(30))
    confidence_score = db.Column(db.Float)
    algorithm_version = db.Column(db.String(20))
    recommendation_data = db.Column(db.Text)
    is_accepted = db.Column(db.Boolean)
    actual_choice = db.Column(db.String(100))
    effectiveness_score = db.Column(db.Float)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

class ConfusablePair(db.Model):
    __tablename__ = 'confusable_pairs'
    id = db.Column(db.Integer, primary_key=True)
    word1_id = db.Column(db.Integer, db.ForeignKey('word.id'), nullable=False)
    word2_id = db.Column(db.Integer, db.ForeignKey('word.id'), nullable=False)
    reason = db.Column(db.Text)
    difference = db.Column(db.Text)
    examples = db.Column(db.Text)
    tips = db.Column(db.Text)
    difficulty_level = db.Column(db.Integer, default=1)
    # 辨析题（论文 3.2.4）：JSON 数组 [{stem, options, correct_answer}]，由 scripts/import_hsk4_batches.py 导入
    questions = db.Column(db.Text)
    # 易混淆词（word2）的 HSK 等级：4 是另一个四级词，两个词都要学习期复习完才辨析；空值按一至三级
    word2_level = db.Column(db.Integer)

class ConfusableExerciseRecord(db.Model):
    __tablename__ = 'confusable_exercise_records'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.String(50), nullable=False)
    pair_id = db.Column(db.Integer, db.ForeignKey('confusable_pairs.id'), nullable=False)
    is_correct = db.Column(db.Boolean, nullable=False)
    response_time = db.Column(db.Float)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    # 辨析题的题号（confusable_pairs.questions 里的下标）、作答时那道题的版本号与所选答案，由后端判分。
    # 旧记录为空。版本号由题干、选项、答案算出（confusable_api.question_version）：改过的题以前的作答不再算数
    question_index = db.Column(db.Integer)
    question_version = db.Column(db.String(16))
    user_answer = db.Column(db.String(50))
    # 客户端为每次作答生成的编号；重试沿用同一个，(user_id, attempt_id) 唯一，不会重复记录
    attempt_id = db.Column(db.String(64))

class LearningEvent(db.Model):
    __tablename__ = 'learning_event'
    id = db.Column(db.Integer, primary_key=True)
    session_id = db.Column(db.String(100), nullable=False, index=True)
    event_type = db.Column(db.String(50), nullable=False)
    # 真实列名是 event_target；属性名保留 target，与 models_extended.py 的表结构对齐
    target = db.Column('event_target', db.String(100))
    event_data = db.Column(db.Text)  # JSON string
    page_url = db.Column(db.String(200))
    timestamp = db.Column(db.DateTime, nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

_event_write_lock = threading.Lock()


def event_timestamp(value):
    """事件发生的时刻（UTC，不带时区，和库里存的一致）；没带、格式不对时 None"""
    if not isinstance(value, str) or not value:
        return None
    try:
        moment = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        return None
    if moment.tzinfo is None:
        return moment
    try:
        return moment.astimezone(timezone.utc).replace(tzinfo=None)
    except OverflowError:
        return None


# 论文表 4.3 的按题型特征列：题型 -> (作答次数列, 答对次数列)
QUESTION_TYPE_PROGRESS_COLUMNS = {
    'definition': ('definition_attempts', 'definition_correct'),
    'collocation': ('collocation_attempts', 'collocation_correct'),
    'fill_word': ('fill_word_attempts', 'fill_word_correct'),
}


def get_or_create_user_progress(user_id, word_id):
    """按 (user_id, word_id) 取进度行，不存在则创建。

    此前生产代码从无一处 INSERT，adaptive_engine 的纯 UPDATE 永远影响 0 行，
    导致论文表 4.3 的「学习次数 / 学习总时长 / 各题型正误」特征全部为空，
    复习调度也因查不到行而恒退化成 new_learning。
    """
    progress = UserProgress.query.filter_by(user_id=user_id, word_id=word_id).first()
    if progress is not None:
        return progress

    progress = UserProgress(
        user_id=user_id,
        word_id=word_id,
        first_studied=datetime.utcnow(),
    )
    try:
        # 在自己的保存点里插入：撞上唯一约束只撤销这一行，不连带调用方同一事务里已经写的（例如作答本身）
        with db.session.begin_nested():
            db.session.add(progress)
            db.session.flush()  # 让同一事务内后续的 UPDATE 能看到这一行
    except IntegrityError:
        # 并发请求下另一个事务已插入同一 (user_id, word_id)：取它的行。
        # 作答接口先 INSERT 作答再来这里，已持写锁，一般走不到这个分支
        progress = UserProgress.query.filter_by(user_id=user_id, word_id=word_id).first()
        if progress is None:
            raise  # 撞的不是这一行的唯一约束：不能当成建好了
    return progress


# 掌握度看最近多少道题。10 道大约是这个词两三节练习
MASTERY_RECENT_ANSWERS = 10


def recent_accuracy(user_id, word_id, limit=MASTERY_RECENT_ANSWERS):
    """这个学习者这个词最近 limit 道题的正确率；还没答过返回 None。

    同一会话里同一道题重复提交（双击、重放）只算第一次，和作答接口的 is_replay 一致。
    「最近」按作答时间（answered_at，旧客户端没报的按服务器收到的时间）：补传到的旧错题不算最近的；
    时间相同的按题号（同 review_state），不按到达顺序。
    调用时本次作答已 flush，算在内
    """
    rows = db.session.execute(text("""
        SELECT er.is_correct
        FROM exercise_record er
        JOIN learning_session ls ON ls.session_id = er.session_id
        WHERE ls.user_id = :user_id AND ls.word_id = :word_id
          AND er.id = (SELECT MIN(e2.id) FROM exercise_record e2
                       WHERE e2.session_id = er.session_id AND e2.question_id = er.question_id)
        ORDER BY COALESCE(er.answered_at, er.created_at) DESC, er.question_id DESC, er.id DESC
        LIMIT :limit
    """), {'user_id': user_id, 'word_id': word_id, 'limit': limit}).fetchall()
    if not rows:
        return None
    return sum(1 for (ok,) in rows if ok) / len(rows)


def accumulate_exercise_into_progress(user_id, word_id, question_type, is_correct, answered_at=None):
    """把一次练习作答累加进 user_progress 的论文特征列。

    连对/连错/掌握度也在这里维护：adaptive_engine 那条 UPDATE 是从
    exercise_result 里取这两个值的，而调用方从来没传过，导致它们被恒写成 0，
    SM-2 的连对加成与连错惩罚两条通路完全失效。
    """
    progress = get_or_create_user_progress(user_id, word_id)

    progress.total_attempts = (progress.total_attempts or 0) + 1
    if is_correct:
        progress.correct_attempts = (progress.correct_attempts or 0) + 1

    columns = QUESTION_TYPE_PROGRESS_COLUMNS.get(question_type)
    if columns:
        attempts_column, correct_column = columns
        setattr(progress, attempts_column, (getattr(progress, attempts_column) or 0) + 1)
        if is_correct:
            setattr(progress, correct_column, (getattr(progress, correct_column) or 0) + 1)

    if is_correct:
        progress.consecutive_correct = (progress.consecutive_correct or 0) + 1
        progress.consecutive_incorrect = 0
    else:
        progress.consecutive_incorrect = (progress.consecutive_incorrect or 0) + 1
        progress.consecutive_correct = 0

    # 掌握度取最近几题的正确率（供今日复习排序、adaptive_engine 的 ease factor 与间隔调节）。
    # 不用全部累计：早期错得多、后来一直对的词，累计正确率涨得很慢，学习者看着像「练了没用」，
    # 复习列表也一直把它排在前面。累计数仍在 total_attempts / correct_attempts 里
    recent = recent_accuracy(user_id, word_id)
    if recent is not None:
        progress.mastery_level = recent

    # 第一次、最后一次学习的时间：补传的旧作答（answered_at 是真正答完的时间）不把最后一次往后推，
    # 第一次（建进度行时记的是现在）取更早的
    moment = answered_at or datetime.utcnow()
    if progress.last_studied is None or moment > progress.last_studied:
        progress.last_studied = moment
    if progress.first_studied is None or moment < progress.first_studied:
        progress.first_studied = moment
    return progress


def answer_streaks(outcomes):
    """按先后排好的对错，返回现在的 (连对, 连错) 次数"""
    correct = incorrect = 0
    for ok in reversed(outcomes):
        if ok and not incorrect:
            correct += 1
        elif not ok and not correct:
            incorrect += 1
        else:
            break
    return correct, incorrect


def history_first_answers(user_id, word_id):
    """这个学习者这个词每节每题第一次作答的 (作答时间, 题号, 记录 id, 题型, 对错)，按作答时间排（时间相同按题号、
    再按记录 id）：同 recent_accuracy、review_state 的口径。一次查询，不经过 recent_accuracy、review_state，
    它们出错时的兜底也能用"""
    rows = (db.session.query(ExerciseRecord.session_id, ExerciseRecord.id, ExerciseRecord.question_id,
                             ExerciseRecord.question_type, ExerciseRecord.is_correct, answer_time_column())
            .join(LearningSession, LearningSession.session_id == ExerciseRecord.session_id)
            .filter(LearningSession.user_id == user_id, LearningSession.word_id == word_id)
            .order_by(ExerciseRecord.id).all())
    seen, firsts = set(), []
    for session_id, record_id, question_id, question_type, is_correct, answered in rows:
        if (session_id, question_id) not in seen:
            seen.add((session_id, question_id))
            firsts.append((answered or datetime.min, question_id, record_id, question_type, bool(is_correct)))
    firsts.sort(key=lambda first: first[:3])
    return firsts


def apply_history_streaks(progress):
    """连对连错按作答时间重算（同 review_state 的 current_streaks）。排日程出错时用：
    累加是按到达顺序加的，补传到的旧错题会清掉最近的连对，平常由重排纠正"""
    firsts = history_first_answers(progress.user_id, progress.word_id)
    if firsts:
        progress.consecutive_correct, progress.consecutive_incorrect = answer_streaks([ok for *_, ok in firsts])


def rebuild_progress_counters(progress):
    """按作答历史重建进度行的累计数（每节每题只算第一次，同 accumulate_exercise_into_progress 的口径）：
    作答次数、答对次数、各题型的次数，第一次和最后一次学习的时间，掌握度，连对连错。累加出错时用：
    不然这次作答的累计数永远少一次（同一作答重传只答「已存」）。只用 history_first_answers 的一次查询，
    不再经过累加时出错的那些函数"""
    firsts = history_first_answers(progress.user_id, progress.word_id)
    progress.total_attempts = len(firsts)
    progress.correct_attempts = sum(1 for *_, ok in firsts if ok)
    for question_type, (attempts_column, correct_column) in QUESTION_TYPE_PROGRESS_COLUMNS.items():
        setattr(progress, attempts_column, sum(1 for *_, kind, _ in firsts if kind == question_type))
        setattr(progress, correct_column, sum(1 for *_, kind, ok in firsts if kind == question_type and ok))
    times = [answered for answered, *_ in firsts if answered != datetime.min]
    if times:
        progress.first_studied, progress.last_studied = min(times), max(times)
    if firsts:
        outcomes = [ok for *_, ok in firsts]
        recent = outcomes[-MASTERY_RECENT_ANSWERS:]
        progress.mastery_level = sum(recent) / len(recent)  # 同 recent_accuracy
        progress.consecutive_correct, progress.consecutive_incorrect = answer_streaks(outcomes)


# ---- 论文表 4.2：复习内容与次数（第四章 4.1 节「自适应规则」）----
# 搭配题、填词题、释义题分别计次；易混淆词辨析题不计。
#   搭配题、填词题：第一次练习答对，按 VKS 档位复习 A/B 5 次、C 4 次、D 3 次、E 2 次；
#                   答错，不论档位复习 6 次（学 1 次 + 复习 6 次 = 论文的「重复 7 次」）。
#   释义题：第一次练习答错复习 6 次，答对不复习（表 4.3 备注）。
#   两道搭配题算一个整体，都对才算对。复习时再答错，次数不变，但复习前先看对应的学习材料。
REVIEW_QUESTION_TYPES = ('definition', 'collocation', 'fill_word')
THESIS_BASE_REVIEWS = {'A': 5, 'B': 5, 'C': 4, 'D': 3, 'E': 2}
# 没有 VKS 自评（如从看板推荐直接开始）时按最保守的档位
DEFAULT_BASE_REVIEWS = 5
REVIEWS_AFTER_WRONG_FIRST_PRACTICE = 6
# 学习期的复习间隔（天）：论文用 2 周完成 2–6 次复习，未规定间隔；6 次复习正好 14 天
LEARNING_PHASE_INTERVALS = (1, 2, 2, 3, 3, 3)
# 巩固期两节练习至少隔这么久，后一节通过才升一档（同一天多练几遍不算多复习了几次）。
# 不到一整天：没通过排到明天的，第二天稍早一点来做也算
CONSOLIDATION_MIN_GAP = timedelta(hours=20)
# 巩固期档位的两个特殊值（≥ 0 是巩固期各档）：没通过（排明天），以及没通过之后的「重学」台阶
CONSOLIDATION_FAILED, CONSOLIDATION_RELEARNING = -2, -1
# 没通过之后的下一节通过先进重学台阶：隔这么多天再复习一次，再通过才回到巩固期第一档（约 9 到 14 天）。
# SM-2 答错后从 1 天、6 天重来，Anki 默认重学后约 1 天、2.5 天；以前没通过 → 明天 → 约 10 天，跳得比两者都快
RELEARNING_INTERVAL_DAYS = 3
# 重学台阶上的一节隔这么久才算（3 天留 4 小时余量）：只要求 20 小时的话，隔天主动加练一遍就跳过了 3 天
RELEARNING_MIN_GAP = timedelta(days=RELEARNING_INTERVAL_DAYS) - timedelta(hours=4)
# 复习排到学习者当地那一天的清早几点（见 review_due_at）。不用零点：半夜前刚学完的词，过几分钟就算第二天了
REVIEW_DAY_START = clock_time(4)
# 零点到清早答的题，下次复习比整天数早这么多（见 review_due_at）
LATE_NIGHT_EARLY = timedelta(hours=4)
# 吃力的通过（见 session_struggled）在同一台阶最多停留几次：再吃力也升一档，习惯性改选的学习者不会一直卡住
MAX_STRUGGLE_HOLDS = 1
# 选择题平均每题改选几次算犹豫多；每题最多按 3 次算，免得一道题来回切换就决定整节。
# 前端每切换一次选项记一次，释义题又有易混淆干扰项，认真比较时改选一次很常见，门槛不能太低
HESITANT_MEAN = 1.5
HESITATION_CAP_PER_QUESTION = 3
# 库里改选次数的上限：异常的大数（1e30 之类）存不进整数列，会让整条作答存不上
HESITATION_STORE_MAX = 1000
# 填词题（打字或手写）比选择题天然慢：用时先乘这个系数，再和选择题一起平均。
# 排期的两个「慢」门槛（间隔打 0.8 折的 10 秒、质量分减 0.5 的 15 秒）对填词题相当于 25 秒、37.5 秒；
# 「快」的 3 秒、5 秒相当于 7.5 秒、12.5 秒
FILL_WORD_TIME_SCALE = 10 / 25

# 到期复习列表一次最多返回多少个词（首页、今日复习都要 200 条）
DUE_LIST_MAX_LIMIT = 200
# 复习前要看的学习材料：答错的题型对应的学习页
REVIEW_MATERIAL_MODULE = {'definition': 'word', 'collocation': 'collocation', 'fill_word': 'sentence'}
MODULE_ORDER = ('character', 'word', 'collocation', 'sentence', 'exercise')


def review_due_at(base, days, tz_offset):
    """从 base（UTC）起第 days 天的复习什么时候到：学习者当地那一天的清早（REVIEW_DAY_START）；
    过了零点、不到清早时答的，比整 days 天早 4 小时。

    按整天数排的话，晚上 11 点学的词第二天要到晚上 11 点才能复习，白天打开看到「没有要复习的」；
    只按清早排的话，凌晨一点学的词第二天凌晨一点来又还没到。习惯半夜学的人每天的时刻有早有晚，
    按整天数排也常常差几十分钟没到期、一拖就是一天，所以早 4 小时（和 CONSOLIDATION_MIN_GAP 留的余量一样）。
    tz_offset 是作答时的 getTimezoneOffset()（分钟，UTC 减本地）；旧作答没有，按整天数排。
    排日程（planned_review）和判断这次复习算不算数（review_state）都用它，两边不会对不上"""
    exact = base + timedelta(days=days)
    if tz_offset is None:
        return exact
    shift = timedelta(minutes=tz_offset)
    local = base - shift
    if local.time() < REVIEW_DAY_START:
        return exact - LATE_NIGHT_EARLY
    return datetime.combine(local.date() + timedelta(days=days), REVIEW_DAY_START) + shift


def review_target(question_type, all_correct, vks_level):
    """某种题型第一次练习之后要复习几次（表 4.2）"""
    if not all_correct:
        return REVIEWS_AFTER_WRONG_FIRST_PRACTICE
    if question_type == 'definition':
        return 0
    return THESIS_BASE_REVIEWS.get(vks_level, DEFAULT_BASE_REVIEWS)


def plain_items(word_ids=None):
    """平常的题：论文的三种。只在复习里出的两种（ExerciseItem.face）不在内，它们不决定这个词出得了哪些题型、一节要几道"""
    query = ExerciseItem.query.filter(ExerciseItem.face.is_(None))
    return query if word_ids is None else query.filter(ExerciseItem.word_id.in_(word_ids))


def question_requirements(word_id):
    """这个词出得了哪些计次的题型，以及一节里每种要答满几道才算练过一次。

    与出题接口的条件一致：有人工命题按命题；否则释义题总有，搭配题要有搭配素材，
    填词题要有包含这个词的例句（第一条）。搭配题按论文两道算一个整体，
    这个词不足两道时以实有的为准；其余题型一道。
    """
    pre = g.get('review_prefetch') if has_request_context() else None
    if pre is not None and word_id in pre['words']:
        hanzi, authored = pre['hanzi'].get(word_id), dict(pre['authored'].get(word_id, {}))
        collocation_count = lambda: pre['collocations'].get(word_id, 0)
        first_example = lambda: pre['first_example'].get(word_id)
    else:
        hanzi, authored = get_word_hanzi(word_id), None
        collocation_count = lambda: Collocation.query.filter_by(word_id=word_id).count()

        def first_example():
            example = Example.query.filter_by(word_id=word_id).order_by(Example.id.asc()).first()
            return example.sentence if example else None
    # 没有单字记录的词出题接口直接不出题（见 get_word_exercises），一种题型也出不了
    if hanzi is None:
        return {}
    if authored is None:
        authored = dict(plain_items([word_id]).with_entities(ExerciseItem.question_type, func.count(ExerciseItem.id))
                        .group_by(ExerciseItem.question_type).all())
    if authored:
        counts = {t: n for t, n in authored.items() if t in REVIEW_QUESTION_TYPES}
    else:
        counts = {'definition': 1}
        collocations = collocation_count()
        if collocations:
            counts['collocation'] = collocations
        sentence = first_example()
        if sentence is not None and hanzi and hanzi in sentence:
            counts['fill_word'] = 1
    return {t: (min(2, n) if t == 'collocation' else 1) for t, n in counts.items()}


# VKS 自评档位。以前建会话时不校验，旧库里可能存着别的值：推算时只认这五个，不让无效值挡住后来的有效档位
VKS_LEVELS = ('A', 'B', 'C', 'D', 'E')


def answer_time_column():
    """作答时间：学习者答完的时间（answered_at，见 answered_at_value），旧客户端没报的按服务器收到的时间"""
    return func.coalesce(ExerciseRecord.answered_at, ExerciseRecord.created_at, type_=db.DateTime)


def prefetch_review_inputs(user_id, word_ids):
    """到期复习列表一次要算几十上百个词的 review_state：把它和 question_requirements 逐词要查的数据
    （会话与作答、最早带 VKS 档位的会话、按单字记录拼出的汉字、各题型的人工命题数，以及没有人工命题时
    要看的搭配条数和第一条例句）一次查齐，放进这次请求的缓存。
    两个函数先看缓存，取到的行和逐词查询的完全一样（同样的筛选和排序，按词分组），判定逻辑不变。
    缓存只在这次请求里有效；只读的请求才用（写入以后缓存就旧了）。"""
    word_ids = sorted(set(word_ids))
    pre = {'user_id': user_id, 'words': set(word_ids), 'rows': {}, 'levels': {}, 'hanzi': {}, 'authored': {},
           'collocations': {}, 'first_example': {}}
    for start in range(0, len(word_ids), 500):  # 分批，避开 SQLite 变量个数上限
        chunk = word_ids[start:start + 500]
        for word_id, *row in (
            db.session.query(LearningSession.word_id, LearningSession.id, ExerciseRecord.id,
                             ExerciseRecord.question_id,
                             ExerciseRecord.question_type, ExerciseRecord.is_correct, answer_time_column(),
                             ExerciseRecord.hesitation_count, ExerciseRecord.response_time_seconds,
                             ExerciseRecord.confidence_level, ExerciseRecord.tz_offset, LearningSession.round_started_at,
                             LearningSession.unjudged, ExerciseRecord.face)
            .join(ExerciseRecord, ExerciseRecord.session_id == LearningSession.session_id)
            .filter(LearningSession.user_id == user_id, LearningSession.word_id.in_(chunk))
            .order_by(LearningSession.id, ExerciseRecord.id)
            .all()
        ):
            pre['rows'].setdefault(word_id, []).append(tuple(row))
        for word_id, level in (
            db.session.query(LearningSession.word_id, LearningSession.initial_level)
            .filter(LearningSession.user_id == user_id, LearningSession.word_id.in_(chunk),
                    LearningSession.initial_level.in_(VKS_LEVELS))
            .order_by(LearningSession.id)
            .all()
        ):
            pre['levels'].setdefault(word_id, level)
        # 与 get_word_hanzi 相同：按单字记录的顺序拼；有记录的词才有这一项
        for word_id, character in (
            db.session.query(Character.word_id, Character.character)
            .filter(Character.word_id.in_(chunk))
            .order_by(Character.word_id, Character.id)
            .all()
        ):
            pre['hanzi'][word_id] = pre['hanzi'].get(word_id, '') + character
        pre['collocations'].update(
            db.session.query(Collocation.word_id, func.count(Collocation.id))
            .filter(Collocation.word_id.in_(chunk))
            .group_by(Collocation.word_id)
            .all())
        first_ids = (db.session.query(func.min(Example.id))
                     .filter(Example.word_id.in_(chunk))
                     .group_by(Example.word_id))
        pre['first_example'].update(
            db.session.query(Example.word_id, Example.sentence).filter(Example.id.in_(first_ids)).all())
        for word_id, question_type, count in (
            plain_items(chunk).with_entities(ExerciseItem.word_id, ExerciseItem.question_type, func.count(ExerciseItem.id))
            .group_by(ExerciseItem.word_id, ExerciseItem.question_type)
            .all()
        ):
            pre['authored'].setdefault(word_id, {})[question_type] = count
    g.review_prefetch = pre


def unjudged_questions(unjudged, answers, required):
    """一节里判不了分的题（LearningSession.unjudged）还补得上的 [(题型, 作答时间, 时差)]：answers 是这一节入了库的
    {题号: (题型, 对错)}，已经入库的、这种题型的道数（required）已经够了的不算"""
    have = Counter(kind for kind, _ in answers.values())
    return [(kind, datetime.fromisoformat(at), tz_offset)
            for question_id, (kind, at, tz_offset) in json.loads(unjudged or '{}').items()
            if question_id not in answers and have[kind] < required.get(kind, 0)]


def review_state(user_id, word_id):
    """从学习会话与作答推出论文表 4.2 的复习进度；这个词还没有作答时返回 None。

    不单独存目标次数，每次都由数据推出：
    - 每种题型的「第一次练习」是第一节含这种题型作答的练习，按它的对错与 VKS 档位定次数。
      第一节没答完、某种题型没答到时，它等到之后第一节答到它的练习再定，不会被当成不复习。
    - VKS 档位取这个词最早带档位的学习会话（任何模块），晚到补写的档位也会被用上。
    - 之后每节练习里，每种还有剩余次数的题型各减 1，不论对错；同一题提交多次只算第一次。
      一节里没有任何还需复习的题型时不算一次复习。
    - 学习期的复习要等到期：上一次进度有变化（定了次数或减了次数）的那节练习，最后一次作答之后
      过了 LEARNING_PHASE_INTERVALS 的间隔，这节练习才算一次复习（与 schedule_review_from_session 排的日程一致）。
      间隔按学习者当地的日期算（review_due_at）：到了那天清早就算到期。
      没到期就另开一节练习（同一天连做几节）不减次数，免得一天把两周的复习做完。
    - 每种出得了的题型都定过次数、且都复习完，才算达标。
    - 会话的先后、到期没有、隔够没有，都按作答时间（answered_at：学习者真正答完的时间，见 answered_at_value；
      旧客户端没报的按服务器收到的时间）：补传、乱序到达、补传时才建的会话都排回真正答的位置。
    复习日程（next_review_suggested）由这里的结果推出（planned_review），交作答、补写 VKS 档位时重排。
    已知限制：VKS 档位按会话编号取最早带档位的一节（补传时才建的会话编号靠后）。
    """
    pre = g.get('review_prefetch') if has_request_context() else None
    if pre is not None and (pre['user_id'] != user_id or word_id not in pre['words']):
        pre = None
    if pre is not None:
        rows = pre['rows'].get(word_id, [])
    else:
        rows = (
            db.session.query(LearningSession.id, ExerciseRecord.id, ExerciseRecord.question_id,
                             ExerciseRecord.question_type, ExerciseRecord.is_correct, answer_time_column(),
                             ExerciseRecord.hesitation_count, ExerciseRecord.response_time_seconds,
                             ExerciseRecord.confidence_level, ExerciseRecord.tz_offset, LearningSession.round_started_at,
                             LearningSession.unjudged, ExerciseRecord.face)
            .join(ExerciseRecord, ExerciseRecord.session_id == LearningSession.session_id)
            .filter(LearningSession.user_id == user_id, LearningSession.word_id == word_id)
            .order_by(LearningSession.id, ExerciseRecord.id)
            .all()
        )
    if not rows:
        return None
    sessions = {}  # 会话 id → {题目 id: (题型, 对错)}
    hesitations = {}  # 会话 id → {题目 id: 第一次作答的改选次数}
    times = {}  # 会话 id → 每题第一次作答的作答时间（answer_time_column）
    details = {}  # 会话 id → 每题第一次作答的 (题型, 对错, 用时, 信心, 改选次数)；排日程用
    # 所有会话每题第一次作答的 (作答时间, 题号, 记录 id, 会话 id, 对错)：掌握度、连对连错按作答时间算；
    # 时间相同（旧数据、秒级截断）的按题号，不按到达顺序（同 recent_accuracy、history_first_answers）
    firsts = []
    zones = {}  # 会话 id → 每题第一次作答的 (作答时间, 时差)；下次复习按当地日期排用（见 review_due_at）
    round_starts = {}  # 会话 id → 混合复习取这一轮的时间，没带的为 None
    unjudged = {}  # 会话 id → 判不了分、没入库的题（LearningSession.unjudged），没有的为 None
    faced = set()  # 答过只在复习里出的那两种（ExerciseItem.face）的题型
    for session_pk, record_id, question_id, question_type, is_correct, answered, hesitation, seconds, confidence, \
            tz_offset, round_started_at, unjudged_json, face in rows:
        answers = sessions.setdefault(session_pk, {})
        if face:
            faced.add(question_type)
        round_starts[session_pk], unjudged[session_pk] = round_started_at, unjudged_json
        times.setdefault(session_pk, [])
        if question_id in answers:
            # 同一题再交（照写、重选、重传）：对错、作答时间、改选次数都按第一次（一节之内按到达顺序，
            # 网页、App 在一节之内都按作答顺序发）。作答接口对重放不重排日程，
            # 这里要是按再交的时间算到期，会比已排的日程晚几分钟，那几分钟里开始的复习不算数
            continue
        answers[question_id] = (question_type, bool(is_correct))
        hesitations.setdefault(session_pk, {})[question_id] = hesitation
        details.setdefault(session_pk, []).append((question_type, bool(is_correct), seconds, confidence, hesitation))
        firsts.append((answered or datetime.min, question_id, record_id, session_pk, bool(is_correct)))
        if answered is not None:
            times[session_pk].append(answered)
            zones.setdefault(session_pk, []).append((answered, tz_offset))
    required = question_requirements(word_id)
    available = set(required)
    # 没有搭配的词（反而），复习时考两道没见过的句子：平常的题里没有搭配题，不给它定次数、也不让它动日程，
    # 不然提前加练一次，它的「第一次练习」就把整个词的日程往后推了。对错照算进这一节通过没有
    unplanned = faced - available
    # 判不了分的题也是那时候答的：首答、末答的时间一起算
    lost = {pk: unjudged_questions(unjudged[pk], answers, required) for pk, answers in sessions.items()}
    for pk, questions in lost.items():
        times[pk] += [at for _, at, _ in questions]
        zones.setdefault(pk, []).extend((at, tz_offset) for _, at, tz_offset in questions)
    # 会话 id → (第一次作答时间, 最后一次作答时间)
    answered_at = {pk: (min(ts), max(ts)) if ts else (None, None) for pk, ts in times.items()}
    # 会话 id → 最后一次作答时的时差
    last_zone = {pk: max(seen, key=lambda item: item[0])[1] for pk, seen in zones.items() if seen}
    # 会话的先后按第一次作答的作答时间排（相同时按会话编号），不按会话编号：补传时才建的会话编号靠后，
    # 乱序到达（App 的本机队列补传、两台设备）的作答也要排回它真正答的位置。日程跟着这个先后排
    # （见 planned_review），两处一致
    order = sorted(sessions, key=lambda pk: (answered_at[pk][0] or datetime.min, pk))
    sessions = {pk: sessions[pk] for pk in order}

    if pre is not None:
        vks_level = pre['levels'].get(word_id)
    else:
        level_row = (LearningSession.query
                     .filter(LearningSession.user_id == user_id, LearningSession.word_id == word_id,
                             LearningSession.initial_level.in_(VKS_LEVELS))
                     .order_by(LearningSession.id).first())
        vks_level = level_row.initial_level if level_row else None

    targets, remaining = {}, {}
    reviews_done, after_completion, completed = 0, 0, False
    # 巩固期的档位：达标那节是 0，之后每通过一节升一档。没通过的一节回到底部（CONSOLIDATION_FAILED，排明天；
    # 达标那节本身没通过也是），之后的通过先进重学台阶（CONSOLIDATION_RELEARNING，排 RELEARNING_INTERVAL_DAYS 天），
    # 再通过才回到 0 重新升。以前用「达标以后的全部节数」当档位，没通过的节也算，连续没通过之后一次通过
    # 就按很高的档位排到几个月后。
    # 通过的一节要把这个词出得了的题型都答满（搭配两道，同学习期）、而且离上次档位变化至少 CONSOLIDATION_MIN_GAP
    # （重学台阶上是 RELEARNING_MIN_GAP），才算数：只答一道题就退出、同一天又练一遍都不算（日程也不动，
    # 见 schedule_review_from_session）。没通过的一律回底。
    # 算数的通过里吃力的（不是全对，或选择题改选多，见 session_struggled）在本台阶停留一次、不升，
    # 仍算一次有效复习（按本台阶重排日程）；同一台阶最多停 MAX_STRUGGLE_HOLDS 次，之后再吃力也升。
    # 巩固期里有错题的通过不受这个次数限制，一直停在本档：总写不出那个字的词，不能一路升到几个月才见一次。
    # 没通过的有一种不回底：混合复习的旧轮次——取了这一轮、一题没答，这个词先在别的设备上复习完、通过了，回到这一轮才答
    # 第一题（round_started_at ≤ 那节最后一次作答 ≤ 这节第一次作答），又没到下一次能算数的时候。这时通过本来就不算，
    # 没通过也不算，不然刚排到几天后的词又回到明天。作答照记；只看作答时间，先到后到都一样。
    # 判不了分的题（出题以后题目改过）：一节里只有一道的当在、没答错，不能因为换了题就少一道、算成没通过；
    # 两道以上说不准会不会，这一节整个不算，词留在今天到期，重做一次。
    # 不算的这两种，掌握度、连对连错排日程时也不看（set_aside）
    consolidation_level = 0
    held = 0  # 在当前台阶因吃力已经停留的次数
    last_change_session, last_change_at, last_change_struggled = None, None, False
    last_change_passed = False
    old_rounds = set()  # 这样的旧轮次（会话 id），对不对都在内：告诉客户端这个词已经在别处复习过了
    set_aside = {pk for pk, questions in lost.items() if len(questions) > 1}
    last_change_zone = None  # last_change_at 那次作答的时差
    # 复习次数（列表里显示）也由历史推出
    review_count = 0
    consolidation_reviews = 0  # 五级轮换题目只数算数的巩固节，after_completion 仍包括加练、没做完的

    def mark_change(session_pk, last_answer, passed, struggled):
        nonlocal last_change_session, last_change_at, last_change_passed, last_change_struggled, last_change_zone
        # 日程从这节最后一次作答排；会话时间交叉（两台设备）时不往回退到更早的变化之前
        if last_change_at is None or (last_answer is not None and last_answer > last_change_at):
            last_change_at, last_change_zone = last_answer, last_zone.get(session_pk)
        last_change_session, last_change_passed, last_change_struggled = session_pk, passed, struggled

    for index, (session_pk, answers) in enumerate(sessions.items()):
        if session_pk in set_aside:
            continue
        first_answer, last_answer = answered_at[session_pk]
        outcomes = [ok for _, ok in answers.values()]
        counts = Counter([kind for kind, _ in answers.values()] + [kind for kind, _, _ in lost[session_pk]])
        passed = (sum(outcomes) + len(lost[session_pk])) / sum(counts.values()) >= SESSION_PASS_ACCURACY
        struggled = passed and session_struggled(
            [(kind, ok, hesitations[session_pk][question_id]) for question_id, (kind, ok) in answers.items()])
        if completed:
            after_completion += 1
            min_gap, gap_days = ((RELEARNING_MIN_GAP, RELEARNING_INTERVAL_DAYS)
                                 if consolidation_level == CONSOLIDATION_RELEARNING else (CONSOLIDATION_MIN_GAP, 1))
            spaced = (last_change_at is None or first_answer is None
                      # 按当地日期排到那天清早的（见 review_due_at），到了就算，不用再等满 min_gap
                      or first_answer >= min(last_change_at + min_gap,
                                             review_due_at(last_change_at, gap_days, last_change_zone)))
            round_start = round_starts[session_pk]
            if not spaced and last_change_passed and round_start and round_start <= last_change_at <= first_answer:
                old_rounds.add(session_pk)
                continue  # 旧轮次，见上（通过的本来就不算）
            if not passed:
                consolidation_level, held = CONSOLIDATION_FAILED, 0
            elif spaced and all(counts[kind] >= required[kind] for kind in available):
                if consolidation_level == CONSOLIDATION_FAILED:
                    consolidation_level, held = CONSOLIDATION_RELEARNING, 0  # 没通过之后的通过：吃力与否都先重学
                elif struggled and (held < MAX_STRUGGLE_HOLDS or (consolidation_level >= 0 and not all(outcomes))):
                    held += 1
                else:
                    consolidation_level, held = consolidation_level + 1, 0
            else:
                continue
            review_count += 1  # 巩固期算数的一节（没通过的也算）
            consolidation_reviews += 1
            mark_change(session_pk, last_answer, passed, struggled)
            continue
        due_at = None
        if last_change_at is not None:
            due_at = review_due_at(
                last_change_at, LEARNING_PHASE_INTERVALS[min(reviews_done, len(LEARNING_PHASE_INTERVALS) - 1)],
                last_change_zone)
        on_schedule = due_at is None or first_answer is None or first_answer >= due_at
        by_type = {}
        for question_type, is_correct in answers.values():
            by_type.setdefault(question_type, []).append(is_correct)
        reviewed = changed = False
        for question_type in REVIEW_QUESTION_TYPES:
            type_answers = by_type.get(question_type, [])
            if not counts[question_type] or question_type in unplanned:
                continue
            # 两道搭配题算一个整体：都答了才算练过；但只要错了一道就已经是「错」
            finished = len(type_answers) >= required.get(question_type, 1)
            if question_type not in targets:
                # 第一次练习要真有作答：判不了分的不能当成答对，免得这种题以后都不复习
                if finished or not all(type_answers):
                    # 这种题型的第一次练习
                    targets[question_type] = review_target(question_type, finished and all(type_answers), vks_level)
                    remaining[question_type] = targets[question_type]
                    changed = True
            elif remaining[question_type] > 0 and on_schedule and counts[question_type] >= required.get(question_type, 1):
                remaining[question_type] -= 1
                reviewed = changed = True
        if index > 0 and reviewed:
            reviews_done += 1
        if changed:
            review_count = index + 1  # 学习期（含达标那节）：这节之前有作答的节数加一（同以前的口径）
            mark_change(session_pk, last_answer, passed, struggled)
        # 只看现在还出得了的题型：素材删掉的题型复习不了，剩下的次数不能挡住达标
        completed = available <= set(targets) and not any(remaining.get(t, 0) for t in available)
        if completed and not passed:
            # 达标的那节本身没通过：按答错排到明天（见 planned_review），档位也在底部
            consolidation_level = CONSOLIDATION_FAILED

    # 掌握度和连对连错（同 recent_accuracy、accumulate_exercise_into_progress 的口径：每节每题只算第一次）按作答时间排，
    # 不按到达顺序：同一组作答不论按什么顺序到，结果都一样。排日程用截至最后一次变化（last_change_at）的，
    # 之后的加练（不算数）不影响已排的日程；当前的连对连错写回进度（到期列表排序、推荐用）
    firsts.sort(key=lambda first: first[:3])

    set_aside |= old_rounds
    engine_inputs = None
    if last_change_session is not None:
        # 截至 last_change_at；时间恰好等于它的，只算排在 X 之前（含 X）的节：之后的加练不算数，
        # 哪怕它第一题和 X 最后一题同一时刻（旧数据秒级截断）
        position = {pk: i for i, pk in enumerate(order)}
        cut = position[last_change_session]
        upto = [ok for answered, _, _, session_pk, ok in firsts
                if session_pk not in set_aside
                and (last_change_at is None or answered < last_change_at
                     or (answered == last_change_at and position[session_pk] <= cut))]
        recent = upto[-MASTERY_RECENT_ANSWERS:]
        correct, incorrect = answer_streaks(upto)
        engine_inputs = {
            'mastery_level': sum(recent) / len(recent),
            'consecutive_correct': correct,
            'consecutive_incorrect': incorrect,
            # 通过没有以上面的为准（判不了分的那道当没答错）
            'result': {**session_exercise_result(details[last_change_session]), 'is_correct': last_change_passed},
        }

    last_answers = list(sessions.values())[-1].values()
    return {
        # 按作答时间排最后的一节练习（LearningSession.id）：交作答的那节不是它时，是迟到、乱序到达的作答
        'last_session': order[-1],
        'vks_level': vks_level,
        'targets': targets,
        # 只留现在还出得了的题型
        'remaining': {t: n for t, n in remaining.items() if t in available},
        # 出得了、但还没做过第一次练习的题型
        'pending': sorted(available - set(targets)),
        'reviews_done': reviews_done,
        'after_completion': after_completion,
        'consolidation_reviews': consolidation_reviews,
        # 巩固期排日程用的档位（见上）；最近一节没通过、在重学台阶上时是 0（那节按答错排、按重学间隔排，档位用不上）
        'consolidation_level': max(consolidation_level, 0),
        # 在没通过之后的重学台阶上：下次复习排 RELEARNING_INTERVAL_DAYS 天后
        'relearning': consolidation_level == CONSOLIDATION_RELEARNING,
        'completed': completed,
        'last_wrong_types': sorted({t for t, ok in last_answers if not ok}),
        # 最后一节让进度有变化的练习（LearningSession.id）和它最后一次作答的时间，复习日程从这里排
        'last_change_session': last_change_session,
        'last_change_at': last_change_at,
        'last_change_zone': last_change_zone,
        # 那节练习通过了、但吃力（见 session_struggled）：排期不拿「答得快」的加成，间隔有上限
        'struggled': last_change_struggled,
        # 那节练习结束时的引擎输入（掌握度、连对连错、这节的正确率用时等），没有这节时为 None
        'engine_inputs': engine_inputs,
        # 现在的连对、连错次数（按作答时间）
        'current_streaks': answer_streaks([ok for *_, ok in firsts]),
        # 复习次数（列表里显示）：学习期 = 最后变化那节之前有作答的节数 + 1；达标以后每算数一节加一
        'review_count': review_count,
        'old_rounds': old_rounds,
    }


def remaining_review_types(user_id, word_id):
    """还在学习期的词，返回还要练的题型（还有复习次数的，加上还没做过第一次练习的）；
    没有作答或已达标返回 None"""
    state = review_state(user_id, word_id)
    if state is None or state['completed']:
        return None
    types = {t for t, n in state['remaining'].items() if n > 0} | set(state['pending'])
    return types or None


def word_ready_for_contrast(user_id, word_id, is_target):
    """论文 2.2.4：目标词与易混淆词先分开学，「分别掌握到一定程度后」再对比学习。「一定程度」（作者确定）：
    - 四级词（目标词，以及四级的易混淆词）：学习期复习完（表 4.2 的次数达标，即交给 SM-2 巩固的时候），
      按档位是学后 3–14 天；
    - 一至三级易混淆词：学习者以前学过，学过并复习过一次即可。只有释义题、第一次就答对的词第一次练习就达标，
      所以看实际复习过的节数（学习期的复习加上达标以后的练习），不看是否达标。
    一次请求里同一个词的复习进度只算一次（一个词可能属于好几对）。"""
    cache = g.setdefault('contrast_state', {})
    key = (str(user_id), word_id)
    if key not in cache:
        cache[key] = review_state(user_id, word_id)
    state = cache[key]
    if not state:
        return False
    if is_target:
        return state['completed']
    return state['reviews_done'] + state['after_completion'] >= 1


def contrast_passed(user_id, pair_id, questions):
    """辨析题过关：当前每道题最近一次作答都答对。只认作答时版本号与现在相同的记录（题干、选项、答案都没改过），
    所以题目改过以后要重新作答；重复提交同一题、只做部分题都不算过关。
    已知局限：以记录先后（id）代表作答先后，一轮作答的请求若迟到到下一轮之后才落库，会被当成最近一次。"""
    latest = {}
    rows = (db.session.query(ConfusableExerciseRecord.question_index, ConfusableExerciseRecord.question_version,
                             ConfusableExerciseRecord.is_correct)
            .filter(ConfusableExerciseRecord.user_id == str(user_id), ConfusableExerciseRecord.pair_id == pair_id,
                    ConfusableExerciseRecord.question_index.isnot(None))
            .order_by(ConfusableExerciseRecord.id.desc()).all())
    for index, version, ok in rows:
        if 0 <= index < len(questions) and version == question_version(questions[index]):
            latest.setdefault(index, bool(ok))
    return all(latest.get(i) for i in range(len(questions)))


def confusable_pair_unlocked(user_id, word1_id, word2_id, word2_level=None):
    """这一对的辨析解锁了没有：两个词都 word_ready_for_contrast（word1 是目标词、word2 是易混淆词，
    批次导入的词对都是这个顺序；word2 和目标词同级时（word2_level 不低于目标词的等级）也按目标词要求）。
    一、二级和三、四级里的同一个词（same_words.py）练过哪一行都算。
    word2 是比目标词低的一、二级词时只看目标词：直接从后面几级开始的人不会另去学「想、对、也」（见 next_new_word），当作已经会了。
    目标词是五、六级的，比它低的 word2（一到五级）也都这样：直接从五级、六级开始的人不会回头去学「产生」，不然「生产/产生」永远带不出来。
    练习结束时带不带出（confusable_pair_due）和辨析题作答算不算数（作答接口）都看它。"""
    target_level = db.session.query(Word.hsk_level).filter_by(id=word1_id).scalar() or 4
    twins = twin_words()

    def ready(word_id, is_target):
        return any(word_ready_for_contrast(user_id, row, is_target) for row in (word_id, *twins.get(word_id, ())))

    same_level = word2_level is not None and word2_level >= target_level
    if not same_level and (word2_level in BEGINNER_LEVELS or is_upper(target_level)):
        return ready(word1_id, is_target=True)
    return ready(word1_id, is_target=True) and ready(word2_id, is_target=same_level)


def twin_words():
    """一、二级和三、四级里的同一个词 {词号: (另一边的词号…)}，见 same_words.py"""
    return same_words.twins(db.session.connection().connection.cursor())


def words_learned_elsewhere(user_id):
    """学过另一边同一个词、自己这一行没学过的词号"""
    return same_words.learned_elsewhere(db.session.connection().connection.cursor(), user_id)


def viewer_is_beginner():
    """发请求的人在学一、二级：辨析的词对只列一、二级的（见 confusable_api 的 /pairs）"""
    viewer_id, _ = get_current_user_from_request()
    return bool(viewer_id) and user_hsk_level(viewer_id) in BEGINNER_LEVELS


def viewer_upper_level():
    """发请求的人在学五级或六级时是那一级，否则为空：辨析的词对只列本级的"""
    viewer_id, _ = get_current_user_from_request()
    level = user_hsk_level(viewer_id) if viewer_id else None
    return level if is_upper(level) else None


def confusable_pair_due(user_id, pair_id, word1_id, word2_id, questions, word2_level=None):
    """练习结束时要不要带出这一对的辨析：已经解锁（confusable_pair_unlocked），且这一对还没练过关（contrast_passed）；
    答错的下次练这两个词时再带出。
    没有辨析题的旧词对没有作答可看，解锁后都算到期，但 for-word 接口会优先带出有题、还没过关的词对。
    辨析题不计入论文表 4.2 的复习次数。"""
    if not confusable_pair_unlocked(user_id, word1_id, word2_id, word2_level):
        return False
    return not questions or not contrast_passed(user_id, pair_id, questions)


def review_summary(state):
    """给到期列表、推荐用的复习进度：还要复习几节、哪些题型"""
    if state['completed']:
        return {'reviews_remaining': 0, 'review_types': []}
    # 还没做过第一次练习的题型次数未定，至少还要一节；不能显示成已掌握
    return {
        'reviews_remaining': max(list(state['remaining'].values()) + ([1] if state['pending'] else []), default=0),
        'review_types': sorted({t for t, n in state['remaining'].items() if n > 0} | set(state['pending'])),
    }


def study_module(user_id, word_id, module):
    """没有搭配的词没有搭配这一步（网页和 App 都跳过）：该从搭配开始的改从例句开始。
    一、二级和五级及以上的词，字全在以前的词里学过的（学过你、好，再学「你好」），没有字页这一步，改从词页开始。
    复习列表、看板会写出从哪一步开始，不改的话写着 Phrases、打开的却是例句"""
    if module == 'character' and word_id:
        word = db.session.get(Word, word_id)
        if word is not None and (word.hsk_level in BEGINNER_LEVELS or is_upper(word.hsk_level)):
            characters = Character.query.filter_by(word_id=word_id).all()
            if characters and all(known_characters(user_id, word_id, characters)):
                return 'word'
    if module != 'collocation' or not word_id:
        return module
    pre = g.get('review_prefetch') if has_request_context() else None
    if pre is not None and word_id in pre['words']:
        count = pre['collocations'].get(word_id, 0)
    else:
        count = Collocation.query.filter_by(word_id=word_id).count()
    return module if count else 'sentence'


def review_entry_module(user_id, word_id, state=None):
    """复习从哪个模块开始：上一节练习答错的题型先看对应的学习材料，都对就直接练习。

    这个词还没有作答时返回 None，由调用方沿用原来的规则。
    """
    state = state if state is not None else review_state(user_id, word_id)
    if state is None:
        return None
    modules = [REVIEW_MATERIAL_MODULE[t] for t in state['last_wrong_types'] if t in REVIEW_MATERIAL_MODULE]
    return study_module(user_id, word_id, min(modules, key=MODULE_ORDER.index)) if modules else 'exercise'


def finite_number(value):
    """前端报的数：是有限的数（不是布尔、字符串、数组、NaN、无穷，也不是大到转不成浮点数的整数）才返回，否则 None"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        number = float(value)  # 一律交出浮点数，下游（入库、求平均）只看到一种类型
    except OverflowError:
        return None
    return number if math.isfinite(number) else None


def seconds_value(value):
    """前端报的用时：非负的数才算，负数（设备时钟往回调过）、不是数的存成没报（None）。
    不存成 0（0 秒会被当成答得快）；不把字符串、布尔交给数据库（布尔会被存成 0、1 秒，字符串会让作答存不进去）"""
    number = finite_number(value)
    return number if number is not None and number >= 0 else None


def hesitation_value(value):
    """改选次数：非负的数才算（取整），空值、负数、不是数的（旧记录、异常请求）当 0。
    排期和档位推算都经过这里，两处口径一致；负数不能让没通过的一节质量分抬到「答对」"""
    number = finite_number(value)
    return min(int(number), HESITATION_STORE_MAX) if number is not None and number >= 0 else 0


def confidence_value(value):
    """信心 1 到 5 才算（取整，库里是整数列），否则当没报（None）"""
    number = finite_number(value)
    return int(number) if number is not None and 1 <= number <= 5 else None


# 作答最多能晚多久才传上来：App 没传上的作答在本机最多留 30 天（answerOutbox.ts 的 MAX_AGE_MS），多留一天余量
ANSWER_MAX_DELAY = timedelta(days=31)


def parse_client_time(value):
    """客户端报的日期时间（ISO 字符串，要有时刻）：返回 (不带时区的 UTC, 原来带没带时区)。
    带 Z 或时区偏移的换算成 UTC，不带的当作 UTC（库里一直这么存）。不是字符串、只有日期、不合法返回 (None, None)"""
    if not isinstance(value, str) or len(value) > 40:
        return None, None
    text = value.strip()
    if len(text) < 16 or text[10] not in 'Tt ':  # 只有日期（会被当成零点）的不算
        return None, None
    try:
        moment = datetime.fromisoformat(text.replace('Z', '+00:00').replace('z', '+00:00'))
    except ValueError:
        return None, None
    if moment.tzinfo is None:
        return moment, False
    try:
        return moment.astimezone(timezone.utc).replace(tzinfo=None), True
    except (OverflowError, ValueError):
        return None, None


def client_time_value(value):
    """客户端报的时间转成不带时区的 UTC（见 parse_client_time）；不合法返回 None"""
    return parse_client_time(value)[0]


def answered_at_value(end_time, sent_at, received_at):
    """学习者答完这道题的时间，换算到服务器时钟：用设备自己的时钟量出「答完（endTime）到发出（sentAt）隔了多久」，
    再从服务器收到的时间往回推，设备时钟快了慢了都不影响。夹在 [收到时间 − ANSWER_MAX_DELAY, 收到时间] 之间。
    两个时间有一个不合法（旧版客户端不报 sentAt）返回 None，排先后、算到期时按服务器收到的时间"""
    (end, end_zoned), (sent, sent_zoned) = parse_client_time(end_time), parse_client_time(sent_at)
    if end is None or sent is None or end_zoned != sent_zoned:
        # 一个带时区、一个不带：不知道不带的是哪个时区的钟，相减会差出整小时
        return None
    # 先把延迟夹到 [0, ANSWER_MAX_DELAY]，再从收到时间往回减：不会算出早于下限、晚于收到时间的值，也不会溢出
    delay = min(max(sent - end, timedelta(0)), ANSWER_MAX_DELAY)
    return received_at - delay


def tz_offset_value(value):
    """客户端报的 getTimezoneOffset()（分钟，UTC 减本地）：-840 到 840 之间的整数，别的当没报（None）"""
    number = finite_number(value)
    return int(number) if number is not None and number == int(number) and abs(number) <= 840 else None


def comparable_seconds(question_type, seconds):
    """一道题的用时折算成选择题的口径（填词题乘 FILL_WORD_TIME_SCALE）；没报、负数、不是数的返回 None"""
    number = seconds_value(seconds)
    if number is None:
        return None
    return number * FILL_WORD_TIME_SCALE if question_type == 'fill_word' else number


def session_struggled(answers):
    """通过的一节练习算不算吃力：不是全对，或者选择题平均改选次数多。

    answers：这节每道题第一次作答的 (题型, 对错, 改选次数)。答错一道比改选更说明吃力：
    五道题错一道（正确率 0.8）也算通过，不能照样升档。填词题不会记改选，只看选择题；没有选择题时只看对错"""
    if not all(ok for _, ok, _ in answers):
        return True
    choice = [min(hesitation_value(h), HESITATION_CAP_PER_QUESTION) for kind, _, h in answers if kind != 'fill_word']
    return bool(choice) and sum(choice) / len(choice) >= HESITANT_MEAN


# 一节练习按多少正确率算「答对」进入下一个复习间隔：4 道题错 1 道算过（3/4），3 道题错 1 道不算（2/3），明天再复习。
# 巩固期里有错题的通过停在原来那一档，不升（见 review_state）。
# 2026-12-25 以前是 0.8，4 道题一道不能错：模拟每天学 3 个新词，正确率 80% 的人第 8 周每天要复习 41 个词，现在约 29 个
SESSION_PASS_ACCURACY = 0.75


def session_first_answers(session):
    """这节练习的作答，同一道题提交多次（双击、重放）只取第一次"""
    rows = (ExerciseRecord.query.filter_by(session_id=session.session_id)
            .order_by(ExerciseRecord.id).all())
    first_by_question = {}
    for r in rows:
        first_by_question.setdefault(r.question_id, r)
    return list(first_by_question.values())


def score_recommendation_from_session(session):
    """把这节练习的正确率记为它所绑定推荐的效果。

    推荐效果 = 照这条推荐开始学之后，第一节有作答的练习的正确率（同一题只算第一次）。
    用会话上绑定的 recommendation_id 认定「照这条推荐学的」，不靠时间先后推断：
    多台设备、反馈晚到都不影响归属。每题提交后重算，最终是整节的成绩；之后绑定
    同一推荐的练习不再改它。在调用方的事务里运行，由调用方提交。
    """
    if not session.recommendation_id:
        return
    first_answered = (
        db.session.query(func.min(LearningSession.id))
        .join(ExerciseRecord, ExerciseRecord.session_id == LearningSession.session_id)
        .filter(LearningSession.recommendation_id == session.recommendation_id)
        .scalar()
    )
    if first_answered != session.id:
        return
    recommendation = db.session.get(AdaptiveRecommendation, session.recommendation_id)
    records = session_first_answers(session)
    # 已记为没采纳的推荐不计效果（结论以第一次为准，不被之后的会话推翻）
    if recommendation is None or recommendation.is_accepted is False or not records:
        return
    recommendation.effectiveness_score = sum(1 for r in records if r.is_correct) / len(records)


def session_exercise_result(answers):
    """一节练习交给引擎的结果。answers：这节每题第一次作答的 (题型, 对错, 用时, 信心, 改选次数)"""
    def mean(values, default):
        values = [v for v in values if v is not None]
        # fsum：结果和相加的先后无关（作答按到达顺序排，普通 sum 的舍入可能让平均值落在阈值两侧）
        return math.fsum(values) / len(values) if values else default

    accuracy = sum(1 for _, ok, *_ in answers if ok) / len(answers)
    return {
        'is_correct': accuracy >= SESSION_PASS_ACCURACY,
        # 用时是前端报的：负数（设备时钟往回调过、旧数据）、不是数的当作没报，不能拿到「答得快」的加分。
        # 填词题折算成选择题的口径（见 FILL_WORD_TIME_SCALE），手写、打字不会因为天然慢被当成吃力
        'response_time': mean([comparable_seconds(kind, seconds) for kind, _, seconds, _, _ in answers], 5.0),
        # 质量分里的信心和改选次数照旧按全部题平均（前端的信心由改选次数推出：不改选 5，否则 max(1, 5 − 改选次数)）；
        # 「犹豫多」另由 review_state 只看选择题判断
        'confidence': mean([confidence_value(c) for *_, c, _ in answers], 3),
        'hesitation_count': mean([hesitation_value(h) for *_, h in answers], 0),
    }


def planned_review(state, current=None):
    """由推算结果（review_state）排下次复习，返回 (下次复习时间, 复习次数)；不读写库。

    一次「复习」= 一节练习，不是一道题。日程只看推算结果：同一组作答不论按什么顺序到（补传、乱序、
    两台设备），日程都一样，和档位推算一致。从「最后一节让进度有变化的练习」X 排，起算点是 X 最后一次作答的
    作答时间（不早于之前的变化）：
    - 没有 X（还没有一节让进度变化，例如第一节一种题型都没答满）：现在就能练（current 已经是过去的时间就不动，
      免得每交一题往后挪几秒）；
    - 学习期按论文表 4.2 的次数、以 LEARNING_PHASE_INTERVALS 的间隔复习；还有题型没做过第一次练习：现在就能练；
    - 巩固期从 SM-2 的第 3 次复习起算（首个间隔约一周），之后每通过一节拉长一档；没通过的一节排到明天、档位回到底部
      （同 SM-2 答错时复习次数清零），之后的通过先重学（排 RELEARNING_INTERVAL_DAYS 天），再通过从第一档重新拉长。
      吃力的通过按本台阶排（见 review_state）。引擎用 X 那节结束时的掌握度、连对连错和 X 的作答
    """
    now = datetime.utcnow()
    count = state['review_count']
    base, zone = state['last_change_at'], state['last_change_zone']
    if state['last_change_session'] is None or base is None:
        return (current if current is not None and current <= now else now), count
    if not state['completed']:
        if state['pending']:
            return base, count
        return review_due_at(base, LEARNING_PHASE_INTERVALS[
            min(state['reviews_done'], len(LEARNING_PHASE_INTERVALS) - 1)], zone), count
    if state['relearning']:
        return review_due_at(base, RELEARNING_INTERVAL_DAYS, zone), count
    if spaced_repetition is None:
        # 引擎没加载（线上不该出现，见 /api/stats）：排到现在（已经是过去的不动），到期列表里看得见，加载以后再交作答就排回来
        return (current if current is not None and current <= now else now), count
    inputs = state['engine_inputs']
    planned = spaced_repetition.engine.next_review_from(
        inputs['mastery_level'],
        2 + state['consolidation_level'],
        inputs['consecutive_correct'],
        inputs['consecutive_incorrect'],
        {**inputs['result'], 'struggled': state['struggled']},
        base_time=base,
    )
    return review_due_at(base, (planned - base).days, zone), count


def reschedule_word(user_id, word_id, progress):
    """按这个词的全部作答历史重排日程（见 planned_review），只改 progress 对象，由调用方提交。
    在调用方的事务里运行：读到的作答与写回的日程是同一时刻的。没有作答时不动，返回 False"""
    state = review_state(user_id, word_id)
    if state is None:
        return False
    next_review, count = planned_review(state, progress.next_review_suggested)
    correct, incorrect = state['current_streaks']
    # 先算完再一起赋值：推算出错（程序错误）时进度不会改了一半
    if (progress.next_review_suggested, progress.review_count,
            progress.consecutive_correct, progress.consecutive_incorrect) != (next_review, count, correct, incorrect):
        progress.next_review_suggested, progress.review_count = next_review, count
        # 连对连错以前按到达顺序逐题累加，补传到的旧错题会清掉最近的连对：按作答时间重算
        progress.consecutive_correct, progress.consecutive_incorrect = correct, incorrect
        progress.updated_at = datetime.utcnow()
    return True


def make_due_now(progress):
    """日程排到现在（已经是过去的不动）：到期列表里看得见，下次交作答再按历史排回来。
    排不了日程时用，不能让这个词藏在可能已经不对的以后（例如补到的错题让词回了底，日程还在一年后）"""
    now = datetime.utcnow()
    if progress.next_review_suggested is None or progress.next_review_suggested > now:
        progress.next_review_suggested = now
        progress.updated_at = now


def reschedule_or_make_due(progress, reschedule):
    """重排（reschedule()），在自己的保存点里算、赋值、写库；出错（程序错误、写库出错）只撤销这一段，
    进度回到重排前，另开一个保存点把日程排到现在（make_due_now）。不连累调用方同一事务里的作答等。
    前提：调用方在这之前已经执行过写操作（INSERT、UPDATE），外层事务已经开着。pysqlite 默认只在写语句前才 BEGIN，
    外层事务没开时 SAVEPOINT 自己成了事务、RELEASE 就提交了（作答、补写档位、建会话三处调用都满足）"""
    try:
        with db.session.begin_nested():
            result = reschedule()
            db.session.flush()
        return result
    except Exception as e:
        print(f"❌ 复习日程重排失败（{hide_guest_ids(progress.user_id)} 词 {progress.word_id}）: {_error_summary(e)}", file=sys.stderr)
    try:
        with db.session.begin_nested():
            make_due_now(progress)
            db.session.flush()
    except Exception as e:
        print(f"❌ 日程排到现在也失败（{hide_guest_ids(progress.user_id)} 词 {progress.word_id}）: {_error_summary(e)}", file=sys.stderr)
    try:
        # 连对连错不依赖排期：照样按作答时间重算（累加按到达顺序加的，补传的旧错题会清掉最近的连对）
        with db.session.begin_nested():
            apply_history_streaks(progress)
            db.session.flush()
    except Exception as e:
        print(f"❌ 连对连错重算失败（{hide_guest_ids(progress.user_id)} 词 {progress.word_id}）: {_error_summary(e)}", file=sys.stderr)
    return False


def recover_progress(user_id, word_id):
    """作答接口里进度累加出错时用：进度行至少要有（没有进度行的词到期列表、推荐都看不见，同一作答重传又只答「已存」），
    累计数按作答历史重建（不然这次作答永远少算一次），日程排到现在（调用方随后再按历史重排）。
    重建也出错时退一步，只建进度行、排到现在。各在自己的保存点里，返回进度行，建不了返回 None"""
    try:
        with db.session.begin_nested():
            progress = get_or_create_user_progress(user_id, word_id)
            rebuild_progress_counters(progress)
            make_due_now(progress)
            db.session.flush()
        return progress
    except Exception as e:
        print(f"❌ 进度累计数重建失败（{hide_guest_ids(user_id)} 词 {word_id}）: {_error_summary(e)}", file=sys.stderr)
    try:
        with db.session.begin_nested():
            progress = get_or_create_user_progress(user_id, word_id)
            make_due_now(progress)
            db.session.flush()
        return progress
    except Exception as e:
        print(f"❌ 补建进度行失败（{hide_guest_ids(user_id)} 词 {word_id}）: {_error_summary(e)}", file=sys.stderr)
    return None


def reschedule_existing(user_id, word_id):
    """这个词已经有进度行时按历史重排（VKS 档位变了等）；在调用方的事务里，由调用方提交。
    推算出错时只把日程排到现在（reschedule_or_make_due），不连累调用方要提交的改动"""
    progress = UserProgress.query.filter_by(user_id=user_id, word_id=word_id).first()
    if progress is not None:
        reschedule_or_make_due(progress, lambda: reschedule_word(user_id, word_id, progress))


def schedule_review_from_session(session, progress):
    """交作答以后重排这个词的日程：按全部作答历史（reschedule_word），不只看这节。
    往旧会话补交、乱序到达的作答也照样重排（以前遇到更新的会话就跳过，档位已经回底、日程还在一年后）"""
    return reschedule_word(session.user_id, session.word_id, progress)


# 全局推荐引擎实例
recommendation_engine = None
spaced_repetition = None

def get_db_connection():
    """获取数据库连接"""
    return sqlite3.connect(app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', ''))

def get_word_hanzi(word_id):
    """由 character 表按顺序拼出词的汉字（word 表没有 hanzi 列）"""
    chars = Character.query.filter_by(word_id=word_id).order_by(Character.id).all()
    return ''.join(c.character for c in chars) if chars else None

def init_recommendation_engine():
    """初始化推荐引擎"""
    global recommendation_engine, spaced_repetition
    
    if AdaptiveRecommendationEngine and SpacedRepetitionAlgorithm:
        try:
            db_path = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
            recommendation_engine = AdaptiveRecommendationEngine(db_path)
            spaced_repetition = SpacedRepetitionAlgorithm(db_path)
            print("✅ 自适应推荐引擎初始化成功")
        except Exception as e:
            print(f"⚠️  推荐引擎初始化失败: {str(e)}")
    else:
        print("⚠️  使用简化版推荐引擎")

# ================================================
# 原有API路由
# ================================================

@app.route('/')
def home():
    return jsonify({
        "message": "第二阶段：自适应学习API",
        "version": "2.0.0",
        "features": [
            "智能推荐引擎",
            "间隔重复算法", 
            "学习分析dashboard",
            "个性化学习路径"
        ],
        "endpoints": [
            "GET  /words - 词汇列表",
            "GET  /word/<id> - 词汇详情",
            "POST /api/learning/session/start - 开始学习会话",
            "POST /api/learning/session/end - 结束学习会话",
            "POST /api/learning/session/initial-level - 补写会话的 VKS 初始档位",
            "POST /api/learning/exercise/record - 记录练习结果",
            "POST /api/learning/events/batch - 批量记录学习事件",
            "GET  /api/adaptive/recommendation/<user_id> - 获取个性化推荐",
            "POST /api/adaptive/feedback - 记录推荐反馈",
            "GET  /api/review/user/<user_id>/due - 获取到期复习内容",
            "GET  /api/review/user/<user_id>/round - 混合复习的一轮题",
            "POST /api/review/user/<user_id>/round/status - 没做完的一轮还能不能接着做",
            "GET  /api/analytics/user/<user_id>/dashboard - 获取学习dashboard",
            "GET  /api/stats - 系统统计"
        ]
    })

# HSK 3.0 的一、二级词（scripts/import_hsk12.py 导入，word.hsk_level 是 1、2）。有些词三、四级也有（要、得、可以……），
# 在 word 表里各是一行，内容不同：按汉字找词、从词库里挑词的地方都要分清是哪一边的
BEGINNER_LEVELS = (1, 2)


# 五级起每级自成一边：和低级词写法一样的（喂：接电话、喂饭）各是一行，三、四级的学习者看不到五级的词
UPPER_LEVEL = same_words.UPPER_LEVEL


def is_upper(level):
    return (level or 0) >= UPPER_LEVEL


def words_on_side(beginner):
    """（查 Word 用的条件）一、二级的词；beginner 为假时是三、四级和没有等级的词"""
    level = func.coalesce(Word.hsk_level, 0)
    return level.in_(BEGINNER_LEVELS) if beginner else and_(~level.in_(BEGINNER_LEVELS), level < UPPER_LEVEL)


def same_side(level):
    """（查 Word 用的条件）和这一级在同一边的词"""
    return Word.hsk_level == level if is_upper(level) else words_on_side(level in BEGINNER_LEVELS)


# 单字词里另有一个常用读音的（得 děi / de，还 huán / hái）：自评页只给字的话，学习者会按更熟的那个读音自评，
# 说「会用」，接着第一题就错，入口和复习次数从这里就定错了。这些字自评时带上拼音
AMBIGUOUS_READINGS = frozenset('得还地为过长发差教种角当干倒行重转假空脏省场着背数弹量待只啊')


@app.route('/word/<int:id>', methods=['GET'])
def get_word(id):
    word = Word.query.get_or_404(id)
    examples = Example.query.filter_by(word_id=id).all()
    collocations = Collocation.query.filter_by(word_id=id).all()
    characters = Character.query.filter_by(word_id=id).all()
    
    hanzi = ''.join([char.character for char in characters]) if characters else None
    beginner, upper = word.hsk_level in BEGINNER_LEVELS, is_upper(word.hsk_level)
    known = known_characters(viewer_or_none(), id, characters) if beginner or upper else []
    twins = lower_twins(hanzi, word.hsk_level) if upper and hanzi else []
    readings = lambda pinyin: set(map(review_round.sound_key, review_round.spellings_of(pinyin)))

    word_data = {
        'id': word.id,
        'pinyin': word.pinyin,
        'definition': word.definition,
        'hanzi': hanzi,
        # 五级及以上的词，低级学过这个字的另一个读音（看 kàn、看 kān）也算
        'ambiguousReading': hanzi in AMBIGUOUS_READINGS or any(not readings(pinyin) & readings(word.pinyin) for pinyin, _ in twins),
        # 写法、读音都一样的另一个词（会：can）是什么意思：自评页说清问的不是它
        'notMeaning': (None if beginner else same_words.OTHER_MEANING.get(hanzi) if not upper
                       else next((review_round.first_meaning(meaning) for pinyin, meaning in twins if readings(pinyin) & readings(word.pinyin)), None)),
        'audio': word.audio or '',
        'examples': [
            {
                'sentence': ex.sentence,
                'pinyin': ex.pinyin,
                'translation': ex.translation,
                'audio': ex.audio
            }
            for ex in examples
        ],
        'collocations': [
            {
                'collocation': col.collocation,
                'pinyin': collocation_pinyin(col.collocation),
                'translation': col.translation,
                'audio': col.audio
            }
            for col in collocations
        ],
        'characters': [
            {
                'character': char.character,
                'pinyin': char.pinyin,
                'definition': char.definition,
                'audio': char.audio,
                **({**character_notes(char.character), 'known': known[i]} if beginner else {'known': known[i]} if upper else {})
            }
            for i, char in enumerate(characters)
        ]
    }
    builds = word_builds(hanzi) if beginner else []
    if builds:
        word_data['builds'] = builds
    photo = word_photo(hanzi) if beginner else None
    if photo:
        word_data['photo'] = photo
    notes = word_notes(word)
    if notes:
        word_data['notes'] = notes
    return jsonify(word_data)


def lower_twins(hanzi, level):
    """低于本级、写法一样的词 [(拼音, 释义)]，给五级及以上的词用：教的都是另一个读音或意思，自评时要说清问的不是它"""
    starts = db.session.query(Character.word_id).filter(Character.character == hanzi[0])
    spelled = {}
    for word_id, character in db.session.query(Character.word_id, Character.character).filter(Character.word_id.in_(starts)).order_by(Character.id):
        spelled[word_id] = spelled.get(word_id, '') + character
    return [(pinyin, meaning) for pinyin, meaning in db.session.query(Word.pinyin, Word.definition).filter(
        Word.id.in_([word_id for word_id, text in spelled.items() if text == hanzi]), func.coalesce(Word.hsk_level, 0) < level).order_by(Word.id)]


def stored_notes(word):
    """五级及以上的词的 word.notes，别的词为空"""
    return json.loads(word.notes) if word.notes else {}


def word_notes(word):
    """给学习者看的讲解：tone 语体、use 用法、unlike 和学过的哪个词不同，没有的不带。词页、搭配页、例句页、答错的讲解都用它"""
    return {key: value for key, value in stored_notes(word).items() if key in ('tone', 'use', 'unlike')}

# 发音音频：学习资料制作第 8 步用 Azure 语音生成的 mp3，文件名是内容指纹。不提交（含教材例句的朗读），
# 部署时连同批次素材复制到服务器。库里只存地址，文件按地址从这里读
AUDIO_DIR = os.path.join(basedir, 'data', 'learning_materials', 'audio')
AUDIO_NAME = re.compile(r'^[0-9a-f]{16}\.mp3$')
# 练习题中文选项的发音清单（学习资料制作第 8b 步：{选项原文: 地址}），和音频文件一起复制到服务器。
# 按修改时间缓存，换了清单不用重启
OPTION_AUDIO_MANIFEST = os.path.join(AUDIO_DIR, '选项.json')
_option_audio_cache = {'mtime': None, 'options': {}}
# 一、二级的题另有一份，先查它：同一个字学的读音不同（一、二级的「只」是量词 zhī，上面那份是 zhǐ）
BEGINNER_OPTION_AUDIO_MANIFEST = os.path.join(AUDIO_DIR, '选项-一二级.json')
_beginner_option_audio_cache = {'mtime': None, 'options': {}}
# 搭配的拼音（第 6g 步：{去掉注释和空格的搭配: 拼音行}），同样按修改时间缓存，换了清单不用重启
COLLOCATION_PINYIN_MANIFEST = os.path.join(basedir, 'data', 'learning_materials', '搭配拼音.json')
_collocation_pinyin_cache = {'mtime': None, 'collocations': {}}
# 一、二级的字怎么拆（{字: parts 部件、note 一句讲解、family 同部件的字}）和单字词带出的词（{词: [汉字、拼音、英文]}），
# 由 scripts/import_hsk12.py 生成，提交在仓库里。同样按修改时间缓存
CHARACTER_PARTS_MANIFEST = os.path.join(basedir, 'data', 'character_parts.json')
_character_parts_cache = {'mtime': None, 'characters': {}}
WORD_BUILDS_MANIFEST = os.path.join(basedir, 'data', 'word_builds.json')
_word_builds_cache = {'mtime': None, 'builds': {}}
# 一、二级能拍出来的词的照片（{词: {file, source, author, license}}，AI 画的是 {file, ai}），由 学习资料制作/工具/一二级/配图.py 生成，照片在 public/word-photos/
WORD_PHOTOS_MANIFEST = os.path.join(basedir, 'data', 'word_photos.json')
_word_photos_cache = {'mtime': None, 'photos': {}}
# 一、二级的词的字形题怎么出（手写还是补部件）、补部件和连词成句两种题（{词: {glyph, part, order}}），同样由导入脚本生成。
# 连词成句用的是教材原句，不提交，部署时和素材一起复制到服务器；不在时字形题都手写、不出这两种题，启动时报出来
WORD_QUESTIONS_MANIFEST = os.path.join(basedir, 'data', 'learning_materials', 'hsk12', '词的题目.json')
_word_questions_cache = {'mtime': None, 'words': {}}


def _manifest(path, key, cache):
    """清单文件的内容，文件改了才重新读。不在或读不了时为空"""
    try:
        mtime = os.path.getmtime(path)
        if mtime != cache['mtime']:
            with open(path, encoding='utf-8') as f:
                cache[key] = json.load(f).get(key, {})
            cache['mtime'] = mtime
    except (OSError, ValueError):
        return {}
    return cache[key]


def option_audio(options, word=None):
    """选项里有发音的那些：{选项原文: 地址}。清单不在或读不了时为空，前端改用浏览器朗读。word：考的是哪个词"""
    known = _manifest(OPTION_AUDIO_MANIFEST, 'options', _option_audio_cache)
    if word is not None and word.hsk_level in BEGINNER_LEVELS:
        known = {**known, **_manifest(BEGINNER_OPTION_AUDIO_MANIFEST, 'options', _beginner_option_audio_cache)}
    return {o: known[o] for o in options if isinstance(o, str) and o in known}


def collocation_pinyin(text):
    """一条搭配的拼音行（「改变/gǎibiàn 不/bu 了/liǎo」，写法同例句）；没有时为空，页面不显示"""
    known = _manifest(COLLOCATION_PINYIN_MANIFEST, 'collocations', _collocation_pinyin_cache)
    return known.get(re.sub(r'（[^）]*）|\s+', '', text or ''), '')


def character_notes(character):
    """这个字的部件、讲解、同部件的字，附加在单词接口的 characters[] 上；清单里没有的字、空着的项不带，接口和以前一样"""
    known = _manifest(CHARACTER_PARTS_MANIFEST, 'characters', _character_parts_cache).get(character) or {}
    return {key: known[key] for key in ('parts', 'note', 'family') if known.get(key)}


def viewer_or_none():
    """发请求的人；没带身份、认证库出错认不出来时为 None。只给少了它也能用的地方：词条接口谁都能看"""
    try:
        return get_current_user_from_request()[0]
    except AuthBackendUnavailable:
        return None


def known_characters(user_id, word_id, characters):
    """这个词的各个字（Character 行）是不是在以前学的别的词里学过了 [True/False]，和 characters 一一对应：
    同一个字、读音也相同（觉得的觉 jué、睡觉的觉 jiào 不算）。一、二级的字页只细讲没学过的字，全学过的跳过。
    五级及以上的字标了新意思的（new_sense）还要学过的那个词里释义一字不差才算：书包的包、承包的包是两回事。
    「以前」：这个词自己也学过的，只算比它先学的。学完「你」再学「你好」，两个词互相都有「你」，都算的话，
    回头看哪个词都没有「你」的讲解了"""
    if user_id is None or not characters:
        return [False] * len(characters)
    started = func.coalesce(UserProgress.first_studied, UserProgress.created_at)
    mine = db.session.query(started, UserProgress.id).filter_by(user_id=user_id, word_id=word_id).first()
    learned = set()
    for character, pinyin, definition, *when in (
            db.session.query(Character.character, Character.pinyin, Character.definition, started, UserProgress.id)
            .join(UserProgress, UserProgress.word_id == Character.word_id)
            .filter(UserProgress.user_id == user_id, Character.character.in_({char.character for char in characters}))):
        if mine is None or (when[0] or datetime.min, when[1]) < (mine[0] or datetime.min, mine[1]):
            readings = review_round.character_readings(pinyin)
            learned |= {(character, readings), (character, readings, definition)}
    return [(char.character, review_round.character_readings(char.pinyin), *([char.definition] if char.new_sense else [])) in learned
            for char in characters]


def word_builds(hanzi):
    """单字词带出的词（水 → 水果）；没有时为空，接口不带这一项"""
    return _manifest(WORD_BUILDS_MANIFEST, 'builds', _word_builds_cache).get(hanzi) or []


def word_photo(hanzi):
    """这个词的照片地址；画不出来的词（因为、昨天）没有，接口不带这一项"""
    photo = _manifest(WORD_PHOTOS_MANIFEST, 'photos', _word_photos_cache).get(hanzi)
    return f"/word-photos/{photo['file']}" if photo else None


def word_questions(word, hanzi):
    """这个词的字形题出法和两种新题；三、四级的词（哪怕清单里有同一个汉字词）为空"""
    if word.hsk_level not in BEGINNER_LEVELS:
        return {}
    return _manifest(WORD_QUESTIONS_MANIFEST, 'words', _word_questions_cache).get(hanzi) or {}


def check_word_questions():
    """库里有一、二级的词、题目清单却没有（没跟着素材复制过来、写坏了）：学习者那边没有任何提示，
    只是补部件的都变成手写、复习里少两种题，所以启动时报出来"""
    count = Word.query.filter(words_on_side(True)).count()
    if count and not _manifest(WORD_QUESTIONS_MANIFEST, 'words', _word_questions_cache):
        print(f'❌ 库里有 {count} 个一、二级的词，却读不到它们的题目清单：{WORD_QUESTIONS_MANIFEST}。'
              '补部件、连词成句都不出，字形题全部手写。把这个文件复制过来就好，不用重启', file=sys.stderr)


def answer_audio(audio, options, word):
    """选项里就是这个词本身的（释义题、搭配题的正确答案），用这个词自己的发音：选项清单按原文配音，
    单个多音字只能按最常用的读音读（「还」读 hái），而三级的「还」学的是 huán"""
    hanzi = get_word_hanzi(word.id)
    if word.audio and hanzi in options:
        audio = dict(audio, **{hanzi: word.audio})
    return audio


_OPTION_NOTE = re.compile(r'（[^（）]*词）$')


def shown_options(options, correct_answer, audio):
    """给学习者看的选项和它们的发音。
    去掉「花（动词）」这类词性括注：那是命题时分清多音字、兼类词用的，出现在选项里像漏出来的备注，
    只有干扰项带着，学习者还能据此排除。去掉以后会和别的选项重名的、正确答案自己带着的照原样留着。
    每次打乱顺序：题库里的顺序是固定的，同一道题复习几遍，记住「第四个」就能答对"""
    plain = [_OPTION_NOTE.sub('', o) if isinstance(o, str) else o for o in options]
    named = [(p if o != correct_answer and plain.count(p) == 1 else o, o) for o, p in zip(options, plain)]
    random.shuffle(named)
    return [name for name, _ in named], {name: audio[o] for name, o in named if isinstance(o, str) and o in audio}


def option_meanings(options, correct_answer, level=None):
    """选项里别的词是什么意思 {选项: 短释义}：选错了告诉学习者选的那个词的意思，光说「不对」学不到东西。
    素材里没有的词（没有词义的虚词）、多音字（短释义只对得上一个读音，看不出选项指哪个）不带；
    素材文件不在时一个也不带，题照常出。同形词按出题的等级取义"""
    if level in BEGINNER_LEVELS:
        known = beginner_extras()
        return {o: known[1].meanings[o] for o in options if o != correct_answer and known[1].meanings.get(o)} if known else {}
    materials = round_materials(level)
    if materials is None:
        return {}
    names = {o: _OPTION_NOTE.sub('', o) for o in options if isinstance(o, str) and o != correct_answer}
    return {option: materials.as_option(name) for option, name in names.items()
            if materials.as_option(name) and (name in materials.option_gloss or name not in materials.pinyin_hint)}


_LEVEL_NOTE = re.compile(r'（[^）]*）')
# 题干里的空位：「( )」，填字题括号里有拼音提示
_BLANK = re.compile(r'\([^()]*\)')


def _collocation_key(text):
    """「喜欢（一级） 科学」和题干填上答案的「喜欢 科学」比对：去掉等级说明和空格"""
    return re.sub(r'\s+', '', _LEVEL_NOTE.sub('', text or ''))


def collocation_glosses(word_id):
    """这个词的搭配：{比对用的写法: 英文意思}"""
    return {_collocation_key(c.collocation): c.translation
            for c in Collocation.query.filter_by(word_id=word_id).all() if c.translation}


def collocation_gloss(glosses, stem, answer):
    """搭配题题干下面显示的英文意思。「知道 ( )」后面几乎什么词都能接上，有了「know the reason」
    才只有一个答案说得通（作者 2026-11-05 决定）。题干和搭配表对不上的（论文词库少数几道）不给"""
    return glosses.get(_collocation_key((stem or '').replace('( )', answer or '')))


@app.route('/api/audio/<name>', methods=['GET'])
def get_audio(name):
    """内容指纹作文件名，内容变了文件名就变：浏览器可以长期缓存。只认指纹格式的文件名，读不到目录外的文件"""
    if not AUDIO_NAME.match(name):
        return jsonify({'success': False, 'error': 'Not found'}), 404
    return send_from_directory(AUDIO_DIR, name, mimetype='audio/mpeg', max_age=365 * 24 * 3600)


@app.route('/words', methods=['GET'])
def list_words():
    words = Word.query.all()
    # 汉字由 character 表按插入顺序拼接（word 表历史上没有 hanzi 列）
    hanzi_map = {}
    for char in Character.query.order_by(Character.id).all():
        hanzi_map[char.word_id] = hanzi_map.get(char.word_id, '') + char.character
    words_data = [
        {'id': word.id, 'hanzi': hanzi_map.get(word.id), 'pinyin': word.pinyin, 'definition': word.definition}
        for word in words
    ]
    return jsonify(words_data)

@app.route('/exercise/submit', methods=['POST'])
def submit_exercise():
    data = request.get_json()
    answer = data.get('answer')
    correct_answer = 'D'
    return jsonify({'correct': answer == correct_answer})

# ================================================
# 第一阶段时间追踪API
# ================================================

@app.route('/api/learning/session/start', methods=['POST'])
@require_authentication(allow_url_param=True)
def start_learning_session(current_user_id=None, **kwargs):
    try:
        data = request.get_json()
        
        # 验证权限：确保用户只能为自己创建会话
        request_user_id = data.get('userId')
        if request_user_id and request_user_id != current_user_id:
            return jsonify({
                'success': False,
                'error': 'You can only create your own sessions',
                'code': 'PERMISSION_DENIED'
            }), 403

        def already_started():
            """同一个会话再建一次（前端建成了却没收到响应，或上次失败后重试）：自己的、同一个词的
            就当已经建好，返回成功；别人的拒绝。以前重复插入撞上唯一约束返回 500，前端一直以为
            没建成，之后的作答全被「会话不存在」拒绝"""
            existing = LearningSession.query.filter_by(session_id=data['sessionId']).first()
            if existing is None:
                return None
            if existing.user_id != current_user_id or existing.word_id != data['wordId']:
                return jsonify({
                    'success': False,
                    'error': 'This session belongs to someone else',
                    'code': 'PERMISSION_DENIED'
                }), 403
            return jsonify({
                'success': True,
                'sessionId': data['sessionId'],
                'message': 'Session already started'
            })

        repeated = already_started()
        if repeated is not None:
            return repeated

        # 照推荐开始学的会话绑定那条推荐。只认自己的、针对这个词的推荐；
        # 对不上就当没有，不拒绝建会话
        recommendation = None
        rec_id = data.get('recommendationId')
        if type(rec_id) is int:
            recommendation = db.session.get(AdaptiveRecommendation, rec_id)
            if (recommendation is None or recommendation.user_id != current_user_id
                    or recommendation.target_word_id != data['wordId']):
                recommendation = None

        # VKS 档位只认 A–E（同补写接口）
        initial_level = data.get('initialLevel') if data.get('initialLevel') in VKS_LEVELS else None
        # 使用认证的用户ID
        session = LearningSession(
            session_id=data['sessionId'],
            user_id=current_user_id,  # 使用认证的用户ID
            word_id=data['wordId'],
            session_type=data['sessionType'],
            module_type=data['moduleType'],
            initial_level=initial_level,
            # 开始时间只是记录：格式不对按服务器时间，不回 500（App 补传时先重放建会话，500 会卡住后面所有作答）
            start_time=client_time_value(data.get('startTime')) or datetime.utcnow(),
            device_type=data.get('deviceType', 'web'),
            recommendation_id=recommendation.id if recommendation else None,
            round_started_at=client_time_value(data.get('roundStartedAt')),
        )
        
        try:
            db.session.add(session)
            # 显式 flush：下面的 update 会触发自动 flush，同一会话的两次重试同时到达时，
            # 唯一约束冲突可能在那里抛出，要落在这个 try 里
            db.session.flush()
            # 照推荐建了会话就是采纳了：前端的反馈请求不等待，可能晚到或丢失，这里补上。
            # 条件更新，已有结论（含同时到达的「没采纳」）不改，与反馈接口「第一次为准」一致
            if recommendation is not None:
                AdaptiveRecommendation.query.filter(
                    AdaptiveRecommendation.id == recommendation.id,
                    AdaptiveRecommendation.is_accepted.is_(None),
                ).update({'is_accepted': True, 'actual_choice': f"{data['moduleType']}:{data['wordId']}"},
                         synchronize_session=False)
            if initial_level is not None:
                # 这个词以前学过、练过但没有档位：新会话带进来的档位会改变复习次数（review_state 取最早带档位的一节），
                # 日程按历史重排。同一事务（INSERT 已拿到写锁）
                reschedule_existing(current_user_id, data['wordId'])
            db.session.commit()
        except IntegrityError:
            # 两次重试同时到达，另一次先插进去了
            db.session.rollback()
            repeated = already_started()
            if repeated is not None:
                return repeated
            raise

        return jsonify({
            'success': True,
            'sessionId': data['sessionId'],
            'message': 'Session started successfully'
        })
        
    except Exception as e:
        db.session.rollback()
        return _internal_error('session/start', e)

@app.route('/api/learning/session/end', methods=['POST'])
@require_authentication(allow_url_param=True)
def end_learning_session(current_user_id=None, **kwargs):
    try:
        data = request.get_json()
        
        session = LearningSession.query.filter_by(session_id=data['sessionId']).first()
        if not session:
            return jsonify({'success': False, 'error': 'Session not found'}), 404
        
        # 验证权限：只能结束自己的会话
        if session.user_id != current_user_id:
            return jsonify({
                'success': False,
                'error': 'You can only end your own sessions',
                'code': 'PERMISSION_DENIED'
            }), 403
        
        session.end_time = datetime.fromisoformat(data['endTime'].replace('Z', '+00:00'))
        session.duration_seconds = data['durationSeconds']
        session.active_time_seconds = data.get('activeTimeSeconds')
        session.completed = data.get('completed', True)
        session.updated_at = datetime.utcnow()
        
        db.session.commit()
        
        return jsonify({
            'success': True,
            'message': 'Session ended successfully'
        })
        
    except Exception as e:
        db.session.rollback()
        return _internal_error('session/end', e)

@app.route('/api/learning/session/initial-level', methods=['POST'])
@require_authentication(allow_url_param=True)
def set_session_initial_level(current_user_id=None, **kwargs):
    """给已建好的会话补上 VKS 初始档位。

    追踪器在会话状态从 localStorage 读出时就建会话；本地没有这个词的档位、
    服务器上有（换了设备）时，档位要等服务器状态返回才知道，会话已带着空档位建好。
    只在 initial_level 仍为空时写：它是「开始学这个词时」的自评，不随之后的改动覆盖。
    """
    data = request.get_json(silent=True) or {}
    level = data.get('initialLevel')
    if level not in ('A', 'B', 'C', 'D', 'E'):
        return jsonify({'success': False, 'error': 'initialLevel must be A–E'}), 400

    session = LearningSession.query.filter_by(session_id=data.get('sessionId')).first()
    if session is None:
        return jsonify({'success': False, 'error': 'Session not found', 'code': 'SESSION_NOT_FOUND'}), 404
    if session.user_id != current_user_id:
        return jsonify({
            'success': False,
            'error': 'You can only change your own sessions',
            'code': 'PERMISSION_DENIED'
        }), 403

    try:
        # 写档位的 UPDATE 拿到写锁，重排在同一个事务里提交：中间不会插进别的作答、让这里拿旧历史排的日程盖掉它排的
        updated = LearningSession.query.filter(
            LearningSession.session_id == session.session_id,
            LearningSession.initial_level.is_(None),
        ).update({'initial_level': level, 'updated_at': datetime.utcnow()}, synchronize_session=False)
        if updated:
            # 档位定复习次数（论文表 4.2）：这个词已经有作答时，次数、达标的是哪一节都可能变，日程按历史重排
            db.session.expire_all()  # 上面的批量更新没同步已加载的会话对象
            reschedule_existing(session.user_id, session.word_id)
        db.session.commit()
    except Exception as e:
        db.session.rollback()
        return _internal_error('session/initial-level', e)
    return jsonify({'success': True, 'updated': bool(updated)})


def stored_question_type(word_id, question_id):
    """这个词的这道题是哪种题型，只认服务器自己查得到的；题库里已经没有的、别的词的返回 None"""
    match = _AUTHORED_QUESTION_ID.fullmatch(question_id)
    if match:
        item = db.session.get(ExerciseItem, int(match.group(1)))
        return item.question_type if item is not None and item.word_id == word_id else None
    match = _GENERATED_QUESTION_ID.fullmatch(question_id)
    if match and int(match.group(2)) == word_id:
        return 'fill_word' if match.group(1) == 'sentence' else match.group(1)
    return None


def note_unjudged(session, data, received_at):
    """记下这节里一道判不了分的题（出题以后题目改过），这个词的日程跟着重排（见 review_state）。
    题型以服务器查到的为准，查不到、和客户端说的对不上的不记。记不成不要紧，和以前一样只是少一道题"""
    try:
        question_id = data['questionId']
        kind = stored_question_type(session.word_id, question_id)
        if kind not in REVIEW_QUESTION_TYPES or data.get('questionType') not in (None, kind):
            return
        # 先写再读：拿到写锁以后读的才是最新的，同一节两道题同时到也不会互相盖掉
        LearningSession.query.filter_by(session_id=session.session_id).update(
            {'updated_at': datetime.utcnow()}, synchronize_session=False)
        db.session.refresh(session)
        noted = json.loads(session.unjudged or '{}')
        if question_id not in noted:  # 同一题再交，时间按第一次
            answered = answered_at_value(data.get('endTime'), data.get('sentAt'), received_at) or received_at
            session.unjudged = json.dumps({**noted, question_id: [kind, answered.isoformat(), tz_offset_value(data.get('tzOffset'))]})
            db.session.flush()
            reschedule_existing(session.user_id, session.word_id)
        db.session.commit()
    except Exception as e:
        db.session.rollback()
        print(f"❌ 判不了分的题没记下（{session.session_id}）: {_error_summary(e)}", file=sys.stderr)


def old_round_note(session):
    """混合复习的旧轮次，这个词已经在别的设备上复习完了（见 review_state）：告诉客户端，剩下的不用做了"""
    try:
        state = review_state(session.user_id, session.word_id) if session.round_started_at else None
        return {'superseded': True} if state and session.id in state['old_rounds'] else {}
    except Exception as e:  # 作答已经存好了，推算出错不能变成没存上
        print(f"⚠️  旧轮次查不了（{session.session_id}）: {_error_summary(e)}", file=sys.stderr)
        return {}


# ---- 练习判分以后端为准 ----
# 前端为了即时反馈自己判一遍，提交时也带着对错和答案；入库、累加进度、排复习只认后端按题号重判的结果，
# 不然改一下请求就能把错题记成对、把没学完的词记成达标。题号由出题接口给出：
# 人工命题 authored-<ExerciseItem.id>；程序生成 definition-<词>、collocation-<词>-<序号>、sentence-<词>-1（填词）

# JS 的 String.prototype.trim 去掉的字符：与前端 normaliseAnswer 的去空白一致（Python 的 strip() 不去 U+FEFF，又多去几个控制符）
_JS_TRIM_CHARS = ('\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008'
                  '\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff')
# 题号里的数字只认出题接口生成的写法：不带前导零的 ASCII 数字、不超过 SQLite 整数范围。
# 同一道题不能换个写法（0123、全角数字）当成另一道题，绕过「同一题只算第一次」
_QUESTION_NUMBER = r'[1-9][0-9]{0,17}'
_AUTHORED_QUESTION_ID = re.compile(rf'authored-({_QUESTION_NUMBER})')
_GENERATED_QUESTION_ID = re.compile(
    rf'(definition|collocation|sentence)-({_QUESTION_NUMBER})(?:-({_QUESTION_NUMBER}))?')


def storable_answer(value):
    """半个 emoji（落单的代理字符）存不进库，会一直回 500，前端按顺序重传的队列就卡在这一条；换成问号再存，太长的截断"""
    return value[:500].encode('utf-8', 'replace').decode('utf-8')


def normalise_answer(value):
    """与前端 normaliseAnswer 相同：去首尾空白、全角转半角、全角空格转半角、英文统一小写。
    只吸收输入法差异，不放宽判定"""
    value = value.strip(_JS_TRIM_CHARS)
    value = ''.join(chr(ord(ch) - 0xFEE0) if '\uff01' <= ch <= '\uff5e' else ch for ch in value)
    return value.replace('\u3000', ' ').lower()


def blanked_fill_char(word_id, base_hanzi):
    """程序生成的填词题挖掉词的最后一个字（论文题型规格），返回 (保留的前缀, 挖掉的字)"""
    word_chars = Character.query.filter_by(word_id=word_id).order_by(Character.id.asc()).all()
    if word_chars:
        return ''.join(c.character for c in word_chars[:-1]), word_chars[-1].character
    return '', base_hanzi


# 打出整个词时，带上了旁边的字的（随时 → 随时都）最多多几个字还算对
TYPED_EXTRA_CHARACTERS = 2


def authored_item(question_id):
    match = _AUTHORED_QUESTION_ID.fullmatch(question_id)
    return db.session.get(ExerciseItem, int(match.group(1))) if match else None


def typed_version(item, also):
    """同一题号换了句子或也算对的词，旧轮次不能照新题判。讲解、录音改了不影响作答。"""
    content = json.dumps([item.face, item.stem, item.correct_answer, also], ensure_ascii=False)
    return hashlib.sha256(content.encode()).hexdigest()[:16]


def grade_exercise_answer(word_id, question_id, user_answer):
    """按出题时的答案判一次作答，返回 (题型, 正确答案, 对错)；题号认不出、或不是这个词的题时返回 None。

    选择题和前端一样要与答案完全相同。填词题（打字或手写）按 normalise_answer 比，另一种也对的写法
    （人工填词题的 options，如「师傅 / 师父」的「父」）也算对：手写在前端按笔画判，判对时提交的就是写成的字，
    判错时提交的是笔画配对说明，同样按这条规则判。
    打出整个词的（face 为 typed）空格不管；素材里列的也说得通的词（also）算对，前端本来会请他换一个词、不交上来；
    打的里面含着完整的这个词、最多多出 2 个字的（随时都、采取了）也算对。"""
    item = authored_item(question_id)
    if item is not None:
        if item.word_id != word_id:
            return None
        question_type, correct_answer = item.question_type, item.correct_answer
        accepted = [correct_answer]
        if question_type == 'fill_word' and item.options_json:
            accepted += [o for o in json.loads(item.options_json) if isinstance(o, str)]
        if item.face == 'typed':
            # 素材里也有 GPS、Wi-Fi，和网页一样两边都按输入法规则统一写法。
            def tidy(text):
                return ''.join(ch for ch in normalise_answer(text) if ch not in _JS_TRIM_CHARS)
            typed = tidy(user_answer)
            is_correct = (any(typed == tidy(other) for other in json.loads(item.detail)['also'])
                          or correct_answer in typed and len(typed) - len(correct_answer) <= TYPED_EXTRA_CHARACTERS)
            return question_type, correct_answer, is_correct
    else:
        match = _GENERATED_QUESTION_ID.fullmatch(question_id)
        if not match or int(match.group(2)) != word_id:
            return None
        kind, index = match.group(1), match.group(3)
        # 与出题接口的条件一致：没有单字记录的词不出题；搭配题按序号对应一条搭配；填词题要有包含这个词的例句
        base_hanzi = get_word_hanzi(word_id)
        if not base_hanzi:
            return None
        if kind == 'definition':
            if index is not None:
                return None
            question_type, correct_answer = 'definition', base_hanzi
        elif kind == 'collocation':
            if index is None or not 1 <= int(index) <= Collocation.query.filter_by(word_id=word_id).count():
                return None
            question_type, correct_answer = 'collocation', base_hanzi
        else:
            example = Example.query.filter_by(word_id=word_id).order_by(Example.id.asc()).first()
            if index != '1' or example is None or base_hanzi not in example.sentence:
                return None
            question_type, correct_answer = 'fill_word', blanked_fill_char(word_id, base_hanzi)[1]
        accepted = [correct_answer]
    if question_type == 'fill_word':
        is_correct = normalise_answer(user_answer) in {normalise_answer(a) for a in accepted}
    else:
        is_correct = user_answer == correct_answer
    return question_type, correct_answer, is_correct


# ---- 不计排期的几种题（听音选词、看词选意思；一、二级还有补部件、连词成句）的作答 ----
EXTRA_QUESTION_TYPES = review_round.BEGINNER_QUESTION_TYPES
_EXTRA_QUESTION_ID = re.compile(rf'({"|".join(EXTRA_QUESTION_TYPES)})-({_QUESTION_NUMBER})')
EXTRA_OPTION_MAX_LENGTH = 200


def is_extra_answer(data):
    """这条作答是不是新题的。题号写坏了的也算：和新题有关的失败要走 record_extra_answer，不能回错误码"""
    question_id = data.get('questionId')
    return (data.get('questionType') in EXTRA_QUESTION_TYPES
            or isinstance(question_id, str) and question_id.startswith(tuple(f'{t}-' for t in EXTRA_QUESTION_TYPES)))


def record_extra_answer(session, data, received_at):
    """存一次新题作答，后端判对错；不碰 exercise_record、进度和排期。

    存不了的（认不出的题、选项不合格、素材改过、表没建好、出错）一律答 200 recorded: false，不用错误码：
    手机 App 的补传队列收到带 code 的 400、409、422 或 500 就停在这一条，连论文三种题的作答也传不上来。
    新题只是附加练习，少记一条没关系"""
    def not_recorded(reason):
        print(f"⚠️  新题作答不入库（{reason}）: {str(data.get('questionId'))[:60]!r}")
        return jsonify({'success': True, 'recorded': False, 'reason': reason})

    session_id, word_id = session.session_id, session.word_id
    try:
        if not EXTRA_EXERCISE_SCHEMA_READY:
            return not_recorded('NOT_READY')
        attempt_id = data.get('attemptId')
        if not (isinstance(attempt_id, str) and 0 < len(attempt_id) <= 64):
            attempt_id = None

        def already_recorded():
            return attempt_id is not None and ExtraExerciseRecord.query.filter_by(
                session_id=session_id, attempt_id=attempt_id).first() is not None

        duplicate = {'success': True, 'duplicate': True, 'message': 'Exercise already recorded'}
        if already_recorded():
            return jsonify(duplicate)

        match = _EXTRA_QUESTION_ID.fullmatch(str(data.get('questionId')))
        hanzi = get_word_hanzi(word_id)
        if not match or int(match.group(2)) != word_id or not hanzi:
            return not_recorded('UNKNOWN_QUESTION')
        question_type = match.group(1)

        options = data.get('options')
        selected = data.get('selectedAnswer')
        if selected is None:
            selected = data.get('userAnswer')  # 练习页一直用的字段名
        ordering = question_type == 'order'
        # 连词成句的选项是词块，可以有两块一样的；选的是排好的顺序，块之间一个空格
        if not (isinstance(options, list) and (3 <= len(options) <= 10 if ordering else len(options) == 1 + review_round.DISTRACTORS)
                and all(isinstance(o, str) and 0 < len(o) <= EXTRA_OPTION_MAX_LENGTH for o in options)
                and (ordering or len(set(options)) == len(options))
                and isinstance(selected, str)
                and (sorted(selected.split(' ')) == sorted(options) if ordering else selected in options)):
            return not_recorded('INVALID_OPTIONS')

        word = db.session.get(Word, word_id)
        beginner = word.hsk_level in BEGINNER_LEVELS
        materials = round_materials(word.hsk_level)
        current = word_questions(word, hanzi)
        accepted = []
        if question_type == 'listen':
            answer = hanzi
        elif question_type == 'meaning':
            answer = materials.gloss.get(hanzi) if materials else None
        elif question_type == 'part':
            answer = current['part']['answer'] if 'part' in current else None
        else:
            accepted = [' '.join(tiles) for tiles in (current['order']['tiles'], *current['order']['accept'])] if 'order' in current else []
            answer = accepted[0] if accepted else None
        # 出题以后短释义（部件、词块）改过，或这个词不再考这种题：现在的答案不在当时的选项里，按哪个判都不对
        claimed = data.get('correctAnswer')
        if (answer is None or (sorted(answer.split(' ')) != sorted(options) if ordering else answer not in options)
                or (isinstance(claimed, str) and claimed != answer)):
            return not_recorded('QUESTION_CHANGED')

        version = data.get('materialVersion')
        # 前端带来的是三、四级素材的版本
        if beginner or not (isinstance(version, str) and 0 < len(version) <= 40):
            version = materials.version if materials else None
        is_correct = selected in accepted if ordering else selected == answer
        # 前端说了是不是重考就照它的；没说时按一节只考一道新题推断：这节里已经有过一条的是重考
        if isinstance(data.get('isRetry'), bool):
            is_retry = data['isRetry']
        elif isinstance(data.get('isFirstAttempt'), bool):
            is_retry = not data['isFirstAttempt']
        else:
            is_retry = ExtraExerciseRecord.query.filter_by(session_id=session_id).first() is not None
        db.session.add(ExtraExerciseRecord(
            session_id=session_id,
            word_id=word_id,
            question_type=question_type,
            options=json.dumps(options, ensure_ascii=False),
            selected=selected,
            is_correct=is_correct,
            is_retry=is_retry,
            time_spent_seconds=seconds_value(data.get('responseTimeSeconds')),
            attempt_id=attempt_id,
            answered_at=answered_at_value(data.get('endTime') or data.get('answeredAt'), data.get('sentAt'), received_at),
            created_at=received_at,
            tz_offset=tz_offset_value(data.get('tzOffset')),
            material_version=version,
        ))
        try:
            db.session.flush()
        except IntegrityError:
            # 同一次作答的两个重传同时到达，另一个先插进去了
            db.session.rollback()
            if already_recorded():
                return jsonify(duplicate)
            raise
        # 会话是拿到写锁之前读的：排队等锁的时候账号可能刚删掉。会话没了就不留这一条，不然成了没有主人的记录
        if LearningSession.query.filter_by(session_id=session_id).with_entities(LearningSession.session_id).first() is None:
            db.session.rollback()
            return not_recorded('SESSION_GONE')
        db.session.commit()
        return jsonify({'success': True, 'recorded': True, 'isCorrect': is_correct})
    except Exception as e:
        db.session.rollback()
        print(f"❌ 新题作答没存上（{hide_guest_ids(session_id)}）: {_error_summary(e)}", file=sys.stderr)
        return not_recorded('SERVER_ERROR')


@app.route('/api/learning/exercise/record', methods=['POST'])
@require_authentication(allow_url_param=True)
def record_exercise_result(current_user_id=None, **kwargs):
    # 服务器收到的时间（作答时间从它往回推，见 answered_at_value）：一进来就取，不含查会话、判分的耗时
    received_at = datetime.utcnow()
    try:
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or not isinstance(data.get('sessionId'), str):
            return jsonify({'success': False, 'error': 'sessionId is required'}), 400
        question_id, user_answer = data.get('questionId'), data.get('userAnswer')
        extra_answer = is_extra_answer(data)
        if not extra_answer and (
                not (isinstance(question_id, str) and 0 < len(question_id) <= 50) or not isinstance(user_answer, str)):
            return jsonify({'success': False, 'error': 'questionId and userAnswer must be strings'}), 400
        if not extra_answer:
            user_answer = storable_answer(user_answer)

        # 验证权限：检查session是否属于当前用户
        session = LearningSession.query.filter_by(session_id=data['sessionId']).first()
        # 会话不存在不能当作「通过」：否则任何身份都能往编造的会话里写作答，
        # 也会掩盖会话没建成、作答却「保存成功」的情况
        if session is None:
            return jsonify({
                'success': False,
                'error': 'Session not found',
                'code': 'SESSION_NOT_FOUND'
            }), 404
        if session.user_id != current_user_id:
            return jsonify({
                'success': False,
                'error': 'You can only record answers in your own sessions',
                'code': 'PERMISSION_DENIED'
            }), 403

        if extra_answer:
            return record_extra_answer(session, data, received_at)

        # 作答编号：同一次作答的重传带同一个编号，已经记过就直接答「存好了」
        attempt_id = data.get('attemptId')
        if not (isinstance(attempt_id, str) and 0 < len(attempt_id) <= 64):
            attempt_id = None

        def already_recorded():
            return jsonify({
                'success': True,
                'duplicate': True,
                'message': 'Exercise already recorded',
                **old_round_note(session)
            })

        def recorded_by_twin():
            # 撞上唯一约束后确认真是同一次作答的另一个重传先插进去了；别的约束错误（必填字段为空等）
            # 不能当成「已经存好」，否则作答没入库，前端却删掉了待重传的记录
            return bool(attempt_id) and ExerciseRecord.query.filter_by(
                session_id=data['sessionId'], attempt_id=attempt_id).first() is not None

        if attempt_id and ExerciseRecord.query.filter_by(
                session_id=data['sessionId'], attempt_id=attempt_id).first() is not None:
            return already_recorded()

        item = authored_item(question_id)
        face = item.face if item else None
        graded = grade_exercise_answer(session.word_id, question_id, user_answer)
        if graded is None:
            # 不是这节练习那个词的题（演示页的假题、题库改过以后排队重传的旧题号）：判不了分，不入库，
            # 也就不算进度和复习。仍答成功：前端把没存上的作答按顺序排队重传，回错误会让这一条永远卡住后面的作答
            print(f"⚠️  认不出的题号，作答不入库: {question_id!r}")
            note_unjudged(session, data, received_at)
            return jsonify({
                'success': True,
                'recorded': False,
                'code': 'UNKNOWN_QUESTION',
                'message': 'Not a question for this session; answer not recorded'
            })
        question_type, correct_answer, is_correct = graded
        # 前端提交时带着出题时的答案：和库里现在的不同，说明出题以后题库改过这道题（部署了新素材），
        # 学习者是照旧答案作答的，按新答案判会把对的记成错。这条不入库，同样答成功免得卡住重传队列。
        # 这个字段只用来拒收、不会让作答变成「对」，改请求得不到好处；不带它就按现在的答案判。
        # 题型也一样：素材更新时删掉的题，编号可能被新插入的另一种题型复用（SQLite 会复用最大编号），答案碰巧相同
        claimed_answer, claimed_type = data.get('correctAnswer'), data.get('questionType')
        # 老轮次没存版本，照旧只核对答案和题型
        version_changed = 'contentVersion' in data and (
            face != 'typed' or data['contentVersion'] != typed_version(item, json.loads(item.detail)['also']))
        if (version_changed or (isinstance(claimed_answer, str) and claimed_answer != correct_answer)
                or (isinstance(claimed_type, str) and claimed_type != question_type)):
            print(f"⚠️  出题以后题目改过，作答不入库: {question_id!r}")
            note_unjudged(session, data, received_at)
            return jsonify({
                'success': True,
                'recorded': False,
                'code': 'QUESTION_CHANGED',
                'message': 'This question has changed since it was shown; answer not recorded'
            })
        if data.get('isCorrect') is not is_correct:
            print(f"⚠️  前端判分与后端不一致，按后端记: {question_id!r}")

        # 时间格式不对：以前在入库时抛异常、回 500，App 当成暂时失败一直重试，卡住后面所有作答。
        # 开始时间（必填列）不对就回 400（只带 error，App 当拒收删掉）；结束时间可以为空
        question_start = client_time_value(data.get('startTime'))
        if question_start is None:
            return jsonify({'success': False, 'error': 'startTime must be an ISO date-time string'}), 400
        record_fields = dict(
            attempt_id=attempt_id,
            session_id=data['sessionId'],
            question_id=question_id,
            question_type=question_type,
            question_content=data.get('questionContent'),
            user_answer=user_answer,
            correct_answer=correct_answer,
            is_correct=is_correct,
            confidence_level=confidence_value(data.get('confidenceLevel')),
            question_start_time=question_start,
            question_end_time=client_time_value(data.get('endTime')),
            response_time_seconds=seconds_value(data.get('responseTimeSeconds')),
            hesitation_count=hesitation_value(data.get('hesitationCount')),
            attempt_count=data.get('attemptCount', 1),
            is_first_attempt=data.get('isFirstAttempt', True),
            created_at=received_at,
            # 补传、乱序到达的作答按它排先后、算到期（见 review_state）；客户端没报发送时间时为空
            answered_at=answered_at_value(data.get('endTime'), data.get('sentAt'), received_at),
            tz_offset=tz_offset_value(data.get('tzOffset')),
            face=face,
            hint_used=data.get('hintUsed') is True if face == 'typed' else None,
        )
        exercise = ExerciseRecord(**record_fields)
        
        # 作答、进度累加、复习调度在同一个事务里，且第一条语句就是这条 INSERT：
        # SQLite 从这里起持有写锁直到提交，同一用户的并发提交只能排队，后到的请求
        # 读到的是先到者提交后的作答与进度，不会拿旧值覆盖新日程。
        db.session.add(exercise)
        try:
            db.session.flush()
        except IntegrityError:
            # 同一次作答的两个重传同时到达，另一个先插进去了
            db.session.rollback()
            if recorded_by_twin():
                return already_recorded()
            raise
        # 会话行是拿到写锁之前读的：补写这节档位的请求可能就在这期间提交，review_state 查到这一行时拿的是这个已加载的对象；
        # 访客注册时数据并进正式账号（merge_guest_into_user）也可能在这期间提交，进度要记到会话现在的主人名下
        db.session.refresh(session, attribute_names=['initial_level', 'user_id', 'word_id'])

        # 同一会话里这道题已经交过（双击、重放）：只留原始记录，不再累加进度、不重排日程
        is_replay = ExerciseRecord.query.filter(
            ExerciseRecord.session_id == data['sessionId'],
            ExerciseRecord.question_id == question_id,
            ExerciseRecord.id < exercise.id,
        ).first() is not None

        if not is_replay:
            # 进度累加、重排、推荐效果出错（程序错误）都不能连累作答本身：各自在保存点里做，出错只撤销那一段
            progress = None
            try:
                with db.session.begin_nested():
                    # 累加论文表 4.3 的特征列
                    progress = accumulate_exercise_into_progress(
                        session.user_id,
                        session.word_id,
                        question_type,
                        is_correct,
                        exercise.answered_at or received_at,
                    )
            except Exception as e:
                progress = None
                print(f"❌ 用户进度累加失败（{hide_guest_ids(session.user_id)} 词 {session.word_id}）: {_error_summary(e)}",
                      file=sys.stderr)
                progress = recover_progress(session.user_id, session.word_id)
            if progress is not None:
                reschedule_or_make_due(progress, lambda: schedule_review_from_session(session, progress))
            try:
                with db.session.begin_nested():
                    score_recommendation_from_session(session)
            except Exception as e:
                print(f"⚠️  推荐效果更新失败: {_error_summary(e)}")

        try:
            db.session.commit()
        except IntegrityError:
            db.session.rollback()
            if recorded_by_twin():
                return already_recorded()
            raise
        
        return jsonify({
            'success': True,
            'message': 'Exercise recorded successfully',
            'isCorrect': is_correct,
            **old_round_note(session)
        })
        
    except Exception as e:
        db.session.rollback()
        return _internal_error('exercise/record', e)


# 异常摘要 _error_summary、通用错误响应 _internal_error：见 api_errors.py


@app.route('/api/learning/events/batch', methods=['POST'])
@require_authentication(allow_url_param=True)
def record_batch_events(current_user_id=None, **kwargs):
    """批量记录学习事件（页面停留、点击、音频播放等）。

    同一批重传不重复记：响应在路上丢了、页面把请求掐断时，服务器可能已经存好，客户端会原样再发一次。
    同一会话里类型、对象、内容、页面和发生时刻（毫秒）都相同的算同一条。同一批里本来就有几条一样的，
    按条数比：库里已有几条就跳过几条
    """
    try:
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({'success': False, 'error': 'Request body must be a JSON object'}), 400
        session_id = data.get('sessionId')
        # 不给默认值：漏传整个 events 时回 400，不能回「成功，记了 0 条」让客户端以为送到了
        events = data.get('events')
        
        if not session_id:
            return jsonify({'success': False, 'error': 'sessionId is required'}), 400
        if not isinstance(session_id, str) or not isinstance(events, list):
            return jsonify({'success': False, 'error': 'sessionId must be a string and events a list'}), 400
        # 每条事件都要是对象、带字符串 type：不然到提交时才撞非空约束，整批回滚成 500；
        # 或者被下面逐条跳过，客户端却收到「成功」
        def valid_event(event):
            return (isinstance(event, dict) and isinstance(event.get('type'), str) and bool(event['type'])
                    and all(event.get(k) is None or isinstance(event.get(k), str) for k in ('target', 'pageUrl', 'timestamp')))
        if not all(valid_event(event) for event in events):
            return jsonify({'success': False, 'error': 'Each event must be an object with a string type'}), 400

        # 此前不认证也不查归属：知道 sessionId 就能往别人的会话里写伪造事件，
        # 编一个不存在的 sessionId 也能写进孤立事件
        session = LearningSession.query.filter_by(session_id=session_id).first()
        if session is None:
            return jsonify({'success': False, 'error': 'Session not found', 'code': 'SESSION_NOT_FOUND'}), 404
        if session.user_id != current_user_id:
            return jsonify({'success': False, 'error': 'You can only record events in your own sessions', 'code': 'PERMISSION_DENIED'}), 403
        
        if not events:
            return jsonify({'success': True, 'message': 'No events to record', 'count': 0})
        
        rows = []
        for event in events:
            try:
                sent_at = event_timestamp(event.get('timestamp'))
                rows.append((sent_at is not None, LearningEvent(
                    session_id=session_id,
                    event_type=event.get('type', 'unknown'),
                    target=event.get('target'),
                    # 0、false、空对象照实存：都记成空的话，查重时会把内容不同的两条当成一条
                    event_data=json.dumps(event['data']) if event.get('data') is not None else None,
                    page_url=event.get('pageUrl'),
                    timestamp=sent_at or datetime.utcnow()
                )))
            except Exception as e:
                print(f"⚠️  跳过无效事件: {_error_summary(e)}")
                continue

        def same_event(e):
            return (e.event_type, e.target, e.event_data, e.page_url, e.timestamp)

        recorded_count = duplicates = 0
        # 查重和写入之间不能插进另一个请求（重传时第一次的可能还在处理）。后端只有一个工作进程，进程内的锁就够
        with _event_write_lock:
            times = [row.timestamp for timed, row in rows if timed]
            already = Counter(same_event(e) for e in LearningEvent.query.filter(
                LearningEvent.session_id == session_id,
                LearningEvent.timestamp.between(min(times), max(times)))) if times else Counter()
            for timed, row in rows:
                # 没带时刻的（时刻是现在补的）没法认出重复，照记
                if timed and already[same_event(row)] > 0:
                    already[same_event(row)] -= 1
                    duplicates += 1
                    continue
                db.session.add(row)
                recorded_count += 1
            db.session.commit()

        return jsonify({
            'success': True,
            'message': f'Recorded {recorded_count} events',
            'count': recorded_count,
            'duplicates': duplicates
        })
        
    except HTTPException:
        # 客户端的错：请求体没收完就断开（关页面、关浏览器时正在上传）会抛 ClientDisconnected。
        # 原来被下面的兜底记成 500；它本是 400，照原样交给 Flask
        db.session.rollback()
        raise
    except Exception as e:
        print(f"❌ 批量事件写入失败: {_error_summary(e)}")
        db.session.rollback()
        return jsonify({'success': False, 'error': 'Could not save events'}), 500


def pick_questions(items, limit, type_of):
    """从按出题顺序排好的题里选 limit 道，按原顺序返回：先保证每种题型够练一次（搭配两道、其余一道，
    同 question_requirements），再按原顺序补满。直接截断会让题多的词（如「感觉」8 道、「当」7 道）
    排不到排在最后的填词题、搭配只出一道：学习期要练的题型出不来，巩固期一节答不全、升不了档"""
    need = {'collocation': 2}
    picked, counts = [], {}
    # 先每种题型各一道，再补够第二道搭配：题数上限很小（如 3）时也先保住每种题型，不让第二道搭配挤掉填词
    for round_need in (lambda kind: 1, lambda kind: need.get(kind, 1)):
        for item in items:
            kind = type_of(item)
            if counts.get(kind, 0) < round_need(kind) and not any(item is p for p in picked):
                counts[kind] = counts.get(kind, 0) + 1
                picked.append(item)
    picked += [item for item in items if not any(item is p for p in picked)]
    kept = picked[:limit]
    return [item for item in items if any(item is k for k in kept)]


def hide_answer(definition, answer):
    """释义题的题干是英文释义，有几个词的释义带着用法例子（「把 + noun + verb」「e.g. 网上购物」），
    里面就有答案，不用懂意思也能选对：换成横线。词页上的释义照常显示"""
    return definition.replace(answer, '___') if definition and answer else definition


# 没有现成练习题的 3 个词，选项由程序抽，会抽到「帽子」「声音」这种一眼就能排除的词：
# 和别的选择题一样，用同类、意思不同的词（学习资料制作/制作流程.md 第 6e 步）
FIXED_DISTRACTORS = {
    '以为': ['知道', '记得', '担心'],
    '因为': ['虽然', '如果', '但是'],
    '所以': ['但是', '虽然', '如果'],
}

# 一节练习几道题、选择题几个选项（练习页一直按这两个数取）。混合复习用同样的数，出的题才和单词复习时一道不差
EXERCISE_QUESTION_LIMIT = 5
EXERCISE_OPTION_COUNT = 4


@app.route('/api/learning/word/<int:word_id>/exercises', methods=['GET'])
def get_word_exercises(word_id):
    """为指定词汇生成练习题集"""
    word = db.session.get(Word, word_id)
    if not word:
        return jsonify({'success': False, 'error': 'Word not found'}), 404

    try:
        question_limit = max(1, min(int(request.args.get('limit', EXERCISE_QUESTION_LIMIT)), 10))
    except (TypeError, ValueError):
        question_limit = EXERCISE_QUESTION_LIMIT

    try:
        desired_option_count = max(2, min(int(request.args.get('options', EXERCISE_OPTION_COUNT)), 6))
    except (TypeError, ValueError):
        desired_option_count = EXERCISE_OPTION_COUNT

    # 没有 character 行的词，get_word_hanzi 会回退到 pinyin 列，正确答案就成了
    # 'fāshēng'、'突然 tūrán' 这类畸形串。干扰项已被过滤成纯汉字，正确答案反而
    # 变成唯一的「拼音格式」异类——学习者不用认词、只看格式就能选中。
    # 这类词（id 2..15）本来也进不了推荐链路，直接不出题。
    if Character.query.filter_by(word_id=word.id).count() == 0:
        return jsonify({
            'success': False,
            'error': 'No exercises available for this word'
        }), 404

    # 客户端认得哪些新题（can=listen,part,order）。没说的（旧版 App）只给论文的三种题，手写题也不带补部件
    can = declared_types() - ({'listen'} if quiet_now() else set())

    # 学习期的复习只出还需复习的题型（论文表 4.2）。出题接口不要求登录，认得出身份
    # （登录或访客 cookie）且这个词有未完成的复习计划时才筛选
    review_types = None
    seen = []  # 这个词以前考过的新题
    plan = None  # 五级及以上的词这次怎么出
    try:
        viewer_id, _ = get_current_user_from_request()
        plan = upper_plan(viewer_id, word, can)
        if viewer_id:
            review_types = remaining_review_types(viewer_id, word.id)
            if can and word.hsk_level in BEGINNER_LEVELS:
                seen = extra_history(viewer_id, [word.id]).get(word.id, [])
                if (review_state(viewer_id, word.id) or {'pending': True})['pending'] == []:
                    can -= {'listen', 'order'}
    except AuthBackendUnavailable:
        # 认证库出错时认不出是谁：不能当成「没有复习计划」出全部题型，交给统一的 503
        raise
    except Exception as e:
        print(f"⚠️  读取复习计划失败: {_error_summary(e)}")

    data = word_exercise_set(word, review_types, question_limit, desired_option_count, can, plan)
    if data is None:
        return jsonify({'success': False, 'error': 'No exercises available for this word'}), 404
    if word.hsk_level in BEGINNER_LEVELS and 'questions' in data:
        data['questions'] = first_practice(word, data['word'], data['questions'], can - {kind for kind, _ in seen})
        # 整词的拼音：词条接口出错时，补部件的题面要用
        data['pinyin'] = word.pinyin
    if is_upper(word.hsk_level):
        # 打出整个词答错以后要给拼音，答错的讲解里有 notes：同样不等词条接口
        data.update(pinyin=word.pinyin, notes=word_notes(word))
    return jsonify({'success': True, 'data': data})


def declared_types():
    """请求里 can= 列出的、客户端认得的新题。sentence、typed 是五级及以上的。不认得的名字不管"""
    return {kind for kind in request.args.get('can', '').split(',') if kind in review_round.BEGINNER_QUESTION_TYPES or kind in UPPER_FACES}


def quiet_now():
    """quiet=1：学习者说了现在不方便听。不出听音题，另加的题在其余几种里轮；不带的话每次都先轮到听音，
    前端换成看词选意思，补部件、连词成句永远轮不到"""
    return request.args.get('quiet') == '1'


def order_payload(word, hanzi):
    """连词成句这道题，带上整句的拼音、英文和录音；这个词没有时为 None。选项（打乱的词块）由前端排：
    重考时还要另打乱一次，规则只写一处。
    order 里 pinyin 是整句的拼音行；tilePinyin 是各词块的，和 tiles 一一对应，target 是要考的词在第几块（从 0 起，
    答完以前不标它的拼音），这两样来自清单，对不出来的没有（scripts/import_hsk12.py 的 tile_notes）"""
    order = word_questions(word, hanzi).get('order')
    if not order:
        return None
    example = Example.query.filter_by(word_id=word.id, sentence=order['sentence']).first()
    return {
        'id': f'order-{word.id}',
        'type': 'order',
        'question': order['translation'],
        'options': order['tiles'],
        'correctAnswer': ' '.join(order['tiles']),
        'order': {**order, 'pinyin': example.pinyin if example else '', 'audio': (example.audio if example else '') or ''},
    }


def shown_part(part):
    """补部件给前端的样子：四个部件每次换个先后，不能靠记位置（别的选项同样，见 shown_options）"""
    return {**part, 'options': random.sample(part['options'], len(part['options']))}


def part_payload(word, hanzi):
    """单独的补部件题（平时手写的字，复习里才出）；这个词没有、字形题本来就是补部件的为 None"""
    questions = word_questions(word, hanzi)
    part = questions.get('part')
    if not part or (questions['glyph']['mode'] == 'part' and questions['glyph']['char'] == part['char']):
        return None
    part = shown_part(part)
    return {
        'id': f'part-{word.id}',
        'type': 'part',
        'question': hanzi,
        'options': [option['part'] for option in part['options']],
        'correctAnswer': part['answer'],
        'part': part,
    }


def first_practice(word, hanzi, questions, can):
    """一、二级第一次练习的题：最前面加一道听音选词；没有搭配题的词（代词、语气词）换成一道连词成句，放在字形题前面。
    两种都不计掌握度、复习次数和排期（作答另存，见 record_extra_answer）。can：要加的题型。
    附加的题哪里出错都只是少一道，论文的几种照常做"""
    questions = list(questions)
    try:
        if not EXTRA_EXERCISE_SCHEMA_READY:
            return questions
        if 'order' in can and not any(q['type'] == 'collocation' for q in questions):
            order = order_payload(word, hanzi)
            at = next((i for i, q in enumerate(questions) if q['type'] == 'fill_word'), len(questions))
            if order:
                questions.insert(at, order)
        known = beginner_extras() if 'listen' in can else None
        if known:
            lexicon, materials = known
            listen = review_round.BeginnerQuestions(materials, lexicon, [], [hanzi]).listen(word.id)
            if listen:
                questions.insert(0, {
                    'id': listen['id'],
                    'type': 'listen',
                    'question': '',
                    'audio': listen['audio'],
                    'options': [o['text'] for o in listen['options']],
                    'optionAudio': {o['text']: o['audio'] for o in listen['options'] if o['audio']},
                    'optionMeaning': {o['text']: o['meaning'] for o in listen['options'] if o['meaning'] and o['text'] != hanzi},
                    'optionPinyin': {o['text']: o['pinyin'] for o in listen['options'] if 'pinyin' in o},
                    'correctAnswer': listen['answer'],
                })
        return questions
    except Exception as e:
        db.session.rollback()
        print(f"❌ 第一次练习的新题没配出来（{word.id}）: {_error_summary(e)}", file=sys.stderr)
        return questions


# 五级及以上的词只在复习里出的两种题（ExerciseItem.face），客户端用 can= 报了认得才出
UPPER_FACES = frozenset(('sentence', 'typed'))


def upper_plan(user_id, word, can):
    """五级及以上的词这次按第几次复习出题。低级的词、两种新题都不认得的客户端（旧版 App）为 None：按旧题型出。
    reviews：这个词做完过几次复习（学习期的加巩固期的），第一次练习还没做完的为 None；
    missed：上一次打整词，第一下就打错了，这次一开始就给第一个字"""
    if not is_upper(word.hsk_level) or not can & UPPER_FACES:
        return None
    state = review_state(user_id, word.id) if user_id else None
    if state is None or state['pending']:
        return {'can': can, 'reviews': None, 'missed': False}
    # 弱网时照打的推算时间可能早于首答。每节先按入库顺序取首答，再按作答时间找最近一节。
    firsts = (db.session.query(func.min(ExerciseRecord.id))
              .join(LearningSession, LearningSession.session_id == ExerciseRecord.session_id)
              .filter(LearningSession.user_id == user_id, LearningSession.word_id == word.id, ExerciseRecord.face == 'typed')
              .group_by(ExerciseRecord.session_id))
    last = (db.session.query(ExerciseRecord.is_correct).filter(ExerciseRecord.id.in_(firsts))
            .order_by(answer_time_column().desc(), ExerciseRecord.id.desc()).first())
    return {'can': can, 'reviews': state['reviews_done'] + state['consolidation_reviews'],
            'missed': last is not None and not last.is_correct}


def upper_items(word, review_types, plan):
    """五级及以上的词这次出哪几道（ExerciseItem），按出题的先后。
    第一次练习：意思 1、搭配 2、补字 1（第三条搭配只在词的搭配页和以后的复习里）。
    复习：搭配题位一道没见过的句子、一道搭配，填空题位会用的词改成打出整个词；都随复习次数轮着来。打整词和句子选词不能是同一句：
    选项里就有答案。要自己想的排在前面，选项才不会先把答案露出来"""
    rows = {}
    for item in ExerciseItem.query.filter_by(word_id=word.id).order_by(ExerciseItem.source_slide, ExerciseItem.id):
        rows.setdefault(item.face or item.question_type, []).append(item)
    plain = {kind: rows.get(kind, []) for kind in REVIEW_QUESTION_TYPES}
    sentences = rows.get('sentence', []) if 'sentence' in plan['can'] else []
    turn = plan['reviews']
    # 平常的题里没有的题型（反而没有搭配）不在复习计划里，每次复习都可以出；计划里的只出还要复习的
    wanted = lambda kind: not review_types or kind in review_types or (turn is not None and not plain[kind])

    def in_turn(items, start):
        return [items[(start + i) % len(items)] for i in range(len(items))]

    definition, fill = plain['definition'][:1], plain['fill_word'][:1]
    if turn is None:
        typed, collocation = [], plain['collocation'][:2]
    else:
        typed = rows.get('typed', []) if 'typed' in plan['can'] and turn >= 1 and stored_notes(word).get('tier') == 'use' and wanted('fill_word') else []
        typed = in_turn(typed, turn - 1)[:1]
        same = [json.loads(item.detail)['sentence'] for item in typed]
        fresh = [item for item in in_turn(sentences, turn) if json.loads(item.detail)['sentence'] not in same]
        collocation = (fresh[:1] + in_turn(plain['collocation'], turn + 2) + fresh[1:])[:2]
    picked = [*typed, *(item for kind, items in (('definition', definition), ('collocation', collocation), ('fill_word', [] if typed else fill))
                        if wanted(kind) for item in items)]
    return picked or [*definition, *collocation, *fill]


def face_fields(item, plan):
    """只在复习里出的两种题比平常的多带的：face、整句、英文、录音。句子选词的英文答完才显示（题面不给英文）；
    打整词的 also 是也说得通的词（请他换一个，不算错），startWithHint 为真时一开始就给第一个字"""
    detail = json.loads(item.detail)
    fields = {'face': item.face, 'sentence': detail['sentence'], 'translation': detail['translation'], 'audio': detail['audio']}
    if item.face == 'typed':
        fields.update(also=detail['also'], startWithHint=plan['missed'], contentVersion=typed_version(item, detail['also']))
    return fields


def word_exercise_set(word, review_types, question_limit=EXERCISE_QUESTION_LIMIT,
                      desired_option_count=EXERCISE_OPTION_COUNT, can=frozenset(), plan=None):
    """这个词的一组练习题（单词练习接口和混合复习共用）。review_types：只出这些题型，None 是全出。
    can：客户端认得的新题，一、二级的字形题按它带不带补部件。plan：五级及以上的词这次怎么出（upper_plan）。
    调用前先确认词有单字记录；一道题也出不了时返回 None"""
    def get_word_hanzi(w):
        chars = Character.query.filter_by(word_id=w.id).order_by(Character.id.asc()).all()
        return ''.join([c.character for c in chars]) if chars else w.pinyin

    base_hanzi = get_word_hanzi(word)

    # 优先使用现成的题（随素材导入的）：干扰项逐题挑过，
    # 填词题挖的也是词中一个字。查不到才回落到下面的程序生成逻辑。
    authored = (
        plain_items([word.id])
        .order_by(ExerciseItem.question_type.desc(), ExerciseItem.id.asc())
        .all()
    )
    if review_types:
        authored = [it for it in authored if it.question_type in review_types] or authored
    if authored:
        type_order = {'definition': 0, 'collocation': 1, 'fill_word': 2}
        sort_key = lambda it: (type_order.get(it.question_type, 9), it.id)
        authored.sort(key=sort_key)
        selected = pick_questions(upper_items(word, review_types, plan) if plan else authored, question_limit, lambda it: it.question_type)
        glosses = collocation_glosses(word.id)
        beginner = word.hsk_level in BEGINNER_LEVELS
        glyph = word_questions(word, base_hanzi)
        # 一、二级：题干里的每个词上面标拼音，用例句、搭配现成的拼音行
        sentences = {_collocation_key(e.sentence): e for e in Example.query.filter_by(word_id=word.id)} if beginner else {}
        questions = []
        for index, item in enumerate(selected, start=1):
            options = json.loads(item.options_json) if item.options_json else []
            audio = answer_audio(option_audio(options, word), options, word)
            # 填词题的 options 是另一种也对的写法，不是选项
            if item.question_type != 'fill_word':
                options, audio = shown_options(options, item.correct_answer, audio)
            question = {
                'id': f'authored-{item.id}',
                'type': item.question_type,
                'question': (hide_answer(item.stem, item.correct_answer)
                             if item.question_type == 'definition' else item.stem),
                'options': options,
                'optionAudio': audio,
                'optionMeaning': {} if item.question_type == 'fill_word' else option_meanings(options, item.correct_answer, word.hsk_level),
                'correctAnswer': item.correct_answer,
                'feedback': f"正确答案：{item.correct_answer}（选自{item.source_deck}）"
            }
            if item.question_type == 'collocation':
                question['gloss'] = collocation_gloss(glosses, item.stem, item.correct_answer)
            if beginner and item.question_type != 'definition':
                whole = _BLANK.sub(item.correct_answer, item.stem)
                sentence = sentences.get(_collocation_key(whole))
                question['reading'] = collocation_pinyin(whole) if item.question_type == 'collocation' else (sentence.pinyin or '' if sentence else '')
                # 填字题答题前就写整句的英文：跟着题一起给，不等词条接口（来晚了格子会往下跳，出错了就没有）
                if item.question_type == 'fill_word' and sentence and sentence.translation:
                    question['translation'] = sentence.translation
            if 'part' in can and item.question_type == 'fill_word' and 'part' in glyph and glyph['glyph'] == {
                    'char': item.correct_answer, 'mode': 'part'}:
                question['part'] = shown_part(glyph['part'])
            if item.face:
                question.update(face_fields(item, plan))
            questions.append(question)
        return {
            'wordId': word.id,
            'word': base_hanzi,
            'definition': word.definition,
            'questions': questions,
            'source': 'authored',
            'reviewTypes': sorted(review_types) if review_types else None
        }

    def build_options():
        if base_hanzi in FIXED_DISTRACTORS:
            fixed = [base_hanzi, *FIXED_DISTRACTORS[base_hanzi]][:desired_option_count]
            random.shuffle(fixed)
            return fixed
        candidates = {base_hanzi}
        # 只从「有 character 行」的词里抽干扰项。无素材的词 get_word_hanzi 会回退到
        # pinyin 列，渲染出 'fāshēng'、'突然 tūrán' 这类畸形选项，格式上一眼就不是
        # 答案，会把四选一退化成二三选一，损害测量效度。
        words_with_chars = db.session.query(Character.word_id).distinct()
        random_candidates = (
            Word.query.filter(Word.id != word.id, Word.id.in_(words_with_chars), same_side(word.hsk_level))
            .order_by(db.func.random())
            .limit(desired_option_count * 2)
            .all()
        )
        for candidate in random_candidates:
            cand_hanzi = get_word_hanzi(candidate)
            if cand_hanzi:
                candidates.add(cand_hanzi)
            if len(candidates) >= desired_option_count:
                break

        option_list = list(candidates)
        random.shuffle(option_list)
        return option_list[:desired_option_count]

    options = build_options()
    questions = []

    # 释义题的干扰项优先放易混淆词对里的「搭档」（以为↔认为、因为↔所以）：论文原题的
    # 干扰项特意选形近、义近的词，随机抽来的词一眼就能排除。英文释义能区分两者，
    # 所以只用在释义题；搭配题不放——「还 ( )」填以为、认为都通，会出成歧义题。
    definition_options = list(options)
    partner = db.session.execute(text("""
        SELECT CASE WHEN word1_id = :wid THEN word2_id ELSE word1_id END
        FROM confusable_pairs WHERE word1_id = :wid OR word2_id = :wid
        ORDER BY id LIMIT 1
    """), {'wid': word.id}).scalar()
    partner_word = Word.query.get(partner) if partner else None
    partner_hanzi = get_word_hanzi(partner_word) if partner_word else None
    if (partner_hanzi and partner_hanzi != base_hanzi and partner_hanzi not in definition_options
            and Character.query.filter_by(word_id=partner).count() > 0):
        distractors = [o for o in definition_options if o != base_hanzi]
        if distractors:
            definition_options[definition_options.index(distractors[0])] = partner_hanzi
            random.shuffle(definition_options)

    questions.append({
        'id': f'definition-{word.id}',
        'type': 'definition',
        'question': hide_answer(word.definition, base_hanzi),
        'options': definition_options,
        'optionAudio': answer_audio(option_audio(definition_options, word), definition_options, word),
        'optionMeaning': option_meanings(definition_options, base_hanzi),
        'correctAnswer': base_hanzi,
        'feedback': f"正确答案：{base_hanzi}。释义：{word.definition}"
    })

    # 先生成全部候选，按复习题型筛选后再选到题数上限（pick_questions：先保证每种题型够练一次，再按原顺序补满）。
    # 边生成边截断时搭配多的词永远轮不到填词题，复习要练填词也出不来，巩固期一节答不全、升不了档
    collocations = (
        Collocation.query.filter_by(word_id=word.id)
        .order_by(Collocation.id.asc())
        .all()
    )
    for index, collocation in enumerate(collocations, start=1):
        placeholder = collocation.collocation.replace(base_hanzi, ' ( ) ')
        if placeholder == collocation.collocation:
            placeholder = collocation.collocation
        questions.append({
            'id': f'collocation-{word.id}-{index}',
            'type': 'collocation',
            'question': placeholder,
            'options': options,
            'optionAudio': answer_audio(option_audio(options, word), options, word),
            'optionMeaning': option_meanings(options, base_hanzi),
            'correctAnswer': base_hanzi,
            'gloss': collocation.translation or None,
            'feedback': f"原搭配：{collocation.collocation}；翻译：{collocation.translation}"
        })

    example = (
        Example.query.filter_by(word_id=word.id)
        .order_by(Example.id.asc())
        .first()
    )
    if example:
        # 论文题型规格：填词题挖掉词中的「一个字」而非整词（对照 word 1 的原型题
        # '不愿意发 ( ) 的事情终于出现了。' -> 答案 '生'）。挖整词会把「单字填空」
        # 退化成「整词书写」，与 §6.3 的填词题习得分析不符。作答时后端也按这个函数判分
        kept_prefix, blanked_char = blanked_fill_char(word.id, base_hanzi)

        sentence_placeholder = example.sentence.replace(
            base_hanzi, f'{kept_prefix} ( ) ', 1
        )
        # 例句里找不到该词形时无法挖空，宁可不出这道题，也不要出一道
        # 无处填写、学习者必然答错的题去污染正确率数据。
        if sentence_placeholder != example.sentence:
            questions.append({
                'id': f'sentence-{word.id}-1',
                'type': 'fill_word',
                'question': sentence_placeholder,
                'options': [],
                'correctAnswer': blanked_char,
                'feedback': f"例句：{example.sentence}；翻译：{example.translation}"
            })
        else:
            print(f"⚠️  词 {word.id}（{base_hanzi}）的例句不含该词形，跳过填词题")

    if review_types:
        questions = [q for q in questions if q['type'] in review_types] or questions
    questions = pick_questions(questions, question_limit, lambda q: q['type'])

    if not questions:
        return None

    return {
        'wordId': word.id,
        'word': base_hanzi,
        'definition': word.definition,
        'options': options,
        'questionCount': len(questions),
        'questions': questions,
        'reviewTypes': sorted(review_types) if review_types else None
    }


@app.route('/api/users', methods=['GET'])
def get_users():
    """获取用户列表，可选搜索与限制数量（仅开发期的 UserSwitcher 使用）"""
    # 生产环境不公开全部用户
    if not user_id_param_allowed():
        return jsonify({'success': False, 'error': 'Not found'}), 404
    try:
        try:
            limit = int(request.args.get('limit', 50))
        except (TypeError, ValueError):
            limit = 50
        limit = max(1, min(limit, 200))

        search = (request.args.get('search') or '').strip()

        query = UserProfile.query
        if search:
            pattern = f"%{search}%"
            query = query.filter(
                (UserProfile.user_id.ilike(pattern)) |
                (UserProfile.username.ilike(pattern))
            )

        users = query.order_by(UserProfile.created_at.desc()).limit(limit).all()
        user_ids = [user.user_id for user in users]

        progress_map: dict[str, dict[str, object]] = {}
        if user_ids:
            progress_rows = (
                db.session.query(
                    UserProgress.user_id,
                    func.count(UserProgress.word_id).label('words_studied'),
                    func.max(UserProgress.last_studied).label('last_studied')
                )
                .filter(UserProgress.user_id.in_(user_ids))
                .group_by(UserProgress.user_id)
                .all()
            )
            for row in progress_rows:
                progress_map[row.user_id] = {
                    'wordsStudied': int(row.words_studied or 0),
                    'lastStudied': row.last_studied.isoformat() if row.last_studied else None
                }

        last_session_map: dict[str, dict[str, object]] = {}
        if user_ids:
            last_session_subquery = (
                db.session.query(
                    LearningSession.user_id.label('user_id'),
                    func.max(LearningSession.start_time).label('last_start')
                )
                .filter(LearningSession.user_id.in_(user_ids))
                .group_by(LearningSession.user_id)
                .subquery()
            )

            last_sessions = (
                db.session.query(
                    LearningSession.user_id,
                    LearningSession.word_id,
                    LearningSession.module_type,
                    LearningSession.session_type,
                    LearningSession.start_time,
                    Word.pinyin.label('word')
                )
                .join(last_session_subquery, (
                    (LearningSession.user_id == last_session_subquery.c.user_id) &
                    (LearningSession.start_time == last_session_subquery.c.last_start)
                ))
                .outerjoin(Word, Word.id == LearningSession.word_id)
                .all()
            )

            for row in last_sessions:
                last_session_map[row.user_id] = {
                    'wordId': row.word_id,
                    'word': row.word,
                    'moduleType': row.module_type,
                    'sessionType': row.session_type,
                    'startedAt': row.start_time.isoformat() if row.start_time else None
                }

        data = []
        for user in users:
            metrics = progress_map.get(user.user_id, {})
            data.append({
                'userId': user.user_id,
                'username': user.username,
                'languageLevel': user.language_level,
                'nativeLanguage': user.native_language,
                'createdAt': user.created_at.isoformat() if user.created_at else None,
                'updatedAt': user.updated_at.isoformat() if user.updated_at else None,
                'wordsStudied': metrics.get('wordsStudied', 0),
                'lastStudied': metrics.get('lastStudied'),
                'lastSession': last_session_map.get(user.user_id)
            })

        return jsonify({'success': True, 'data': data})
    except Exception as exc:
        return _internal_error('users', exc)


@app.route('/api/users/<user_id>/sessions/recent', methods=['GET'])
@require_authentication(allow_url_param=True)
def get_recent_sessions(user_id, current_user_id=None, **kwargs):
    """获取指定用户最近的学习会话列表"""
    try:
        # 验证权限：用户只能查看自己的会话
        if user_id != current_user_id:
            return jsonify({
                'success': False,
                'error': 'You can only access your own data',
                'code': 'PERMISSION_DENIED'
            }), 403
        
        try:
            limit = int(request.args.get('limit', 10))
        except (TypeError, ValueError):
            limit = 10
        limit = max(1, min(limit, 50))

        sessions = (
            db.session.query(
                LearningSession.session_id,
                LearningSession.word_id,
                LearningSession.module_type,
                LearningSession.session_type,
                LearningSession.start_time,
                LearningSession.end_time,
                LearningSession.duration_seconds,
                Word.pinyin.label('word')
            )
            .outerjoin(Word, Word.id == LearningSession.word_id)
            .filter(LearningSession.user_id == user_id)
            .order_by(LearningSession.start_time.desc())
            .limit(limit)
            .all()
        )

        data = []
        for item in sessions:
            data.append({
                'sessionId': item.session_id,
                'wordId': item.word_id,
                'word': item.word,
                'moduleType': item.module_type,
                'sessionType': item.session_type,
                'startTime': item.start_time.isoformat() if item.start_time else None,
                'endTime': item.end_time.isoformat() if item.end_time else None,
                'durationSeconds': item.duration_seconds
            })

        return jsonify({'success': True, 'data': data})
    except Exception as exc:
        return _internal_error('sessions/recent', exc)


# ================================================
# 学习者选的等级（一到六级）
# ================================================

HSK_LEVELS = (1, 2, 3, 4, 5, 6)


def client_top_level():
    """客户端认得的最高一级（maxLevel=6）。没说的按 4：旧版 App 的首页给每一级都备了一个示例词，叫它「Start HSK 5」会崩"""
    top = request.args.get('maxLevel', 4, type=int) if has_request_context() else HSK_LEVELS[-1]
    return max(4, min(top, HSK_LEVELS[-1]))


def level_has_words(level):
    """词库里有没有这一级的词。只对五级及以上的问：服务器上还没放素材时选不了，一到四级照旧"""
    return not is_upper(level) or db.session.query(Word.id).filter(Word.hsk_level == level).first() is not None


def chosen_hsk_level(user_id):
    """学习者选的等级；没选过、没有档案时是 None"""
    level = db.session.query(UserProfile.hsk_level).filter_by(user_id=user_id).scalar()
    return level if level in HSK_LEVELS else None


def user_hsk_level(user_id):
    """按几级出词：没选过的按四级"""
    return chosen_hsk_level(user_id) or 4


@app.route('/api/users/<user_id>/hsk-level', methods=['PUT'])
@require_authentication(allow_url_param=True)
def save_hsk_level(user_id, current_user_id=None, **kwargs):
    """选等级：{"level": 1 | 2 | 3 | 4 | 5 | 6}，五级起要词库里有本级的词。之后推荐的新词、首页的进度都只看这一级；已经学过的词照常复习"""
    if user_id != current_user_id:
        return jsonify({'success': False, 'error': 'You can only change your own data', 'code': 'PERMISSION_DENIED'}), 403
    level = (request.get_json(silent=True) or {}).get('level')
    if type(level) is not int or level not in HSK_LEVELS or not level_has_words(level):
        choices = [str(n) for n in HSK_LEVELS if level_has_words(n)]
        return jsonify({'success': False, 'error': f'level must be {", ".join(choices[:-1])} or {choices[-1]}'}), 400
    try:
        profile = UserProfile.query.filter_by(user_id=user_id).first()
        if not profile and g.get('session_user_id') == user_id:
            # 登录账号的档案注册时就建好：没有就是刚删了号（这个请求在删号前验过身份），不重建（同 save_learning_state）
            return jsonify({'success': False, 'error': 'This account no longer exists', 'code': 'ACCOUNT_NOT_FOUND'}), 404
        if not profile:
            # 新访客第一次选等级时，保存学习位置的请求可能同时在建档（两边都查到没有档案）：
            # 撞上唯一约束说明别的请求刚建好，回滚后改它建的那一行（同 save_learning_state）
            try:
                db.session.add(UserProfile(user_id=user_id, hsk_level=level))
                db.session.commit()
                return jsonify({'success': True, 'data': {'hskLevel': level}})
            except IntegrityError:
                db.session.rollback()
                profile = UserProfile.query.filter_by(user_id=user_id).first()
                if profile is None:
                    raise
        profile.hsk_level = level
        db.session.commit()
        return jsonify({'success': True, 'data': {'hskLevel': level}})
    except Exception as exc:
        db.session.rollback()
        return _internal_error('hsk-level', exc)


# ================================================
# 学习状态持久化API（跨设备恢复）
# ================================================

@app.route('/api/users/<user_id>/learning-state', methods=['GET'])
# 带着失效的登录凭证时回 401，不退回按访客认人：那样会因为网址里的账号和访客对不上回 403，客户端分不清是登录过期
@require_authentication(allow_url_param=True, reject_stale_token=True)
def get_learning_state(user_id, current_user_id=None, **kwargs):
    """获取用户当前学习状态（用于跨设备恢复）"""
    if user_id != current_user_id:
        return jsonify({'success': False, 'error': 'You can only access your own data', 'code': 'PERMISSION_DENIED'}), 403
    try:
        return jsonify({'success': True, 'data': read_learning_state(user_id)[0], 'serverNow': server_now_ms()})
    except Exception as exc:
        return _internal_error('learning-state GET', exc)


# 学习位置写入带的「多久以前记下的」最多认 30 天（再久的按 30 天算）
LEARNING_STATE_MAX_AGE_MS = 30 * 24 * 3600 * 1000
# 客户端报的操作时刻（已按服务器时钟校正）只做异常值保护：最多比推算值晚这么多（推算值含路上的时间，
# 校正过的正常不会更晚）；最早不早于推算值 30 天（同 ageMs 的上限）
LEARNING_STATE_CLOCK_AHEAD = timedelta(seconds=30)


def learning_state_version_after(old_version, now):
    """写入一次以后的版本号（SQL 表达式或数）：「原值 + 1」和「此刻的微秒数」中较大的"""
    now_us = int(now.replace(tzinfo=timezone.utc).timestamp() * 1_000_000)
    return func.max(func.coalesce(old_version, 0) + 1, now_us)


def read_learning_state(user_id):
    """库里这个人现在的学习位置（GET 和保存没写入时的响应用），和记下它的来源。
    按列查询、不取 UserProfile 对象：同一个数据库会话里先前载入过的对象不会被这里刷新，读到的可能是旧值"""
    P = UserProfile
    row = (db.session.query(P.current_word_id, P.current_word, P.current_module, P.current_vks_level,
                            P.current_recommendation_id, func.coalesce(P.learning_state_action_at, P.learning_state_updated_at),
                            P.learning_state_version, P.learning_state_client, P.learning_state_seq)
           .filter(P.user_id == user_id).first())
    if row is None:
        return {'wordId': None, 'word': None, 'module': None, 'vksLevel': None, 'recommendationId': None,
                'lastUpdated': None, 'version': 0, 'client': None, 'seq': None}, None
    moment = row[5]
    if isinstance(moment, str):  # coalesce 出来的是库里原样的文本
        moment = datetime.fromisoformat(moment)
    return {
        'wordId': row[0],
        'word': row[1],
        'module': row[2],
        'vksLevel': row[3],
        'recommendationId': row[4],
        # 这份位置的操作时刻（服务器判先后用的那个）。存的是不带时区的 UTC；不标时区的话浏览器按本地时间解析，
        # 东八区会把服务器状态看早 8 小时，另一台设备 8 小时内的进度恢复不过来
        'lastUpdated': moment.replace(tzinfo=timezone.utc).isoformat(timespec='milliseconds') if moment else None,
        # 版本号：客户端记下本机位置依据的是哪一版，保存时带上（baseVersion，见 save_learning_state）
        'version': row[6] or 0,
        # 这份是哪个来源的第几次保存：客户端据此认出是不是自己更早的一次
        'client': row[7],
        'seq': row[8],
    }, row[7]


def server_now_ms():
    """服务器此刻的毫秒数：客户端据此估计本机时钟和服务器差多少，报操作时刻时校正"""
    return int(datetime.now(timezone.utc).timestamp() * 1000)


@app.route('/api/users/<user_id>/learning-state', methods=['PUT'])
@require_authentication(allow_url_param=True, reject_stale_token=True)
def save_learning_state(user_id, current_user_id=None, **kwargs):
    """保存用户当前学习状态（跨设备持久化）"""
    if user_id != current_user_id:
        return jsonify({'success': False, 'error': 'You can only change your own data', 'code': 'PERMISSION_DENIED'}), 403
    try:
        data = request.get_json(silent=True)
        if not data or not isinstance(data, dict):
            return jsonify({'success': False, 'error': 'No data provided'}), 400

        # 这个位置是客户端多久以前记下的（毫秒）。迟到的旧写入（排在慢请求后面的、手机挂起后才发出的）不能盖掉
        # 服务器上更晚记下的位置（另一台设备在这期间学的）。传「多久以前」而不是客户端的时刻：设备时钟不准也不影响。
        # 不带的（部署前还开着的旧页面）按「刚记下」处理，和以前一样直接写
        now = datetime.utcnow()
        recorded_at = now
        age_ms = data.get('ageMs')
        if isinstance(age_ms, (int, float)) and not isinstance(age_ms, bool) and age_ms == age_ms and age_ms > 0:
            recorded_at -= timedelta(milliseconds=min(age_ms, LEARNING_STATE_MAX_AGE_MS))
        # 哪个页面（或这次打开的 App）发的、是它发的第几次。同一个来源的保存本来就逐个发出、按顺序记下：
        # 只看顺序号，不比时间。不然前一次在网络上走得慢（服务器按到达推算的时刻偏晚），紧接着的下一步反被当成更早的拒掉
        client_id, seq = data.get('clientId'), data.get('seq')
        if not (isinstance(client_id, str) and 0 < len(client_id) <= 64 and type(seq) is int and 0 <= seq < 2 ** 53):
            client_id, seq = None, None
        # 客户端记下这个位置的那一刻已经知道的服务器版本号（见过的最新一版）。版本号要等服务器写入以后才能被客户端得知，
        # 所以记下时已经见过库里这一版的，一定是在它之后的操作：不同来源之间按它判断先后，不比时间。
        # 时间是「收到时间 − ageMs」推算的，请求在路上走的时间算不进去：慢网下早先发出、晚到的旧位置会被当成新的，
        # 盖掉另一台设备在这期间存上的新位置。不带的（部署前还开着的旧页面）照旧按时间比
        base_version = data.get('baseVersion')
        if client_id is None or not (type(base_version) is int and 0 <= base_version < 2 ** 53):
            base_version = None
        # 操作时刻：判断互相没见过的两次写入谁先谁后。推算值（收到时间 − ageMs）把请求在路上的时间也算了进去：
        # 慢网下早先记下、晚到的会显得新，两边都慢时先到的又会显得比后操作的晚。客户端报的操作时刻（actionAt）已经按
        # 服务器时钟校正过、没有路上的时间，这里只挡异常值（截到推算值的话又把路上的时间带回来了）
        action_at = recorded_at
        claimed = data.get('actionAt')
        if client_id is not None and type(claimed) is int and 0 < claimed < 2 ** 53:
            try:
                claimed_at = datetime.fromtimestamp(claimed / 1000, timezone.utc).replace(tzinfo=None)
            except (OverflowError, OSError, ValueError):
                claimed_at = None
            if claimed_at is not None:
                action_at = min(max(claimed_at, recorded_at - timedelta(milliseconds=LEARNING_STATE_MAX_AGE_MS)),
                                recorded_at + LEARNING_STATE_CLOCK_AHEAD)

        values = {}
        if 'wordId' in data:
            values['current_word_id'] = data['wordId']
        if 'word' in data:
            values['current_word'] = data['word']
        if 'module' in data:
            values['current_module'] = data['module']
        if 'vksLevel' in data:
            values['current_vks_level'] = data['vksLevel']
        # 缺这个字段也当作「没有」：现在的前端每次都带，不带的是部署前还开着的旧页面，
        # 它从今日复习等入口重新开始时不会清掉，沿用会把无关的学习记到旧推荐上。
        # 只存整数；是否属于本人、是否针对这个词，在建学习会话绑定时再校验
        rec_id = data.get('recommendationId')
        values['current_recommendation_id'] = rec_id if type(rec_id) is int else None
        values['learning_state_client'] = client_id
        values['learning_state_seq'] = seq

        # 登录账号的档案注册时就建好：没有就是刚删了号（这个请求在删号前验过身份）。不重建，也不写来源表
        is_account = g.get('session_user_id') == user_id

        def account_gone():
            return jsonify({'success': False, 'error': 'This account no longer exists', 'code': 'ACCOUNT_NOT_FOUND'}), 404

        if not UserProfile.query.filter_by(user_id=user_id).first():
            if is_account:
                return account_gone()
            # 自动创建用户 profile（同一个人两台设备同时第一次保存时，另一个请求可能抢先建好了）
            try:
                db.session.add(UserProfile(user_id=user_id))
                db.session.commit()
            except IntegrityError:
                db.session.rollback()

        # 这个来源判过这个顺序号没有：先插入或更新来源表（同时拿到写锁，之后的判断、写入、读回都在这个锁里）。
        # 判过的（写入了，或判输了）再来就不写也不判：重放时推算出的时刻可能不同，来源交替以后还可能又写进去
        fresh = True
        if client_id is not None:
            fresh = db.session.execute(text("""
                INSERT INTO learning_state_source (user_id, client_id, max_seq, seen_at) VALUES (:u, :c, :s, :now)
                ON CONFLICT (user_id, client_id) DO UPDATE SET max_seq = excluded.max_seq, seen_at = excluded.seen_at
                WHERE learning_state_source.max_seq < excluded.max_seq
            """), {'u': user_id, 'c': client_id, 's': seq, 'now': now}).rowcount == 1
            if fresh:
                # 来源表里没有、库里那份却正是这个来源写的、顺序号不比这次小（来源表缺了这一行：升级前写下的、一个月没出现
                # 被清掉的）：这次是它判过的、更早的一步。按判过处理，来源表补成库里的顺序号（不被这次拉低）
                known = db.session.execute(text(
                    "SELECT learning_state_seq FROM user_profile WHERE user_id = :u AND learning_state_client = :c"
                ), {'u': user_id, 'c': client_id}).scalar()
                if known is not None and known >= seq:
                    fresh = False
                    db.session.execute(text(
                        "UPDATE learning_state_source SET max_seq = :k WHERE user_id = :u AND client_id = :c AND max_seq < :k"
                    ), {'u': user_id, 'c': client_id, 'k': known})
            # 一个月没出现的来源不再记（客户端超过 30 天的保存不再发）
            db.session.execute(text("DELETE FROM learning_state_source WHERE user_id = :u AND seen_at < :cutoff"),
                               {'u': user_id, 'cutoff': now - timedelta(days=31)})
            # 已经拿到写锁：账号的档案这时还在，删号就只能排在这次之后（删号会连来源表一起删）。上面查过以后才删掉的，
            # 这里撤回，不留下孤立的来源记录
            if is_account and db.session.execute(text("SELECT 1 FROM user_profile WHERE user_id = :u"),
                                                 {'u': user_id}).first() is None:
                db.session.rollback()
                return account_gone()

        # 比较和写入在同一条 UPDATE 里：两个请求同时到达时不会都按旧的状态判断、再一前一后写入
        P = UserProfile
        stored = P.learning_state_updated_at
        # 库里那份的操作时刻；旧行没有，用推算的时间
        stored_action = func.coalesce(P.learning_state_action_at, stored)
        # 存着的时刻比现在晚很多（旧数据回填时混进了本地时间，差好几个小时）不作数：不然这个账号之后的保存全被拒掉。
        # 看的是参与判先后的那个时刻。留 10 分钟余量：并发时另一个请求刚写下的时间可能比这个请求进来时的「现在」晚一点，
        # 那不是坏数据
        bad_future = now + timedelta(minutes=10)
        newer = or_(
            stored.is_(None),
            stored_action > bad_future,
        )
        stored_version = func.coalesce(P.learning_state_version, 0)
        if client_id is not None:
            same_client = P.learning_state_client == client_id
            newer = or_(
                newer,
                # 库里那份就是这个来源写的：这是它的更新一步（判过的已经在上面挡掉）
                and_(same_client, or_(P.learning_state_seq.is_(None), P.learning_state_seq < seq)),
                # 记下这一步时依据的正是库里这一份（版本号相等）：一定在它之后。用「相等」而不是「不小于」：
                # 版本号倒退过（档案重建、恢复备份）时，旧请求不能凭大号码通过
                *([stored_version == base_version] if base_version is not None else []),
                # 互相没见过：操作时刻晚于库里的才写（相等不写）
                stored_action < action_at,
            )
            # 库里那份就是这个来源写的、顺序号不比这次小：这次是它更早的一步，怎样都不写。来源表一般已经挡掉了，
            # 这里再挡一次：来源表缺了这一行（升级前写下的、一个月没出现被清掉的）时，不能凭操作时刻或版本号写进去
            newer = and_(newer, not_(and_(same_client, P.learning_state_seq.isnot(None), P.learning_state_seq >= seq)))
        else:
            # 不带来源的（部署前还开着的旧页面、清空）：照旧按推算的时间
            newer = or_(newer, stored_action <= action_at)
        values['learning_state_version'] = learning_state_version_after(P.learning_state_version, now)
        # 操作时刻每写一次至少往后走 1 毫秒：这次的不比库里的晚 1 毫秒以上时取「库里的 + 1 毫秒」（按版本号、顺序号写入的
        # 一定在库里那份之后；客户端按毫秒比较，相同也不用）。库里的是坏数据时只取这次的。格式同 SQLAlchemy 写的（6 位小数）
        values['learning_state_action_at'] = case(
            (and_(stored_action.isnot(None), stored_action <= bad_future,
                  stored_action > action_at - timedelta(milliseconds=1)),
             func.strftime('%Y-%m-%d %H:%M:%f', stored_action, '+0.001 seconds').concat('000')),
            else_=action_at.strftime('%Y-%m-%d %H:%M:%S.%f'),
        )
        # 记下的时间（推算值）每写一次都严格往后走：同一来源按顺序号写入的这一步，推算出的时刻可能不晚于上一步（上一步在路上走得慢、
        # 推算偏晚）。这时存「原来的时间 + 1 毫秒」，在 SQL 里算，格式和 SQLAlchemy 写的一样（6 位小数）
        values['learning_state_updated_at'] = case(
            (and_(stored.isnot(None), stored > recorded_at - timedelta(milliseconds=1), stored <= bad_future),
             func.strftime('%Y-%m-%d %H:%M:%f', stored, '+0.001 seconds').concat('000')),
            else_=recorded_at.strftime('%Y-%m-%d %H:%M:%S.%f'),
        )
        updated = P.query.filter(P.user_id == user_id, newer).update(values, synchronize_session=False) if fresh else 0
        # 写入后、提交前在同一个事务里读回：这时别的请求写不进来，读到的版本号就是这一次写下的（没写入时就是库里现在的）。
        # 提交以后再读的话，中间可能又进了另一台设备的写入，客户端会把没见过的那一版当成自己的
        state, _ = read_learning_state(user_id)
        db.session.commit()
        # conflict：这次是新的保存，但库里那份是别的来源在这次记下之后写的、判定比这次晚（客户端按 state 处理）。
        # 为假：写入了，或这次保存已经判过（重放）
        return jsonify({
            'success': True,
            'applied': bool(updated),
            'conflict': fresh and not updated,
            'version': state['version'],
            'state': state,
            'serverNow': server_now_ms(),
            'message': 'Learning state saved successfully' if updated else 'A newer learning position is already saved'
        })
    except Exception as exc:
        db.session.rollback()
        return _internal_error('learning-state PUT', exc)


# ================================================
# 第二阶段自适应推荐API
# ================================================

@app.route('/api/adaptive/recommendation/<user_id>', methods=['GET'])
@require_authentication(allow_url_param=True)
def get_adaptive_recommendation(user_id, current_user_id=None, **kwargs):
    """获取个性化推荐"""
    try:
        # 验证权限：用户只能获取自己的推荐
        if user_id != current_user_id:
            return jsonify({
                'success': False,
                'error': 'You can only access your own data',
                'code': 'PERMISSION_DENIED'
            }), 403
        
        # 获取上下文参数
        context = {}
        if request.args.get('context'):
            try:
                context = json.loads(request.args.get('context'))
            except:
                pass
        
        # 使用推荐引擎获取推荐
        if recommendation_engine:
            recommendation = resume_unfinished(user_id, recommendation_engine.get_next_recommendation(user_id, context))
            
            # 引擎返回的 word 字段是 pinyin 列，展示时换成汉字
            if recommendation.get('word_id'):
                hanzi = get_word_hanzi(recommendation['word_id'])
                if hanzi:
                    recommendation['word'] = hanzi

            # 推荐的是复习：按论文规则决定入口（上一节答错的题型先看学习材料），并带上复习进度。
            # 复习入口优先于下面按 VKS 档位分配的入口：VKS 决定的是新学一个词从哪里开始
            review_entry = None
            if recommendation.get('type') in ('urgent_review', 'scheduled_review') and recommendation.get('word_id'):
                state = review_state(user_id, recommendation['word_id'])
                if state is not None:
                    review_entry = review_entry_module(user_id, recommendation['word_id'], state)
                    recommendation['recommended_module'] = review_entry
                    recommendation.update(review_summary(state))

            # 根据 VKS 测试选项动态分配入口
            vks_level = context.get('vks_level') if context else None
            if vks_level and not review_entry:
                vks_modules = {
                    'A': 'character',
                    'B': 'word',
                    'C': 'collocation',
                    'D': 'sentence',
                    'E': 'exercise'
                }
                recommendation['recommended_module'] = vks_modules.get(vks_level, 'word')
            elif recommendation.get('recommended_module') is None and recommendation.get('word_id'):
                recommendation['recommended_module'] = 'word'
            recommendation['recommended_module'] = study_module(
                user_id, recommendation.get('word_id'), recommendation.get('recommended_module'))

            # 保存推荐记录。暂无任务（all_caught_up，没有词）不算一次推荐，不记
            recommendation['recommendationId'] = (recommendation_engine.save_recommendation(user_id, recommendation)
                                                  if recommendation.get('word_id') else None)
        else:
            # 简化版推荐
            recommendation = resume_unfinished(user_id, get_simple_recommendation(user_id, context))

        # 这一级学完了：告诉前端接着去哪一级
        finished = finished_level(user_id, top=client_top_level()) if recommendation.get('type') == 'all_caught_up' else None
        if finished:
            recommendation['finishedLevel'] = finished
        
        return jsonify({
            'success': True,
            'data': recommendation
        })
        
    except Exception as e:
        return _internal_error('adaptive/recommendation', e)

@app.route('/api/adaptive/feedback', methods=['POST'])
@require_authentication(allow_url_param=True)
def record_recommendation_feedback(current_user_id=None, **kwargs):
    """记录用户有没有照推荐去学。

    accepted：照推荐开始学了（true），或推荐显示着却选了别的（false）。
    actualChoice：实际去学的，如 'word:17'、'today-review'。
    以第一次上报为准：同一条推荐重复上报（重放、先后两个入口）不改已有结论。
    推荐效果 effectiveness_score 不由前端给，见 score_recommendation_from_session。
    """
    data = request.get_json(silent=True) or {}

    feedback_user_id = data.get('userId')
    if feedback_user_id and feedback_user_id != current_user_id:
        return jsonify({
            'success': False,
            'error': 'You can only give feedback on your own recommendations',
            'code': 'PERMISSION_DENIED'
        }), 403

    accepted = data.get('accepted')
    actual_choice = data.get('actualChoice')
    # type(...) is int：bool 是 int 的子类，isinstance 会放过 recommendationId: true
    if not isinstance(accepted, bool) or type(data.get('recommendationId')) is not int:
        return jsonify({'success': False, 'error': 'recommendationId (integer) and accepted (boolean) are required'}), 400
    if actual_choice is not None and (not isinstance(actual_choice, str) or len(actual_choice) > 100):
        return jsonify({'success': False, 'error': 'actualChoice must be a string of at most 100 characters'}), 400

    rec = db.session.get(AdaptiveRecommendation, data['recommendationId'])
    if rec is None or rec.user_id != current_user_id:
        # 别人的推荐也按「不存在」答，不暴露 id 是否有效
        return jsonify({'success': False, 'error': 'Recommendation not found'}), 404

    try:
        updated = AdaptiveRecommendation.query.filter(
            AdaptiveRecommendation.id == rec.id,
            AdaptiveRecommendation.is_accepted.is_(None),
        ).update({'is_accepted': accepted, 'actual_choice': actual_choice}, synchronize_session=False)
        db.session.commit()
    except Exception as e:
        db.session.rollback()
        return _internal_error('adaptive/feedback', e)
    return jsonify({'success': True, 'updated': bool(updated)})

def next_review_after_now(user_id):
    """还没到期的词里最早的复习时间（'YYYY-MM-DD HH:MM:SS'，UTC）；没有则为 None"""
    return db.session.execute(text(
        "SELECT MIN(datetime(next_review_suggested)) FROM user_progress "
        "WHERE user_id = :user_id AND datetime(next_review_suggested) > datetime('now')"
    ), {'user_id': user_id}).scalar()


def study_calendar(user_id):
    """首页、复习页、看板的日历上要标的日子：最近八天练过题的时间，往后四周要复习的时间（都是 UTC，精确到分钟、不重复）。
    给时间不给日期：哪一天按学习者当地算，只有浏览器知道"""
    studied = db.session.execute(text(
        "SELECT DISTINCT strftime('%Y-%m-%d %H:%M:00', COALESCE(er.answered_at, er.created_at)) FROM exercise_record er "
        "JOIN learning_session ls ON er.session_id = ls.session_id "
        "WHERE ls.user_id = :user_id AND COALESCE(er.answered_at, er.created_at) >= datetime('now', '-8 days') ORDER BY 1"
    ), {'user_id': user_id}).scalars().all()
    upcoming = db.session.execute(text(
        "SELECT DISTINCT strftime('%Y-%m-%d %H:%M:00', next_review_suggested) FROM user_progress "
        "WHERE user_id = :user_id AND datetime(next_review_suggested) > datetime('now') "
        "AND datetime(next_review_suggested) < datetime('now', '+28 days') ORDER BY 1"
    ), {'user_id': user_id}).scalars().all()
    return {'studied': studied, 'upcoming': upcoming}


def first_round_done(user_id, word_id):
    """这个词出得了的每种题型都做过第一次练习了没有（见 review_state 的 pending）。出不了题的词没有练习可做，算做完"""
    state = review_state(user_id, word_id)
    if state is None:
        return not question_requirements(word_id)
    return not state['pending']


# 学到一半的词：多久以前打开过的还提醒接着学；往回最多看几节会话、几个词。复习一次要打开好几个词，
# 只看十来个的话，复习完一批到期的，之前学到一半的就看不到了
UNFINISHED_DAYS = 14
UNFINISHED_LOOKBACK_SESSIONS = 3000
UNFINISHED_LOOKBACK_WORDS = 200


def level_progress(user_id):
    """一到六级的词各一共几个、学过几个 {'1': {'words', 'studied'}}。没有等级的易混淆词不算；库里没有五级的词时没有 '5' 这一项。
    在另一边学过同一个词的也算学过（same_words.py）：推荐新词时会跳过它，不算的话这一级永远学不完"""
    studied = db.session.query(UserProgress.word_id).filter_by(user_id=user_id).distinct().subquery()
    rows = (db.session.query(Word.hsk_level, func.count(Word.id), func.count(studied.c.word_id))
            .outerjoin(studied, studied.c.word_id == Word.id)
            .filter(Word.hsk_level.isnot(None)).group_by(Word.hsk_level).all())
    levels = {str(level): {'words': 0, 'studied': 0} for level in HSK_LEVELS if not is_upper(level)}
    levels.update({str(level): {'words': words, 'studied': done} for level, words, done in rows if level in HSK_LEVELS})
    elsewhere = words_learned_elsewhere(user_id)
    if elsewhere:
        for (level,) in db.session.query(Word.hsk_level).filter(Word.id.in_(elsewhere), Word.hsk_level.in_(HSK_LEVELS)):
            levels[str(level)]['studied'] += 1
    return levels


def finished_level(user_id, levels=None, top=HSK_LEVELS[-1]):
    """这一级学完了、没有新词了：{'level', 'words', 'next'}，next 是接着该学的那一级（往上第一个还有没学过的词的）。
    没学完、上面没有更高的一级、上面几级也都学完了时为 None。top：客户端认得的最高一级（client_top_level）"""
    level = user_hsk_level(user_id)
    if level >= top:
        return None
    levels = levels or level_progress(user_id)
    left = lambda n: levels[str(n)]['words'] - levels[str(n)]['studied'] if str(n) in levels else 0
    if str(level) not in levels or not levels[str(level)]['words'] or left(level) > 0:
        return None
    following = next((n for n in HSK_LEVELS if level < n <= top and left(n) > 0), None)
    # 推荐还给得出新词，就先别说学完了
    if following is None or upcoming_new_word(user_id):
        return None
    return {'level': level, 'words': levels[str(level)]['words'], 'next': following}


def taught_at_level(level):
    """（查 Word 用的条件）选了这一级的学习者会学到的新词。一、二级和五级及以上只有这一级的；三、四级还有不在各级词表里的，
    和这一级目标词的易混淆词（推荐引擎排在目标词之后带出来，四级词配的多是三级词，见 next_new_word；一、二级的不带）"""
    if level in BEGINNER_LEVELS or is_upper(level):
        return Word.hsk_level == level
    target = aliased(Word)
    return or_(
        Word.hsk_level.is_(None), Word.hsk_level == level,
        and_(words_on_side(False), Word.id.in_(db.session.query(ConfusablePair.word2_id)
                                               .join(target, target.id == ConfusablePair.word1_id)
                                               .filter(target.hsk_level == level))))


def recently_opened_steps(user_id):
    """最近打开过学习步骤的词 → 它的会话 (步骤, 自评档位, 推荐)，新的在前；词的先后按最近一次打开。
    选了别的等级以后，不算另一级的词"""
    S = LearningSession
    rows = (db.session.query(S.word_id, S.module_type, S.initial_level, S.recommendation_id)
            .join(Word, Word.id == S.word_id)
            .filter(S.user_id == user_id, S.module_type.in_(MODULE_ORDER),
                    S.created_at >= datetime.utcnow() - timedelta(days=UNFINISHED_DAYS),
                    taught_at_level(user_hsk_level(user_id)))
            .order_by(S.id.desc()).limit(UNFINISHED_LOOKBACK_SESSIONS).all())
    steps = {}
    for word_id, *row in rows:
        steps.setdefault(word_id, []).append(row)
    return {word_id: steps[word_id] for word_id in list(steps)[:UNFINISHED_LOOKBACK_WORDS]}


def nothing_to_resume(user_id, word_id):
    """学习位置上的这个词不用再接着学了：第一轮练完了；或者和 unfinished_word 一样，
    换了等级以后不是这一级要学的，或者太久没打开过了（一节会话都没有的，是刚选好还没传到，照样接着学）"""
    if first_round_done(user_id, word_id):
        return True
    if not db.session.query(Word.id).filter(Word.id == word_id, taught_at_level(user_hsk_level(user_id))).first():
        return True
    last_opened = (db.session.query(func.max(LearningSession.created_at))
                   .filter(LearningSession.user_id == user_id, LearningSession.word_id == word_id,
                           LearningSession.module_type.in_(MODULE_ORDER)).scalar())
    return last_opened is not None and last_opened < datetime.utcnow() - timedelta(days=UNFINISHED_DAYS)


def unfinished_word(user_id, steps=None):
    """最近学到一半的新词：打开过字、词、搭配、例句、练习里的某一步，第一轮练习还没做完；没有时为 None。
    从学习会话推出，不看客户端的学习位置：位置只有一个，中间去复习别的词、点开另一个新词、换设备就被盖掉了，
    首页说的「先复习，再回到这个词」会回不去。
    返回回到原处要用的：停在哪一步、这一轮从哪一步进来的、自评档位、照哪条推荐开始的。
    steps：已经取好的 recently_opened_steps（到期列表和别的词一起预取，见 prefetch_review_inputs）"""
    opened_steps = recently_opened_steps(user_id) if steps is None else steps
    # 打开过这一行、没练过，后来在另一边学了同一个词（same_words.py）：推荐新词时会跳过它，也别叫人接着学
    elsewhere = words_learned_elsewhere(user_id) if opened_steps else set()
    for word_id, opened in opened_steps.items():
        if word_id in elsewhere or first_round_done(user_id, word_id):
            continue
        hanzi = get_word_hanzi(word_id)
        if not hanzi:
            continue
        return {
            'wordId': word_id,
            'word': hanzi,
            'module': study_module(user_id, word_id, opened[0][0]),
            'entryModule': study_module(user_id, word_id, min((module for module, *_ in opened), key=MODULE_ORDER.index)),
            'vksLevel': next((vks for _, vks, _ in opened if vks), None),
            'recommendationId': next((rec for *_, rec in opened if rec), None),
        }
    return None


def resume_unfinished(user_id, recommendation):
    """该学新词时，有学到一半的先接着学它，不另推一个。推荐里都带上它（unfinished）：推的是到期复习时，
    看板下面那行写「Continue」而不是「Learn a new word」"""
    steps = recently_opened_steps(user_id)
    # 逐词要查的一次查齐。推荐接口之后只写推荐记录，不写会话和作答，缓存不会旧
    prefetch_review_inputs(user_id, list(steps))
    unfinished = unfinished_word(user_id, steps)
    if unfinished and recommendation.get('type') not in ('urgent_review', 'scheduled_review'):
        recommendation.update(type='new_learning', word_id=unfinished['wordId'], word=unfinished['word'],
                              reason='', recommended_module=unfinished['module'])
    recommendation['unfinished'] = unfinished
    return recommendation


def upcoming_new_word(user_id):
    """下一个新词 {'wordId', 'word'}，都学过了是 None。只给汉字，不给拼音和意思：接下来的自评要问认不认识它，先看到答案就不准了。
    只读，不算一次推荐"""
    if recommendation_engine:
        conn = recommendation_engine.get_connection()
        try:
            row = recommendation_engine.next_new_word(conn.cursor(), user_id)
        finally:
            conn.close()
        word_id = row[0] if row else None
    else:
        word_id = get_simple_recommendation(user_id, {}).get('word_id')
    hanzi = get_word_hanzi(word_id) if word_id else None
    return {'wordId': word_id, 'word': hanzi} if hanzi else None


@app.route('/api/review/user/<user_id>/due', methods=['GET'])
@require_authentication(allow_url_param=True)
def get_due_reviews(user_id, current_user_id=None, **kwargs):
    """获取到期复习内容"""
    try:
        # 验证权限：用户只能查看自己的复习
        if user_id != current_user_id:
            return jsonify({
                'success': False,
                'error': 'You can only access your own data',
                'code': 'PERMISSION_DENIED'
            }), 403
        
        # 首页、今日复习都要 200 条；再多一次要算的词太多
        try:
            limit = int(request.args.get('limit', 10))
        except ValueError:
            return jsonify({'success': False, 'error': 'limit must be an integer'}), 400
        limit = max(1, min(limit, DUE_LIST_MAX_LIMIT))
        as_of = datetime.utcnow().isoformat(timespec='milliseconds') + 'Z'
        
        if spaced_repetition:
            reviews = spaced_repetition.get_due_reviews(user_id, limit)
        else:
            reviews = get_simple_due_reviews(user_id, limit)

        # 有复习计划的词按论文规则：上一节答错的题型先看对应学习材料，并带上还剩几次。
        # 逐词要查的数据先一次查齐（prefetch_review_inputs），结果与逐词查询相同
        steps = recently_opened_steps(user_id)
        prefetch_review_inputs(user_id, [review['word_id'] for review in reviews] + list(steps))
        for review in reviews:
            state = review_state(user_id, review['word_id'])
            if state is None:
                review['recommended_module'] = study_module(user_id, review['word_id'], review.get('recommended_module'))
                continue
            review['recommended_module'] = review_entry_module(user_id, review['word_id'], state)
            review.update(review_summary(state))

        payload = {
            'success': True,
            'data': reviews,
            # 这份列表是什么时候的（查之前的服务器时间）：混合复习拿它当这一轮的开始，之后别的设备上复习完的才认得出来
            'asOf': as_of,
            # 还没到期的词里最早的那个什么时候到（UTC）；一个都没有时为空。没有到期词时告诉学习者下次什么时候来
            'nextReviewAt': next_review_after_now(user_id),
            'calendar': study_calendar(user_id),
            # 学到一半的词：复习完（或换了设备）从这里接着学
            'unfinished': unfinished_word(user_id, steps),
        }
        # 首页带上正在学的词：这个词第一轮练完了没有。没练完的，首页给「接着学」，不让他从自评重来；
        # 不用再接着学的（换了等级、放了两个多星期）也按练完了算，和 unfinished 一个口径
        current = request.args.get('current', type=int)
        if current is not None:
            payload['current'] = {'wordId': current, 'practiced': nothing_to_resume(user_id, current)}
        # 首页把下一个要学的新词摆出来：和自评页问的是同一个（都用 next_new_word，顺序固定）
        if request.args.get('next') == '1':
            payload['nextWord'] = upcoming_new_word(user_id)
        return jsonify(payload)
        
    except Exception as e:
        return _internal_error('review/due', e)

# ---- 混合复习：一轮最多 4 个到期的词，题目混在一起做，每个词仍各是一节学习会话 ----
ROUND_MAX_WORDS = 4
# 新题的素材（短释义、不能同题的词），键是汉字词。文件不在或坏了时两种新题都不出，其余照常
REVIEW_QUESTIONS_PATH = os.path.join(basedir, 'data', 'review_questions.json')
# 词库索引在内存里留多久（秒）。词库只在启动时和手动跑脚本时变，不必每次取题都读一遍全表
REVIEW_LEXICON_SECONDS = 600
_review_lexicon_cache = {'key': None, 'read_at': 0.0, 'lexicon': None}
_beginner_extras_cache = {'key': None, 'read_at': 0.0, 'extras': None}
_upper_extras_cache = {}  # 每级各存一份，不能让六级的「冲」盖住五级的
# 一、二级手写的例外（哪些词意思分不开、听着分不开，哪些不考意思），键是汉字词
BEGINNER_QUESTIONS_PATH = os.path.join(basedir, 'data', 'beginner_questions.json')


# 有这个文件就关掉混合复习。用文件不用环境变量：线上 touch 一下马上生效，不用重启（PM2 改环境变量要重建进程，容易弄丢密钥）
REVIEW_ROUNDS_OFF_FILE = os.path.join(basedir, 'data', 'review_rounds_off')


def review_rounds_enabled():
    """混合复习开没开。线上出问题时 touch data/review_rounds_off 关掉，删掉这个文件恢复；关着时前端退回逐词复习，
    不用等网页和 App 发版。已经开始的一轮照样能交作答"""
    return not os.path.exists(REVIEW_ROUNDS_OFF_FILE)


def review_lexicon():
    """三、四级（和论文词库）的词库索引（review_round.Lexicon），隔 REVIEW_LEXICON_SECONDS 或加了新词（最大词号变了）才重读"""
    key = db.session.query(func.max(Word.id)).scalar()
    cached = _review_lexicon_cache
    if cached['key'] == key and time.monotonic() - cached['read_at'] < REVIEW_LEXICON_SECONDS:
        return cached['lexicon']
    lexicon = review_round.Lexicon(lexicon_rows(words_on_side(False)), db.session.query(ConfusablePair.word1_id, ConfusablePair.word2_id).all())
    cached.update(key=key, read_at=time.monotonic(), lexicon=lexicon)
    return lexicon


def lexicon_rows(side):
    """这一边的词，给 review_round.Lexicon 建索引用"""
    hanzi = {}
    for word_id, character in db.session.query(Character.word_id, Character.character).order_by(Character.id):
        hanzi[word_id] = hanzi.get(word_id, '') + character
    return [(word_id, hanzi[word_id], *rest) for word_id, *rest in db.session.query(
        Word.id, Word.pinyin, Word.definition, Word.audio, Word.hsk_level).filter(side) if word_id in hanzi]


def upper_extras(level):
    """五级起每级一份词库和素材，只向下借干扰项。同形词只留最高一级的，另记低级读音给题干标拼音。"""
    base = review_round.load_materials(REVIEW_QUESTIONS_PATH)
    key = db.session.query(func.max(Word.id)).scalar(), base
    cached = _upper_extras_cache.setdefault(level, {})
    if cached.get('key') == key and time.monotonic() - cached['read_at'] < REVIEW_LEXICON_SECONDS:
        return cached['extras']
    extras = None
    if base and level_has_words(level):
        # 一次拼出字形。一二级只查读音，三四级起可以做选项；逐级加上本级的短释义和近义词。
        rows = lexicon_rows(func.coalesce(Word.hsk_level, 0) <= level)
        notes = {i: json.loads(raw) if raw else {} for i, raw in db.session.query(
            Word.id, Word.notes).filter(Word.hsk_level.between(UPPER_LEVEL, level))}
        taught, candidates, materials = {}, [], base
        for row in rows:
            if not is_upper(row[5]):
                taught.setdefault(row[1], []).append(row[2])
                if row[5] not in BEGINNER_LEVELS:
                    candidates.append(row)
        try:
            for n in range(UPPER_LEVEL, level + 1):
                own = [row for row in rows if row[5] == n]
                if not own:
                    continue
                materials = review_round.with_upper_words(materials.data, [
                    (hanzi, pinyin, notes[i]['gloss'], notes[i].get('near', []))
                    for i, hanzi, pinyin, *_ in own if notes[i].get('gloss')], taught)
                names = {row[1] for row in own}
                candidates = [row for row in candidates if row[1] not in names] + own
                for _, hanzi, pinyin, *_ in own:
                    taught.setdefault(hanzi, []).append(pinyin)
            extras = review_round.Lexicon(candidates, db.session.query(ConfusablePair.word1_id, ConfusablePair.word2_id).all()), materials
        except ValueError as e:
            print(f'❌ HSK{level} 的词听音选词、看词选意思都不出：短释义、近义词的格式不对（{e}）', file=sys.stderr)
    cached.update(key=key, read_at=time.monotonic(), extras=extras)
    return extras


def round_materials(level):
    """这一级的词看词选意思的素材（短释义、不能同题的词）；用不了时为 None"""
    if level in BEGINNER_LEVELS or is_upper(level):
        known = beginner_extras() if level in BEGINNER_LEVELS else upper_extras(level)
        return known[1] if known else None
    return review_round.load_materials(REVIEW_QUESTIONS_PATH)


def beginner_extras():
    """一、二级的 (词库索引, 素材 BeginnerMaterials)，隔多久重读同 review_lexicon；还没导入一、二级的词、例外清单坏了时为 None。
    和三、四级的分开：同一个词两边都有的（要、可以），意思和题都是各自的"""
    key = db.session.query(func.max(Word.id)).scalar()
    cached = _beginner_extras_cache
    if cached['key'] == key and time.monotonic() - cached['read_at'] < REVIEW_LEXICON_SECONDS:
        return cached['extras']
    hanzi = {}
    for word_id, character in db.session.query(Character.word_id, Character.character).join(Word, Word.id == Character.word_id).filter(
            words_on_side(True)).order_by(Character.id):
        hanzi[word_id] = hanzi.get(word_id, '') + character
    rows = [(word_id, hanzi[word_id], *rest) for word_id, *rest in db.session.query(
        Word.id, Word.pinyin, Word.definition, Word.audio, Word.hsk_level, Word.freq_rank).filter(words_on_side(True)) if word_id in hanzi]
    extras = None
    if rows:
        try:
            with open(BEGINNER_QUESTIONS_PATH, encoding='utf-8') as f:
                materials = review_round.BeginnerMaterials(json.load(f), [(row[1], row[2], row[3]) for row in rows])
            extras = review_round.Lexicon(rows, db.session.query(ConfusablePair.word1_id, ConfusablePair.word2_id).all()), materials
        except (OSError, ValueError) as e:
            print(f'❌ 一、二级的新题用不了：{BEGINNER_QUESTIONS_PATH}（{e}）', file=sys.stderr)
    cached.update(key=key, read_at=time.monotonic(), extras=extras)
    return extras


def last_extra_answers(user_id, word_ids):
    """这些词上次考新题的 {词号: (题型, 对错)}"""
    return {word_id: answers[-1] for word_id, answers in extra_history(user_id, word_ids).items()}


def extra_history(user_id, word_ids):
    """这些词以前考过的新题 {词号: [(题型, 对错)]}，按先后；看第一次作答，不看这一轮末尾的重考"""
    rows = (db.session.query(LearningSession.word_id, ExtraExerciseRecord.question_type, ExtraExerciseRecord.is_correct)
            .join(ExtraExerciseRecord, ExtraExerciseRecord.session_id == LearningSession.session_id)
            .filter(LearningSession.user_id == user_id, LearningSession.word_id.in_(word_ids),
                    ExtraExerciseRecord.is_retry.is_(False))
            .order_by(func.coalesce(ExtraExerciseRecord.answered_at, ExtraExerciseRecord.created_at),
                      ExtraExerciseRecord.id).all())
    found = {}
    for word_id, question_type, is_correct in rows:
        found.setdefault(word_id, []).append((question_type, is_correct))
    return found


def definition_distractors(word_ids):
    """这些词释义题里现成的干扰项 {词号: [汉字词]}"""
    found = {}
    for word_id, options, answer in (
            plain_items(word_ids).with_entities(ExerciseItem.word_id, ExerciseItem.options_json, ExerciseItem.correct_answer)
            .filter(ExerciseItem.question_type == 'definition')
            .order_by(ExerciseItem.id)):
        found.setdefault(word_id, []).extend(
            _OPTION_NOTE.sub('', o) for o in json.loads(options or '[]') if isinstance(o, str) and o != answer)
    return found


def round_extras(user_id, items, materials, can=frozenset(), quiet=False):
    """给一轮里的词配新题 {词号: 新题}。新题是附加的：哪里出错都只是这一轮没有新题，论文三种题照常做。
    can：客户端认得的、听音和看词选意思以外的题型；quiet：不出听音（见 quiet_now）"""
    beginners = [item for item in items if item['level'] in BEGINNER_LEVELS]
    others = [item for item in items if item not in beginners and not is_upper(item['level'])]
    extras = {**standard_extras(user_id, others, materials, quiet), **beginner_round_extras(user_id, beginners, can, quiet)}
    # 五级起每级用自己的词库，干扰项可以来自低级，所以同轮上限仍按整轮的词算。
    round_words = {item['word'] for item in items}
    for level in sorted({item['level'] for item in items if is_upper(item['level'])}):
        own = [item for item in items if item['level'] == level]
        extras.update(standard_extras(user_id, own, materials, quiet, level, round_words))
    return extras


# 连词成句的句子里，要考的词以外最多几个没学过的一、二级词。再多就只能猜（学到第 5 个词，句子里的谢谢、来、看都没学过）
ORDER_NEW_WORDS = 1


def order_words_known(question, hanzi, lexicon, learned):
    """复习时这句话排得出来：别的词（照拼音行里分好的，词表以外的不管）没学过的不超过 ORDER_NEW_WORDS 个。
    question：order_payload；hanzi：要考的词；learned：学过的词（汉字）"""
    words = {token.partition('/')[0] for token in question['order']['pinyin'].split()}
    return len({word for word in words if word in lexicon.by_word} - learned - {hanzi}) <= ORDER_NEW_WORDS


def beginner_round_extras(user_id, items, can, quiet):
    """一、二级的词：四种题轮着来（review_round.next_beginner_type）。连词成句要学过至少两次，也就是第二次复习起才出，
    而且句子里的词大多学过（order_words_known）；出不了的轮到别的题"""
    if not items or not EXTRA_EXERCISE_SCHEMA_READY:
        return {}
    try:
        known = beginner_extras()
        if known is None:
            return {}
        lexicon, materials = known
        history = extra_history(user_id, [item['wordId'] for item in items])
        learned = [lexicon.by_id[word_id]
                   for (word_id,) in db.session.query(UserProgress.word_id).filter_by(user_id=user_id)
                   if word_id in lexicon.by_id]
        builder = review_round.BeginnerQuestions(materials, lexicon, learned, [item['word'] for item in items])
        # 三、四级里学过的同一个词，句子里碰到也认得
        familiar = ({entry.word for entry in learned} | {lexicon.by_id[word_id].word for word_id in words_learned_elsewhere(user_id)
                                                         if word_id in lexicon.by_id}) if 'order' in can else set()
        found = {}
        for item in items:
            word = db.session.get(Word, item['wordId'])
            state = review_state(user_id, word.id)
            ready = {'part': 'part' in can and part_payload(word, item['word']),
                     'order': 'order' in can and state['reviews_done'] + state['after_completion'] >= 1 and order_payload(word, item['word'])}
            if ready['order'] and not order_words_known(ready['order'], item['word'], lexicon, familiar):
                ready['order'] = None
            extra = builder.pick(word.id, history.get(word.id, []), {kind: round_payload(question) for kind, question in ready.items() if question}, quiet)
            if extra and not can & {'part', 'order'}:
                # 旧版 App 只认得这两种，字段也只给这两个
                extra = {key: extra[key] for key in ('preferred', 'listen', 'meaning')}
            found[word.id] = extra
        return found
    except Exception as e:
        db.session.rollback()
        print(f"❌ 混合复习里一、二级的新题没配出来（{hide_guest_ids(user_id)}）: {_error_summary(e)}", file=sys.stderr)
        return {}


def round_payload(question):
    """补部件、连词成句整理成混合复习里新题的样子（同听音、看词选意思）"""
    kind = question['type']
    return {'id': question['id'], 'type': kind, 'stem': question['question'], 'answer': question['correctAnswer'],
            'options': [{'text': option} for option in question['options']], kind: question[kind]}


def standard_extras(user_id, items, materials, quiet, upper_level=None, round_words=None):
    """三、四级的词：听音选词、看词选意思。upper_level：五级起换成自己的词库和素材（upper_extras）"""
    if not items or materials is None or not EXTRA_EXERCISE_SCHEMA_READY:
        return {}
    try:
        if upper_level:
            known = upper_extras(upper_level)
            if known is None:
                return {}
            lexicon, materials = known
        else:
            lexicon = review_lexicon()
        word_ids = [item['wordId'] for item in items]
        learned = [lexicon.by_id[word_id]
                   for (word_id,) in db.session.query(UserProgress.word_id).filter_by(user_id=user_id)
                   if word_id in lexicon.by_id]
        distractors = definition_distractors(word_ids)
        for item in items:
            distractors.setdefault(item['wordId'], FIXED_DISTRACTORS.get(item['word'], []))
        audio = option_audio({name for names in distractors.values() for name in names})
        last = last_extra_answers(user_id, word_ids)
        builder = review_round.ExtraQuestions(materials, lexicon, learned, round_words or [item['word'] for item in items])
        return {word_id: builder.for_word(
                    word_id, [builder.entry(name, audio.get(name, '')) for name in distractors[word_id]],
                    last.get(word_id), quiet)
                for word_id in word_ids}
    except Exception as e:
        db.session.rollback()
        print(f"❌ 混合复习的新题没配出来（{hide_guest_ids(user_id)}）: {_error_summary(e)}", file=sys.stderr)
        return {}


def round_item(user_id, word_id, can=frozenset()):
    """一轮里的一个词：这次复习要考的题，和到期列表同样的复习进度。
    不存在的词、没学过的、第一次练习还没做完的（仍走练习页）返回 None"""
    word = db.session.get(Word, word_id)
    state = review_state(user_id, word_id) if word is not None else None
    if state is None or state['pending'] or get_word_hanzi(word_id) is None:
        return None
    exercises = word_exercise_set(word, remaining_review_types(user_id, word_id), can=can, plan=upper_plan(user_id, word, can))
    if exercises is None:
        return None
    return {
        'wordId': word_id,
        'word': exercises['word'],
        'pinyin': word.pinyin,
        'audio': word.audio or '',
        'definition': word.definition,
        'phase': 'learning' if not state['completed'] else 'relearning' if state['relearning'] else 'consolidation',
        'recommendedModule': review_entry_module(user_id, word_id, state),
        'missedTypes': state['last_wrong_types'],
        'reviewsRemaining': review_summary(state)['reviews_remaining'],
        'questions': exercises['questions'],
        'extra': None,
        'level': word.hsk_level,
        **({'notes': word_notes(word)} if is_upper(word.hsk_level) else {}),
    }


@app.route('/api/review/user/<user_id>/round', methods=['GET'])
@require_authentication(allow_url_param=True)
def get_review_round(user_id, current_user_id=None, **kwargs):
    """混合复习的一轮：words 里各词（最多 ROUND_MAX_WORDS 个）这次要考的题，加上两种新题（extras=0 时不配）。
    只读，不建会话；词由前端从到期列表里挑"""
    try:
        if user_id != current_user_id:
            return jsonify({
                'success': False,
                'error': 'You can only access your own data',
                'code': 'PERMISSION_DENIED'
            }), 403

        materials = review_round.load_materials(REVIEW_QUESTIONS_PATH)
        payload = {
            'success': True,
            'enabled': review_rounds_enabled(),
            'version': materials.version if materials else None,
            # 这一轮从服务器的什么时候算起：续做时原样当 since 传回来，设备的钟不准也不影响
            'startedAt': datetime.utcnow().isoformat(timespec='milliseconds') + 'Z',
            'data': [],
        }
        if not payload['enabled']:
            return jsonify(payload)

        can = declared_types()
        parts = (part.strip() for part in request.args.get('words', '').split(','))
        word_ids = list(dict.fromkeys(int(p) for p in parts if re.fullmatch(_QUESTION_NUMBER, p)))[:ROUND_MAX_WORDS]
        prefetch_review_inputs(user_id, word_ids)
        items = []
        for word_id in word_ids:
            try:
                item = round_item(user_id, word_id, can)
            except Exception as e:
                # 一个词的题坏了只略过它，别的词照常复习；前端把没返回的词退回练习页
                db.session.rollback()
                print(f"❌ 混合复习取不到这个词的题（{word_id}）: {_error_summary(e)}", file=sys.stderr)
                continue
            if item:
                items.append(item)
        if request.args.get('extras') != '0':
            extras = round_extras(user_id, items, materials, can, quiet_now())
            for item in items:
                item['extra'] = extras.get(item['wordId'])
        for item in items:
            del item['level']  # 只在这里分两边用，接口不带
        payload['data'] = items
        return jsonify(payload)

    except Exception as e:
        return _internal_error('review/round', e)


@app.route('/api/review/user/<user_id>/round/status', methods=['GET', 'POST'])
@require_authentication(allow_url_param=True)
def get_review_round_status(user_id, current_user_id=None, **kwargs):
    """没做完的一轮接着做之前问（只读）：sessions（词号:这一轮的会话号，没有的留空）里的词，
    从 since（取这一轮时的 startedAt）以后有没有在别的会话里答过题。答过的（换了设备、在旧 App 上复习过）
    superseded 为真，前端把它从这一轮去掉，不然旧的一轮会盖掉新排的日程。
    POST：{"since": …, "sessions": {词号: 会话号}}，会话号不进网址（以前建的会话，编号里拼着访客编号）；
    旧版 App 用 GET，sessions 写成 词号:会话号,…"""
    try:
        if user_id != current_user_id:
            return jsonify({
                'success': False,
                'error': 'You can only access your own data',
                'code': 'PERMISSION_DENIED'
            }), 403

        if request.method == 'POST':
            body = request.get_json(silent=True)
            asked = body.get('sessions') if isinstance(body, dict) else None
            if not isinstance(asked, dict) or not all(isinstance(session_id, str) for session_id in asked.values()):
                return jsonify({'success': False, 'error': 'sessions must map word ids to session ids'}), 400
            since, pairs = body.get('since'), asked.items()
        else:
            since = request.args.get('since')
            pairs = [part.strip().partition(':')[::2] for part in request.args.get('sessions', '').split(',')]
        since = client_time_value(since)
        if since is None:
            return jsonify({'success': False, 'error': 'since must be an ISO date-time string'}), 400
        sessions = {int(word_id): session_id for word_id, session_id in pairs if re.fullmatch(_QUESTION_NUMBER, word_id)}
        # 作答时间和排期一个口径（answer_time_column）：这一轮开始之前答的、之后才传上来的不算
        answered = (db.session.query(LearningSession.word_id, LearningSession.session_id)
                    .join(ExerciseRecord, ExerciseRecord.session_id == LearningSession.session_id)
                    .filter(LearningSession.user_id == user_id, LearningSession.word_id.in_(list(sessions)),
                            answer_time_column() >= since)
                    .distinct().all())
        superseded = {word_id for word_id, session_id in answered if session_id != sessions[word_id]}
        return jsonify({
            'success': True,
            'enabled': review_rounds_enabled(),
            'data': {str(word_id): {'superseded': word_id in superseded} for word_id in sessions},
        })

    except Exception as e:
        return _internal_error('review/round/status', e)


@app.route('/api/analytics/user/<user_id>/dashboard', methods=['GET'])
@require_authentication(allow_url_param=True)
def get_user_dashboard(user_id, current_user_id=None, **kwargs):
    """获取用户学习dashboard数据"""
    try:
        # 验证权限：用户只能查看自己的Dashboard
        if user_id != current_user_id:
            return jsonify({
                'success': False,
                'error': 'You can only access your own data',
                'code': 'PERMISSION_DENIED'
            }), 403
        
        time_range = request.args.get('range', 'month')  # week, month, all
        # 浏览器、手机的 getTimezoneOffset()（分钟，UTC 减本地时间，北京是 -480）：「今天」按用户的本地日期算，
        # 不然北京时间早上 8 点前学的都算到前一天。不带或不合法时按 UTC
        try:
            tz_offset = int(request.args.get('tzOffset', '0'))
        except ValueError:
            tz_offset = 0
        if not -840 <= tz_offset <= 840:
            tz_offset = 0

        dashboard_data = generate_dashboard_data(user_id, time_range, tz_offset)
        
        return jsonify({
            'success': True,
            'data': dashboard_data
        })
        
    except Exception as e:
        return _internal_error('analytics/dashboard', e)

@app.route('/api/analytics/user/<user_id>/progress', methods=['GET'])
@require_authentication(allow_url_param=True)
def get_user_detailed_progress(user_id, current_user_id=None, **kwargs):
    """获取用户详细学习进度"""
    try:
        # 验证权限：用户只能查看自己的进度
        if user_id != current_user_id:
            return jsonify({
                'success': False,
                'error': 'You can only access your own data',
                'code': 'PERMISSION_DENIED'
            }), 403
        
        conn = get_db_connection()
        cursor = conn.cursor()
        
        # 获取用户进度列表
        cursor.execute("""
            SELECT up.word_id, w.pinyin, up.mastery_level, up.confidence_score,
                   up.total_study_time_seconds, up.total_sessions, up.total_attempts, up.correct_attempts,
                   up.last_studied, up.next_review_suggested, up.learning_efficiency
            FROM user_progress up
            JOIN word w ON up.word_id = w.id
            WHERE up.user_id = ?
            ORDER BY up.mastery_level DESC, up.last_studied DESC
        """, (user_id,))
        
        results = cursor.fetchall()
        progress_list = []
        
        for result in results:
            word_id, pinyin, mastery_level, confidence_score, total_time, sessions, attempts, correct, last_studied, next_review, efficiency = result
            
            progress_list.append({
                'wordId': word_id,
                'word': pinyin,
                'masteryLevel': mastery_level,
                'confidenceScore': confidence_score,
                'totalStudyTime': total_time,
                'totalSessions': sessions,
                'accuracyRate': correct / max(attempts, 1),
                'lastStudied': last_studied,
                'nextReview': next_review,
                'learningEfficiency': efficiency
            })
        
        conn.close()
        
        return jsonify({
            'success': True,
            'data': progress_list
        })
        
    except Exception as e:
        return _internal_error('analytics/progress', e)

@app.route('/api/stats', methods=['GET'])
def get_system_stats():
    """获取系统统计信息"""
    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        
        # 基础统计
        cursor.execute("SELECT COUNT(*) FROM user_profile")
        user_count = cursor.fetchone()[0]
        
        cursor.execute("SELECT COUNT(*) FROM word")
        word_count = cursor.fetchone()[0]
        
        cursor.execute("SELECT COUNT(*) FROM learning_session")
        session_count = cursor.fetchone()[0]
        
        cursor.execute("SELECT COUNT(*) FROM exercise_record")
        exercise_count = cursor.fetchone()[0]
        
        # 进度统计
        cursor.execute("""
            SELECT 
                AVG(mastery_level) as avg_mastery,
                AVG(learning_efficiency) as avg_efficiency,
                COUNT(*) as progress_records
            FROM user_progress
        """)
        progress_stats = cursor.fetchone()
        
        # 最近活动
        cursor.execute("""
            SELECT COUNT(*) FROM learning_session 
            WHERE created_at >= datetime('now', '-7 days')
        """)
        recent_sessions = cursor.fetchone()[0]
        
        conn.close()
        
        stats = {
            'totalUsers': user_count,
            'totalWords': word_count,
            'totalSessions': session_count,
            'totalExercises': exercise_count,
            'recentSessions': recent_sessions,
            'averageMastery': progress_stats[0] if progress_stats[0] else 0,
            'averageEfficiency': progress_stats[1] if progress_stats[1] else 0,
            'progressRecords': progress_stats[2] if progress_stats[2] else 0,
            'adaptiveEngine': recommendation_engine is not None,
            'spacedRepetition': spaced_repetition is not None,
            # 学习会话表、作答表的列齐不齐（启动时补列失败为假，开会话、交作答会出错）
            'learningSessionSchema': LEARNING_SESSION_SCHEMA_READY and EXERCISE_RECORD_SCHEMA_READY,
            # 词、字、题目表的列齐不齐（为假时词条、出题会出错）
            'materialSchema': MATERIAL_SCHEMA_READY,
            # 新题作答表建好没有（没建好时不出新题，别的不受影响）
            'extraExerciseSchema': EXTRA_EXERCISE_SCHEMA_READY
        }
        
        return jsonify({
            'success': True,
            'data': stats
        })
        
    except Exception as e:
        return _internal_error('stats', e)

# ================================================
# 简化版推荐函数（fallback）
# ================================================

def get_simple_recommendation(user_id, context):
    """简化版推荐（当推荐引擎不可用时）：选一个用户还没学过的词"""
    studied = db.session.query(Word.id).filter(or_(
        Word.id.in_(db.session.query(UserProgress.word_id).filter_by(user_id=user_id)), Word.id.in_(words_learned_elsewhere(user_id))))
    has_materials = db.session.query(Example.word_id)
    # 只推有汉字（character 行）的词，同推荐引擎：没有的拼不出词形，自评页没法问，也出不了题
    has_chars = db.session.query(Character.word_id)
    word = (
        Word.query.filter(Word.id.in_(has_materials), Word.id.in_(has_chars), ~Word.id.in_(studied),
                          Word.hsk_level == user_hsk_level(user_id))
        .order_by(Word.freq_rank, Word.id).first()
        or Word.query.filter(Word.id.in_(has_materials), Word.id.in_(has_chars), ~Word.id.in_(studied), words_on_side(False)).order_by(Word.id).first()
        or Word.query.filter(Word.id.in_(has_materials), Word.id.in_(has_chars)).order_by(Word.id).first()
        or Word.query.filter(Word.id.in_(has_chars)).order_by(Word.id).first()
    )
    level = user_hsk_level(user_id)
    if word is not None and (level in BEGINNER_LEVELS or is_upper(level)) and word.hsk_level != level:
        word = None  # 一、二级和五级及以上学完就是学完了，同推荐引擎
    if word is None:
        # 没有能学的词（词库不全，或者一、二级学完了）：如实说没有，同推荐引擎的 all_caught_up，不编一个词号出来
        return {
            'type': 'all_caught_up',
            'priority': 'low',
            'word_id': None,
            'word': None,
            'reason': 'There are no new words to learn right now',
            'next_review_at': None,
            'algorithm_version': 'simple_1.0'
        }
    vks_modules = {'A': 'character', 'B': 'word', 'C': 'collocation', 'D': 'sentence', 'E': 'exercise'}
    vks_level = context.get('vks_level') if context else None
    hanzi = get_word_hanzi(word.id)
    return {
        'type': 'simple_recommendation',
        'priority': 'medium',
        'word_id': word.id,
        'word': hanzi or word.pinyin,
        'reason': '',  # 看板的标题已经写着「New word」
        'recommended_module': study_module(user_id, word.id, vks_modules.get(vks_level, 'word')),
        'confidence': 0.5,
        'estimated_time': 300,
        'algorithm_version': 'simple_1.0'
    }

def get_simple_due_reviews(user_id, limit):
    """简化版到期复习（当SRS不可用时）。已经排了日程的按日程（学习期的日程不靠引擎也排得出来，
    排不了的排到现在，见 planned_review），没有日程的按「三天没学」"""
    conn = get_db_connection()
    cursor = conn.cursor()
    
    try:
        cursor.execute("""
            SELECT up.word_id, w.pinyin, up.mastery_level, up.last_studied, up.review_count,
                   CAST(julianday('now') - julianday(COALESCE(up.next_review_suggested,
                                                              datetime(up.last_studied, '+3 days'))) AS INTEGER)
            FROM user_progress up
            JOIN word w ON up.word_id = w.id
            WHERE up.user_id = ?
            AND (datetime(up.next_review_suggested) <= datetime('now')
                 OR (up.next_review_suggested IS NULL AND up.last_studied < datetime('now', '-3 days')))
            ORDER BY COALESCE(up.next_review_suggested, up.last_studied) ASC
            LIMIT ?
        """, (user_id, limit))
        
        results = cursor.fetchall()
        reviews = []
        # 汉字一次查齐（与 get_word_hanzi 同序），不逐词各查一次
        hanzi_by_word = {}
        word_ids = sorted({row[0] for row in results})
        for start in range(0, len(word_ids), 500):
            chunk = word_ids[start:start + 500]
            cursor.execute(f"SELECT word_id, character FROM character WHERE word_id IN ({','.join('?' * len(chunk))}) "
                           "ORDER BY word_id, id", chunk)
            for word_id, character in cursor.fetchall():
                hanzi_by_word[word_id] = hanzi_by_word.get(word_id, '') + character

        for result in results:
            word_id, pinyin, mastery_level, last_studied, review_count, overdue = result
            mastery_level = mastery_level or 0
            reviews.append({
                'word_id': word_id,
                'word': hanzi_by_word.get(word_id) or pinyin,
                'pinyin': pinyin,
                'mastery_level': mastery_level,
                'days_overdue': max(0, overdue or 0),
                'review_count': review_count or 0,
                'priority_score': 1 - mastery_level,
                # 前端没有 'review' 这个模块；与 adaptive_engine 的默认复习模块一致
                'recommended_module': 'word'
            })
        
        return reviews
        
    finally:
        conn.close()

def generate_dashboard_data(user_id, time_range, tz_offset_minutes=0):
    """生成dashboard数据。tz_offset_minutes：用户的 getTimezoneOffset()，按它把 UTC 时间换成本地日期"""
    conn = get_db_connection()
    cursor = conn.cursor()
    # 库里的时间都是 UTC；SQLite 的日期修饰符把它挪到用户的本地时间再取日期（北京是 '+480 minutes'）
    local_shift = f'{-int(tz_offset_minutes):+d} minutes'
    # 「今天」从清早 4 点算起，和复习、到期列表的换天一致：半夜学完马上看，前面学的还在
    study_shift = f'{-int(tz_offset_minutes) - REVIEW_DAY_START.hour * 60:+d} minutes'

    try:
        # 时间范围过滤
        if time_range == 'week':
            date_filter = "datetime('now', '-7 days')"
        elif time_range == 'month':
            date_filter = "datetime('now', '-30 days')"
        else:
            date_filter = "datetime('1970-01-01')"  # 所有时间
        
        # 学习概览
        cursor.execute(f"""
            SELECT 
                COUNT(*) as total_sessions,
                SUM(COALESCE(active_time_seconds, duration_seconds)) as total_time,
                AVG(COALESCE(active_time_seconds, duration_seconds)) as avg_session_time,
                COUNT(CASE WHEN completed = 1 THEN 1 END) as completed_sessions
            FROM learning_session
            WHERE user_id = ? AND start_time >= {date_filter}
        """, (user_id,))
        
        overview = cursor.fetchone()
        
        # 掌握程度分布
        cursor.execute("""
            SELECT 
                COUNT(CASE WHEN mastery_level >= 0.8 THEN 1 END) as mastered,
                COUNT(CASE WHEN mastery_level >= 0.6 AND mastery_level < 0.8 THEN 1 END) as learning,
                COUNT(CASE WHEN mastery_level < 0.6 THEN 1 END) as struggling,
                COUNT(*) as total
            FROM user_progress
            WHERE user_id = ?
        """, (user_id,))
        
        mastery_dist = cursor.fetchone()
        
        # 准确率趋势（按题型）
        cursor.execute(f"""
            SELECT 
                er.question_type,
                COUNT(*) as total,
                SUM(CASE WHEN er.is_correct = 1 THEN 1 ELSE 0 END) as correct
            FROM exercise_record er
            JOIN learning_session ls ON er.session_id = ls.session_id
            WHERE ls.user_id = ? AND COALESCE(er.answered_at, er.created_at) >= {date_filter}
            GROUP BY er.question_type
        """, (user_id,))
        
        accuracy_by_type = cursor.fetchall()
        
        # 学习时间趋势（最近7天）
        cursor.execute("""
            SELECT 
                DATE(start_time, ?) as date,
                SUM(COALESCE(active_time_seconds, duration_seconds)) as daily_time,
                COUNT(*) as daily_sessions
            FROM learning_session
            WHERE user_id = ? AND start_time >= datetime('now', '-7 days')
            GROUP BY DATE(start_time, ?)
            ORDER BY date
        """, (local_shift, user_id, local_shift))
        
        daily_stats = cursor.fetchall()
        
        # 学习时长用有效时长（切到后台、停着不动的时间不算，追踪器单独记了）；早期会话没有这一列时退回总时长。
        # 今日统计。学过的词不算 VKS 自评页的会话：自评页曾经一律记在默认的 1 号词上，
        # 学一个新词会多算一个「发生」。辨析页的会话记在那一对的第一个词上，只是看了讲解，也不算学过它
        # 练过题才算学过，和下面「HSK n words studied」同一个口径：只翻了两页就走的词，
        # 以前「今天学过 1 个」和「一共学过 0 个」会同时出现在看板上
        cursor.execute("""
            SELECT 
                COUNT(*) as sessions,
                SUM(COALESCE(active_time_seconds, duration_seconds)) as study_time,
                COUNT(DISTINCT CASE WHEN module_type NOT IN ('entrance', 'contrast')
                    AND word_id IN (SELECT word_id FROM user_progress WHERE user_id = ?) THEN word_id END) as words_studied
            FROM learning_session
            WHERE user_id = ? AND DATE(start_time, ?) = DATE('now', ?)
        """, (user_id, user_id, study_shift, study_shift))
        
        today = cursor.fetchone()
        
        # 今日练习统计：做了几道题、第一次就答对的占多少。同一节里同一道题只算第一次作答，和掌握度（recent_accuracy）、
        # 做完一个词的小结（Right on the first try）同一个口径：答错以后再练的那几次也算进来的话，刚学完第一个词的人
        # 会在看板上看到「今天 50%、最近 33%」
        cursor.execute("""
            SELECT 
                COUNT(*) as exercises,
                AVG(CASE WHEN is_correct = 1 THEN 1.0 ELSE 0.0 END) as accuracy
            FROM exercise_record er
            JOIN learning_session ls ON er.session_id = ls.session_id
            WHERE ls.user_id = ? AND DATE(COALESCE(er.answered_at, er.created_at), ?) = DATE('now', ?)
              AND er.id = (SELECT MIN(e2.id) FROM exercise_record e2
                           WHERE e2.session_id = er.session_id AND e2.question_id = er.question_id)
        """, (user_id, study_shift, study_shift))
        
        today_exercises = cursor.fetchone()
        
        # 到期的词。给出词号：今天复习过的词今天不再出现，由前端去掉（记在学习位置里，这里不知道）
        cursor.execute("""
            SELECT word_id FROM user_progress
            WHERE user_id = ? AND datetime(next_review_suggested) <= datetime('now')
            ORDER BY word_id
        """, (user_id,))
        
        due_word_ids = [row[0] for row in cursor.fetchall()]
        
        # 整体进度。总词数只数学习者这一边的
        total_words = Word.query.filter(same_side(user_hsk_level(user_id))).count()

        # 首页的进度条和等级切换：一到六级的词（三级起见 data/hsk3_frequency_tiers.csv 等四张表）各一共几个、学过几个
        levels = level_progress(user_id)
        # 老版一直能看到五级的统计，但五级版没有六级的示例词，也不认得六级的选中状态。
        top = client_top_level()
        visible_top = max(UPPER_LEVEL, top)
        levels = {n: counts for n, counts in levels.items() if int(n) <= visible_top}
        
        cursor.execute("""
            SELECT 
                AVG(mastery_level) as avg_mastery
            FROM user_progress
            WHERE user_id = ?
        """, (user_id,))
        
        avg_mastery = cursor.fetchone()[0] or 0
        # 这一级学完了才有：接着去哪一级
        finished = finished_level(user_id, levels, top)
        
        dashboard = {
            'overview': {
                'totalSessions': overview[0] or 0,
                'totalStudyTime': overview[1] or 0,
                'averageSessionTime': overview[2] or 0,
                'completionRate': (overview[3] / max(overview[0], 1)) if overview[0] else 0
            },
            'masteryDistribution': {
                'mastered': mastery_dist[0] or 0,
                'learning': mastery_dist[1] or 0,
                'struggling': mastery_dist[2] or 0,
                'total': mastery_dist[3] or 0
            },
            'accuracyByType': [
                {
                    'questionType': row[0],
                    'accuracy': row[2] / max(row[1], 1),
                    'totalAttempts': row[1]
                }
                for row in accuracy_by_type
            ],
            'dailyProgress': [
                {
                    'date': row[0],
                    'studyTime': row[1] or 0,
                    'sessions': row[2] or 0
                }
                for row in daily_stats
            ],
            'todayStats': {
                'studyTimeMinutes': int((today[1] or 0) / 60),
                'wordsReviewed': today[2] or 0,
                'exercisesCompleted': today_exercises[0] or 0,
                'averageAccuracy': today_exercises[1] or 0
            },
            'overallProgress': {
                'totalWords': total_words,
                'studiedWords': mastery_dist[3] or 0,
                'masteredWords': mastery_dist[0] or 0,
                'averageMastery': avg_mastery,
                # 选了五级、一个词都没学过的人打开旧版 App：它不认得 5，当成没选过，会问一遍再存成一级，盖掉他选的。给它 4 就不问
                'hskLevel': min(user_hsk_level(user_id), visible_top if mastery_dist[3] else top),
                # 没选过的和选了四级的，上面都是 4：网页要分清，没选过的新人从一级学起
                'levelChosen': chosen_hsk_level(user_id) is not None,
                'levels': levels,
                **({'finishedLevel': finished} if finished else {})
            },
            'dueReviews': len(due_word_ids),
            'dueWordIds': due_word_ids,
            # 还没到期的词里最早的那个什么时候到（UTC）：没有到期词时告诉学习者下次什么时候来（同到期列表接口）
            'nextReviewAt': next_review_after_now(user_id),
            'calendar': study_calendar(user_id),
            'recommendations': [],
            'strengths': [],
            'weaknesses': []
        }
        
        return dashboard
        
    finally:
        conn.close()

# ================================================
# 用户认证API
# ================================================

def merge_guest_into_user(guest_id, user_id):
    """把访客名下的学习数据转到刚注册的账号，返回迁移的行数；失败返回 None。

    learning_event / exercise_record / extra_exercise_record 挂在 session_id 上，随 learning_session 一起转移。
    访客的学习位置复制到新账号（账号还没有位置时），访客档案留一条清空了位置的「墓碑」（见下）。
    """
    # 连不上库也算「没并过来」：账号已经建好了，不能让注册接口回 503（用户再提交会被告知用户名已占用）。
    # 等锁最多 5 秒：客户端的注册请求 20 秒超时，等太久的话客户端先放弃，收不到「没并过来」的说明
    try:
        conn = sqlite3.connect(_db_path, timeout=5)
    except sqlite3.Error as e:
        print(f"⚠️  访客数据合并失败（连不上数据库）: {e}")
        return None
    try:
        moved = 0
        # 第一条语句起就持有写锁；提交前再看一次两边都没被删掉（见 is_deleted_user）
        for table in ('learning_session', 'user_progress', 'adaptive_recommendation',
                      'confusable_exercise_records'):
            moved += conn.execute(
                f"UPDATE {table} SET user_id = ? WHERE user_id = ?", (user_id, guest_id)
            ).rowcount
        # 学习位置只在访客确实有的时候才复制（只选过等级的访客不能把账号的位置清空）
        conn.execute("""
            UPDATE user_profile SET hsk_level = COALESCE((SELECT hsk_level FROM user_profile WHERE user_id = :g), hsk_level)
            WHERE user_id = :u AND EXISTS (SELECT 1 FROM user_profile WHERE user_id = :g)
        """, {'g': guest_id, 'u': user_id})
        conn.execute("""
            UPDATE user_profile SET
                current_word_id = (SELECT current_word_id FROM user_profile WHERE user_id = :g),
                current_word = (SELECT current_word FROM user_profile WHERE user_id = :g),
                current_module = (SELECT current_module FROM user_profile WHERE user_id = :g),
                current_vks_level = (SELECT current_vks_level FROM user_profile WHERE user_id = :g),
                current_recommendation_id = (SELECT current_recommendation_id FROM user_profile WHERE user_id = :g),
                learning_state_updated_at = (SELECT learning_state_updated_at FROM user_profile WHERE user_id = :g),
                learning_state_action_at = (SELECT learning_state_action_at FROM user_profile WHERE user_id = :g),
                -- 来源换了身份，账号这边不认（访客页面之后以账号身份接着记，按版本号或操作时刻判）
                learning_state_client = NULL,
                learning_state_seq = NULL,
                -- 账号的位置换成了访客的：版本号往后走（同 learning_state_version_after），账号的其他设备之前依据的版本都对不上了
                learning_state_version = MAX(COALESCE(learning_state_version, 0) + 1, :now_us)
            WHERE user_id = :u AND EXISTS (SELECT 1 FROM user_profile WHERE user_id = :g
                                          AND (current_word_id IS NOT NULL OR current_module IS NOT NULL))
              -- 账号已经有位置（注册以后、并入之前，另一台设备登上这个新账号记下的）：以账号的为准
              AND current_word_id IS NULL AND current_module IS NULL
        """, {'g': guest_id, 'u': user_id,
              'now_us': int(datetime.now(timezone.utc).timestamp() * 1_000_000)})
        # 访客档案不删，留一条空位置（「墓碑」）：位置清空、时刻记成并号这一刻、版本号往后走，来源表也留着。
        # 删掉的话，并号前发出、并号以后才到的访客保存（别的标签页退避中的、在途的）会自动重建档案，把已经并走的旧位置
        # 又写回访客名下。留着它，这些保存按来源表判过、按时刻判输；并号以后这个访客真正接着学的照常写入。
        # 访客从没建过档案（没选过等级、保存都没传上）也补一条：不然那些保存到了照样自动建档写入。
        # 墓碑的操作时刻取并号这一刻，库里原有的更晚（客户端时钟估得略快、每次写入往后走 1 毫秒累积的）就留着原有的，不往回走。
        # 不再往后多留余量：别的标签页还以这个访客身份开着、并号以后才真正学的下一步（操作时刻在并号之后）照常写入；
        # 并号前记下的，只有时钟估计误差恰好把它推到并号之后才会写进来，那和并号后接着学写下的是同一类位置。超前 10 分钟的坏数据不留
        now = datetime.utcnow()
        fmt = '%Y-%m-%d %H:%M:%S.%f'
        conn.execute("INSERT OR IGNORE INTO user_profile (user_id, created_at, updated_at) VALUES (?, ?, ?)",
                     (guest_id, now, now))
        conn.execute("""
            UPDATE user_profile SET current_word_id = NULL, current_word = NULL, current_module = NULL,
                current_vks_level = NULL, current_recommendation_id = NULL, hsk_level = NULL,
                learning_state_client = NULL, learning_state_seq = NULL,
                learning_state_updated_at = :at,
                learning_state_action_at = CASE
                    WHEN learning_state_action_at > :ahead AND learning_state_action_at <= :bad THEN learning_state_action_at
                    ELSE :ahead END,
                learning_state_version = MAX(COALESCE(learning_state_version, 0) + 1, :now_us)
            WHERE user_id = :g
        """, {'g': guest_id, 'at': now.strftime(fmt),
              'ahead': now.strftime(fmt),
              'bad': (now + timedelta(minutes=10)).strftime(fmt),
              'now_us': int(datetime.now(timezone.utc).timestamp() * 1_000_000)})
        if is_deleted_user(guest_id) or is_deleted_user(user_id):
            # 访客在别的标签页删掉了数据：没有可并的，也不给他留空档案。刚建好的账号就删了的，同样不写
            conn.rollback()
            return 0
        conn.commit()
        return moved
    except sqlite3.Error as e:
        conn.rollback()
        print(f"⚠️  访客数据合并失败: {e}")
        return None
    finally:
        conn.close()


# 登录、注册的限流（计数在 rate_limit 模块里，进程内存）。一个班的学生可能共用一个出口 IP，
# 按 IP 的上限放宽些；猜某个账号密码主要靠按账号数的那条拦
LOGIN_WINDOW_SECONDS = 15 * 60
LOGIN_FAILURES_PER_ACCOUNT = 10
LOGIN_FAILURES_PER_IP = 50
REGISTER_WINDOW_SECONDS = 60 * 60
REGISTERS_PER_IP = 30
# 只给本地的浏览器回归测试用（一台机器上注册、登录几百次）。生产环境绝不能设置
RATE_LIMIT_DISABLED = os.environ.get('DISABLE_AUTH_RATE_LIMIT') == '1'


def _client_ip():
    """真实的客户端 IP。线上前面是 Cloudflare 和 nginx，remote_addr 是 Cloudflare 的节点；
    CF-Connecting-IP 由 Cloudflare 填写。绕过 Cloudflare 直连源站的请求能伪造它，只影响限流按哪个 IP 数"""
    cf_ip = request.headers.get('CF-Connecting-IP', '').strip()
    if cf_ip:
        return cf_ip
    forwarded = request.headers.get('X-Forwarded-For', '').split(',')[0].strip()
    return forwarded or request.remote_addr or 'unknown'


def _is_https_request():
    """浏览器到站点这一段是不是 HTTPS。线上 TLS 在 Cloudflare、nginx 终止，看 nginx 转来的 X-Forwarded-Proto；
    客户端伪造它最多让 cookie 多带一个 Secure（只在 HTTPS 下发送），不会更不安全。本地开发走 http，不加"""
    proto = request.headers.get('X-Forwarded-Proto', '').split(',')[0].strip().lower()
    return request.is_secure or proto == 'https'


def _reserve_attempt(checks, window):
    """先给这次尝试占名额（检查和计数在同一把锁里，并发打进来的请求不会一起越过上限）。
    返回 (要等的秒数, 记下的时刻)；超了上限时秒数大于 0、什么都不记"""
    if RATE_LIMIT_DISABLED:
        return 0, None
    return rate_limit.reserve(checks, window)


def _limit_key(prefix, text):
    """限流用的键：长输入取摘要，限流表里不长期留着任意长的字符串"""
    if len(text) <= 64:
        return f'{prefix}:{text}'
    return f'{prefix}#' + hashlib.sha256(text.encode('utf-8', 'replace')).hexdigest()


def _too_many_attempts(wait_seconds, what):
    minutes = max(1, (wait_seconds + 59) // 60)
    response = jsonify({
        'success': False,
        'error': f'Too many {what}. Please try again in {minutes} minute{"" if minutes == 1 else "s"}.',
        'code': 'RATE_LIMITED',
    })
    response.status_code = 429
    response.headers['Retry-After'] = str(wait_seconds)
    return response


@app.route('/api/auth/register', methods=['POST'])
def register():
    """用户注册"""
    try:
        if not AuthManager:
            return jsonify({'success': False, 'error': 'Sign-in isn’t working right now. You can keep studying without an account.'}), 503

        auth_manager = AuthManager()
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({'success': False, 'error': 'Please enter a username and password'}), 400
        # 字段不是字符串（数字、数组）时以前在 .strip() 处抛错，返回 500 还带出异常原文
        raw_username, raw_email, password = data.get('username'), data.get('email'), data.get('password')
        if any(v is not None and not isinstance(v, str) for v in (raw_username, raw_email, password)):
            return jsonify({'success': False, 'error': 'Please enter a username and password'}), 400
        username = (raw_username or '').strip()
        email = (raw_email or '').strip() or None
        # 母语：现在的注册页不问了（没有功能用到它），旧版 App 还会带。没带就空着，不替学习者填 English
        native_language = data.get('native_language')
        if not isinstance(native_language, str) or not native_language.strip() or len(native_language) > 50:
            native_language = None
        
        # 验证必填字段
        if not username or not password:
            return jsonify({'success': False, 'error': 'Please enter a username and password'}), 400

        # 用户名：登录框里用户名和邮箱都能填，带 @ 的用户名会和别人的邮箱混在一起
        if '@' in username:
            return jsonify({'success': False, 'error': 'Usernames can’t contain @. To sign in with your email, add it in the email field.'}), 400
        # 控制字符（含 0x7F 和 0x80 至 0x9F）显示不出来，看着一样的用户名其实不同
        if not 2 <= len(username) <= 30 or any(unicodedata.category(ch) == 'Cc' for ch in username):
            return jsonify({'success': False, 'error': 'Use 2 to 30 characters for the username'}), 400
        # 邮箱至少要有 @：不然它和用户名分不开，交叉查重时能把别人想用的用户名占掉
        if email and ('@' not in email or len(email) > 254):
            return jsonify({'success': False, 'error': 'Enter a valid email address, or leave it empty.'}), 400
        
        # 验证密码强度
        if len(password) < 6:
            return jsonify({'success': False, 'error': 'Use at least 6 characters for the password'}), 400
        if len(password) > 1024:
            return jsonify({'success': False, 'error': 'Use at most 1024 characters for the password'}), 400
        
        # 同一个 IP 注册太多次先拒绝一阵。格式不对的不算次数；真去建号的才算，成没成都算（也拦着试探用户名
        # 是否被占），服务器出错的退还
        ip_key = _limit_key('register-ip', _client_ip())
        wait, stamp = _reserve_attempt([(ip_key, REGISTERS_PER_IP)], REGISTER_WINDOW_SECONDS)
        if wait:
            return _too_many_attempts(wait, 'sign-ups from this network')
        try:
            result = auth_manager.register_user(
                username=username,
                password=password,
                email=email,
                native_language=native_language
            )
        except Exception:
            rate_limit.release([ip_key], stamp)
            raise
        
        if result['success']:
            # 先以访客身份学习、后注册的学习者，进度并入新账号。登录着注册的不并：网页登录着也留着访客 cookie，
            # 它可能是共用这台电脑的另一个人的，并进来就把别人的学习记录给了新账号（同 App：登录着注册不带访客身份）。
            # 「登录着」：请求头带着登录凭证（不论还有没有效）；或者两个身份请求头都没带、浏览器里有登录 cookie
            # （只靠 cookie 的调用方，保守不并）。请求头明说是访客（X-Guest-Id）的照常并它：残留的登录 cookie 不算
            # （同 get_current_user_from_request 的规则）。
            # 页面也可以要求不并（skip_guest_merge）：注册页是登录着打开的，填表期间登录失效、被清掉退回了访客，
            # 请求头这时已经是访客的了，但填表的人不是那个访客。这个参数只能让服务器少并，不能让它在登录着时并
            signed_in_page = bool(request.headers.get('X-Session-Token')) or (
                not request.headers.get('X-Guest-Id') and bool(request.cookies.get('session_token'))) \
                or data.get('skip_guest_merge') is True
            guest_id = None if signed_in_page else get_guest_id()
            merged = merge_guest_into_user(guest_id, result['user_id']) if guest_id else 0
            return jsonify({
                'success': True,
                'data': {
                    'user_id': result['user_id'],
                    'username': username,
                    'merged_guest_rows': merged or 0,
                    # 账号已建好，但访客数据没并过来（如数据库锁超时）：明确告知，
                    # 不与「本来就没有访客数据」混为一谈。登录着注册、按规矩不并的是 skipped
                    'guest_merge': 'skipped' if signed_in_page else (
                        'failed' if merged is None else ('done' if merged else 'none'))
                },
                'message': result['message']
            })
        else:
            return jsonify({'success': False, 'error': result['message']}), 400

    except sqlite3.Error as e:
        print(f"⚠️  注册接口数据库出错: {e}")
        return _auth_backend_unavailable(e)
    except Exception as e:
        # 异常原文可能带表名、路径，只记日志
        print(f"⚠️  注册接口出错: {_error_summary(e)}")
        return jsonify({'success': False, 'error': 'Sign-up failed. Please try again.'}), 500


@app.route('/api/auth/login', methods=['POST'])
def login():
    """用户登录"""
    try:
        if not AuthManager:
            return jsonify({'success': False, 'error': 'Sign-in isn’t working right now. You can keep studying without an account.'}), 503
        
        auth_manager = AuthManager()
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({'success': False, 'error': 'Please enter a username and password'}), 400
        username = data.get('username')
        password = data.get('password')
        remember_me = data.get('remember_me', False)

        if not isinstance(username, str) or not isinstance(password, str) or not username.strip() or not password:
            return jsonify({'success': False, 'error': 'Please enter a username and password'}), 400
        # 用户名最长 30、邮箱最长 254（注册时的规定）；超长的输入不去查库、算哈希
        if len(username) > 254 or len(password) > 1024:
            return jsonify({'success': False, 'error': 'Wrong username or password'}), 401

        # 输错太多次先拒绝一阵：同一个账号、同一个 IP 各数各的。账号按登录名实际对上的 user_id 数
        # （用户名和邮箱登的是同一个账号就算一份；大小写不同的两个账号各算各的），对不上任何账号的按输入本身数。
        # 先占名额再核对密码：并发打进来的一批请求不会一起越过上限；拒绝期间密码对了也不放行，不然挡不住猜密码
        matched = auth_manager.matching_user_ids(username)
        account_keys = [_limit_key('login-user', uid) for uid in matched] or [_limit_key('login-unknown', username)]
        ip_key = _limit_key('login-ip', _client_ip())
        all_keys = account_keys + [ip_key]
        wait, stamp = _reserve_attempt(
            [(key, LOGIN_FAILURES_PER_ACCOUNT) for key in account_keys] + [(ip_key, LOGIN_FAILURES_PER_IP)],
            LOGIN_WINDOW_SECONDS)
        if wait:
            return _too_many_attempts(wait, 'sign-in attempts')

        # 执行登录。服务器出错不算这次（退还名额）；密码不对的就留着，算一次输错
        try:
            result = auth_manager.login(username, password)
        except Exception:
            rate_limit.release(all_keys, stamp)
            raise

        if result['success']:
            # 登上了：这个账号的失败次数清零，这次也不算进 IP 的次数
            rate_limit.release(all_keys, stamp)
            rate_limit.clear(_limit_key('login-user', result['user_id']))
            # 创建响应
            response = make_response(jsonify({
                'success': True,
                'data': {
                    'user_id': result['user_id'],
                    'username': result['username'],
                    'email': result.get('email'),
                    'session_token': result['session_token']
                },
                'message': result['message']
            }))
            
            # 设置cookie（可选，也可以让前端使用localStorage）
            max_age = 7 * 24 * 60 * 60 if remember_me else None  # 7天或session
            response.set_cookie(
                'session_token',
                result['session_token'],  # pyrefly: ignore  # 运行时必为 str
                max_age=max_age,
                httponly=True,
                samesite='Lax',
                secure=_is_https_request(),
            )

            return response
        else:
            return jsonify({'success': False, 'error': result['message']}), 401

    except sqlite3.Error as e:
        print(f"⚠️  登录接口读写认证库出错: {e}")
        return _auth_backend_unavailable(e)
    except Exception as e:
        # 异常原文可能带表名、路径，只记日志
        print(f"⚠️  登录接口出错: {_error_summary(e)}")
        return jsonify({'success': False, 'error': 'Sign-in failed. Please try again.'}), 500


def _clear_session_cookie_unless_replaced(response, ended_token, auth_manager):
    """退出、删号的响应清掉浏览器的 session_token cookie，除非它已经换成了另一个有效会话：
    请求途中同一浏览器的另一个标签页登录了别的账号，cookie 是新账号的，清掉它新账号就掉线了。
    cookie 还是被注销的那个、或已经失效（删号连带删掉的其他会话）时照清"""
    cookie_token = request.cookies.get('session_token')
    if cookie_token and cookie_token != ended_token:
        try:
            if auth_manager.validate_session(cookie_token)['valid']:
                return
        except sqlite3.Error:
            return
    response.set_cookie('session_token', '', max_age=0, httponly=True, samesite='Lax', secure=_is_https_request())


@app.route('/api/auth/logout', methods=['POST'])
def logout():
    """用户登出"""
    try:
        if not AuthManager:
            return jsonify({'success': False, 'error': 'Sign-in isn’t working right now. You can keep studying without an account.'}), 503
        
        auth_manager = AuthManager()
        # 从header或cookie获取session token
        session_token = request.headers.get('X-Session-Token') or request.cookies.get('session_token')
        
        if not session_token:
            return jsonify({'success': False, 'error': 'Not signed in'}), 401
        
        # 执行登出
        result = auth_manager.logout(session_token)
        
        if result['success']:
            # 清除cookie
            response = make_response(jsonify({
                'success': True,
                'message': result['message']
            }))
            _clear_session_cookie_unless_replaced(response, session_token, auth_manager)
            return response
        else:
            return jsonify({'success': False, 'error': result['message']}), 400
            
    except sqlite3.Error as e:
        # 认证库读写出错（锁住、损坏）：统一回 503「服务器忙」，不带出数据库报错原文
        raise AuthBackendUnavailable() from e
    except HTTPException:
        raise
    except Exception as e:
        print(f"❌ 退出登录失败: {_error_summary(e)}")
        return jsonify({'success': False, 'error': 'Sign-out failed'}), 500


def _delete_all_records(user_id):
    """删掉一个人（账号或访客）在库里的全部记录，在一个事务里：要么全删掉，要么一条都没删（抛出 sqlite3.Error）。

    新加存用户数据的表时加到这里；漏了的话 tests/test_api.py 里按列名查全部表的测试会失败。
    """
    # 删除顺序：先删挂在会话上的子表（exercise_record / learning_event / extra_exercise_record 按 session_id 归属），
    # 再删会话和其余以 user_id 归属的表，最后删登录态与档案。
    conn = sqlite3.connect(_db_path, timeout=30)
    try:
        by_session = ['exercise_record', 'learning_event']
        # 新题作答表没建成的库（见 ensure_extra_exercise_table）照样要能删
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'extra_exercise_record'").fetchone():
            by_session.append('extra_exercise_record')
        for table in by_session:
            conn.execute(f"""
                DELETE FROM {table} WHERE session_id IN
                (SELECT session_id FROM learning_session WHERE user_id = ?)
            """, (user_id,))
        for table in ('learning_session', 'user_progress', 'adaptive_recommendation', 'confusable_exercise_records',
                      'user_session', 'learning_state_source', 'user_profile'):
            conn.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,))
        conn.commit()
    except sqlite3.Error:
        # 库被锁、读写出错：回滚后由调用方回 503，客户端可以稍后重试（一条都没删）
        conn.rollback()
        raise
    finally:
        conn.close()


def _delete_user(user_id):
    """删掉一个账号或访客。先不再替他写库、再删：正在处理的请求（算到一半的推荐之类）晚一步写不进来。没删成恢复原样"""
    block_deleted_user(user_id)
    try:
        _delete_all_records(user_id)
    except BaseException:
        unblock_deleted_user(user_id)
        raise


@app.route('/api/auth/account/delete', methods=['POST'])
def delete_account():
    """删除账号：删除该账号及其全部学习记录。仅登录用户可调用（访客没有账号）。"""
    try:
        if not AuthManager:
            return jsonify({'success': False, 'error': 'Sign-in isn’t working right now. You can keep studying without an account.'}), 503

        auth_manager = AuthManager()
        # 只认请求头里的 token，不认 cookie：别的网站（包括同一主域下的其他子域）用表单发来的 POST
        # 会自动带上 cookie（SameSite=Lax 挡不住同站请求），却加不了自定义请求头；跨站 fetch 加了
        # 自定义头又会被 CORS 预检挡住。网页版和 App 都经 authenticatedFetch 带着这个头调用。
        session_token = request.headers.get('X-Session-Token')
        if not session_token:
            return jsonify({'success': False, 'error': 'Sign in required', 'code': 'SESSION_REQUIRED'}), 401

        validation = auth_manager.validate_session(session_token)
        if not validation['valid']:
            return jsonify({'success': False, 'error': 'Sign in required', 'code': 'INVALID_SESSION'}), 401

        user_id = validation['user_id']
        # 网页上打开确认框时记下的账号：同一浏览器另一个标签页换登了别的账号，这个请求会带着
        # 新账号的凭证发来。对不上就拒绝，不能删掉用户没确认过的账号。没带这个字段（旧版 App）照旧
        # 没有请求体（旧版 App）照旧；有请求体就必须是能解析的 JSON 对象：解析失败时 get_json(silent=True)
        # 也返回 None，不分开的话，带着确认信息却写坏了的请求会被当成「没带确认」直接删号
        body = request.get_json(silent=True)
        if body is None and request.get_data(cache=True):
            return jsonify({'success': False, 'error': 'Request body must be a JSON object'}), 400
        if body is not None and not isinstance(body, dict):
            return jsonify({'success': False, 'error': 'Request body must be a JSON object'}), 400
        # 按键在不在判断带没带：带了就必须是字符串（显式的 null 也不算没带），而且对得上（空字符串也要核对）
        has_confirm = 'confirm_user_id' in (body or {})
        confirm_user_id = (body or {}).get('confirm_user_id')
        if has_confirm and not isinstance(confirm_user_id, str):
            return jsonify({'success': False, 'error': 'confirm_user_id must be a string'}), 400
        if has_confirm and confirm_user_id != user_id:
            return jsonify({
                'success': False,
                'error': 'This page is signed in to a different account. Reload and try again.',
                'code': 'ACCOUNT_MISMATCH'
            }), 409

        _delete_user(user_id)

        # 账号已删除：像退出登录一样清掉 session_token cookie，避免浏览器还带着已失效的会话
        response = make_response(jsonify({'success': True, 'message': 'Account deleted'}))
        _clear_session_cookie_unless_replaced(response, session_token, auth_manager)
        return response
    except sqlite3.Error as e:
        # 认证库读写出错（锁住、损坏）：统一回 503「服务器忙」，不带出数据库报错原文
        raise AuthBackendUnavailable() from e
    except HTTPException:
        raise
    except Exception as e:
        print(f"❌ 删除账号失败: {_error_summary(e)}")
        return jsonify({'success': False, 'error': 'Couldn’t delete the account. Please try again.'}), 500


@app.route('/api/guest/delete', methods=['POST'])
def delete_guest_data():
    """没注册的人删掉自己的学习数据：请求头 X-Guest-Id 是哪个访客就删哪个，请求体 {"confirm_user_id": 同一个编号}。

    - 只认请求头，不认 guest_id cookie：别的网站用表单发来的请求会带上 cookie，加不了自定义请求头（同删账号）。
    - 登录着的（带着 X-Session-Token）不接：界面上确认的是哪个身份就该删哪个，账号走 /api/auth/account/delete。
    - 没有记录的、已经删过的照样答成功：上一次删成了、响应丢了，再点一次得到的是同样的结果。
    - 没删成（库被锁）回 503，一条都没删，客户端本机的也不动，可以再试。
    """
    guest_id = request.headers.get('X-Guest-Id')
    if request.headers.get('X-Session-Token') or not guest_id or not GUEST_ID_PATTERN.match(guest_id):
        return jsonify({'success': False, 'error': 'This only deletes data saved without an account.', 'code': 'GUEST_REQUIRED'}), 401
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or body.get('confirm_user_id') != guest_id:
        return jsonify({
            'success': False,
            'error': 'Your learning data has changed since this page opened. Reload and try again.',
            'code': 'GUEST_MISMATCH'
        }), 409
    try:
        _delete_user(guest_id)
    except Exception as e:
        print(f"❌ 删除访客数据失败（{hide_guest_ids(guest_id)}）: {_error_summary(e)}", file=sys.stderr)
        return jsonify({'success': False, 'error': 'The server is busy. Please try again in a moment.', 'code': 'DELETE_FAILED'}), 503
    return jsonify({'success': True, 'message': 'Guest data deleted'})


@app.route('/api/auth/me', methods=['GET'])
def get_current_user():
    """获取当前登录用户信息"""
    try:
        if not AuthManager:
            return jsonify({'success': False, 'error': 'Sign-in isn’t working right now. You can keep studying without an account.'}), 503
        
        auth_manager = AuthManager()
        # 从header或cookie获取session token
        session_token = request.headers.get('X-Session-Token') or request.cookies.get('session_token')
        
        if not session_token:
            return jsonify({'success': False, 'error': 'Not signed in', 'code': 'NOT_AUTHENTICATED'}), 401
        
        # 验证session
        validation = auth_manager.validate_session(session_token)
        
        if not validation['valid']:
            return jsonify({'success': False, 'error': validation['message'], 'code': 'INVALID_SESSION'}), 401
        
        # 获取用户信息
        user_info = auth_manager.get_user_info(validation['user_id'])
        
        if user_info:
            return jsonify({
                'success': True,
                'data': user_info
            })
        else:
            return jsonify({'success': False, 'error': 'User not found'}), 404
            
    except sqlite3.Error as e:
        # 认证库读写出错（锁住、损坏）：统一回 503「服务器忙」，不带出数据库报错原文
        raise AuthBackendUnavailable() from e
    except Exception as e:
        return _internal_error('auth/me', e)


@app.route('/api/auth/validate', methods=['GET'])
def validate_session():
    """验证session是否有效（用于前端检查登录状态）"""
    try:
        if not AuthManager:
            return jsonify({'success': False, 'valid': False}), 503
        
        auth_manager = AuthManager()
        session_token = request.headers.get('X-Session-Token') or request.cookies.get('session_token')
        
        if not session_token:
            return jsonify({'success': True, 'valid': False, 'reason': 'no_token'})
        
        validation = auth_manager.validate_session(session_token)
        # 带上用户名：网页上不勾保持登录时，新开的标签页没有本地凭证，只靠 cookie 识别登录，
        # 账号菜单要从这里拿到用户名
        username = None
        if validation['valid']:
            user_info = auth_manager.get_user_info(validation['user_id'])
            username = user_info['username'] if user_info else None

        return jsonify({
            'success': True,
            'valid': validation['valid'],
            'user_id': validation.get('user_id'),
            'username': username,
            'reason': validation.get('message')
        })
        
    except sqlite3.Error as e:
        # 认证库读写出错（锁住、损坏）：统一回 503「服务器忙」，不带出数据库报错原文
        raise AuthBackendUnavailable() from e
    except Exception as e:
        print(f"❌ 校验登录失败: {_error_summary(e)}")
        return jsonify({'success': False, 'error': 'Could not check the sign-in'}), 500

# ================================================
# 应用初始化
# ================================================

def ensure_user_profile_columns(db_path=None):
    """为旧数据库补齐 user_profile 新增列（create_all 不会修改已存在的表）。

    整个过程在一个写事务里（BEGIN IMMEDIATE）：另一个进程同时启动时排队等它做完，再看列已经在了就不重复加；
    加列和回填同成同败。出错只回滚并打印，不中断启动（下次启动会接着补，见下面的回填）。
    """
    new_columns = {
        'current_word_id': 'INTEGER',
        'current_word': 'VARCHAR(50)',
        'current_module': 'VARCHAR(30)',
        'current_vks_level': 'VARCHAR(5)',
        'current_recommendation_id': 'INTEGER',
        'hsk_level': 'INTEGER',
        'learning_state_updated_at': 'DATETIME',
        'learning_state_client': 'VARCHAR(64)',
        'learning_state_seq': 'INTEGER',
        'learning_state_version': 'BIGINT',
        'learning_state_action_at': 'DATETIME',
    }
    try:
        conn = sqlite3.connect(db_path or _db_path, timeout=30, isolation_level=None)
    except sqlite3.Error as e:
        print(f"⚠️  user_profile 补列失败（下次启动再试）: {e}")
        return
    try:
        conn.execute("BEGIN IMMEDIATE")
        existing = {row[1] for row in conn.execute("PRAGMA table_info(user_profile)")}
        if existing:
            for column, ddl in new_columns.items():
                if column not in existing:
                    conn.execute(f"ALTER TABLE user_profile ADD COLUMN {column} {ddl}")
                    print(f"   ➕ 已为 user_profile 补齐 {column} 列")
            # 学习位置的时间以前就是 updated_at：有学习位置却没有这个时间的（刚补上这一列，或上次补列后回填没做完）照搬。
            # 补列以后保存学习位置都会写它，所以每次启动都跑这一句也只会碰到这些旧行
            filled = conn.execute(
                "UPDATE user_profile SET learning_state_updated_at = updated_at "
                "WHERE learning_state_updated_at IS NULL "
                "AND (current_word_id IS NOT NULL OR current_module IS NOT NULL)"
            ).rowcount
            if filled:
                print(f"   ➕ 已为 {filled} 条学习位置补上时间")
            # 升级前写下的位置记着来源和顺序号：放进来源表（判过的最大顺序号），不然升级前发出、升级后才到的这个来源
            # 更早的一步不会被当成判过的。只做这次要回填版本号的旧行（之后的写入都会经过来源表）。来源表平时由 create_all
            # 建好，这里也建（同模型 LearningStateSource）：单独先跑这一步时不会跳过回填、又把版本号填上
            conn.execute("CREATE TABLE IF NOT EXISTS learning_state_source (user_id VARCHAR(50) NOT NULL, "
                         "client_id VARCHAR(64) NOT NULL, max_seq BIGINT NOT NULL, seen_at DATETIME NOT NULL, "
                         "PRIMARY KEY (user_id, client_id))")
            sources = conn.execute(
                "INSERT INTO learning_state_source (user_id, client_id, max_seq, seen_at) "
                "SELECT user_id, learning_state_client, learning_state_seq, :now FROM user_profile "
                "WHERE learning_state_version IS NULL AND learning_state_client IS NOT NULL "
                "AND learning_state_seq IS NOT NULL AND (current_word_id IS NOT NULL OR current_module IS NOT NULL) "
                "ON CONFLICT (user_id, client_id) DO UPDATE SET max_seq = MAX(max_seq, excluded.max_seq)",
                {'now': datetime.utcnow().strftime('%Y-%m-%d %H:%M:%S.%f')}).rowcount
            if sources:
                print(f"   ➕ 已为 {sources} 条学习位置记下来源")
            # 已有学习位置的旧行版本号记为 1：0（空）只表示库里还没有学习位置。不回填的话，没见过这份位置的客户端
            # （带着 0）会被当成见过
            conn.execute(
                "UPDATE user_profile SET learning_state_version = 1 "
                "WHERE learning_state_version IS NULL "
                "AND (current_word_id IS NOT NULL OR current_module IS NOT NULL)")
        conn.execute("COMMIT")
    except sqlite3.Error as e:
        try:
            conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        print(f"⚠️  user_profile 补列失败（下次启动再试）: {e}")
    finally:
        conn.close()


LEARNING_SESSION_COLUMNS = (('recommendation_id', 'INTEGER'), ('prior_next_review', 'DATETIME'),
                            ('prior_review_count', 'INTEGER'), ('round_started_at', 'DATETIME'),
                            ('unjudged', 'TEXT'))
EXERCISE_RECORD_COLUMNS = (('attempt_id', 'VARCHAR(64)'), ('answered_at', 'DATETIME'), ('tz_offset', 'INTEGER'),
                           ('face', 'VARCHAR(10)'), ('hint_used', 'BOOLEAN'))
# learning_session、exercise_record 的列齐不齐（见 ensure_learning_session_columns、ensure_exercise_record_columns）：
# /api/stats 的 learningSessionSchema 报两者都齐，部署时和两个引擎一起核对。
# 默认不就绪：启动时前面的步骤出错、没走到复查时不能报「齐了」
LEARNING_SESSION_SCHEMA_READY = False
EXERCISE_RECORD_SCHEMA_READY = False
# word、character、exercise_item 的列齐不齐（ensure_material_columns）
MATERIAL_SCHEMA_READY = False


def _ensure_columns(table, wanted, db_path=None):
    """给旧库的 table 补齐 wanted 里的列（create_all 不会修改已存在的表），返回补完仍缺的列（表不存在、检查不了也算缺）。
    加列失败（别的进程正持有写锁、或刚由别的进程加上）时再看一次，已经有了就接着补下一列；真没加上只记错误、
    接着补下一列。不往上抛：启动时后面还有别的迁移，不能被它连累跳过"""
    try:
        conn = sqlite3.connect(db_path or _db_path, timeout=30)
        try:
            columns = lambda: {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
            existing = columns()
            for column, ddl in wanted:
                if not existing or column in existing:
                    continue
                try:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
                    conn.commit()
                    print(f"   ➕ 已为 {table} 补齐 {column} 列")
                except sqlite3.Error as e:
                    if column not in columns():  # 别的进程刚加上的（duplicate column）不算失败
                        print(f"❌ {table} 补 {column} 列失败（{e}）", file=sys.stderr)
            final = columns()
            if not final:
                return [f'（{table} 表不存在）']
            return [column for column, _ in wanted if column not in final]
        finally:
            conn.close()
    except sqlite3.Error as e:
        print(f"❌ {table} 的列检查不了（{e}）", file=sys.stderr)
        return ['?']


def ensure_learning_session_columns(db_path=None):
    """为旧数据库补齐 learning_session 新增列（create_all 不会修改已存在的表）。模型里有这些列，库里没有时
    开会话、交作答都会报错。加列失败（别的进程正持有写锁、或刚由别的进程加上）时再看一次，已经有了就接着补下一列；
    真没加上只记错误、接着补下一列。整个函数不往上抛：启动时后面还有别的迁移，不能被它连累跳过。
    最后复查一遍，列不齐时 LEARNING_SESSION_SCHEMA_READY 为假（/api/stats 的 learningSessionSchema）"""
    global LEARNING_SESSION_SCHEMA_READY
    missing = _ensure_columns('learning_session', LEARNING_SESSION_COLUMNS, db_path)
    LEARNING_SESSION_SCHEMA_READY = not missing
    if missing:
        # 写 stderr：gunicorn 的访问日志在 stdout，混在里面看不见
        print(f"❌ learning_session 缺列 {missing}：开会话、交作答会出错，排除后重启后端", file=sys.stderr)


def ensure_review_indexes():
    """复习进度每次都由会话与作答推出（见 review_state），取题还要按词查字、搭配和例句"""
    conn = sqlite3.connect(_db_path)
    try:
        conn.execute("CREATE INDEX IF NOT EXISTS ix_exercise_record_session ON exercise_record (session_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS ix_learning_session_user_word ON learning_session (user_id, word_id)")
        # 一轮最多查四个词。词库加到六级后，不让每个词、每个选项都扫一遍整张素材表。
        for table in ('character', 'collocation', 'example'):
            conn.execute(f"CREATE INDEX IF NOT EXISTS ix_{table}_word_id ON {table} (word_id)")
        conn.commit()
    except sqlite3.Error as e:
        print(f"⚠️  创建复习查询索引失败: {e}")
    finally:
        conn.close()


def ensure_learning_event_columns():
    """把老库里 learning_event 的 target 列重命名为 event_target。

    历史上 scripts/simple_test_data.py 会用 target 建表，而 models_extended.py 与
    真实生产库用的是 event_target。两种列名的库并存时，另一方的写入必然 500。
    """
    conn = sqlite3.connect(_db_path)
    cursor = conn.cursor()
    try:
        cursor.execute("PRAGMA table_info(learning_event)")
        columns = {row[1] for row in cursor.fetchall()}
        if columns and 'target' in columns and 'event_target' not in columns:
            cursor.execute("ALTER TABLE learning_event RENAME COLUMN target TO event_target")
            conn.commit()
            print("   ➕ 已将 learning_event.target 重命名为 event_target")
    except sqlite3.Error as e:
        print(f"⚠️  learning_event 列名迁移失败: {e}")
    finally:
        conn.close()


def _index_condition(sql):
    """部分索引建表语句里 WHERE 之后的条件，规整成小写、单个空格，去掉标识符的引号和最外层括号；
    没有或不止一个 WHERE 时返回 None"""
    parts = re.split(r'\bwhere\b', re.sub(r'[\s"`\[\]]+', ' ', sql or '').lower())
    if len(parts) != 2:
        return None
    condition = parts[1].strip()
    while condition.startswith('(') and condition.endswith(')'):
        condition = condition[1:-1].strip()
    return re.sub(r'\s+', ' ', condition)


def ensure_exercise_record_columns(db_path=None):
    """给老库的 exercise_record 补 attempt_id、answered_at、tz_offset 列和 (session_id, attempt_id) 唯一索引。
    没带编号的旧客户端（attempt_id 为 NULL）不受索引约束，照旧逐条记录。
    列不齐时 EXERCISE_RECORD_SCHEMA_READY 为假（交作答会出错；/api/stats 的 learningSessionSchema 为假）"""
    global EXERCISE_RECORD_SCHEMA_READY
    missing = _ensure_columns('exercise_record', EXERCISE_RECORD_COLUMNS, db_path)
    EXERCISE_RECORD_SCHEMA_READY = not missing
    if missing:
        print(f"❌ exercise_record 缺列 {missing}：交作答会出错，排除后重启后端", file=sys.stderr)
        return
    # 作答编号的唯一索引：没有它，现场发送和后台补传同一作答同时到达时会记两条。建不成也算没就绪
    try:
        conn = sqlite3.connect(db_path or _db_path, timeout=30)
        try:
            try:
                conn.execute("""
                    CREATE UNIQUE INDEX IF NOT EXISTS uq_exercise_record_attempt
                    ON exercise_record (session_id, attempt_id) WHERE attempt_id IS NOT NULL
                """)
                conn.commit()
            except sqlite3.Error as e:
                print(f"❌ exercise_record 作答编号唯一索引没建成: {e}", file=sys.stderr)
            # 同名的索引已经存在时 CREATE ... IF NOT EXISTS 什么都不做：核对它真的是 (session_id, attempt_id) 上、
            # 条件是 attempt_id IS NOT NULL 的唯一部分索引（条件写错了，带编号的作答就没有唯一约束）
            listed = {row[1]: (row[2], row[4]) for row in conn.execute("PRAGMA index_list(exercise_record)")}
            columns = [row[2] for row in conn.execute("PRAGMA index_info(uq_exercise_record_attempt)")]
            sql = conn.execute("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'uq_exercise_record_attempt'"
                               ).fetchone()
            index_ok = (listed.get('uq_exercise_record_attempt') == (1, 1) and columns == ['session_id', 'attempt_id']
                        and _index_condition(sql[0] if sql else None) in ('attempt_id is not null', 'attempt_id notnull'))
        finally:
            conn.close()
    except sqlite3.Error as e:
        print(f"❌ exercise_record 的索引检查不了（{e}）", file=sys.stderr)
        index_ok = False
    if not index_ok:
        EXERCISE_RECORD_SCHEMA_READY = False
        print("❌ exercise_record 缺作答编号唯一索引（多半是库里已有重复的作答编号）：排除后重启后端", file=sys.stderr)


EXTRA_EXERCISE_SCHEMA_READY = False


def ensure_extra_exercise_table(db_path=None):
    """新题作答表 extra_exercise_record（表由 create_all 建）的索引：作答编号唯一；按会话找
    （看这个词上次考的哪种、删账号）。建不成时 EXTRA_EXERCISE_SCHEMA_READY 为假：不出新题，交来的新题作答不入库，
    论文三种题和别的功能照常。不往上抛"""
    global EXTRA_EXERCISE_SCHEMA_READY
    EXTRA_EXERCISE_SCHEMA_READY = False
    try:
        conn = sqlite3.connect(db_path or _db_path, timeout=30)
        try:
            conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_extra_exercise_attempt "
                         "ON extra_exercise_record (session_id, attempt_id) WHERE attempt_id IS NOT NULL")
            conn.execute("CREATE INDEX IF NOT EXISTS ix_extra_exercise_session ON extra_exercise_record (session_id)")
            conn.commit()
            EXTRA_EXERCISE_SCHEMA_READY = True
        finally:
            conn.close()
    except sqlite3.Error as e:
        print(f"❌ extra_exercise_record 没建好，混合复习不出新题: {e}", file=sys.stderr)


def ensure_user_progress_unique_index():
    """给已存在的 user_progress 表补 (user_id, word_id) 唯一索引。

    db.create_all() 不会修改已存在的表，所以模型上的 UniqueConstraint 对老库无效；
    没有这个索引，并发写入会产生重复进度行，特征累加就会被拆散到多行上。
    """
    conn = sqlite3.connect(_db_path)
    cursor = conn.cursor()
    try:
        cursor.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS uq_user_progress_user_word
            ON user_progress (user_id, word_id)
        """)
        conn.commit()
    except sqlite3.IntegrityError:
        # 老库里已有重复的 (user_id, word_id)，需要人工合并后再建索引
        print("⚠️  user_progress 存在重复的 (user_id, word_id)，唯一索引未创建")
    except sqlite3.Error as e:
        print(f"⚠️  创建 user_progress 唯一索引失败: {e}")
    finally:
        conn.close()


def ensure_username_unique_index():
    """给 user_profile.username 补唯一索引。注册前虽然查重，但两个请求同时查都查不到，
    就会建出两个同名账号，之后用这个名字登录只能对上其中一个。访客档案没有用户名（NULL），不受影响。"""
    conn = sqlite3.connect(_db_path)
    cursor = conn.cursor()
    try:
        cursor.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS idx_user_username
            ON user_profile (username) WHERE username IS NOT NULL
        """)
        conn.commit()
    except sqlite3.IntegrityError:
        print("⚠️  user_profile 存在重名用户，用户名唯一索引未创建")
    except sqlite3.Error as e:
        print(f"⚠️  创建用户名唯一索引失败: {e}")
    finally:
        conn.close()

CONTRAST_SCHEMA_READY = False


WORD_COLUMNS = (('audio', 'VARCHAR(200)'), ('freq_rank', 'INTEGER'), ('freq_tier', 'VARCHAR(10)'), ('hsk_level', 'INTEGER'), ('notes', 'TEXT'))


def ensure_material_columns(db_path=None):
    """五级的词用的几列：字是不是新的意思、只在复习里出的题。缺了的话一到四级的词条、出题也会报错（模型里有这些列）。
    不往上抛，MATERIAL_SCHEMA_READY 为假时 /api/stats 的 materialSchema 看得出来"""
    global MATERIAL_SCHEMA_READY
    missing = [f'{table}.{column}' for table, wanted in (('word', WORD_COLUMNS), ('character', (('new_sense', 'BOOLEAN'),)),
                                                         ('exercise_item', (('face', 'VARCHAR(10)'), ('detail', 'TEXT'))))
               for column in _ensure_columns(table, wanted, db_path)]
    MATERIAL_SCHEMA_READY = not missing
    if missing:
        print(f"❌ 素材表缺列 {missing}：词条、出题会出错，排除后重启后端", file=sys.stderr)


def ensure_word_columns():
    """为旧数据库补齐 word.audio（整词发音地址）、freq_rank、freq_tier、hsk_level（词频排名、档位和等级）。必须在第一次用 ORM 查 Word 之前执行：
    模型里有这些列，库里没有时所有词的查询都会报错。加列失败（别的进程正持有写锁）时再看一次是否已由别的进程加上。"""
    conn = sqlite3.connect(_db_path, timeout=30)
    try:
        existing = {row[1] for row in conn.execute("PRAGMA table_info(word)")}
        for column, ddl in WORD_COLUMNS:
            if not existing or column in existing:
                continue
            try:
                conn.execute(f"ALTER TABLE word ADD COLUMN {column} {ddl}")
                conn.commit()
                print(f"   ➕ 已为 word 补齐 {column} 列")
            except sqlite3.Error:
                if column not in {row[1] for row in conn.execute("PRAGMA table_info(word)")}:
                    raise
    finally:
        conn.close()


def ensure_confusable_pair_columns():
    """为旧数据库补齐辨析题相关的列和索引：confusable_pairs.questions、word2_level，
    confusable_exercise_records 的题号、版本号、所选答案、作答编号，以及作答编号的唯一索引。
    必须在第一次查询这两个模型之前执行。加列失败（如别的进程正持有写锁）时再看一次列是否已由别的进程加上。
    做不完时不中断启动（后面还有认证迁移、推荐引擎等初始化），只把 CONTRAST_SCHEMA_READY 置为假：
    辨析不再带出，作答接口返回 503。"""
    global CONTRAST_SCHEMA_READY
    wanted = {
        'confusable_pairs': [('questions', 'TEXT'), ('word2_level', 'INTEGER')],
        'confusable_exercise_records': [('question_index', 'INTEGER'), ('question_version', 'VARCHAR(16)'),
                                        ('user_answer', 'VARCHAR(50)'), ('attempt_id', 'VARCHAR(64)')],
    }
    conn = sqlite3.connect(_db_path, timeout=30)
    CONTRAST_SCHEMA_READY = False
    try:
        for table, columns in wanted.items():
            existing = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
            for column, ddl in columns:
                if not existing or column in existing:
                    continue
                try:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
                    conn.commit()
                    print(f"   ➕ 已为 {table} 补齐 {column} 列")
                except sqlite3.Error:
                    if column not in {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}:
                        raise
        conn.execute("CREATE INDEX IF NOT EXISTS ix_confusable_records_user_pair "
                     "ON confusable_exercise_records (user_id, pair_id, id)")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_confusable_records_attempt "
                     "ON confusable_exercise_records (user_id, attempt_id) WHERE attempt_id IS NOT NULL")
        conn.commit()
        indexes = {row[1] for row in conn.execute("PRAGMA index_list(confusable_exercise_records)")}
        CONTRAST_SCHEMA_READY = 'uq_confusable_records_attempt' in indexes
    except sqlite3.Error as e:
        print(f"⚠️  辨析题的列或索引没能补齐，辨析暂停使用: {e}")
    finally:
        conn.close()


DEMO_WORD_SOURCE = '示范词'


def add_demo_word():
    """空库里的示范词「发生」：词、字、搭配、例句和四道练习题，内容和正式词库里的一样"""
    word = Word(pinyin='fāshēng', definition='v. to happen; to occur; to take place')
    db.session.add(word)
    db.session.flush()
    db.session.add_all([
        Character(character='发', pinyin='fā', definition='v. to send out; to happen; to develop', audio='', word_id=word.id),
        Character(character='生', pinyin='shēng', definition='v. to be born; to grow; to arise', audio='', word_id=word.id),
        Collocation(collocation='容易（三级）发生', translation='likely to happen', audio='', word_id=word.id),
        Collocation(collocation='事情（二级）发生', translation='things happen', audio='', word_id=word.id),
        Example(sentence='你怎么哭了？发生了什么事？',
                pinyin='你/nǐ 怎么/zěnme 哭/kū 了/le ？ 发生/fāshēng 了/le 什么/shénme 事/shì ？',
                translation='Why are you crying? What happened?', audio='', word_id=word.id),
    ])
    questions = (
        ('definition', 'happen; occur; take place', ['开始', '变化', '离开', '发生'], '发生'),
        ('collocation', '容易 ( )', ['忘记', '感冒', '迟到', '发生'], '发生'),
        ('collocation', '事情 ( )', ['解决', '发生', '结束', '完成'], '发生'),
        ('fill_word', '你怎么哭了？发 ( sh ) 了什么事？', None, '生'),
    )
    db.session.add_all([
        ExerciseItem(word_id=word.id, question_type=kind, stem=stem, correct_answer=answer, source_deck=DEMO_WORD_SOURCE, source_slide=index,
                     options_json=json.dumps(options, ensure_ascii=False) if options else None)
        for index, (kind, stem, options, answer) in enumerate(questions, 1)])
    db.session.commit()


def initialize_database():
    """初始化数据库和测试数据"""
    global LEARNING_SESSION_SCHEMA_READY, EXERCISE_RECORD_SCHEMA_READY, EXTRA_EXERCISE_SCHEMA_READY, MATERIAL_SCHEMA_READY
    # 由 ensure_learning_session_columns、ensure_exercise_record_columns、ensure_extra_exercise_table 复查后置真
    LEARNING_SESSION_SCHEMA_READY = EXERCISE_RECORD_SCHEMA_READY = EXTRA_EXERCISE_SCHEMA_READY = MATERIAL_SCHEMA_READY = False
    try:
        with app.app_context():
            db.create_all()
            ensure_material_columns()
            ensure_word_columns()
            ensure_user_profile_columns()
            ensure_learning_session_columns()
            ensure_confusable_pair_columns()
            ensure_learning_event_columns()
            ensure_exercise_record_columns()
            ensure_extra_exercise_table()
            ensure_user_progress_unique_index()
            ensure_username_unique_index()
            ensure_review_indexes()
            # 注册/登录依赖的列和 user_session 表此前只在测试里建过，部署后
            # 注册登录必然 500。幂等执行；不设测试密码（见 migrate_auth_system）
            auth_ready = False
            try:
                sys.path.insert(0, os.path.join(basedir, 'scripts'))
                import migrate_auth  # pyrefly: ignore  # 运行时动态路径
                auth_ready = bool(migrate_auth.migrate_auth_system(_db_path, seed_test_passwords=False))
                if not auth_ready:
                    # 迁移脚本自己接住了异常、返回 False（原因已打印）
                    print("❌ 认证表结构迁移失败（见上）：注册、登录会出错", file=sys.stderr)
            except Exception as e:
                print(f"❌ 认证表结构迁移失败: {str(e)}", file=sys.stderr)
            if not (LEARNING_SESSION_SCHEMA_READY and EXERCISE_RECORD_SCHEMA_READY):
                print("❌ 数据库表结构不完整（learning_session 或 exercise_record 缺列，见上）", file=sys.stderr)
            elif auth_ready:
                print("✅ 数据库表创建成功")
            
            # 空库先放一个示范词，没有素材也能打开页面。装样例（scripts/import_sample_materials.py）时会把它拿掉
            if Word.query.count() == 0:
                print("📝 词库是空的，放入示范词「发生」")
                add_demo_word()

            # 易混淆词对只来自学习资料流水线（语料库确认、易混淆词限一至三级，作者 2026-10-29 定），
            # 由下面的 HSK4 批次导入写入；不再写入手写的种子词对

            # 批次导入脚本：后面几步（两级批次、词对同步、归属检查、词频档位）都用它，只导入一次；
            # 导入失败时报一次、跳过这几步（以前每步各报一个 UnboundLocalError）
            try:
                sys.path.insert(0, os.path.join(basedir, 'scripts'))
                import import_hsk4_batches  # pyrefly: ignore  # 运行时动态路径
            except Exception as e:
                import_hsk4_batches = None
                print(f"❌ 批次导入脚本加载失败，批次导入、词对同步、归属检查、词频档位、发音音频补入都跳过: {str(e)}",
                      file=sys.stderr)

            # 按论文 5.3 节流程批量制作的四级词学习资料（只导入作者已审核的批次），幂等
            if import_hsk4_batches is not None:
                try:
                    added, _, items, pairs = import_hsk4_batches.import_into(_db_path)
                    if added or items or pairs:
                        print(f"📝 四级词批次导入：新增词 {added}，练习题 {items}，易混淆词对 {pairs}")
                except Exception as e:
                    print(f"⚠️  四级词批次导入失败: {str(e)}")

                # 三级词批次（同一流程，data/learning_materials/hsk3/），在四级之后导入：四级批次里已有的词跳过
                try:
                    added, _, items, pairs = import_hsk4_batches.import_into(_db_path, level=3)
                    if added or items or pairs:
                        print(f"📝 三级词批次导入：新增词 {added}，练习题 {items}，易混淆词对 {pairs}")
                except Exception as e:
                    print(f"⚠️  三级词批次导入失败: {str(e)}")

                # 四级词对里的易混淆词可能是三级批次这次才新增的词：两级的词都进库之后，再同步一遍四级的词对
                try:
                    pairs = import_hsk4_batches.import_pairs_into(_db_path, level=4)
                    if pairs:
                        print(f"📝 四级易混淆词对补入或更新 {pairs} 对")
                except Exception as e:
                    print(f"⚠️  四级易混淆词对补入失败: {str(e)}")

                # 各级各开一个事务，一边的素材有误不挡另一边。还没放素材的级别什么也不做。
                for level, name in ((5, '五级'), (6, '六级')):
                    try:
                        added, skipped, items, _ = import_hsk4_batches.import_into(_db_path, level=level)
                        if added or items or skipped:
                            print(f"📝 {name}词批次导入：新增词 {added}，练习题 {items}" + (f"，已在别的批次里、跳过 {skipped}" if skipped else ''))
                    except Exception as e:
                        print(f"❌ {name}词批次导入失败，这次一个词也没进库: {str(e)}", file=sys.stderr)

            # 归属批次、却在审核通过的批次素材里找不到的词（素材没传到服务器、批次撤回或改名、词从批次里删了）：
            # 批次导入不再同步它们，只能人工处理，所以每次启动都提示
            if import_hsk4_batches is not None:
                try:
                    orphans = import_hsk4_batches.unsourced_words(_db_path)
                    if orphans:
                        sample = '、'.join(f"{h or '?'}（{b}）" for _, h, b in orphans[:5])
                        print(f"⚠️  有 {len(orphans)} 个归属批次的词找不到审核通过的批次素材，不会再同步：{sample}")
                except Exception as e:
                    print(f"⚠️  批次归属检查失败: {str(e)}")

                # 三到六级词的词频排名、档位和等级（推荐新词按所选等级、高中低频轮流），批次导入之后补，幂等
                try:
                    changed = import_hsk4_batches.apply_frequency_tiers(_db_path)
                    if changed:
                        print(f"📝 三到六级词词频档位补入 {changed} 个词")
                except Exception as e:
                    print(f"⚠️  词频档位补入失败: {str(e)}")

            # 论文词库里的词的发音音频（学习资料制作第 8 步 --thesis 生成的清单），幂等。
            # 它在模块顶层导入批次脚本：批次脚本加载失败时一起跳过（上面已经报过一次）
            if import_hsk4_batches is not None:
                try:
                    sys.path.insert(0, os.path.join(basedir, 'scripts'))
                    import apply_audio_manifest  # pyrefly: ignore  # 运行时动态路径
                    filled = apply_audio_manifest.apply(_db_path)
                    if filled:
                        print(f"🔊 论文词库发音音频补入 {filled} 处")
                except Exception as e:
                    print(f"⚠️  论文词库发音音频补入失败: {str(e)}")

            # 新题的素材先读一遍：文件没部署上去、写坏了，启动日志里就看得见（只报错，不影响启动）
            review_round.load_materials(REVIEW_QUESTIONS_PATH)
            try:
                check_word_questions()
            except Exception as e:
                print(f"⚠️  一、二级题目清单检查失败: {str(e)}")

            # 空库灌测试数据（10 个假用户和学习记录）只在明确要的时候做（SEED_TEST_DATA=1，本地开发用）：
            # 以前只要用户表是空的就灌，线上哪天清空了访客档案，一重启库里就混进假数据。
            # 只查一定存在的 id 列：某个新加的列没补上时（见 ensure_user_profile_columns），
            # 整个实体的 count() 会带上那一列而报错，连带跳过后面的推荐引擎初始化
            if os.environ.get('SEED_TEST_DATA') == '1' and db.session.query(UserProfile.id).first() is None:
                print("📊 生成测试数据...")
                try:
                    sys.path.insert(0, os.path.join(basedir, 'scripts'))
                    import simple_test_data  # pyrefly: ignore  # 运行时动态路径
                    simple_test_data.generate_simple_test_data()
                except Exception as e:
                    print(f"⚠️  测试数据生成失败: {str(e)}")
            
    except Exception as e:
        print(f"❌ 数据库初始化失败: {str(e)}")

    # 推荐引擎和前面的建表、迁移相互独立：前面哪一步失败也照样初始化
    try:
        init_recommendation_engine()
    except Exception as e:
        print(f"❌ 推荐引擎初始化失败: {str(e)}")

# 在module级别注册易混淆词API（gunicorn不走__main__）
if register_confusable_apis:
    try:
        register_confusable_apis(app, db, require_authentication, check_data_ownership,
                                  pair_due=confusable_pair_due, pair_unlocked=confusable_pair_unlocked, for_beginner=viewer_is_beginner, for_upper=viewer_upper_level,
                                  schema_ready=lambda: CONTRAST_SCHEMA_READY)
    except Exception as e:
        print(f"⚠️  易混淆词API模块级注册失败: {str(e)}")

# gunicorn启动时自动初始化
initialize_database()

def debug_enabled(env=os.environ):
    """调试模式只在本地开发时手动打开（FLASK_DEBUG=1，只认这一个值）：打开时没被接口捕获的异常会返回
    Werkzeug 调试页，带异常原文、调用栈和源码行（线上以前就是这样跑的）。关着时只回通用的 500"""
    return env.get('FLASK_DEBUG') == '1'


if __name__ == '__main__':
    print("🚀 启动第二阶段自适应学习API服务...")

    # 数据库初始化（建表、迁移、素材同步、推荐引擎）在导入本模块时已经做过（见上面模块级的
    # initialize_database()）；这里再调一次，每次启动导入都要跑两遍

    print("\n📍 第二阶段API服务信息:")
    print("   🎯 智能推荐引擎: ", "✅ 已启用" if recommendation_engine else "⚠️  简化模式")
    print("   🔄 间隔重复算法: ", "✅ 已启用" if spaced_repetition else "⚠️  简化模式")
    print("   📊 学习分析功能: ✅ 已启用")
    print("   🌐 服务地址: http://localhost:5004")
    print("\n📋 主要新功能:")
    print("   - GET  /api/adaptive/recommendation/<user_id> - 个性化推荐")
    print("   - GET  /api/review/user/<user_id>/due - 到期复习")
    print("   - GET  /api/analytics/user/<user_id>/dashboard - 学习dashboard")
    print("   - POST /api/adaptive/feedback - 推荐反馈")
    
    app.run(debug=debug_enabled(), port=5004, use_reloader=False)
