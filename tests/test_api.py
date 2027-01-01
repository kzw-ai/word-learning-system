#!/usr/bin/env python3
"""
Phase 2 API 集成测试（Flask test client，无需启动服务器）

覆盖：核心数据端点、易混淆词、会话追踪、自适应推荐、
认证流程和用户数据隔离。

运行: python3 -m pytest tests/test_api.py -v
"""

import os
import sys
import time
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))


@pytest.fixture(scope='session', autouse=True)
def app(tmp_path_factory):
    """
    把数据库指向临时文件后再导入 app_phase。

    WORDS_DB_PATH 必须在导入前设置——SQLAlchemy 在模块导入时
    就绑定了数据库 URI，事后改配置不会生效。自动用于本文件的每项测试：
    单独跑某一项（IDE 里点、-k 筛选）时它也先于测试里的 import app_phase 执行，
    否则导入会对项目目录下的开发库跑一遍启动初始化。
    """
    # 调用 pytest 前的值：不管 fixture 中途失败还是正常结束都原样恢复（生成器在 yield 前出错不会走 yield 之后的代码）
    path_keys = ('WORDS_DB_PATH', 'HSK6_BATCH_DIR', 'HSK6_TIERS', 'HSK5_BATCH_DIR', 'HSK4_BATCH_DIR', 'HSK3_BATCH_DIR', 'AUDIO_MANIFEST', 'HSK5_TIERS', 'HSK4_TIERS', 'HSK3_TIERS')
    # SEED_TEST_DATA：建应用时会往空库灌假用户（本地开发用），测试库不要
    flask_keys = ('FLASK_DEBUG', 'FLASK_ENV', 'SEED_TEST_DATA')
    saved = {key: os.environ.get(key) for key in path_keys + flask_keys}

    def restore(keys):
        for key in keys:
            if saved[key] is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = saved[key]

    try:
        db_file = str(tmp_path_factory.mktemp('api-db') / 'words_extended.db')
        os.environ['WORDS_DB_PATH'] = db_file
        # 启动时会导入 data/learning_materials 下作者审核过的批次和音频清单：测试库不要它们
        os.environ['HSK4_BATCH_DIR'] = str(tmp_path_factory.mktemp('hsk4-batches'))
        os.environ['HSK6_BATCH_DIR'] = str(tmp_path_factory.mktemp('hsk6-batches'))
        os.environ['HSK5_BATCH_DIR'] = str(tmp_path_factory.mktemp('hsk5-batches'))
        os.environ['HSK3_BATCH_DIR'] = str(tmp_path_factory.mktemp('hsk3-batches'))
        os.environ['AUDIO_MANIFEST'] = str(tmp_path_factory.mktemp('audio') / '论文词库.json')
        # 哪个词在哪一级也用自己的小词表：正式的词表换了大纲，测试不跟着变
        tiers = tmp_path_factory.mktemp('tiers')
        for level, words in ((4, '发生'), (3, '自己')):
            (tiers / f'{level}.csv').write_text(f'rank,word,tier\n1,{words},高频\n', encoding='utf-8')
            os.environ[f'HSK{level}_TIERS'] = str(tiers / f'{level}.csv')

        # 终端里设的 FLASK_DEBUG / FLASK_ENV 不能带进来：Flask 建应用时会按它们打开调试模式。只在建应用时拿掉
        for key in flask_keys:
            os.environ.pop(key, None)
        try:
            # 导入即触发 initialize_database()：建表 + 种子词汇/易混淆词 + 测试数据
            import app_phase as mod
        finally:
            restore(flask_keys)

        assert db_file in mod.app.config['SQLALCHEMY_DATABASE_URI'], \
            'app_phase 在设置 WORDS_DB_PATH 之前已被导入，测试会污染真实数据库'
        mod.app.config['TESTING'] = True

        # 认证表（user_session 等）由迁移脚本创建，不在 SQLAlchemy 模型里
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        from migrate_auth import migrate_auth_system  # pyrefly: ignore  # 运行时动态路径
        assert migrate_auth_system(db_file)

        yield mod.app
    finally:
        restore(path_keys + flask_keys)


@pytest.fixture(scope='session')
def client(app):
    return app.test_client()


@pytest.fixture(autouse=True)
def _reset_auth_rate_limits():
    """登录、注册的限流计数在进程内存里：整套测试都从同一个地址注册、登录，每个用例从零数起"""
    import rate_limit
    rate_limit.clear()
    yield


@pytest.fixture
def anon_client(app):
    """全新 client——不带任何登录 cookie，用于匿名场景断言"""
    return app.test_client()


@pytest.fixture(scope='session')
def auth_session(client):
    """注册并登录一个用户，返回 (user_id, session_token)"""
    register = client.post('/api/auth/register', json={
        'username': 'pytest_user',
        'password': 'secret123',
    }).get_json()
    assert register['success'], register
    user_id = register['data']['user_id']

    login = client.post('/api/auth/login', json={
        'username': 'pytest_user',
        'password': 'secret123',
    }).get_json()
    assert login['success'], login
    return user_id, login['data']['session_token']


# ================================================
# 核心数据端点
# ================================================

class TestCoreEndpoints:
    def test_home(self, client):
        resp = client.get('/')
        assert resp.status_code == 200

    def test_stats(self, client):
        data = client.get('/api/stats').get_json()
        assert data['success'] is True
        assert data['data']['totalWords'] >= 1

    def test_words_list(self, client):
        resp = client.get('/words')
        assert resp.status_code == 200

    def test_word_detail(self, client):
        resp = client.get('/word/1')
        assert resp.status_code == 200

    def test_word_not_found(self, client):
        resp = client.get('/word/99999')
        assert resp.status_code == 404

    def test_users_list(self, client, monkeypatch):
        # 用户列表只给开发期的 UserSwitcher 用
        monkeypatch.setenv('ALLOW_USER_ID_PARAM', '1')
        data = client.get('/api/users').get_json()
        assert data['success'] is True
        assert isinstance(data['data'], list)

    def test_users_list_hidden_in_production(self, client):
        assert client.get('/api/users').status_code == 404


# ================================================
# 易混淆词 API
# ================================================

class TestConfusableApi:
    @pytest.fixture
    def pair(self, app):
        """一对测试词对，测完删掉（库里不再写入手写的种子词对）"""
        import app_phase as mod
        with app.app_context():
            w1 = mod.Word(pinyin='tūrán', definition='adj./adv. sudden; suddenly')
            w2 = mod.Word(pinyin='hūrán', definition='adv. suddenly')
            mod.db.session.add_all([w1, w2])
            mod.db.session.flush()
            row = mod.ConfusablePair(word1_id=w1.id, word2_id=w2.id, reason='r', difference='d', examples='e',
                                     tips='t', difficulty_level=1)
            mod.db.session.add(row)
            mod.db.session.commit()
            ids = (row.id, w1.id, w2.id)
        yield ids[0]
        with app.app_context():
            mod.ConfusableExerciseRecord.query.filter_by(pair_id=ids[0]).delete()
            mod.db.session.delete(mod.db.session.get(mod.ConfusablePair, ids[0]))
            for word_id in ids[1:]:
                mod.db.session.delete(mod.db.session.get(mod.Word, word_id))
            mod.db.session.commit()

    def test_no_handwritten_seed_pairs(self, client):
        """辨析词对只来自学习资料流水线：新库里没有词对"""
        assert client.get('/api/confusable/pairs?limit=50').get_json()['total'] == 0

    def test_pairs_list(self, client, pair):
        data = client.get('/api/confusable/pairs?limit=20').get_json()
        assert data['success'] is True
        assert data['total'] == 1
        listed = data['pairs'][0]
        assert listed['id'] == pair
        for key in ('id', 'word1', 'word2', 'reason', 'difference', 'difficulty_level'):
            assert key in listed
        assert 'pinyin' in listed['word1'] and 'definition' in listed['word1']

    def test_pairs_difficulty_filter(self, client, pair):
        data = client.get('/api/confusable/pairs?difficulty=1').get_json()
        assert data['success'] is True
        assert data['pairs'] and all(p['difficulty_level'] == 1 for p in data['pairs'])
        assert client.get('/api/confusable/pairs?difficulty=2').get_json()['pairs'] == []

    def test_single_pair(self, client, pair):
        data = client.get(f'/api/confusable/pair/{pair}').get_json()
        assert data['success'] is True
        assert data['pair']['id'] == pair

    def test_explanations_use_curly_quotes(self, app, client, pair):
        """讲解、例句、答题后的解释里的直引号在接口里换成弯引号（库里的原文不动）；题干、选项、答案照原文"""
        import json
        import app_phase as mod
        from confusable_api import question_version
        texts = {'reason': '都表示"变低"，和"千/万"',
                 'difference': "却 means 'but / yet'; it doesn't show \"also\".\n答案 dá'àn ('answer')",
                 'tips': '"成对"的换\n一行里有三个 " 的"不"动',
                 'examples': "✓ I can't go\n✗ I 'can' go",
                 'questions': json.dumps([{'stem': "( ) don't", 'options': ["a'", 'b'], 'correct_answer': "a'",
                                           'explanation': '用"a"，it\'s right'}], ensure_ascii=False)}
        with app.app_context():
            mod.ConfusablePair.query.filter_by(id=pair).update(texts)
            mod.db.session.commit()
        single = client.get(f'/api/confusable/pair/{pair}').get_json()['pair']
        listed = client.get('/api/confusable/pairs?limit=20').get_json()['pairs'][0]
        for got in (single, listed):
            assert got['reason'] == '都表示“变低”，和“千/万”'
            assert got['difference'] == '却 means ‘but / yet’; it doesn’t show “also”.\n答案 dá’àn (‘answer’)'
            assert got['tips'] == '“成对”的换\n一行里有三个 " 的"不"动', '一行里不成对的不动'
            assert got['examples'] == '✓ I can’t go\n✗ I ‘can’ go'
            question, source = got['questions'][0], json.loads(texts['questions'])[0]
            assert question['explanation'] == '用“a”，it’s right'
            assert {k: question[k] for k in ('stem', 'options', 'correct_answer')} == \
                {k: source[k] for k in ('stem', 'options', 'correct_answer')}
            assert question['version'] == question_version(source), '换引号不改版本号，以前的作答还算数'

    def test_single_pair_not_found(self, client):
        resp = client.get('/api/confusable/pair/9999')
        assert resp.status_code == 404

    def test_record_requires_auth(self, anon_client, pair):
        resp = anon_client.post('/api/confusable/exercise/record', json={
            'pair_id': pair, 'is_correct': True, 'response_time': 3.0,
        })
        assert resp.status_code == 401

    def test_record_with_session_token(self, client, auth_session, pair):
        user_id, token = auth_session
        resp = client.post(
            '/api/confusable/exercise/record',
            json={'pair_id': pair, 'is_correct': True, 'response_time': 3.0},
            headers={'X-Session-Token': token},
        )
        # 凭证认了（不是 401）；这个账号还没把两个词学到位，旧格式的作答同样等解锁，不记
        assert resp.status_code == 403
        assert resp.get_json()['code'] == 'CONTRAST_LOCKED'

    def test_statistics_blocks_other_users(self, client, auth_session):
        _, token = auth_session
        resp = client.get(
            '/api/confusable/user/someone_else/statistics',
            headers={'X-Session-Token': token},
        )
        assert resp.status_code == 403


# ================================================
# 学习会话追踪
# ================================================

class TestSessionTracking:
    def test_start_requires_auth(self, anon_client):
        resp = anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-anonymous', 'wordId': 1,
            'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-01-01T10:00:00',
        })
        assert resp.status_code == 401

    def test_start_and_end_with_token(self, client, auth_session):
        user_id, token = auth_session
        headers = {'X-Session-Token': token}
        start = client.post('/api/learning/session/start', json={
            'sessionId': 's-pytest-1', 'wordId': 1,
            'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-01-01T10:00:00',
        }, headers=headers)
        assert start.get_json()['success'] is True, start.get_json()

        end = client.post('/api/learning/session/end', json={
            'sessionId': 's-pytest-1',
            'endTime': '2026-01-01T10:05:00',
            'durationSeconds': 300,
            'activeTimeSeconds': 250,
            'completed': True,
        }, headers=headers)
        assert end.get_json()['success'] is True, end.get_json()

    def test_cannot_start_session_for_other_user(self, client, auth_session):
        _, token = auth_session
        resp = client.post('/api/learning/session/start', json={
            'sessionId': 's-pytest-2', 'userId': 'someone_else', 'wordId': 1,
            'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-01-01T10:00:00',
        }, headers={'X-Session-Token': token})
        assert resp.status_code == 403


# ================================================
# 自适应推荐与复习
# ================================================

class TestAdaptiveEndpoints:
    def test_recommendation(self, client, auth_session):
        user_id, token = auth_session
        data = client.get(
            f'/api/adaptive/recommendation/{user_id}',
            headers={'X-Session-Token': token},
        ).get_json()
        assert data['success'] is True
        assert 'type' in data['data']

    def test_simple_recommendation_only_offers_words_with_characters(self, app):
        """推荐引擎不可用时的简化推荐：没有汉字（character 行）的词拼不出词形，不推。
        这里让有汉字的词都学过、给一个没有汉字的词配上例句，以前会推它（词形退回拼音）"""
        import app_phase as mod
        learner = 'guest_simple_rec_chars'
        with app.app_context():
            has_chars = mod.db.session.query(mod.Character.word_id)
            # 线上库里的一二级易混淆对比词就是这样：有词条、没有字表
            bare = mod.Word(pinyin='cèshì', definition='test word without characters')
            mod.db.session.add(bare)
            mod.db.session.flush()
            with_chars = [w for (w,) in has_chars.distinct()]
            rows = [mod.UserProgress(user_id=learner, word_id=w) for w in with_chars]
            example = mod.Example(sentence='测试用的例句。', pinyin='', translation='t', audio='', word_id=bare.id)
            mod.db.session.add_all(rows + [example])
            mod.db.session.commit()
            try:
                rec = mod.get_simple_recommendation(learner, {})
                assert rec['word_id'] in with_chars
                assert rec['word'] == mod.get_word_hanzi(rec['word_id'])
            finally:
                for row in rows + [example, bare]:
                    mod.db.session.delete(row)
                mod.db.session.commit()

    def test_simple_recommendation_without_any_usable_word_says_so(self, app):
        """一个有汉字的词都没有（词库不全）：简化推荐如实返回「没有」，不编一个 1 号词出来"""
        import app_phase as mod
        with app.app_context():
            try:
                mod.db.session.query(mod.Character).delete(synchronize_session=False)
                rec = mod.get_simple_recommendation('guest_simple_rec_empty', {})
                assert rec['type'] == 'all_caught_up'
                assert rec['word_id'] is None and rec['word'] is None
            finally:
                mod.db.session.rollback()
            assert mod.db.session.query(mod.Character).count() > 0

    def test_recommendation_blocks_other_users(self, client, auth_session):
        _, token = auth_session
        resp = client.get(
            '/api/adaptive/recommendation/someone_else',
            headers={'X-Session-Token': token},
        )
        assert resp.status_code == 403

    def test_due_reviews(self, client, auth_session):
        user_id, token = auth_session
        data = client.get(
            f'/api/review/user/{user_id}/due',
            headers={'X-Session-Token': token},
        ).get_json()
        assert data['success'] is True
        assert isinstance(data['data'], list)

    def test_dashboard(self, client, auth_session):
        user_id, token = auth_session
        data = client.get(
            f'/api/analytics/user/{user_id}/dashboard',
            headers={'X-Session-Token': token},
        ).get_json()
        assert data['success'] is True

    def test_words_studied_today_leaves_out_the_self_check(self, anon_client):
        """今天学了一个新词：自评页的会话（以前一律记在 1 号词上）不能让「今日学过的词」变成 2"""
        from datetime import datetime
        learner = _learner('todaywords')
        now = datetime.utcnow().isoformat()
        for session_id, module, word_id in (('s-today-vks', 'entrance', 1), ('s-today-word', 'word', 2),
                                            ('s-today-ex', 'exercise', 2)):
            anon_client.post('/api/learning/session/start', json={
                'sessionId': session_id, 'wordId': word_id, 'sessionType': 'learning', 'moduleType': module,
                'startTime': now}, headers=guest_headers(learner))

        def numbers():
            data = anon_client.get(f'/api/analytics/user/{learner}/dashboard', headers=guest_headers(learner)).get_json()['data']
            return data['todayStats']['wordsReviewed'], sum(v['studied'] for v in data['overallProgress']['levels'].values())

        # 还没练过题：今天的和一共的都不算学过，两个数不打架
        assert numbers() == (0, 0)
        _practised(learner, 1, 2)
        assert numbers()[0] == 1

    def test_study_time_leaves_out_time_in_the_background(self, anon_client):
        """今日学习时长用有效时长：学一分钟、切到后台一小时再回来，算一分钟，不是六十一分钟；
        早期没记有效时长的会话照旧用总时长"""
        from datetime import datetime
        learner = _learner('activetime')
        now = datetime.utcnow().isoformat()
        for session_id, duration, active in (('s-active-1', 3660, 60), ('s-active-2', 120, None)):
            anon_client.post('/api/learning/session/start', json={
                'sessionId': session_id, 'wordId': 2, 'sessionType': 'learning', 'moduleType': 'word',
                'startTime': now}, headers=guest_headers(learner))
            body = {'sessionId': session_id, 'endTime': now, 'durationSeconds': duration}
            if active is not None:
                body['activeTimeSeconds'] = active
            assert anon_client.post('/api/learning/session/end', json=body,
                                    headers=guest_headers(learner)).status_code == 200
        data = anon_client.get(f'/api/analytics/user/{learner}/dashboard',
                               headers=guest_headers(learner)).get_json()['data']
        assert data['todayStats']['studyTimeMinutes'] == 3, data['todayStats']
        # 总时长、平均每次、每天的时长同样按有效时长算（60 + 120 秒）
        assert data['overview']['totalStudyTime'] == 180, data['overview']
        assert data['overview']['averageSessionTime'] == 90, data['overview']
        assert sum(day['studyTime'] for day in data['dailyProgress']) == 180, data['dailyProgress']

    def test_dashboard_says_which_words_are_due(self, app, anon_client):
        """今天复习过、刚答错的词还排在现在，今天的复习列表里已经没有它：看板拿到词号，自己去掉，才和首页一致"""
        import app_phase as mod
        learner = _learner('dueids')
        now = mod.datetime.utcnow()
        with app.app_context():
            mod.db.session.add_all([
                mod.UserProgress(user_id=learner, word_id=word_id, next_review_suggested=now + mod.timedelta(hours=hours))
                for word_id, hours in ((1, -1), (2, -30), (3, 5))])
            mod.db.session.commit()
        try:
            data = anon_client.get(f'/api/analytics/user/{learner}/dashboard',
                                   headers=guest_headers(learner)).get_json()['data']
            assert (data['dueReviews'], data['dueWordIds']) == (2, [1, 2])
        finally:
            with app.app_context():
                mod.UserProgress.query.filter_by(user_id=learner).delete()
                mod.db.session.commit()

    def test_dashboard_counts_words_per_level_for_the_home_page(self, app, anon_client):
        """首页进度条和等级切换：一到四级的词各一共几个、这个学习者学过几个；没有等级的易混淆词不算。
        选等级只接受 1 到 4，只能改自己的；没选过按四级"""
        import app_phase as mod
        learner = _learner('levelcount')
        with app.app_context():
            hsk4 = mod.Word(pinyin='a', definition='d', freq_tier='high', hsk_level=4)
            hsk3 = mod.Word(pinyin='c', definition='d', freq_tier='high', hsk_level=3)
            other = mod.Word(pinyin='b', definition='d')
            mod.db.session.add_all([hsk4, hsk3, other])
            mod.db.session.flush()
            mod.db.session.add_all([mod.UserProgress(user_id=learner, word_id=w.id) for w in (hsk4, hsk3, other)])
            mod.db.session.commit()
            ids = (hsk4.id, hsk3.id, other.id)
            totals = {str(level): mod.Word.query.filter_by(hsk_level=level).count() for level in (1, 2, 3, 4)}
        url = f'/api/analytics/user/{learner}/dashboard'
        try:
            data = anon_client.get(url, headers=guest_headers(learner)).get_json()['data']['overallProgress']
            assert (data['hskLevel'], data['levelChosen']) == (4, False)
            assert data['levels'] == {level: {'words': totals[level], 'studied': int(level in '34')} for level in totals}
            put = lambda body, who=learner: anon_client.put(f'/api/users/{learner}/hsk-level', json=body,
                                                           headers=guest_headers(who))
            assert put({'level': 5}).status_code == put({'level': 0}).status_code == 400
            assert put({'level': '3'}).status_code == 400
            assert put({'level': 3}, _learner('otherlevel')).status_code == 403
            for level in (1, 2, 3, 4):
                assert put({'level': level}).get_json()['data'] == {'hskLevel': level}
            # 选了四级和没选过，网页要分得清
            data = anon_client.get(url, headers=guest_headers(learner)).get_json()['data']['overallProgress']
            assert (data['hskLevel'], data['levelChosen']) == (4, True)
        finally:
            with app.app_context():
                mod.UserProgress.query.filter_by(user_id=learner).delete()
                mod.UserProfile.query.filter_by(user_id=learner).delete()
                for word_id in ids:
                    mod.db.session.delete(mod.db.session.get(mod.Word, word_id))
                mod.db.session.commit()


# ================================================
# 认证流程
# ================================================

class TestAuthFlow:
    def test_register_rejects_short_password(self, client):
        resp = client.post('/api/auth/register', json={
            'username': 'short_pw_user', 'password': '123',
        })
        assert resp.status_code == 400

    def test_register_rejects_missing_fields(self, client):
        resp = client.post('/api/auth/register', json={'username': 'no_pw'})
        assert resp.status_code == 400

    def test_register_rejects_at_sign_and_bad_length(self, client):
        for name in ('someone@example.com', 'x', 'y' * 31):
            resp = client.post('/api/auth/register', json={'username': name, 'password': 'secret123'})
            assert resp.status_code == 400, name

    def test_username_and_email_cannot_collide(self, client):
        assert client.post('/api/auth/register', json={
            'username': 'collide_a', 'password': 'secret123', 'email': 'collide_b_mail@example.com',
        }).get_json()['success']
        # 邮箱不能拿别人的用户名
        resp = client.post('/api/auth/register', json={
            'username': 'collide_c', 'password': 'secret123', 'email': 'collide_a'})
        assert resp.status_code == 400

    def test_login_checks_every_matching_account(self, app, client):
        # 旧数据里「用户名 = 另一人的邮箱」的冲突：正主用邮箱仍能登录
        import sqlite3
        import app_phase as mod
        assert client.post('/api/auth/register', json={
            'username': 'real_owner', 'password': 'owner-pass1', 'email': 'owner@example.com',
        }).get_json()['success']
        conn = sqlite3.connect(mod._db_path)
        try:
            from werkzeug.security import generate_password_hash
            conn.execute(
                "INSERT INTO user_profile (user_id, username, password_hash, created_at, updated_at) "
                "VALUES ('user_squatter001', 'owner@example.com', ?, datetime('now'), datetime('now'))",
                (generate_password_hash('squat-pass1', method='pbkdf2:sha256'),))
            conn.commit()
        finally:
            conn.close()
        owner = client.post('/api/auth/login', json={'username': 'owner@example.com', 'password': 'owner-pass1'}).get_json()
        assert owner['success'] and owner['data']['username'] == 'real_owner', owner
        squat = client.post('/api/auth/login', json={'username': 'owner@example.com', 'password': 'squat-pass1'}).get_json()
        assert squat['success'] and squat['data']['user_id'] == 'user_squatter001', squat

    def test_login_wrong_password(self, client, auth_session):
        resp = client.post('/api/auth/login', json={
            'username': 'pytest_user', 'password': 'wrong-password',
        })
        assert resp.status_code == 401

    def test_validate_without_token(self, anon_client):
        data = anon_client.get('/api/auth/validate').get_json()
        assert data['success'] is True
        assert data['valid'] is False

    def test_validate_with_token(self, client, auth_session):
        user_id, token = auth_session
        data = client.get(
            '/api/auth/validate', headers={'X-Session-Token': token},
        ).get_json()
        assert data['valid'] is True
        assert data['user_id'] == user_id

    def test_validate_with_bogus_token(self, client):
        data = client.get(
            '/api/auth/validate', headers={'X-Session-Token': 'not-a-real-token'},
        ).get_json()
        assert data['valid'] is False


# ================================================
# 访客身份与防冒充
# ================================================

GUEST = 'guest_' + 'a1b2c3d4e5f6g7h8i9j0'
OTHER_GUEST = 'guest_' + 'z9y8x7w6v5u4t3s2r1q0'


def guest_headers(guest_id=GUEST):
    return {'X-Guest-Id': guest_id}


# 作答按题号由后端判分：测试要用出题接口给的真实题号，答对交它的答案，答错交一个不是答案的字
WRONG_ANSWER = '错'


def _word_questions(word_id, limit=10):
    """出题接口给这个词的题（不带身份，不按复习题型筛选）"""
    import app_phase as mod
    data = mod.app.test_client().get(f'/api/learning/word/{word_id}/exercises?limit={limit}').get_json()
    assert data.get('success'), data
    return data['data']['questions']


def _answer_body(session_id, question, correct, **extra):
    return {'sessionId': session_id, 'questionId': question['id'], 'questionType': question['type'],
            'userAnswer': question['correctAnswer'] if correct else WRONG_ANSWER,
            'correctAnswer': question['correctAnswer'], 'isCorrect': correct,
            'startTime': '2026-01-01T10:00:00', 'endTime': '2026-01-01T10:00:05', **extra}


def _practised(learner, *word_ids):
    """这个学习者练过这些词（练过题才有学习进度）"""
    import app_phase as mod
    from sqlalchemy import text
    with mod.app.app_context():
        for word_id in word_ids:
            mod.db.session.execute(text(
                "INSERT INTO user_progress (user_id, word_id, mastery_level, review_count) VALUES (:user, :word, 0.5, 1)"),
                {'user': learner, 'word': word_id})
        mod.db.session.commit()


def _insert_legacy_event(app, session_id):
    import app_phase as mod
    from datetime import datetime

    with app.app_context():
        mod.db.session.add(mod.LearningEvent(session_id=session_id, event_type='click',
                                             timestamp=datetime(2026, 1, 1, 10, 0, 1)))
        mod.db.session.commit()


class TestGuestIdentity:
    def test_user_id_in_url_is_not_an_identity(self, anon_client, auth_session):
        # 生产模式下，URL 里填别人的 user_id 不能读到对方的数据
        user_id, _ = auth_session
        resp = anon_client.get(f'/api/review/user/{user_id}/due')
        assert resp.status_code == 401

    def test_guest_can_read_own_data(self, anon_client):
        resp = anon_client.get(f'/api/review/user/{GUEST}/due', headers=guest_headers())
        assert resp.status_code == 200
        assert resp.get_json()['success'] is True

    def test_guest_cannot_read_other_guest(self, anon_client):
        resp = anon_client.get(f'/api/review/user/{OTHER_GUEST}/due', headers=guest_headers())
        assert resp.status_code == 403

    def test_malformed_guest_id_rejected(self, anon_client):
        resp = anon_client.get('/api/review/user/guest_short/due',
                               headers=guest_headers('guest_short'))
        assert resp.status_code == 401

    def test_guest_cookie_works(self, app):
        c = app.test_client()
        c.set_cookie('guest_id', GUEST)
        resp = c.get(f'/api/review/user/{GUEST}/due')
        assert resp.status_code == 200

    def test_guest_learning_session_recorded(self, anon_client):
        resp = anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-guest-1', 'userId': GUEST, 'wordId': 1,
            'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-01-01T10:00:00',
        }, headers=guest_headers())
        assert resp.get_json()['success'] is True, resp.get_json()

    def test_learning_state_is_owner_only(self, anon_client):
        put = anon_client.put(f'/api/users/{GUEST}/learning-state',
                              json={'wordId': 1, 'word': '发生'}, headers=guest_headers())
        assert put.get_json()['success'] is True
        assert anon_client.get(f'/api/users/{GUEST}/learning-state',
                               headers=guest_headers()).status_code == 200
        # 此前这两个接口没有任何认证
        assert anon_client.get(f'/api/users/{GUEST}/learning-state').status_code == 401
        assert anon_client.put(f'/api/users/{OTHER_GUEST}/learning-state', json={'wordId': 2},
                               headers=guest_headers()).status_code == 403

    def test_hsk_level_when_another_request_just_created_the_profile(self, anon_client):
        """新访客第一次选等级时，保存学习位置的请求同时在建档：两边都查到没有档案，等级这边插入撞唯一约束。
        应改那一行、照样保存成功，不能回 500"""
        from unittest import mock
        import app_phase as mod
        guest = 'guest_' + 'r4c3r4c3r4c3r4c3r4c3'
        headers = guest_headers(guest)
        real_add = mod.db.session.add

        def racing_add(obj, *args, **kwargs):
            if isinstance(obj, mod.UserProfile) and obj.user_id == guest:
                # 另一个请求抢先建好了档案（独立的会话，先提交）
                with mod.app.app_context():
                    real_add(mod.UserProfile(user_id=guest, current_word_id=7, current_word='提醒', current_module='word'))
                    mod.db.session.commit()
            return real_add(obj, *args, **kwargs)

        with mock.patch.object(mod.db.session, 'add', racing_add):
            r = anon_client.put(f'/api/users/{guest}/hsk-level', json={'level': 3}, headers=headers)
        assert r.status_code == 200, r.get_data(as_text=True)
        assert r.get_json()['data']['hskLevel'] == 3
        with mod.app.app_context():
            rows = mod.UserProfile.query.filter_by(user_id=guest).all()
            assert len(rows) == 1 and rows[0].hsk_level == 3
            # 另一个请求刚存的学习位置不能被覆盖
            assert (rows[0].current_word_id, rows[0].current_word, rows[0].current_module) == (7, '提醒', 'word')

    def test_no_fake_users_on_an_empty_database(self, app):
        """用户表是空的时候启动不再自动灌 10 个假用户和学习记录（只有 SEED_TEST_DATA=1 才灌）"""
        import app_phase as mod
        with mod.app.app_context():
            assert mod.UserProfile.query.filter(mod.UserProfile.user_id.like('test_user_%')).count() == 0
            assert mod.LearningSession.query.filter(mod.LearningSession.user_id.like('test_user_%')).count() == 0

    def test_learning_state_time_ignores_other_profile_changes(self, anon_client):
        """改等级这类档案里别的字段，不刷新学习位置的时间：不然服务器上旧的位置看着新，会盖掉本机更新的进度"""
        guest = 'guest_' + 'l5t1m3l5t1m3l5t1m3l5'
        headers = guest_headers(guest)
        # 没存过学习位置：没有时间
        assert anon_client.get(f'/api/users/{guest}/learning-state', headers=headers).get_json()['data']['lastUpdated'] is None
        assert anon_client.put(f'/api/users/{guest}/hsk-level', json={'level': 3}, headers=headers).get_json()['success']
        assert anon_client.get(f'/api/users/{guest}/learning-state', headers=headers).get_json()['data']['lastUpdated'] is None
        assert anon_client.put(f'/api/users/{guest}/learning-state', json={'wordId': 1, 'word': '发生', 'module': 'word'},
                               headers=headers).get_json()['success']
        saved = anon_client.get(f'/api/users/{guest}/learning-state', headers=headers).get_json()['data']['lastUpdated']
        assert saved
        time.sleep(1.1)
        assert anon_client.put(f'/api/users/{guest}/hsk-level', json={'level': 4}, headers=headers).get_json()['success']
        assert anon_client.get(f'/api/users/{guest}/learning-state', headers=headers).get_json()['data']['lastUpdated'] == saved
        # 再存学习位置才更新
        anon_client.put(f'/api/users/{guest}/learning-state', json={'wordId': 2, 'word': '气候', 'module': 'word'}, headers=headers)
        assert anon_client.get(f'/api/users/{guest}/learning-state', headers=headers).get_json()['data']['lastUpdated'] > saved

    def test_late_learning_state_write_does_not_overwrite_newer(self, anon_client):
        """迟到的旧写入（排在慢请求后面、手机挂起后才发出的）：带着「多久以前记下的」，比服务器上已存的更早就不写"""
        import app_phase
        from datetime import datetime, timedelta
        guest = 'guest_' + 'a9em5a9em5a9em5a9em5'
        headers = guest_headers(guest)
        url = f'/api/users/{guest}/learning-state'

        def state():
            return anon_client.get(url, headers=headers).get_json()['data']
        # 另一台设备刚记下词 27 的例句
        assert anon_client.put(url, json={'wordId': 27, 'word': '气候', 'module': 'sentence', 'ageMs': 0},
                               headers=headers).get_json()['applied'] is True
        newer = state()['lastUpdated']
        # 这台手机 60 秒前记下的词 1，现在才发出：不写
        resp = anon_client.put(url, json={'wordId': 1, 'word': '发生', 'module': 'collocation', 'ageMs': 60_000},
                               headers=headers).get_json()
        assert resp['success'] is True and resp['applied'] is False
        assert state()['wordId'] == 27 and state()['lastUpdated'] == newer
        # 之后才记下的照常写（另一台设备那次在它之前）
        time.sleep(0.5)
        resp = anon_client.put(url, json={'wordId': 1, 'word': '发生', 'module': 'sentence', 'ageMs': 300},
                               headers=headers).get_json()
        assert resp['applied'] is True and state()['wordId'] == 1
        # 不带 ageMs（部署前还开着的旧页面）、带了不合法的：按刚记下处理，照常写
        for age in (None, 'x', True, -5):
            body = {'wordId': 2, 'word': '气候', 'module': 'word'}
            if age is not None:
                body['ageMs'] = age
            assert anon_client.put(url, json=body, headers=headers).get_json()['applied'] is True
        # 库里的时间只比这个请求进来时晚一点（并发时另一个请求刚写下的）：照常比较，迟到的旧写入不放行
        with app_phase.app.app_context():
            profile = app_phase.UserProfile.query.filter_by(user_id=guest).first()
            profile.learning_state_updated_at = datetime.utcnow() + timedelta(seconds=2)
            app_phase.db.session.commit()
        assert anon_client.put(url, json={'wordId': 9, 'word': '而', 'module': 'word', 'ageMs': 60_000},
                               headers=headers).get_json()['applied'] is False
        assert state()['wordId'] == 2
        # 库里的时间比现在晚好几个小时（旧数据回填混进了本地时间；旧行没有操作时刻）：不作数，照常写
        with app_phase.app.app_context():
            profile = app_phase.UserProfile.query.filter_by(user_id=guest).first()
            profile.learning_state_updated_at = datetime.utcnow() + timedelta(hours=8)
            profile.learning_state_action_at = None
            app_phase.db.session.commit()
        assert anon_client.put(url, json={'wordId': 3, 'word': '而', 'module': 'word', 'ageMs': 1000},
                               headers=headers).get_json()['applied'] is True
        assert state()['wordId'] == 3
        # 坏的是参与判先后的操作时刻：一样不作数
        with app_phase.app.app_context():
            profile = app_phase.UserProfile.query.filter_by(user_id=guest).first()
            profile.learning_state_action_at = datetime.utcnow() + timedelta(hours=8)
            app_phase.db.session.commit()
        assert anon_client.put(url, json={'wordId': 4, 'word': '而', 'module': 'word', 'ageMs': 1000},
                               headers=headers).get_json()['applied'] is True
        assert state()['wordId'] == 4
        # 只有推算的时间坏了、操作时刻正常：照常按操作时刻比，迟到的旧写入不能借坏数据写进去
        with app_phase.app.app_context():
            profile = app_phase.UserProfile.query.filter_by(user_id=guest).first()
            profile.learning_state_updated_at = datetime.utcnow() + timedelta(hours=8)
            app_phase.db.session.commit()
        assert anon_client.put(url, json={'wordId': 5, 'word': '而', 'module': 'word', 'ageMs': 60_000},
                               headers=headers).get_json()['applied'] is False
        assert state()['wordId'] == 4

    def test_learning_state_same_client_goes_by_sequence(self, anon_client):
        """同一个页面的保存按它自己的顺序号定先后（前一次在网络上走得慢，下一步不能被当成更早的拒掉）；
        不同页面之间才比记下的时刻"""
        guest = 'guest_' + 's3qn5s3qn5s3qn5s3qn5'
        headers = guest_headers(guest)
        url = f'/api/users/{guest}/learning-state'

        def put(module, client=None, seq=None, age=0):
            body = {'wordId': 1, 'word': '发生', 'module': module, 'ageMs': age}
            if client is not None:
                body.update(clientId=client, seq=seq)
            return anon_client.put(url, json=body, headers=headers).get_json()['applied']

        def module():
            return anon_client.get(url, headers=headers).get_json()['data']['module']
        assert put('word', 'tab1', 1) is True
        first = anon_client.get(url, headers=headers).get_json()['data']['lastUpdated']
        # 第 2 次保存按到达推算的时刻比第 1 次还早（第 1 次在路上走得慢）：同一个页面，照样写
        assert put('collocation', 'tab1', 2, age=60_000) is True and module() == 'collocation'
        # 记下的时间往后走（按毫秒也分得出先后）：已经取到第 1 次的设备按时间比较也会接受第 2 次（相同的不接受）
        from datetime import datetime as _dt
        second = anon_client.get(url, headers=headers).get_json()['data']['lastUpdated']
        ms = lambda iso: int(_dt.fromisoformat(iso).timestamp() * 1000)
        assert ms(second) > ms(first)
        # 同一个页面更早的一次（超时后才到）：不写
        assert put('word', 'tab1', 1) is False and module() == 'collocation'
        # 另一个页面：比记下的时刻
        assert put('sentence', 'tab2', 1, age=120_000) is False and module() == 'collocation'
        time.sleep(0.05)
        # 判过的保存（tab2 的第 1 次）再来不再判；它的下一次照常比时刻
        assert put('sentence', 'tab2', 1) is False and module() == 'collocation'
        assert put('sentence', 'tab2', 2) is True and module() == 'sentence'
        # 不合法的来源、顺序号：当作没带，只比时刻
        assert put('exercise', 'tab1', 'x') is True and module() == 'exercise'
        assert put('word', 'x' * 65, 99, age=600_000) is False and module() == 'exercise'

    def test_learning_state_version_orders_writes_from_different_sources(self, anon_client):
        """不同来源（两台设备、两个标签页）的写入：记下时依据的正是库里这一份（baseVersion 等于库里的版本号）就写；
        互相没见过的，按各自的操作时刻（actionAt，客户端按服务器时钟校正过）判先后，晚于库里的才写，不按到达推算的时间
        （它把路上的时间也算成了新）。判过的保存重放时不再判。响应都带库里现在的位置、版本号和服务器时刻"""
        import time as _time
        from datetime import datetime as _dt
        guest = 'guest_' + 'v3rs10nv3rs10nv3rs10'
        headers = guest_headers(guest)
        url = f'/api/users/{guest}/learning-state'
        now_ms = lambda: int(_time.time() * 1000)
        ms = lambda iso: int(_dt.fromisoformat(iso).timestamp() * 1000)

        def put(word_id, client, seq, base=None, action=None, age=0):
            body = {'wordId': word_id, 'word': '发生', 'module': 'word', 'clientId': client, 'seq': seq, 'ageMs': age}
            if base is not None:
                body['baseVersion'] = base
            if action is not None:
                body['actionAt'] = action
            return anon_client.put(url, json=body, headers=headers).get_json()

        def state():
            return anon_client.get(url, headers=headers).get_json()['data']
        assert state()['version'] == 0
        start = now_ms() - 60_000
        r = put(1, 'A', 1, base=0, action=start)
        v1 = r['version']
        # 版本号含此刻的微秒数；lastUpdated 是操作时刻；响应带服务器时刻
        assert r['applied'] is True and v1 >= (now_ms() - 5000) * 1000 and r['state'] == state()
        assert ms(r['state']['lastUpdated']) == start and r['state']['client'] == 'A' and r['state']['seq'] == 1
        assert abs(r['serverNow'] - now_ms()) < 5000
        assert abs(anon_client.get(url, headers=headers).get_json()['serverNow'] - now_ms()) < 5000
        # 慢网的例子：A 在 t0 记下词 3 发出，路上走了很久；B 在 t0 + 8 秒记下词 2，先到、写入了
        t0 = start + 20_000
        r = put(2, 'B', 1, base=v1, action=t0 + 8000)
        assert r['applied'] is True and r['version'] > v1
        v2 = r['version']
        # A 现在才到（ageMs 只算了发出前等的 0 毫秒，推算的时刻比 B 的晚）：按操作时刻 A 在先，不写；返回库里的位置
        r = put(3, 'A', 2, base=v1, action=t0)
        assert r['applied'] is False and r['conflict'] is True and r['version'] == v2
        assert r['state'] == state() and r['state']['wordId'] == 2
        # 反过来的顺序：C 在 t1 记下、D 在 t1 + 8 秒记下，都走得慢，C 先到写入了；D 后到，D 在后，写入
        t1 = start + 40_000
        assert put(4, 'C', 1, base=v1, action=t1)['applied'] is True
        assert put(5, 'D', 1, base=v1, action=t1 + 8000)['applied'] is True and state()['wordId'] == 5
        # 操作时刻相等：不写（后到的不算晚）
        assert put(6, 'E', 1, base=v1, action=ms(state()['lastUpdated']))['applied'] is False
        v5 = state()['version']
        # 记下时依据的正是库里这一份（版本号相等）：操作时刻再早也写（设备时钟偏慢）；存下的操作时刻仍往后走
        before = ms(state()['lastUpdated'])
        r = put(6, 'A', 3, base=v5, action=start - 3_600_000)
        assert r['applied'] is True and state()['wordId'] == 6 and ms(state()['lastUpdated']) == before + 1
        v6 = r['version']
        # 版本号比库里的大（档案重建、恢复备份后才会有）：不算见过，按时刻判（这里早，不写）
        assert put(7, 'B', 2, base=v6 + 10, action=t0)['applied'] is False
        # 判过的保存重放不再判，版本号不变：A 的第 3 次（写入过的）、B 的第 2 次（判输过的）
        r = put(6, 'A', 3, base=v5, action=start)
        assert r['applied'] is False and r['conflict'] is False and r['version'] == v6
        assert put(7, 'B', 2, base=v6, action=now_ms())['applied'] is False and state()['version'] == v6
        # 同一来源的旧顺序号：不写，conflict 为假
        r = put(9, 'A', 1, base=v6, action=now_ms())
        assert r['applied'] is False and r['conflict'] is False and r['state']['wordId'] == 6
        # 不合法的 baseVersion、actionAt：当作没带（按推算值判，刚记下的写）
        for i, bad in enumerate(('9', -1, True, 1.5, 2 ** 53)):
            r = put(10 + i, 'G', 1 + i, base=bad, action=bad)
            assert r['applied'] is True and state()['wordId'] == 10 + i, bad
            _time.sleep(0.002)
        # 不带来源（部署前还开着的旧页面）：照旧按推算的时间
        old = {'wordId': 20, 'module': 'word', 'ageMs': 600_000}
        assert anon_client.put(url, json=old, headers=headers).get_json()['applied'] is False
        assert anon_client.put(url, json={**old, 'ageMs': 0}, headers=headers).get_json()['applied'] is True
        # 清空（不带来源）也让版本号往后走；之前依据的版本就对不上了
        v = state()['version']
        assert anon_client.put(url, json={'wordId': None, 'word': None, 'module': None, 'vksLevel': None,
                                          'recommendationId': None}, headers=headers).get_json()['applied'] is True
        assert state()['version'] > v
        r = put(21, 'B', 3, base=v, action=now_ms() - 60_000)
        assert r['applied'] is False and r['conflict'] is True and r['state']['wordId'] is None
        assert put(21, 'B', 4, base=r['version'], action=now_ms() - 60_000)['applied'] is True
        # 异常值保护：操作时刻最多比推算值晚 30 秒（设备时钟快一小时、5 分钟前记下的，比不过 B 刚才那次）
        assert put(8, 'F', 1, action=now_ms() + 3_600_000, age=300_000)['applied'] is False
        assert put(8, 'F', 2, action=now_ms() + 3_600_000)['applied'] is True and state()['wordId'] == 8
        assert ms(state()['lastUpdated']) <= now_ms() + 31_000

    def test_learning_state_sources_are_forgotten_after_a_month(self, app, anon_client):
        """来源表只记一个月内出现过的来源（客户端超过 30 天的保存不再发）"""
        import app_phase as mod
        from datetime import datetime, timedelta
        guest = 'guest_' + 's0urc3s0urc3s0urc3s0'
        url = f'/api/users/{guest}/learning-state'
        for client in ('old', 'new'):
            anon_client.put(url, json={'wordId': 1, 'module': 'word', 'clientId': client, 'seq': 1},
                            headers=guest_headers(guest))
        with app.app_context():
            mod.db.session.execute(mod.text("UPDATE learning_state_source SET seen_at = :t WHERE client_id = 'old'"),
                                   {'t': datetime.utcnow() - timedelta(days=32)})
            mod.db.session.commit()
        anon_client.put(url, json={'wordId': 2, 'module': 'word', 'clientId': 'new', 'seq': 2},
                        headers=guest_headers(guest))
        with app.app_context():
            rows = mod.db.session.execute(mod.text("SELECT client_id, max_seq FROM learning_state_source "
                                                   "WHERE user_id = :u"), {'u': guest}).fetchall()
        assert sorted(map(tuple, rows)) == [('new', 2)]

    def test_learning_state_same_source_older_step_never_wins(self, app, anon_client):
        """库里那份是某个来源第 5 步写的，来源表里却没有它（升级前写下的、一个月没出现被清掉的）：
        这个来源迟到的第 4 步不能凭操作时刻或版本号写进去，来源表也不被它拉低"""
        import app_phase as mod
        guest = 'guest_' + 's4m3s0urc3s4m3s0urc3'
        url = f'/api/users/{guest}/learning-state'
        h = guest_headers(guest)
        first = anon_client.put(url, json={'wordId': 27, 'module': 'word', 'clientId': 'A', 'seq': 5},
                                headers=h).get_json()
        assert first['applied'] is True

        def sources():
            with app.app_context():
                return dict(mod.db.session.execute(mod.text(
                    "SELECT client_id, max_seq FROM learning_state_source WHERE user_id = :u"), {'u': guest}).fetchall())

        later = int(time.time() * 1000) + 5_000
        for body in ({'actionAt': later}, {'baseVersion': first['version'], 'actionAt': later}):
            with app.app_context():
                mod.db.session.execute(mod.text("DELETE FROM learning_state_source WHERE user_id = :u"), {'u': guest})
                mod.db.session.commit()
            resp = anon_client.put(url, json={'wordId': 1, 'module': 'word', 'clientId': 'A', 'seq': 4, **body},
                                   headers=h).get_json()
            # 按判过处理：不写，不算冲突；来源表补成库里的 5
            assert resp['applied'] is False and resp['conflict'] is False, body
            assert resp['state']['wordId'] == 27
            assert sources() == {'A': 5}
        # 另一个来源写入以后，A 判过的第 5 步重放：照样挡住（来源表没被拉低）
        assert anon_client.put(url, json={'wordId': 9, 'module': 'word', 'clientId': 'B', 'seq': 1},
                               headers=h).get_json()['applied'] is True
        replay = anon_client.put(url, json={'wordId': 27, 'module': 'word', 'clientId': 'A', 'seq': 5, 'actionAt': later},
                                 headers=h).get_json()
        assert replay['applied'] is False and replay['conflict'] is False and replay['state']['wordId'] == 9
        # 来源表缺行时先到的是更早的第 3 步也一样：来源表补成 5，B 写入以后 A 的第 4 步照样挡住
        with app.app_context():
            mod.db.session.execute(mod.text("DELETE FROM learning_state_source WHERE user_id = :u"), {'u': guest})
            mod.db.session.execute(mod.text("UPDATE user_profile SET learning_state_client = 'A', learning_state_seq = 5 "
                                            "WHERE user_id = :u"), {'u': guest})
            mod.db.session.commit()
        assert anon_client.put(url, json={'wordId': 1, 'module': 'word', 'clientId': 'A', 'seq': 3, 'actionAt': later},
                               headers=h).get_json()['conflict'] is False
        assert sources() == {'A': 5}
        assert anon_client.put(url, json={'wordId': 9, 'module': 'word', 'clientId': 'B', 'seq': 2},
                               headers=h).get_json()['applied'] is True
        a4 = anon_client.put(url, json={'wordId': 4, 'module': 'word', 'clientId': 'A', 'seq': 4, 'actionAt': later + 10_000},
                             headers=h).get_json()
        assert a4['applied'] is False and a4['state']['wordId'] == 9
        # 这个来源之后的一步照常写
        assert anon_client.put(url, json={'wordId': 2, 'module': 'word', 'clientId': 'A', 'seq': 6, 'actionAt': later + 1},
                               headers=h).get_json()['applied'] is True

    def test_learning_state_with_an_expired_sign_in_is_401(self, app):
        """网页登录凭证失效、浏览器里还有访客 cookie：学习位置的读写回 401 SESSION_EXPIRED，不改按访客认人后
        因为网址里是账号回 403（客户端把 401 当作「留着、等重新登录」，把别的 4xx 当作再试也没用）"""
        guest = 'guest_' + 'st4l3t0k3nst4l3t0k3n'
        browser = app.test_client()
        browser.set_cookie('guest_id', guest)
        stale = {'X-Session-Token': 'expired-or-revoked-token'}
        url = '/api/users/user_someaccount/learning-state'
        got = browser.get(url, headers=stale)
        put = browser.put(url, json={'wordId': 1, 'module': 'word'}, headers=stale)
        for resp in (got, put):
            assert resp.status_code == 401 and resp.get_json()['code'] == 'SESSION_EXPIRED', resp.get_json()
        # 不带登录凭证的访客照常
        assert browser.get(f'/api/users/{guest}/learning-state').status_code == 200

    def test_learning_state_reply_is_read_before_anyone_else_can_write(self, anon_client, monkeypatch):
        """返回的版本号要是这一次写下的：写入以后、提交以前在同一个事务里读回，这期间别的连接写不进来。
        （提交以后再读的话，中间可能进了另一台设备的写入，客户端会把没见过的那一版当成自己的）"""
        import sqlite3
        import app_phase as mod
        guest = 'guest_' + 'r34dr34dr34dr34dr34d'
        headers = guest_headers(guest)
        url = f'/api/users/{guest}/learning-state'
        anon_client.put(url, json={'wordId': 1, 'module': 'word', 'clientId': 'a', 'seq': 1}, headers=headers)
        real = mod.read_learning_state
        blocked = []

        def read_while_someone_writes(user_id):
            conn = sqlite3.connect(mod._db_path, timeout=0.2)
            try:
                conn.execute("UPDATE user_profile SET learning_state_version = learning_state_version + 7 "
                             "WHERE user_id = ?", (user_id,))
                conn.commit()
            except sqlite3.OperationalError as exc:
                blocked.append(str(exc))
            finally:
                conn.close()
            return real(user_id)
        monkeypatch.setattr(mod, 'read_learning_state', read_while_someone_writes)
        for seq, base in ((2, None), (3, 0)):
            body = {'wordId': 2, 'module': 'word', 'clientId': 'a' if seq == 2 else 'b', 'seq': seq}
            if base is not None:
                body.update(baseVersion=base, actionAt=1)  # 没见过、时刻又早：不写，也一样在事务里读
            r = anon_client.put(url, json=body, headers=headers).get_json()
            monkeypatch.setattr(mod, 'read_learning_state', real)
            assert r['version'] == anon_client.get(url, headers=headers).get_json()['data']['version']
            monkeypatch.setattr(mod, 'read_learning_state', read_while_someone_writes)
        assert len(blocked) == 2 and all('locked' in b for b in blocked), blocked

    def test_learning_state_version_survives_guest_registration(self, app):
        """访客注册、位置并进账号：账号的版本号往后走（账号的其他设备之前依据的版本对不上了），操作时刻随位置一起过来"""
        client = app.test_client()
        guest = 'guest_' + 'v3rm3rg3v3rm3rg3v3rm'
        url = f'/api/users/{guest}/learning-state'
        for seq in (1, 2):
            client.put(url, json={'wordId': seq, 'module': 'word', 'clientId': 'g', 'seq': seq, 'baseVersion': seq - 1},
                       headers=guest_headers(guest))
        reg = client.post('/api/auth/register', json={'username': 'version_merge_user', 'password': 'secret123'},
                          headers=guest_headers(guest)).get_json()
        assert reg['success'], reg
        account = reg['data']['user_id']
        token = client.post('/api/auth/login', json={'username': 'version_merge_user', 'password': 'secret123'}
                            ).get_json()['data']['session_token']
        auth = {'X-Session-Token': token}
        data = client.get(f'/api/users/{account}/learning-state', headers=auth).get_json()['data']
        assert data['wordId'] == 2 and data['version'] >= 1
        # 来源换了身份，账号这边不认
        assert data['client'] is None and data['seq'] is None
        r = client.put(f'/api/users/{account}/learning-state', headers=auth,
                       json={'wordId': 9, 'module': 'word', 'clientId': 'other', 'seq': 1, 'baseVersion': data['version'] - 1,
                             'actionAt': int(time.time() * 1000) - 300_000}).get_json()
        assert r['applied'] is False and r['conflict'] is True and r['state']['wordId'] == 2

    def test_guest_with_only_a_level_does_not_clear_the_account_position(self, app, anon_client):
        """访客只选过等级、没有学习位置：并进账号时只带等级，账号的学习位置和版本号不动"""
        import app_phase as mod
        # 「账号」用另一个访客 ID 充当：并入函数不看前缀，这样两边都能用访客请求头读写
        guest, account = 'guest_' + 'l3v3l0nlyl3v3l0nlyl3', 'guest_' + 'acc0untacc0untacc0unt'
        anon_client.put(f'/api/users/{guest}/hsk-level', json={'level': 3}, headers=guest_headers(guest))
        anon_client.put(f'/api/users/{account}/learning-state', json={'wordId': 7, 'module': 'word', 'clientId': 'acc',
                                                                     'seq': 1}, headers=guest_headers(account))
        before = anon_client.get(f'/api/users/{account}/learning-state', headers=guest_headers(account)).get_json()['data']
        assert mod.merge_guest_into_user(guest, account) is not None
        after = anon_client.get(f'/api/users/{account}/learning-state', headers=guest_headers(account)).get_json()['data']
        assert after == before and after['wordId'] == 7
        with app.app_context():
            assert mod.UserProfile.query.filter_by(user_id=account).one().hsk_level == 3

    def test_guest_position_does_not_replace_a_position_the_account_already_has(self, app, anon_client):
        """注册以后、并入之前，另一台设备已经登上新账号记下了位置：以账号的为准，访客的不盖上去；访客的来源记录一起删掉"""
        import app_phase as mod
        guest, account = 'guest_' + 'n3wacc0untn3wacc0unt', 'guest_' + 'acc0unth4sp0s1t10n00'
        anon_client.put(f'/api/users/{guest}/learning-state', json={'wordId': 1, 'module': 'sentence', 'clientId': 'g',
                                                                   'seq': 3}, headers=guest_headers(guest))
        anon_client.put(f'/api/users/{account}/learning-state', json={'wordId': 27, 'module': 'word', 'clientId': 'acc',
                                                                     'seq': 1}, headers=guest_headers(account))
        before = anon_client.get(f'/api/users/{account}/learning-state', headers=guest_headers(account)).get_json()['data']
        assert mod.merge_guest_into_user(guest, account) is not None
        after = anon_client.get(f'/api/users/{account}/learning-state', headers=guest_headers(account)).get_json()['data']
        assert after == before and after['wordId'] == 27
        # 访客的来源表留着（并号前发出、之后才到的访客保存按它判过），访客位置清空
        with app.app_context():
            assert mod.db.session.execute(mod.text("SELECT COUNT(*) FROM learning_state_source WHERE user_id = :u"),
                                          {'u': guest}).scalar() == 1
        assert anon_client.get(f'/api/users/{guest}/learning-state', headers=guest_headers(guest)).get_json()['data']['wordId'] is None

    def test_learning_state_time_moves_on_within_the_same_millisecond(self, anon_client, monkeypatch):
        """另一个来源的写入推算出的时刻比库里的晚、但在同一毫秒里：存下的时间按毫秒也要往后走（客户端按毫秒比较）"""
        import app_phase
        from datetime import datetime, timedelta, timezone
        guest = 'guest_' + 's4m3m5s4m3m5s4m3m5s4'
        headers = guest_headers(guest)
        url = f'/api/users/{guest}/learning-state'
        anon_client.put(url, json={'wordId': 1, 'module': 'word', 'clientId': 'x', 'seq': 1, 'ageMs': 0}, headers=headers)
        now = datetime.utcnow()
        base = now.replace(microsecond=(now.microsecond // 1000) * 1000) - timedelta(seconds=1)
        with app_phase.app.app_context():
            profile = app_phase.UserProfile.query.filter_by(user_id=guest).first()
            profile.learning_state_updated_at = base + timedelta(microseconds=100)
            profile.learning_state_action_at = base + timedelta(microseconds=100)
            app_phase.db.session.commit()

        class SameMillisecond(datetime):
            @classmethod
            def utcnow(cls):
                return base + timedelta(microseconds=600)
        monkeypatch.setattr(app_phase, 'datetime', SameMillisecond)
        assert anon_client.put(url, json={'wordId': 2, 'module': 'word', 'clientId': 'y', 'seq': 1, 'ageMs': 0},
                               headers=headers).get_json()['applied'] is True
        monkeypatch.undo()
        saved = anon_client.get(url, headers=headers).get_json()['data']['lastUpdated']
        ms = int(datetime.fromisoformat(saved).timestamp() * 1000)
        assert ms > int((base + timedelta(microseconds=100)).replace(tzinfo=timezone.utc).timestamp() * 1000)

    def test_register_succeeds_when_guest_merge_cannot_open_the_database(self, app, monkeypatch, tmp_path):
        """账号已经建好、并访客数据时连不上库：回注册成功并说明没并过来，不回 503（再提交会提示用户名已占用）"""
        import app_phase
        guest = 'guest_' + 'n0c0nn0c0nn0c0nn0c0n'
        c = app.test_client()
        c.put(f'/api/users/{guest}/learning-state', json={'wordId': 1, 'word': '发生'}, headers=guest_headers(guest))
        monkeypatch.setattr(app_phase, '_db_path', str(tmp_path / 'missing' / 'words.db'))
        resp = c.post('/api/auth/register', json={'username': 'merge_noconn', 'password': 'secret123'},
                      headers=guest_headers(guest))
        assert resp.status_code == 200, resp.get_json()
        assert resp.get_json()['data']['guest_merge'] == 'failed'

    def test_learning_state_time_column_migrates_old_databases(self, app, tmp_path):
        """旧库启动时补上学习位置的时间列：有学习位置的照搬 updated_at；回填没做完的下次启动接着补；重复跑不出错"""
        import sqlite3
        import app_phase as mod
        db = str(tmp_path / 'old.db')
        conn = sqlite3.connect(db)
        conn.execute("""CREATE TABLE user_profile (id INTEGER PRIMARY KEY, user_id VARCHAR(50) UNIQUE NOT NULL,
                        current_word_id INTEGER, current_module VARCHAR(30), created_at DATETIME, updated_at DATETIME)""")
        conn.execute("INSERT INTO user_profile (user_id, current_word_id, current_module, updated_at) "
                     "VALUES ('a', 1, 'word', '2026-12-01 08:00:00')")
        conn.execute("INSERT INTO user_profile (user_id, updated_at) VALUES ('b', '2026-12-02 08:00:00')")
        conn.commit()
        conn.close()

        def times():
            c = sqlite3.connect(db)
            try:
                return dict(c.execute("SELECT user_id, learning_state_updated_at FROM user_profile"))
            finally:
                c.close()

        mod.ensure_user_profile_columns(db)
        assert times() == {'a': '2026-12-01 08:00:00', 'b': None}
        c = sqlite3.connect(db)
        assert {'learning_state_version', 'learning_state_action_at'} <= {
            row[1] for row in c.execute("PRAGMA table_info(user_profile)")}
        # 已有学习位置的旧行版本号记为 1（0 只表示库里还没有学习位置），没有的留空
        assert dict(c.execute("SELECT user_id, learning_state_version FROM user_profile")) == {'a': 1, 'b': None}
        c.close()
        # 上次补了列、回填没做完：再启动时补上
        c = sqlite3.connect(db)
        c.execute("UPDATE user_profile SET learning_state_updated_at = NULL")
        c.commit()
        c.close()
        mod.ensure_user_profile_columns(db)
        mod.ensure_user_profile_columns(db)
        assert times() == {'a': '2026-12-01 08:00:00', 'b': None}
        # 之后改了等级之类（updated_at 变了）：已经有的学习位置时间不被再次覆盖
        c = sqlite3.connect(db)
        c.execute("UPDATE user_profile SET updated_at = '2026-12-09 08:00:00'")
        c.commit()
        c.close()
        mod.ensure_user_profile_columns(db)
        assert times() == {'a': '2026-12-01 08:00:00', 'b': None}

    def test_learning_state_replay_after_sources_alternate(self, app, anon_client):
        """A 写入、B 写入以后，A 判过的那一步重放（带着更晚的操作时刻）：不写、不算冲突，版本号不变"""
        guest = 'guest_' + 'a1t3rnat3a1t3rnat3a1'
        url = f'/api/users/{guest}/learning-state'
        h = guest_headers(guest)
        now_ms = int(time.time() * 1000)
        assert anon_client.put(url, json={'wordId': 1, 'module': 'word', 'clientId': 'A', 'seq': 1, 'actionAt': now_ms - 2000},
                               headers=h).get_json()['applied'] is True
        b = anon_client.put(url, json={'wordId': 2, 'module': 'word', 'clientId': 'B', 'seq': 1, 'actionAt': now_ms - 1000},
                            headers=h).get_json()
        assert b['applied'] is True
        replay = anon_client.put(url, json={'wordId': 1, 'module': 'word', 'clientId': 'A', 'seq': 1, 'actionAt': now_ms + 5000},
                                 headers=h).get_json()
        assert replay['applied'] is False and replay['conflict'] is False
        assert replay['state']['wordId'] == 2 and replay['version'] == b['version']

    def test_learning_state_action_time_is_clamped_to_a_month(self, app, anon_client):
        """报的操作时刻早于一个月以前：按一个月以前算（之后照样能被更晚的写入盖过，也不会被当成坏数据）"""
        from datetime import datetime, timedelta, timezone
        import app_phase as mod
        guest = 'guest_' + 'c1amp3dc1amp3dc1amp3'
        url = f'/api/users/{guest}/learning-state'
        h = guest_headers(guest)
        assert anon_client.put(url, json={'wordId': 1, 'module': 'word', 'clientId': 'A', 'seq': 1, 'actionAt': 1000},
                               headers=h).get_json()['applied'] is True
        with app.app_context():
            stored = mod.db.session.execute(mod.text(
                "SELECT learning_state_action_at FROM user_profile WHERE user_id = :u"), {'u': guest}).scalar()
        stored_at = datetime.strptime(str(stored)[:19], '%Y-%m-%d %H:%M:%S')
        expected = datetime.utcnow() - timedelta(milliseconds=mod.LEARNING_STATE_MAX_AGE_MS)
        assert abs((stored_at - expected).total_seconds()) < 60

    def test_learning_state_old_row_after_upgrade(self, app, anon_client):
        """升级时回填的旧行（版本号 1、没有操作时刻）：依据 0 版（没见过它）、操作时刻又早于它的不写；依据 1 版的写"""
        from datetime import datetime, timedelta, timezone
        import app_phase as mod
        guest = 'guest_' + '01dr0w01dr0w01dr0w01'
        url = f'/api/users/{guest}/learning-state'
        h = guest_headers(guest)
        assert anon_client.put(url, json={'wordId': 1, 'module': 'word'}, headers=h).get_json()['applied'] is True
        then = datetime.utcnow() - timedelta(minutes=5)
        with app.app_context():
            mod.db.session.execute(mod.text(
                "UPDATE user_profile SET learning_state_version = 1, learning_state_action_at = NULL, "
                "learning_state_updated_at = :t, learning_state_client = 'OLD', learning_state_seq = 2 WHERE user_id = :u"),
                {'u': guest, 't': then.strftime('%Y-%m-%d %H:%M:%S.%f')})
            mod.db.session.commit()
        earlier = int((then - timedelta(minutes=1)).replace(tzinfo=timezone.utc).timestamp() * 1000)
        unseen = anon_client.put(url, json={'wordId': 2, 'module': 'word', 'clientId': 'X', 'seq': 1, 'baseVersion': 0,
                                            'actionAt': earlier}, headers=h).get_json()
        assert unseen['applied'] is False and unseen['conflict'] is True and unseen['state']['wordId'] == 1
        seen = anon_client.put(url, json={'wordId': 3, 'module': 'word', 'clientId': 'Y', 'seq': 1, 'baseVersion': 1,
                                          'actionAt': earlier}, headers=h).get_json()
        assert seen['applied'] is True and seen['state']['wordId'] == 3

    def test_learning_state_sources_are_filled_from_old_rows(self, app, tmp_path):
        """升级时把旧行记着的来源和顺序号放进来源表（判过的最大顺序号）：升级前发出、升级后才到的这个来源更早的一步
        会被当成判过的。只做这次回填版本号的旧行；来源表里已有的取较大的；重复跑不变"""
        import sqlite3
        import app_phase as mod
        db = str(tmp_path / 'old-sources.db')
        conn = sqlite3.connect(db)
        conn.execute("""CREATE TABLE user_profile (id INTEGER PRIMARY KEY, user_id VARCHAR(50) UNIQUE NOT NULL,
                        current_word_id INTEGER, current_module VARCHAR(30), created_at DATETIME, updated_at DATETIME,
                        learning_state_client VARCHAR(64), learning_state_seq INTEGER)""")
        conn.execute("""CREATE TABLE learning_state_source (user_id VARCHAR(50) NOT NULL, client_id VARCHAR(64) NOT NULL,
                        max_seq BIGINT NOT NULL, seen_at DATETIME NOT NULL, PRIMARY KEY (user_id, client_id))""")
        rows = [('a', 1, 'word', 'A', 5), ('b', 2, 'word', 'B', 7), ('c', None, None, 'C', 9), ('d', 3, 'word', None, None)]
        conn.executemany("INSERT INTO user_profile (user_id, current_word_id, current_module, learning_state_client, "
                         "learning_state_seq, updated_at) VALUES (?, ?, ?, ?, ?, '2026-12-01 08:00:00')", rows)
        conn.execute("INSERT INTO learning_state_source VALUES ('b', 'B', 3, '2026-12-01 08:00:00')")
        conn.commit()
        conn.close()

        def sources():
            c = sqlite3.connect(db)
            try:
                return {(u, cl): m for u, cl, m in c.execute("SELECT user_id, client_id, max_seq FROM learning_state_source")}
            finally:
                c.close()

        mod.ensure_user_profile_columns(db)
        # c 没有学习位置、d 没有来源：不记
        assert sources() == {('a', 'A'): 5, ('b', 'B'): 7}
        # 来源表还没建（单独先跑补列）：建表并回填
        db2 = str(tmp_path / 'old-sources-no-table.db')
        c = sqlite3.connect(db2)
        c.execute("""CREATE TABLE user_profile (id INTEGER PRIMARY KEY, user_id VARCHAR(50) UNIQUE NOT NULL,
                     current_word_id INTEGER, current_module VARCHAR(30), created_at DATETIME, updated_at DATETIME,
                     learning_state_client VARCHAR(64), learning_state_seq INTEGER)""")
        c.execute("INSERT INTO user_profile (user_id, current_word_id, current_module, learning_state_client, learning_state_seq, "
                  "updated_at) VALUES ('a', 1, 'word', 'A', 5, '2026-12-01 08:00:00')")
        c.commit()
        c.close()
        mod.ensure_user_profile_columns(db2)
        c = sqlite3.connect(db2)
        assert c.execute("SELECT user_id, client_id, max_seq FROM learning_state_source").fetchall() == [('a', 'A', 5)]
        c.close()
        # 版本号已经回填过的行不再碰（之后的写入都经过来源表；被清掉的不会在重启时又补回来）
        c = sqlite3.connect(db)
        c.execute("DELETE FROM learning_state_source WHERE user_id = 'a'")
        c.commit()
        c.close()
        mod.ensure_user_profile_columns(db)
        assert sources() == {('b', 'B'): 7}

    def test_learning_session_columns_migrate_old_databases(self, app, tmp_path):
        """旧库启动时给 learning_session 补上新列（含巩固期的日程快照两列）；重复跑不出错"""
        import sqlite3
        import app_phase as mod
        db = str(tmp_path / 'old-session.db')
        conn = sqlite3.connect(db)
        conn.execute("""CREATE TABLE learning_session (id INTEGER PRIMARY KEY, session_id VARCHAR(100) UNIQUE NOT NULL,
                        user_id VARCHAR(50) NOT NULL, word_id INTEGER NOT NULL)""")
        conn.commit()
        conn.close()
        mod.ensure_learning_session_columns(db)
        mod.ensure_learning_session_columns(db)
        conn = sqlite3.connect(db)
        columns = {row[1] for row in conn.execute("PRAGMA table_info(learning_session)")}
        conn.close()
        assert {'recommendation_id', 'prior_next_review', 'prior_review_count', 'round_started_at', 'unjudged'} <= columns

    def test_exercise_record_columns_migrate_old_databases(self, app, tmp_path, capsys):
        """旧库的 exercise_record 补上 attempt_id、answered_at 两列和作答编号的唯一索引；重复跑不出错。
        表不存在、列补不上时 /api/stats 的 learningSessionSchema 为假"""
        import sqlite3
        import app_phase as mod
        db = str(tmp_path / 'old-record.db')
        conn = sqlite3.connect(db)
        conn.execute("""CREATE TABLE exercise_record (id INTEGER PRIMARY KEY, session_id VARCHAR(100) NOT NULL,
                        question_id VARCHAR(50) NOT NULL, created_at DATETIME)""")
        conn.commit()
        conn.close()
        mod.ensure_exercise_record_columns(db)
        mod.ensure_exercise_record_columns(db)
        assert mod.EXERCISE_RECORD_SCHEMA_READY
        conn = sqlite3.connect(db)
        assert {'attempt_id', 'answered_at'} <= {row[1] for row in conn.execute("PRAGMA table_info(exercise_record)")}
        assert 'uq_exercise_record_attempt' in {row[1] for row in conn.execute("PRAGMA index_list(exercise_record)")}
        conn.close()
        # 同名的唯一索引建在别的列上：CREATE ... IF NOT EXISTS 不管它，核对列以后算没就绪
        wrong = str(tmp_path / 'wrong-index.db')
        conn = sqlite3.connect(wrong)
        conn.execute("""CREATE TABLE exercise_record (id INTEGER PRIMARY KEY, session_id VARCHAR(100) NOT NULL,
                        question_id VARCHAR(50) NOT NULL, attempt_id VARCHAR(64), answered_at DATETIME)""")
        conn.execute("CREATE UNIQUE INDEX uq_exercise_record_attempt ON exercise_record (id)")
        conn.commit()
        conn.close()
        mod.ensure_exercise_record_columns(wrong)
        assert not mod.EXERCISE_RECORD_SCHEMA_READY
        # 列对、也是唯一部分索引，但条件写错了（带编号的作答没有约束）：也算没就绪
        condition = str(tmp_path / 'wrong-condition.db')
        conn = sqlite3.connect(condition)
        conn.execute("""CREATE TABLE exercise_record (id INTEGER PRIMARY KEY, session_id VARCHAR(100) NOT NULL,
                        question_id VARCHAR(50) NOT NULL, attempt_id VARCHAR(64), answered_at DATETIME)""")
        conn.execute("CREATE UNIQUE INDEX uq_exercise_record_attempt ON exercise_record (session_id, attempt_id) "
                     "WHERE attempt_id IS NULL")
        conn.commit()
        conn.close()
        mod.ensure_exercise_record_columns(condition)
        assert not mod.EXERCISE_RECORD_SCHEMA_READY
        # 条件对、列的先后反了：也算没就绪；等价的写法（括号、引号、大小写、NOTNULL）算对
        for name, sql, ready in (
                ('swapped', 'ON exercise_record (attempt_id, session_id) WHERE attempt_id IS NOT NULL', False),
                ('paren', 'ON exercise_record (session_id, attempt_id) WHERE ("attempt_id" IS NOT NULL)', True),
                ('notnull', 'on exercise_record (session_id, attempt_id) where attempt_id notnull', True)):
            path = str(tmp_path / f'index-{name}.db')
            conn = sqlite3.connect(path)
            conn.execute("""CREATE TABLE exercise_record (id INTEGER PRIMARY KEY, session_id VARCHAR(100) NOT NULL,
                            question_id VARCHAR(50) NOT NULL, attempt_id VARCHAR(64), answered_at DATETIME)""")
            conn.execute(f"CREATE UNIQUE INDEX uq_exercise_record_attempt {sql}")
            conn.commit()
            conn.close()
            mod.ensure_exercise_record_columns(path)
            assert mod.EXERCISE_RECORD_SCHEMA_READY is ready, name
        # 库里已有重复的作答编号：唯一索引建不成，也算没就绪
        dup = str(tmp_path / 'dup-attempt.db')
        conn = sqlite3.connect(dup)
        conn.execute("""CREATE TABLE exercise_record (id INTEGER PRIMARY KEY, session_id VARCHAR(100) NOT NULL,
                        question_id VARCHAR(50) NOT NULL, attempt_id VARCHAR(64), answered_at DATETIME)""")
        conn.executemany("INSERT INTO exercise_record (session_id, question_id, attempt_id) VALUES ('s', 'q', 'a1')",
                         [(), ()])
        conn.commit()
        conn.close()
        try:
            mod.ensure_exercise_record_columns(dup)
            assert not mod.EXERCISE_RECORD_SCHEMA_READY
            assert '唯一索引' in capsys.readouterr().err
            mod.ensure_exercise_record_columns(str(tmp_path / 'no-record-table.db'))
            assert not mod.EXERCISE_RECORD_SCHEMA_READY
            assert '表不存在' in capsys.readouterr().err
            with app.app_context():
                assert app.test_client().get('/api/stats').get_json()['data']['learningSessionSchema'] is False
        finally:
            mod.ensure_exercise_record_columns(db)
        assert mod.EXERCISE_RECORD_SCHEMA_READY

    def test_learning_session_columns_partly_there_or_failing(self, app, tmp_path, capsys, monkeypatch):
        """已经有一部分新列（别的进程先加上了）：只补缺的；补列真的失败（库只读）：每列都记错误、不往外抛，
        启动时后面的迁移照常跑；列不齐时 /api/stats 报 learningSessionSchema 为假"""
        import sqlite3
        import app_phase as mod
        db = str(tmp_path / 'partial-session.db')
        conn = sqlite3.connect(db)
        conn.execute("""CREATE TABLE learning_session (id INTEGER PRIMARY KEY, session_id VARCHAR(100),
                        recommendation_id INTEGER, prior_next_review DATETIME)""")
        conn.commit()
        conn.close()
        mod.ensure_learning_session_columns(db)
        conn = sqlite3.connect(db)
        assert 'prior_review_count' in {row[1] for row in conn.execute("PRAGMA table_info(learning_session)")}
        conn.close()

        assert mod.LEARNING_SESSION_SCHEMA_READY
        # 表都不存在：不算齐
        mod.ensure_learning_session_columns(str(tmp_path / 'no-session-table.db'))
        assert not mod.LEARNING_SESSION_SCHEMA_READY
        assert '表不存在' in capsys.readouterr().err
        mod.ensure_learning_session_columns(db)
        assert mod.LEARNING_SESSION_SCHEMA_READY

        readonly = str(tmp_path / 'readonly-session.db')
        conn = sqlite3.connect(readonly)
        conn.execute("CREATE TABLE learning_session (id INTEGER PRIMARY KEY, session_id VARCHAR(100))")
        conn.commit()
        conn.close()
        # 用 SQLite 的只读模式打开（不靠文件权限：root 运行测试时权限位挡不住写）
        real_connect = sqlite3.connect
        monkeypatch.setattr(sqlite3, 'connect',
                            lambda path, **kw: real_connect(f'file:{path}?mode=ro', uri=True, **kw))
        try:
            mod.ensure_learning_session_columns(readonly)  # 不抛
            err = capsys.readouterr().err  # 写 stderr：gunicorn 的访问日志在 stdout
            for column in ('recommendation_id', 'prior_next_review', 'prior_review_count'):
                assert f'补 {column} 列失败' in err, '每一列都试过，没在第一列失败后就停'
            assert 'learning_session 缺列' in err
            assert not mod.LEARNING_SESSION_SCHEMA_READY
            assert app.test_client().get('/api/stats').get_json()['data']['learningSessionSchema'] is False
        finally:
            monkeypatch.undo()
            mod.ensure_learning_session_columns(db)  # 复原标记
        assert mod.LEARNING_SESSION_SCHEMA_READY

    def test_startup_initialises_engine_even_if_a_migration_fails(self, app, monkeypatch):
        """建表、迁移哪一步出错，启动时也照样初始化推荐引擎（以前同在一个 try 里，被连带跳过）"""
        import app_phase as mod
        calls = []

        def broken(*args, **kwargs):
            raise RuntimeError('simulated migration failure')

        monkeypatch.setattr(mod, 'ensure_word_columns', broken)
        monkeypatch.setattr(mod, 'init_recommendation_engine', lambda: calls.append(1))
        try:
            mod.initialize_database()
            assert calls == [1]
            # 没走到会话表的复查：不能报「齐了」，部署验收才看得出来
            assert not mod.LEARNING_SESSION_SCHEMA_READY
            assert app.test_client().get('/api/stats').get_json()['data']['learningSessionSchema'] is False
        finally:
            monkeypatch.undo()
            mod.ensure_learning_session_columns()  # 复原全局标记，不连累后面的测试
        assert mod.LEARNING_SESSION_SCHEMA_READY

    def test_startup_runs_the_auth_migration_and_reports_a_broken_session_table(self, app, monkeypatch, capsys):
        """启动时的认证迁移真的跑了（测试夹具事后又补跑一遍，掩盖过启动路径上的错误：函数里一处局部
        import sys 让整个函数的 sys 变成局部变量）；会话表缺列时报到 stderr，后面的步骤照常跑"""
        import app_phase as mod
        import migrate_auth  # pyrefly: ignore  # 运行时动态路径
        ran, later = [], []
        real = migrate_auth.migrate_auth_system

        def migrate(*args, **kwargs):
            result = real(*args, **kwargs)
            ran.append((result, kwargs.get('seed_test_passwords')))
            return result
        monkeypatch.setattr(migrate_auth, 'migrate_auth_system', migrate)
        monkeypatch.setattr(mod, 'ensure_learning_session_columns', lambda *a, **kw: None)  # 标记保持初始化时置的假
        monkeypatch.setattr(mod, 'init_recommendation_engine', lambda: later.append(1))
        try:
            mod.initialize_database()
            out = capsys.readouterr()
            assert ran == [(True, False)], out.out  # 真跑成功了，不设测试密码
            assert '认证表结构迁移失败' not in out.out + out.err
            assert '数据库表结构不完整' in out.err and '数据库表创建成功' not in out.out
            assert '初始化失败' not in out.out + out.err and later == [1]
        finally:
            monkeypatch.undo()
            mod.ensure_learning_session_columns()  # 复原全局标记，不连累后面的测试
        assert mod.LEARNING_SESSION_SCHEMA_READY

    @pytest.mark.parametrize('how', ['returns-false', 'raises'])
    def test_startup_reports_a_failed_auth_migration(self, app, monkeypatch, capsys, how):
        """认证迁移失败（脚本自己接住异常、返回 False，或直接抛出）：报到 stderr，不打印「数据库表创建成功」，后面照常跑"""
        import app_phase as mod
        import migrate_auth  # pyrefly: ignore  # 运行时动态路径
        later = []

        def failing(*args, **kwargs):
            if how == 'raises':
                raise RuntimeError('simulated auth migration crash')
            return False
        monkeypatch.setattr(migrate_auth, 'migrate_auth_system', failing)
        monkeypatch.setattr(mod, 'init_recommendation_engine', lambda: later.append(1))
        try:
            mod.initialize_database()
            out = capsys.readouterr()
            assert '认证表结构迁移失败' in out.err and '认证表结构迁移失败' not in out.out
            assert '数据库表创建成功' not in out.out + out.err and '初始化失败' not in out.out + out.err
            assert later == [1] and mod.LEARNING_SESSION_SCHEMA_READY
        finally:
            monkeypatch.undo()
            mod.ensure_learning_session_columns()

    def test_startup_skips_steps_that_need_the_batch_script_when_it_fails_to_load(self, app, monkeypatch, capsys):
        """批次导入脚本加载失败：只报一次，依赖它的几步（含发音音频）跳过，不各报一个错；后面的步骤照常跑"""
        import builtins
        import app_phase as mod
        real_import = builtins.__import__
        later, attempted = [], []

        def failing_import(name, *args, **kwargs):
            attempted.append(name)
            if name == 'import_hsk4_batches':
                raise ImportError(f'simulated: {name}')
            return real_import(name, *args, **kwargs)
        monkeypatch.setattr(mod, 'check_word_questions', lambda: later.append(1))
        monkeypatch.setattr(mod, 'init_recommendation_engine', lambda: None)
        monkeypatch.setattr(builtins, '__import__', failing_import)
        try:
            mod.initialize_database()
        finally:
            monkeypatch.undo()
        out = capsys.readouterr()
        text = out.out + out.err
        assert text.count('simulated') == 1 and 'simulated' in out.err, text  # 根因只报一次，在 stderr
        # 依赖它的几步都没跑（不会各自再报一个派生错误），发音音频那一步连导入都没试
        for step in ('四级词批次导入失败', '三级词批次导入失败', '四级易混淆词对补入失败', '批次归属检查失败',
                     '词频档位补入失败', '发音音频补入失败'):
            assert step not in text, text
        assert 'apply_audio_manifest' not in attempted
        assert later == [1]

    def test_learning_session_column_added_by_another_process_is_not_an_error(self, tmp_path, monkeypatch, capsys):
        """补列时别的进程刚把这一列加上（ALTER 报 duplicate column）：不算失败、不报错，标记为齐"""
        import sqlite3
        import app_phase as mod
        db = str(tmp_path / 'racing-session.db')
        conn = sqlite3.connect(db)
        conn.execute("CREATE TABLE learning_session (id INTEGER PRIMARY KEY, session_id VARCHAR(100))")
        conn.commit()
        conn.close()
        real_connect = sqlite3.connect

        class Racing:
            def __init__(self, path, **kwargs):
                self.path, self.conn = path, real_connect(path, **kwargs)

            def execute(self, sql, *args):
                if sql.startswith('ALTER TABLE'):
                    other = real_connect(self.path)  # 另一个进程抢先加上
                    other.execute(sql)
                    other.commit()
                    other.close()
                    raise sqlite3.OperationalError('duplicate column name')
                return self.conn.execute(sql, *args)

            def commit(self):
                self.conn.commit()

            def close(self):
                self.conn.close()
        monkeypatch.setattr(sqlite3, 'connect', Racing)
        try:
            mod.ensure_learning_session_columns(db)
            err = capsys.readouterr().err
            assert '列失败' not in err and '缺列' not in err, err
            assert mod.LEARNING_SESSION_SCHEMA_READY
        finally:
            monkeypatch.undo()
            mod.ensure_learning_session_columns()

    def test_startup_imports_both_levels_before_pairs(self, app, monkeypatch, capsys):
        """四级的词对要等两级的词都进库再连一遍；归属批次却找不到审核素材的词，启动时报出来"""
        import app_phase as mod
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as imp  # pyrefly: ignore  # 运行时动态路径
        calls = []
        monkeypatch.setattr(imp, 'import_into', lambda db, level=4: calls.append(f'HSK{level}') or (0, 0, 0, 0))
        monkeypatch.setattr(imp, 'import_pairs_into', lambda db, level=4: calls.append(f'HSK{level} pairs') or 0)
        monkeypatch.setattr(imp, 'unsourced_words', lambda db: [(7, '壬癸', '第09批')])
        mod.initialize_database()
        assert calls == ['HSK4', 'HSK3', 'HSK4 pairs', 'HSK5', 'HSK6']
        assert '有 1 个归属批次的词找不到审核通过的批次素材，不会再同步：壬癸（第09批）' in capsys.readouterr().out

    def test_register_blocks_late_saves_of_a_guest_without_a_profile(self, app):
        """访客从没建过档案（保存都没传上）：并号以后，并号前记下、之后才到的保存不建起访客位置；之后接着学的照常写"""
        guest = 'guest_' + 'n0pr0f1l3n0pr0f1l3n0'
        c = app.test_client()
        before = int(time.time() * 1000) - 5_000
        reg = c.post('/api/auth/register', json={'username': 'noprofile_user', 'password': 'secret123'},
                     headers=guest_headers(guest)).get_json()
        assert reg['success'], reg
        url = f'/api/users/{guest}/learning-state'
        stale = c.put(url, json={'wordId': 7, 'module': 'word', 'clientId': 'tab', 'seq': 1, 'actionAt': before},
                      headers=guest_headers(guest)).get_json()
        assert stale['applied'] is False and stale['state']['wordId'] is None
        # 接着学的：依据的是带回来的这一版（墓碑），照常写入
        fresh = c.put(url, json={'wordId': 8, 'module': 'word', 'clientId': 'tab', 'seq': 2,
                                 'baseVersion': stale['state']['version'],
                                 'actionAt': int(time.time() * 1000) + 1_000}, headers=guest_headers(guest)).get_json()
        assert fresh['applied'] is True

    def test_register_tombstone_time_does_not_go_back_and_later_steps_still_count(self, app):
        """墓碑的操作时刻不比库里原有的早（原有的略超前时留着它）；并号前记下的判输；别的标签页还以访客身份开着、
        并号以后才学的下一步（还不知道墓碑那一版）照常写入"""
        import sqlite3
        guest = 'guest_' + 'ah3adah3adah3adah3ad'
        c = app.test_client()
        url = f'/api/users/{guest}/learning-state'
        now_ms = int(time.time() * 1000)
        # 库里原有的操作时刻超前 2 秒（时钟估快了，在 30 秒容差以内）
        first = c.put(url, json={'wordId': 3, 'module': 'word', 'clientId': 'a', 'seq': 1, 'actionAt': now_ms + 2_000},
                      headers=guest_headers(guest)).get_json()
        assert first['applied'] is True
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        conn = sqlite3.connect(db)
        try:
            ahead = conn.execute("SELECT learning_state_action_at FROM user_profile WHERE user_id=?", (guest,)).fetchone()[0]
        finally:
            conn.close()
        recorded = time.time()
        reg = c.post('/api/auth/register', json={'username': 'ahead_user', 'password': 'secret123'},
                     headers=guest_headers(guest)).get_json()
        assert reg['success'], reg
        conn = sqlite3.connect(db)
        try:
            tomb = conn.execute("SELECT learning_state_action_at FROM user_profile WHERE user_id=?", (guest,)).fetchone()[0]
        finally:
            conn.close()
        assert tomb >= ahead
        # 另一个来源并号前记下、之后才到的（操作时刻准确）：判输
        age_ms = int((time.time() - recorded) * 1000)
        late = c.put(url, json={'wordId': 9, 'module': 'word', 'clientId': 'b', 'seq': 1, 'ageMs': age_ms,
                                'baseVersion': first['state']['version'], 'actionAt': int(recorded * 1000) - 50},
                     headers=guest_headers(guest)).get_json()
        assert late['applied'] is False and late['state']['wordId'] is None
        # 并号以后（原有的超前时刻过去以后）才学的下一步，还带着并号前的版本：照常写入
        time.sleep(2.2)
        step = c.put(url, json={'wordId': 3, 'module': 'collocation', 'clientId': 'b', 'seq': 2,
                                'baseVersion': first['state']['version'], 'actionAt': int(time.time() * 1000)},
                     headers=guest_headers(guest)).get_json()
        assert step['applied'] is True

    def test_register_merges_guest_data(self, app):
        import sqlite3
        guest = 'guest_' + 'm3rg3m3rg3m3rg3m3rg3'
        c = app.test_client()
        c.post('/api/learning/session/start', json={
            'sessionId': 's-guest-merge', 'userId': guest, 'wordId': 1,
            'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-01-01T10:00:00',
        }, headers=guest_headers(guest))
        c.put(f'/api/users/{guest}/learning-state', json={'wordId': 1, 'word': '发生'},
              headers=guest_headers(guest))

        _insert_legacy_event(app, 's-guest-merge')
        reg = c.post('/api/auth/register', json={'username': 'merged_user', 'password': 'secret123'},
                     headers=guest_headers(guest)).get_json()
        assert reg['success'], reg
        assert reg['data']['merged_guest_rows'] >= 1

        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        conn = sqlite3.connect(db)
        try:
            owner = conn.execute("SELECT user_id FROM learning_session WHERE session_id='s-guest-merge'").fetchone()[0]
            assert owner == reg['data']['user_id']
            assert conn.execute(
                "SELECT user_id, event_type FROM learning_event JOIN learning_session USING (session_id) "
                "WHERE session_id='s-guest-merge'"
            ).fetchall() == [(owner, 'click')]
            word = conn.execute("SELECT current_word FROM user_profile WHERE user_id=?",
                                (reg['data']['user_id'],)).fetchone()[0]
            assert word == '发生'
            # 访客档案留一条空位置（见 merge_guest_into_user）
            assert conn.execute("SELECT current_word_id, current_module, hsk_level FROM user_profile WHERE user_id=?",
                                (guest,)).fetchall() == [(None, None, None)]
        finally:
            conn.close()
        # 并号前发出、并号以后才到的访客保存：不把已经并走的位置写回访客名下；并号以后接着学的照常写
        url = f'/api/users/{guest}/learning-state'
        stale = c.put(url, json={'wordId': 7, 'module': 'word', 'clientId': 'old-tab', 'seq': 3,
                                 'actionAt': int(time.time() * 1000) - 5_000}, headers=guest_headers(guest)).get_json()
        assert stale['applied'] is False and stale['state']['wordId'] is None
        # 接着学的依据带回来的墓碑那一版
        fresh = c.put(url, json={'wordId': 8, 'module': 'word', 'clientId': 'old-tab', 'seq': 4,
                                 'baseVersion': stale['state']['version'],
                                 'actionAt': int(time.time() * 1000) + 1_000}, headers=guest_headers(guest)).get_json()
        assert fresh['applied'] is True


    def test_register_while_signed_in_does_not_merge_the_browser_guest(self, app):
        """登录着注册（请求头带着登录凭证）：浏览器里的访客 cookie 可能是共用电脑的另一个人，不并进新账号"""
        import sqlite3
        guest = 'guest_' + 'sh4r3dsh4r3dsh4r3dsh'
        c = app.test_client()
        assert c.post('/api/learning/session/start', json={
            'sessionId': 's-shared-guest', 'wordId': 1, 'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-01-01T10:00:00',
        }, headers=guest_headers(guest)).status_code == 200
        assert c.post('/api/auth/register', json={'username': 'first_owner', 'password': 'secret123'},
                      headers={'X-Guest-Id': 'guest_' + 'n0th1ngn0th1ngn0th1n'}).get_json()['success']
        token = c.post('/api/auth/login', json={'username': 'first_owner', 'password': 'secret123'}).get_json()['data']['session_token']
        c.set_cookie('guest_id', guest)
        reg = c.post('/api/auth/register', json={'username': 'second_owner', 'password': 'secret123'},
                     headers={'X-Session-Token': token}).get_json()
        assert reg['success'], reg
        assert reg['data']['guest_merge'] == 'skipped' and reg['data']['merged_guest_rows'] == 0
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        conn = sqlite3.connect(db)
        try:
            owner = conn.execute("SELECT user_id FROM learning_session WHERE session_id='s-shared-guest'").fetchone()[0]
            assert owner == guest
        finally:
            conn.close()


    def test_register_guest_merge_follows_the_identity_headers(self, app):
        """注册时并不并访客：失效的登录请求头、只有 cookie 的登录都不并；请求头明说是访客的，残留的登录 cookie 不挡"""
        import sqlite3
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')

        def owner(sid):
            conn = sqlite3.connect(db)
            try:
                return conn.execute("SELECT user_id FROM learning_session WHERE session_id=?", (sid,)).fetchone()[0]
            finally:
                conn.close()

        def guest_with_session(c, guest, sid):
            assert c.post('/api/learning/session/start', json={
                'sessionId': sid, 'wordId': 1, 'sessionType': 'learning', 'moduleType': 'word',
                'startTime': '2026-01-01T10:00:00',
            }, headers=guest_headers(guest)).status_code == 200

        c = app.test_client()
        assert c.post('/api/auth/register', json={'username': 'cookie_owner', 'password': 'secret123'},
                      headers={'X-Guest-Id': 'guest_' + 'c00k13c00k13c00k13c0'}).get_json()['success']
        token = c.post('/api/auth/login', json={'username': 'cookie_owner', 'password': 'secret123'}).get_json()['data']['session_token']

        # 失效的登录请求头：一样不并
        stale_guest = 'guest_' + 'st4l3st4l3st4l3st4l3'
        c1 = app.test_client()
        guest_with_session(c1, stale_guest, 's-stale-header')
        c1.set_cookie('guest_id', stale_guest)
        reg = c1.post('/api/auth/register', json={'username': 'after_stale', 'password': 'secret123'},
                      headers={'X-Session-Token': 'not-a-valid-token'}).get_json()
        assert reg['success'] and reg['data']['guest_merge'] == 'skipped'
        assert owner('s-stale-header') == stale_guest

        # 两个身份请求头都没带，浏览器里有登录 cookie 和访客 cookie：不并
        cookie_guest = 'guest_' + 'b0thc00k1esb0thc00k1'
        c2 = app.test_client()
        guest_with_session(c2, cookie_guest, 's-cookie-only')
        c2.set_cookie('guest_id', cookie_guest)
        c2.set_cookie('session_token', token)
        reg = c2.post('/api/auth/register', json={'username': 'cookie_only', 'password': 'secret123'}).get_json()
        assert reg['success'] and reg['data']['guest_merge'] == 'skipped'
        assert owner('s-cookie-only') == cookie_guest

        # 请求头明说是访客、浏览器里残留着登录 cookie：照常并这个访客
        header_guest = 'guest_' + 'h34d3rh34d3rh34d3rh3'
        c3 = app.test_client()
        guest_with_session(c3, header_guest, 's-header-guest')
        c3.set_cookie('session_token', 'left-over-expired-cookie')
        reg = c3.post('/api/auth/register', json={'username': 'header_guest', 'password': 'secret123'},
                      headers=guest_headers(header_guest)).get_json()
        assert reg['success'] and reg['data']['guest_merge'] == 'done'
        assert owner('s-header-guest') == reg['data']['user_id']

        # 请求头明说是访客、浏览器里的登录 cookie 还有效：同样只认请求头，并这个访客
        valid_cookie_guest = 'guest_' + 'v4l1dc00k1ev4l1dc00k'
        c4 = app.test_client()
        guest_with_session(c4, valid_cookie_guest, 's-valid-cookie')
        c4.set_cookie('session_token', token)
        reg = c4.post('/api/auth/register', json={'username': 'valid_cookie', 'password': 'secret123'},
                      headers=guest_headers(valid_cookie_guest)).get_json()
        assert reg['success'] and reg['data']['guest_merge'] == 'done'
        assert owner('s-valid-cookie') == reg['data']['user_id']

        # 页面要求不并（注册页是登录着打开的，填表期间登录失效退回了访客）：不并
        asked_guest = 'guest_' + '4sk3d4sk3d4sk3d4sk3d'
        c5 = app.test_client()
        guest_with_session(c5, asked_guest, 's-asked-skip')
        reg = c5.post('/api/auth/register', json={'username': 'asked_skip', 'password': 'secret123',
                                                  'skip_guest_merge': True},
                      headers=guest_headers(asked_guest)).get_json()
        assert reg['success'] and reg['data']['guest_merge'] == 'skipped'
        assert owner('s-asked-skip') == asked_guest


class TestCors:
    """跨域只放行线上网站；别的网站（包括已存档的 Capacitor App 来源）默认不放行。"""

    def _preflight(self, client, origin):
        return client.options('/api/auth/validate', headers={
            'Origin': origin,
            'Access-Control-Request-Method': 'GET',
            'Access-Control-Request-Headers': 'X-Session-Token',
        })

    def test_site_origin_allowed(self, anon_client):
        r = self._preflight(anon_client, 'https://learnchinese.kzwbelieve.top')
        assert r.headers.get('Access-Control-Allow-Origin') == 'https://learnchinese.kzwbelieve.top'
        assert r.headers.get('Access-Control-Allow-Credentials') == 'true'

    def test_other_origins_not_allowed(self, anon_client):
        for origin in ('https://evil.example', 'https://localhost', 'capacitor://localhost',
                       'http://localhost:3100', 'https://learnchinese.kzwbelieve.top.evil.example'):
            r = self._preflight(anon_client, origin)
            assert r.headers.get('Access-Control-Allow-Origin') is None, origin
            r = anon_client.get('/api/auth/validate', headers={'Origin': origin})
            assert r.headers.get('Access-Control-Allow-Origin') is None, origin


class TestLogoutAndLogin:
    """退出登录让旧 token 失效；登录（不同于注册）不把访客记录并进账号。"""

    def test_logout_revokes_the_token(self, app):
        c = app.test_client()
        assert c.post('/api/auth/register', json={'username': 'leaving_user', 'password': 'secret123'}).get_json()['success']
        token = c.post('/api/auth/login', json={'username': 'leaving_user', 'password': 'secret123'}).get_json()['data']['session_token']
        headers = {'X-Session-Token': token}
        assert c.get('/api/auth/validate', headers=headers).get_json()['valid'] is True

        assert c.post('/api/auth/logout', headers=headers).get_json()['success'] is True

        fresh = app.test_client()  # 不带 logout 留下的 cookie，只凭旧 token
        assert fresh.get('/api/auth/validate', headers=headers).get_json()['valid'] is False
        assert fresh.post('/api/learning/session/start', json={
            'sessionId': 's-after-logout', 'wordId': 1, 'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-01-01T10:00:00',
        }, headers=headers).status_code == 401

    def test_login_does_not_merge_guest_data(self, app):
        import sqlite3
        guest = 'guest_' + 'l0g1nl0g1nl0g1nl0g1n'
        c = app.test_client()
        assert c.post('/api/auth/register', json={'username': 'existing_user', 'password': 'secret123'}).get_json()['success']
        assert c.post('/api/learning/session/start', json={
            'sessionId': 's-guest-login', 'wordId': 1, 'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-01-01T10:00:00',
        }, headers=guest_headers(guest)).status_code == 200

        login = c.post('/api/auth/login', json={'username': 'existing_user', 'password': 'secret123'},
                       headers=guest_headers(guest)).get_json()
        assert login['success'], login

        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        conn = sqlite3.connect(db)
        try:
            owner = conn.execute("SELECT user_id FROM learning_session WHERE session_id='s-guest-login'").fetchone()[0]
            assert owner == guest
        finally:
            conn.close()


class TestDeleteAccount:
    """删除账号：账号与全部学习记录一并删除，会话随之失效。"""

    def test_learning_state_save_does_not_recreate_a_deleted_account(self, app, client, monkeypatch):
        """保存在删号前验过身份、删号以后才写：不重建账号档案，也不留下来源记录"""
        import app_phase as mod
        reg = client.post('/api/auth/register', json={'username': 'gone_user', 'password': 'secret123'}).get_json()
        assert reg['success'], reg
        user_id = reg['data']['user_id']
        token = client.post('/api/auth/login', json={'username': 'gone_user', 'password': 'secret123'}).get_json()['data']['session_token']
        headers = {'X-Session-Token': token}
        url = f'/api/users/{user_id}/learning-state'
        assert client.put(url, json={'wordId': 1, 'module': 'word', 'clientId': 'tab-1', 'seq': 1},
                          headers=headers).get_json()['applied'] is True
        # 删号在这个请求验过身份以后才提交：验身份照常通过，到保存这一步档案和来源表已经删掉
        import user_data_isolation as iso
        real = iso.get_auth_manager()

        class PassedBeforeDeletion:
            def validate_session(self, tok):
                return {'valid': True, 'user_id': user_id} if tok == token else real.validate_session(tok)
        monkeypatch.setattr(iso, 'get_auth_manager', lambda: PassedBeforeDeletion())
        with app.app_context():
            mod.db.session.execute(mod.text("DELETE FROM learning_state_source WHERE user_id = :u"), {'u': user_id})
            mod.db.session.execute(mod.text("DELETE FROM user_profile WHERE user_id = :u"), {'u': user_id})
            mod.db.session.commit()
        r = client.put(url, json={'wordId': 2, 'module': 'word', 'clientId': 'tab-1', 'seq': 2}, headers=headers)
        # 登录记录还在、验身份通过，档案却没了：回 404，不重建
        assert r.status_code == 404 and r.get_json()['code'] == 'ACCOUNT_NOT_FOUND', r.get_json()
        with app.app_context():
            assert mod.db.session.execute(mod.text("SELECT 1 FROM user_profile WHERE user_id = :u"), {'u': user_id}).first() is None
            assert mod.db.session.execute(mod.text("SELECT 1 FROM learning_state_source WHERE user_id = :u"), {'u': user_id}).first() is None
        # 选等级也一样
        r = client.put(f'/api/users/{user_id}/hsk-level', json={'level': 4}, headers=headers)
        assert r.status_code == 404 and r.get_json()['code'] == 'ACCOUNT_NOT_FOUND', r.get_json()
        with app.app_context():
            assert mod.db.session.execute(mod.text("SELECT 1 FROM user_profile WHERE user_id = :u"), {'u': user_id}).first() is None
        # 访客照常自动建档
        guest = 'guest_' + 'n3wg0e5tn3wg0e5tn3wg'
        assert client.put(f'/api/users/{guest}/learning-state', json={'wordId': 1, 'module': 'word', 'clientId': 'g', 'seq': 1},
                          headers=guest_headers(guest)).get_json()['applied'] is True

    def test_delete_account_removes_everything(self, app, client):
        import sqlite3
        import app_phase as mod

        reg = client.post('/api/auth/register', json={
            'username': 'doomed_user', 'password': 'secret123',
        }).get_json()
        assert reg['success'], reg
        user_id = reg['data']['user_id']

        login = client.post('/api/auth/login', json={
            'username': 'doomed_user', 'password': 'secret123',
        }).get_json()
        assert login['success'], login
        token = login['data']['session_token']
        headers = {'X-Session-Token': token}

        # 产生学习数据：会话 + 作答 + 旧事件 + 进度 + 推荐
        session_id = f's-{user_id}-1'
        r = client.post('/api/learning/session/start', json={
            'sessionId': session_id, 'wordId': 1,
            'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-01-01T10:00:00',
        }, headers=headers)
        assert r.status_code == 200, r.get_json()
        question = _word_questions(1)[0]
        r = client.post('/api/learning/exercise/record', json=_answer_body(session_id, question, False), headers=headers)
        assert r.status_code == 200 and r.get_json().get('recorded', True), r.get_json()
        _insert_legacy_event(app, session_id)
        # 学习位置（记下来源）
        r = client.put(f'/api/users/{user_id}/learning-state', json={
            'wordId': 1, 'module': 'word', 'clientId': 'tab-1', 'seq': 1}, headers=headers)
        assert r.get_json()['applied'] is True, r.get_json()

        with app.app_context():
            # 进度、推荐、辨析作答直接造一行（word_id 2 与上面会话的 1 错开，避免唯一约束冲突）
            mod.db.session.add(mod.UserProgress(user_id=user_id, word_id=2))
            mod.db.session.add(mod.AdaptiveRecommendation(
                user_id=user_id, recommendation_type='next_word', target_word_id=1))
            mod.db.session.add(mod.ConfusableExerciseRecord(user_id=user_id, pair_id=1, is_correct=True))
            mod.db.session.commit()

        # 旁观者：另一个人的会话、作答、辨析记录，删号后必须原样还在。
        # 用干净的客户端：client 登录时被写了 session_token cookie，用它发请求会被认成被删的账号
        bystander, bystander_session = 'guest_' + 'byst4nderbyst4nder00', 's-bystander-1'
        other = app.test_client()
        r = other.post('/api/learning/session/start', json={
            'sessionId': bystander_session, 'wordId': 1,
            'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-01-01T10:00:00',
        }, headers=guest_headers(bystander))
        assert r.status_code == 200, r.get_json()
        r = other.post('/api/learning/exercise/record', json=_answer_body(bystander_session, question, True),
                       headers=guest_headers(bystander))
        assert r.status_code == 200 and r.get_json().get('recorded', True), r.get_json()
        with app.app_context():
            mod.db.session.add(mod.ConfusableExerciseRecord(user_id=bystander, pair_id=1, is_correct=False))
            mod.db.session.commit()

        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        conn = sqlite3.connect(db)
        try:
            assert conn.execute(
                "SELECT COUNT(*) FROM learning_session WHERE user_id=?", (user_id,)
            ).fetchone()[0] == 1
            # 挂在会话上的子表删前确实有数据，删后按这个 session_id 直接查（不能经 learning_session 子查询：
            # 父表删掉以后子查询为空，子表漏删也查不出来）
            for table in ('exercise_record', 'learning_event'):
                assert conn.execute(
                    f"SELECT COUNT(*) FROM {table} WHERE session_id=?", (session_id,)
                ).fetchone()[0] >= 1, table
            for table in ('user_progress', 'adaptive_recommendation', 'confusable_exercise_records'):
                assert conn.execute(
                    f"SELECT COUNT(*) FROM {table} WHERE user_id=?", (user_id,)
                ).fetchone()[0] >= 1, table
        finally:
            conn.close()

        # 只带 cookie、不带 X-Session-Token 头的删号请求不算数（防别的网站用表单借 cookie 删号）
        client.set_cookie('session_token', token)
        assert client.post('/api/auth/account/delete').status_code == 401
        client.delete_cookie('session_token')

        resp = client.post('/api/auth/account/delete', headers=headers)
        assert resp.status_code == 200
        assert resp.get_json()['success'] is True
        # 像退出登录一样清掉 session_token cookie
        assert 'session_token=' in resp.headers.get('Set-Cookie', '')

        conn = sqlite3.connect(db)
        try:
            for table in ('user_profile', 'user_session', 'learning_session',
                          'user_progress', 'adaptive_recommendation',
                          'confusable_exercise_records', 'learning_state_source'):
                assert conn.execute(
                    f"SELECT COUNT(*) FROM {table} WHERE user_id=?", (user_id,)
                ).fetchone()[0] == 0, table
            # 挂在会话上的子表也一并清空
            for table in ('exercise_record', 'learning_event'):
                assert conn.execute(
                    f"SELECT COUNT(*) FROM {table} WHERE session_id=?", (session_id,)
                ).fetchone()[0] == 0, table
            # 别人的数据一条不少
            assert conn.execute(
                "SELECT COUNT(*) FROM learning_session WHERE session_id=? AND user_id=?",
                (bystander_session, bystander)).fetchone()[0] == 1
            assert conn.execute(
                "SELECT COUNT(*) FROM exercise_record WHERE session_id=?", (bystander_session,)).fetchone()[0] == 1
            assert conn.execute(
                "SELECT COUNT(*) FROM confusable_exercise_records WHERE user_id=?", (bystander,)).fetchone()[0] == 1
        finally:
            conn.close()

        # 删除后会话失效
        assert client.get(
            '/api/auth/validate', headers={'X-Session-Token': token},
        ).get_json()['valid'] is False

    def test_delete_account_requires_login(self, anon_client):
        assert anon_client.post('/api/auth/account/delete').status_code == 401

    def test_delete_account_refuses_other_account(self, anon_client):
        # 网页上为账号甲打开的确认框，另一个标签页换登了账号乙：请求带着乙的凭证和甲的 ID，必须拒绝
        tokens = {}
        for name in ('tab_a_user', 'tab_b_user'):
            reg = anon_client.post('/api/auth/register', json={'username': name, 'password': 'secret123'}).get_json()
            assert reg['success'], reg
            login = anon_client.post('/api/auth/login', json={'username': name, 'password': 'secret123'}).get_json()
            tokens[name] = (reg['data']['user_id'], login['data']['session_token'])
        a_id, _ = tokens['tab_a_user']
        b_id, b_token = tokens['tab_b_user']
        resp = anon_client.post('/api/auth/account/delete', json={'confirm_user_id': a_id},
                                headers={'X-Session-Token': b_token})
        assert resp.status_code == 409
        assert resp.get_json()['code'] == 'ACCOUNT_MISMATCH'
        # 乙仍可登录（没被删）
        assert anon_client.get('/api/auth/validate', headers={'X-Session-Token': b_token}).get_json()['valid'] is True
        # 对得上就照常删
        resp = anon_client.post('/api/auth/account/delete', json={'confirm_user_id': b_id},
                                headers={'X-Session-Token': b_token})
        assert resp.status_code == 200, resp.get_json()


def test_legacy_events_are_discarded(app, anon_client, caplog, capsys):
    import app_phase as mod
    from sqlalchemy import event

    sid = 's-legacy-events'
    response = anon_client.post('/api/learning/session/start', json={
        'sessionId': sid, 'wordId': 1, 'sessionType': 'learning', 'moduleType': 'word',
        'startTime': '2026-01-01T10:00:00',
    }, headers=guest_headers())
    assert response.get_json()['success']
    marker = 'private-lesson-input-735'
    batch = {'sessionId': sid, 'events': [{'type': 'also_right', 'data': {'answer': marker}}]}
    with app.app_context():
        before = mod.LearningEvent.query.count()
        engine = mod.db.engine

    def unexpected_sql(*args):
        pytest.fail('兼容接口不应查询或写入数据库')

    caplog.set_level('DEBUG')
    event.listen(engine, 'before_cursor_execute', unexpected_sql)
    try:
        for options in (
            {'json': batch, 'headers': guest_headers()},
            {'json': batch, 'headers': guest_headers(OTHER_GUEST)},
            {'json': batch},
            {'json': {'sessionId': 'unknown', 'events': 123}, 'headers': {'X-Session-Token': 'invalid'}},
            {'json': [marker]},
            {'data': marker, 'content_type': 'application/json'},
            {'data': marker, 'environ_overrides': {'CONTENT_LENGTH': '100'}},
            {},
        ):
            response = anon_client.post('/api/learning/events/batch', **options)
            assert response.status_code == 200
            assert response.get_json() == {'success': True, 'count': 0}
    finally:
        event.remove(engine, 'before_cursor_execute', unexpected_sql)
    out, err = capsys.readouterr()
    assert marker not in out + err + caplog.text
    with app.app_context():
        assert mod.LearningEvent.query.count() == before
        assert mod.LearningEvent.query.filter_by(session_id=sid).count() == 0


class TestSessionBoundWrites:
    def test_exercise_into_unknown_session_rejected(self, anon_client):
        resp = anon_client.post('/api/learning/exercise/record', json={
            'sessionId': 's-does-not-exist', 'questionId': 'q1', 'questionType': 'definition',
            'userAnswer': 'a', 'correctAnswer': 'a', 'isCorrect': True,
            'startTime': '2026-01-01T10:00:00', 'endTime': '2026-01-01T10:00:05',
        }, headers=guest_headers())
        assert resp.status_code == 404


# ================================================
# 间隔重复调度：按整节练习的表现
# ================================================

def _learner(name):
    return 'guest_' + (name + '0' * 20)[:20]


def _wait_until_due(learner, days=30):
    """模拟过了 days 天：把这个学习者已有的作答和已排的日程都往前挪 days 天。下一节练习就是到期以后做的，
    算一次复习（学习期的复习要等上次排的复习到期，见 review_state）。日程由作答历史推出（planned_review），
    只挪作答不挪日程，下次重排时会和库里的对不上"""
    import json
    from datetime import datetime, timedelta
    import app_phase as mod
    from sqlalchemy import text
    with mod.app.app_context():
        shift = {'shift': f'-{days} days', 'user': learner}
        mod.db.session.execute(text(
            "UPDATE exercise_record SET created_at = datetime(created_at, :shift), "
            "answered_at = datetime(answered_at, :shift) "
            "WHERE session_id IN (SELECT session_id FROM learning_session WHERE user_id = :user)"), shift)
        mod.db.session.execute(text(
            "UPDATE user_progress SET next_review_suggested = datetime(next_review_suggested, :shift) "
            "WHERE user_id = :user"), shift)
        # 取这一轮的时间、判不了分的题的作答时间也一起挪
        mod.db.session.execute(text("UPDATE learning_session SET round_started_at = datetime(round_started_at, :shift) "
                                    "WHERE user_id = :user AND round_started_at IS NOT NULL"), shift)
        for session in mod.LearningSession.query.filter(mod.LearningSession.user_id == learner, mod.LearningSession.unjudged.isnot(None)):
            session.unjudged = json.dumps({
                question: [kind, (datetime.fromisoformat(at) - timedelta(days=days)).isoformat(), zone]
                for question, (kind, at, zone) in json.loads(session.unjudged).items()})
        mod.db.session.commit()


def _sent(hours_ago=0.0, skew_hours=0.0):
    """作答请求的时间字段：hours_ago 小时前答完、现在发出；skew_hours 是设备时钟比真实时间快多少小时（负数是慢）。
    服务器用「答完到发出隔了多久」推出真正答完的时间（answered_at_value），设备时钟偏多少都一样"""
    from datetime import datetime, timedelta, timezone
    device_now = datetime.now(timezone.utc) + timedelta(hours=skew_hours)
    iso = lambda moment: moment.isoformat().replace('+00:00', 'Z')
    return {'endTime': iso(device_now - timedelta(hours=hours_ago)), 'sentAt': iso(device_now)}


def _stored(progress):
    """库里存的值（去掉随当前时间变化的 days）"""
    return {k: v for k, v in progress.items() if k != 'days'}


class TestSessionReviewScheduling:
    """一次复习 = 一节练习。日程按整节作答排，复习次数按会话数算。每个测试用自己的学习者。

    用只有释义题的词：第一节释义全对就不用复习（论文表 4.2），词直接达标、进入 SM-2 巩固期，
    这里测的正是巩固期按整节表现排日程。学习期的规则见 TestThesisReviewPlan
    """

    @pytest.fixture(autouse=True)
    def _engine(self):
        import app_phase as mod
        if mod.spaced_repetition is None:
            pytest.skip('自适应引擎未加载')

    @pytest.fixture(autouse=True, scope='class')
    def _word(self, request, app):
        """「刚才」：只有释义题，10 道人工命题（q0..q9），测完连同作答一起删掉"""
        import json
        import app_phase as mod
        with app.app_context():
            word = mod.Word(pinyin='gāngcái', definition='just now')
            mod.db.session.add(word)
            mod.db.session.flush()
            for char, pinyin in (('刚', 'gāng'), ('才', 'cái')):
                mod.db.session.add(mod.Character(character=char, pinyin=pinyin, definition='', audio='', word_id=word.id))
            items = [mod.ExerciseItem(word_id=word.id, question_type='definition', stem=f'just now ({i})',
                                      options_json=json.dumps(['刚才', '以前', '后来', '马上'], ensure_ascii=False),
                                      correct_answer='刚才', source_deck='pytest-sm2', source_slide=i)
                     for i in range(10)]
            mod.db.session.add_all(items)
            mod.db.session.commit()
            request.cls.WORD = word.id
            request.cls.QUESTION_IDS = {f'q{i}': f'authored-{item.id}' for i, item in enumerate(items)}
        yield
        from sqlalchemy import text
        with app.app_context():
            params = {'w': request.cls.WORD}
            for sql in ("DELETE FROM exercise_record WHERE session_id IN "
                        "(SELECT session_id FROM learning_session WHERE word_id = :w)",
                        "DELETE FROM learning_session WHERE word_id = :w",
                        "DELETE FROM user_progress WHERE word_id = :w",
                        "DELETE FROM exercise_item WHERE word_id = :w",
                        "DELETE FROM character WHERE word_id = :w",
                        "DELETE FROM word WHERE id = :w"):
                mod.db.session.execute(text(sql), params)
            mod.db.session.commit()

    def _session(self, client, learner, session_id):
        resp = client.post('/api/learning/session/start', json={
            'sessionId': session_id, 'wordId': self.WORD,
            'sessionType': 'learning', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00',
        }, headers=guest_headers(learner))
        assert resp.get_json()['success'] is True, resp.get_json()

    def _answer(self, client, learner, session_id, question_id, correct, **timing):
        question = {'id': self.QUESTION_IDS[question_id], 'type': 'definition', 'correctAnswer': '刚才'}
        timing = {'responseTimeSeconds': 5, 'hesitationCount': 0, 'confidenceLevel': 3, **timing}
        resp = client.post('/api/learning/exercise/record', json=_answer_body(
            session_id, question, correct, **timing,
        ), headers=guest_headers(learner))
        result = resp.get_json()
        assert result['success'] is True and result.get('recorded', True), result

    def _progress(self, app, learner):
        import app_phase as mod
        from datetime import datetime
        with app.app_context():
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
            # 后端存的是 UTC（datetime.utcnow()），这里也用 UTC：用本地时间时，服务器在纽约时区会多出 5 小时，
            # 「一天后」算成 1.21 天，测试只在 UTC 或东八区的机器上碰巧通过
            days = (row.next_review_suggested - datetime.utcnow()).total_seconds() / 86400
            return {'count': row.review_count, 'days': days, 'attempts': row.total_attempts,
                    'correct': row.correct_attempts, 'mastery': row.mastery_level,
                    'next': row.next_review_suggested}

    def _records(self, app, session_id):
        import app_phase as mod
        with app.app_context():
            return mod.ExerciseRecord.query.filter_by(session_id=session_id).count()

    def test_schedule_follows_whole_session(self, app, anon_client):
        learner = _learner('sm2whole')
        # 第一节全对：第 1 次复习
        self._session(anon_client, learner, 's-whole-1')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-whole-1', q, True)
        assert self._progress(app, learner)['count'] == 1

        # 第二节第一题对、后两题错：应按「错」排到一天后，而不是按第一题的「对」拉长间隔
        _wait_until_due(learner, 1)
        self._session(anon_client, learner, 's-whole-2')
        self._answer(anon_client, learner, 's-whole-2', 'q1', True)
        assert self._progress(app, learner)['days'] > 2, '只答了第一题（对）时按第 2 次复习排，间隔应拉长'
        self._answer(anon_client, learner, 's-whole-2', 'q2', False)
        self._answer(anon_client, learner, 's-whole-2', 'q3', False)
        progress = self._progress(app, learner)
        assert progress['count'] == 2, '同一节里每题都重算，复习次数只算一次'
        assert 0.99 <= progress['days'] <= 1.01

    def _climb(self, app, client, learner, plan):
        """按 plan 逐节作答（会话号, 隔几天, 每题的作答参数列表），返回每节之后的档位、是否重学、离下次复习天数"""
        import app_phase as mod
        out = []
        for session_id, wait_days, answers in plan:
            if wait_days:
                _wait_until_due(learner, wait_days)
            self._session(client, learner, session_id)
            for index, answer in enumerate(answers):
                answer = dict(answer)
                self._answer(client, learner, session_id, f'q{index + 1}', answer.pop('correct', True), **answer)
            with app.app_context():
                state = mod.review_state(learner, self.WORD)
            out.append((state['consolidation_level'], state['relearning'], self._progress(app, learner)['days']))
        return out

    def test_failed_session_sends_consolidation_back_to_the_bottom(self, app, anon_client):
        """巩固期没通过的一节让档位回到底部：之后先重学（3 天），再通过从巩固期第一档重新拉长，
        不按累计节数排到几个月后"""
        learner = _learner('sm2lapse')
        ok, bad = [{}] * 3, [{'correct': False}] * 3
        # 第一节达标（档位 0），通过、通过、没通过、通过（重学）、通过、通过；每节隔一天（同一天再练不升档），
        # 重学之后隔三天
        result = self._climb(app, anon_client, learner, [
            ('s-lapse-1', 1, ok), ('s-lapse-2', 1, ok), ('s-lapse-3', 1, ok), ('s-lapse-4', 1, bad),
            ('s-lapse-5', 1, ok), ('s-lapse-6', 3, ok), ('s-lapse-7', 1, ok)])
        levels = [(level, relearning) for level, relearning, _ in result]
        days = [d for _, _, d in result]
        assert levels == [(0, False), (1, False), (2, False), (0, False), (0, True), (0, False), (1, False)], \
            '没通过回到底部，下一次通过先重学，再通过从第一档重新升'
        assert days[2] > days[1] > days[0], '连续通过逐档拉长'
        assert 0.99 <= days[3] <= 1.01, '没通过的一节排到明天'
        assert 2.99 <= days[4] <= 3.01, '没通过之后的第一次通过：3 天后再复习一次'
        assert days[4] < days[5] < days[2], '重学之后再通过：从巩固期第一档重新拉长'
        assert days[6] > days[5]

    def test_relearning_step_is_not_skipped_by_practising_early(self, app, anon_client):
        """重学台阶排了 3 天：隔天主动再练一遍（超过 20 小时、不到 3 天）并通过，不算数，日程不动；
        到了 3 天再通过才回到第一档"""
        learner = _learner('sm2relearnearly')
        ok, bad = [{}] * 3, [{'correct': False}] * 3
        result = self._climb(app, anon_client, learner, [
            ('s-early-1', 1, ok), ('s-early-2', 1, bad), ('s-early-3', 1, ok)])
        assert result[-1][:2] == (0, True), '(前提) 在重学台阶上'
        _wait_until_due(learner, 1)  # 过了一天（作答和已排的日程一起挪）
        before = self._progress(app, learner)
        result = self._climb(app, anon_client, learner, [('s-early-4', 0, ok)])
        after = self._progress(app, learner)
        assert result[-1][:2] == (0, True), '隔天加练不算数：仍在重学台阶'
        assert (after['next'], after['count']) == (before['next'], before['count']), '日程和复习次数不动'
        result = self._climb(app, anon_client, learner, [('s-early-5', 2, ok)])
        assert result[-1][:2] == (0, False), '离重学那节满 3 天再通过：回到第一档'

    def test_struggled_pass_holds_the_step_once(self, app, anon_client):
        """巩固期吃力的通过（选择题平均改选 1.5 次以上）：算一次复习、按本档重排，但不升档；
        同一档最多停一次，再吃力也升。另一个学习者同样的进度流畅通过，间隔更长"""
        hesitant, fluent = _learner('sm2hesitant'), _learner('sm2fluent')
        ok = [{}] * 3
        unsure = [{'hesitationCount': 2, 'confidenceLevel': 3}] * 3
        base = [('s-{}-1', 1, ok), ('s-{}-2', 1, ok)]
        prefix = lambda who: [(sid.format(who), wait, answers) for sid, wait, answers in base]
        a = self._climb(app, anon_client, hesitant, prefix('hes') + [('s-hes-3', 1, unsure), ('s-hes-4', 1, unsure)])
        b = self._climb(app, anon_client, fluent, prefix('flu') + [('s-flu-3', 1, ok)])
        assert [level for level, _, _ in a] == [0, 1, 1, 2], '吃力停一次，第二次吃力也升档'
        assert b[-1][0] == 2
        assert a[2][2] < b[2][2] * 0.75, ('吃力的按第 1 档重排，比流畅升到第 2 档的近得多', a[2][2], b[2][2])
        assert abs(a[2][2] - a[1][2]) < a[1][2] * 0.25, '按同一档重排，间隔和上次相近'
        assert self._progress(app, hesitant)['count'] == self._progress(app, fluent)['count'] + 1, \
            '停档的那节也算一次有效复习'

    def test_hesitation_threshold_and_per_question_cap(self, app, anon_client):
        """平均每题改选 1 次不算犹豫多；一道题来回切换很多次、其余不改选，每题最多按 3 次算，也不算"""
        ok = [{}] * 3
        for name, answers in (('sm2hesone', [{'hesitationCount': 1}] * 3),
                              ('sm2hescap', [{'hesitationCount': 9}, {}, {}])):
            learner = _learner(name)
            result = self._climb(app, anon_client, learner,
                                 [(f's-{name}-1', 1, ok), (f's-{name}-2', 1, ok), (f's-{name}-3', 1, answers)])
            assert [level for level, _, _ in result] == [0, 1, 2], name

    def test_imperfect_pass_is_a_struggle_whichever_question_was_wrong(self, app, anon_client):
        """五道题错一道（正确率 0.8）也算通过，但算吃力、不升档；错的是第一道还是最后一道，档位和复习次数一样。
        间隔可以不同：难度系数用到逐题累计的连对次数，与先后有关（以前就是这样）"""
        ok = [{}] * 5
        results = {}
        for name, wrong in (('sm2imperfirst', 0), ('sm2imperlast', 4)):
            learner = _learner(name)
            answers = [{'correct': False} if i == wrong else {} for i in range(5)]
            result = self._climb(app, anon_client, learner,
                                 [(f's-{name}-1', 1, ok), (f's-{name}-2', 1, ok), (f's-{name}-3', 1, answers)])
            assert [level for level, _, _ in result] == [0, 1, 1], name
            results[name] = self._progress(app, learner)['count']
        assert len(set(results.values())) == 1, results

    def test_one_wrong_of_four_passes_but_never_climbs(self, app, anon_client):
        """四道题错一道算通过，不从头再来；但一直停在本档（不受只停一次的限制），全对才升。三道题错一道照旧没通过"""
        learner = _learner('sm2onewrong')
        ok, slip = [{}] * 4, [{}, {}, {'correct': False}, {}]
        result = self._climb(app, anon_client, learner, [
            ('s-slip-1', 1, ok), ('s-slip-2', 1, ok), ('s-slip-3', 1, slip), ('s-slip-4', 1, slip), ('s-slip-5', 1, slip),
            ('s-slip-6', 1, ok), ('s-slip-7', 1, [{}, {}, {'correct': False}])])
        assert [(level, relearning) for level, relearning, _ in result] == [
            (0, False), (1, False), (1, False), (1, False), (1, False), (2, False), (0, False)]
        days = [d for _, _, d in result]
        assert min(days[2:5]) > 5, '不是明天就重来'
        assert days[5] > days[4] and 0.99 <= days[6] <= 1.01

    def test_bad_hesitation_counts_cannot_make_a_failed_session_look_passed(self, app, anon_client):
        """改选次数报成负数、不是数：入库当 0；没通过的一节照样排明天（负数曾能把质量分抬到「答对」）"""
        import app_phase as mod
        learner = _learner('sm2badhes')
        ok = [{}] * 3
        self._climb(app, anon_client, learner, [('s-badhes-1', 1, ok), ('s-badhes-2', 1, ok)])
        _wait_until_due(learner, 1)
        self._session(anon_client, learner, 's-badhes-3')
        for q, value in (('q1', -10), ('q2', 'abc'), ('q3', None)):
            self._answer(anon_client, learner, 's-badhes-3', q, False, hesitationCount=value)
        with app.app_context():
            stored = [r.hesitation_count for r in mod.ExerciseRecord.query.filter_by(session_id='s-badhes-3')]
        assert stored == [0, 0, 0]
        assert 0.99 <= self._progress(app, learner)['days'] <= 1.01
        # 库里已有的异常旧值（入库时还没校验）：排期时同样当 0
        with app.app_context():
            for r in mod.ExerciseRecord.query.filter_by(session_id='s-badhes-3'):
                r.hesitation_count = -10
            mod.db.session.flush()
            session = mod.LearningSession.query.filter_by(session_id='s-badhes-3').one()
            progress = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
            assert mod.schedule_review_from_session(session, progress)
            assert 86400 - 60 <= (progress.next_review_suggested - mod.datetime.utcnow()).total_seconds() <= 86400 + 60
            mod.db.session.rollback()

    def test_relearning_step_holds_once_for_a_struggle(self, app, anon_client):
        """重学台阶上吃力的通过停留一次（再排 3 天），第二次吃力也回到第一档；进重学那次不算停留"""
        learner = _learner('sm2relhold')
        ok, bad, unsure = [{}] * 3, [{'correct': False}] * 3, [{'hesitationCount': 2}] * 3
        result = self._climb(app, anon_client, learner, [
            ('s-relh-1', 1, ok), ('s-relh-2', 1, bad), ('s-relh-3', 1, unsure), ('s-relh-4', 3, unsure),
            ('s-relh-5', 3, unsure)])
        assert [(level, relearning) for level, relearning, _ in result] == [
            (0, False), (0, False), (0, True), (0, True), (0, False)]
        days = [d for _, _, d in result]
        assert 0.99 <= days[1] <= 1.01 and 2.99 <= days[2] <= 3.01 and 2.99 <= days[3] <= 3.01 and days[4] > 3.5

    def test_failing_early_on_the_relearning_step_goes_back_to_tomorrow(self, app, anon_client):
        """重学台阶上提前加练（不到 3 天）没通过：照样回底、排明天；之后的通过重新进重学"""
        learner = _learner('sm2relfail')
        ok, bad = [{}] * 3, [{'correct': False}] * 3
        result = self._climb(app, anon_client, learner, [
            ('s-relf-1', 1, ok), ('s-relf-2', 1, bad), ('s-relf-3', 1, ok), ('s-relf-4', 1, bad),
            ('s-relf-5', 1, ok)])
        assert [(level, relearning) for level, relearning, _ in result][2:] == [(0, True), (0, False), (0, True)]
        assert 0.99 <= result[3][2] <= 1.01

    def test_relearning_gap_is_68_hours_exactly(self, app, anon_client):
        """重学台阶上的一节离上次正好 68 小时才算：差 1 微秒不算，正好、多 1 微秒都算。
        把各节作答时间直接设成确定的值再推（作答接口用的是当前时间，测不准边界）"""
        import app_phase as mod
        from datetime import datetime, timedelta
        learner = _learner('sm2rel68exact')
        ok, bad = [{}] * 3, [{'correct': False}] * 3
        self._climb(app, anon_client, learner, [('s-r68x-1', 1, ok), ('s-r68x-2', 1, bad), ('s-r68x-3', 1, ok),
                                                ('s-r68x-4', 3, ok)])
        base = datetime.utcnow() - timedelta(days=10)
        gap = mod.RELEARNING_MIN_GAP
        for delta, counted in ((gap - timedelta(microseconds=1), False), (gap, True),
                               (gap + timedelta(microseconds=1), True)):
            times = {'s-r68x-1': base, 's-r68x-2': base + timedelta(days=1), 's-r68x-3': base + timedelta(days=2),
                     's-r68x-4': base + timedelta(days=2) + delta}
            with app.app_context():
                for session_id, at in times.items():
                    for record in mod.ExerciseRecord.query.filter_by(session_id=session_id):
                        record.created_at = at
                mod.db.session.commit()
                state = mod.review_state(learner, self.WORD)
            assert gap == timedelta(hours=68)
            assert state['relearning'] is (not counted), delta

    def test_resubmitted_question_keeps_its_first_hesitation_count(self, app, anon_client):
        """同一题再交（重选、重传）带了不同的改选次数：只按第一次作答算"""
        for name, first, again, climbs in (('sm2hesfirst0', 0, 3, True), ('sm2hesfirst3', 3, 0, False)):
            learner = _learner(name)
            ok = [{}] * 3
            self._climb(app, anon_client, learner, [(f's-{name}-1', 1, ok), (f's-{name}-2', 1, ok)])
            _wait_until_due(learner, 1)
            self._session(anon_client, learner, f's-{name}-3')
            for q in ('q1', 'q2', 'q3'):
                self._answer(anon_client, learner, f's-{name}-3', q, True, hesitationCount=first)
            for q in ('q1', 'q2', 'q3'):
                self._answer(anon_client, learner, f's-{name}-3', q, True, hesitationCount=again)
            import app_phase as mod
            with app.app_context():
                level = mod.review_state(learner, self.WORD)['consolidation_level']
            assert level == (2 if climbs else 1), name

    def test_old_bad_hesitation_values_count_as_zero(self, app, anon_client, monkeypatch):
        """库里已有的异常改选次数（入库时还没校验）：档位推算和排期都当 0。两道选择题 [3, 0] 平均正好 1.5，
        算犹豫多；第二道改成 -10 或空值也一样（不能把平均拉低，也不能报错）"""
        import app_phase as mod
        learner = _learner('sm2oldhes')
        ok = [{}] * 3
        self._climb(app, anon_client, learner, [('s-oldh-1', 1, ok), ('s-oldh-2', 1, ok)])
        result = self._climb(app, anon_client, learner,
                             [('s-oldh-3', 1, [{'hesitationCount': 3, 'confidenceLevel': 4}, {}])])
        assert result[-1][0] == 1, '(前提) 平均正好 1.5 算犹豫多，停在第 1 档'
        seen = []
        real = mod.spaced_repetition.engine.next_review_from
        monkeypatch.setattr(mod.spaced_repetition.engine, 'next_review_from',
                            lambda *args, **kw: seen.append(args[4]) or real(*args, **kw))
        for stored, bad_confidence in ((-10, 6), (None, 0), (0, 6)):
            seen.clear()
            with app.app_context():
                record = mod.ExerciseRecord.query.filter_by(
                    session_id='s-oldh-3', question_id=self.QUESTION_IDS['q2']).one()
                record.hesitation_count = stored
                # 越界的旧信心也不算进平均（另一道是 4）：都不算会落到默认的 3，截到边界会是 4.5 或 2.5
                record.confidence_level = bad_confidence
                mod.db.session.commit()
                state = mod.review_state(learner, self.WORD)
                session = mod.LearningSession.query.filter_by(session_id='s-oldh-3').one()
                progress = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
                assert mod.schedule_review_from_session(session, progress)
                mod.db.session.rollback()
            assert (state['consolidation_level'], state['struggled']) == (1, True), stored
            # 排期引擎拿到的（质量分用的）平均改选次数也把异常值当 0：(3 + 0) / 2
            assert len(seen) == 1, stored
            assert seen[-1]['hesitation_count'] == 1.5, stored
            assert seen[-1]['confidence'] == 4, stored

    def test_struggle_reaches_the_engine_and_caps_the_interval(self, app, anon_client, monkeypatch):
        """吃力的标记从档位推算一路传到排期引擎：流畅地升到间隔一年的高档后，吃力的一节最多排 180 天"""
        import app_phase as mod
        learner = _learner('sm2cap180')
        fast = [{'responseTimeSeconds': 2}] * 3
        seen = []
        real = mod.spaced_repetition.engine.next_review_from
        monkeypatch.setattr(mod.spaced_repetition.engine, 'next_review_from',
                            lambda *args, **kw: seen.append(args[4]) or real(*args, **kw))
        result = self._climb(app, anon_client, learner, [(f's-cap-{i}', 1, fast) for i in range(1, 8)])
        assert result[-1][2] > 364, ('(前提) 流畅地升到一年', result)
        assert seen[-1]['struggled'] is False
        result = self._climb(app, anon_client, learner, [('s-cap-8', 1, [{'responseTimeSeconds': 2, 'hesitationCount': 2}] * 3)])
        assert seen[-1]['struggled'] is True
        assert 179 < result[-1][2] <= 180.01, result

    def test_bad_answer_fields_are_stored_as_missing(self, app, anon_client):
        """作答里的用时、信心、改选次数在入库时就校验：布尔、字符串、数组、越界的存成没报（改选次数存 0、
        大数按上限），整条作答照样存上，不报错"""
        import app_phase as mod
        learner = _learner('sm2badfields')
        self._session(anon_client, learner, 's-badf-1')
        cases = [  # (用时, 信心, 改选) → 存下的 (用时, 信心, 改选)
            (True, True, True, (None, None, 0)),
            ('2', 'x', '3', (None, None, 0)),
            ([1], 0, -1, (None, None, 0)),
            (7.5, 4.0, 1e30, (7.5, 4, 1000)),
            (-3, 6, 10 ** 30, (None, None, 1000)),
            (None, None, None, (None, None, 0)),
            (10 ** 400, 4.9, 2.9, (None, 4, 2)),   # 大到转不成浮点数的整数当没报；信心、改选取整（不是四舍五入）
            (3, 2.9, 1001, (3, 2, 1000)),
            (10 ** 30, 5, 0, (1e30, 5, 0)),   # 超出整数列范围但转得成浮点数的用时：按浮点数存，不让作答存不上
        ]
        for index, (seconds, confidence, hesitation, _) in enumerate(cases):
            self._answer(anon_client, learner, 's-badf-1', f'q{index}', True, responseTimeSeconds=seconds,
                         confidenceLevel=confidence, hesitationCount=hesitation)
        with app.app_context():
            stored = {r.question_id: (r.response_time_seconds, r.confidence_level, r.hesitation_count)
                      for r in mod.ExerciseRecord.query.filter_by(session_id='s-badf-1')}
        assert [stored[self.QUESTION_IDS[f'q{i}']] for i in range(len(cases))] == [c[-1] for c in cases]
        # JSON 送不来的 NaN、无穷：校验函数本身也不收
        assert type(mod.finite_number(3)) is float and type(mod.finite_number(10 ** 30)) is float
        assert mod.finite_number(10 ** 400) is None
        for value in (float('nan'), float('inf'), float('-inf')):
            assert mod.finite_number(value) is None and mod.seconds_value(value) is None
            assert mod.hesitation_value(value) == 0 and mod.confidence_value(value) is None

    def test_review_state_is_the_same_with_the_request_prefetch(self, app, anon_client):
        """到期列表一次查齐的数据（含改选次数）推出的状态，与逐词查询的完全相同"""
        import app_phase as mod
        learner = _learner('sm2prefetch')
        ok, unsure = [{}] * 3, [{'hesitationCount': 3}] * 3
        # 最后一节是补传的（带 sentAt，一小时前答的）：查齐的数据里也要有作答时间
        late = [{'hesitationCount': 3, **_sent(hours_ago=1)}] * 3
        self._climb(app, anon_client, learner, [('s-pre-1', 1, ok), ('s-pre-2', 1, unsure),
                                                ('s-pre-3', 1, [{'correct': False}] * 3), ('s-pre-4', 1, late)])
        with app.app_context():
            single = mod.review_state(learner, self.WORD)
        with app.test_request_context():
            mod.prefetch_review_inputs(learner, [self.WORD])
            batched = mod.review_state(learner, self.WORD)
        assert batched == single and single['relearning'] and single['struggled']

    def test_old_negative_times_in_the_database_count_as_missing(self, app, anon_client):
        """以前存进库里的负用时（入库时还没钳）：排期时也当作没报，不当 0"""
        import app_phase as mod
        from datetime import datetime
        left = {}
        for name, stored in (('sm2oldneg', -1000.0), ('sm2oldnone', None)):
            learner = _learner(name)
            self._session(anon_client, learner, f's-{name}-1')
            for q in ('q1', 'q2', 'q3'):
                self._answer(anon_client, learner, f's-{name}-1', q, True)
            _wait_until_due(learner, 1)
            self._session(anon_client, learner, f's-{name}-2')
            for q in ('q1', 'q2', 'q3'):
                self._answer(anon_client, learner, f's-{name}-2', q, True, responseTimeSeconds=12)
            with app.app_context():
                record = mod.ExerciseRecord.query.filter_by(
                    session_id=f's-{name}-2', question_id=self.QUESTION_IDS['q3']).one()
                record.response_time_seconds = stored
                mod.db.session.flush()
                session = mod.LearningSession.query.filter_by(session_id=f's-{name}-2').one()
                progress = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
                assert mod.schedule_review_from_session(session, progress)
                left[name] = (progress.next_review_suggested - datetime.utcnow()).total_seconds()
                mod.db.session.rollback()
        assert abs(left['sm2oldneg'] - left['sm2oldnone']) < 60, left

    def test_same_day_extra_practice_does_not_climb(self, app, anon_client):
        """巩固期同一天又练一遍并通过：不升档、日程不动；隔一天再通过才升"""
        import app_phase as mod
        learner = _learner('sm2sameday')
        self._session(anon_client, learner, 's-same-1')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-same-1', q, True)
        before = self._progress(app, learner)
        self._session(anon_client, learner, 's-same-2')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-same-2', q, True)
        with app.app_context():
            assert mod.review_state(learner, self.WORD)['consolidation_level'] == 0
        assert self._progress(app, learner)['next'] == before['next']
        _wait_until_due(learner, 1)
        self._session(anon_client, learner, 's-same-3')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-same-3', q, True)
        with app.app_context():
            assert mod.review_state(learner, self.WORD)['consolidation_level'] == 1
        assert self._progress(app, learner)['next'] > before['next']

    def test_same_day_extra_practice_ends_where_it_started_whatever_the_order(self, app, anon_client):
        """同一天加练 4 对 1 错：中途暂时没通过时排过明天，最后通过了就恢复加练前的日程，不看错的是哪道"""
        import app_phase as mod
        for name, order in (('sm2wrongfirst', [False, True, True, True, True]),
                            ('sm2wronglast', [True, True, True, True, False])):
            learner = _learner(name)
            self._session(anon_client, learner, f's-{name}-1')
            for q in ('q1', 'q2', 'q3'):
                self._answer(anon_client, learner, f's-{name}-1', q, True)
            before = self._progress(app, learner)
            self._session(anon_client, learner, f's-{name}-2')
            for q, ok in zip(('q1', 'q2', 'q3', 'q4', 'q5'), order):
                self._answer(anon_client, learner, f's-{name}-2', q, ok)
            after = self._progress(app, learner)
            assert (after['next'], after['count']) == (before['next'], before['count']), name
            with app.app_context():
                assert mod.review_state(learner, self.WORD)['consolidation_level'] == 0

    @pytest.mark.parametrize('ahead, first, second, after_pair', [
        # 快照第一次记下时就重叠：第二道读会话时第一道还没提交，快照还是空的
        ((), 'q1', 'q2', ('q3', 'q4', 'q5')),
        # 快照早已记下（前两道），第三、四道重叠：先到的 2/3 没通过
        (('q1', 'q2'), 'q3', 'q4', ('q5',)),
    ], ids=['at-the-first-answer', 'later'])
    def test_overlapping_answers_still_restore_the_schedule(self, app, monkeypatch, ahead, first, second, after_pair):
        """同一节两道题的提交重叠（先到的答错、排了明天；后到的答对）：后到的请求读会话时先到的还没提交。
        日程由拿到写锁时的全部作答推出，不受先到的那道临时排的明天影响；4/5 通过、不升档，回到加练前的日程"""
        import threading
        import app_phase as mod
        learner = _learner(f'sm2overlap{first}')
        client = app.test_client()
        session_id = f's-ovl-{first}-2'
        self._session(client, learner, f's-ovl-{first}-1')
        for q in ('q1', 'q2', 'q3'):
            self._answer(client, learner, f's-ovl-{first}-1', q, True)
        before = self._progress(app, learner)
        # 同一天加练（通过、不升档，日程不动）
        self._session(client, learner, session_id)
        for q in ahead:
            self._answer(client, learner, session_id, q, True)

        from concurrent.futures import ThreadPoolExecutor
        attempts_before = self._progress(app, learner)['attempts']
        original_schedule = mod.schedule_review_from_session
        original_grade = mod.grade_exercise_answer
        fourth_inside = threading.Event()  # 先到的那道拿到了写锁、正在排期
        fifth_read = threading.Event()  # 后到的那道已经读了会话（判分在读会话之后、写作答之前）
        raced = []  # 先到的等没等到后到的读会话：在这里断言会被作答接口的 except Exception 吞掉，交给主线程查
        middle = []  # 先到的排完的中间状态：确实排了明天、次数加一，后面才有东西要撤回

        def held_schedule(session, progress):
            if fourth_inside.is_set():
                return original_schedule(session, progress)
            fourth_inside.set()
            # 持着写锁等后到的读完会话，再排明天（没通过）
            raced.append(fifth_read.wait(5))
            changed = original_schedule(session, progress)
            middle.append((changed, progress.next_review_suggested, progress.review_count))
            return changed

        def grade(word_id, question_id, user_answer):
            result = original_grade(word_id, question_id, user_answer)
            if question_id == self.QUESTION_IDS[second]:
                fifth_read.set()
            return result
        monkeypatch.setattr(mod, 'schedule_review_from_session', held_schedule)
        monkeypatch.setattr(mod, 'grade_exercise_answer', grade)

        with ThreadPoolExecutor(max_workers=2) as pool:
            fourth = pool.submit(self._answer, app.test_client(), learner, session_id, first, False)
            assert fourth_inside.wait(5)
            # 后到的（答对）读会话时先到的还没提交
            fifth = pool.submit(self._answer, app.test_client(), learner, session_id, second, True)
            fourth.result(timeout=10)
            fifth.result(timeout=10)
        assert raced == [True], '后到的没在先到的提交前读会话，没测到竞争'
        monkeypatch.undo()
        for q in after_pair:
            self._answer(client, learner, session_id, q, True)
        from datetime import datetime as _dt
        changed, mid_next, mid_count = middle[0]
        assert changed and 0.9 < (mid_next - _dt.utcnow()).total_seconds() / 86400 < 1.1 \
            and mid_count == before['count'] + 1, '(前提) 先到的没通过、排了明天'
        after = self._progress(app, learner)
        assert self._records(app, session_id) == 5 and after['attempts'] == attempts_before + 5 - len(ahead), \
            '(前提) 都存上了'
        assert (after['next'], after['count']) == (before['next'], before['count'])

    def test_extra_practice_does_not_inflate_the_review_count(self, app, anon_client):
        """同一天加练几节（不升档）之后再有效复习一次：复习次数只加一"""
        learner = _learner('sm2countjump')
        self._session(anon_client, learner, 's-cnt-1')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-cnt-1', q, True)
        count = self._progress(app, learner)['count']
        for i in (2, 3, 4):
            self._session(anon_client, learner, f's-cnt-{i}')
            for q in ('q1', 'q2', 'q3'):
                self._answer(anon_client, learner, f's-cnt-{i}', q, True)
        assert self._progress(app, learner)['count'] == count
        _wait_until_due(learner, 1)
        self._session(anon_client, learner, 's-cnt-5')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-cnt-5', q, True)
        assert self._progress(app, learner)['count'] == count + 1

    def test_twenty_hour_gap_boundary(self, app, anon_client):
        """离上次档位变化不到 20 小时的通过不升档，过了 20 小时的升"""
        import app_phase as mod
        levels = {}
        for name, hours in (('sm2gap1959', 19 + 59 / 60), ('sm2gap2001', 20 + 1 / 60)):
            learner = _learner(name)
            self._session(anon_client, learner, f's-{name}-1')
            for q in ('q1', 'q2', 'q3'):
                self._answer(anon_client, learner, f's-{name}-1', q, True)
            _wait_until_due(learner, hours / 24)
            self._session(anon_client, learner, f's-{name}-2')
            for q in ('q1', 'q2', 'q3'):
                self._answer(anon_client, learner, f's-{name}-2', q, True)
            with app.app_context():
                levels[name] = mod.review_state(learner, self.WORD)['consolidation_level']
        assert levels == {'sm2gap1959': 0, 'sm2gap2001': 1}

    def test_resubmitted_answer_does_not_move_the_review_clock(self, app, anon_client):
        """同一题再交（照写、重选）不重排日程；推算到期也按第一次作答的时间，两边一致"""
        import app_phase as mod
        from datetime import timedelta
        from sqlalchemy import text
        learner = _learner('sm2resubmit')
        self._session(anon_client, learner, 's-resub-1')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-resub-1', q, True)
        self._answer(anon_client, learner, 's-resub-1', 'q3', True)
        with app.app_context():
            ids = [r.id for r in mod.ExerciseRecord.query.filter_by(session_id='s-resub-1')
                   .order_by(mod.ExerciseRecord.id)]
            first_q3, replay = ids[2], ids[3]
            # 再交发生在 10 分钟以后
            mod.db.session.execute(text('UPDATE exercise_record SET created_at = :t WHERE id = :i'), {
                't': mod.db.session.get(mod.ExerciseRecord, first_q3).created_at + timedelta(minutes=10),
                'i': replay})
            mod.db.session.commit()
            state = mod.review_state(learner, self.WORD)
            assert state['last_change_at'] == mod.db.session.get(mod.ExerciseRecord, first_q3).created_at

    def test_slow_hesitant_pass_is_not_sent_back_to_tomorrow(self, app, anon_client):
        """巩固期整节都答对，只是每题慢、犹豫：照样往后排，不能当成没通过排到明天"""
        learner = _learner('sm2slowpass')
        self._session(anon_client, learner, 's-slow-1')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-slow-1', q, True)
        _wait_until_due(learner, 1)
        self._session(anon_client, learner, 's-slow-2')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-slow-2', q, True,
                         responseTimeSeconds=25, hesitationCount=3, confidenceLevel=2)
        assert self._progress(app, learner)['days'] > 2

    def test_negative_response_time_counts_as_missing(self, app, anon_client):
        """设备时钟往回调过会报出负用时：当作没报，不能把整节的平均用时拉低、拿到「答得快」的加分"""
        days = {}
        # 前两题 12 秒：当作没报时平均 12 秒（超过 10 秒，间隔打 0.8 折）；当成 0 秒就成了平均 8 秒、不打折
        for name, odd in (('sm2negtime', -1000), ('sm2notime', None), ('sm2zerotime', 0)):
            learner = _learner(name)
            self._session(anon_client, learner, f's-{name}-1')
            for q in ('q1', 'q2', 'q3'):
                self._answer(anon_client, learner, f's-{name}-1', q, True)
            _wait_until_due(learner, 1)
            self._session(anon_client, learner, f's-{name}-2')
            for q, seconds in (('q1', 12), ('q2', 12), ('q3', odd)):
                self._answer(anon_client, learner, f's-{name}-2', q, True, responseTimeSeconds=seconds)
            days[name] = self._progress(app, learner)['days']
        assert abs(days['sm2negtime'] - days['sm2notime']) < 0.01, days
        assert days['sm2zerotime'] > days['sm2notime'] + 0.5, '(对照) 真的 0 秒会排得更远，说明上面不是当 0 算的'
        import app_phase as mod
        with app.app_context():
            stored = [r.response_time_seconds for r in
                      mod.ExerciseRecord.query.filter_by(session_id='s-sm2negtime-2').order_by(mod.ExerciseRecord.id)]
        assert stored == [12, 12, None], '负用时存成没报'

    def test_replay_changes_neither_progress_nor_schedule(self, app, anon_client):
        learner = _learner('sm2replay')
        self._session(anon_client, learner, 's-replay-1')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-replay-1', q, True)
        # 4 对 1 错 = 80%，算通过
        _wait_until_due(learner, 1)
        self._session(anon_client, learner, 's-replay-2')
        for q, ok in (('q1', True), ('q2', True), ('q3', True), ('q4', True), ('q5', False)):
            self._answer(anon_client, learner, 's-replay-2', q, ok)
        before = self._progress(app, learner)
        assert before['days'] > 2

        self._answer(anon_client, learner, 's-replay-2', 'q5', False)
        assert _stored(self._progress(app, learner)) == _stored(before), '重放的作答不能改累计正确率与日程'
        assert self._records(app, 's-replay-2') == 6, '原始作答照常保留'

    def test_mastery_follows_recent_answers(self, app, anon_client):
        """掌握度看最近 10 题：早期全错、后来连对 10 题就是 100%，不是累计的 50%"""
        learner = _learner('mastrecent')
        self._session(anon_client, learner, 's-mast-1')
        for i in range(10):
            self._answer(anon_client, learner, 's-mast-1', f'q{i}', False)
        assert self._progress(app, learner)['mastery'] == 0

        self._session(anon_client, learner, 's-mast-2')
        for i in range(5):
            self._answer(anon_client, learner, 's-mast-2', f'q{i}', True)
        assert self._progress(app, learner)['mastery'] == 0.5, '最近 10 题：5 对 5 错'
        # 重放的错题不挤掉一道对题
        self._answer(anon_client, learner, 's-mast-2', 'q4', False)
        assert self._progress(app, learner)['mastery'] == 0.5
        for i in range(5, 10):
            self._answer(anon_client, learner, 's-mast-2', f'q{i}', True)
        progress = self._progress(app, learner)
        assert progress['mastery'] == 1.0
        assert (progress['attempts'], progress['correct']) == (20, 10), '累计数照常累加'

    def test_late_wrong_answer_to_an_older_session_moves_the_word_back(self, app, anon_client):
        """旧会话补交的错题（一天多以前答的）让第一次释义练习变成答错：词回到学习期（复习 6 次），
        之后那节按学习期算一次复习，日程跟着推算排（以前遇到更新的会话就不重排，留着巩固期的长间隔）"""
        import app_phase as mod
        learner = _learner('sm2older')
        self._session(anon_client, learner, 's-older-1')
        self._answer(anon_client, learner, 's-older-1', 'q1', True)
        _wait_until_due(learner, 1)
        self._session(anon_client, learner, 's-older-2')
        self._answer(anon_client, learner, 's-older-2', 'q1', True)
        before = self._progress(app, learner)
        assert before['count'] == 2 and before['days'] > 3, '(前提) 巩固期，排到几天以后'

        self._answer(anon_client, learner, 's-older-1', 'q2', False, **_sent(hours_ago=30))
        with app.app_context():
            state = mod.review_state(learner, self.WORD)
        assert not state['completed'] and state['remaining'] == {'definition': 5}, '回到学习期，第二节算一次复习'
        after = self._progress(app, learner)
        assert after['count'] == 2
        assert 1.99 <= after['days'] <= 2.01, '按学习期第二次复习的间隔（2 天）排'

    def _high_level(self, app, client, learner, prefix):
        """流畅地升到较高的档位（排到几个月后），再过两天（作答和日程一起挪）"""
        ok = [{}] * 3
        result = self._climb(app, client, learner, [(f'{prefix}-{i}', 1, ok) for i in range(1, 6)])
        assert result[-1][0] >= 3 and result[-1][2] > 60, ('(前提) 升到高档', result)
        _wait_until_due(learner, 2)
        return self._progress(app, learner)

    @pytest.mark.parametrize('hours_ago, relearning, days', [
        # A 和 B 隔了一天：A 没通过回底，B 通过、进重学台阶，排 B + 3 天
        (24, True, 3.0),
        # A 两小时前：B 离 A 不到 20 小时，通过也不算数，按 A 没通过排 A + 1 天
        (2, False, 1 - 2 / 24),
    ], ids=['a-day-apart', 'two-hours-apart'])
    def test_late_failed_session_from_another_device(self, app, anon_client, hours_ago, relearning, days):
        """Codex 上一批复核一的 P0：A 节（另一台设备、更早答的，没通过）晚到，B 节（现在，通过）先到、升了档。
        按作答时间 A 在 B 前：日程跟推算走，不留着 B 当作升档排的几个月后"""
        import app_phase as mod
        learner = _learner(f'latedevice{hours_ago}')
        self._high_level(app, anon_client, learner, f's-ld{hours_ago}')
        self._session(anon_client, learner, f's-ld{hours_ago}-a')
        self._session(anon_client, learner, f's-ld{hours_ago}-b')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, f's-ld{hours_ago}-b', q, True, **_sent())
        assert self._progress(app, learner)['days'] > 60, '(前提) B 先到：升档，排到几个月后'
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, f's-ld{hours_ago}-a', q, False, **_sent(hours_ago=hours_ago))
        with app.app_context():
            state = mod.review_state(learner, self.WORD)
        assert state['relearning'] is relearning and state['consolidation_level'] == 0
        assert abs(self._progress(app, learner)['days'] - days) < 0.01

    def test_late_session_arriving_while_the_current_one_is_in_progress(self, app, anon_client):
        """两家方案审查的 P0：L 节第一题答错（暂时没通过，排明天），这时 A 节（一小时前答的，没通过）补到，
        L 之后四题全对、4/5 通过，但离 A 不到 20 小时不算数：按 A 没通过排 A + 1 天，不恢复成几个月后"""
        import app_phase as mod
        learner = _learner('latemidsession')
        self._high_level(app, anon_client, learner, 's-lm')
        self._session(anon_client, learner, 's-lm-a')
        self._session(anon_client, learner, 's-lm-l')
        self._answer(anon_client, learner, 's-lm-l', 'q1', False, **_sent())
        assert abs(self._progress(app, learner)['days'] - 1) < 0.01, '(前提) L 第一题错：暂时没通过，排明天'
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-lm-a', q, False, **_sent(hours_ago=1))
        for q in ('q2', 'q3', 'q4', 'q5'):
            self._answer(anon_client, learner, 's-lm-l', q, True, **_sent())
        with app.app_context():
            state = mod.review_state(learner, self.WORD)
            a = mod.LearningSession.query.filter_by(session_id='s-lm-a').one().id
        assert state['last_change_session'] == a and not state['relearning']
        assert abs(self._progress(app, learner)['days'] - (1 - 1 / 24)) < 0.01

    def test_same_answers_in_any_arrival_order_end_in_the_same_schedule(self, app, anon_client):
        """同一组作答（3 天前通过达标、2 天前没通过、1 天前通过），按三种顺序到（会话也按到的顺序建，编号不同）：
        推算和日程都一样。补传时才建的会话编号靠后、作答更早，排在前面"""
        import app_phase as mod
        history = {'s1': (72, True), 's2': (48, False), 's3': (24, True)}
        outcomes = []
        for n, order in enumerate((('s1', 's2', 's3'), ('s3', 's1', 's2'), ('s2', 's3', 's1'))):
            learner = _learner(f'arrivalorder{n}')
            for name in order:
                hours_ago, correct = history[name]
                self._session(anon_client, learner, f's-ao{n}-{name}')
                for q in ('q1', 'q2', 'q3'):
                    self._answer(anon_client, learner, f's-ao{n}-{name}', q, correct, **_sent(hours_ago=hours_ago))
            with app.app_context():
                state = mod.review_state(learner, self.WORD)
            progress = self._progress(app, learner)
            outcomes.append((state['consolidation_level'], state['relearning'], progress['count'],
                             round(progress['days'], 2)))
        assert outcomes == [(0, True, 3, 2.0)] * 3, outcomes

    def test_recompute_script_lists_without_writing_and_applies_only_stale_rows(self, app, anon_client, tmp_path):
        """scripts/recompute_schedules.py：只列出时目标库一个字节都不变（导入 app_phase 的迁移只在临时副本上做）；
        --apply 把和历史不一致的日程改回来，一致的行不动；有作答没有进度行的列出来；
        拷贝之后这个词又进了作答（写回前一刻），那一行跳过、不拿旧历史算的结果盖掉"""
        import hashlib
        import os
        import sqlite3
        import subprocess
        import sys
        import app_phase as mod
        from pathlib import Path
        stale, fine, racing, orphan = (_learner(n) for n in ('rsstale', 'rsfine', 'rsracing', 'rsorphan'))
        for learner in (stale, fine, racing, orphan):
            self._session(anon_client, learner, f's-{learner}')
            self._answer(anon_client, learner, f's-{learner}', 'q1', True)
        target = tmp_path / 'target.db'
        with sqlite3.connect(mod._db_path) as src, sqlite3.connect(target) as dst:
            src.backup(dst)
        # 线上库是部署时已经被这一版代码迁移过的（后端启动时）：先照样迁移一次，素材就和脚本所在的代码一致了
        deployed = subprocess.run([sys.executable, '-c', 'import app_phase'], cwd=str(Path(mod.__file__).resolve().parent),
                                  env={**os.environ, 'WORDS_DB_PATH': str(target)}, capture_output=True, text=True,
                                  timeout=300)
        assert deployed.returncode == 0, deployed.stderr[-2000:]
        with sqlite3.connect(target) as conn:
            conn.executemany("UPDATE user_progress SET next_review_suggested = '2030-01-01 00:00:00.000000' "
                             "WHERE user_id = ?", [(stale,), (racing,)])
            conn.execute("DELETE FROM user_progress WHERE user_id = ?", (orphan,))
        row = lambda learner: sqlite3.connect(target).execute(
            "SELECT next_review_suggested, updated_at, review_count, consecutive_correct, consecutive_incorrect "
            "FROM user_progress WHERE user_id = ?", (learner,)).fetchone()
        digest = lambda: hashlib.sha256(target.read_bytes()).hexdigest()
        run = self._recompute_runner(mod, target)

        late_answer = ("INSERT INTO exercise_record (session_id, question_id, question_type, is_correct, "
                       "question_start_time, created_at) VALUES ('s-' || ?, 'late', 'definition', 0, "
                       "'2026-12-20 00:00:00', '2026-12-20 00:00:00')")
        before, fine_before = digest(), row(fine)
        listed = run()
        assert stale in listed and racing in listed and fine not in listed and digest() == before, '只列出：目标库不变'
        assert f'有作答、没有进度行：{orphan}' in listed
        applied = run('--apply', race=(late_answer, (racing,)))
        # 测试库里还有别的测试留下的学习者（直接改过作答时间），也会被改；这里只看这四个人
        assert '已写入' in applied and '跳过' in applied and racing in applied.split('跳过', 1)[1], applied
        assert not row(stale)[0].startswith('2030'), '改回按历史排的日程'
        assert row(racing)[0].startswith('2030'), '拷贝之后又进了作答：不写'
        assert row(fine) == fine_before, '本来一致的行不动（日程、次数、连对连错、更新时间）'
        assert row(orphan) is None, '没有进度行的不建'
        again = run()
        assert stale not in again and fine not in again

    def _recompute_runner(self, mod, target):
        """在子进程里跑 scripts/recompute_schedules.py。race=(sql, 参数)：写回前一刻（拿写锁的那个连接打开时）
        先在原库执行它，模拟拷贝之后原库又被改了"""
        import subprocess
        import sys
        from pathlib import Path
        script = Path(mod.__file__).resolve().parent / 'scripts' / 'recompute_schedules.py'

        def run(*extra, race=None, code=0):
            harness = (
                "import importlib.util, sqlite3, sys\n"
                f"script, target, race = {str(script)!r}, {str(target)!r}, {race!r}\n"
                "spec = importlib.util.spec_from_file_location('rs', script)\n"
                "rs = importlib.util.module_from_spec(spec); spec.loader.exec_module(rs)\n"
                "real = sqlite3.connect\n"
                "def connect(path, *a, **kw):\n"
                "    if race and kw.get('timeout') == 30 and str(path) == target:\n"
                "        c = real(target); c.execute(*race); c.commit(); c.close()\n"
                "    return real(path, *a, **kw)\n"
                "sqlite3.connect = connect\n"
                "sys.exit(rs.main(sys.argv[1:]))\n")
            result = subprocess.run([sys.executable, '-c', harness, '--db', str(target), *extra],
                                    capture_output=True, text=True, timeout=300)
            assert result.returncode == code, (result.returncode, result.stderr[-2000:])
            return result.stdout + result.stderr
        return run

    def test_recompute_script_skips_changed_answers_and_aborts_on_changed_materials(self, app, anon_client, tmp_path):
        """Codex 复核三 P0-2：拷贝之后原库的素材变了（同步了题库），整批不写、退出码 3；
        已有的作答被原地改过（对错），那一行跳过。--ap 之类的缩写不算 --apply"""
        import hashlib
        import os
        import sqlite3
        import subprocess
        import sys
        import app_phase as mod
        from pathlib import Path
        edited = _learner('rsedited')
        self._session(anon_client, edited, f's-{edited}')
        self._answer(anon_client, edited, f's-{edited}', 'q1', True)
        target = tmp_path / 'target.db'
        with sqlite3.connect(mod._db_path) as src, sqlite3.connect(target) as dst:
            src.backup(dst)
        deployed = subprocess.run([sys.executable, '-c', 'import app_phase'], cwd=str(Path(mod.__file__).resolve().parent),
                                  env={**os.environ, 'WORDS_DB_PATH': str(target)}, capture_output=True, text=True,
                                  timeout=300)
        assert deployed.returncode == 0, deployed.stderr[-2000:]
        with sqlite3.connect(target) as conn:
            conn.execute("UPDATE user_progress SET next_review_suggested = '2030-01-01 00:00:00.000000' "
                         "WHERE user_id = ?", (edited,))
        progress = lambda: sqlite3.connect(target).execute("SELECT * FROM user_progress ORDER BY id").fetchall()
        digest = lambda: hashlib.sha256(target.read_bytes()).hexdigest()
        run = self._recompute_runner(mod, target)

        before = digest()
        out = run('--ap', code=2)
        assert digest() == before and '--ap' in out, '缩写不算 --apply'

        rows = progress()
        out = run('--apply', race=("UPDATE exercise_item SET stem = stem || ' (改)' WHERE word_id = ?", (self.WORD,)),
                  code=3)
        assert '素材变了' in out and progress() == rows, '素材变了：一行都不写'

        out = run('--apply', race=("UPDATE exercise_record SET is_correct = 0 WHERE session_id = ?", (f's-{edited}',)))
        assert edited in out.split('跳过', 1)[1], out
        assert sqlite3.connect(target).execute("SELECT next_review_suggested FROM user_progress WHERE user_id = ?",
                                               (edited,)).fetchone()[0].startswith('2030'), '作答被改过：不写'
        # 作答历史没变、进度行在拷贝之后被改过（后端排到现在等）：条件写回一行都没改到，也跳过
        with sqlite3.connect(target) as conn:
            conn.execute("UPDATE exercise_record SET is_correct = 1 WHERE session_id = ?", (f's-{edited}',))
        out = run('--apply', race=("UPDATE user_progress SET updated_at = '2031-01-01 00:00:00.000000' "
                                   "WHERE user_id = ?", (edited,)))
        assert edited in out.split('跳过', 1)[1], out
        assert sqlite3.connect(target).execute("SELECT next_review_suggested FROM user_progress WHERE user_id = ?",
                                               (edited,)).fetchone()[0].startswith('2030'), '进度行改过：不写'

    def test_recompute_history_fingerprint_covers_every_field_it_uses(self, tmp_path):
        """重算脚本的历史指纹：推算用到的每个作答字段、会话的档位和主人，改了任何一个都变"""
        import importlib.util
        import sqlite3
        import app_phase as mod
        from pathlib import Path
        spec = importlib.util.spec_from_file_location(
            'recompute_schedules_fp', Path(mod.__file__).resolve().parent / 'scripts' / 'recompute_schedules.py')
        rs = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(rs)
        conn = sqlite3.connect(tmp_path / 'fp.db')
        conn.execute("CREATE TABLE learning_session (id INTEGER PRIMARY KEY, session_id TEXT, user_id TEXT, "
                     "word_id INTEGER, initial_level TEXT, round_started_at TEXT, unjudged TEXT)")
        conn.execute("CREATE TABLE exercise_record (id INTEGER PRIMARY KEY, session_id TEXT, question_id TEXT, "
                     "question_type TEXT, is_correct INTEGER, answered_at TEXT, created_at TEXT, hesitation_count INTEGER, "
                     "response_time_seconds REAL, confidence_level INTEGER, feedback_shown INTEGER, tz_offset INTEGER)")
        conn.execute("INSERT INTO learning_session VALUES (1, 's1', 'u', 7, 'C', NULL, NULL)")
        conn.execute("INSERT INTO exercise_record VALUES (1, 's1', 'q1', 'definition', 1, '2026-12-20 10:00:00.000000', "
                     "'2026-12-20 10:00:05.000000', 0, 4.5, 5, 0, -480)")
        base = rs.history_fingerprint(conn, 'u', 7)
        for table, column, value in (
                ('exercise_record', 'question_id', 'q2'), ('exercise_record', 'question_type', 'collocation'),
                ('exercise_record', 'is_correct', 0), ('exercise_record', 'answered_at', '2026-12-19 10:00:00.000000'),
                ('exercise_record', 'created_at', '2026-12-19 10:00:05.000000'),
                ('exercise_record', 'hesitation_count', 2), ('exercise_record', 'response_time_seconds', 9.0),
                ('exercise_record', 'confidence_level', 2), ('exercise_record', 'tz_offset', 300),
                ('learning_session', 'initial_level', 'A'), ('learning_session', 'round_started_at', '2026-12-20 09:00:00.000000'),
                ('learning_session', 'unjudged', '{"authored-4": "fill_word"}')):
            original = conn.execute(f"SELECT {column} FROM {table} WHERE id = 1").fetchone()[0]
            conn.execute(f"UPDATE {table} SET {column} = ? WHERE id = 1", (value,))
            assert rs.history_fingerprint(conn, 'u', 7) != base, column
            conn.execute(f"UPDATE {table} SET {column} = ? WHERE id = 1", (original,))
        conn.execute("UPDATE exercise_record SET feedback_shown = 1 WHERE id = 1")
        assert rs.history_fingerprint(conn, 'u', 7) == base, '推算用不到的列改了不算'
        conn.execute("UPDATE learning_session SET user_id = 'v' WHERE id = 1")
        assert rs.history_fingerprint(conn, 'u', 7) != base, '会话换了主人'
        conn.close()

    def test_recompute_mastery_holds_the_write_lock_while_computing(self, app, anon_client, tmp_path):
        """scripts/recompute_mastery.py --apply：算的时候已经拿着写锁，后端（别的连接）这时写不进来，
        不会出现「算好的旧值盖掉后端刚写的掌握度」"""
        import importlib.util
        import sqlite3
        import app_phase as mod
        from pathlib import Path
        learner = _learner('masterylock')
        self._session(anon_client, learner, 's-ml')
        self._answer(anon_client, learner, 's-ml', 'q1', True)
        target = tmp_path / 'mastery.db'
        with sqlite3.connect(mod._db_path) as src, sqlite3.connect(target) as dst:
            src.backup(dst)
        with sqlite3.connect(target) as conn:
            conn.execute("UPDATE user_progress SET mastery_level = 0.25 WHERE user_id = ?", (learner,))
        spec = importlib.util.spec_from_file_location(
            'recompute_mastery_lock', Path(mod.__file__).resolve().parent / 'scripts' / 'recompute_mastery.py')
        rm = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(rm)
        probes = []
        real_connect = sqlite3.connect

        class Probing(sqlite3.Connection):
            def execute(self, sql, *args):
                if sql == rm.RECENT_SQL and not probes:
                    other = real_connect(target, timeout=0)
                    try:
                        other.execute("UPDATE user_progress SET mastery_level = 0.5 WHERE user_id = ?", (learner,))
                        other.commit()
                        probes.append('wrote')
                    except sqlite3.OperationalError as e:
                        probes.append(str(e))
                    finally:
                        other.close()
                return super().execute(sql, *args)
        rm.sqlite3 = type('sqlite3_shim', (), {'connect': staticmethod(
            lambda *a, **kw: real_connect(*a, factory=Probing, **kw))})
        rm.main(['--db', str(target), '--apply'])
        assert probes and 'locked' in probes[0], probes
        assert real_connect(target).execute("SELECT mastery_level FROM user_progress WHERE user_id = ?",
                                            (learner,)).fetchone()[0] == 1.0

    def test_arrival_order_inside_a_session_does_not_change_the_engine_inputs(self, app, anon_client):
        """Codex 复核一 P0-3：第二节真正的作答顺序是一错四对（一节 0.8，吃力通过、停在第 0 档）。错题先到、最后到
        两种到达顺序，掌握度（最近 10 题 9 对）、连对（按作答时间是最后四题，4 次）一样，日程也一样，
        都等于用这组输入直接调引擎算出的（不经过推算，单独核对）"""
        import app_phase as mod
        outcomes = []
        for n, wrong_last in enumerate((False, True)):
            learner = _learner(f'insideorder{n}')
            self._session(anon_client, learner, f's-io{n}-1')
            for q in ('q1', 'q2', 'q3', 'q4', 'q5'):
                self._answer(anon_client, learner, f's-io{n}-1', q, True, **_sent(hours_ago=26))
            self._session(anon_client, learner, f's-io{n}-2')
            # (题, 对错, 几分钟前答的)：真正的顺序是 q1 错（10 分钟前），q2–q5 对（9 到 6 分钟前）
            answers = [('q1', False, 10), ('q2', True, 9), ('q3', True, 8), ('q4', True, 7), ('q5', True, 6)]
            for q, ok, minutes in (answers[1:] + answers[:1]) if wrong_last else answers:
                self._answer(anon_client, learner, f's-io{n}-2', q, ok, **_sent(hours_ago=minutes / 60))
            with app.app_context():
                state = mod.review_state(learner, self.WORD)
                session = mod.LearningSession.query.filter_by(session_id=f's-io{n}-2').one()
                last = max(r.answered_at for r in mod.ExerciseRecord.query.filter_by(session_id=session.session_id))
                stored = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one().next_review_suggested
                expected = mod.spaced_repetition.engine.next_review_from(
                    0.9, 2, 4, 0, {'is_correct': True, 'response_time': 5.0, 'confidence': 3.0, 'hesitation_count': 0.0,
                                   'struggled': True}, base_time=last)
            assert (state['last_change_session'], state['consolidation_level'], state['struggled']) == \
                (session.id, 0, True), '(前提) 第二节吃力通过、停在第 0 档'
            inputs = state['engine_inputs']
            assert (inputs['mastery_level'], inputs['consecutive_correct'], inputs['consecutive_incorrect']) == \
                (0.9, 4, 0)
            assert stored == expected
            outcomes.append(round(self._progress(app, learner)['days'], 3))
        assert outcomes[0] == outcomes[1]

    def test_progress_row_race_only_undoes_its_own_insert(self, app, anon_client, monkeypatch):
        """建进度行时撞上唯一约束（别的请求刚建好）：只撤销这一行（保存点），同一事务里先写的作答还在，
        返回已有的那一行。以前整个事务回滚，作答在保存点里时会被一起撤掉"""
        import types
        import app_phase as mod
        from datetime import datetime
        learner = _learner('progressrace')
        self._session(anon_client, learner, 's-pr')
        self._answer(anon_client, learner, 's-pr', 'q1', True)
        with app.app_context():
            existing = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one().id
            mod.db.session.add(mod.ExerciseRecord(session_id='s-pr', question_id='pending', question_type='definition',
                                                  is_correct=True, question_start_time=datetime.utcnow()))
            mod.db.session.flush()
            real = mod.UserProgress.query
            misses = []

            class FirstLookupMisses:
                def filter_by(self, **kwargs):
                    if not misses:
                        misses.append(1)
                        return types.SimpleNamespace(first=lambda: None)
                    return real.filter_by(**kwargs)
            monkeypatch.setattr(mod.UserProgress, 'query', FirstLookupMisses())
            progress = mod.get_or_create_user_progress(learner, self.WORD)
            monkeypatch.undo()
            assert progress is not None and progress.id == existing
            assert mod.ExerciseRecord.query.filter_by(session_id='s-pr', question_id='pending').count() == 1
            mod.db.session.rollback()

    def test_answer_in_flight_while_the_guest_is_merged_goes_to_the_new_owner(self, app, anon_client, monkeypatch):
        """作答请求读了会话之后、写作答之前，访客注册、数据并进正式账号（会话改到账号名下）：
        拿到写锁后按会话现在的主人记进度，不在访客名下另起一行（作答已经归了账号）"""
        import sqlite3
        import app_phase as mod
        learner, owner = _learner('mergeinflight'), _learner('mergedaccount')
        self._session(anon_client, learner, 's-mif')
        original_grade = mod.grade_exercise_answer

        def grade(word_id, question_id, user_answer):
            conn = sqlite3.connect(mod._db_path, timeout=5)
            conn.execute("UPDATE learning_session SET user_id = ? WHERE session_id = 's-mif'", (owner,))
            conn.commit()
            conn.close()
            return original_grade(word_id, question_id, user_answer)
        monkeypatch.setattr(mod, 'grade_exercise_answer', grade)
        self._answer(anon_client, learner, 's-mif', 'q1', True)
        with app.app_context():
            rows = {row.user_id: row.total_attempts
                    for row in mod.UserProgress.query.filter(mod.UserProgress.user_id.in_([learner, owner]))}
        assert rows == {owner: 1}

    def test_reschedule_write_failure_only_undoes_the_reschedule(self, app, anon_client, monkeypatch):
        """重排写库时出错（这里让它撞上非空约束）：只撤销重排（它自己的保存点），作答和这次的累加照存，
        日程排到现在，接口照常答成功（不在之后的保存点或提交时才炸、整个请求 500）"""
        import app_phase as mod
        learner = _learner('reschedwritefail')
        self._session(anon_client, learner, 's-rwf')
        self._answer(anon_client, learner, 's-rwf', 'q1', True)
        before = self._progress(app, learner)

        def broken(session, progress):
            progress.user_id = None  # 写库时违反非空约束
            return True
        monkeypatch.setattr(mod, 'schedule_review_from_session', broken)
        self._answer(anon_client, learner, 's-rwf', 'q2', True)
        after = self._progress(app, learner)
        assert self._records(app, 's-rwf') == 2
        assert after['attempts'] == before['attempts'] + 1
        assert before['days'] > 1 and after['days'] <= 0

    def test_failing_recommendation_score_does_not_undo_the_schedule(self, app, anon_client, monkeypatch):
        """推荐效果出错（在自己的保存点里）不撤销这次已经排好的日程：重排在自己的保存点里写进库了"""
        import app_phase as mod
        learner = _learner('scorefails')
        self._session(anon_client, learner, 's-sf')

        def broken(*_args, **_kwargs):
            mod.UserProgress.query.filter_by(user_id=learner).count()  # 先查一次库（自动 flush）再出错
            raise RuntimeError('boom')
        monkeypatch.setattr(mod, 'score_recommendation_from_session', broken)
        self._answer(anon_client, learner, 's-sf', 'q1', True)
        with app.app_context():
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
            assert row.total_attempts == 1
            assert (row.next_review_suggested, row.review_count) == \
                mod.planned_review(mod.review_state(learner, self.WORD), row.next_review_suggested)
        assert self._progress(app, learner)['days'] > 1

    def test_recommendation_written_then_failing_does_not_undo_the_schedule(self, app, anon_client, monkeypatch):
        """用真实的推荐效果函数：它已经把效果分写进库（flush）之后又出错，只撤销它自己的保存点（效果分回到空），
        这次的日程、累加照存，接口照常答成功；下一题它正常算的时候效果分照写"""
        import app_phase as mod
        learner = _learner('scorewritten')
        with app.app_context():
            rec = mod.AdaptiveRecommendation(user_id=learner, recommendation_type='new_word', target_word_id=self.WORD)
            mod.db.session.add(rec)
            mod.db.session.commit()
            rec_id = rec.id
        resp = anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-sw', 'wordId': self.WORD, 'sessionType': 'learning', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00', 'recommendationId': rec_id,
        }, headers=guest_headers(learner))
        assert resp.get_json()['success'] is True
        real = mod.score_recommendation_from_session
        calls = []

        def written_then_broken(session):
            real(session)
            mod.db.session.flush()
            calls.append(mod.db.session.get(mod.AdaptiveRecommendation, rec_id).effectiveness_score)
            raise RuntimeError('boom')
        monkeypatch.setattr(mod, 'score_recommendation_from_session', written_then_broken)
        self._answer(anon_client, learner, 's-sw', 'q1', True)
        assert calls == [1.0], '(前提) 真实函数已经把效果分写进了库'
        with app.app_context():
            assert mod.db.session.get(mod.AdaptiveRecommendation, rec_id).effectiveness_score is None
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
            assert row.total_attempts == 1
            assert (row.next_review_suggested, row.review_count) == \
                mod.planned_review(mod.review_state(learner, self.WORD), row.next_review_suggested)
        assert self._progress(app, learner)['days'] > 1
        monkeypatch.setattr(mod, 'score_recommendation_from_session', real)
        self._answer(anon_client, learner, 's-sw', 'q2', False)
        with app.app_context():
            assert mod.db.session.get(mod.AdaptiveRecommendation, rec_id).effectiveness_score == 0.5

    def test_engine_missing_keeps_a_past_schedule(self, app, anon_client, monkeypatch):
        """引擎没加载时巩固期排到现在，但已经是过去的日程不动（不每交一题往后挪）"""
        import app_phase as mod
        from datetime import datetime, timedelta
        learner = _learner('enginemissing')
        self._session(anon_client, learner, 's-em')
        self._answer(anon_client, learner, 's-em', 'q1', True)
        with app.app_context():
            state = mod.review_state(learner, self.WORD)
        assert state['completed'], '(前提) 巩固期'
        monkeypatch.setattr(mod, 'spaced_repetition', None)
        past, future = datetime.utcnow() - timedelta(days=2), datetime.utcnow() + timedelta(days=9)
        assert mod.planned_review(state, past)[0] == past
        assert abs((mod.planned_review(state, future)[0] - datetime.utcnow()).total_seconds()) < 5

    def test_progress_is_rebuilt_even_when_the_mastery_query_fails(self, app, anon_client, monkeypatch):
        """Codex 复核三 P0-1：掌握度查询（累加里用的 recent_accuracy）一直出错：累加失败，重建不经过它，
        进度行照样建起来、累计数按历史重建（新词、已有进度行两种），日程按历史排；恢复以后接着对"""
        import app_phase as mod
        learner = _learner('masteryqueryfails')

        def broken(*_args, **_kwargs):
            raise RuntimeError('boom')
        monkeypatch.setattr(mod, 'recent_accuracy', broken)
        self._session(anon_client, learner, 's-mqf')
        self._answer(anon_client, learner, 's-mqf', 'q1', False)
        first = self._progress(app, learner)
        assert (first['attempts'], first['correct'], first['mastery']) == (1, 0, 0.0)
        self._answer(anon_client, learner, 's-mqf', 'q2', True)
        second = self._progress(app, learner)
        assert (second['attempts'], second['correct'], second['mastery']) == (2, 1, 0.5)
        with app.app_context():
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
            assert (row.consecutive_correct, row.consecutive_incorrect) == (1, 0)
            assert (row.next_review_suggested, row.review_count) == \
                mod.planned_review(mod.review_state(learner, self.WORD), row.next_review_suggested)
        monkeypatch.undo()
        self._answer(anon_client, learner, 's-mqf', 'q3', True)
        third = self._progress(app, learner)
        assert (third['attempts'], third['correct']) == (3, 2)

    def test_progress_row_exists_even_when_rebuilding_fails_too(self, app, anon_client, monkeypatch):
        """累加和重建都出错：退一步只建进度行，日程照样按历史排（词在到期列表、推荐里看得见）"""
        import app_phase as mod
        learner = _learner('rebuildfailstoo')

        def broken(*_args, **_kwargs):
            raise RuntimeError('boom')
        monkeypatch.setattr(mod, 'accumulate_exercise_into_progress', broken)
        monkeypatch.setattr(mod, 'rebuild_progress_counters', broken)
        self._session(anon_client, learner, 's-rft')
        self._answer(anon_client, learner, 's-rft', 'q1', True)
        assert self._records(app, 's-rft') == 1
        with app.app_context():
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
            assert (row.next_review_suggested, row.review_count) == \
                mod.planned_review(mod.review_state(learner, self.WORD), row.next_review_suggested)

    def test_streaks_follow_answer_time_even_when_rescheduling_fails(self, app, anon_client, monkeypatch):
        """Codex 复核三 P1-4：最近三题全对，补传十天前的一道错题，重排又出错：连对连错照样按作答时间算（3 对），
        不留累加按到达顺序算的「连错 1 次」"""
        import app_phase as mod
        learner = _learner('streaksreschedfail')
        self._session(anon_client, learner, 's-srf-now')
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-srf-now', q, True)

        def broken(*_args, **_kwargs):
            raise RuntimeError('boom')
        monkeypatch.setattr(mod, 'schedule_review_from_session', broken)
        self._session(anon_client, learner, 's-srf-old')
        self._answer(anon_client, learner, 's-srf-old', 'q1', False, **_sent(hours_ago=240))
        with app.app_context():
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
            assert (row.consecutive_correct, row.consecutive_incorrect) == (3, 0)
            assert row.total_attempts == 4
        assert self._progress(app, learner)['days'] <= 0, '日程排到现在'

    def test_same_moment_extra_session_does_not_change_the_engine_inputs(self, app, anon_client):
        """Codex 复核三 P1-2：X 节（算数）最后一题和之后加练的 Y 节（不算数）第一题同一时刻（旧数据秒级截断）：
        Y 的作答不进 X 的引擎输入，日程不变；现在的连对照样算上它"""
        import app_phase as mod
        from datetime import datetime, timedelta
        learner = _learner('samemomentextra')
        moment = datetime.utcnow().replace(microsecond=0) - timedelta(hours=1)

        def add(session_id, question, minutes_before):
            at = moment - timedelta(minutes=minutes_before)
            mod.db.session.add(mod.ExerciseRecord(
                session_id=session_id, question_id=self.QUESTION_IDS[question], question_type='definition',
                is_correct=True, question_start_time=at, created_at=at, answered_at=at))
            mod.db.session.commit()
        self._session(anon_client, learner, 's-sme-x')
        with app.app_context():
            for question, minutes in (('q1', 2), ('q2', 1), ('q3', 0)):
                add('s-sme-x', question, minutes)
            before = mod.review_state(learner, self.WORD)
        self._session(anon_client, learner, 's-sme-y')
        with app.app_context():
            add('s-sme-y', 'q1', 0)
            after = mod.review_state(learner, self.WORD)
            x = mod.LearningSession.query.filter_by(session_id='s-sme-x').one().id
        assert before['last_change_session'] == after['last_change_session'] == x
        assert after['engine_inputs'] == before['engine_inputs']
        assert after['current_streaks'] == (4, 0) and before['current_streaks'] == (3, 0)
        assert mod.planned_review(after, None) == mod.planned_review(before, None)

    def test_average_time_does_not_depend_on_arrival_order(self):
        """Codex 复核三 P1-5：4.1、4.3、0.6 秒按不同顺序相加，普通 sum 的平均值是 2.9999999999999996 或 3.0，
        正好落在引擎「3 秒以内」的阈值两边。按什么顺序到都一样"""
        import itertools
        import app_phase as mod
        averages = {mod.session_exercise_result([('definition', True, s, 3, 0) for s in order])['response_time']
                    for order in itertools.permutations([4.1, 4.3, 0.6])}
        assert averages == {3.0}

    def test_mastery_is_the_last_ten_answers_by_answer_time(self, app, anon_client):
        """最近 10 题按作答时间，不按到达顺序：两小时前的一节（q0、q1 错，其余对）在一小时前那节（q0、q1 对）之后才到。
        按作答时间最近 10 题全对（1.0）；按到达顺序会是 0.8。累加用的查询、重建两处一样
        （推算的引擎输入截至最后一节算数的复习，口径另见 test_same_moment_extra_session_does_not_change_the_engine_inputs）"""
        import app_phase as mod
        from datetime import datetime, timedelta
        learner = _learner('lasttenbytime')
        now = datetime.utcnow()
        self._session(anon_client, learner, 's-lt-old')
        self._session(anon_client, learner, 's-lt-new')
        with app.app_context():
            answers = [('s-lt-new', 'q0', True, 60), ('s-lt-new', 'q1', True, 59)] + \
                [('s-lt-old', f'q{i}', i >= 2, 120 - i) for i in range(10)]
            for session_id, question, ok, minutes in answers:
                at = now - timedelta(minutes=minutes)
                mod.db.session.add(mod.ExerciseRecord(
                    session_id=session_id, question_id=self.QUESTION_IDS[question], question_type='definition',
                    is_correct=ok, question_start_time=at, created_at=at, answered_at=at))
            mod.db.session.commit()
            assert mod.recent_accuracy(learner, self.WORD) == 1.0
            progress = mod.UserProgress(user_id=learner, word_id=self.WORD)
            mod.rebuild_progress_counters(progress)
            assert (progress.mastery_level, progress.total_attempts, progress.correct_attempts) == (1.0, 12, 10)
            mod.db.session.rollback()

    def test_tied_answers_across_the_last_ten_boundary_agree_everywhere(self, app, anon_client):
        """同一时刻的一组作答（两节共 12 题）跨过最近 10 题的分界：累加用的查询、重建、推算的现在连对连错
        都按 (时间, 题号, 记录编号) 截，结果一样"""
        import app_phase as mod
        from datetime import datetime, timedelta
        learner = _learner('tiedlastten')
        moment = datetime.utcnow().replace(microsecond=0) - timedelta(hours=1)
        self._session(anon_client, learner, 's-tlt-a')
        self._session(anon_client, learner, 's-tlt-b')
        with app.app_context():
            answers = [('s-tlt-b', 'q0', False), ('s-tlt-b', 'q1', True)] + \
                [('s-tlt-a', f'q{i}', i % 3 != 0) for i in range(10)]
            for session_id, question, ok in answers:
                mod.db.session.add(mod.ExerciseRecord(
                    session_id=session_id, question_id=self.QUESTION_IDS[question], question_type='definition',
                    is_correct=ok, question_start_time=moment, created_at=moment, answered_at=moment))
            mod.db.session.commit()
            progress = mod.UserProgress(user_id=learner, word_id=self.WORD)
            mod.rebuild_progress_counters(progress)
            assert mod.recent_accuracy(learner, self.WORD) == progress.mastery_level
            assert mod.review_state(learner, self.WORD)['current_streaks'] == \
                (progress.consecutive_correct, progress.consecutive_incorrect)
            mod.db.session.rollback()

    def test_tied_answer_times_order_by_question_not_arrival(self, app, anon_client):
        """作答时间完全相同（旧数据、秒级截断）：掌握度、连对连错按题号排，不按到达顺序。
        两个学习者同一组作答（q1 错、其余对，时间一样），错题先到、最后到，引擎输入相同"""
        import app_phase as mod
        from datetime import datetime, timedelta
        moment = datetime.utcnow() - timedelta(hours=1)
        inputs = []
        for n, wrong_last in enumerate((False, True)):
            learner = _learner(f'tiedtimes{n}')
            self._session(anon_client, learner, f's-tt{n}')
            order = ['q2', 'q3', 'q4', 'q5', 'q1'] if wrong_last else ['q1', 'q2', 'q3', 'q4', 'q5']
            with app.app_context():
                for q in order:
                    mod.db.session.add(mod.ExerciseRecord(
                        session_id=f's-tt{n}', question_id=self.QUESTION_IDS[q], question_type='definition',
                        is_correct=q != 'q1', question_start_time=moment, created_at=moment, answered_at=moment))
                mod.db.session.commit()
                state = mod.review_state(learner, self.WORD)
            inputs.append({k: state['engine_inputs'][k] for k in ('mastery_level', 'consecutive_correct',
                                                                  'consecutive_incorrect')})
            inputs[-1]['current'] = state['current_streaks']
        assert inputs[0] == inputs[1], inputs

    def test_backfilled_answers_count_on_the_day_they_were_answered(self, app, anon_client):
        """看板「今天」的作答数按作答时间算：今天才补传的三天前的作答不算今天的"""
        learner = _learner('dashboardbackfill')
        self._session(anon_client, learner, 's-db-old')
        for q in ('q1', 'q2'):
            self._answer(anon_client, learner, 's-db-old', q, True, **_sent(hours_ago=72))
        self._session(anon_client, learner, 's-db-now')
        self._answer(anon_client, learner, 's-db-now', 'q1', True, **_sent())
        data = anon_client.get(f'/api/analytics/user/{learner}/dashboard?tzOffset=0',
                               headers=guest_headers(learner)).get_json()['data']
        assert data['todayStats']['exercisesCompleted'] == 1

    def test_today_counts_only_the_first_try(self, anon_client):
        """看板「今天」的题数和正确率只算每题第一次作答，和小结的「Right on the first try」对得上：
        一题先错后对（再选、最后再考）还是一题、还是没一次答对"""
        learner = _learner('todayfirsttry')
        self._session(anon_client, learner, 's-tft')
        for q, correct in (('q1', False), ('q1', True), ('q2', True), ('q1', True)):
            self._answer(anon_client, learner, 's-tft', q, correct, **_sent())
        today = anon_client.get(f'/api/analytics/user/{learner}/dashboard?tzOffset=0',
                                headers=guest_headers(learner)).get_json()['data']['todayStats']
        assert today['exercisesCompleted'] == 2 and today['averageAccuracy'] == 0.5, today

    def test_simple_due_list_follows_the_schedule(self, app, anon_client):
        """引擎没加载时的简化到期列表：已经排了日程的按日程（排到现在的看得见），不是只看「三天没学」；
        逾期天数按日程算"""
        import app_phase as mod
        from datetime import datetime, timedelta
        learner = _learner('simpledue')
        self._session(anon_client, learner, 's-sd-1')
        self._answer(anon_client, learner, 's-sd-1', 'q1', True)
        with app.app_context():
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
            assert [r['word_id'] for r in mod.get_simple_due_reviews(learner, 10)] == [], '(前提) 排在以后'
            mod.make_due_now(row)
            mod.db.session.commit()
            assert [(r['word_id'], r['days_overdue']) for r in mod.get_simple_due_reviews(learner, 10)] == \
                [(self.WORD, 0)], '刚排到现在：逾期 0 天（不是固定的 3 天）'
            row.next_review_suggested = datetime.utcnow() - timedelta(days=5, hours=1)
            mod.db.session.commit()
            assert [r['days_overdue'] for r in mod.get_simple_due_reviews(learner, 10)] == [5]

    def test_answer_time_corrects_the_device_clock(self, app, anon_client):
        """设备时钟快 3 小时、慢 60 天：答完到发出的间隔是同一个钟量的，推出的作答时间和时钟准的一样"""
        import app_phase as mod
        from datetime import datetime
        learner = _learner('deviceclock')
        self._session(anon_client, learner, 's-clock')
        for q, skew in (('q1', 0), ('q2', 3), ('q3', -60 * 24)):
            self._answer(anon_client, learner, 's-clock', q, True, **_sent(hours_ago=5, skew_hours=skew))
        with app.app_context():
            rows = mod.ExerciseRecord.query.filter_by(session_id='s-clock').order_by(mod.ExerciseRecord.id).all()
            for row in rows:
                assert abs((row.created_at - row.answered_at).total_seconds() - 5 * 3600) < 5, row.question_id
            assert abs((rows[2].answered_at - datetime.utcnow()).total_seconds() + 5 * 3600) < 10

    def test_overlapping_sessions_do_not_move_the_schedule_back(self, app, anon_client):
        """两台设备上的两节时间交叉：A 两天前开始、一小时前还在答（都错），B 一天前（都错）。按开始先后 A 在前，
        但日程从最近的一次作答（A 一小时前）排明天，不退回 B 的一天前（那样已经过期）"""
        import app_phase as mod
        learner = _learner('overlapdevices')
        self._high_level(app, anon_client, learner, 's-od')
        self._session(anon_client, learner, 's-od-a')
        self._session(anon_client, learner, 's-od-b')
        self._answer(anon_client, learner, 's-od-a', 'q1', False, **_sent(hours_ago=48))
        for q in ('q1', 'q2', 'q3'):
            self._answer(anon_client, learner, 's-od-b', q, False, **_sent(hours_ago=24))
        self._answer(anon_client, learner, 's-od-a', 'q2', False, **_sent(hours_ago=1))
        with app.app_context():
            state = mod.review_state(learner, self.WORD)
            b = mod.LearningSession.query.filter_by(session_id='s-od-b').one().id
        assert state['last_change_session'] == b, '(前提) 按开始先后 B 在后'
        assert abs(self._progress(app, learner)['days'] - (1 - 1 / 24)) < 0.01

    def test_extra_practice_raising_mastery_does_not_move_the_schedule(self, app, anon_client):
        """引擎用最后算数那节结束时的掌握度、连对次数（由历史推出），不用库里当前的：同一天加练十题全对
        （通过但不算数），掌握度从 0.7 升到 1.0、连对变长，日程照旧"""
        learner = _learner('extramastery')
        ok, bad = [{}] * 3, [{'correct': False}] * 3
        self._climb(app, anon_client, learner, [('s-em-1', 1, ok), ('s-em-2', 1, bad), ('s-em-3', 1, ok),
                                                ('s-em-4', 3, ok)])
        before = self._progress(app, learner)
        assert abs(before['mastery'] - 0.7) < 1e-9, '(前提) 最近 10 题 7 对'
        self._session(anon_client, learner, 's-em-5')
        for i in range(10):
            self._answer(anon_client, learner, 's-em-5', f'q{i}', True)
        after = self._progress(app, learner)
        assert after['mastery'] == 1.0, '(前提) 库里的掌握度变了'
        assert (after['next'], after['count']) == (before['next'], before['count'])

    def test_answer_time_bounds_and_bad_values(self, app, anon_client):
        """作答时间的边界：发出时间早于答完（时钟往回跳）按收到时间；隔了 31 天以上按 31 天；
        极端年份不溢出；发出时间不合法、旧客户端不报，作答时间为空（按收到时间）；答完时间不合法存空"""
        import app_phase as mod
        from datetime import datetime, timedelta
        received = datetime(2026, 12, 20, 12, 0, 0)
        value = mod.answered_at_value
        assert value('2026-12-20T03:00:00Z', '2026-12-20T05:00:00Z', received) == received - timedelta(hours=2)
        assert value('2026-12-20T05:00:00+08:00', '2026-12-20T07:00:00+08:00', received) == received - timedelta(hours=2)
        assert value('2026-12-20T05:00:00', '2026-12-20T07:00:00', received) == received - timedelta(hours=2), \
            '不带时区的当作 UTC（同库里的存法）'
        assert value('2026-12-20T09:00:00Z', '2026-12-20T05:00:00Z', received) == received, '发出早于答完：按收到时间'
        assert value('2026-01-01T00:00:00Z', '2026-12-20T00:00:00Z', received) == received - mod.ANSWER_MAX_DELAY
        assert value('0001-01-01T00:00:00Z', '9999-12-31T23:59:59Z', received) == received - mod.ANSWER_MAX_DELAY
        assert value('9999-12-31T23:59:59Z', '0001-01-01T00:00:00Z', received) == received
        assert value('2026-12-20T05:00:00Z', '2026-12-20T07:00:00', received) is None, '一个带时区、一个不带：不算'
        for bad in (None, '', 'yesterday', 12345, ['2026-12-20T05:00:00Z'], True, '2026-13-40T00:00:00Z', 'x' * 60,
                    '2026-12-20', '20261220T050000Z'):
            assert value('2026-12-20T05:00:00Z', bad, received) is None, bad
            assert value(bad, '2026-12-20T05:00:00Z', received) is None, bad

        learner = _learner('answertimebad')
        self._session(anon_client, learner, 's-atb')
        question = {'id': self.QUESTION_IDS['q1'], 'type': 'definition', 'correctAnswer': '刚才'}
        resp = anon_client.post('/api/learning/exercise/record', json=_answer_body(
            's-atb', question, True, startTime='2026-12-20'), headers=guest_headers(learner))
        body = resp.get_json()
        # App 只把「400、只带 error、不带 code」当拒收删掉；以前这里抛异常回 500，App 一直重试、卡住后面的作答
        assert resp.status_code == 400 and body['success'] is False and isinstance(body['error'], str) \
            and 'code' not in body
        self._answer(anon_client, learner, 's-atb', 'q1', True, endTime=None, sentAt='2026-12-20T05:00:00Z')
        self._answer(anon_client, learner, 's-atb', 'q2', True, endTime='2026-12-20T05:00:00Z', sentAt='soon')
        with app.app_context():
            rows = mod.ExerciseRecord.query.filter_by(session_id='s-atb').order_by(mod.ExerciseRecord.id).all()
            assert [(r.question_end_time is None, r.answered_at) for r in rows] == [(True, None), (False, None)]
        assert self._progress(app, learner)['days'] > 1, '作答时间为空的照常按收到时间排'

    def test_late_old_answers_do_not_count_as_recent(self, app, anon_client):
        """补传到的旧错题（十天前答的）：不当成最近的作答拉低掌握度，也不把「最后学习时间」推到现在"""
        from datetime import datetime
        learner = _learner('lateoldmastery')
        self._session(anon_client, learner, 's-lom-old')
        self._session(anon_client, learner, 's-lom-new')
        for i in range(10):
            self._answer(anon_client, learner, 's-lom-new', f'q{i}', True, **_sent(hours_ago=1))
        assert self._progress(app, learner)['mastery'] == 1.0
        for i in range(5):
            self._answer(anon_client, learner, 's-lom-old', f'q{i}', False, **_sent(hours_ago=240))
        assert self._progress(app, learner)['mastery'] == 1.0, '最近 10 道按作答时间算，十天前的错题不在里面'
        import app_phase as mod
        with app.app_context():
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
            last, first = row.last_studied, row.first_studied
            streak = (row.consecutive_correct, row.consecutive_incorrect)
        assert abs((datetime.utcnow() - last).total_seconds() - 3600) < 60, '最后学习时间仍是一小时前'
        assert abs((datetime.utcnow() - first).total_seconds() - 240 * 3600) < 60, '第一次学习时间取更早的（十天前）'
        assert streak == (10, 0), '连对按作答时间算：最近十题都对，补到的旧错题不清掉它'

    def test_concurrent_answers_end_in_the_full_session_schedule(self, app):
        from concurrent.futures import ThreadPoolExecutor
        learner = _learner('sm2concurrent')
        # 先完成一节：第二节若按单题的「对」排会是多日间隔，按整节的「错」才是一天
        self._session(app.test_client(), learner, 's-conc-1')
        self._answer(app.test_client(), learner, 's-conc-1', 'q1', True)
        self._session(app.test_client(), learner, 's-conc-2')
        answers = [('q1', True), ('q2', False), ('q3', True), ('q4', False), ('q5', True), ('q6', True)]
        with ThreadPoolExecutor(max_workers=len(answers)) as pool:
            list(pool.map(lambda a: self._answer(app.test_client(), learner, 's-conc-2', *a), answers))
        progress = self._progress(app, learner)
        assert progress['attempts'] == 1 + len(answers), '并发累加不能丢计数'
        assert progress['count'] == 2
        assert 0.99 <= progress['days'] <= 1.01, '最后写入的日程必须基于整节 4/6 的作答'

    def test_answer_is_kept_when_scheduling_fails(self, app, anon_client, monkeypatch):
        import app_phase as mod
        learner = _learner('sm2failure')
        self._session(anon_client, learner, 's-fail-1')
        self._answer(anon_client, learner, 's-fail-1', 'q1', True)
        before = self._progress(app, learner)

        def broken(*_args, **_kwargs):
            raise RuntimeError('boom')
        monkeypatch.setattr(mod, 'schedule_review_from_session', broken)
        self._answer(anon_client, learner, 's-fail-1', 'q2', True)
        assert self._records(app, 's-fail-1') == 2, '调度出错时作答仍要保存'
        after = self._progress(app, learner)
        assert (after['attempts'], after['correct']) == (before['attempts'] + 1, before['correct'] + 1), \
            '这次的进度累加照样记上（只有排期出错）'
        assert before['days'] > 1 and after['days'] <= 0, \
            '日程没按这次作答重排：排到现在（到期列表里看得见），不留着可能已经不对的以后'
        monkeypatch.undo()
        self._answer(anon_client, learner, 's-fail-1', 'q3', True)
        assert self._progress(app, learner)['days'] > 1, '下次交作答按历史排回来'

    def test_first_answer_is_kept_with_a_due_progress_row_when_accumulating_fails(self, app, anon_client, monkeypatch):
        """第一次作答时累加进度就出错（两天前答的、今天补传）：作答照存，进度行照样建起来（没有进度行的词到期列表、
        推荐都看不见，同一作答重传又只答「已存」，就永远补不上了），累计数按作答历史重建（不少算这一次）、
        第一次和最后一次学习时间是作答时间，日程按历史排。下一题正常累加，累计数接着对"""
        import app_phase as mod
        from datetime import datetime
        learner = _learner('sm2firstfail')

        def broken(*_args, **_kwargs):
            raise RuntimeError('boom')
        monkeypatch.setattr(mod, 'accumulate_exercise_into_progress', broken)
        self._session(anon_client, learner, 's-ff-1')
        self._answer(anon_client, learner, 's-ff-1', 'q1', False, **_sent(hours_ago=48))
        assert self._records(app, 's-ff-1') == 1
        with app.app_context():
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.WORD).one()
            assert (row.total_attempts, row.correct_attempts, row.definition_attempts) == (1, 0, 1)
            assert abs((datetime.utcnow() - row.first_studied).total_seconds() - 48 * 3600) < 60
            assert row.first_studied == row.last_studied
            assert (row.next_review_suggested, row.review_count) == \
                mod.planned_review(mod.review_state(learner, self.WORD), row.next_review_suggested)
        monkeypatch.undo()
        self._answer(anon_client, learner, 's-ff-1', 'q2', True, **_sent(hours_ago=48))
        progress = self._progress(app, learner)
        assert (progress['attempts'], progress['correct']) == (2, 1), '一错一对：累计 2 次、答对 1 次'

    def test_second_writer_waits_for_the_first(self, app, monkeypatch):
        """先到的请求在持锁期间停顿，后到的请求必须等它提交后再读写，不能读到旧进度"""
        import threading
        import time
        import app_phase as mod
        learner = _learner('sm2lockwait')
        # 先完成一节：既建好进度行（之后的累加只改内存里的对象，不会在停顿前自己写库
        # 拿到锁），也让第二节按单题的「对」排和按整节的「错」排间隔明显不同
        self._session(app.test_client(), learner, 's-lock-0')
        self._answer(app.test_client(), learner, 's-lock-0', 'q0', True)
        self._session(app.test_client(), learner, 's-lock-1')

        original = mod.schedule_review_from_session
        first_inside = threading.Event()

        def slow_first(session, progress):
            if not first_inside.is_set():
                first_inside.set()
                # 持着写锁停顿，模拟慢请求。主线程若被耽搁超过这个窗口，两个请求就成了
                # 先后执行，测试照样通过，只是没测到竞争
                time.sleep(0.5)
            return original(session, progress)
        monkeypatch.setattr(mod, 'schedule_review_from_session', slow_first)

        first = threading.Thread(target=self._answer, args=(app.test_client(), learner, 's-lock-1', 'q1', True))
        first.start()
        assert first_inside.wait(5)
        self._answer(app.test_client(), learner, 's-lock-1', 'q2', False)
        first.join()

        progress = self._progress(app, learner)
        assert progress['attempts'] == 3, '后到的请求读到了先到者提交前的进度，计数丢了'
        assert progress['count'] == 2
        assert 0.99 <= progress['days'] <= 1.01, '最终日程必须基于整节两道题（1/2 未过）'


# ================================================
# 会话 VKS 初始档位补写（换设备时服务器档位晚到）
# ================================================

class TestSessionInitialLevel:
    LEARNER = _learner('vkslatelevel')

    def _start(self, client, session_id, level=None):
        body = {'sessionId': session_id, 'wordId': 1, 'sessionType': 'learning',
                'moduleType': 'word', 'startTime': '2026-01-01T10:00:00'}
        if level:
            body['initialLevel'] = level
        resp = client.post('/api/learning/session/start', json=body, headers=guest_headers(self.LEARNER))
        assert resp.get_json()['success'] is True, resp.get_json()

    def _set(self, client, session_id, level, learner=None):
        return client.post('/api/learning/session/initial-level',
                           json={'sessionId': session_id, 'initialLevel': level},
                           headers=guest_headers(learner or self.LEARNER))

    def _level(self, app, session_id):
        import app_phase as mod
        with app.app_context():
            return mod.LearningSession.query.filter_by(session_id=session_id).one().initial_level

    def test_fills_missing_level_once(self, app, anon_client):
        self._start(anon_client, 's-vks-late')
        resp = self._set(anon_client, 's-vks-late', 'C')
        assert resp.get_json() == {'success': True, 'updated': True}
        assert self._level(app, 's-vks-late') == 'C'

        # 已有档位不覆盖：初始档位是开始学这个词时的自评
        resp = self._set(anon_client, 's-vks-late', 'A')
        assert resp.get_json() == {'success': True, 'updated': False}
        assert self._level(app, 's-vks-late') == 'C'

    def test_does_not_overwrite_level_given_at_start(self, app, anon_client):
        self._start(anon_client, 's-vks-early', level='B')
        assert self._set(anon_client, 's-vks-early', 'D').get_json()['updated'] is False
        assert self._level(app, 's-vks-early') == 'B'

    def test_rejects_invalid_level_unknown_and_foreign_sessions(self, app, anon_client):
        self._start(anon_client, 's-vks-guard')
        assert self._set(anon_client, 's-vks-guard', 'F').status_code == 400
        assert self._set(anon_client, 's-vks-guard', None).status_code == 400
        assert self._set(anon_client, 's-vks-missing', 'C').status_code == 404
        assert self._set(anon_client, 's-vks-guard', 'C', learner=OTHER_GUEST).status_code == 403
        assert anon_client.post('/api/learning/session/initial-level',
                                json={'sessionId': 's-vks-guard', 'initialLevel': 'C'}).status_code == 401
        assert self._level(app, 's-vks-guard') is None


# ================================================
# 推荐反馈：是否采纳 + 推荐效果
# ================================================

class TestRecommendationFeedback:
    def _recommend(self, client, learner):
        resp = client.get(f'/api/adaptive/recommendation/{learner}', headers=guest_headers(learner))
        data = resp.get_json()['data']
        assert data.get('recommendationId'), data
        return data['recommendationId'], data['word_id']

    def _feedback(self, client, learner, rec_id, accepted, choice='word:1'):
        return client.post('/api/adaptive/feedback', json={
            'recommendationId': rec_id, 'accepted': accepted, 'actualChoice': choice,
        }, headers=guest_headers(learner))

    def _rec(self, app, rec_id):
        import app_phase as mod
        with app.app_context():
            rec = mod.db.session.get(mod.AdaptiveRecommendation, rec_id)
            return rec.is_accepted, rec.actual_choice, rec.effectiveness_score

    def _exercise_session(self, client, learner, session_id, word_id, answers, rec_id=None):
        body = {'sessionId': session_id, 'wordId': word_id, 'sessionType': 'exercise',
                'moduleType': 'exercise', 'startTime': '2026-01-01T10:00:00'}
        if rec_id is not None:
            body['recommendationId'] = rec_id
        client.post('/api/learning/session/start', json=body, headers=guest_headers(learner))
        questions = _word_questions(word_id) if answers else []
        assert len(questions) >= len(answers), questions
        for question, ok in zip(questions, answers):
            resp = client.post('/api/learning/exercise/record', json=_answer_body(session_id, question, ok),
                               headers=guest_headers(learner))
            assert resp.get_json().get('recorded', True), resp.get_json()

    def _bound(self, app, session_id):
        import app_phase as mod
        with app.app_context():
            return mod.LearningSession.query.filter_by(session_id=session_id).one().recommendation_id

    def test_first_answer_wins_and_is_private(self, app, anon_client):
        learner = _learner('recfeedback')
        rec_id, _ = self._recommend(anon_client, learner)
        assert self._feedback(anon_client, learner, rec_id, True, 'word:5').get_json() == {'success': True, 'updated': True}
        assert self._feedback(anon_client, learner, rec_id, False, 'today-review').get_json()['updated'] is False
        assert self._rec(app, rec_id)[:2] == (True, 'word:5')

        assert self._feedback(anon_client, OTHER_GUEST, rec_id, False).status_code == 404
        assert self._feedback(anon_client, learner, 999999, True).status_code == 404
        assert self._feedback(anon_client, learner, rec_id, 'yes').status_code == 400
        assert self._feedback(anon_client, learner, str(rec_id), True).status_code == 400
        assert self._feedback(anon_client, learner, True, True).status_code == 400, 'bool 不能当 id'
        assert anon_client.post('/api/adaptive/feedback', json={
            'recommendationId': rec_id, 'accepted': True}).status_code == 401

    def test_effectiveness_is_first_bound_session(self, app, anon_client):
        learner = _learner('receffect')
        rec_id, word_id = self._recommend(anon_client, learner)
        # 反馈请求丢了：照推荐建会话本身就记为采纳
        self._exercise_session(anon_client, learner, 's-receffect-1', word_id, [True, True, False, True], rec_id)
        assert self._bound(app, 's-receffect-1') == rec_id
        assert self._rec(app, rec_id) == (True, f'exercise:{word_id}', 0.75)
        # 之后绑定同一推荐的练习、没绑定的练习都不改它
        self._exercise_session(anon_client, learner, 's-receffect-2', word_id, [False, False], rec_id)
        self._exercise_session(anon_client, learner, 's-receffect-3', word_id, [False])
        assert self._rec(app, rec_id)[2] == 0.75

    def test_session_binds_only_own_recommendation_for_that_word(self, app, anon_client):
        learner = _learner('recbinding')
        rec_id, word_id = self._recommend(anon_client, learner)
        other_word = word_id + 1 if word_id != 1 else 2
        # 测试库里没有这个词，出不了题、也就没有作答；绑不绑定在建会话时就定了。未绑定的会话作答不计分由下面两节验证
        self._exercise_session(anon_client, learner, 's-recbind-word', other_word, [], rec_id)
        self._exercise_session(anon_client, OTHER_GUEST, 's-recbind-user', word_id, [True], rec_id)
        self._exercise_session(anon_client, learner, 's-recbind-bool', word_id, [True], True)
        assert self._bound(app, 's-recbind-word') is None
        assert self._bound(app, 's-recbind-user') is None
        assert self._bound(app, 's-recbind-bool') is None
        assert self._rec(app, rec_id) == (None, None, None)

    def test_rejected_recommendation_stays_rejected(self, app, anon_client):
        learner = _learner('recrejected')
        rec_id, word_id = self._recommend(anon_client, learner)
        self._feedback(anon_client, learner, rec_id, False, 'today-review')
        # 即使之后的会话带着这条推荐，「没采纳」的结论也不改
        self._exercise_session(anon_client, learner, 's-recrejected-1', word_id, [True], rec_id)
        assert self._rec(app, rec_id) == (False, 'today-review', None)

    def test_learning_state_carries_recommendation_across_devices(self, app, anon_client):
        learner = _learner('recsync')
        rec_id, word_id = self._recommend(anon_client, learner)
        state = {'wordId': word_id, 'word': 'x', 'module': 'word', 'vksLevel': 'B', 'recommendationId': rec_id}
        assert anon_client.put(f'/api/users/{learner}/learning-state', json=state,
                               headers=guest_headers(learner)).get_json()['success']
        data = anon_client.get(f'/api/users/{learner}/learning-state', headers=guest_headers(learner)).get_json()['data']
        assert data['recommendationId'] == rec_id

        anon_client.put(f'/api/users/{learner}/learning-state', json={**state, 'recommendationId': 'oops'},
                        headers=guest_headers(learner))
        data = anon_client.get(f'/api/users/{learner}/learning-state', headers=guest_headers(learner)).get_json()['data']
        assert data['recommendationId'] is None

        # 旧页面不带这个字段：当作没有，不沿用之前存的推荐
        anon_client.put(f'/api/users/{learner}/learning-state', json=state, headers=guest_headers(learner))
        legacy = {k: v for k, v in state.items() if k != 'recommendationId'}
        anon_client.put(f'/api/users/{learner}/learning-state', json=legacy, headers=guest_headers(learner))
        data = anon_client.get(f'/api/users/{learner}/learning-state', headers=guest_headers(learner)).get_json()['data']
        assert data['recommendationId'] is None

    def test_registration_keeps_guest_recommendation(self, app):
        client = app.test_client()
        learner = _learner('recmerge')
        rec_id, word_id = self._recommend(client, learner)
        client.put(f'/api/users/{learner}/learning-state', json={
            'wordId': word_id, 'module': 'word', 'recommendationId': rec_id}, headers=guest_headers(learner))
        reg = client.post('/api/auth/register', json={'username': 'rec_merge_user', 'password': 'secret123'},
                          headers=guest_headers(learner)).get_json()
        assert reg['success'], reg
        account = reg['data']['user_id']
        login = client.post('/api/auth/login', json={'username': 'rec_merge_user', 'password': 'secret123'}).get_json()
        token = login['data']['session_token']
        data = client.get(f'/api/users/{account}/learning-state', headers={'X-Session-Token': token}).get_json()['data']
        assert data['recommendationId'] == rec_id
        # 推荐本身也归到了账号名下（访客身份已找不到它），换设备续学时建的会话仍能绑定它
        # 新 client：登录后的 client 带着账号 cookie，身份会认成账号
        assert self._feedback(app.test_client(), learner, rec_id, True).status_code == 404


# ================================================
# 论文表 4.2：复习内容与次数
# ================================================

class TestReviewOnLocalDay:
    """下次复习排到学习者当地那一天的清早（review_due_at）；到没到期、这节算不算一次复习用的是同一个时间"""

    BEIJING, NEW_YORK = -480, 300

    @pytest.fixture(autouse=True)
    def _engine(self):
        import app_phase as mod
        if mod.spaced_repetition is None:
            pytest.skip('自适应引擎未加载')

    @pytest.mark.parametrize('base, days, tz, due', [
        # 北京晚上 11:50 学完：第二天清早 4 点就到，不用等到晚上 11:50
        ('2026-12-20 15:50', 1, -480, '2026-12-20 20:00'),
        # 北京凌晨 0:30 学完：比整一天早 4 小时，第二天夜里早一点来也不用等
        ('2026-12-20 16:30', 1, -480, '2026-12-21 12:30'),
        ('2026-12-20 16:30', 3, -480, '2026-12-23 12:30'),
        # 清早 3:59 还算夜里，4 点起排到第二天清早
        ('2026-12-20 19:59', 1, -480, '2026-12-21 15:59'),
        ('2026-12-20 20:00', 1, -480, '2026-12-21 20:00'),
        # 北京上午 9 点学完：第二天清早到
        ('2026-12-20 01:00', 1, -480, '2026-12-20 20:00'),
        # 隔几天也一样：当地第 3 天的清早
        ('2026-12-20 15:50', 3, -480, '2026-12-22 20:00'),
        # 纽约晚上 9 点（UTC 已经是第二天）：按纽约的日期
        ('2026-12-21 02:00', 1, 300, '2026-12-21 09:00'),
        # 旧作答没报时差：照旧按整天数
        ('2026-12-20 15:50', 1, None, '2026-12-21 15:50'),
    ])
    def test_due_at_the_start_of_the_local_day(self, base, days, tz, due):
        import app_phase as mod
        from datetime import datetime
        assert mod.review_due_at(datetime.fromisoformat(base), days, tz) == datetime.fromisoformat(due)

    @pytest.mark.parametrize('value, kept', [
        (-480, -480), (0, 0), (300.0, 300), (840, 840), (None, None), (True, None), ('-480', None),
        (841, None), (-900, None), (1.5, None), (float('nan'), None), ([], None)])
    def test_only_real_offsets_are_kept(self, value, kept):
        import app_phase as mod
        assert mod.tz_offset_value(value) == kept

    def _practise(self, app, client, learner, session_id, answered, tz, wrong=(), level='E'):
        """一节练习，作答时间定在 answered（UTC）；作答接口按现在算的日程，挪完时间再按历史重排"""
        import app_phase as mod
        from sqlalchemy import text
        client.post('/api/learning/session/start', json={
            'sessionId': session_id, 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00', 'initialLevel': level}, headers=guest_headers(learner))
        questions = client.get('/api/learning/word/1/exercises?limit=10', headers=guest_headers(learner)
                               ).get_json()['data']['questions']
        for q in questions:
            extra = {} if tz is None else {'tzOffset': tz}
            resp = client.post('/api/learning/exercise/record', json=_answer_body(
                session_id, q, q['type'] not in wrong, **extra), headers=guest_headers(learner))
            assert resp.get_json()['success'] is True, resp.get_json()
        with app.app_context():
            mod.db.session.execute(text("UPDATE exercise_record SET answered_at = :at WHERE session_id = :sid"),
                                   {'at': answered + ':00.000000', 'sid': session_id})
            mod.db.session.commit()
            stored = {r.tz_offset for r in mod.ExerciseRecord.query.filter_by(session_id=session_id)}
            assert stored == {tz}
            mod.reschedule_existing(learner, 1)
            mod.db.session.commit()
            state = mod.review_state(learner, 1)
            progress = mod.UserProgress.query.filter_by(user_id=learner, word_id=1).one()
            return state, progress.next_review_suggested.strftime('%Y-%m-%d %H:%M')

    def test_evening_word_can_be_reviewed_next_morning(self, app, anon_client):
        learner = _learner('localdaymorning')
        state, due = self._practise(app, anon_client, learner, 's-ld-1', '2026-12-20 15:50', self.BEIJING)
        assert (state['reviews_done'], due) == (0, '2026-12-20 20:00')
        state, due = self._practise(app, anon_client, learner, 's-ld-2', '2026-12-21 00:30', self.BEIJING)
        assert state['reviews_done'] == 1, '第二天早上 8:30 复习，算一次'
        assert due == '2026-12-22 20:00', '下一次隔两天，也在清早'

    def test_late_night_learner_can_come_a_little_earlier_the_next_night(self, app, anon_client):
        learner = _learner('localdaynight')
        state, due = self._practise(app, anon_client, learner, 's-ln-1', '2026-12-20 17:20', self.BEIJING)
        assert (state['reviews_done'], due) == (0, '2026-12-21 13:20')
        state, _ = self._practise(app, anon_client, learner, 's-ln-2', '2026-12-21 17:00', self.BEIJING)
        assert state['reviews_done'] == 1, '昨晚 1:20 学完，今晚 1:00 就来：算一次复习'

    def test_right_after_midnight_is_not_yet_the_next_day(self, app, anon_client):
        learner = _learner('localdaymidnight')
        self._practise(app, anon_client, learner, 's-lm-1', '2026-12-20 15:50', self.BEIJING)
        state, due = self._practise(app, anon_client, learner, 's-lm-2', '2026-12-20 16:10', self.BEIJING)
        assert (state['reviews_done'], due) == (0, '2026-12-20 20:00'), '20 分钟以后再练一遍，不算复习'

    def test_answers_without_an_offset_keep_whole_days(self, app, anon_client):
        learner = _learner('localdayolder')
        state, due = self._practise(app, anon_client, learner, 's-lo-1', '2026-12-20 15:50', None)
        assert due == '2026-12-21 15:50'
        state, due = self._practise(app, anon_client, learner, 's-lo-2', '2026-12-21 00:30', self.BEIJING)
        assert (state['reviews_done'], due) == (0, '2026-12-21 15:50'), '那时显示的是晚上到期，早上练的不算'

    def test_failed_word_counts_the_next_morning(self, app, anon_client):
        """巩固期没通过的排到明天：第二天清早显示到期，早上通过就要算数，不能还要求隔满 20 小时"""
        learner = _learner('localdayfailed')
        self._practise(app, anon_client, learner, 's-lf-1', '2026-12-10 01:00', self.BEIJING)
        self._practise(app, anon_client, learner, 's-lf-2', '2026-12-12 01:00', self.BEIJING)
        state, due = self._practise(app, anon_client, learner, 's-lf-3', '2026-12-20 15:50', self.BEIJING,
                                    wrong=('collocation', 'fill_word'))
        assert state['completed'] and due == '2026-12-20 20:00', '（前提）达标的那节没通过，排到明天'
        state, due = self._practise(app, anon_client, learner, 's-lf-4', '2026-12-21 00:30', self.BEIJING)
        assert state['relearning'] and due == '2026-12-23 20:00', '早上通过算数：3 天后的清早再复习'
        state, due = self._practise(app, anon_client, learner, 's-lf-5', '2026-12-23 21:00', self.BEIJING)
        assert not state['relearning'] and state['consolidation_level'] == 0, '那天清早复习也算'
        assert due.endswith('20:00') and due > '2026-12-26'

    def test_older_database_gets_the_column(self, tmp_path):
        import sqlite3
        import app_phase as mod
        path = str(tmp_path / 'old.db')
        with sqlite3.connect(path) as conn:
            conn.execute('CREATE TABLE exercise_record (id INTEGER PRIMARY KEY, session_id TEXT, created_at DATETIME)')
        ready = mod.EXERCISE_RECORD_SCHEMA_READY
        try:
            mod.ensure_exercise_record_columns(path)
            assert mod.EXERCISE_RECORD_SCHEMA_READY
        finally:
            mod.EXERCISE_RECORD_SCHEMA_READY = ready
        with sqlite3.connect(path) as conn:
            assert 'tz_offset' in {row[1] for row in conn.execute('PRAGMA table_info(exercise_record)')}


class TestThesisReviewPlan:
    """次数在第一节练习定下；之后每节练习算一次复习，只出还需复习的题型"""

    @pytest.fixture(autouse=True)
    def _engine(self):
        import app_phase as mod
        if mod.spaced_repetition is None:
            pytest.skip('自适应引擎未加载')

    def _questions(self, client, learner):
        data = client.get('/api/learning/word/1/exercises?limit=10', headers=guest_headers(learner)).get_json()['data']
        return data['questions'], data.get('reviewTypes')

    def _session(self, client, learner, session_id, level=None, wrong_types=(), answer_types=None, due=True):
        if due:
            _wait_until_due(learner)
        body = {'sessionId': session_id, 'wordId': 1, 'sessionType': 'exercise',
                'moduleType': 'exercise', 'startTime': '2026-01-01T10:00:00'}
        if level:
            body['initialLevel'] = level
        client.post('/api/learning/session/start', json=body, headers=guest_headers(learner))
        questions, _ = self._questions(client, learner)
        wrong_once = set()
        for q in questions:
            if answer_types is not None and q['type'] not in answer_types:
                continue
            # 每个答错的题型只错第一道（两道搭配题错一道就算搭配题错）
            ok = not (q['type'] in wrong_types and q['type'] not in wrong_once)
            if not ok:
                wrong_once.add(q['type'])
            resp = client.post('/api/learning/exercise/record', json=_answer_body(session_id, q, ok),
                               headers=guest_headers(learner))
            assert resp.get_json().get('isCorrect') is ok, resp.get_json()
        return questions

    def _plan(self, app, learner):
        import app_phase as mod
        from datetime import datetime
        with app.app_context():
            state = mod.review_state(learner, 1)
            progress = mod.UserProgress.query.filter_by(user_id=learner, word_id=1).one()
            days = (progress.next_review_suggested - datetime.utcnow()).total_seconds() / 86400
            return state['targets'], state['remaining'], state['reviews_done'], days

    def _level(self, app, learner):
        import app_phase as mod
        with app.app_context():
            return mod.review_state(learner, 1)['consolidation_level']

    def test_failed_completing_session_starts_consolidation_at_the_bottom(self, app, anon_client):
        """让词达标的那节练习本身没通过：排到明天，之后再通过从巩固期第一档起，不跳过它"""
        learner = _learner('plancompletefail')
        # E 档全对：释义不复习，搭配、填词各复习 2 次
        self._session(anon_client, learner, 's-cf-1', level='E')
        self._session(anon_client, learner, 's-cf-2')
        # 最后一次复习：搭配错一道、填词错，1/3 没通过，但次数照减，词达标
        self._session(anon_client, learner, 's-cf-3', wrong_types={'collocation', 'fill_word'})
        targets, remaining, _, days = self._plan(app, learner)
        assert not any(remaining.values()), '(前提) 这节让词达标'
        assert 0.99 <= days <= 1.01, '没通过的一节排到明天'
        self._session(anon_client, learner, 's-cf-4')
        import app_phase as mod
        with app.app_context():
            state = mod.review_state(learner, 1)
        *_, days = self._plan(app, learner)
        assert state['relearning'] and 2.99 <= days <= 3.01, '之后第一次通过先重学：3 天后再复习'
        self._session(anon_client, learner, 's-cf-5')
        with app.app_context():
            state = mod.review_state(learner, 1)
        *_, days = self._plan(app, learner)
        assert (state['consolidation_level'], state['relearning']) == (0, False), '再通过是巩固期第一档'
        assert days > 3.5

    def test_fill_word_time_counts_on_the_choice_scale(self, app, anon_client, monkeypatch):
        """排期看的整节用时：填词题（打字或手写）按 25 秒折成选择题的 10 秒再平均，手写 20 秒不算慢；
        没报、负数的用时不算进平均"""
        import app_phase as mod
        learner = _learner('planfilltime')
        self._session(anon_client, learner, 's-ft-1', level='E')
        self._session(anon_client, learner, 's-ft-2')
        self._session(anon_client, learner, 's-ft-3')
        _, remaining, _, _ = self._plan(app, learner)
        assert not any(remaining.values()), '(前提) 已达标'
        seen = []
        real = mod.spaced_repetition.engine.next_review_from
        monkeypatch.setattr(mod.spaced_repetition.engine, 'next_review_from',
                            lambda *args, **kw: seen.append(args[4]) or real(*args, **kw))
        _wait_until_due(learner)
        anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-ft-4', 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        questions, _ = self._questions(anon_client, learner)
        choice_times = iter([4, -3, None, 6, 8])
        expected = []
        for q in questions:
            seconds = 20 if q['type'] == 'fill_word' else next(choice_times)
            resp = anon_client.post('/api/learning/exercise/record', json=_answer_body(
                's-ft-4', q, True, responseTimeSeconds=seconds), headers=guest_headers(learner))
            assert resp.get_json()['success'] is True, resp.get_json()
            if q['type'] == 'fill_word':
                expected.append(8.0)
            elif isinstance(seconds, (int, float)) and seconds >= 0:
                expected.append(seconds)
        assert any(q['type'] == 'fill_word' for q in questions), '(前提) 有填词题'
        assert seen and seen[-1]['response_time'] == pytest.approx(sum(expected) / len(expected))
        assert seen[-1]['response_time'] < 10, '手写 20 秒折算后不算慢'

    def test_fill_word_is_left_out_of_the_hesitation_average(self, app, anon_client):
        """犹豫多只看选择题：释义、两道搭配各改选 2、2、1 次（平均 1.67），填词题不会记改选（0）、不拉低平均。
        算进去是 1.25，就不算犹豫多了"""
        import app_phase as mod
        learner = _learner('planfillhes')
        self._session(anon_client, learner, 's-fh-1', level='E')
        self._session(anon_client, learner, 's-fh-2')
        self._session(anon_client, learner, 's-fh-3')
        with app.app_context():
            state = mod.review_state(learner, 1)
        assert state['completed'] and state['consolidation_level'] == 0, '(前提) 已达标，第 0 档'
        _wait_until_due(learner)
        anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-fh-4', 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        questions, _ = self._questions(anon_client, learner)
        assert sorted(q['type'] for q in questions) == ['collocation', 'collocation', 'definition', 'fill_word']
        collocation_hesitations = iter([2, 1])
        for q in questions:
            hesitation = {'definition': 2, 'fill_word': 0}.get(q['type']) if q['type'] != 'collocation' \
                else next(collocation_hesitations)
            resp = anon_client.post('/api/learning/exercise/record', json=_answer_body(
                's-fh-4', q, True, hesitationCount=hesitation), headers=guest_headers(learner))
            assert resp.get_json()['success'] is True
        with app.app_context():
            state = mod.review_state(learner, 1)
        assert (state['consolidation_level'], state['struggled']) == (0, True)

    def test_partial_consolidation_session_leaves_level_and_schedule(self, app, anon_client):
        """巩固期只答了一部分题型就退出：不升档，日程不动（词留在今日复习里）"""
        import app_phase as mod
        learner = _learner('planpartial')
        self._session(anon_client, learner, 's-pp-1', level='E')
        self._session(anon_client, learner, 's-pp-2')
        self._session(anon_client, learner, 's-pp-3')
        _, remaining, _, _ = self._plan(app, learner)
        assert not any(remaining.values()), '(前提) 已达标'
        _wait_until_due(learner)  # 到期了（作答和已排的日程一起挪）
        with app.app_context():
            before = mod.UserProgress.query.filter_by(user_id=learner, word_id=1).one().next_review_suggested
        self._session(anon_client, learner, 's-pp-4', answer_types={'definition'}, due=False)
        with app.app_context():
            after = mod.UserProgress.query.filter_by(user_id=learner, word_id=1).one().next_review_suggested
        assert after == before, '只答了释义题：日程不动'
        assert self._level(app, learner) == 0
        # 到期了还没做完：仍在到期列表里
        with app.app_context():
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=1).one()
            row.next_review_suggested = mod.datetime.utcnow() - mod.timedelta(hours=1)
            mod.db.session.commit()
        self._session(anon_client, learner, 's-pp-4b', answer_types={'definition'})
        due = anon_client.get(f'/api/review/user/{learner}/due', headers=guest_headers(learner)).get_json()['data']
        assert 1 in [r['word_id'] for r in due], '只答了一部分：词还在到期列表里'
        self._session(anon_client, learner, 's-pp-5')
        assert self._level(app, learner) == 1, '答完整节才升档'

    def test_one_of_two_collocations_is_not_a_whole_session(self, app, anon_client):
        """巩固期两道搭配只答了一道：不升档、日程不动；同一节补答第二道才升"""
        import app_phase as mod
        learner = _learner('planonecolloc')
        self._session(anon_client, learner, 's-oc-1', level='E')
        self._session(anon_client, learner, 's-oc-2')
        self._session(anon_client, learner, 's-oc-3')
        _, remaining, _, _ = self._plan(app, learner)
        assert not any(remaining.values()), '(前提) 已达标'
        _wait_until_due(learner)
        anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-oc-4', 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        questions, _ = self._questions(anon_client, learner)
        first = {}
        for q in questions:
            first.setdefault(q['type'], []).append(q)
        assert len(first.get('collocation', [])) >= 2, '(前提) 这个词有两道搭配'

        def due():
            with app.app_context():
                return mod.UserProgress.query.filter_by(user_id=learner, word_id=1).one().next_review_suggested
        before = due()
        for q in (first['definition'][0], first['collocation'][0], first['fill_word'][0]):
            anon_client.post('/api/learning/exercise/record', json=_answer_body('s-oc-4', q, True),
                             headers=guest_headers(learner))
        assert self._level(app, learner) == 0, '搭配只答了一道：不算整节'
        assert due() == before
        anon_client.post('/api/learning/exercise/record', json=_answer_body('s-oc-4', first['collocation'][1], True),
                         headers=guest_headers(learner))
        assert self._level(app, learner) == 1, '补答第二道搭配：整节，升档'
        assert due() > before

    def test_review_count_counts_the_completing_session_once(self, app, anon_client):
        """多题型的词按期学到达标：达标那一节只算一次复习，之后的有效巩固再加一"""
        import app_phase as mod

        def count():
            with app.app_context():
                return mod.UserProgress.query.filter_by(user_id=learner, word_id=1).one().review_count
        learner = _learner('plancountonce')
        self._session(anon_client, learner, 's-co-1', level='E')
        self._session(anon_client, learner, 's-co-2')
        self._session(anon_client, learner, 's-co-3')
        _, remaining, _, _ = self._plan(app, learner)
        assert not any(remaining.values()), '(前提) 第三节达标'
        assert count() == 3
        self._session(anon_client, learner, 's-co-4')
        assert count() == 4
        # 同一天再练一遍（不算数）：次数不变
        self._session(anon_client, learner, 's-co-5', due=False)
        assert count() == 4

    class _GeneratedWord:
        """程序生成题、4 条搭配的生僻词（词表导入测试按汉字找词，不能撞上）：第一节出释义、搭配三道、填词；
        之后只出还需复习的题型。搭配答两道算练一次"""

        def __init__(self, app, client, learner, chars, pinyins):
            import app_phase as mod
            self.mod, self.app, self.client, self.learner = mod, app, client, learner
            with app.app_context():
                word = mod.Word(pinyin=''.join(pinyins), definition='test')
                mod.db.session.add(word)
                mod.db.session.flush()
                for char, pinyin in zip(chars, pinyins):
                    mod.db.session.add(mod.Character(character=char, pinyin=pinyin, definition='', audio='', word_id=word.id))
                for i in range(4):
                    mod.db.session.add(mod.Collocation(collocation=f'{chars}搭配{i}', translation='t', audio='', word_id=word.id))
                mod.db.session.add(mod.Example(sentence=f'他{chars}而行。', pinyin='', translation='t', audio='', word_id=word.id))
                mod.db.session.commit()
                self.word_id = word.id

        def start(self, session_id):
            _wait_until_due(self.learner)
            body = {'sessionId': session_id, 'wordId': self.word_id, 'sessionType': 'exercise',
                    'moduleType': 'exercise', 'startTime': '2026-01-01T10:00:00'}
            self.client.post('/api/learning/session/start', json=body, headers=guest_headers(self.learner))
            return self.client.get(f'/api/learning/word/{self.word_id}/exercises?limit=5',
                                   headers=guest_headers(self.learner)).get_json()['data']['questions']

        def answer(self, session_id, q, ok=True):
            resp = self.client.post('/api/learning/exercise/record', json=_answer_body(session_id, q, ok),
                                    headers=guest_headers(self.learner))
            assert resp.get_json().get('isCorrect') is ok, resp.get_json()

        def practise(self, session_id, wrong=()):
            for q in self.start(session_id):
                self.answer(session_id, q, q['type'] not in wrong)

        def set_level(self, session_id, level):
            resp = self.client.post('/api/learning/session/initial-level',
                                    json={'sessionId': session_id, 'initialLevel': level},
                                    headers=guest_headers(self.learner))
            assert resp.get_json().get('updated') is True

        def progress(self):
            with self.app.app_context():
                row = self.mod.UserProgress.query.filter_by(user_id=self.learner, word_id=self.word_id).one()
                return row.next_review_suggested, row.review_count

        def state(self):
            with self.app.app_context():
                return self.mod.review_state(self.learner, self.word_id)

        def planned(self):
            """按现在的全部作答历史推出的日程和次数（库里存的应当就是它）"""
            with self.app.app_context():
                current = self.progress()[0]
                return self.mod.planned_review(self.mod.review_state(self.learner, self.word_id), current)

        def session_pk(self, session_id):
            with self.app.app_context():
                return self.mod.LearningSession.query.filter_by(session_id=session_id).one().id

    def _sixth_session_without_a_level(self, word, prefix):
        """第一节没有档位（搭配、填词各复习 5 次）学五节，开第六节（再答两道搭配、填词就按原目标达标）。
        返回第六节开始前的进度、这节的搭配题和填词题"""
        for n in range(1, 6):
            word.practise(f'{prefix}-{n}')
        assert not word.state()['completed'], '(前提) 五节还没达标'
        questions = word.start(f'{prefix}-6')
        collocations = [q for q in questions if q['type'] == 'collocation']
        fill = next(q for q in questions if q['type'] == 'fill_word')
        assert len(collocations) >= 3 and 'definition' not in {q['type'] for q in questions}, '(前提) 题型'
        return word.progress(), collocations, fill

    def test_late_vks_level_turning_the_completing_session_into_a_partial_one_restores(self, app, anon_client):
        """节中补写 VKS 档位，让「哪一节达标」提前：本来按达标那一节排的长间隔，改判成没答满的巩固节，
        日程按新档位下的历史重排（不留着第六节当作达标节排的长间隔）"""
        word = self._GeneratedWord(app, anon_client, _learner('planlatevkssplit'), '夂夊', ('zhǐ', 'suī'))
        before, collocations, fill = self._sixth_session_without_a_level(word, 's-lv')
        for q in (collocations[0], collocations[1], fill):
            word.answer('s-lv-6', q)
        sixth = word.session_pk('s-lv-6')
        assert word.state()['completed'] and word.state()['last_change_session'] == sixth, '(前提) 第六节按原目标达标'
        assert word.progress()[1] == before[1] + 1 and word.progress()[0] > before[0]
        # 服务器上的档位晚到：第一节补写成 E（搭配、填词各 2 次），词在第三节就达标了
        completed_at_sixth = word.progress()
        word.set_level('s-lv-1', 'E')
        assert word.progress() == word.planned() != completed_at_sixth, '补写档位当时就按历史重排'
        word.answer('s-lv-6', collocations[2])
        now = word.state()
        assert now['after_completion'] > 0 and now['last_change_session'] != sixth, \
            '(前提) 第六节改判成没答满的巩固节（没有释义题）'
        assert word.progress() == word.planned() != completed_at_sixth

    def test_level_backfill_holds_the_write_lock_while_rescheduling(self, app, anon_client, monkeypatch):
        """补写档位的 UPDATE 拿到写锁，重排完一起提交：重排期间别的请求写不进作答（不会拿旧历史排的日程盖掉新作答排的）"""
        import sqlite3
        import app_phase as mod
        word = self._GeneratedWord(app, anon_client, _learner('planlevellock'), '厂广', ('chǎng', 'guǎng'))
        word.practise('s-ll2-1')
        word.start('s-ll2-2')
        original = mod.reschedule_word
        blocked = []

        def reschedule(user_id, word_id, progress):
            conn = sqlite3.connect(mod._db_path, timeout=0.2)
            try:
                conn.execute("INSERT INTO exercise_record (session_id, question_id, question_type, is_correct, "
                             "question_start_time) VALUES ('s-ll2-1', 'x', 'definition', 1, '2026-12-20 00:00:00')")
                conn.commit()
                blocked.append(False)
            except sqlite3.OperationalError as e:
                blocked.append('locked' in str(e))
            finally:
                conn.close()
            return original(user_id, word_id, progress)
        monkeypatch.setattr(mod, 'reschedule_word', reschedule)
        word.set_level('s-ll2-2', 'E')
        assert blocked == [True]

    def test_new_session_bringing_the_first_level_reschedules(self, app, anon_client):
        """以前的几节都没有档位（按最严格的 5 次），之后新开的一节（例如重新看词页）带着 E 档：复习次数变成 2 次、
        达标提前，建会话时就按历史重排，不等下一次作答。不合法的档位不算、开始时间不合法按服务器时间（不回 500）"""
        import app_phase as mod
        from datetime import datetime
        word = self._GeneratedWord(app, anon_client, _learner('planlevelatstart'), '刁刀', ('diāo', 'dāo'))
        for n in range(1, 4):
            word.practise(f's-ls-{n}')
        before = word.progress()
        assert not word.state()['completed'], '(前提) 没有档位：三节还没达标'
        bad = anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-ls-bad', 'wordId': word.word_id, 'sessionType': 'learning', 'moduleType': 'word',
            'startTime': 'not a time', 'initialLevel': 'Z'}, headers=guest_headers(word.learner))
        assert bad.status_code == 200 and bad.get_json()['success'] is True
        with app.app_context():
            row = mod.LearningSession.query.filter_by(session_id='s-ls-bad').one()
            assert row.initial_level is None and abs((datetime.utcnow() - row.start_time).total_seconds()) < 60
        assert word.progress() == before, '不合法的档位不算，日程不动'
        anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-ls-e', 'wordId': word.word_id, 'sessionType': 'learning', 'moduleType': 'word',
            'startTime': '2026-12-20T10:00:00Z', 'initialLevel': 'E'}, headers=guest_headers(word.learner))
        assert word.state()['completed'], '(前提) 按 E 档已经达标'
        assert word.progress() == word.planned() != before

    def test_invalid_old_level_does_not_hide_a_later_valid_one(self, app, anon_client):
        """以前建会话不校验档位，旧库里第一节可能存着无效值（例如 Z）：推算只认 A 到 E，后来的有效档位照样用上"""
        import app_phase as mod
        from sqlalchemy import text
        word = self._GeneratedWord(app, anon_client, _learner('planinvalidlevel'), '卜匕', ('bǔ', 'bǐ'))
        word.practise('s-il-1')
        with app.app_context():
            mod.db.session.execute(text("UPDATE learning_session SET initial_level = 'Z' WHERE session_id = 's-il-1'"))
            mod.db.session.commit()
        word.start('s-il-2')
        word.set_level('s-il-2', 'E')
        assert word.state()['vks_level'] == 'E'

    def test_late_vks_level_undoing_a_learning_phase_change_restores(self, app, anon_client):
        """节中补写 VKS 档位后词仍在学习期、这节却不再算练了哪种题型：前半段排的日程和加的次数要撤回，
        不能让还要复习的填词跟着这个词从今日复习里消失"""
        word = self._GeneratedWord(app, anon_client, _learner('planlatevkslearn'), '乂乜', ('yì', 'miē'))
        word.practise('s-ll-1', wrong={'fill_word'})  # 没有档位：搭配 5 次；填词错，6 次
        word.practise('s-ll-2')
        word.practise('s-ll-3')
        questions = word.start('s-ll-4')
        collocations = [q for q in questions if q['type'] == 'collocation']
        assert len(collocations) >= 3, '(前提) 题型'
        before = word.progress()
        word.answer('s-ll-4', collocations[0])
        word.answer('s-ll-4', collocations[1])
        fourth = word.session_pk('s-ll-4')
        assert word.state()['last_change_session'] == fourth and word.progress()[1] == before[1] + 1, \
            '(前提) 按原目标这节练了搭配，日程往后排、次数加一'
        # 补写成 E：搭配只要 2 次，第三节已经够了；填词错过，仍要 6 次。这节没练填词就退出
        word.set_level('s-ll-1', 'E')
        word.answer('s-ll-4', collocations[2])
        now = word.state()
        assert not now['completed'] and now['last_change_session'] != fourth, '(前提) 仍在学习期，这节不算练了哪种题型'
        assert word.progress() == before

    def test_level_written_while_an_answer_is_in_flight_is_used(self, app, anon_client, monkeypatch):
        """作答请求读了会话之后、写作答之前，这节的档位补写提交了：拿到写锁后要用新档位排（以前用已加载对象上的空档位）"""
        import sqlite3
        import app_phase as mod
        word = self._GeneratedWord(app, anon_client, _learner('planlevelrace'), '丿乀', ('piě', 'fú'))
        before, collocations, fill = self._sixth_session_without_a_level(word, 's-lr')
        word.answer('s-lr-6', collocations[0])
        word.answer('s-lr-6', collocations[1])
        sixth = word.session_pk('s-lr-6')
        mid = word.progress()
        assert mid[1] == before[1] + 1 and mid[0] > before[0] and word.state()['last_change_session'] == sixth, \
            '(前提) 按没有档位，这节练了搭配：日程往后排、次数加一'
        original_grade = mod.grade_exercise_answer
        wrote = []

        def grade(word_id, question_id, user_answer):
            # 判分在读会话之后、写作答之前：这时补写这节（前五节都没有档位，它是最早有档位的一节）为 E
            if question_id == fill['id'] and not wrote:
                conn = sqlite3.connect(mod._db_path, timeout=5)
                conn.execute("UPDATE learning_session SET initial_level = 'E' WHERE session_id = 's-lr-6'")
                conn.commit()
                conn.close()
                wrote.append(1)
            return original_grade(word_id, question_id, user_answer)
        monkeypatch.setattr(mod, 'grade_exercise_answer', grade)
        word.answer('s-lr-6', fill)
        assert wrote == [1]
        # 按 E 档，词在第三节就达标了，第六节没有释义题、没答满：不算数，日程按新档位下的历史排
        state = word.state()
        assert state['vks_level'] == 'E' and state['after_completion'] > 0 and state['last_change_session'] != sixth
        assert word.progress() == word.planned() != mid

    def test_targets_follow_table_4_2(self, app, anon_client):
        # C 档：释义对 → 不复习；搭配错一道 → 6 次；填词对 → C 档 4 次
        learner = _learner('plantargets')
        self._session(anon_client, learner, 's-plan-c1', level='C', wrong_types={'collocation'})
        targets, remaining, done, days = self._plan(app, learner)
        assert targets == {'definition': 0, 'collocation': 6, 'fill_word': 4}
        assert remaining == targets and done == 0
        assert 0.9 < days < 1.1, '第一节之后隔 1 天复习'

    def test_wrong_definition_reviews_six_times_regardless_of_level(self, app, anon_client):
        learner = _learner('plandefwrong')
        self._session(anon_client, learner, 's-plan-e1', level='E', wrong_types={'definition'})
        targets, _, _, _ = self._plan(app, learner)
        assert targets == {'definition': 6, 'collocation': 2, 'fill_word': 2}

    def test_no_vks_level_uses_the_strictest_base(self, app, anon_client):
        learner = _learner('plannolevel')
        self._session(anon_client, learner, 's-plan-n1')
        targets, _, _, _ = self._plan(app, learner)
        assert targets == {'definition': 0, 'collocation': 5, 'fill_word': 5}

    def test_reviews_count_down_and_only_remaining_types_are_asked(self, app, anon_client):
        learner = _learner('plancountdown')
        self._session(anon_client, learner, 's-plan-d1', level='D', wrong_types={'fill_word'})
        targets, _, _, _ = self._plan(app, learner)
        assert targets == {'definition': 0, 'collocation': 3, 'fill_word': 6}

        intervals = []
        for n in range(1, 7):
            questions, review_types = self._questions(anon_client, learner)
            # 学习期只出还需复习的题型：释义题答对了，不再出
            assert {q['type'] for q in questions} == set(review_types)
            assert 'definition' not in review_types
            self._session(anon_client, learner, f's-plan-d{n + 1}')
            _, remaining, done, days = self._plan(app, learner)
            intervals.append(round(days))
            assert done == n
        assert remaining == {'definition': 0, 'collocation': 0, 'fill_word': 0}
        # 学习期间隔 2、2、3、3、3（第一节之后的 1 天见上一个测试）；6 次复习完转入 SM-2 巩固
        assert intervals[:5] == [2, 2, 3, 3, 3]
        assert intervals[5] >= 7, '达标后的首个巩固间隔约一周起'
        _, review_types = self._questions(anon_client, learner)
        assert review_types is None, '达标后恢复出全部题型'

    def test_review_starts_with_material_for_last_wrong_type(self, app, anon_client):
        import app_phase as mod
        learner = _learner('planmaterial')
        self._session(anon_client, learner, 's-plan-m1', level='B', wrong_types={'collocation'})
        with app.app_context():
            assert mod.review_entry_module(learner, 1) == 'collocation'
            mod.UserProgress.query.filter_by(user_id=learner, word_id=1).update(
                {'next_review_suggested': mod.datetime.utcnow() - mod.timedelta(hours=1)})
            mod.db.session.commit()
        due = anon_client.get(f'/api/review/user/{learner}/due', headers=guest_headers(learner)).get_json()['data']
        item = next(r for r in due if r['word_id'] == 1)
        assert item['recommended_module'] == 'collocation'
        assert item['reviews_remaining'] == 6
        assert item['review_types'] == ['collocation', 'fill_word']

        # 下一节全对：复习直接从练习开始
        self._session(anon_client, learner, 's-plan-m2')
        with app.app_context():
            assert mod.review_entry_module(learner, 1) == 'exercise'

    def test_word_without_phrases_starts_at_sentences_instead(self, app, anon_client):
        """没有搭配的词没有搭配这一步：复习列表、推荐里该从搭配开始的都改从例句开始"""
        import json
        import app_phase as mod
        learner = _learner('plannophrases')
        self._session(anon_client, learner, 's-plan-np1', level='B', wrong_types={'collocation'})
        fields = ('id', 'collocation', 'translation', 'audio', 'word_id')
        with app.app_context():
            kept = [{f: getattr(c, f) for f in fields} for c in mod.Collocation.query.all()]
            assert mod.study_module(learner, 1, 'collocation') == 'collocation'
            mod.Collocation.query.delete()
            mod.UserProgress.query.filter_by(user_id=learner, word_id=1).update(
                {'next_review_suggested': mod.datetime.utcnow() - mod.timedelta(hours=1)})
            mod.db.session.commit()
        try:
            with app.app_context():
                assert mod.review_entry_module(learner, 1) == 'sentence'
                assert mod.study_module(learner, 1, 'word') == 'word' and mod.study_module(learner, None, 'collocation') == 'collocation'
            due = anon_client.get(f'/api/review/user/{learner}/due', headers=guest_headers(learner)).get_json()['data']
            assert next(r for r in due if r['word_id'] == 1)['recommended_module'] == 'sentence'
            with app.app_context():
                assert mod.get_simple_recommendation(learner, {'vks_level': 'C'})['recommended_module'] == 'sentence'
                # 有进度、没有作答记录的到期词：起点由推荐引擎给，也要改
                unanswered = _learner('plannophrasesnoanswer')
                mod.db.session.add(mod.UserProgress(
                    user_id=unanswered, word_id=1, mastery_level=0.5, review_count=1, collocation_attempts=2,
                    last_studied=mod.datetime.utcnow() - mod.timedelta(days=5),
                    next_review_suggested=mod.datetime.utcnow() - mod.timedelta(hours=1)))
                mod.db.session.commit()
                assert mod.review_state(unanswered, 1) is None
            due = anon_client.get(f'/api/review/user/{unanswered}/due', headers=guest_headers(unanswered)).get_json()['data']
            assert next(r for r in due if r['word_id'] == 1)['recommended_module'] == 'sentence'
            for level, module in (('C', 'sentence'), ('D', 'sentence'), ('B', 'word')):
                newcomer = _learner(f'plannophrases{level}')
                rec = anon_client.get(f'/api/adaptive/recommendation/{newcomer}',
                                      query_string={'context': json.dumps({'vks_level': level, 'new_only': True})},
                                      headers=guest_headers(newcomer)).get_json()['data']
                assert rec['word_id'] and rec['recommended_module'] == module, rec
        finally:
            with app.app_context():
                mod.db.session.add_all([mod.Collocation(**row) for row in kept])
                mod.db.session.commit()

    def test_unfinished_first_session_does_not_drop_question_types(self, app, anon_client):
        """第一节只答了释义题就离开：没答到的搭配、填词题不能当成「不复习」"""
        import app_phase as mod
        learner = _learner('planunfinished')
        self._session(anon_client, learner, 's-plan-u1', level='B', answer_types={'definition'})
        with app.app_context():
            state = mod.review_state(learner, 1)
        assert state['targets'] == {'definition': 0}
        assert state['pending'] == ['collocation', 'fill_word']
        assert not state['completed'], '还有题型没做过第一次练习，不能算达标'
        _, review_types = self._questions(anon_client, learner)
        assert set(review_types) == {'collocation', 'fill_word'}

        # 下一节答到搭配、填词：它们这时才定次数（B 档全对各 5 次）
        self._session(anon_client, learner, 's-plan-u2')
        with app.app_context():
            state = mod.review_state(learner, 1)
        assert state['targets'] == {'definition': 0, 'collocation': 5, 'fill_word': 5}
        assert state['remaining'] == {'definition': 0, 'collocation': 5, 'fill_word': 5}

    def test_late_vks_level_updates_targets(self, app, anon_client):
        """第一节练习时还没有档位，之后补写成 E：次数按 E 档重新推出"""
        import app_phase as mod
        learner = _learner('planlatevks')
        self._session(anon_client, learner, 's-plan-l1')
        assert self._plan(app, learner)[0]['collocation'] == 5
        anon_client.post('/api/learning/session/initial-level', json={'sessionId': 's-plan-l1', 'initialLevel': 'E'},
                         headers=guest_headers(learner))
        assert self._plan(app, learner)[0] == {'definition': 0, 'collocation': 2, 'fill_word': 2}

    def test_due_word_answered_perfectly_is_still_recommended(self, app, anon_client):
        """第一次全对（掌握度 1.0）的词按表 4.2 仍要复习，到期后推荐里要有它，入口与进度按计划"""
        import app_phase as mod
        learner = _learner('planperfect')
        self._session(anon_client, learner, 's-plan-p1', level='E')
        with app.app_context():
            mod.UserProgress.query.filter_by(user_id=learner, word_id=1).update(
                {'next_review_suggested': mod.datetime.utcnow() - mod.timedelta(hours=1)})
            mod.db.session.commit()
        rec = anon_client.get(f'/api/adaptive/recommendation/{learner}', headers=guest_headers(learner)).get_json()['data']
        assert rec['type'] in ('urgent_review', 'scheduled_review') and rec['word_id'] == 1, rec
        assert rec['recommended_module'] == 'exercise'
        assert rec['reviews_remaining'] == 2 and rec['review_types'] == ['collocation', 'fill_word']

    def test_due_list_says_when_the_next_review_is_and_whether_the_current_word_is_practised(self, app, anon_client):
        """首页要的两样：没有到期词时下次什么时候来；上次学的词第一轮练完没有（没练完给「接着学」）"""
        import app_phase as mod
        learner = _learner('homeresume')
        url = f'/api/review/user/{learner}/due?limit=200'
        body = anon_client.get(url, headers=guest_headers(learner)).get_json()
        assert body['data'] == [] and body['nextReviewAt'] is None and 'current' not in body
        assert body['calendar'] == {'studied': [], 'upcoming': []}
        assert 'nextWord' not in body, '只有首页要'

        def current():
            return anon_client.get(f'{url}&current=1', headers=guest_headers(learner)).get_json()

        assert current()['current'] == {'wordId': 1, 'practiced': False}, '一题都没做'
        self._session(anon_client, learner, 's-home-1', level='E', answer_types={'definition'})
        assert current()['current'] == {'wordId': 1, 'practiced': False}, '搭配、填词还没做'
        self._session(anon_client, learner, 's-home-2', level='E')
        body = current()
        assert body['current'] == {'wordId': 1, 'practiced': True}
        with app.app_context():
            stored = mod.UserProgress.query.filter_by(user_id=learner, word_id=1).one().next_review_suggested
            assert body['nextReviewAt'] == stored.strftime('%Y-%m-%d %H:%M:%S')
            assert body['calendar']['upcoming'] == [stored.strftime('%Y-%m-%d %H:%M:00')], '日历上标出要复习的日子'
            assert body['calendar']['studied'] and all(t[:10] >= '2026' for t in body['calendar']['studied']), '日历上标出练过题的日子'
            mod.UserProgress.query.filter_by(user_id=learner, word_id=1).update(
                {'next_review_suggested': mod.datetime.utcnow() - mod.timedelta(hours=1)})
            mod.db.session.commit()
        body = current()
        assert [r['word_id'] for r in body['data']] == [1] and body['nextReviewAt'] is None, '已经到期的不算下次'
        board = anon_client.get(f'/api/analytics/user/{learner}/dashboard', headers=guest_headers(learner)).get_json()['data']
        assert board['dueWordIds'] == [1] and board['nextReviewAt'] is None, '看板同一口径'
        assert board['calendar'] == body['calendar'] and body['calendar']['upcoming'] == [], '已经到期的不标成以后的复习'

    def test_home_shows_the_word_the_self_check_will_ask_about(self, app, anon_client):
        """首页摆出来的下一个新词就是自评页问的那个；只给汉字，不给拼音和意思（自评要问认不认识它）；不算一次推荐"""
        import json
        import app_phase as mod
        from sqlalchemy import text
        learner = _learner('homenext')
        headers = guest_headers(learner)
        def next_word():
            return anon_client.get(f'/api/review/user/{learner}/due?limit=200&next=1', headers=headers).get_json()['nextWord']
        first = next_word()
        assert set(first) == {'wordId', 'word'} and first['word']
        with app.app_context():
            assert mod.db.session.execute(text('SELECT COUNT(*) FROM adaptive_recommendation WHERE user_id = :u'), {'u': learner}).scalar() == 0
        asked = anon_client.get(f'/api/adaptive/recommendation/{learner}', headers=headers,
                                query_string={'context': json.dumps({'new_only': True})}).get_json()['data']
        assert (asked['word_id'], asked['word']) == (first['wordId'], first['word'])

    def test_word_left_partway_is_offered_again_until_its_first_round_is_done(self, app, anon_client):
        """学到一半去复习别的词、换设备：接着学的位置从学习会话推出，不靠只有一个的学习位置"""
        import app_phase as mod
        learner = _learner('partway')
        with app.app_context():
            added = mod.Word(pinyin='yín', definition='silver')
            mod.db.session.add(added)
            mod.db.session.flush()
            word = added.id
            mod.db.session.add_all([
                mod.Character(word_id=word, character='银', pinyin='yín', definition='silver', audio=''),
                mod.Example(word_id=word, sentence='我去银行。', pinyin='wǒ qù yínháng', translation='I’m going to the bank.', audio='')])
            mod.db.session.commit()
            assert mod.question_requirements(word), '出得了题'

        def open_step(word_id, module, level=None, days_ago=0.0, rec=None):
            started = mod.datetime.utcnow() - mod.timedelta(days=days_ago)
            assert anon_client.post('/api/learning/session/start', json={
                'sessionId': f's-partway-{word_id}-{module}-{days_ago}', 'userId': learner, 'wordId': word_id,
                'sessionType': 'exercise' if module == 'exercise' else 'learning', 'moduleType': module,
                'initialLevel': level, 'recommendationId': rec, 'startTime': started.isoformat() + 'Z',
            }, headers=guest_headers(learner)).get_json()['success']

        def due():
            return anon_client.get(f'/api/review/user/{learner}/due?limit=200', headers=guest_headers(learner)).get_json()

        def recommended():
            return anon_client.get(f'/api/adaptive/recommendation/{learner}', headers=guest_headers(learner)).get_json()['data']

        first = recommended()
        assert due()['unfinished'] is None and first['unfinished'] is None, '新来的没有'
        open_step(word, 'entrance')
        assert due()['unfinished'] is None, '只看了一眼自评不算开始学'
        with app.app_context():
            mod.db.session.add(mod.AdaptiveRecommendation(user_id=learner, recommendation_type='new_learning', target_word_id=word))
            mod.db.session.commit()
            rec_id = mod.AdaptiveRecommendation.query.filter_by(user_id=learner, target_word_id=word).order_by(
                mod.AdaptiveRecommendation.id.desc()).first().id
            hanzi = mod.get_word_hanzi(word)
        open_step(word, 'word', level='B', rec=rec_id)
        open_step(word, 'sentence')
        resume = {'wordId': word, 'word': hanzi, 'module': 'sentence', 'entryModule': 'word', 'vksLevel': 'B',
                  'recommendationId': rec_id}
        assert due()['unfinished'] == resume

        # 中间去复习了别的词：仍然记得
        self._session(anon_client, learner, 's-partway-review')
        assert due()['unfinished'] == resume
        rec = recommended()
        assert rec['type'] == 'new_learning' and rec['word_id'] == word and rec['unfinished'] == resume, '不另推一个新词'

        # 有到期的：先推复习，仍然带着学到一半的词
        with app.app_context():
            mod.UserProgress.query.filter_by(user_id=learner, word_id=1).update(
                {'next_review_suggested': mod.datetime.utcnow() - mod.timedelta(hours=1), 'consecutive_incorrect': 1})
            mod.db.session.commit()
        rec = recommended()
        assert rec['type'] == 'scheduled_review' and rec['word_id'] == 1 and rec['unfinished'] == resume
        assert due()['data'][0]['missed_last_time'] is True

        # 接着又复习了十几个别的词：仍然记得
        with app.app_context():
            others = [row.id for row in mod.db.session.query(mod.Word.id).filter(mod.Word.id != word).order_by(mod.Word.id).limit(12)]
            if len(others) < 12:
                made = [mod.Word(pinyin=f'fuxi{n}', definition='n. reviewed') for n in range(12)]
                mod.db.session.add_all(made)
                mod.db.session.commit()
                others = [row.id for row in made]
            else:
                made = []
            made = [row.id for row in made]
        for other in others:
            open_step(other, 'exercise')
        assert due()['unfinished'] == resume, '往回找得够远'
        assert recommended()['unfinished'] == resume

        def at_level(level, pair_with=None):
            """这个词换成另一级时，到期列表里 unfinished 和 current 各是什么"""
            with app.app_context():
                row = mod.db.session.get(mod.Word, word)
                before, row.hsk_level = row.hsk_level, level
                pair = None
                if pair_with is not None:
                    pair = mod.ConfusablePair(word1_id=pair_with, word2_id=word, word2_level=3)
                    target = mod.db.session.get(mod.Word, pair_with)
                    target_before, target.hsk_level = target.hsk_level, 4
                    mod.db.session.add(pair)
                mod.db.session.commit()
                pair_id = pair.id if pair else None
            try:
                got = anon_client.get(f'/api/review/user/{learner}/due?limit=200&current={word}', headers=guest_headers(learner)).get_json()
                return got['unfinished'], got['current']
            finally:
                with app.app_context():
                    mod.db.session.get(mod.Word, word).hsk_level = before
                    if pair_id:
                        mod.db.session.get(mod.Word, pair_with).hsk_level = target_before
                        mod.ConfusablePair.query.filter_by(id=pair_id).delete()
                    mod.db.session.commit()

        assert at_level(4) == (resume, {'wordId': word, 'practiced': False})
        # 选了另一级：不提这一级的词，学习位置还停在它上面的也不叫人接着学
        assert at_level(3) == (None, {'wordId': word, 'practiced': True})
        # 三级词是四级目标词的易混淆词：推荐引擎会带给四级学习者，学到一半照样接着学
        assert at_level(3, pair_with=1) == (resume, {'wordId': word, 'practiced': False})

        # 太久以前的不提
        with app.app_context():
            old = mod.datetime.utcnow() - mod.timedelta(days=mod.UNFINISHED_DAYS + 1)
            mod.LearningSession.query.filter_by(user_id=learner, word_id=word).update({'created_at': old})
            mod.db.session.commit()
        assert at_level(4) == (None, {'wordId': word, 'practiced': True})
        with app.app_context():
            if made:
                mod.LearningSession.query.filter(mod.LearningSession.word_id.in_(made)).delete()
                mod.Word.query.filter(mod.Word.id.in_(made)).delete()
            for model in (mod.Character, mod.Example):
                model.query.filter_by(word_id=word).delete()
            mod.Word.query.filter_by(id=word).delete()
            mod.db.session.commit()

    def test_word_practised_only_halfway_counts_as_unfinished(self, app, anon_client):
        """第一轮练习只答了一部分：看板和首页都说「学到一半」，做完才不提"""
        learner = _learner('halfround')
        self._session(anon_client, learner, 's-half-1', level='E', answer_types={'definition'})
        url = f'/api/adaptive/recommendation/{learner}'
        rec = anon_client.get(url, headers=guest_headers(learner)).get_json()['data']
        assert rec['word_id'] == 1 and rec['unfinished']['wordId'] == 1 and rec['unfinished']['module'] == 'exercise', rec
        self._session(anon_client, learner, 's-half-2')
        assert anon_client.get(url, headers=guest_headers(learner)).get_json()['data']['unfinished'] is None

    def test_recommendation_reason_does_not_repeat_the_title_or_show_a_percentage(self, app, anon_client):
        """看板卡片的标题已经是「New word」「Review due」：理由不再说一遍，也不写掌握度的百分比"""
        import app_phase as mod
        learner = _learner('reasontext')
        url = f'/api/adaptive/recommendation/{learner}'
        rec = anon_client.get(url, headers=guest_headers(learner)).get_json()['data']
        assert rec['type'] == 'new_learning' and rec['reason'] == '', rec
        with app.app_context():
            now = mod.datetime.utcnow()
            mod.db.session.add(mod.UserProgress(user_id=learner, word_id=1, mastery_level=0.2,
                                                next_review_suggested=now - mod.timedelta(hours=1)))
            mod.db.session.commit()
            rec = anon_client.get(url, headers=guest_headers(learner)).get_json()['data']
            assert rec['type'] == 'scheduled_review' and rec['reason'] == '', rec
            mod.UserProgress.query.filter_by(user_id=learner, word_id=1).update(
                {'mastery_level': 0.45, 'consecutive_incorrect': 2, 'last_studied': now - mod.timedelta(days=8)})
            mod.db.session.commit()
            rec = anon_client.get(url, headers=guest_headers(learner)).get_json()['data']
            assert rec['type'] == 'urgent_review' and rec['reason'] == 'You missed this word last time', rec

    def test_self_check_asks_for_a_new_word_even_with_reviews_due(self, app, anon_client):
        """自评页要新词（context.new_only）：有到期复习时也不能把学过的词当新词再自评一次"""
        import json
        import app_phase as mod
        learner = _learner('newonly')
        self._session(anon_client, learner, 's-newonly-1', level='E')
        with app.app_context():
            mod.UserProgress.query.filter_by(user_id=learner, word_id=1).update(
                {'next_review_suggested': mod.datetime.utcnow() - mod.timedelta(hours=1)})
            mod.db.session.commit()
        url = f'/api/adaptive/recommendation/{learner}'
        rec = anon_client.get(url, headers=guest_headers(learner)).get_json()['data']
        assert rec['type'] in ('urgent_review', 'scheduled_review') and rec['word_id'] == 1, '默认仍先推复习'
        context = json.dumps({'new_only': True})
        rec = anon_client.get(url, query_string={'context': context}, headers=guest_headers(learner)).get_json()['data']
        assert rec['type'] not in ('urgent_review', 'scheduled_review') and rec['word_id'] != 1, rec

    def test_extra_session_before_the_review_is_due_does_not_count(self, app, anon_client):
        """同一天另开几节练习不能把学习期的复习次数一口气扣完：没到期的那节不减次数、不重排日程"""
        learner = _learner('plansameday')
        self._session(anon_client, learner, 's-plan-sd1', level='E')
        targets, _, _, days = self._plan(app, learner)
        self._session(anon_client, learner, 's-plan-sd2', due=False)
        self._session(anon_client, learner, 's-plan-sd3', due=False)
        _, remaining, done, days_after = self._plan(app, learner)
        assert remaining == targets and done == 0
        assert abs(days_after - days) < 0.01, '没到期的练习不能推后日程'
        # 到期以后那一节照常算一次复习
        self._session(anon_client, learner, 's-plan-sd4')
        _, remaining, done, _ = self._plan(app, learner)
        assert done == 1 and remaining == {t: max(n - 1, 0) for t, n in targets.items()}

    def test_leaving_after_one_answer_keeps_the_word_available(self, app, anon_client):
        """第一节只答了一道搭配题（两道才算练过）就退出：进度没有变化，这个词现在就能接着练，不能被推后 1–3 天"""
        learner = _learner('planquitearly')
        self._session(anon_client, learner, 's-plan-q1', level='E', answer_types=set())
        questions, _ = self._questions(anon_client, learner)
        colloc = next(q for q in questions if q['type'] == 'collocation')
        anon_client.post('/api/learning/exercise/record', json=_answer_body('s-plan-q1', colloc, True),
                         headers=guest_headers(learner))
        *_, days = self._plan(app, learner)
        assert days <= 0, '没答满一种题型，日程不能推后'

    def test_unpractised_types_left_over_are_due_right_away(self, app, anon_client):
        """第一节只答了释义题：搭配、填词还没做过第一次练习，马上就能接着练（推荐、今日复习里都有这个词）"""
        import app_phase as mod
        learner = _learner('planleftover')
        self._session(anon_client, learner, 's-plan-left1', level='E', answer_types={'definition'})
        *_, days = self._plan(app, learner)
        assert days <= 0
        with app.app_context():
            due = mod.spaced_repetition.get_due_reviews(learner, 10)
        assert [r['word_id'] for r in due] == [1]

    def test_collocation_counts_only_when_both_are_answered(self, app, anon_client):
        """两道搭配题算一个整体：只答一道（对）不算练过；只答一道但错了，已经是错"""
        import app_phase as mod
        learner = _learner('plancollocpair')
        questions, _ = self._questions(anon_client, learner)
        first_colloc = next(q for q in questions if q['type'] == 'collocation')
        anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-plan-pair1', 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'initialLevel': 'E', 'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        anon_client.post('/api/learning/exercise/record', json=_answer_body('s-plan-pair1', first_colloc, True),
                         headers=guest_headers(learner))
        with app.app_context():
            state = mod.review_state(learner, 1)
            summary = mod.review_summary(state)
        assert 'collocation' not in state['targets'] and 'collocation' in state['pending']
        assert summary['reviews_remaining'] >= 1, '次数未定的题型不能显示成已掌握'

        # 复习时只答一道搭配题，也不算复习了一次搭配
        learner2 = _learner('plancollocreview')
        self._session(anon_client, learner2, 's-plan-pair2', level='E')
        self._session(anon_client, learner2, 's-plan-pair3', answer_types={'fill_word'})
        questions, _ = self._questions(anon_client, learner2)
        colloc = next(q for q in questions if q['type'] == 'collocation')
        anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-plan-pair4', 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner2))
        anon_client.post('/api/learning/exercise/record', json=_answer_body('s-plan-pair4', colloc, True),
                         headers=guest_headers(learner2))
        with app.app_context():
            state = mod.review_state(learner2, 1)
        assert state['remaining'] == {'definition': 0, 'collocation': 2, 'fill_word': 1}

    def test_generated_word_still_gets_fill_in_when_collocations_fill_the_limit(self, app, anon_client):
        """没有人工命题、搭配很多的词：5 道题里也要有填词（每种题型先各留一道），复习时要能出。
        巩固期一节要把各种题型都答到才升档，截掉填词题的词会一直升不了"""
        import app_phase as mod
        learner = _learner('plangenerated')
        with app.app_context():
            word = mod.Word(pinyin='cèshì', definition='test')
            mod.db.session.add(word)
            mod.db.session.flush()
            for char, pinyin in (('测', 'cè'), ('试', 'shì')):
                mod.db.session.add(mod.Character(character=char, pinyin=pinyin, definition='', audio='', word_id=word.id))
            for i in range(4):
                mod.db.session.add(mod.Collocation(collocation=f'测试搭配{i}', translation='t', audio='', word_id=word.id))
            mod.db.session.add(mod.Example(sentence='他们在测试新系统。', pinyin='', translation='t', audio='', word_id=word.id))
            mod.db.session.commit()
            word_id = word.id
            assert mod.question_requirements(word_id) == {'definition': 1, 'collocation': 2, 'fill_word': 1}
        data = anon_client.get(f'/api/learning/word/{word_id}/exercises', headers=guest_headers(learner)).get_json()['data']
        assert [q['type'] for q in data['questions']] == \
            ['definition', 'collocation', 'collocation', 'collocation', 'fill_word'], '每种题型各留一道，按原顺序出'

        anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-plan-gen1', 'wordId': word_id, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'initialLevel': 'D', 'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        for q in data['questions']:
            resp = anon_client.post('/api/learning/exercise/record', json=_answer_body('s-plan-gen1', q, True),
                                    headers=guest_headers(learner))
            assert resp.get_json().get('isCorrect') is True, resp.get_json()
        review = anon_client.get(f'/api/learning/word/{word_id}/exercises', headers=guest_headers(learner)).get_json()['data']
        assert 'fill_word' in {q['type'] for q in review['questions']}
        assert set(review['reviewTypes']) == {'collocation', 'fill_word'}

    def test_generated_word_climbs_in_consolidation_with_five_questions(self, app, anon_client):
        """没有人工命题、4 条搭配的词，按前端的 5 道题一路学到巩固期：答完整节能升档、日程往后排"""
        import app_phase as mod
        learner = _learner('plangenclimb')
        with app.app_context():
            # 用不会和其他测试撞上的生僻词（词表导入测试按汉字找词）
            word = mod.Word(pinyin='lùzhí', definition='test')
            mod.db.session.add(word)
            mod.db.session.flush()
            for char, pinyin in (('甪', 'lù'), ('直', 'zhí')):
                mod.db.session.add(mod.Character(character=char, pinyin=pinyin, definition='', audio='', word_id=word.id))
            for i in range(4):
                mod.db.session.add(mod.Collocation(collocation=f'甪直搭配{i}', translation='t', audio='', word_id=word.id))
            mod.db.session.add(mod.Example(sentence='我们明天去甪直。', pinyin='', translation='t', audio='', word_id=word.id))
            mod.db.session.commit()
            word_id = word.id

        def practise(session_id, level=None):
            _wait_until_due(learner)
            body = {'sessionId': session_id, 'wordId': word_id, 'sessionType': 'exercise',
                    'moduleType': 'exercise', 'startTime': '2026-01-01T10:00:00'}
            if level:
                body['initialLevel'] = level
            anon_client.post('/api/learning/session/start', json=body, headers=guest_headers(learner))
            questions = anon_client.get(f'/api/learning/word/{word_id}/exercises?limit=5',
                                        headers=guest_headers(learner)).get_json()['data']['questions']
            for q in questions:
                anon_client.post('/api/learning/exercise/record', json=_answer_body(session_id, q, True),
                                 headers=guest_headers(learner))
            with app.app_context():
                state = mod.review_state(learner, word_id)
                row = mod.UserProgress.query.filter_by(user_id=learner, word_id=word_id).one()
                return state, row.next_review_suggested

        practise('s-genclimb-1', level='E')  # 搭配、填词各复习 2 次
        practise('s-genclimb-2')
        state, first_due = practise('s-genclimb-3')
        assert state['completed'] and state['consolidation_level'] == 0, '(前提) 已达标'
        state, due = practise('s-genclimb-4')
        assert state['consolidation_level'] == 1, '答完 5 道题（含填词）就升档'
        assert due > first_due

    def test_five_questions_hold_two_collocations_and_the_fill_in(self, app, anon_client):
        """人工命题多的词：5 道题里先保证搭配两道（两道算练一次）、填词一道，再补释义"""
        import json
        import app_phase as mod
        learner = _learner('planpicktypes')
        with app.app_context():
            word = mod.Word(pinyin='chìchù', definition='test')
            mod.db.session.add(word)
            mod.db.session.flush()
            for char, pinyin in (('彳', 'chì'), ('亍', 'chù')):
                mod.db.session.add(mod.Character(character=char, pinyin=pinyin, definition='', audio='', word_id=word.id))
            kinds = ['definition'] * 3 + ['collocation'] * 2 + ['fill_word']
            for i, kind in enumerate(kinds):
                mod.db.session.add(mod.ExerciseItem(
                    word_id=word.id, question_type=kind, stem=f'stem {i}',
                    options_json=json.dumps(['彳亍', '以前', '后来', '马上'], ensure_ascii=False),
                    correct_answer='彳亍' if kind != 'fill_word' else '亍', source_deck='pytest-pick', source_slide=i))
            mod.db.session.commit()
            word_id = word.id
        data = anon_client.get(f'/api/learning/word/{word_id}/exercises?limit=5',
                               headers=guest_headers(learner)).get_json()['data']
        assert [q['type'] for q in data['questions']] == \
            ['definition', 'definition', 'collocation', 'collocation', 'fill_word']

    def test_definition_stem_does_not_show_the_answer(self, app, anon_client):
        """释义里带着用法例子的词（把 + noun + verb）：释义题的题干里不出现答案；词页上的释义、别的题型的题干不动"""
        import json
        import app_phase as mod
        with app.app_context():
            rows = []
            for authored in (True, False):
                word = mod.Word(pinyin='chìchù', definition='used before the verb (彳亍 + verb, e.g. 去彳亍)')
                mod.db.session.add(word)
                mod.db.session.flush()
                for char, pinyin in (('彳', 'chì'), ('亍', 'chù')):
                    mod.db.session.add(mod.Character(character=char, pinyin=pinyin, definition='', audio='', word_id=word.id))
                rows.append(word.id)
                for i, (kind, stem) in enumerate((('definition', word.definition), ('collocation', '( ) 彳亍'))) if authored else ():
                    mod.db.session.add(mod.ExerciseItem(
                        word_id=word.id, question_type=kind, stem=stem, correct_answer='彳亍', source_slide=i,
                        options_json=json.dumps(['彳亍', '以前'], ensure_ascii=False), source_deck='pytest-hide'))
            mod.db.session.commit()
        for word_id in rows:
            data = anon_client.get(f'/api/learning/word/{word_id}/exercises').get_json()['data']
            question = next(q for q in data['questions'] if q['type'] == 'definition')
            assert question['question'] == 'used before the verb (___ + verb, e.g. 去___)'
            assert question['correctAnswer'] == '彳亍'
            assert data['definition'] == 'used before the verb (彳亍 + verb, e.g. 去彳亍)'
        authored = anon_client.get(f'/api/learning/word/{rows[0]}/exercises').get_json()['data']['questions']
        assert [q['question'] for q in authored if q['type'] == 'collocation'] == ['( ) 彳亍']

    def test_three_questions_keep_every_type(self, app, anon_client):
        """题数上限只有 3 道时先保住每种题型：第二道搭配不挤掉填词"""
        import json
        import app_phase as mod
        learner = _learner('planpickthree')
        with app.app_context():
            word = mod.Word(pinyin='pīpí', definition='test')
            mod.db.session.add(word)
            mod.db.session.flush()
            for char, pinyin in (('丕', 'pī'), ('丌', 'jī')):
                mod.db.session.add(mod.Character(character=char, pinyin=pinyin, definition='', audio='', word_id=word.id))
            for i, kind in enumerate(['definition', 'collocation', 'collocation', 'fill_word']):
                mod.db.session.add(mod.ExerciseItem(
                    word_id=word.id, question_type=kind, stem=f'stem {i}',
                    options_json=json.dumps(['丕丌', '以前', '后来', '马上'], ensure_ascii=False),
                    correct_answer='丕丌' if kind != 'fill_word' else '丌', source_deck='pytest-pick3', source_slide=i))
            mod.db.session.commit()
            word_id = word.id
        data = anon_client.get(f'/api/learning/word/{word_id}/exercises?limit=3',
                               headers=guest_headers(learner)).get_json()['data']
        assert [q['type'] for q in data['questions']] == ['definition', 'collocation', 'fill_word']

    def test_null_mastery_due_row_does_not_break_recommendation(self, app, anon_client):
        import app_phase as mod
        learner = _learner('plannullmastery')
        with app.app_context():
            mod.db.session.add(mod.UserProgress(user_id=learner, word_id=7, mastery_level=None,
                                                next_review_suggested=mod.datetime.utcnow() - mod.timedelta(hours=1)))
            mod.db.session.commit()
        rec = anon_client.get(f'/api/adaptive/recommendation/{learner}', headers=guest_headers(learner)).get_json()['data']
        assert rec['type'] != 'system_default', rec


# ================================================
# 易混淆词辨析：解锁时机与辨析题（论文 2.2.4、3.2.4）
# ================================================

class TestBatchedLists:
    """到期复习列表、辨析词对列表：逐词要查的数据一次查齐，语句条数不随词数增加，结果与逐词计算相同"""

    @pytest.fixture(autouse=True)
    def _engine(self):
        import app_phase as mod
        if mod.spaced_repetition is None:
            pytest.skip('自适应引擎未加载')

    # 0 号有人工命题；1–5 号只有程序生成题（搭配条数、例句各不相同）；6、7 号没有单字记录（出不了题，汉字退回拼音）
    COLLOCATIONS = {1: 1, 2: 2, 4: 1, 5: 2}
    EXAMPLES = {1: ['我们在测试。'], 3: ['没有这个词。', '我们在测试。'], 4: ['我们在测试。', '没有这个词。'],
                5: ['我们在测试。']}
    REQUIREMENTS = [{'definition': 1}, {'definition': 1, 'collocation': 1, 'fill_word': 1},
                    {'definition': 1, 'collocation': 2}, {'definition': 1},
                    {'definition': 1, 'collocation': 1, 'fill_word': 1},
                    {'definition': 1, 'collocation': 2, 'fill_word': 1}, {}, {}]

    @pytest.fixture
    def words(self, app):
        """8 个测试词（见 COLLOCATIONS、EXAMPLES）；测完连同这些词上的学习数据和素材一起删掉"""
        import app_phase as mod
        with app.app_context():
            rows = [mod.Word(pinyin=f'cèshì{i}', definition=f'test word {i}') for i in range(8)]
            mod.db.session.add_all(rows)
            mod.db.session.flush()
            for i, row in enumerate(rows[:6]):
                for char in '测试':
                    mod.db.session.add(mod.Character(character=char, pinyin='', definition='', audio='', word_id=row.id))
                for n in range(self.COLLOCATIONS.get(i, 0)):
                    mod.db.session.add(mod.Collocation(collocation=f'测试搭配{n}', translation='t', audio='',
                                                       word_id=row.id))
                for sentence in self.EXAMPLES.get(i, []):
                    mod.db.session.add(mod.Example(sentence=sentence, pinyin='', translation='t', audio='',
                                                   word_id=row.id))
            mod.db.session.add(mod.ExerciseItem(word_id=rows[0].id, question_type='definition', stem='test',
                                                correct_answer='测试', source_deck='pytest-batch', source_slide=0))
            mod.db.session.commit()
            ids = [row.id for row in rows]
        yield ids
        with app.app_context():
            sessions = [sid for (sid,) in mod.db.session.query(mod.LearningSession.session_id)
                        .filter(mod.LearningSession.word_id.in_(ids)).all()]
            mod.ExerciseRecord.query.filter(mod.ExerciseRecord.session_id.in_(sessions)).delete(synchronize_session=False)
            for model in (mod.LearningSession, mod.UserProgress, mod.Character, mod.Collocation, mod.Example,
                          mod.ExerciseItem):
                model.query.filter(model.word_id.in_(ids)).delete(synchronize_session=False)
            mod.ConfusablePair.query.filter(mod.ConfusablePair.word1_id.in_(ids)).delete(synchronize_session=False)
            mod.Word.query.filter(mod.Word.id.in_(ids)).delete(synchronize_session=False)
            mod.db.session.commit()

    @staticmethod
    def _make_due(app, learner, word_ids, progress_only=()):
        """给学习者每个词一节练习、一道作答（有对有错），复习计划已到期；progress_only 里的词只有到期的进度行，没有作答"""
        import app_phase as mod
        with app.app_context():
            for word_id in progress_only:
                mod.db.session.add(mod.UserProgress(user_id=learner, word_id=word_id, mastery_level=0.2, review_count=0,
                                                    definition_attempts=2, definition_correct=1,
                                                    next_review_suggested=mod.datetime(2026, 12, 2, 9, 0)))
            for i, word_id in enumerate(word_ids):
                sid = f'{learner}-due-{word_id}'
                mod.db.session.add(mod.LearningSession(
                    session_id=sid, user_id=learner, word_id=word_id, session_type='exercise', module_type='exercise',
                    initial_level='C' if i % 2 else None, start_time=mod.datetime(2026, 12, 1, 10, 0)))
                mod.db.session.flush()
                mod.db.session.add(mod.ExerciseRecord(
                    session_id=sid, question_id=f'definition-{word_id}', question_type='definition', user_answer='x',
                    correct_answer='x', is_correct=bool(i % 3), question_start_time=mod.datetime(2026, 12, 1, 10, 0),
                    question_end_time=mod.datetime(2026, 12, 1, 10, 0, 5)))
                mod.db.session.add(mod.UserProgress(user_id=learner, word_id=word_id, mastery_level=0.4,
                                                    review_count=1,
                                                    next_review_suggested=mod.datetime(2026, 12, 2, 10, 0)))
            mod.db.session.commit()

    @staticmethod
    def _count_statements(app, monkeypatch, request):
        """请求一次，数执行了多少条 SQL（SQLAlchemy 的和推荐引擎自己开的连接都算）"""
        import app_phase as mod
        from sqlalchemy import event
        statements = []
        engine = mod.spaced_repetition.engine
        original = engine.get_connection

        def traced():
            conn = original()
            conn.set_trace_callback(statements.append)
            return conn
        monkeypatch.setattr(engine, 'get_connection', traced)
        listener = lambda *args: statements.append(args[2])
        with app.app_context():
            event.listen(mod.db.engine, 'before_cursor_execute', listener)
            try:
                resp = request()
            finally:
                event.remove(mod.db.engine, 'before_cursor_execute', listener)
        return resp, len(statements)

    def test_due_list_queries_do_not_grow_and_match_per_word(self, app, anon_client, monkeypatch, words):
        import app_phase as mod
        word_ids = words
        small, large = _learner('duebatchsmall'), _learner('duebatchlarge')
        self._make_due(app, small, word_ids[:2])
        # 8 个词：人工命题、程序生成题（各种素材）、没有单字记录的、只有进度行没有作答的都有
        self._make_due(app, large, word_ids[:5] + word_ids[7:], progress_only=word_ids[5:7])
        get = lambda learner: lambda: anon_client.get(f'/api/review/user/{learner}/due?limit=200',
                                                      headers=guest_headers(learner))
        resp_small, n_small = self._count_statements(app, monkeypatch, get(small))
        resp_large, n_large = self._count_statements(app, monkeypatch, get(large))
        assert resp_small.status_code == resp_large.status_code == 200
        assert len(resp_large.get_json()['data']) == 8
        assert n_large == n_small, f'2 个词 {n_small} 条，8 个词 {n_large} 条'
        # 每个词的复习进度与逐词单独计算的相同
        with app.app_context():
            for item in resp_large.get_json()['data']:
                state = mod.review_state(large, item['word_id'])
                if item['word_id'] in word_ids[5:7]:
                    assert state is None
                    assert item['recommended_module'] == mod.spaced_repetition.engine.determine_review_module(
                        large, item['word_id']) == 'word'
                    continue
                assert state is not None
                assert item['recommended_module'] == mod.review_entry_module(large, item['word_id'], state)
                for key, value in mod.review_summary(state).items():
                    assert item[key] == value, (item['word_id'], key)
            single = [mod.question_requirements(w) for w in word_ids]
        # 出得了哪些题型：一次查齐的与逐词查的相同，也与出题接口的条件相符
        with app.test_request_context():
            mod.prefetch_review_inputs(large, word_ids)
            batched = [mod.question_requirements(w) for w in word_ids]
        assert batched == single == self.REQUIREMENTS

    def test_due_list_limit(self, app, anon_client, words):
        learner = _learner('duelimit')
        self._make_due(app, learner, words[:3])
        due = lambda q: anon_client.get(f'/api/review/user/{learner}/due?{q}', headers=guest_headers(learner))
        assert len(due('limit=2').get_json()['data']) == 2
        assert len(due('limit=100000').get_json()['data']) == 3
        assert len(due('limit=0').get_json()['data']) == 1, '至少一条'
        bad = due('limit=abc')
        assert bad.status_code == 400 and bad.get_json()['success'] is False

    def test_due_list_without_engine_queries_do_not_grow(self, app, anon_client, monkeypatch, words):
        """推荐引擎没加载时走简化版到期列表：汉字也一次查齐，语句条数不随词数增加，汉字与逐词拼的相同"""
        import sqlite3
        import app_phase as mod
        from sqlalchemy import event
        small, large = _learner('duesimplesmall'), _learner('duesimplelarge')
        with app.app_context():
            for learner, ids in ((small, words[:2]), (large, words)):
                for word_id in ids:
                    mod.db.session.add(mod.UserProgress(user_id=learner, word_id=word_id, mastery_level=0.5,
                                                        last_studied=mod.datetime(2026, 11, 1)))
            mod.db.session.commit()
        monkeypatch.setattr(mod, 'spaced_repetition', None)
        statements = []

        def traced_connection():
            conn = sqlite3.connect(app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', ''))
            conn.set_trace_callback(statements.append)
            return conn
        monkeypatch.setattr(mod, 'get_db_connection', traced_connection)

        def count(learner):
            statements.clear()
            listener = lambda *args: statements.append(args[2])
            with app.app_context():
                event.listen(mod.db.engine, 'before_cursor_execute', listener)
                try:
                    resp = anon_client.get(f'/api/review/user/{learner}/due?limit=200', headers=guest_headers(learner))
                finally:
                    event.remove(mod.db.engine, 'before_cursor_execute', listener)
            return resp, len(statements)
        resp_small, n_small = count(small)
        resp_large, n_large = count(large)
        assert resp_small.status_code == resp_large.status_code == 200
        items = resp_large.get_json()['data']
        assert len(items) == 8
        assert n_large == n_small, f'2 个词 {n_small} 条，8 个词 {n_large} 条'
        with app.app_context():
            for item in items:
                assert item['word'] == (mod.get_word_hanzi(item['word_id']) or item['pinyin'])

    def test_pairs_list_queries_do_not_grow(self, app, anon_client, monkeypatch, words):
        import app_phase as mod
        word_ids = words
        with app.app_context():
            rows = [mod.ConfusablePair(word1_id=word_ids[i], word2_id=word_ids[i + 1], reason='r', difference='d',
                                       examples='e', tips='t', difficulty_level=3) for i in range(0, 8, 2)]
            mod.db.session.add_all(rows)
            mod.db.session.commit()
        get = lambda q: lambda: anon_client.get(f'/api/confusable/pairs?difficulty=3&{q}')
        one, n_one = self._count_statements(app, monkeypatch, get('limit=1'))
        four, n_four = self._count_statements(app, monkeypatch, get('limit=4'))
        assert len(one.get_json()['pairs']) == 1 and len(four.get_json()['pairs']) == 4
        assert n_four == n_one, f'1 对 {n_one} 条，4 对 {n_four} 条'
        # 和单个词对接口（逐词查）拼出的汉字、拼音、发音相同
        for listed in four.get_json()['pairs']:
            single = anon_client.get(f"/api/confusable/pair/{listed['id']}").get_json()['pair']
            assert listed['word1'] == single['word1'] and listed['word2'] == single['word2']
        assert len(anon_client.get('/api/confusable/pairs?difficulty=3&limit=1000').get_json()['pairs']) == 4
        assert anon_client.get('/api/confusable/pairs?difficulty=3&limit=2&offset=-5').get_json()['pairs'][0]['id'] \
            == four.get_json()['pairs'][0]['id'], 'offset 为负按 0'


class TestConfusableContrast:
    """两个词分别掌握到一定程度后才带出辨析（目标词学习期复习完，易混淆词学过并复习过一次）；辨析题全对后不再带出"""

    QUESTIONS = [
        {'question_type': 'confusable', 'stem': '我 ( ) 我这次做到了。', 'options': ['考虑', '想'], 'correct_answer': '想'},
        {'question_type': 'confusable', 'stem': '这房子可以 ( ) 。', 'options': ['想', '考虑'], 'correct_answer': '考虑'},
    ]

    @pytest.fixture(autouse=True)
    def _engine(self):
        import app_phase as mod
        if mod.spaced_repetition is None:
            pytest.skip('自适应引擎未加载')

    @pytest.fixture
    def pair(self, app):
        """在词 1 和一个新词之间建一对带辨析题的易混淆词，测完删掉"""
        import json
        import app_phase as mod
        with app.app_context():
            other = mod.Word(pinyin='xiǎng', definition='v. to think')
            mod.db.session.add(other)
            mod.db.session.flush()
            mod.db.session.add(mod.Character(character='想', pinyin='xiǎng', definition='', audio='', word_id=other.id))
            row = mod.ConfusablePair(word1_id=1, word2_id=other.id, reason='r', difference='d', examples='e', tips='t',
                                     difficulty_level=2, questions=json.dumps(self.QUESTIONS, ensure_ascii=False))
            mod.db.session.add(row)
            mod.db.session.commit()
            ids = (row.id, other.id)
        yield ids
        with app.app_context():
            mod.ConfusableExerciseRecord.query.filter_by(pair_id=ids[0]).delete()
            mod.db.session.delete(mod.db.session.get(mod.ConfusablePair, ids[0]))
            mod.Character.query.filter_by(word_id=ids[1]).delete()
            mod.db.session.delete(mod.db.session.get(mod.Word, ids[1]))
            mod.db.session.commit()

    def _practise(self, client, learner, word_id, session_id, correct=True):
        """一节练习：词 1 按出题接口全部作答（VKS 选 E，答对时表 4.2 复习 2 次达标）；没有素材的词答一道就算练过。
        每节都在上一节排的复习到期以后做"""
        _wait_until_due(learner)
        client.post('/api/learning/session/start', json={
            'sessionId': session_id, 'wordId': word_id, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'initialLevel': 'E', 'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        data = client.get(f'/api/learning/word/{word_id}/exercises?limit=10',
                          headers=guest_headers(learner)).get_json()['data']
        for question in data['questions']:
            resp = client.post('/api/learning/exercise/record', json=_answer_body(session_id, question, correct),
                               headers=guest_headers(learner))
            assert resp.get_json().get('isCorrect') is correct, resp.get_json()

    def _unlock(self, client, learner, prefix, *others):
        """目标词（词 1）学习期复习完：学 1 次 + 复习 2 次；其他词学过并复习过一次"""
        for n, word in enumerate((1, 1, 1) + tuple(w for w in others for _ in range(2))):
            self._practise(client, learner, word, f'{prefix}{n}')

    def _offered(self, client, learner):
        return client.get('/api/confusable/for-word/1', headers=guest_headers(learner)).get_json()['pair_id']

    def _answer(self, client, learner, pair_id, index, correct, questions=None, attempt_id=None, answer=None):
        import uuid
        from confusable_api import question_version
        q = (questions or self.QUESTIONS)[index]
        if answer is None:
            answer = q['correct_answer'] if correct else next(o for o in q['options'] if o != q['correct_answer'])
        return client.post('/api/confusable/exercise/record', headers=guest_headers(learner), json={
            'pair_id': pair_id, 'question_index': index, 'question_version': question_version(q), 'user_answer': answer,
            'response_time': 2.0, 'attempt_id': attempt_id or uuid.uuid4().hex})

    def test_offered_only_after_both_words_were_reviewed(self, anon_client, pair):
        pair_id, other = pair
        learner = _learner('contrastunlock')
        assert self._offered(anon_client, learner) is None, '还没学过，不带出'
        self._practise(anon_client, learner, 1, 's-contrast-1')
        self._practise(anon_client, learner, other, 's-contrast-o1')
        assert self._offered(anon_client, learner) is None, '刚学完第一次（论文：先分开学）'
        self._practise(anon_client, learner, 1, 's-contrast-2')
        self._practise(anon_client, learner, other, 's-contrast-o2')
        assert self._offered(anon_client, learner) is None, '目标词只复习了 1 次，学习期（E 档 2 次）还没复习完'
        self._practise(anon_client, learner, 1, 's-contrast-3')
        assert self._offered(anon_client, learner) == pair_id, '目标词复习完、易混淆词复习过一次'
        assert anon_client.get('/api/confusable/for-word/1').get_json()['pair_id'] is None, '认不出身份时不带出'

    def test_confusable_word_needs_one_review(self, app, anon_client, pair):
        import app_phase as mod
        pair_id, other = pair
        with app.app_context():
            # 有了字才出得了释义题；第一次答错要复习 6 次，学过一次时还没复习完
            char = mod.Character(character='想', pinyin='xiǎng', definition='to think', audio='', word_id=other)
            mod.db.session.add(char)
            mod.db.session.commit()
            char_id = char.id
        try:
            learner = _learner('contrastconfusable')
            for n in range(3):
                self._practise(anon_client, learner, 1, f's-contrast-t{n}')
            self._practise(anon_client, learner, other, 's-contrast-t3', correct=False)
            assert self._offered(anon_client, learner) is None, '目标词复习完了，易混淆词只学过一次'
            self._practise(anon_client, learner, other, 's-contrast-t4')
            assert self._offered(anon_client, learner) == pair_id
        finally:
            with app.app_context():
                mod.db.session.delete(mod.db.session.get(mod.Character, char_id))
                mod.db.session.commit()

    def test_confusable_word_done_on_first_practice_still_needs_a_review(self, anon_client, pair):
        # 没有素材的词第一次练习就达标（没有要复习的题型），但还没复习过
        pair_id, other = pair
        learner = _learner('contrastnoreview')
        for n in range(3):
            self._practise(anon_client, learner, 1, f's-contrast-n{n}')
        self._practise(anon_client, learner, other, 's-contrast-n3')
        assert self._offered(anon_client, learner) is None, '易混淆词达标了，但一次都没复习'
        self._practise(anon_client, learner, other, 's-contrast-n4')
        assert self._offered(anon_client, learner) == pair_id, '达标以后又练过一次，算复习过'

    def test_hsk4_confusable_must_finish_its_learning_phase(self, app, anon_client, pair):
        import app_phase as mod
        pair_id, other = pair
        with app.app_context():
            mod.db.session.get(mod.ConfusablePair, pair_id).word2_level = 4
            # 有了字才出得了释义题；第一次答错要复习 6 次
            char = mod.Character(character='想', pinyin='xiǎng', definition='to think', audio='', word_id=other)
            mod.db.session.add(char)
            mod.db.session.commit()
            char_id = char.id
        try:
            learner = _learner('contrasthsk4')
            for n in range(3):
                self._practise(anon_client, learner, 1, f's-contrast-h{n}')
            self._practise(anon_client, learner, other, 's-contrast-h3', correct=False)
            for n in range(4, 9):
                self._practise(anon_client, learner, other, f's-contrast-h{n}')
            assert self._offered(anon_client, learner) is None, '四级的易混淆词复习了 5 次，还差 1 次'
            self._practise(anon_client, learner, other, 's-contrast-h9')
            assert self._offered(anon_client, learner) == pair_id, '两个四级词都学习期复习完'
        finally:
            with app.app_context():
                mod.db.session.delete(mod.db.session.get(mod.Character, char_id))
                mod.db.session.get(mod.ConfusablePair, pair_id).word2_level = None
                mod.db.session.commit()

    def test_passing_the_quiz_stops_offering_until_a_wrong_answer(self, anon_client, pair):
        pair_id, other = pair
        learner = _learner('contrastpass')
        self._unlock(anon_client, learner, 's-contrast-p', other)
        assert self._offered(anon_client, learner) == pair_id
        self._answer(anon_client, learner, pair_id, 0, True)
        self._answer(anon_client, learner, pair_id, 0, True)
        assert self._offered(anon_client, learner) == pair_id, '同一题答对两次不算过关，第 2 题还没答'
        self._answer(anon_client, learner, pair_id, 1, True)
        assert self._offered(anon_client, learner) is None, '每道题最近一次都对，不再带出'
        self._answer(anon_client, learner, pair_id, 1, False)
        assert self._offered(anon_client, learner) == pair_id, '有题最近一次答错，下次再带出'

    def test_reports_whether_the_pair_was_attempted(self, anon_client, pair):
        pair_id, other = pair
        learner = _learner('contrastattempted')
        self._unlock(anon_client, learner, 's-contrast-a', other)
        get = lambda: anon_client.get('/api/confusable/for-word/1', headers=guest_headers(learner)).get_json()
        assert get() == {'success': True, 'pair_id': pair_id, 'attempted': False}
        self._answer(anon_client, learner, pair_id, 0, False)
        assert get() == {'success': True, 'pair_id': pair_id, 'attempted': True}, '做过没全对：再带出时直接展开讲解'

    def test_server_judges_answers_and_validates_input(self, app, anon_client, pair):
        import app_phase as mod
        pair_id, other = pair
        learner = _learner('contrastjudge')
        self._unlock(anon_client, learner, 's-contrast-j', other)
        from confusable_api import question_version
        v = question_version(self.QUESTIONS[0])
        post = lambda body: anon_client.post('/api/confusable/exercise/record', json=body, headers=guest_headers(learner))
        wrong = post({'pair_id': pair_id, 'question_index': 0, 'question_version': v, 'user_answer': '考虑', 'is_correct': True})
        assert wrong.status_code == 200 and wrong.get_json()['is_correct'] is False, '客户端报的对错不用'
        assert wrong.get_json()['correct_answer'] == '想'
        assert post({'pair_id': 99999, 'question_index': 0, 'question_version': v, 'user_answer': '想'}).status_code == 404
        assert post({'pair_id': pair_id, 'question_index': 5, 'question_version': v, 'user_answer': '想'}).status_code == 409, '题目撤下了'
        assert post({'pair_id': pair_id, 'question_index': 0, 'question_version': v, 'user_answer': '别的'}).status_code == 400
        assert post({'pair_id': pair_id, 'question_index': 0, 'question_version': 'old', 'user_answer': '想'}).status_code == 409
        assert post({'pair_id': str(pair_id), 'is_correct': True}).status_code == 400
        assert post({'pair_id': pair_id, 'is_correct': True, 'response_time': True}).status_code == 400
        assert post({'pair_id': pair_id, 'is_correct': True, 'response_time': -1}).status_code == 400
        assert anon_client.post('/api/confusable/exercise/record', json=[1], headers=guest_headers(learner)).status_code == 400
        # 重试沿用同一个作答编号：只记一条，返回当时的结果
        for _ in range(2):
            resp = self._answer(anon_client, learner, pair_id, 1, False, attempt_id='retry-1')
            assert resp.status_code == 200 and resp.get_json()['is_correct'] is False
        with app.app_context():
            assert mod.ConfusableExerciseRecord.query.filter_by(user_id=learner, attempt_id='retry-1').count() == 1
        # 同一个编号换了答案：冲突，不能报告保存成功
        conflict = self._answer(anon_client, learner, pair_id, 1, True, attempt_id='retry-1')
        assert conflict.status_code == 409 and conflict.get_json()['code'] == 'ATTEMPT_CONFLICT'

    def test_answers_before_unlock_are_not_recorded(self, app, anon_client, pair):
        """直接打开辨析页、两个词还没分别学到位时作答：回 403 CONTRAST_LOCKED（带上对错和答案供页面显示），不入库；
        这时答对的不能算过关，否则真到解锁时这一对就不再带出"""
        import app_phase as mod
        pair_id, other = pair
        learner = _learner('contrastearly')
        for index in range(len(self.QUESTIONS)):
            resp = self._answer(anon_client, learner, pair_id, index, True)
            body = resp.get_json()
            assert resp.status_code == 403 and body['code'] == 'CONTRAST_LOCKED', body
            assert body['is_correct'] is True and body['correct_answer'] == self.QUESTIONS[index]['correct_answer']
        # 格式不对、题目改过照旧先报这些错
        assert self._answer(anon_client, learner, pair_id, 0, True, answer='别的').status_code == 400
        # 不带题号的旧调用（只报对错）也要等解锁，不能直接调接口记进辨析统计
        legacy = anon_client.post('/api/confusable/exercise/record', json={'pair_id': pair_id, 'is_correct': True},
                                  headers=guest_headers(learner))
        assert legacy.status_code == 403 and legacy.get_json()['code'] == 'CONTRAST_LOCKED', legacy.get_json()
        with app.app_context():
            assert mod.ConfusableExerciseRecord.query.filter_by(user_id=learner).count() == 0
        self._unlock(anon_client, learner, 's-contrast-e', other)
        assert self._offered(anon_client, learner) == pair_id, '解锁前答对的不算，解锁后照常带出'
        assert self._answer(anon_client, learner, pair_id, 0, True).status_code == 200
        with app.app_context():
            assert mod.ConfusableExerciseRecord.query.filter_by(user_id=learner).count() == 1
            # 原生 SQL 写入也要带上作答时间（以前一直是空的）
            assert mod.ConfusableExerciseRecord.query.filter_by(user_id=learner).one().created_at is not None
        # 解锁以后，不带题号的旧调用照常记下（也带作答时间）
        legacy = anon_client.post('/api/confusable/exercise/record', json={'pair_id': pair_id, 'is_correct': False},
                                  headers=guest_headers(learner))
        assert legacy.status_code == 200, legacy.get_json()
        with app.app_context():
            rows = mod.ConfusableExerciseRecord.query.filter_by(user_id=learner, question_index=None).all()
            assert len(rows) == 1 and rows[0].created_at is not None
            mod.db.session.delete(rows[0])
            mod.db.session.commit()

        # 存好了、响应却丢了，重试前又不满足解锁了（删掉目标词的学习记录来模拟）：
        # 同一编号的重试按重试答「存好了」，内容不同的照旧 409，新的作答才回 403
        assert self._answer(anon_client, learner, pair_id, 1, True, attempt_id='early-retry').status_code == 200
        from sqlalchemy import text
        with app.app_context():
            params = {'u': learner}
            mod.db.session.execute(text("DELETE FROM exercise_record WHERE session_id IN "
                                        "(SELECT session_id FROM learning_session WHERE user_id = :u AND word_id = 1)"),
                                   params)
            mod.db.session.execute(text("DELETE FROM learning_session WHERE user_id = :u AND word_id = 1"), params)
            mod.db.session.commit()
        retry = self._answer(anon_client, learner, pair_id, 1, True, attempt_id='early-retry')
        assert retry.status_code == 200 and retry.get_json()['is_correct'] is True, retry.get_json()
        conflict = self._answer(anon_client, learner, pair_id, 1, False, attempt_id='early-retry')
        assert conflict.status_code == 409 and conflict.get_json()['code'] == 'ATTEMPT_CONFLICT'
        fresh = self._answer(anon_client, learner, pair_id, 1, True)
        assert fresh.status_code == 403 and fresh.get_json()['code'] == 'CONTRAST_LOCKED'
        with app.app_context():
            assert mod.ConfusableExerciseRecord.query.filter_by(user_id=learner).count() == 2

    def test_expired_sign_in_is_not_answered_as_the_guest(self, app, pair):
        """网页登录凭证在页面开着时失效（过期、在别的设备上退出了），浏览器里还有访客 cookie：
        辨析作答不能改按访客认人（记进访客档案，或者说访客「还没复习完」），回 401"""
        import uuid
        import app_phase as mod
        from confusable_api import question_version
        pair_id, other = pair
        learner = _learner('contrastexpired')
        self._unlock(app.test_client(), learner, 's-contrast-x', other)
        browser = app.test_client()
        browser.set_cookie('guest_id', learner)
        q = self.QUESTIONS[0]
        body = lambda: {'pair_id': pair_id, 'question_index': 0, 'question_version': question_version(q),
                        'user_answer': q['correct_answer'], 'attempt_id': uuid.uuid4().hex}
        stale = browser.post('/api/confusable/exercise/record', json=body(),
                             headers={'X-Session-Token': 'expired-or-revoked-token'})
        assert stale.status_code == 401 and stale.get_json()['code'] == 'SESSION_EXPIRED', stale.get_json()
        with app.app_context():
            assert mod.ConfusableExerciseRecord.query.filter_by(user_id=learner).count() == 0
        # 不带登录凭证的访客照常按访客 cookie 记
        assert browser.post('/api/confusable/exercise/record', json=body()).status_code == 200
        with app.app_context():
            assert mod.ConfusableExerciseRecord.query.filter_by(user_id=learner).count() == 1

    def test_unverifiable_sign_in_is_not_answered_as_the_guest(self, app, pair, monkeypatch):
        """认证模块加载不了（部署出错），登录凭证验不了：辨析作答回 503 等恢复，不按访客 cookie 记"""
        import uuid
        import app_phase as mod
        import user_data_isolation
        from confusable_api import question_version
        pair_id, other = pair
        learner = _learner('contrastnoauth')
        self._unlock(app.test_client(), learner, 's-contrast-noauth', other)
        browser = app.test_client()
        browser.set_cookie('guest_id', learner)
        monkeypatch.setattr(user_data_isolation, 'get_auth_manager', lambda: None)
        q = self.QUESTIONS[0]
        body = lambda: {'pair_id': pair_id, 'question_index': 0, 'question_version': question_version(q),
                        'user_answer': q['correct_answer'], 'attempt_id': uuid.uuid4().hex}
        resp = browser.post('/api/confusable/exercise/record', json=body(), headers={'X-Session-Token': 'some-token'})
        assert resp.status_code == 503 and resp.get_json()['code'] == 'AUTH_UNAVAILABLE', resp.get_json()
        with app.app_context():
            assert mod.ConfusableExerciseRecord.query.filter_by(user_id=learner).count() == 0
        assert browser.post('/api/confusable/exercise/record', json=body()).status_code == 200, '访客照常'

    def test_paused_when_schema_is_not_ready(self, anon_client, pair, monkeypatch):
        import app_phase as mod
        pair_id, other = pair
        learner = _learner('contrastpaused')
        self._unlock(anon_client, learner, 's-contrast-z', other)
        monkeypatch.setattr(mod, 'CONTRAST_SCHEMA_READY', False)
        assert self._offered(anon_client, learner) is None
        assert self._answer(anon_client, learner, pair_id, 0, True).status_code == 503

    def test_changed_question_must_be_answered_again(self, app, anon_client, pair):
        import json
        import app_phase as mod
        pair_id, other = pair
        learner = _learner('contrastchanged')
        self._unlock(anon_client, learner, 's-contrast-c', other)
        self._answer(anon_client, learner, pair_id, 0, True)
        self._answer(anon_client, learner, pair_id, 1, True)
        assert self._offered(anon_client, learner) is None
        changed = [dict(self.QUESTIONS[0]), dict(self.QUESTIONS[1], stem='这件事我得 ( ) 一下。')]
        with app.app_context():
            mod.db.session.get(mod.ConfusablePair, pair_id).questions = json.dumps(changed, ensure_ascii=False)
            mod.db.session.commit()
        assert self._offered(anon_client, learner) == pair_id, '第 2 题改过了，以前的作答不算'
        self._answer(anon_client, learner, pair_id, 1, True, questions=changed)
        assert self._offered(anon_client, learner) is None
        # 只改答案（题干不变）也算改过：第 1 题以前答的「想」不再算对
        changed[0] = dict(changed[0], correct_answer='考虑')
        with app.app_context():
            mod.db.session.get(mod.ConfusablePair, pair_id).questions = json.dumps(changed, ensure_ascii=False)
            mod.db.session.commit()
        assert self._offered(anon_client, learner) == pair_id

    def test_pairs_with_questions_come_before_old_pairs_without(self, app, anon_client, pair):
        import app_phase as mod
        pair_id, other = pair
        with app.app_context():
            # 词 1 另有一对编号更小、没有辨析题的旧词对
            third = mod.Word(pinyin='kàn', definition='v. to look')
            mod.db.session.add(third)
            mod.db.session.flush()
            mod.db.session.add(mod.Character(character='看', pinyin='kàn', definition='', audio='', word_id=third.id))
            # 编号 0：比带题的词对小，只按编号排就会先带出它
            old = mod.ConfusablePair(id=0, word1_id=third.id, word2_id=1,
                                     reason='r', difference='d', examples='e', tips='t', difficulty_level=1)
            mod.db.session.add(old)
            mod.db.session.commit()
            old_id, third_id = old.id, third.id
        assert old_id < pair_id
        try:
            learner = _learner('contrastorder')
            self._unlock(anon_client, learner, 's-contrast-r', other, third_id)
            assert self._offered(anon_client, learner) == pair_id, '有题、没过关的优先'
            self._answer(anon_client, learner, pair_id, 0, True)
            self._answer(anon_client, learner, pair_id, 1, True)
            assert self._offered(anon_client, learner) == old_id, '过关后才轮到没有题的旧词对'
        finally:
            with app.app_context():
                mod.db.session.delete(mod.db.session.get(mod.ConfusablePair, old_id))
                mod.Character.query.filter_by(word_id=third_id).delete()
                mod.db.session.delete(mod.db.session.get(mod.Word, third_id))
                mod.db.session.commit()

    def test_pair_payload_includes_questions(self, client, pair):
        pair_id, _ = pair
        data = client.get(f'/api/confusable/pair/{pair_id}').get_json()
        from confusable_api import question_version
        assert data['pair']['questions'] == [dict(q, version=question_version(q)) for q in self.QUESTIONS]
        listed = client.get('/api/confusable/pairs?limit=50').get_json()['pairs']
        assert all(isinstance(p['questions'], list) for p in listed)


class TestHsk4BatchImport:
    """学习资料制作第 7 步的素材：只导入作者已审核的批次；重复导入不重复插入；重新审核后的修改能同步"""

    def _word(self, hanzi, chars, definition='v. to think'):
        return {
            'hanzi': hanzi, 'pinyin': 'p', 'definition': definition,
            'characters': [{'character': c, 'pinyin': 'p', 'definition': 'd'} for c in chars],
            'collocations': [{'collocation': f'认真（三级） {hanzi}', 'translation': 'carefully'}],
            'examples': [{'sentence': f'我{hanzi}。', 'pinyin': 'p', 'translation': 'v1'}],
            'exercises': [
                # 两个词的释义题题干相同：不能被当成同一道题
                {'question_type': 'definition', 'stem': definition, 'options': [hanzi, '老师', '明天', '书'], 'correct_answer': hanzi},
                {'question_type': 'fill_word', 'stem': f'我{chars[0]} ( ) 。', 'options': [], 'correct_answer': chars[1]},
            ],
        }

    def _write(self, path, status, words, pairs=()):
        import json
        path.write_text(json.dumps({'batch': '测试批', 'status': status, 'words': words,
                                    'confusable_pairs': list(pairs)}, ensure_ascii=False), encoding='utf-8')

    def _items(self, conn, hanzi):
        return conn.execute("SELECT question_type, correct_answer FROM exercise_item WHERE source_deck = ? ORDER BY source_slide",
                            (f'HSK4 测试批 {hanzi}',)).fetchall()

    def test_only_reviewed_batches_idempotent_and_synced(self, app, tmp_path, monkeypatch):
        import sqlite3
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as imp  # pyrefly: ignore  # 运行时动态路径
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        monkeypatch.setattr(imp, 'BATCH_DIR', tmp_path)
        path = tmp_path / '测试批.json'
        words = [self._word('测验', '测验'), self._word('思索', '思索')]
        self._write(path, '待审核', words)
        assert imp.import_into(db) == (0, 0, 0, 0), '待审核的批次不导入'
        self._write(path, imp.APPROVED, words)
        assert imp.import_into(db) == (2, 0, 4, 0), '两个词的题干相同也各自导入'
        assert imp.import_into(db) == (0, 0, 0, 0), '重复导入不重复插入'

        # 重新审核：改了答案、撤下填字题、改了例句翻译
        words[0]['exercises'][0]['options'] = ['测验', '老师', '明天', '笔']
        words[0]['exercises'].pop()
        words[0]['examples'][0]['translation'] = 'v2'
        self._write(path, imp.APPROVED, words)
        d = imp.import_details(db)
        assert (d['items_updated'], d['items_removed'], d['items_added']) == (1, 1, 0)
        conn = sqlite3.connect(db)
        try:
            assert self._items(conn, '测验') == [('definition', '测验')]
            assert len(self._items(conn, '思索')) == 2
            word_id = imp.hanzi_map(conn)['测验']
            assert conn.execute('SELECT translation FROM example WHERE word_id = ?', (word_id,)).fetchall() == [('v2',)]
        finally:
            conn.close()
        data = app.test_client().get(f'/api/learning/word/{word_id}/exercises?limit=10').get_json()['data']
        assert data['source'] == 'authored' and [q['type'] for q in data['questions']] == ['definition']

    def test_hsk3_batch_with_same_name_is_separate(self, app, tmp_path, monkeypatch):
        """三级批次和四级批次同名（都叫「测试批」）：归属、练习题来源分开记，互不当成自己的词同步"""
        import sqlite3
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as imp  # pyrefly: ignore  # 运行时动态路径
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        hsk4, hsk3 = tmp_path / 'hsk4', tmp_path / 'hsk3'
        hsk4.mkdir()
        hsk3.mkdir()
        monkeypatch.setattr(imp, 'BATCH_DIR', hsk4)
        monkeypatch.setattr(imp, 'HSK3_BATCH_DIR', hsk3)
        self._write(hsk4 / '测试批.json', imp.APPROVED, [self._word('戊己', '戊己')])
        self._write(hsk3 / '测试批.json', imp.APPROVED, [self._word('庚辛', '庚辛'), self._word('戊己', '戊己')])
        assert imp.import_into(db) == (1, 0, 2, 0)
        assert imp.import_into(db, level=3) == (1, 1, 2, 0), '四级批次的词，三级批次不动'
        assert imp.import_into(db, level=3) == (0, 1, 0, 0), '重复导入不重复插入'
        conn = sqlite3.connect(db)
        try:
            ids = imp.hanzi_map(conn)
            assert imp.owners(conn, 'word')[ids['庚辛']] == 'HSK3 测试批'
            assert imp.owners(conn, 'word')[ids['戊己']] == '测试批'
            decks = {d for (d,) in conn.execute("SELECT DISTINCT source_deck FROM exercise_item WHERE source_deck LIKE '% 戊己' OR source_deck LIKE '% 庚辛'")}
            assert decks == {'HSK4 测试批 戊己', 'HSK3 测试批 庚辛'}
        finally:
            conn.close()

    def test_pairs_whose_words_come_from_later_batches(self, app, tmp_path, monkeypatch):
        """词对里的词可能是后面的批次、或三级批次才新增的：同一次启动就要导入（以前靠 python app_phase.py
        跑的第二遍初始化才补上）"""
        import json
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as imp  # pyrefly: ignore  # 运行时动态路径
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        hsk4, hsk3 = tmp_path / 'hsk4', tmp_path / 'hsk3'
        hsk4.mkdir()
        hsk3.mkdir()
        monkeypatch.setattr(imp, 'BATCH_DIR', hsk4)
        monkeypatch.setattr(imp, 'HSK3_BATCH_DIR', hsk3)
        q = [{'question_type': 'confusable', 'stem': '我 ( ) 。', 'options': ['寅卯', '辰巳'], 'correct_answer': '寅卯'}]

        def pair(a, b):
            return {'word1': a, 'word2': b, 'reason': 'r', 'difference': 'd', 'examples': 'e', 'tips': 't',
                    'difficulty_level': 2, 'questions': q, 'word2_level': 4}

        def write(path, name, words, pairs):
            path.write_text(json.dumps({'batch': name, 'status': imp.APPROVED, 'words': words, 'confusable_pairs': pairs},
                                       ensure_ascii=False), encoding='utf-8')

        # 四级第01批的词对要用第02批的词；第02批的词对要用三级批次的词
        write(hsk4 / '第01批.json', '第01批', [self._word('寅卯', '寅卯')], [pair('寅卯', '辰巳')])
        write(hsk4 / '第02批.json', '第02批', [self._word('辰巳', '辰巳')], [pair('辰巳', '午未')])
        write(hsk3 / '第01批.json', '第01批', [self._word('午未', '午未')], [])
        assert imp.import_details(db)['pairs_added'] == 1, '同一等级里后面批次的词：一次导入'
        assert imp.import_into(db, level=3)[0] == 1
        assert imp.import_pairs_into(db, level=4) == 1, '三级批次的词进库之后，补上四级的词对'
        assert imp.import_pairs_into(db, level=4) == 0, '再跑不变'

    def test_owned_words_without_approved_source_are_reported(self, app, tmp_path, monkeypatch):
        """归属批次的词在审核通过的素材里找不到（素材没传、撤回审核、从批次里删了）：
        导入不再同步，启动时要报出来"""
        import sqlite3
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as imp  # pyrefly: ignore  # 运行时动态路径
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        hsk4, hsk3 = tmp_path / 'hsk4', tmp_path / 'hsk3'
        hsk4.mkdir()
        hsk3.mkdir()
        monkeypatch.setattr(imp, 'BATCH_DIR', hsk4)
        monkeypatch.setattr(imp, 'HSK3_BATCH_DIR', hsk3)
        words = [self._word('壬癸', '壬癸'), self._word('子丑', '子丑')]
        self._write(hsk4 / '测试批.json', imp.APPROVED, words)
        assert imp.import_into(db)[0] == 2
        conn = sqlite3.connect(db)
        ids = imp.hanzi_map(conn)
        conn.close()
        mine = {ids['壬癸'], ids['子丑']}

        def unsourced():
            return {h for wid, h, batch in imp.unsourced_words(db) if wid in mine}

        assert unsourced() == set()
        self._write(hsk4 / '测试批.json', imp.APPROVED, words[:1])
        assert unsourced() == {'子丑'}, '词从批次里删了'
        self._write(hsk4 / '测试批.json', '待审核', words)
        assert unsourced() == {'壬癸', '子丑'}, '批次撤回审核'
        (hsk4 / '测试批.json').unlink()
        self._write(hsk3 / '测试批.json', imp.APPROVED, words)
        assert unsourced() == {'壬癸', '子丑'}, '同名的三级批次不是它们的来源'

    def test_frequency_tiers_follow_the_word_list(self, app, tmp_path):
        """词频排名、档位和等级按汉字写进词库（批次的词、论文词库的旧词都写），三级、四级两张表都读，
        不在表里的词清空；重复运行不改动"""
        import sqlite3
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as imp  # pyrefly: ignore  # 运行时动态路径
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        tiers = tmp_path / 'tiers.csv'
        tiers.write_text('rank,word,tier\n7,发生,中频\n', encoding='utf-8')
        conn = sqlite3.connect(db)
        other = next(h for h in imp.hanzi_map(conn) if h != '发生')  # 随便一个词库里的词，当作三级词
        conn.close()
        hsk3 = tmp_path / 'hsk3.csv'
        hsk3.write_text(f'rank,word,tier\n2,{other},高频\n', encoding='utf-8')
        try:
            assert imp.apply_frequency_tiers(db, tiers, hsk3) > 0
            assert imp.apply_frequency_tiers(db, tiers, hsk3) == 0
            conn = sqlite3.connect(db)
            try:
                ids = imp.hanzi_map(conn)
                row = 'SELECT freq_rank, freq_tier, hsk_level FROM word WHERE id = ?'
                assert conn.execute(row, (ids['发生'],)).fetchone() == (7, '中频', 4)
                assert conn.execute(row, (ids[other],)).fetchone() == (2, '高频', 3)
                assert conn.execute('SELECT COUNT(*) FROM word WHERE freq_tier IS NOT NULL').fetchone()[0] == 2
            finally:
                conn.close()
            # 哪张表没了或是空的：不同步，已有的排名、档位、等级不动（否则那一级的词全被清空）
            empty = tmp_path / 'empty.csv'
            empty.write_text('rank,word,tier\n', encoding='utf-8')
            assert imp.apply_frequency_tiers(db, tiers, tmp_path / 'missing.csv') == 0
            assert imp.apply_frequency_tiers(db, empty, hsk3) == 0
            conn = sqlite3.connect(db)
            try:
                assert conn.execute(row, (ids['发生'],)).fetchone() == (7, '中频', 4)
                assert conn.execute(row, (ids[other],)).fetchone() == (2, '高频', 3)
            finally:
                conn.close()
        finally:
            imp.apply_frequency_tiers(db)  # 恢复成真实词表，别的测试照常

    def test_old_pair_keeps_its_text_and_batch_pair_is_synced(self, app, tmp_path, monkeypatch):
        import json
        import sqlite3
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as imp  # pyrefly: ignore  # 运行时动态路径
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        monkeypatch.setattr(imp, 'BATCH_DIR', tmp_path)
        path = tmp_path / '辨析批.json'
        q = [{'question_type': 'confusable', 'stem': '我 ( ) 。', 'options': ['甲乙', '丙丁'], 'correct_answer': '甲乙'}]
        old_pair = {'word1': '甲乙', 'word2': '丙丁', 'reason': 'new', 'difference': 'd', 'examples': 'e', 'tips': 't',
                    'difficulty_level': 2, 'questions': q}
        new_pair = dict(old_pair, word1='揣摩', word2='推敲', reason='batch', word2_level=4)
        words = [self._word('揣摩', '揣摩'), self._word('推敲', '推敲')]
        write = lambda: path.write_text(json.dumps({'batch': '辨析批', 'status': imp.APPROVED, 'words': words,
                                                    'confusable_pairs': [old_pair, new_pair]}, ensure_ascii=False),
                                        encoding='utf-8')
        conn = sqlite3.connect(db)
        try:
            # 词库里已有、不归属任何批次的旧词对（没有辨析题）
            ids = []
            for chars in ('甲乙', '丙丁'):
                wid = conn.execute("INSERT INTO word (pinyin, definition) VALUES ('p', 'd')").lastrowid
                conn.executemany('INSERT INTO character (character, pinyin, definition, audio, word_id) VALUES (?, ?, ?, ?, ?)',
                                 [(c, 'p', 'd', '', wid) for c in chars])
                ids.append(wid)
            conn.execute("INSERT INTO confusable_pairs (word1_id, word2_id, reason, difference, examples, tips, difficulty_level) "
                         "VALUES (?, ?, 'old', 'd', 'e', 't', 1)", ids)
            conn.commit()
        finally:
            conn.close()
        write()
        first = imp.import_details(db)
        assert (first['pairs_added'], first['pairs_updated']) == (1, 1), '新词对插入，旧词对补题'
        old_pair['reason'], new_pair['reason'] = 'newer', 'batch v2'
        write()
        assert imp.import_details(db)['pairs_updated'] == 1, '只有归属批次的词对被同步'
        conn = sqlite3.connect(db)
        try:
            reason, questions = conn.execute('SELECT reason, questions FROM confusable_pairs WHERE word1_id = ?', (ids[0],)).fetchone()
            assert reason == 'old', '旧词对的讲解保持原样，补题以后也不被覆盖'
            assert json.loads(questions) == q
        finally:
            conn.close()
        # 补上的题由这个批次继续同步：撤下题目也能生效
        old_pair['questions'] = []
        write()
        assert imp.import_details(db)['pairs_updated'] == 1
        conn = sqlite3.connect(db)
        try:
            reason, questions = conn.execute('SELECT reason, questions FROM confusable_pairs WHERE word1_id = ?', (ids[0],)).fetchone()
            assert (reason, json.loads(questions)) == ('old', [])
            known = imp.hanzi_map(conn)
            assert conn.execute('SELECT reason, word2_level FROM confusable_pairs WHERE word1_id = ?',
                                (known['揣摩'],)).fetchone() == ('batch v2', 4), '易混淆词等级一起写入'
        finally:
            conn.close()

    def test_old_pair_gets_word2_level_in_its_stored_direction(self, app, tmp_path, monkeypatch):
        import json
        import sqlite3
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as imp  # pyrefly: ignore  # 运行时动态路径
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        monkeypatch.setattr(imp, 'BATCH_DIR', tmp_path)
        conn = sqlite3.connect(db)
        try:
            ids = {}
            for chars in ('琢玉', '雕石', '刻木', '磨刀'):
                ids[chars] = conn.execute("INSERT INTO word (pinyin, definition) VALUES ('p', 'd')").lastrowid
                conn.executemany('INSERT INTO character (character, pinyin, definition, audio, word_id) VALUES (?, ?, ?, ?, ?)',
                                 [(c, 'p', 'd', '', ids[chars]) for c in chars])
            # 两对没有题的旧词对：一对和素材同向，一对反向（素材里是 刻木 → 磨刀）
            for w1, w2 in (('琢玉', '雕石'), ('磨刀', '刻木')):
                conn.execute("INSERT INTO confusable_pairs (word1_id, word2_id, reason, difference, examples, tips, "
                             "difficulty_level) VALUES (?, ?, 'old', 'd', 'e', 't', 1)", (ids[w1], ids[w2]))
            conn.commit()
        finally:
            conn.close()
        q = [{'question_type': 'confusable', 'stem': '( ) 。', 'options': ['琢玉', '雕石'], 'correct_answer': '琢玉'}]
        same = {'word1': '琢玉', 'word2': '雕石', 'reason': 'new', 'difference': 'd', 'examples': 'e', 'tips': 't',
                'difficulty_level': 2, 'questions': q, 'word2_level': 4}
        reverse = dict(same, word1='刻木', word2='磨刀', word2_level=2)
        path = tmp_path / '等级批.json'
        write = lambda: path.write_text(json.dumps({'batch': '等级批', 'status': imp.APPROVED, 'words': [],
                                                    'confusable_pairs': [same, reverse]}, ensure_ascii=False),
                                        encoding='utf-8')
        level = lambda w1: sqlite3.connect(db).execute(
            'SELECT word2_level FROM confusable_pairs WHERE word1_id = ?', (ids[w1],)).fetchone()[0]
        write()
        assert imp.import_details(db)['pairs_updated'] == 2, '两对旧词对都补题'
        assert level('琢玉') == 4, '补题时写入易混淆词等级'
        assert level('磨刀') == 4, '反向存的旧词对：库里的 word2 是素材的目标词（四级）'
        assert imp.import_details(db)['pairs_updated'] == 0, '再导入不变'
        same['word2_level'] = 3
        write()
        assert imp.import_details(db)['pairs_updated'] == 1 and level('琢玉') == 3, '等级改了也同步'

    def test_word_without_exercises_stays_owned(self, app, tmp_path, monkeypatch):
        import sqlite3
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as imp  # pyrefly: ignore  # 运行时动态路径
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        monkeypatch.setattr(imp, 'BATCH_DIR', tmp_path)
        path = tmp_path / '空题批.json'
        word = self._word('琢磨', '琢磨')
        exercises, word['exercises'] = word['exercises'], []
        path.write_text(__import__('json').dumps({'batch': '空题批', 'status': imp.APPROVED, 'words': [word]},
                                                 ensure_ascii=False), encoding='utf-8')
        assert imp.import_details(db)['words_added'] == 1
        word['exercises'] = exercises
        path.write_text(__import__('json').dumps({'batch': '空题批', 'status': imp.APPROVED, 'words': [word]},
                                                 ensure_ascii=False), encoding='utf-8')
        d = imp.import_details(db)
        assert (d['words_synced'], d['items_added']) == (1, 2), '没有题时导入的词仍归属这个批次，补回的题能同步进去'


# ================================================
# 发音音频：库里存地址（/api/audio/<指纹>.mp3），文件在 AUDIO_DIR
# ================================================

class TestAudio:
    @staticmethod
    def _url(n):
        return f'/api/audio/{n:016x}.mp3'

    def test_serves_fingerprinted_files_only(self, client, tmp_path, monkeypatch):
        import app_phase as mod
        monkeypatch.setattr(mod, 'AUDIO_DIR', str(tmp_path))
        (tmp_path / '0123456789abcdef.mp3').write_bytes(b'ID3fake')
        (tmp_path / 'secret.txt').write_text('x')
        resp = client.get('/api/audio/0123456789abcdef.mp3')
        assert resp.status_code == 200 and resp.data == b'ID3fake' and resp.mimetype == 'audio/mpeg'
        assert 'max-age=31536000' in resp.headers.get('Cache-Control', ''), '文件名是内容指纹，可以长期缓存'
        for bad in ('secret.txt', '0123456789abcdef.wav', 'ABCDEF0123456789.mp3', 'fedcba9876543210.mp3'):
            assert client.get(f'/api/audio/{bad}').status_code == 404, bad

    def test_exercise_options_carry_audio(self, client, tmp_path, monkeypatch):
        """中文选项按清单（第 8b 步）带上发音；清单里没有的选项不带，前端改用浏览器朗读"""
        import json
        import app_phase as mod
        monkeypatch.setattr(mod, 'OPTION_AUDIO_MANIFEST', str(tmp_path / '选项.json'))
        monkeypatch.setattr(mod, '_option_audio_cache', {'mtime': None, 'options': {}})
        url = '/api/learning/word/1/exercises?limit=10'
        questions = client.get(url).get_json()['data']['questions']
        assert all(q['optionAudio'] == {} for q in questions), '没有清单时都不带'
        before = next(q for q in questions if len(q['options']) >= 2)
        voiced = before['options'][0]
        (tmp_path / '选项.json').write_text(json.dumps({'options': {voiced: self._url(7)}}), encoding='utf-8')
        questions = client.get(url).get_json()['data']['questions']
        q = next(q for q in questions if q['id'] == before['id'])
        # 选项每次打乱顺序，还是那几个
        assert sorted(q['options']) == sorted(before['options'])
        assert q['optionAudio'] == {voiced: self._url(7)}

    def test_collocations_carry_pinyin(self, app, client, tmp_path, monkeypatch):
        """搭配按清单（第 6g 步）带上拼音：等级说明和空格不影响查找；清单不在、清单里没有时为空"""
        import json
        import os
        import app_phase as mod
        path = tmp_path / '搭配拼音.json'
        monkeypatch.setattr(mod, 'COLLOCATION_PINYIN_MANIFEST', str(path))
        monkeypatch.setattr(mod, '_collocation_pinyin_cache', {'mtime': None, 'collocations': {}})
        with app.app_context():
            word_id = mod.Collocation.query.filter_by(collocation='容易（三级）发生').first().word_id
        shown = lambda: {c['collocation']: c['pinyin'] for c in client.get(f'/word/{word_id}').get_json()['collocations']}
        assert set(shown().values()) == {''}, '没有清单'
        path.write_text(json.dumps({'collocations': {'容易发生': '容易/róngyì 发生/fāshēng'}}), encoding='utf-8')
        assert shown() == {'容易（三级）发生': '容易/róngyì 发生/fāshēng', '事情（二级）发生': ''}
        path.write_text('{坏的', encoding='utf-8')
        os.utime(path, (1, 1))
        assert set(shown().values()) == {''}, '清单读不了'

    def test_words_without_authored_questions_get_similar_options(self, app, client):
        """「以为、因为、所以」没有现成练习题：选项用挑好的同类词，不随机抽"""
        import app_phase as mod
        with app.app_context():
            word = mod.Word(pinyin='yǐwéi', definition='think (mistakenly); assume')
            mod.db.session.add(word)
            mod.db.session.flush()
            mod.db.session.add_all([mod.Character(character=c, pinyin=p, definition='x', audio='', word_id=word.id) for c, p in (('以', 'yǐ'), ('为', 'wéi'))])
            mod.db.session.add(mod.Collocation(collocation='一直（三级） 以为', translation='had always (wrongly) thought', audio='', word_id=word.id))
            mod.db.session.commit()
            wid = word.id
        try:
            questions = client.get(f'/api/learning/word/{wid}/exercises?limit=10').get_json()['data']['questions']
            assert [q['type'] for q in questions] == ['definition', 'collocation']
            assert all(sorted(q['options']) == sorted(['以为', '知道', '记得', '担心']) for q in questions)
            assert len(client.get(f'/api/learning/word/{wid}/exercises?options=3').get_json()['data']['questions'][0]['options']) == 3
        finally:
            with app.app_context():
                mod.Collocation.query.filter_by(word_id=wid).delete()
                mod.Character.query.filter_by(word_id=wid).delete()
                mod.Word.query.filter_by(id=wid).delete()
                mod.db.session.commit()
        for answer, others in mod.FIXED_DISTRACTORS.items():
            assert len(set(others)) == 3 and answer not in others

    def test_options_are_shuffled_without_notes(self, monkeypatch):
        """选项去掉「（动词）」这类命题备注，发音跟着换名字；去掉以后重名的、本身就是答案的照原样；顺序每次打乱"""
        import app_phase as mod
        monkeypatch.setattr(mod.random, 'shuffle', lambda items: items.reverse())
        audio = {'花（动词）': 'a.mp3', '书': 'b.mp3'}
        assert mod.shown_options(['花（动词）', '发生', '书'], '发生', audio) == (['书', '发生', '花'], {'书': 'b.mp3', '花': 'a.mp3'})
        assert mod.shown_options(['过（助词）', '过（动词）', '家'], '家', {})[0] == ['家', '过（动词）', '过（助词）']
        assert mod.shown_options(['等（动词）', '家'], '等（动词）', {})[0] == ['家', '等（动词）']

    def test_wrong_options_carry_their_meaning(self, client, tmp_path, monkeypatch):
        """别的选项带上自己的意思（选错时告诉学习者）：答案自己、多音字、虚词、素材里没有的不带；填词题没有选项；素材不在也能出题"""
        import json
        import app_phase as mod
        path = tmp_path / 'review_questions.json'
        path.write_text(json.dumps({'version': 'v1', 'gloss': {'顺利': 'smooth', '难': 'difficult', '得': 'must', '把': 'x'},
                                    'fillerGloss': {'书': 'book'}, 'noMeaning': ['把'], 'pinyinHint': {'得': 'děi'}},
                                   ensure_ascii=False), encoding='utf-8')
        monkeypatch.setattr(mod, 'REVIEW_QUESTIONS_PATH', str(path))
        options = ['顺利', '难', '书（名词）', '得', '把', '没有的词']
        assert mod.option_meanings(options, '顺利') == {'难': 'difficult', '书（名词）': 'book'}
        # 干扰项用了素材以外的低级词、一个写法是两个词的：另外写的意思优先，多音字写全了也带
        materials = json.loads(path.read_text(encoding='utf-8'))
        path.write_text(json.dumps({**materials, 'version': 'v1b', 'optionGloss': {'难': 'difficult; disaster', '得': 'must; to get', '没有的词': 'a word', '顺利': 'x'}}, ensure_ascii=False), encoding='utf-8')
        assert mod.option_meanings(options, '顺利') == {'难': 'difficult; disaster', '书（名词）': 'book', '得': 'must; to get', '没有的词': 'a word'}
        path.write_text(json.dumps(materials, ensure_ascii=False), encoding='utf-8')
        url = '/api/learning/word/1/exercises?limit=10'
        questions = client.get(url).get_json()['data']['questions']
        assert all(isinstance(q['optionMeaning'], dict) and q['correctAnswer'] not in q['optionMeaning'] for q in questions)
        other = next(o for q in questions if q['type'] == 'definition' for o in q['options'] if o != q['correctAnswer'])
        path.write_text(json.dumps({'version': 'v2', 'gloss': {other: 'another word'}}, ensure_ascii=False), encoding='utf-8')
        questions = client.get(url).get_json()['data']['questions']
        for q in questions:
            has = q['type'] != 'fill_word' and other in q['options']
            assert q['optionMeaning'] == ({other: 'another word'} if has else {})
        path.unlink()
        questions = client.get(url).get_json()['data']['questions']
        assert questions and all(q['optionMeaning'] == {} for q in questions)

    def test_answer_option_uses_the_words_own_audio(self, app, client, tmp_path, monkeypatch):
        """选项就是这个词本身时用词自己的发音：清单按选项原文配音，单个多音字只能按最常用的读音
        （三级的「还」学的是 huán，清单里的「还」读 hái）"""
        import json
        import app_phase as mod
        monkeypatch.setattr(mod, 'OPTION_AUDIO_MANIFEST', str(tmp_path / '选项.json'))
        monkeypatch.setattr(mod, '_option_audio_cache', {'mtime': None, 'options': {}})
        with app.app_context():
            word = mod.db.session.get(mod.Word, 1)
            hanzi, old_audio = mod.get_word_hanzi(1), word.audio
            word.audio = self._url(9)
            mod.db.session.commit()
        try:
            (tmp_path / '选项.json').write_text(json.dumps({'options': {hanzi: self._url(8)}}), encoding='utf-8')
            questions = client.get('/api/learning/word/1/exercises?limit=10').get_json()['data']['questions']
            with_answer = [q for q in questions if hanzi in q['options']]
            assert with_answer and all(q['optionAudio'][hanzi] == self._url(9) for q in with_answer)
        finally:
            with app.app_context():
                mod.db.session.get(mod.Word, 1).audio = old_audio
                mod.db.session.commit()

    def test_collocation_questions_carry_the_meaning(self, app, client):
        """搭配题带上这条搭配的英文意思：「喜欢 ( )」后面卖、生病都接得上，有了「like science」才只有一个答案。
        题干按搭配表比对（去掉等级说明和空格）；对不上的不带，自动出的搭配题直接用搭配表的翻译"""
        import json
        import app_phase as mod
        with app.app_context():
            word = mod.Word(pinyin='kēxué', definition='science')
            mod.db.session.add(word)
            mod.db.session.flush()
            for char, pinyin in (('科', 'kē'), ('学', 'xué')):
                mod.db.session.add(mod.Character(character=char, pinyin=pinyin, definition='', audio='', word_id=word.id))
            mod.db.session.add(mod.Collocation(collocation='喜欢（一级） 科学', translation='like science', audio='', word_id=word.id))
            for slide, stem in ((1, '喜欢 ( )'), (2, '( ) 研究')):
                mod.db.session.add(mod.ExerciseItem(word_id=word.id, question_type='collocation', stem=stem,
                                                    options_json=json.dumps(['卖', '门', '科学', '生病'], ensure_ascii=False),
                                                    correct_answer='科学', source_deck='HSK4 测试批 科学', source_slide=slide))
            mod.db.session.add(mod.ExerciseItem(word_id=word.id, question_type='definition', stem='science',
                                                options_json=json.dumps(['万', '科学', '条', '年轻'], ensure_ascii=False),
                                                correct_answer='科学', source_deck='HSK4 测试批 科学', source_slide=0))
            mod.db.session.commit()
            word_id = word.id
        questions = client.get(f'/api/learning/word/{word_id}/exercises?limit=10').get_json()['data']['questions']
        by_stem = {q['question']: q for q in questions}
        assert by_stem['喜欢 ( )']['gloss'] == 'like science'
        assert by_stem['( ) 研究']['gloss'] is None, '搭配表里没有这条，不瞎配'
        assert 'gloss' not in by_stem['science'], '释义题本来就是英文，不带'

    def test_confusable_explanation_is_plain_and_does_not_give_the_quiz_away(self):
        """讲解第一段的语料库统计换成大白话（出处另给）；和小测题一模一样的例句去掉，免得往上一翻就是答案"""
        from confusable_api import examples_without_answers, plain_reason
        raw = ('Both mean "to think". In the HSK Dynamic Composition Corpus, learners made 74 mistakes where 考虑 was '
               'needed; 31 of them (42%) used 想 instead. The other way round, of 20 mistakes where 想 was needed, '
               '5 (25%) used 考虑 instead.')
        said, source = plain_reason(raw)
        assert said == ('Both mean "to think". This is a common mix-up: when learners got 考虑 wrong in real HSK essays, '
                        'they wrote 想 42% of the time. The other way round, when they got 想 wrong, they wrote 考虑 '
                        '25% of the time.')
        assert source == 'HSK Dynamic Composition Corpus'
        assert plain_reason('Both mean "often".') == ('Both mean "often".', None)
        assert plain_reason(None) == (None, None)

        examples = '✓ 我想喝水。 (I want some water.)\n✓ 请你考虑一下。 (Please think about it.)'
        quiz = [{'stem': '我( )喝水。', 'correct_answer': '想'}]
        assert examples_without_answers(examples, quiz) == '✓ 请你考虑一下。 (Please think about it.)'
        both = quiz + [{'stem': '请你( )一下。', 'correct_answer': '考虑'}]
        assert examples_without_answers(examples, both) == examples, '全去掉就没有例句了，照原样'
        assert examples_without_answers(None, quiz) is None and examples_without_answers(examples, None) == examples
        # 缩短版也算泄题；但两个词都至少留一句对的，不能只剩错句
        lines = ['✓ 教室里空无一人。 (Nobody is there.)', '✓ 没有看到。 (I didn’t see it.)', '✓ 没有人知道。 (Nobody knows.)',
                 '✗ 我昨天无去学校。 → 我昨天没有去学校。 (I did not go.)']
        quiz = [{'stem': '下课了，教室里空 ( ) 一人。', 'correct_answer': '无'}, {'stem': '昨天我 ( ) 看到他。', 'correct_answer': '没有'}]
        assert examples_without_answers('\n'.join(lines), quiz) == '\n'.join(lines[2:])
        assert examples_without_answers('\n'.join(lines), quiz, ('无', '没有')) == '\n'.join([lines[0]] + lines[2:])
        # 一个词包含另一个词：「离开」的句子不能算成「离」的，「离」自己的那句要留着
        lines = ['✓ 他离开了学校。 (He left school.)', '✓ 我家离学校很近。 (My home is near the school.)']
        quiz = [{'stem': '我家 ( ) 学校很近。', 'correct_answer': '离'}]
        assert examples_without_answers('\n'.join(lines), quiz, ('离开', '离')) == '\n'.join(lines)

    def test_word_detail_flags_characters_with_two_common_readings(self, app, client):
        """得（děi / de）这样的字自评时要带拼音，不然学习者按另一个读音自评"""
        import app_phase as mod
        with app.app_context():
            ids = []
            for hanzi, level in (('得', 3), ('猫', 3), ('得到', 4), ('会', 3), ('会', 1)):
                word = mod.Word(pinyin='p', definition='d', hsk_level=level)
                mod.db.session.add(word)
                mod.db.session.flush()
                for char in hanzi:
                    mod.db.session.add(mod.Character(character=char, pinyin='p', definition='d', audio='', word_id=word.id))
                ids.append(word.id)
            mod.db.session.commit()
        try:
            assert [client.get(f'/word/{i}').get_json()['ambiguousReading'] for i in ids] == [True, False, False, False, False]
            # 写法、读音都一样的另一个词（会：can）是什么意思；一、二级那个不用说
            assert [client.get(f'/word/{i}').get_json()['notMeaning'] for i in ids] == [None, None, None, 'can', None]
        finally:
            with app.app_context():
                mod.Character.query.filter(mod.Character.word_id.in_(ids)).delete()
                mod.Word.query.filter(mod.Word.id.in_(ids)).delete()
                mod.db.session.commit()

    def test_confusable_words_carry_audio(self, app, client):
        import app_phase as mod
        with app.app_context():
            w1 = mod.Word(pinyin='tūrán', definition='suddenly', audio=self._url(8))
            w2 = mod.Word(pinyin='hūrán', definition='suddenly')
            mod.db.session.add_all([w1, w2])
            mod.db.session.flush()
            row = mod.ConfusablePair(word1_id=w1.id, word2_id=w2.id, reason='r', difference='d', examples='e',
                                     tips='t', difficulty_level=1)
            mod.db.session.add(row)
            mod.db.session.commit()
            ids = (row.id, w1.id, w2.id)
        try:
            pair = client.get(f'/api/confusable/pair/{ids[0]}').get_json()['pair']
            assert (pair['word1']['audio'], pair['word2']['audio']) == (self._url(8), None)
        finally:
            with app.app_context():
                mod.db.session.delete(mod.db.session.get(mod.ConfusablePair, ids[0]))
                for word_id in ids[1:]:
                    mod.db.session.delete(mod.db.session.get(mod.Word, word_id))
                mod.db.session.commit()

    def test_word_detail_includes_audio(self, app, client):
        import app_phase as mod
        with app.app_context():
            word = mod.Word(pinyin='p', definition='d', audio=self._url(1))
            mod.db.session.add(word)
            mod.db.session.commit()
            word_id = word.id
        try:
            assert client.get(f'/word/{word_id}').get_json()['audio'] == self._url(1)
        finally:
            with app.app_context():
                mod.db.session.delete(mod.db.session.get(mod.Word, word_id))
                mod.db.session.commit()

    def test_batch_import_writes_audio(self, app, tmp_path, monkeypatch):
        import json
        import sqlite3
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as imp  # pyrefly: ignore  # 运行时动态路径
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        monkeypatch.setattr(imp, 'BATCH_DIR', tmp_path)
        a = self._url
        word = {'hanzi': '斟酌', 'pinyin': 'zhēnzhuó', 'definition': 'v. to consider', 'audio': a(1),
                'characters': [{'character': '斟', 'pinyin': 'zhēn', 'definition': 'd', 'audio': a(2)},
                               {'character': '酌', 'pinyin': 'zhuó', 'definition': 'd', 'audio': a(3)}],
                'collocations': [{'collocation': '认真（三级） 斟酌', 'translation': 't', 'audio': a(4)}],
                'examples': [{'sentence': '我再斟酌一下。', 'pinyin': 'p', 'translation': 't', 'audio': a(5)}],
                'exercises': []}
        path = tmp_path / '音频批.json'
        write = lambda: path.write_text(json.dumps({'batch': '音频批', 'status': imp.APPROVED, 'words': [word]},
                                                   ensure_ascii=False), encoding='utf-8')

        def stored():
            conn = sqlite3.connect(db)
            try:
                word_id = imp.hanzi_map(conn)['斟酌']
                q = lambda table: [r[0] for r in conn.execute(f'SELECT audio FROM {table} WHERE word_id = ? ORDER BY id', (word_id,))]
                return (conn.execute('SELECT audio FROM word WHERE id = ?', (word_id,)).fetchone()[0],
                        q('character'), q('collocation'), q('example'))
            finally:
                conn.close()
        write()
        imp.import_details(db)
        assert stored() == (a(1), [a(2), a(3)], [a(4)], [a(5)])
        word['examples'][0]['audio'] = a(6)  # 改了拼音、重新生成：地址变了
        write()
        imp.import_details(db)
        assert stored()[3] == [a(6)], '重新导入时发音地址同步'

    def test_thesis_manifest_fills_only_empty_or_placeholder(self, app, tmp_path):
        import json
        import sqlite3
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import apply_audio_manifest as am  # pyrefly: ignore  # 运行时动态路径
        db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        a = self._url
        conn = sqlite3.connect(db)
        try:
            word_id = conn.execute("INSERT INTO word (pinyin, definition, audio) VALUES ('chóuchú', 'd', '')").lastrowid
            conn.executemany('INSERT INTO character (character, pinyin, definition, audio, word_id) VALUES (?, ?, ?, ?, ?)',
                             [('踌', 'chóu', 'd', '/audio/character_1.mp3', word_id), ('躇', 'chú', 'd', a(99), word_id)])
            conn.execute("INSERT INTO collocation (collocation, translation, audio, word_id) VALUES ('犹豫 踌躇', 't', '', ?)", (word_id,))
            conn.execute("INSERT INTO example (sentence, pinyin, translation, audio, word_id) VALUES ('他踌躇了很久。', 'p', 't', '', ?)",
                         (word_id,))
            conn.commit()
        finally:
            conn.close()
        manifest = tmp_path / '论文词库.json'
        manifest.write_text(json.dumps({'words': [
            {'hanzi': '踌躇', 'audio': a(7),
             'characters': [{'character': '踌', 'audio': a(8)}, {'character': '躇', 'audio': a(9)}],
             'collocations': [{'collocation': '犹豫 踌躇', 'audio': a(10)}],
             'examples': [{'sentence': '他踌躇了很久。', 'audio': a(11)}]},
            {'hanzi': '库里没有的词', 'audio': a(12), 'characters': [], 'collocations': [], 'examples': []},
        ]}, ensure_ascii=False), encoding='utf-8')
        assert am.apply(db, manifest) == 4, '空的和占位的补上，已有的（躇）不动'
        conn = sqlite3.connect(db)
        try:
            assert [r[0] for r in conn.execute('SELECT audio FROM character WHERE word_id = ? ORDER BY id', (word_id,))] == [a(8), a(99)]
            assert conn.execute('SELECT audio FROM word WHERE id = ?', (word_id,)).fetchone()[0] == a(7)
        finally:
            conn.close()
        assert am.apply(db, manifest) == 0, '再执行不变'

        # 读错后重录的：旧地址换成清单里的新地址；清单里还是旧的就不动
        old, new = next(iter(am.RERECORDED.items()))
        conn = sqlite3.connect(db)
        try:
            conn.execute('UPDATE example SET audio = ? WHERE word_id = ?', (old, word_id))
            conn.commit()
        finally:
            conn.close()
        assert am.apply(db, manifest) == 0
        manifest.write_text(manifest.read_text(encoding='utf-8').replace(a(11), new), encoding='utf-8')
        assert am.apply(db, manifest) == 1 and am.apply(db, manifest) == 0


class TestFixes1217:
    """2026-12-17 复核（Codex astra、agy neon）之后的修复"""

    def test_session_start_is_idempotent(self, anon_client):
        body = {'sessionId': 's-retry-1217', 'wordId': 1, 'sessionType': 'exercise',
                'moduleType': 'exercise', 'startTime': '2026-01-01T10:00:00'}
        first = anon_client.post('/api/learning/session/start', json=body, headers=guest_headers())
        assert first.status_code == 200, first.get_json()
        # 建成了但响应丢了，前端拿同一个会话 ID 重试：当已建好（以前撞唯一约束返回 500）
        again = anon_client.post('/api/learning/session/start', json=body, headers=guest_headers())
        assert again.status_code == 200 and again.get_json()['success'] is True
        # 别人拿这个会话 ID、或同一个 ID 换了词：拒绝
        other = anon_client.post('/api/learning/session/start', json=body, headers=guest_headers(OTHER_GUEST))
        assert other.status_code == 403
        other_word = anon_client.post('/api/learning/session/start', json={**body, 'wordId': 2},
                                      headers=guest_headers())
        assert other_word.status_code == 403

    def test_logout_keeps_cookie_of_newer_login(self, anon_client):
        tokens = []
        for name in ('cookie_tab_a', 'cookie_tab_b'):
            assert anon_client.post('/api/auth/register',
                                    json={'username': name, 'password': 'secret123'}).get_json()['success']
            login = anon_client.post('/api/auth/login', json={'username': name, 'password': 'secret123'})
            tokens.append(login.get_json()['data']['session_token'])
        a_token, b_token = tokens

        def clears_cookie(resp):
            return any(h.startswith('session_token=;') for h in resp.headers.getlist('Set-Cookie'))

        # 标签页甲退出的请求途中，另一个标签页登录了乙，浏览器 cookie 已经是乙的：不清
        anon_client.set_cookie('session_token', b_token)
        resp = anon_client.post('/api/auth/logout', headers={'X-Session-Token': a_token})
        assert resp.status_code == 200 and not clears_cookie(resp)
        assert anon_client.get('/api/auth/validate').get_json()['valid'] is True
        # cookie 就是被退出的那个：照清
        resp = anon_client.post('/api/auth/logout', headers={'X-Session-Token': b_token})
        assert resp.status_code == 200 and clears_cookie(resp)

    def test_validate_returns_username(self, anon_client):
        assert anon_client.post('/api/auth/register',
                                json={'username': 'cookie_only_tab', 'password': 'secret123'}).get_json()['success']
        token = anon_client.post('/api/auth/login', json={'username': 'cookie_only_tab', 'password': 'secret123'}
                                 ).get_json()['data']['session_token']
        result = anon_client.get('/api/auth/validate', headers={'X-Session-Token': token}).get_json()
        assert result['valid'] is True and result['username'] == 'cookie_only_tab'

    def test_register_rejects_bad_types_control_chars_and_email(self, anon_client):
        for body in ({'username': 12345, 'password': 'secret123'},
                     {'username': 'typed_user', 'password': ['secret123']},
                     {'username': 'ab\x7fcd', 'password': 'secret123'},
                     {'username': 'ab\x85cd', 'password': 'secret123'},
                     {'username': 'mail_user', 'password': 'secret123', 'email': 'not-an-email'}):
            resp = anon_client.post('/api/auth/register', json=body)
            assert resp.status_code == 400, (body, resp.get_json())
        resp = anon_client.post('/api/auth/register', data='[]', content_type='application/json')
        assert resp.status_code == 400
        # 带 @ 的邮箱照常
        resp = anon_client.post('/api/auth/register',
                                json={'username': 'mail_user', 'password': 'secret123', 'email': 'mail_user@example.com'})
        assert resp.status_code == 200, resp.get_json()

    def test_concurrent_same_username_is_rejected(self, app):
        """两个人同时注册同一个用户名：查重时都没查到，后插入的撞唯一索引，答「已被占用」而不是建出第二个"""
        import sqlite3
        import auth

        class RacingAuth(auth.AuthManager):
            def get_connection(self):
                conn = super().get_connection()
                db_path = self.db_path

                class Cur:
                    def __init__(self):
                        self._cur = conn.cursor()

                    def execute(self, sql, params=()):
                        if sql.lstrip().upper().startswith('INSERT INTO USER_PROFILE'):
                            # 查重之后、插入之前，另一个注册请求抢先建好了同名账号
                            other = sqlite3.connect(db_path)
                            other.execute(
                                "INSERT INTO user_profile (user_id, username, password_hash, created_at, updated_at) "
                                "VALUES ('race_winner_1217', ?, 'x', datetime('now'), datetime('now'))", (params[1],))
                            other.commit()
                            other.close()
                        return self._cur.execute(sql, params)

                    def __getattr__(self, name):
                        return getattr(self._cur, name)

                class Conn:
                    def cursor(self):
                        return Cur()

                    def __getattr__(self, name):
                        return getattr(conn, name)

                return Conn()

        result = RacingAuth().register_user('race_user_1217', 'secret123')
        assert result == {'success': False, 'message': 'That username is taken'}
        import app_phase
        conn = sqlite3.connect(app_phase._db_path)
        count = conn.execute("SELECT COUNT(*) FROM user_profile WHERE username = 'race_user_1217'").fetchone()[0]
        conn.close()
        assert count == 1

    def test_auth_db_error_is_503_not_guest(self, anon_client, monkeypatch):
        """带着登录凭证、认证库却查不了：回 503，不能按同时带着的访客 ID 读写"""
        import sqlite3
        import auth

        def locked(self, token):
            raise sqlite3.OperationalError('database is locked')

        monkeypatch.setattr(auth.AuthManager, 'validate_session', locked)
        headers = {**guest_headers(), 'X-Session-Token': 'some-token'}
        resp = anon_client.get(f'/api/review/user/{GUEST}/due', headers=headers)
        assert resp.status_code == 503 and resp.get_json()['code'] == 'AUTH_UNAVAILABLE'

        # 认证表还没建：不可能有有效登录，照常按访客处理
        def no_table(self, token):
            raise sqlite3.OperationalError('no such table: user_session')

        monkeypatch.setattr(auth.AuthManager, 'validate_session', no_table)
        resp = anon_client.get(f'/api/review/user/{GUEST}/due', headers=headers)
        assert resp.status_code == 200

    def test_exercise_retry_with_same_attempt_id_is_not_counted_twice(self, anon_client):
        import sqlite3
        import app_phase
        sid = 's-attempt-1217'
        assert anon_client.post('/api/learning/session/start', json={
            'sessionId': sid, 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00'}, headers=guest_headers()).status_code == 200
        body = _answer_body(sid, _word_questions(1)[0], True, attemptId='att-1')
        first = anon_client.post('/api/learning/exercise/record', json=body, headers=guest_headers())
        assert first.status_code == 200 and not first.get_json().get('duplicate')
        # 存好了、响应却丢了，前端拿同一个编号重传：答「存好了」，不多记一条
        again = anon_client.post('/api/learning/exercise/record', json=body, headers=guest_headers())
        assert again.status_code == 200 and again.get_json()['duplicate'] is True
        # 同一道题的另一次作答（编号不同）照常记
        second = anon_client.post('/api/learning/exercise/record',
                                  json={**body, 'attemptId': 'att-2', 'userAnswer': 'b'}, headers=guest_headers())
        assert second.status_code == 200 and not second.get_json().get('duplicate')
        conn = sqlite3.connect(app_phase._db_path)
        rows = conn.execute('SELECT attempt_id FROM exercise_record WHERE session_id = ? ORDER BY id', (sid,)).fetchall()
        conn.close()
        assert rows == [('att-1',), ('att-2',)]

    def test_register_native_language_is_kept_only_when_given(self, app, anon_client):
        """注册页不再问母语：没带、格式不对都空着，不替学习者填；旧版 App 带来的照存"""
        import app_phase as mod
        for name, extra, stored in (('lang_user_1217', {'native_language': ['English']}, None),
                                    ('lang_none_1223', {}, None),
                                    ('lang_old_app_1223', {'native_language': 'Thai'}, 'Thai')):
            resp = anon_client.post('/api/auth/register', json={'username': name, 'password': 'secret123', **extra})
            assert resp.status_code == 200, resp.get_json()
            with app.app_context():
                user = mod.db.session.execute(mod.text(
                    'SELECT native_language FROM user_profile WHERE username = :n'), {'n': name}).one()
            assert user[0] == stored, name

    def test_guest_header_is_not_overridden_by_shared_login_cookie(self, app):
        """访客页面带着访客头，浏览器里却有别的标签页登的账号 cookie：按访客认，不按 cookie 认成那个账号"""
        c = app.test_client()
        assert c.post('/api/auth/register', json={'username': 'cookie_owner_1217', 'password': 'secret123'}
                      ).get_json()['success']
        login = c.post('/api/auth/login', json={'username': 'cookie_owner_1217', 'password': 'secret123'}).get_json()
        user_id = login['data']['user_id']
        c.set_cookie('session_token', login['data']['session_token'])
        # 带访客头：是访客自己的数据，读账号的被拒
        assert c.get(f'/api/review/user/{GUEST}/due', headers=guest_headers()).status_code == 200
        assert c.get(f'/api/review/user/{user_id}/due', headers=guest_headers()).status_code == 403
        # 只有 cookie（不带任何身份头的普通请求）：照旧按 cookie 认人
        assert c.get(f'/api/review/user/{user_id}/due').status_code == 200

    def test_other_integrity_error_is_not_reported_as_duplicate(self, anon_client, monkeypatch):
        """带着作答编号、却因为别的约束（必填字段为空）存不进去：不能答「已经存好」"""
        import app_phase
        sid = 's-notnull-1217'
        assert anon_client.post('/api/learning/session/start', json={
            'sessionId': sid, 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00'}, headers=guest_headers()).status_code == 200
        body = _answer_body(sid, _word_questions(1)[0], True, attemptId='att-null')
        # 题号为空在入库前就被拒
        resp = anon_client.post('/api/learning/exercise/record', json={**body, 'questionId': None}, headers=guest_headers())
        assert resp.status_code == 400 and not resp.get_json().get('success')
        # 入库时撞上非空约束（题型为空）：回滚后查不到同编号的记录，不能答「已经存好」
        monkeypatch.setattr(app_phase, 'grade_exercise_answer', lambda *_args: (None, body['correctAnswer'], True))
        untyped = {k: v for k, v in body.items() if k != 'questionType'}
        resp = anon_client.post('/api/learning/exercise/record', json=untyped, headers=guest_headers())
        result = resp.get_json()
        assert resp.status_code == 500 and not result.get('success') and not result.get('duplicate')

    def test_auth_db_error_is_503_on_question_and_auth_endpoints(self, anon_client, monkeypatch):
        """出题、辨析、登录校验接口认身份时认证库出错：统一 503，不按全部题型出题、不带出数据库报错"""
        import sqlite3
        import auth

        def locked(self, token):
            raise sqlite3.OperationalError('database is locked')

        monkeypatch.setattr(auth.AuthManager, 'validate_session', locked)
        headers = {**guest_headers(), 'X-Session-Token': 'some-token'}
        for path in ('/api/learning/word/1/exercises', '/api/confusable/for-word/1',
                     '/api/auth/validate', '/api/auth/me'):
            resp = anon_client.get(path, headers=headers)
            assert resp.status_code == 503 and resp.get_json()['code'] == 'AUTH_UNAVAILABLE', path
            assert 'locked' not in resp.get_data(as_text=True), path

    def test_session_of_deleted_account_is_not_valid(self, app):
        """删号和登录交错，留下一个属于已删账号的会话：不再认"""
        import sqlite3
        import app_phase
        c = app.test_client()
        assert c.post('/api/auth/register', json={'username': 'orphan_1217', 'password': 'secret123'}).get_json()['success']
        login = c.post('/api/auth/login', json={'username': 'orphan_1217', 'password': 'secret123'}).get_json()['data']
        conn = sqlite3.connect(app_phase._db_path)
        conn.execute('DELETE FROM user_profile WHERE user_id = ?', (login['user_id'],))
        conn.commit()
        conn.close()
        result = c.get('/api/auth/validate', headers={'X-Session-Token': login['session_token']}).get_json()
        assert result['success'] is True and result['valid'] is False

    def test_sign_out_and_delete_write_errors_are_503(self, app, monkeypatch):
        """退出、删号在写库那一步遇到库被锁：回 503，不当成「退出失败」(400)，也不带出数据库报错原文；账号一条都没删"""
        import sqlite3
        import auth
        import app_phase

        class Failing:
            """读照常，执行到指定的写语句时报「库被锁」"""
            def __init__(self, real, bad):
                self._real, self._bad = real, bad

            def execute(self, sql, *args):
                if ' '.join(sql.split()).startswith(self._bad):
                    raise sqlite3.OperationalError('database is locked')
                return self._real.execute(sql, *args)

            def cursor(self):
                return Failing(self._real.cursor(), self._bad)

            def __getattr__(self, name):
                return getattr(self._real, name)

        c = app.test_client()
        assert c.post('/api/auth/register', json={'username': 'locked_1217', 'password': 'secret123'}).get_json()['success']
        login = c.post('/api/auth/login', json={'username': 'locked_1217', 'password': 'secret123'}).get_json()['data']
        headers = {'X-Session-Token': login['session_token']}

        real_conn = auth.AuthManager.get_connection
        monkeypatch.setattr(auth.AuthManager, 'get_connection',
                            lambda self: Failing(real_conn(self), 'UPDATE user_session SET is_active = 0'))
        resp = c.post('/api/auth/logout', headers=headers)
        assert resp.status_code == 503 and resp.get_json()['code'] == 'AUTH_UNAVAILABLE'
        assert 'locked' not in resp.get_data(as_text=True)
        monkeypatch.setattr(auth.AuthManager, 'get_connection', real_conn)

        class FakeSqlite:
            def __getattr__(self, name):
                return getattr(sqlite3, name)

            @staticmethod
            def connect(*args, **kwargs):
                return Failing(sqlite3.connect(*args, **kwargs), 'DELETE FROM user_profile')

        monkeypatch.setattr(app_phase, 'sqlite3', FakeSqlite())
        resp = c.post('/api/auth/account/delete', json={'confirm_user_id': login['user_id']}, headers=headers)
        assert resp.status_code == 503 and resp.get_json()['code'] == 'AUTH_UNAVAILABLE'
        assert 'locked' not in resp.get_data(as_text=True)
        monkeypatch.setattr(app_phase, 'sqlite3', sqlite3)
        # 回滚了：账号和登录都还在
        assert c.get('/api/auth/validate', headers=headers).get_json()['valid'] is True

    def test_delete_account_rejects_non_object_body(self, app):
        """删号的请求体是 JSON 却不是对象：回 400，账号不删（以前抛 AttributeError，500 并带出报错原文）"""
        c = app.test_client()
        assert c.post('/api/auth/register', json={'username': 'odd_body_1218', 'password': 'secret123'}).get_json()['success']
        login = c.post('/api/auth/login', json={'username': 'odd_body_1218', 'password': 'secret123'}).get_json()['data']
        headers = {'X-Session-Token': login['session_token']}
        resp = c.post('/api/auth/account/delete', json=[login['user_id']], headers=headers)
        assert resp.status_code == 400 and 'attribute' not in resp.get_data(as_text=True)
        assert c.get('/api/auth/validate', headers=headers).get_json()['valid'] is True
        # 带了请求体却解析不了（写坏的 JSON）：不能当成「没带确认」直接删
        resp = c.post('/api/auth/account/delete', data='{"confirm_user_id":',
                      headers={**headers, 'Content-Type': 'application/json'})
        assert resp.status_code == 400
        # 确认字段不是字符串
        resp = c.post('/api/auth/account/delete', json={'confirm_user_id': ['x']}, headers=headers)
        assert resp.status_code == 400
        # 确认字段是空字符串：不能跳过核对
        resp = c.post('/api/auth/account/delete', json={'confirm_user_id': ''}, headers=headers)
        assert resp.status_code == 409
        # 显式传 null：不能当成没带
        resp = c.post('/api/auth/account/delete', json={'confirm_user_id': None}, headers=headers)
        assert resp.status_code == 400
        assert c.get('/api/auth/validate', headers=headers).get_json()['valid'] is True
        # 不带请求体（App 的写法）照旧能删
        resp = c.post('/api/auth/account/delete', headers=headers)
        assert resp.status_code == 200 and resp.get_json()['success'] is True


# ================================================
# 12-18：登录、注册限流；登录 cookie 的 Secure；登录接口的输入检查；看板「今天」按本地日期
# ================================================

class TestAuthHardening1218:
    @staticmethod
    def _register(client, name, ip='203.0.113.9'):
        return client.post('/api/auth/register', json={'username': name, 'password': 'secret123'},
                           headers={'CF-Connecting-IP': ip})

    @staticmethod
    def _login(client, name, password, ip, **headers):
        return client.post('/api/auth/login', json={'username': name, 'password': password},
                           headers={'CF-Connecting-IP': ip, **headers})

    def test_login_failures_per_account_are_limited(self, client, monkeypatch):
        import types
        import rate_limit
        assert self._register(client, 'limit_acct').get_json()['success']
        for _ in range(10):
            assert self._login(client, 'limit_acct', 'wrong-pass', '198.51.100.1').status_code == 401
        # 换个地址、密码对了也不放行：不然限流挡不住猜密码
        resp = self._login(client, 'limit_acct', 'secret123', '198.51.100.2')
        assert resp.status_code == 429
        body = resp.get_json()
        assert body['code'] == 'RATE_LIMITED' and 'minute' in body['error']
        assert 1 <= int(resp.headers['Retry-After']) <= 15 * 60
        # 别的账号不受影响
        assert self._register(client, 'limit_other').get_json()['success']
        assert self._login(client, 'limit_other', 'secret123', '198.51.100.1').status_code == 200
        # 15 分钟以后能登；登上以后这个账号的失败次数清零
        real = rate_limit.time.time
        monkeypatch.setattr(rate_limit, 'time', types.SimpleNamespace(time=lambda: real() + 16 * 60))
        assert self._login(client, 'limit_acct', 'secret123', '198.51.100.1').status_code == 200
        for _ in range(9):
            assert self._login(client, 'limit_acct', 'wrong-pass', '198.51.100.1').status_code == 401
        assert self._login(client, 'limit_acct', 'secret123', '198.51.100.1').status_code == 200
        # 同一个窗口里：登上以后前面那 9 次不算了，再输错 9 次仍能登
        for _ in range(9):
            assert self._login(client, 'limit_acct', 'wrong-pass', '198.51.100.1').status_code == 401
        assert self._login(client, 'limit_acct', 'secret123', '198.51.100.1').status_code == 200

    def test_login_failures_per_ip_are_limited(self, client, monkeypatch):
        import app_phase as mod
        monkeypatch.setattr(mod, 'LOGIN_FAILURES_PER_IP', 5)
        for i in range(5):
            assert self._login(client, f'nobody_{i}', 'x', '198.51.100.50').status_code == 401
        assert self._login(client, 'nobody_new', 'x', '198.51.100.50').status_code == 429
        assert self._login(client, 'nobody_new', 'x', '198.51.100.51').status_code == 401

    def test_registrations_per_ip_are_limited(self, client, monkeypatch):
        import app_phase as mod
        monkeypatch.setattr(mod, 'REGISTERS_PER_IP', 3)
        # 格式不对、没去建号的不算次数
        for _ in range(5):
            assert self._register(client, 'bad@name', ip='198.51.100.80').status_code == 400
        for i in range(3):
            assert self._register(client, f'reg_limit_{i}', ip='198.51.100.80').status_code == 200
        resp = self._register(client, 'reg_limit_x', ip='198.51.100.80')
        assert resp.status_code == 429 and resp.get_json()['code'] == 'RATE_LIMITED'
        assert self._register(client, 'reg_limit_y', ip='198.51.100.81').status_code == 200

    def test_rate_limits_can_be_switched_off_for_local_test_servers(self, client, monkeypatch):
        import app_phase as mod
        monkeypatch.setattr(mod, 'RATE_LIMIT_DISABLED', True)
        monkeypatch.setattr(mod, 'REGISTERS_PER_IP', 1)
        for i in range(3):
            assert self._register(client, f'reg_nolimit_{i}', ip='198.51.100.90').status_code == 200

    def test_session_cookie_is_secure_behind_https(self, client):
        assert self._register(client, 'cookie_secure').get_json()['success']

        def session_cookie(resp):
            return next(h for h in resp.headers.getlist('Set-Cookie') if h.startswith('session_token='))

        cookie = session_cookie(self._login(client, 'cookie_secure', 'secret123', '198.51.100.7',
                                            **{'X-Forwarded-Proto': 'https'}))
        assert 'Secure' in cookie and 'HttpOnly' in cookie and 'SameSite=Lax' in cookie
        # 本地开发走 http：不加 Secure，不然浏览器不发这个 cookie
        cookie = session_cookie(self._login(client, 'cookie_secure', 'secret123', '198.51.100.7'))
        assert 'Secure' not in cookie

    def test_login_rejects_bad_bodies_with_400(self, client):
        assert client.post('/api/auth/login', data='not json', content_type='text/plain').status_code == 400
        for payload in ([], {'username': 1, 'password': 'x'}, {'username': 'a', 'password': ['x']},
                        {'username': '   ', 'password': 'x'}):
            resp = client.post('/api/auth/login', json=payload)
            assert resp.status_code == 400, payload
            assert resp.get_json()['success'] is False

    def test_dashboard_today_starts_at_four_in_the_morning(self, anon_client):
        """「今天」按当地清早 4 点换天：半夜学完马上看，半夜以前学的还算今天；过了 4 点才归零"""
        from datetime import datetime, timedelta
        now = datetime.utcnow()

        def offset_when(hour, minute):
            """当地正好是几点几分的 getTimezoneOffset()（UTC 减本地，分钟）"""
            behind = (now.hour * 60 + now.minute - hour * 60 - minute) % 1440
            return behind if behind <= 720 else behind - 1440

        learner = _learner('tzlocal')
        _practised(learner, 1, 2)
        started = (now - timedelta(minutes=100)).isoformat() + 'Z'
        anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-tz-local', 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': started}, headers=guest_headers(learner))
        assert anon_client.post('/api/learning/exercise/record', json={
            'sessionId': 's-tz-local', 'questionId': 'definition-1', 'userAnswer': 'x', 'startTime': started, 'endTime': started,
            'sentAt': now.isoformat() + 'Z'}, headers=guest_headers(learner)).get_json()['success']
        url = f'/api/analytics/user/{learner}/dashboard'

        def today(offset=''):
            stats = anon_client.get(f'{url}?tzOffset={offset}', headers=guest_headers(learner)).get_json()['data']['todayStats']
            return stats['wordsReviewed'], stats['exercisesCompleted']

        # 100 分钟以前学的
        assert today(offset_when(12, 0)) == (1, 1)
        assert today(offset_when(1, 10)) == (1, 1), '前一天 23:30 学的，凌晨 1:10 看还算今天'
        assert today(offset_when(4, 10)) == (0, 0), '2:30 学的，过了 4 点就是昨天'
        assert (today(offset_when(5, 35)), today(offset_when(5, 45))) == ((0, 0), (1, 1)), '3:55 学的是昨天，4:05 学的是今天'
        # 不合法的偏移按 UTC
        assert today('abc') == today('99999') == today(0)
        # 看了一对易混淆词的讲解（记在另一个词上）：时长照算，学过的词不多算一个
        anon_client.post('/api/learning/session/start', json={
            'sessionId': 's-tz-contrast', 'wordId': 2, 'sessionType': 'learning', 'moduleType': 'contrast',
            'startTime': started}, headers=guest_headers(learner))
        assert today(offset_when(12, 0)) == (1, 1)

    def test_dashboard_counts_a_word_due_this_very_second(self, app, anon_client):
        """到期时刻存着带小数秒，直接按字符串比的话，到期的那一秒里既不算到期、也不算以后到期"""
        from datetime import datetime, timedelta
        import app_phase as mod
        learner = _learner('duesecond')
        _practised(learner, 1)
        url = f'/api/analytics/user/{learner}/dashboard'
        with app.app_context():
            for _ in range(5):
                now = datetime.utcnow()
                time.sleep((1_000_000 - now.microsecond) / 1_000_000 + 0.02)
                due = datetime.utcnow().replace(microsecond=0)
                mod.db.session.execute(mod.text(
                    'UPDATE user_progress SET next_review_suggested = :due WHERE user_id = :id'),
                                       {'due': f'{due:%Y-%m-%d %H:%M:%S}.000000', 'id': learner})
                mod.db.session.commit()
                data = anon_client.get(url, headers=guest_headers(learner)).get_json()['data']
                if datetime.utcnow() < due + timedelta(seconds=1):
                    assert data['dueWordIds'] == [1] and data['nextReviewAt'] is None
                    return
        pytest.skip('机器太慢，没赶上到期的那一秒')

    def test_login_limit_counts_per_real_account(self, client):
        """用户名和邮箱登的是同一个账号：算一份；大小写不同的两个账号（用户名区分大小写）各算各的"""
        assert client.post('/api/auth/register', json={'username': 'CaseAcct', 'password': 'secret123',
                                                       'email': 'case_acct@example.com'},
                           headers={'CF-Connecting-IP': '203.0.113.20'}).get_json()['success']
        assert self._register(client, 'caseacct', ip='203.0.113.21').get_json()['success']
        for i in range(10):
            name = 'CaseAcct' if i % 2 else 'case_acct@example.com'
            assert self._login(client, name, 'wrong-pass', '198.51.100.20').status_code == 401
        assert self._login(client, 'case_acct@example.com', 'secret123', '198.51.100.21').status_code == 429
        assert self._login(client, 'CaseAcct', 'secret123', '198.51.100.21').status_code == 429
        assert self._login(client, 'caseacct', 'secret123', '198.51.100.21').status_code == 200

    def test_login_database_error_is_503_and_not_counted(self, client, monkeypatch):
        import sqlite3
        import auth
        assert self._register(client, 'db_error_acct').get_json()['success']

        def broken(self, username, password):
            raise sqlite3.OperationalError('database is locked')
        monkeypatch.setattr(auth.AuthManager, 'login', broken)
        for _ in range(12):
            resp = self._login(client, 'db_error_acct', 'secret123', '198.51.100.30')
            assert resp.status_code == 503
            assert 'locked' not in resp.get_json()['error']
        monkeypatch.undo()
        assert self._login(client, 'db_error_acct', 'secret123', '198.51.100.30').status_code == 200

    def test_register_internal_database_error_is_503_and_not_counted(self, client, monkeypatch):
        """AuthManager.register_user 自己出错（建号时库被锁）：回 503，不算进这个 IP 的注册次数"""
        import sqlite3
        import auth
        import app_phase as mod
        monkeypatch.setattr(mod, 'REGISTERS_PER_IP', 1)

        def locked(self, username):
            raise sqlite3.OperationalError('database is locked')
        with monkeypatch.context() as m:
            m.setattr(auth.AuthManager, 'generate_user_id', locked)
            for _ in range(3):
                resp = self._register(client, 'reg_db_error', ip='198.51.100.32')
                assert resp.status_code == 503
                assert 'locked' not in resp.get_json()['error']
        assert self._register(client, 'reg_db_error', ip='198.51.100.32').status_code == 200

    def test_login_internal_database_error_is_not_a_wrong_password(self, client, monkeypatch):
        """AuthManager.login 自己出错（写会话时库被锁）：抛出去回 503，不当成密码不对回 401、算一次输错"""
        import sqlite3
        import auth
        assert self._register(client, 'db_error_inner').get_json()['success']

        def locked(self):
            raise sqlite3.OperationalError('database is locked')
        monkeypatch.setattr(auth.AuthManager, 'generate_session_token', locked)
        for _ in range(12):
            assert self._login(client, 'db_error_inner', 'secret123', '198.51.100.31').status_code == 503
        monkeypatch.undo()
        assert self._login(client, 'db_error_inner', 'secret123', '198.51.100.31').status_code == 200

    def test_overlong_login_input_is_rejected_without_lookup(self, client):
        resp = self._login(client, 'x' * 255, 'whatever', '198.51.100.40')
        assert resp.status_code == 401
        resp = self._login(client, 'someone', 'p' * 1025, '198.51.100.40')
        assert resp.status_code == 401
        assert client.post('/api/auth/register', json={'username': 'long_mail', 'password': 'secret123',
                                                       'email': 'a' * 250 + '@x.com'}).status_code == 400

    def test_reserve_counts_before_the_attempt_finishes(self):
        """并发打进来的请求：检查和计数在同一把锁里，占满名额以后的都被拒；退还一个就能再进一个"""
        import rate_limit
        stamps = []
        for _ in range(10):
            wait, stamp = rate_limit.reserve([('k-acct', 10), ('k-ip', 50)], 900, now=1000.0 + len(stamps))
            assert wait == 0
            stamps.append(stamp)
        wait, stamp = rate_limit.reserve([('k-acct', 10), ('k-ip', 50)], 900, now=1020.0)
        assert stamp is None and wait == 900 - 20  # 最早那次在 1900 过期
        rate_limit.release(['k-acct', 'k-ip'], stamps[3])
        assert rate_limit.reserve([('k-acct', 10), ('k-ip', 50)], 900, now=1021.0)[0] == 0
        # 每个键按自己的窗口过期：短窗口的过期了，长窗口的还在
        rate_limit.reserve([('short', 1)], 10, now=2000.0)
        rate_limit.reserve([('long', 1)], 3600, now=2000.0)
        assert rate_limit.reserve([('short', 1)], 10, now=2011.0)[0] == 0
        assert rate_limit.reserve([('long', 1)], 3600, now=2011.0)[0] > 0

    def test_full_table_keeps_locked_accounts(self, monkeypatch):
        """键满了（有人灌大量不同的用户名）：只淘汰次数少的一批，正被锁住的账号的失败次数不被清零"""
        import rate_limit
        monkeypatch.setattr(rate_limit, '_MAX_KEYS', 50)
        for i in range(10):
            rate_limit.reserve([('login-user:victim', 10)], 900, now=1000.0 + i)
        assert rate_limit.reserve([('login-user:victim', 10)], 900, now=1100.0)[0] > 0
        for i in range(200):  # 灌满几轮
            rate_limit.reserve([(f'login-unknown:junk{i}', 10)], 900, now=1100.0 + i / 1000)
        assert len(rate_limit._hits) <= 50
        assert rate_limit.reserve([('login-user:victim', 10)], 900, now=1101.0)[0] > 0  # 还锁着


# ================================================
# 接口内部出错：不把异常原文回给客户端
# ================================================

def _leaky_db_error():
    """带着 SQL 和参数的数据库报错：原文里有表名、会话令牌、访客 ID"""
    import sqlite3
    from sqlalchemy.exc import OperationalError
    return OperationalError("SELECT session_token FROM user_session WHERE token = 'tok-LEAK-123'",
                            {'guest': 'guest_leakleakleakleakleak'}, sqlite3.OperationalError('database is locked'))


def _assert_generic_500(resp, capsys, where):
    import app_phase as mod
    assert resp.status_code == 500
    body = resp.get_data(as_text=True)
    for secret in ('tok-LEAK-123', 'guest_leakleak', 'SELECT', 'user_session', 'locked'):
        assert secret not in body, f'{secret} leaked: {body[:200]}'
    data = resp.get_json()
    assert data['success'] is False
    assert data['error'] == getattr(mod, 'INTERNAL_ERROR_MESSAGE', None)
    assert data['code'] == 'INTERNAL_ERROR'
    # 服务器日志里有接口名和数据库给的原因，没有 SQL 参数
    out = capsys.readouterr().out
    assert f'{where} 出错' in out and 'database is locked' in out
    assert 'tok-LEAK-123' not in out and 'guest_leakleak' not in out


class TestInternalErrorsDoNotLeak:
    def test_stats(self, anon_client, monkeypatch, capsys):
        import app_phase as mod
        def boom():
            raise _leaky_db_error()
        monkeypatch.setattr(mod, 'get_db_connection', boom)
        _assert_generic_500(anon_client.get('/api/stats'), capsys, 'stats')

    def test_dashboard_shown_to_the_user(self, anon_client, monkeypatch, capsys):
        """看板页会把 error 原样显示给用户"""
        import app_phase as mod
        def boom(*args, **kwargs):
            raise _leaky_db_error()
        monkeypatch.setattr(mod, 'generate_dashboard_data', boom)
        resp = anon_client.get(f'/api/analytics/user/{GUEST}/dashboard', headers=guest_headers())
        _assert_generic_500(resp, capsys, 'analytics/dashboard')

    def test_confusable_pairs(self, anon_client, monkeypatch, capsys):
        import confusable_api
        def boom(*args, **kwargs):
            raise _leaky_db_error()
        monkeypatch.setattr(confusable_api, 'text', boom)
        _assert_generic_500(anon_client.get('/api/confusable/pairs'), capsys, 'confusable/pairs')

    @pytest.mark.parametrize('method,path,body,where', [
        ('put', f'/api/users/{GUEST}/hsk-level', {'level': 3}, 'hsk-level'),
        ('get', f'/api/users/{GUEST}/learning-state', None, 'learning-state GET'),
        ('put', f'/api/users/{GUEST}/learning-state', {'wordId': 1, 'word': '发生', 'module': 'word'}, 'learning-state PUT'),
    ])
    def test_level_and_learning_state(self, anon_client, capsys, method, path, body, where):
        """切换等级、学习位置读写是高频接口"""
        import app_phase as mod

        class Boom:
            def __getattr__(self, name):
                def raise_(*args, **kwargs):
                    raise _leaky_db_error()
                return raise_
        # query 是从 db.Model 继承来的描述符，monkeypatch 读旧值要应用上下文：直接在子类上遮住它，测完删掉就恢复继承
        assert 'query' not in vars(mod.UserProfile)
        mod.UserProfile.query = Boom()
        # 学习位置按列读（read_learning_state，不经过 UserProfile.query）：它也出错
        read_state = mod.read_learning_state
        mod.read_learning_state = Boom().read
        try:
            resp = getattr(anon_client, method)(path, json=body, headers=guest_headers())
        finally:
            del mod.UserProfile.query
            mod.read_learning_state = read_state
        _assert_generic_500(resp, capsys, where)

    def test_native_sqlite_error_keeps_its_reason_in_the_log(self, anon_client, monkeypatch, capsys):
        """直接用 sqlite3 连接的接口（看板、统计）抛的是原生错误，没有 .orig：日志也要留下原因和位置"""
        import sqlite3
        import app_phase as mod
        def boom():
            raise sqlite3.OperationalError('database is locked')
        monkeypatch.setattr(mod, 'get_db_connection', boom)
        resp = anon_client.get('/api/stats')
        assert resp.status_code == 500 and 'locked' not in resp.get_data(as_text=True)
        assert 'stats 出错: OperationalError: database is locked @ test_api.py:' in capsys.readouterr().out

    def test_no_endpoint_returns_the_exception_text(self):
        """接口文件里不再把异常转成字符串放进响应（不管异常变量叫什么）"""
        import re
        for name in ('app_phase.py', 'confusable_api.py'):
            source = (PROJECT_ROOT / name).read_text(encoding='utf-8')
            assert not re.search(r"jsonify\([^\n]*str\(", source), name
            assert not re.search(r"['\"](error|message|details?)['\"]\s*:\s*(str|repr)\(", source), name

    @pytest.mark.parametrize('value, expected', [
        (None, False), ('', False), ('0', False), ('false', False), ('true', False), ('1', True),
    ])
    def test_debug_mode_is_off_unless_flask_debug_is_1(self, monkeypatch, value, expected):
        import app_phase as mod
        if value is None:
            monkeypatch.delenv('FLASK_DEBUG', raising=False)
        else:
            monkeypatch.setenv('FLASK_DEBUG', value)
        # 线上就是这样无参调用（读进程环境）
        assert mod.debug_enabled() is expected

    def test_server_starts_with_the_debug_switch(self):
        """线上直接跑 python app_phase.py：调试模式只能经 debug_enabled() 打开（没捕获的异常会把调用栈和源码回给客户端）"""
        import ast
        tree = ast.parse((PROJECT_ROOT / 'app_phase.py').read_text(encoding='utf-8'))
        runs = [n for n in ast.walk(tree)
                if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == 'run'
                and isinstance(n.func.value, ast.Name) and n.func.value.id == 'app']
        assert runs
        for call in runs:
            # 不许按位置传参（第三个就是 debug），也不许用 ** 展开
            assert not call.args and all(k.arg is not None for k in call.keywords), ast.unparse(call)
            debug = next((k.value for k in call.keywords if k.arg == 'debug'), None)
            assert debug is not None and ast.unparse(debug) == 'debug_enabled()', ast.unparse(call)
            assert not {'use_debugger', 'use_evalex'} & {k.arg for k in call.keywords}, ast.unparse(call)
        # 也不能绕过 app.run 直接打开：app.debug = ...、app.config['DEBUG'] = ...、app.config.update(DEBUG=...)
        def dict_keys(node):
            """配置字面量里的键名：字典的键、键值对（列表、元组、集合里的二元组）的第一个元素；
            字典、列表、元组、集合、* 和 ** 展开都往里拆。值不算（LOG_LEVEL='DEBUG' 不误报）"""
            if isinstance(node, ast.Starred):
                return dict_keys(node.value)
            keys = set()
            if isinstance(node, ast.Dict):
                for key, value in zip(node.keys, node.values):
                    if key is None:
                        keys |= dict_keys(value)
                    elif isinstance(key, ast.Constant):
                        keys.add(key.value)
            elif isinstance(node, (ast.List, ast.Tuple, ast.Set)):
                for elt in node.elts:
                    if isinstance(elt, (ast.Dict, ast.Starred)):
                        keys |= dict_keys(elt)
                    elif isinstance(elt, (ast.List, ast.Tuple)) and elt.elts and isinstance(elt.elts[0], ast.Constant):
                        keys.add(elt.elts[0].value)
                    elif isinstance(elt, (ast.List, ast.Tuple, ast.Set)):
                        keys |= dict_keys(elt)
            return keys

        for node in ast.walk(tree):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target] if isinstance(node, (ast.AugAssign, ast.AnnAssign)) else []
            for target in targets:
                text = ast.unparse(target)
                assert text != 'app.debug' and not text.startswith("app.config['DEBUG']"), text
            if isinstance(node, ast.Call) and ast.unparse(node.func) == 'app.config.update':
                keys = set()
                for kw in node.keywords:
                    keys |= dict_keys(kw.value) if kw.arg is None else {kw.arg}
                for arg in node.args:
                    keys |= dict_keys(arg)
                assert 'DEBUG' not in keys, ast.unparse(node)

    def test_app_is_not_in_debug_mode_after_import(self, app):
        assert not app.debug and not app.config.get('DEBUG')


# ================================================
# 练习判分以后端为准
# ================================================

class TestServerGradesExercises:
    """入库、进度、复习只认后端按题号重判的对错与题型；认不出、或不属于这节练习那个词的题号不入库"""

    def _start(self, client, learner, sid, word_id=1):
        assert client.post('/api/learning/session/start', json={
            'sessionId': sid, 'wordId': word_id, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner)).status_code == 200

    def _post(self, client, learner, body):
        return client.post('/api/learning/exercise/record', json=body, headers=guest_headers(learner))

    def _rows(self, sid):
        import sqlite3
        import app_phase
        conn = sqlite3.connect(app_phase._db_path)
        try:
            return conn.execute('SELECT question_id, question_type, user_answer, correct_answer, is_correct '
                                'FROM exercise_record WHERE session_id = ? ORDER BY id', (sid,)).fetchall()
        finally:
            conn.close()

    def _progress(self, app, learner, word_id=1):
        import app_phase as mod
        with app.app_context():
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=word_id).first()
            return None if row is None else (row.total_attempts, row.correct_attempts)

    def _new_word(self, app, chars, collocations=(), example=None, items=()):
        """建一个测试用的词（单字、搭配、例句、人工命题），返回 (词号, 各人工命题的题号)"""
        import json
        import app_phase as mod
        with app.app_context():
            word = mod.Word(pinyin='pytest', definition='pytest word')
            mod.db.session.add(word)
            mod.db.session.flush()
            for char in chars:
                mod.db.session.add(mod.Character(character=char, pinyin='', definition='', audio='', word_id=word.id))
            for phrase in collocations:
                mod.db.session.add(mod.Collocation(collocation=phrase, translation='t', audio='', word_id=word.id))
            if example:
                mod.db.session.add(mod.Example(sentence=example, pinyin='', translation='t', audio='', word_id=word.id))
            rows = [mod.ExerciseItem(word_id=word.id, question_type=qtype, stem=stem, correct_answer=answer,
                                     options_json=json.dumps(options, ensure_ascii=False) if options else None,
                                     source_deck='pytest-grade', source_slide=i)
                    for i, (qtype, stem, answer, options) in enumerate(items)]
            mod.db.session.add_all(rows)
            mod.db.session.commit()
            return word.id, [f'authored-{row.id}' for row in rows]

    def _delete_word(self, app, word_id):
        import app_phase as mod
        from sqlalchemy import text
        with app.app_context():
            for sql in ("DELETE FROM exercise_record WHERE session_id IN "
                        "(SELECT session_id FROM learning_session WHERE word_id = :w)",
                        "DELETE FROM learning_session WHERE word_id = :w",
                        "DELETE FROM user_progress WHERE word_id = :w",
                        "DELETE FROM exercise_item WHERE word_id = :w",
                        "DELETE FROM character WHERE word_id = :w",
                        "DELETE FROM collocation WHERE word_id = :w",
                        "DELETE FROM example WHERE word_id = :w",
                        "DELETE FROM word WHERE id = :w"):
                mod.db.session.execute(text(sql), {'w': word_id})
            mod.db.session.commit()

    def test_choice_answers_are_judged_by_the_server(self, app, anon_client):
        learner = _learner('gradechoice')
        sid = 's-grade-choice'
        self._start(anon_client, learner, sid)
        questions = _word_questions(1)
        definition = next(q for q in questions if q['type'] == 'definition')
        colloc = next(q for q in questions if q['type'] == 'collocation')
        # 报的答案和库里的不同：当作出题以后题目改过，不入库（不会因此记成对）
        claimed = self._post(anon_client, learner, {**_answer_body(sid, definition, False), 'isCorrect': True,
                                                    'correctAnswer': WRONG_ANSWER, 'userAnswer': WRONG_ANSWER})
        assert claimed.get_json() == {'success': True, 'recorded': False, 'code': 'QUESTION_CHANGED',
                                      'message': 'This question has changed since it was shown; answer not recorded'}
        # 报的题型和库里的不同（编号被另一种题型复用）：同样不入库
        retyped = self._post(anon_client, learner, {**_answer_body(sid, definition, True), 'questionType': 'collocation'})
        assert retyped.get_json()['code'] == 'QUESTION_CHANGED' and retyped.get_json()['recorded'] is False
        # 选错却报「对」：按库里的答案判错；不报题型时题型按库里的存
        lie = {k: v for k, v in _answer_body(sid, definition, False).items() if k != 'questionType'}
        lie = self._post(anon_client, learner, {**lie, 'isCorrect': True})
        assert lie.status_code == 200 and lie.get_json()['isCorrect'] is False
        # 选对却报「错」：按对记
        assert self._post(anon_client, learner, {**_answer_body(sid, colloc, True),
                                                 'isCorrect': False}).get_json()['isCorrect'] is True
        # 选择题和前端一样要完全相同，前面多个空格也不算
        spaced = {**_answer_body(sid, colloc, True), 'userAnswer': ' ' + colloc['correctAnswer']}
        assert self._post(anon_client, learner, spaced).get_json()['isCorrect'] is False
        assert self._rows(sid) == [
            (definition['id'], 'definition', WRONG_ANSWER, definition['correctAnswer'], 0),
            (colloc['id'], 'collocation', colloc['correctAnswer'], colloc['correctAnswer'], 1),
            (colloc['id'], 'collocation', ' ' + colloc['correctAnswer'], colloc['correctAnswer'], 0)]
        assert self._progress(app, learner) == (2, 1), '进度按后端的对错累加；同一题再交不再累加'

    def test_fill_in_answers_are_normalised_like_the_client(self, app, anon_client):
        learner = _learner('gradefill')
        sid = 's-grade-fill'
        word_id, (fill_id,) = self._new_word(app, '师傅', items=[('fill_word', '他是我的师 ( ) 。', '傅', ['父'])])
        try:
            self._start(anon_client, learner, sid, word_id)
            (fill,) = _word_questions(word_id)
            assert fill['id'] == fill_id and fill['options'] == ['父']
            cases = [
                ('\u3000傅 \ufeff', True),                        # 首尾空白（含全角空格、BOM）去掉
                ('父', True),                                     # 另一种也对的写法
                ('[handwriting 1/9 strokes, 2 extra]', False),   # 手写没对上：前端交的是笔画配对说明
                ('傅傅', False),
                ('', False),
            ]
            for i, (user_answer, expected) in enumerate(cases):
                body = {**_answer_body(sid, fill, True), 'userAnswer': user_answer, 'isCorrect': not expected,
                        'attemptId': f'fill-{i}'}
                assert self._post(anon_client, learner, body).get_json()['isCorrect'] is expected, user_answer
        finally:
            self._delete_word(app, word_id)

    def test_normalise_answer_matches_the_client(self):
        from app_phase import normalise_answer
        assert normalise_answer('\u3000 \uff21\uff22\uff43\uff11\uff01\ufeff') == 'abc1!'
        assert normalise_answer('a\u3000b') == 'a b'
        # JS 的 trim 不去这类控制符，Python 的 strip() 会去：要跟前端一致
        assert normalise_answer('\x1c生') == '\x1c生'

    def test_generated_questions_are_judged_too(self, app, anon_client):
        learner = _learner('gradegenerated')
        sid = 's-grade-generated'
        word_id, _ = self._new_word(app, '测试', collocations=('测试一下', '做测试'), example='他们在测试新系统。')
        try:
            self._start(anon_client, learner, sid, word_id)
            questions = {q['id']: q for q in _word_questions(word_id)}
            assert set(questions) == {f'definition-{word_id}', f'collocation-{word_id}-1',
                                      f'collocation-{word_id}-2', f'sentence-{word_id}-1'}
            assert questions[f'sentence-{word_id}-1']['correctAnswer'] == '试', '填词题挖掉最后一个字'
            for i, q in enumerate(questions.values()):
                right = {**_answer_body(sid, q, True), 'isCorrect': False, 'attemptId': f'gen-r{i}'}
                wrong = {**_answer_body(sid, q, False), 'isCorrect': True, 'attemptId': f'gen-w{i}'}
                assert self._post(anon_client, learner, right).get_json()['isCorrect'] is True, q['id']
                assert self._post(anon_client, learner, wrong).get_json()['isCorrect'] is False, q['id']
            assert self._progress(app, learner, word_id) == (4, 4)
        finally:
            self._delete_word(app, word_id)

    def test_answer_to_a_question_changed_since_it_was_shown_is_not_recorded(self, app, anon_client):
        """出题以后部署了新素材、这道题的答案改了：学习者照旧答案答对的，不能按新答案记成错，这条不入库"""
        import app_phase as mod
        learner = _learner('gradestale')
        sid = 's-grade-stale'
        word_id, (item_id,) = self._new_word(app, '师傅', items=[('fill_word', '他是我的师 ( ) 。', '傅', None)])
        try:
            self._start(anon_client, learner, sid, word_id)
            (shown,) = _word_questions(word_id)
            with app.app_context():
                mod.db.session.get(mod.ExerciseItem, int(item_id.split('-')[1])).correct_answer = '父'
                mod.db.session.commit()
            stale = self._post(anon_client, learner, _answer_body(sid, shown, True))
            assert stale.status_code == 200 and stale.get_json()['code'] == 'QUESTION_CHANGED'
            assert stale.get_json()['recorded'] is False
            assert self._rows(sid) == [] and self._progress(app, learner, word_id) is None
            # 没带出题时的答案：按现在的答案判
            unclaimed = {k: v for k, v in _answer_body(sid, shown, True, attemptId='stale-2').items()
                         if k != 'correctAnswer'}
            assert self._post(anon_client, learner, unclaimed).get_json()['isCorrect'] is False
            assert self._rows(sid) == [(item_id, 'fill_word', '傅', '父', 0)]
        finally:
            self._delete_word(app, word_id)

    def test_unknown_or_foreign_questions_are_not_recorded(self, app, anon_client):
        learner = _learner('gradeunknown')
        sid = 's-grade-unknown'
        self._start(anon_client, learner, sid)
        base = _answer_body(sid, _word_questions(1)[0], True)
        other_id, (foreign_item,) = self._new_word(app, '想', items=[('definition', 'to think', '想', ['想', '看'])])
        try:
            first_item = base['questionId']
            number = first_item.split('-')[1]
            # 同一道题换个数字写法（前导零、全角数字）不能当成另一道题；超出整数范围的题号不能报 500
            variants = (f'authored-0{number}', 'authored-' + ''.join(chr(ord(d) + 0xFEE0) for d in number),
                        'authored-' + '9' * 41, 'authored-9223372036854775808', 'definition-01', 'collocation-1-01')
            for question_id in ('q1', 'demo_question_1', foreign_item, 'authored-999999', 'authored-1x',
                                f'definition-{other_id}', 'definition-1-1', 'collocation-1', 'collocation-1-0',
                                'collocation-1-3', 'sentence-1-2', 'Definition-1') + variants:
                resp = self._post(anon_client, learner, {**base, 'questionId': question_id})
                # 仍答成功：前端没存上的作答按顺序排队重传，回错误会让这一条永远卡住后面的作答
                assert resp.status_code == 200, question_id
                assert resp.get_json()['success'] is True and resp.get_json()['recorded'] is False, question_id
            assert self._rows(sid) == []
            assert self._progress(app, learner) is None, '不入库也不累加进度'
        finally:
            self._delete_word(app, other_id)

    def test_answer_that_cannot_be_stored_as_is_does_not_block_the_queue(self, anon_client):
        """半个 emoji 存不进库，回 500 的话前端按顺序重传的队列会一直卡在这一条；特别长的截断再存"""
        learner = _learner('gradesurrogate')
        sid = 's-grade-surrogate'
        self._start(anon_client, learner, sid)
        base = _answer_body(sid, _word_questions(1)[0], False)
        for number, (answer, stored) in enumerate((('\ud83d好', '?好'), ('字' * 5000, '字' * 500))):
            resp = self._post(anon_client, learner, {**base, 'userAnswer': answer, 'attemptId': f'odd-{number}'})
            assert resp.status_code == 200 and resp.get_json()['isCorrect'] is False
            assert self._rows(sid)[-1][2] == stored

    def test_malformed_answers_are_rejected(self, anon_client):
        learner = _learner('grademalformed')
        sid = 's-grade-malformed'
        self._start(anon_client, learner, sid)
        base = _answer_body(sid, _word_questions(1)[0], True)
        without_answer = {k: v for k, v in base.items() if k != 'userAnswer'}
        for body in ({**base, 'questionId': None}, {**base, 'questionId': 7}, {**base, 'questionId': ''},
                     {**base, 'questionId': 'x' * 51}, {**base, 'userAnswer': None}, {**base, 'userAnswer': 3},
                     without_answer, {**base, 'sessionId': None}, [base]):
            resp = self._post(anon_client, learner, body)
            assert resp.status_code == 400 and resp.get_json()['success'] is False, body
        assert self._rows(sid) == []


# ================================================
# 混合复习
# ================================================

# 词、拼音、释义、等级；每个词都有录音。只有「顺利」有搭配和例句（学习期要复习搭配、填词），
# 别的词只出释义题：第一次练习答对就达标，进巩固期
ROUND_WORDS = (
    ('顺利', 'shùnlì', 'adj. smooth; going well', 4), ('顺便', 'shùnbiàn', 'adv. on the way', 4),
    ('水平', 'shuǐpíng', 'n. level', 4), ('睡觉', 'shuìjiào', 'v. to sleep', None),
    ('生活', 'shēnghuó', 'n. life', 4), ('意思', 'yìsi', 'n. meaning', 4),
    ('得', 'děi / dé', 'aux. must', 4), ('买', 'mǎi', 'v. to buy', 3), ('写', 'xiě', 'v. to write', 3),
    ('把', 'bǎ', 'prep. (disposal)', 3), ('喝', 'hē', 'v. to drink', 3), ('的', 'de', 'part. of', 3),
)
ROUND_MATERIALS = {
    'version': 'pytest-1',
    'gloss': {'顺利': 'smooth; going well', '顺便': 'on the way', '水平': 'level', '睡觉': 'to sleep', '生活': 'life',
              '意思': 'meaning', '得': 'must', '买': 'to buy', '写': 'to write', '喝': 'to drink'},
    'fillerGloss': {}, 'noMeaning': ['把'], 'noExtra': ['的'], 'pinyinHint': {'得': 'děi'},
    'meaningConflicts': [], 'listenConflicts': [],
}


class _RoundCase:
    """混合复习测试共用的词和素材"""

    @pytest.fixture(autouse=True, scope='class')
    def _words(self, request, app):
        import json
        import app_phase as mod
        with app.app_context():
            ids = {}
            for index, (hanzi, pinyin, definition, level) in enumerate(ROUND_WORDS):
                word = mod.Word(pinyin=pinyin, definition=definition, hsk_level=level, audio=f'/api/audio/{index:016x}.mp3')
                mod.db.session.add(word)
                mod.db.session.flush()
                ids[hanzi] = word.id
                for char in hanzi:
                    mod.db.session.add(mod.Character(character=char, pinyin='', definition='', audio='', word_id=word.id))
                items = [('definition', definition, [hanzi, '甲', '乙', '丙'])]
                if hanzi == '顺利':
                    items += [('collocation', '工作 ( )', ['顺利', '甲', '乙', '丙']),
                              ('collocation', '( ) 完成', ['顺利', '甲', '乙', '丙']), ('fill_word', '一切都很顺 ( ) 。', None)]
                for slide, (kind, stem, options) in enumerate(items):
                    mod.db.session.add(mod.ExerciseItem(
                        word_id=word.id, question_type=kind, stem=stem, source_deck='pytest-round', source_slide=slide,
                        options_json=json.dumps(options, ensure_ascii=False) if options else None,
                        correct_answer='利' if kind == 'fill_word' else hanzi))
            mod.db.session.commit()
        request.cls.IDS = ids
        yield
        from sqlalchemy import text
        with app.app_context():
            for word_id in ids.values():
                for sql in ("DELETE FROM extra_exercise_record WHERE word_id = :w",
                            "DELETE FROM exercise_record WHERE session_id IN "
                            "(SELECT session_id FROM learning_session WHERE word_id = :w)",
                            "DELETE FROM learning_session WHERE word_id = :w", "DELETE FROM user_progress WHERE word_id = :w",
                            "DELETE FROM exercise_item WHERE word_id = :w", "DELETE FROM character WHERE word_id = :w",
                            "DELETE FROM word WHERE id = :w"):
                    mod.db.session.execute(text(sql), {'w': word_id})
            mod.db.session.commit()

    @pytest.fixture(autouse=True)
    def _materials(self, tmp_path, monkeypatch):
        import app_phase as mod
        self.materials_path = tmp_path / 'review_questions.json'
        self._write_materials()
        monkeypatch.setattr(mod, 'REVIEW_QUESTIONS_PATH', str(self.materials_path))
        monkeypatch.setattr(mod, 'REVIEW_ROUNDS_OFF_FILE', str(tmp_path / 'review_rounds_off'))
        # 删掉的测试词，词号会被别的测试的新词再用：词库索引不能带过去
        monkeypatch.setitem(mod._review_lexicon_cache, 'key', None)

    def _write_materials(self, **changes):
        import json
        self.materials_path.write_text(json.dumps({**ROUND_MATERIALS, **changes}, ensure_ascii=False), encoding='utf-8')

    def _start(self, client, learner, session_id, word, **body):
        resp = client.post('/api/learning/session/start', json={
            'sessionId': session_id, 'wordId': self.IDS[word], 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00', **body}, headers=guest_headers(learner))
        assert resp.status_code == 200, resp.get_json()

    def _practise(self, client, learner, session_id, word, wrong=(), only=None, **body):
        """做一节单词练习：wrong 里的题型答错，only 是只答这些题型"""
        self._start(client, learner, session_id, word, **body)
        questions = client.get(f'/api/learning/word/{self.IDS[word]}/exercises', headers=guest_headers(learner)
                               ).get_json()['data']['questions']
        for q in questions:
            if only is None or q['type'] in only:
                resp = client.post('/api/learning/exercise/record',
                                   json=_answer_body(session_id, q, q['type'] not in wrong, **_sent()),
                                   headers=guest_headers(learner)).get_json()
                assert resp['isCorrect'] is (q['type'] not in wrong), resp

    def _round(self, client, learner, *words, **params):
        ids = ','.join(str(self.IDS.get(w, w)) for w in words)
        resp = client.get(f'/api/review/user/{learner}/round', query_string={'words': ids, **params},
                          headers=guest_headers(learner))
        assert resp.status_code == 200, resp.get_json()
        return resp.get_json()

    def _extra_body(self, session_id, word, kind='listen', correct=True, **changes):
        answer = word if kind == 'listen' else ROUND_MATERIALS['gloss'][word]
        others = ['甲乙', '丙丁', '戊己']
        return {'sessionId': session_id, 'questionId': f'{kind}-{self.IDS[word]}', 'questionType': kind,
                'options': [others[0], answer, *others[1:]], 'selectedAnswer': answer if correct else others[0],
                'startTime': '2026-01-01T10:00:00', **_sent(), **changes}

    def _record(self, client, learner, body):
        return client.post('/api/learning/exercise/record', json=body, headers=guest_headers(learner))

    def _extra_rows(self, app, session_id):
        import app_phase as mod
        with app.app_context():
            rows = mod.ExtraExerciseRecord.query.filter_by(session_id=session_id).order_by(mod.ExtraExerciseRecord.id).all()
            return [{c.name: getattr(r, c.name) for c in r.__table__.columns} for r in rows]


class TestReviewRound(_RoundCase):
    """取一轮的题（/round）、续做前的核对（/round/status）"""

    def test_same_questions_as_single_word_practice(self, app, anon_client):
        """一轮里每个词考哪些题，和现在单词复习时一道不多一道不少"""
        learner = _learner('roundsame')
        # 顺利：E 档，搭配、填词各复习 2 次，释义答对不复习；填词先复习完一次，再看剩下的
        self._practise(anon_client, learner, 's-rsame-1', '顺利', initialLevel='E')
        self._practise(anon_client, learner, 's-rsame-2', '水平')
        for days, only in ((0, None), (30, {'fill_word'}), (30, {'fill_word'}), (30, {'collocation'}), (30, {'collocation'})):
            if days:
                _wait_until_due(learner, days)
                self._practise(anon_client, learner, f's-rsame-3-{len(only)}-{time.monotonic_ns()}', '顺利', only=only)
            items = self._round(anon_client, learner, '顺利', '水平')['data']
            assert [item['word'] for item in items] == ['顺利', '水平']
            for item in items:
                single = anon_client.get(f"/api/learning/word/{item['wordId']}/exercises?limit=5&options=4",
                                         headers=guest_headers(learner)).get_json()['data']['questions']
                assert [q['id'] for q in item['questions']] == [q['id'] for q in single]
                for q, s in zip(item['questions'], single):
                    assert q.keys() == s.keys() and sorted(q['options']) == sorted(s['options'])
        types = [q['type'] for q in items[0]['questions']]
        assert types == ['definition', 'collocation', 'collocation', 'fill_word'], '(前提) 最后已达标，巩固期出全部题型'

    def test_word_fields_match_the_due_list(self, app, anon_client):
        learner = _learner('roundfields')
        self._practise(anon_client, learner, 's-rf-1', '顺利', wrong={'collocation'}, initialLevel='E')
        self._practise(anon_client, learner, 's-rf-2', '水平')
        for number, wrong in enumerate((set(), {'definition'}, set())):
            self._practise(anon_client, learner, f's-rf-3-{number}', '意思', wrong=wrong)
            _wait_until_due(learner)
        due = {r['word_id']: r for r in anon_client.get(f'/api/review/user/{learner}/due?limit=50',
                                                        headers=guest_headers(learner)).get_json()['data']}
        reply = self._round(anon_client, learner, '顺利', '水平', '意思')
        assert reply['success'] is True and reply['enabled'] is True and reply['version'] == 'pytest-1'
        shunli, shuiping, yisi = reply['data']
        assert (shunli['wordId'], shunli['pinyin'], shunli['definition'], shunli['audio']) == \
            (self.IDS['顺利'], 'shùnlì', 'adj. smooth; going well', '/api/audio/0000000000000000.mp3')
        assert (shunli['phase'], shunli['missedTypes'], shunli['reviewsRemaining']) == ('learning', ['collocation'], 6)
        assert {q['type'] for q in shunli['questions']} == {'collocation', 'fill_word'}
        assert (shuiping['phase'], shuiping['missedTypes'], shuiping['reviewsRemaining']) == ('consolidation', [], 0)
        assert (yisi['phase'], yisi['missedTypes']) == ('relearning', []), '没通过之后又通过了一次'
        for item in reply['data']:
            assert item['recommendedModule'] == due[item['wordId']]['recommended_module']
            assert item['reviewsRemaining'] == due[item['wordId']]['reviews_remaining']

    def test_words_not_ready_for_a_round_are_left_out(self, app, anon_client):
        learner, other = _learner('roundskip'), _learner('roundskipother')
        self._practise(anon_client, learner, 's-rk-1', '水平')
        self._practise(anon_client, learner, 's-rk-2', '顺利', only={'definition'})  # 搭配、填词的第一次练习还没做
        self._practise(anon_client, other, 's-rk-3', '意思')
        words = lambda *asked: [item['word'] for item in self._round(anon_client, learner, *asked)['data']]
        assert words('顺利', '意思', '生活', 999999, '水平') == [], '最多看前 4 个'
        assert words('顺利', '意思', 999999, '水平') == ['水平'], '没练完第一次的、别人的、不存在的都略过'
        assert words('水平', '水平') == ['水平']
        assert words('abc', '', '-1', '水平') == ['水平'] and words('0', '9' * 30, '１') == [] and words() == []
        # 按给的先后
        self._practise(anon_client, learner, 's-rk-4', '生活')
        assert words('生活', '水平') == ['生活', '水平'] and words('水平', '生活') == ['水平', '生活']

    def test_only_your_own_round(self, app, anon_client):
        learner = _learner('roundowner')
        for path in ('round?words=1', 'round/status?sessions=1:&since=2026-01-01T00:00:00Z'):
            resp = anon_client.get(f'/api/review/user/{learner}/{path}', headers=guest_headers(OTHER_GUEST))
            assert resp.status_code == 403 and resp.get_json()['code'] == 'PERMISSION_DENIED'
            assert app.test_client().get(f'/api/review/user/{learner}/{path}').status_code == 401

    def test_taking_a_round_writes_nothing(self, app, anon_client):
        import sqlite3
        learner = _learner('roundreadonly')
        self._practise(anon_client, learner, 's-ro-1', '水平')
        def dump():
            conn = sqlite3.connect(app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', ''))
            try:
                return list(conn.iterdump())
            finally:
                conn.close()
        before = dump()
        assert self._round(anon_client, learner, '水平')['data'][0]['extra']
        assert dump() == before

    def test_extra_questions(self, app, anon_client):
        learner = _learner('roundextra')
        for number, word in enumerate(('水平', '得', '把', '的')):
            self._practise(anon_client, learner, f's-rx-{number}', word)
        reply = self._round(anon_client, learner, '水平', '得', '把', '的')
        shuiping, dei, ba, de = (item['extra'] for item in reply['data'])
        listen, meaning = shuiping['listen'], shuiping['meaning']
        number = self.IDS['水平']
        assert shuiping['preferred'] == ('listen', 'meaning')[number % 2], '没考过的按词号奇偶'
        assert (listen['id'], listen['type'], listen['answer']) == (f'listen-{number}', 'listen', '水平')
        assert listen['audio'] == f"/api/audio/{2:016x}.mp3"
        index = {hanzi: i for i, (hanzi, *_) in enumerate(ROUND_WORDS)}
        for option in listen['options']:
            assert option['audio'] == f"/api/audio/{index[option['text']]:016x}.mp3", '用词库里这个词自己的录音'
            assert option['meaning'] == ROUND_MATERIALS['gloss'].get(option['text']), '选错了要告诉学习者选的是什么意思'
        assert all(ROUND_MATERIALS['gloss'][o['word']] == o['text'] for o in meaning['options']), '每个意思是哪个词的'
        assert (meaning['id'], meaning['type'], meaning['stem'], meaning['pinyin'], meaning['answer']) == \
            (f'meaning-{number}', 'meaning', '水平', None, 'level')
        for question in (listen, meaning):
            texts = [o['text'] for o in question['options']]
            assert len(set(texts)) == 4 and question['answer'] in texts
        assert dei['meaning']['pinyin'] == 'děi', '多音字题目带拼音，写短释义对应的那个读音'
        assert ba['meaning'] is None and ba['listen'] and ba['preferred'] == 'listen', '虚词只考听音'
        assert de is None
        # 当天到期的词太多时前端带 extras=0：只有论文三种题
        plain = self._round(anon_client, learner, '水平', '得', extras=0)['data']
        assert [item['extra'] for item in plain] == [None, None]
        # 说了现在不方便听（quiet=1）：三、四级的词也不出听音题，看词选意思照出
        quiet = [item['extra'] for item in self._round(anon_client, learner, '水平', '得', quiet=1)['data']]
        assert [extra['listen'] for extra in quiet] == [None, None] and quiet[0]['meaning'] and quiet[0]['preferred'] == 'meaning'
        assert [[q['id'] for q in item['questions']] for item in plain] == \
            [[q['id'] for q in item['questions']] for item in reply['data'][:2]]

    def test_which_extra_question_comes_next(self, app, anon_client):
        """上次答错的那种再考一次，答对了换另一种；这一轮末尾的重考不算"""
        learner = _learner('roundprefer')
        self._practise(anon_client, learner, 's-rp-0', '水平')
        preferred = lambda: self._round(anon_client, learner, '水平')['data'][0]['extra']['preferred']
        for number, (kind, correct, expected) in enumerate((
                ('listen', True, 'meaning'), ('meaning', False, 'meaning'), ('meaning', True, 'listen'),
                ('listen', False, 'listen'))):
            sid = f's-rp-{number + 1}'
            self._start(anon_client, learner, sid, '水平')
            assert self._record(anon_client, learner, self._extra_body(sid, '水平', kind, correct)).get_json()['recorded'] is True
            if not correct:
                retry = self._extra_body(sid, '水平', kind, True, isRetry=True)
                assert self._record(anon_client, learner, retry).get_json()['recorded'] is True
            assert preferred() == expected, (kind, correct)
        # 别人考过的不影响；补传到的旧作答按真正答的时间排，不盖掉最近一次
        self._start(anon_client, learner, 's-rp-late', '水平')
        late = self._extra_body('s-rp-late', '水平', 'meaning', False, **_sent(hours_ago=5))
        assert self._record(anon_client, learner, late).get_json()['recorded'] is True
        assert preferred() == 'listen'

    @pytest.mark.parametrize('broken', [None, '{"version": "x"', '{"version": "x", "gloss": []}'])
    def test_no_extra_questions_without_materials(self, app, anon_client, broken):
        learner = _learner('roundnomaterial')
        self._practise(anon_client, learner, f's-rn-{time.monotonic_ns()}', '水平')
        if broken is None:
            self.materials_path.unlink()
        else:
            self.materials_path.write_text(broken, encoding='utf-8')
        reply = self._round(anon_client, learner, '水平')
        assert reply['enabled'] is True and reply['version'] is None
        assert reply['data'][0]['extra'] is None and reply['data'][0]['questions'], '论文的题照常出'

    def test_trouble_with_extra_questions_does_not_stop_the_round(self, app, anon_client, monkeypatch, capsys):
        import app_phase as mod
        learner = _learner('roundtrouble')
        self._practise(anon_client, learner, 's-rt-1', '水平')
        def boom(*args):
            raise RuntimeError('no such thing')
        with monkeypatch.context() as patched:
            patched.setattr(mod, 'last_extra_answers', boom)
            item = self._round(anon_client, learner, '水平')['data'][0]
        assert item['extra'] is None and item['questions']
        assert '新题没配出来' in capsys.readouterr().err
        monkeypatch.setattr(mod, 'EXTRA_EXERCISE_SCHEMA_READY', False)
        assert self._round(anon_client, learner, '水平')['data'][0]['extra'] is None, '作答存不了就不出'

    def test_one_broken_word_does_not_take_the_others_down(self, app, anon_client, monkeypatch, capsys):
        import app_phase as mod
        learner = _learner('roundbroken')
        for i, word in enumerate(('水平', '顺利')):
            self._practise(anon_client, learner, f's-rb-{i}', word)
        real = mod.word_exercise_set
        def broken(word, *args, **kwargs):
            if word.id == self.IDS['水平']:
                raise ValueError('bad options')
            return real(word, *args, **kwargs)
        monkeypatch.setattr(mod, 'word_exercise_set', broken)
        reply = self._round(anon_client, learner, '水平', '顺利')
        assert [item['wordId'] for item in reply['data']] == [self.IDS['顺利']]
        assert '取不到这个词的题' in capsys.readouterr().err

    def test_switched_off(self, app, anon_client, tmp_path):
        """data/review_rounds_off：放上这个文件马上退回逐词复习，不用重启；已经开始的一轮照样能交作答"""
        learner = _learner('roundoff')
        self._practise(anon_client, learner, 's-roff-1', '水平')
        status = {'query_string': {'sessions': f"{self.IDS['水平']}:", 'since': '2026-01-01T00:00:00Z'},
                  'headers': guest_headers(learner)}
        switch = tmp_path / 'review_rounds_off'
        for enabled in (True, False, True):
            switch.unlink(missing_ok=True) if enabled else switch.touch()
            reply = self._round(anon_client, learner, '水平')
            assert reply['success'] is True and reply['enabled'] is enabled and bool(reply['data']) is enabled
            assert anon_client.get(f'/api/review/user/{learner}/round/status', **status).get_json()['enabled'] is enabled
            self._start(anon_client, learner, f's-roff-x{enabled}', '水平')
            assert self._record(anon_client, learner, self._extra_body(f's-roff-x{enabled}', '水平')).get_json()['recorded'] is True

    def test_word_list_is_not_reread_every_time(self, app, anon_client, monkeypatch):
        import app_phase as mod
        learner = _learner('roundcache')
        self._practise(anon_client, learner, 's-rc-1', '水平')
        built, real = [], mod.review_round.Lexicon
        monkeypatch.setattr(mod.review_round, 'Lexicon', lambda *args: built.append(1) or real(*args))
        for _ in range(3):
            self._round(anon_client, learner, '水平')
        assert len(built) == 1
        monkeypatch.setattr(mod, 'REVIEW_LEXICON_SECONDS', 0)
        self._round(anon_client, learner, '水平')
        assert len(built) == 2, '隔一阵重读'

    # ---- 续做前的核对 ----

    def _status(self, client, learner, since, **sessions):
        reply = client.get(f'/api/review/user/{learner}/round/status', query_string={
            'sessions': ','.join(f'{self.IDS[w]}:{sid}' for w, sid in sessions.items()), 'since': since,
        }, headers=guest_headers(learner))
        assert reply.status_code == 200, reply.get_json()
        names = {str(self.IDS[w]): w for w in sessions}
        return {names[k]: v['superseded'] for k, v in reply.get_json()['data'].items()}

    def test_superseded(self, app, anon_client):
        learner, other = _learner('roundstatus'), _learner('roundstatusother')
        for number, word in enumerate(('水平', '生活', '意思')):
            self._practise(anon_client, learner, f's-rs-old-{number}', word)
        time.sleep(0.01)
        since = self._round(anon_client, learner, '水平', '生活', '意思')['startedAt']
        assert since.endswith('Z')
        asked = {'水平': 's-rs-new', '生活': '', '意思': ''}
        everyone = lambda: self._status(anon_client, learner, since, **asked)
        assert everyone() == {'水平': False, '生活': False, '意思': False}, '这一轮开始之前做的不算'
        # 这一轮自己的会话里答的不算
        self._practise(anon_client, learner, 's-rs-new', '水平')
        assert everyone() == {'水平': False, '生活': False, '意思': False}
        # 建了会话、没答题不算；别人答的不算
        self._start(anon_client, learner, 's-rs-opened', '生活')
        self._practise(anon_client, other, 's-rs-other', '生活')
        assert everyone()['生活'] is False
        # 断网时在这一轮开始之前答的、现在才传上来：按真正答的时间，不算
        self._start(anon_client, learner, 's-rs-late', '意思')
        question = _word_questions(self.IDS['意思'])[0]
        self._record(anon_client, learner, _answer_body('s-rs-late', question, True, **_sent(hours_ago=3)))
        assert everyone()['意思'] is False
        # 在旧会话里接着答、换了设备新开一节，都算；没建过会话的词也认得出
        self._record(anon_client, learner, _answer_body('s-rs-late', question, True, **_sent()))
        self._practise(anon_client, learner, 's-rs-phone', '水平')
        assert everyone() == {'水平': True, '生活': False, '意思': True}

    def test_answers_from_old_clients_also_supersede(self, app, anon_client):
        """旧 App 不报发送时间（answered_at 为空）：按服务器收到的时间"""
        learner = _learner('roundstatusold')
        self._practise(anon_client, learner, 's-ros-1', '水平')
        time.sleep(0.01)
        since = self._round(anon_client, learner, '水平')['startedAt']
        self._start(anon_client, learner, 's-ros-2', '水平')
        self._record(anon_client, learner, _answer_body('s-ros-2', _word_questions(self.IDS['水平'])[0], True))
        assert self._status(anon_client, learner, since, 水平='s-ros-round') == {'水平': True}

    def _two_devices(self, client, learner, prefix, word='水平'):
        """巩固期的词到期，手机先取了一轮、还没答；这时在网页上把它复习完、全对。返回手机那一轮的 startedAt"""
        self._practise(client, learner, f'{prefix}-first', word)
        _wait_until_due(learner)
        time.sleep(0.01)
        started = self._round(client, learner, word)
        assert started['data'][0]['phase'] == 'consolidation', '(前提) 已达标'
        self._practise(client, learner, f'{prefix}-web', word)
        return started['startedAt']

    def _schedule(self, app, learner, word='水平'):
        import app_phase as mod
        with app.app_context():
            state = mod.review_state(learner, self.IDS[word])
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.IDS[word]).one()
            return state['consolidation_level'], row.next_review_suggested, row.review_count

    def test_old_round_does_not_undo_a_review_finished_on_another_device(self, app, anon_client):
        """手机上早先取的一轮，等网页复习完同一个词才答第一题、答错：作答照存，不把刚排好的日程打回明天"""
        learner = _learner('roundstale')
        since = self._two_devices(anon_client, learner, 's-st')
        planned = self._schedule(app, learner)
        self._start(anon_client, learner, 's-st-phone', '水平', roundStartedAt=since)
        question = _word_questions(self.IDS['水平'])[0]
        body = _answer_body('s-st-phone', question, False, attemptId='st-1', tzOffset=-480, **_sent())
        reply = self._record(anon_client, learner, body).get_json()
        assert reply['success'] is True and reply['isCorrect'] is False
        import app_phase as mod
        with app.app_context():
            assert mod.ExerciseRecord.query.filter_by(session_id='s-st-phone').count() == 1, '答了什么照样记下'
        assert self._schedule(app, learner) == planned
        due = anon_client.get(f'/api/review/user/{learner}/due?limit=50', headers=guest_headers(learner)).get_json()['data']
        assert due == []
        # 到期列表那条路（一次查齐）算出来的也一样
        item = next(r for r in anon_client.get(f'/api/analytics/user/{learner}/progress', headers=guest_headers(learner)
                                               ).get_json()['data'] if r['wordId'] == self.IDS['水平'])
        assert item['nextReview'].startswith(planned[1].strftime('%Y-%m-%d %H:%M:%S'))
        # 过了一阵再到期，在新的一轮里答错：照常打回底档
        _wait_until_due(learner, 60)
        since = self._round(anon_client, learner, '水平')['startedAt']
        self._start(anon_client, learner, 's-st-later', '水平', roundStartedAt=since)
        self._record(anon_client, learner, _answer_body('s-st-later', question, False, **_sent()))
        assert self._schedule(app, learner)[1] < planned[1]

    def test_old_round_order_of_arrival_makes_no_difference(self, app, anon_client):
        """网页那节断网、比手机的作答还晚传到：日程也一样（先后只看真正答的时间）"""
        from datetime import datetime, timedelta
        import app_phase as mod
        learner = _learner('roundstalelate')
        self._practise(anon_client, learner, 's-sl-first', '水平')
        _wait_until_due(learner)
        since = '2026-01-01T00:00:00Z'  # 远早于下面两节
        question = _word_questions(self.IDS['水平'])[0]
        self._start(anon_client, learner, 's-sl-phone', '水平', roundStartedAt=since)
        self._record(anon_client, learner, _answer_body('s-sl-phone', question, False, **_sent(hours_ago=1)))
        assert self._schedule(app, learner)[0] == 0
        with app.app_context():
            assert mod.review_state(learner, self.IDS['水平'])['last_wrong_types'] == ['definition']
        self._start(anon_client, learner, 's-sl-web', '水平')
        self._record(anon_client, learner, _answer_body('s-sl-web', question, True, **_sent(hours_ago=2)))
        level, due, _ = self._schedule(app, learner)
        assert level == 1 and due > datetime.utcnow() + timedelta(days=5)

    def test_old_round_from_a_stale_due_list(self, app, anon_client):
        """到期列表是网页复习完之前取的、这一轮的题是之后才取的：拿列表的时间（asOf）当这一轮的开始，照样认得出来"""
        learner = _learner('roundstalelist')
        self._practise(anon_client, learner, 's-so-first', '水平')
        _wait_until_due(learner)
        listed = anon_client.get(f'/api/review/user/{learner}/due', headers=guest_headers(learner)).get_json()
        assert [row['word_id'] for row in listed['data']] == [self.IDS['水平']] and listed['asOf'].endswith('Z')
        time.sleep(0.01)
        self._practise(anon_client, learner, 's-so-web', '水平')
        planned = self._schedule(app, learner)
        self._start(anon_client, learner, 's-so-phone', '水平', roundStartedAt=listed['asOf'])
        reply = self._record(anon_client, learner, _answer_body('s-so-phone', _word_questions(self.IDS['水平'])[0], False, **_sent())).get_json()
        assert self._schedule(app, learner) == planned
        assert reply['superseded'] is True, '告诉客户端剩下的不用做了'
        # 响应丢了重发的也告诉
        body = _answer_body('s-so-phone', _word_questions(self.IDS['水平'])[0], False, attemptId='so-1', **_sent())
        assert self._record(anon_client, learner, body).get_json()['superseded'] is True
        again = self._record(anon_client, learner, body).get_json()
        assert (again['duplicate'], again['superseded']) == (True, True)

    def test_old_round_does_not_change_the_later_plan(self, app, anon_client):
        """不算数的旧轮次答错了，之后再排日程时掌握度、连对连错也不看它：和没有这一节排得一样"""
        plans = {}
        for name in ('roundclean', 'roundmixed'):
            learner = _learner(name)
            since = self._two_devices(anon_client, learner, f's-{name}')
            if name == 'roundmixed':
                self._start(anon_client, learner, f's-{name}-phone', '水平', roundStartedAt=since)
                self._record(anon_client, learner, _answer_body(f's-{name}-phone', _word_questions(self.IDS['水平'])[0], False, **_sent()))
            _wait_until_due(learner, 40)
            self._practise(anon_client, learner, f's-{name}-later', '水平')
            level, due, count = self._schedule(app, learner)
            plans[name] = (level, due.replace(minute=0, second=0, microsecond=0), count)
        assert plans['roundmixed'] == plans['roundclean']

    def test_answers_that_still_count(self, app, anon_client):
        """不能误伤的：旧轮次比另一台设备先答的（晚到也算）、没带 roundStartedAt 的旧客户端、复习完以后另开的练习、
        隔到下一次能算的时候才答的、另一台设备没通过的"""
        from datetime import datetime, timedelta
        tomorrow = lambda learner: self._schedule(app, learner)[0] == 0 and \
            self._schedule(app, learner)[1] < datetime.utcnow() + timedelta(days=1, minutes=1)
        question = _word_questions(self.IDS['水平'])[0]

        def wrong(name, *, session, since=None, hours_ago=0.0):
            learner = _learner(name)
            self._start(anon_client, learner, session, '水平', **({'roundStartedAt': since} if since else {}))
            self._record(anon_client, learner, _answer_body(session, question, False, **_sent(hours_ago=hours_ago)))

        # 旧 App：不带，照旧
        self._two_devices(anon_client, _learner('stcountold'), 's-sc-old')
        wrong('stcountold', session='s-sc-old-phone')
        assert tomorrow(_learner('stcountold'))
        # 复习完以后才取的一轮（比如那节没排好、又到期了）
        self._two_devices(anon_client, _learner('stcountnew'), 's-sc-new')
        time.sleep(0.01)
        since = self._round(anon_client, _learner('stcountnew'), '水平')['startedAt']
        wrong('stcountnew', session='s-sc-new-phone', since=since)
        assert tomorrow(_learner('stcountnew'))
        # 隔了几天、已经到了下一次能算的时候才答的旧轮次：是真忘了
        learner = _learner('stcountdays')
        since = self._two_devices(anon_client, learner, 's-sc-days')
        _wait_until_due(learner, 3)
        wrong('stcountdays', session='s-sc-days-phone', since='2026-01-01T00:00:00Z')
        assert tomorrow(learner)
        # 旧轮次的第一题比网页那节还早答，只是晚传到：按作答时间在前，打回底档；网页那节同一天，不算升档
        learner = _learner('stcountearly')
        self._practise(anon_client, learner, 's-sc-early-first', '水平')
        _wait_until_due(learner)
        self._practise(anon_client, learner, 's-sc-early-web', '水平')
        wrong('stcountearly', session='s-sc-early-phone', since='2026-01-01T00:00:00Z', hours_ago=1)
        assert self._schedule(app, learner)[0] == 0
        # 另一台设备那节没通过：两节都没通过
        learner = _learner('stcountfail')
        self._practise(anon_client, learner, 's-sc-fail-first', '水平')
        _wait_until_due(learner)
        since = self._round(anon_client, learner, '水平')['startedAt']
        self._practise(anon_client, learner, 's-sc-fail-web', '水平', wrong={'definition'})
        before = self._schedule(app, learner)
        wrong('stcountfail', session='s-sc-fail-phone', since=since)
        assert tomorrow(learner) and self._schedule(app, learner)[2] == before[2] + 1

    def test_bad_round_start_is_ignored(self, app, anon_client):
        import app_phase as mod
        learner = _learner('roundstalebad')
        for number, value in enumerate((None, '', 'yesterday', 5, ['x'])):
            self._start(anon_client, learner, f's-sb-{number}', '水平', roundStartedAt=value)
        with app.app_context():
            assert {s.round_started_at for s in mod.LearningSession.query.filter_by(user_id=learner)} == {None}

    def test_status_needs_a_time(self, anon_client):
        learner = _learner('roundstatusbad')
        for since in ('', 'yesterday', '2026-01-01'):
            resp = anon_client.get(f'/api/review/user/{learner}/round/status', query_string={'sessions': '1:', 'since': since},
                                   headers=guest_headers(learner))
            assert resp.status_code == 400 and resp.get_json()['success'] is False
        ok = anon_client.get(f'/api/review/user/{learner}/round/status',
                             query_string={'sessions': 'x:1,,3', 'since': '2026-01-01T00:00:00Z'},
                             headers=guest_headers(learner)).get_json()
        assert ok['success'] is True and ok['data'] == {'3': {'superseded': False}}, '不是词号的略过'


class TestChangedStemKeepsItsNumber:
    """换题库时题干改了、位置和题型没变的：还是原来那个题号，正在复习的人交上来的旧题才认得出"""

    def test_sync(self, tmp_path):
        import importlib.util
        import sqlite3
        import app_phase as mod
        from pathlib import Path
        path = Path(mod.__file__).resolve().parent / 'scripts' / 'import_hsk4_batches.py'
        spec = importlib.util.spec_from_file_location('import_batches_sync', path)
        batches = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(batches)
        conn = sqlite3.connect(tmp_path / 'items.db')
        conn.execute("""CREATE TABLE exercise_item (id INTEGER PRIMARY KEY, word_id INTEGER, question_type TEXT, stem TEXT, options_json TEXT,
                        correct_answer TEXT, source_deck TEXT, source_slide INTEGER, created_at TEXT,
                        UNIQUE (source_deck, source_slide, question_type, stem))""")
        question = lambda kind, stem, answer, options=None: {'question_type': kind, 'stem': stem, 'options': options, 'correct_answer': answer}
        rows = lambda: conn.execute('SELECT id, question_type, stem, options_json, correct_answer FROM exercise_item ORDER BY source_slide').fetchall()
        first = [question('definition', 'd', '顺利', ['顺利', '甲']), question('collocation', 'a ( )', '顺利', ['顺利', '乙']),
                 question('fill_word', '旧句 ( )', '利')]
        assert batches.sync_exercises(conn, 1, 'deck', first, 'now') == (3, 0, 0)
        ids = [row[0] for row in rows()]
        # 填字换了句子和要填的字，搭配换了选项，释义换成了别的题型
        second = [question('collocation', 'b ( )', '顺利', ['顺利', '丙']), question('collocation', 'a ( )', '顺利', ['顺利', '丁']),
                  question('fill_word', '新句 ( )', '顺')]
        assert batches.sync_exercises(conn, 1, 'deck', second, 'now') == (1, 2, 1)
        after = rows()
        assert [row[0] for row in after][1:] == ids[1:], '题号不变'
        assert [(row[2], row[4]) for row in after] == [('b ( )', '顺利'), ('a ( )', '顺利'), ('新句 ( )', '顺')] and '丁' in after[1][3]
        assert batches.sync_exercises(conn, 1, 'deck', second, 'now') == (0, 0, 0)


class TestUnjudgedQuestions(_RoundCase):
    """题库换了以后，正在复习的人交上来的旧题判不了分（recorded: false）：不能因为少了这道题就把词算成没通过"""

    def _state(self, app, learner, word='顺利'):
        import app_phase as mod
        with app.app_context():
            state = mod.review_state(learner, self.IDS[word])
            row = mod.UserProgress.query.filter_by(user_id=learner, word_id=self.IDS[word]).first()
            return state, row and row.next_review_suggested

    def _mastered(self, app, client, learner):
        """顺利（释义一道、搭配两道、填字一道）复习到巩固期，今天到期"""
        for number in range(12):
            self._practise(client, learner, f's-{learner[6:16]}-{number}', '顺利', initialLevel='E')
            _wait_until_due(learner)
            if self._state(app, learner)[0]['completed']:
                return
        raise AssertionError('没到巩固期')

    def _session(self, client, learner, session_id, wrong=(), changed=(), skip=()):
        """做一节四道题：wrong 里的题型错一道，changed 里的题型出题以后题库改过，skip 里的没答"""
        self._start(client, learner, session_id, '顺利')
        missed = set()
        for question in _word_questions(self.IDS['顺利']):
            kind = question['type']
            if kind in skip:
                continue
            right = kind not in wrong or kind in missed
            missed.add(kind)
            body = _answer_body(session_id, question, right, **_sent())
            if kind in changed:
                body['correctAnswer'] = body['userAnswer'] = '旧'
            reply = self._record(client, learner, body).get_json()
            assert reply.get('recorded') is (False if kind in changed else None), reply

    def test_a_changed_question_does_not_fail_the_review(self, app, anon_client):
        """巩固期四道错一道，对的那道填字判不了：和四道都收到（四对三）排得一样，不是三对二没通过"""
        results = {}
        for name, session in (('ujfull', {'wrong': {'definition'}}), ('ujchanged', {'wrong': {'definition'}, 'changed': {'fill_word'}}),
                              ('ujskipped', {'wrong': {'definition'}, 'skip': {'fill_word'}}), ('ujright', {'changed': {'fill_word'}}),
                              ('ujallright', {})):
            learner = _learner(name)
            self._mastered(app, anon_client, learner)
            self._session(anon_client, learner, f's-{name}', **session)
            state, due = self._state(app, learner)
            results[name] = (state['consolidation_level'], state['review_count'], due.replace(minute=0, second=0, microsecond=0), state['struggled'])
        assert results['ujchanged'] == results['ujfull']
        assert results['ujright'] == results['ujallright'], '其余全对：照常升档'
        assert results['ujskipped'][2] < results['ujfull'][2], '(对照) 真没答的不补'

    def test_two_changed_questions_set_the_session_aside(self, app, anon_client):
        """两道以上判不了：说不准会不会，这一节不升不降，词留在今天到期；重做一次照常算。其余的对错都一样"""
        for name, wrong in (('ujtworight', ()), ('ujtwowrong', ('definition',))):
            learner = _learner(name)
            self._mastered(app, anon_client, learner)
            before, due = self._state(app, learner)
            self._session(anon_client, learner, f's-{name}', wrong=wrong, changed={'collocation'})
            after, now_due = self._state(app, learner)
            keys = ('consolidation_level', 'review_count', 'last_change_session')
            assert [after[k] for k in keys] == [before[k] for k in keys]
            assert now_due == due, '还在今天到期'
            self._session(anon_client, learner, f's-{name}-again')
            assert self._state(app, learner)[0]['consolidation_level'] == before['consolidation_level'] + 1

    def test_only_questions_the_server_knows_count(self, app, anon_client):
        """编的题号、别的词的题、题型对不上的，都不记：不能靠它把没通过变成通过"""
        import app_phase as mod
        learner = _learner('ujunknown')
        self._mastered(app, anon_client, learner)
        self._session(anon_client, learner, 's-uju', wrong={'definition'}, skip={'fill_word'})
        other = _word_questions(self.IDS['水平'])[0]
        fill = next(q for q in _word_questions(self.IDS['顺利']) if q['type'] == 'fill_word')
        for question in ({'id': 'authored-999999', 'type': 'fill_word'}, other, {**fill, 'type': 'definition'}):
            body = {**_answer_body('s-uju', {**question, 'correctAnswer': 'x'}, True), **_sent()}
            assert self._record(anon_client, learner, body).get_json()['recorded'] is False
        with app.app_context():
            assert mod.LearningSession.query.filter_by(session_id='s-uju').one().unjudged is None
        from datetime import datetime, timedelta
        assert self._state(app, learner)[1] < datetime.utcnow() + timedelta(days=1, minutes=1), '三道对两道，没通过'

    def test_extra_ones_are_ignored_once_the_type_is_complete(self, app, anon_client):
        """该有的道数都收到了，另外还有判不了的（同题型的别的题）：不影响这一节"""
        states = []
        for name, extra in (('ujcomplete', False), ('ujextra', True)):
            learner = _learner(name)
            self._mastered(app, anon_client, learner)
            self._session(anon_client, learner, f's-{name}')
            for question, kind in ((f"definition-{self.IDS['顺利']}", 'definition'), (f"collocation-{self.IDS['顺利']}-9", 'collocation')):
                if extra:
                    body = {**_answer_body(f's-{name}', {'id': question, 'type': kind, 'correctAnswer': 'x'}, True), **_sent()}
                    assert self._record(anon_client, learner, body).get_json()['recorded'] is False
            state, _ = self._state(app, learner)
            states.append((state['consolidation_level'], state['review_count']))
        assert states[0] == states[1] and states[0][0] == 1

    def test_its_time_counts_too(self, app, anon_client):
        """判不了的那道也是那时候答的：首答、末答都算上它，和能判的时候一样"""
        questions = _word_questions(self.IDS['顺利'])
        spans = set()
        for name, stale in (('ujtimefull', None), ('ujtimefirst', 0), ('ujtimelast', 3)):
            learner = _learner(name)
            self._mastered(app, anon_client, learner)
            self._start(anon_client, learner, f's-{name}', '顺利')
            for index, question in enumerate(questions):
                body = _answer_body(f's-{name}', question, True, **_sent(hours_ago=4 - index))
                self._record(anon_client, learner, {**body, 'correctAnswer': '旧'} if index == stale else body)
            state, _ = self._state(app, learner)
            from datetime import datetime
            spans.add((state['consolidation_level'], round((datetime.utcnow() - state['last_change_at']).total_seconds() / 60)))
        assert spans == {(1, 60)}, spans

    def test_learning_phase_counts_it_as_reviewed(self, app, anon_client):
        """学习期：搭配都收到、填字判不了，两种的次数都减一，不是填字漏掉一次；第一次练习要真答过才定次数"""
        learner = _learner('ujlearning')
        self._session(anon_client, learner, 's-ujl-first', changed={'fill_word'})
        state, _ = self._state(app, learner)
        assert state['pending'] == ['fill_word'], '第一次练习判不了的不当成答对'
        self._practise(anon_client, learner, 's-ujl-second', '顺利', initialLevel='E')
        before = self._state(app, learner)[0]['remaining']
        assert before['collocation'] > 0 and before['fill_word'] > 0, before
        _wait_until_due(learner)
        self._session(anon_client, learner, 's-ujl-third', changed={'fill_word'})
        after = self._state(app, learner)[0]['remaining']
        assert (after['collocation'], after['fill_word']) == (before['collocation'] - 1, before['fill_word'] - 1)

    def test_nothing_recorded_changes_nothing(self, app, anon_client):
        """一道都判不了：日程不动，今天还到期，重做一次照常算"""
        learner = _learner('ujnothing')
        self._mastered(app, anon_client, learner)
        before = self._state(app, learner)
        self._session(anon_client, learner, 's-ujn', changed={'definition', 'collocation', 'fill_word'})
        assert self._state(app, learner)[1] == before[1]
        self._session(anon_client, learner, 's-ujn-again')
        assert self._state(app, learner)[0]['consolidation_level'] == before[0]['consolidation_level'] + 1

    def test_order_of_arrival_makes_no_difference(self, app, anon_client):
        """判不了的先到、最后到，一样"""
        import itertools
        questions = _word_questions(self.IDS['顺利'])
        seen = set()
        for number, order in enumerate(list(itertools.permutations(range(4)))[::5]):
            learner = _learner(f'ujorder{number}')
            self._mastered(app, anon_client, learner)
            self._start(anon_client, learner, f's-ujo-{number}', '顺利')
            for index in order:
                question = questions[index]
                body = _answer_body(f's-ujo-{number}', question, question['type'] != 'definition', **_sent())
                if question['type'] == 'fill_word':
                    body['correctAnswer'] = '旧'
                self._record(anon_client, learner, body)
            state, _ = self._state(app, learner)
            seen.add((state['consolidation_level'], state['review_count'], state['struggled']))
        assert len(seen) == 1, seen


class TestExtraExerciseRecord(_RoundCase):
    """两种新题的作答：后端判分、单独存、不影响排期，存不了时也不回错误码"""

    def test_server_grades_and_stores(self, app, anon_client):
        import json
        learner, sid = _learner('extrastore'), 's-ex-1'
        self._start(anon_client, learner, sid, '水平')
        body = self._extra_body(sid, '水平', 'listen', True, attemptId='ex-1', isCorrect=False, tzOffset=-480,
                                responseTimeSeconds=3.5, materialVersion='older')
        reply = self._record(anon_client, learner, body)
        assert reply.status_code == 200
        assert reply.get_json() == {'success': True, 'recorded': True, 'isCorrect': True}, '不信客户端报的对错'
        body = self._extra_body(sid, '水平', 'meaning', False, attemptId='ex-2', isCorrect=True, isRetry=True,
                                correctAnswer='level')
        assert self._record(anon_client, learner, body).get_json()['isCorrect'] is False
        first, second = self._extra_rows(app, sid)
        assert (first['word_id'], first['question_type'], first['selected'], first['is_correct'], first['is_retry']) == \
            (self.IDS['水平'], 'listen', '水平', True, False)
        assert json.loads(first['options']) == ['甲乙', '水平', '丙丁', '戊己'], '按显示的顺序'
        assert (first['time_spent_seconds'], first['tz_offset'], first['attempt_id'], first['material_version']) == \
            (3.5, -480, 'ex-1', 'older')
        assert abs((first['created_at'] - first['answered_at']).total_seconds()) < 1
        assert (second['question_type'], second['is_correct'], second['is_retry']) == ('meaning', False, True)
        assert second['material_version'] == 'pytest-1', '没报出题时的版本就记现在的'

    def test_answers_sent_the_way_the_practice_page_does(self, app, anon_client):
        """练习页的字段名：userAnswer、attemptCount、isFirstAttempt、endTime 和 sentAt；没有 startTime 也能存"""
        learner, sid = _learner('extranames'), 's-exn-1'
        self._start(anon_client, learner, sid, '水平')
        body = self._extra_body(sid, '水平', 'listen', False, isFirstAttempt=True, **_sent(hours_ago=2))
        body['userAnswer'] = body.pop('selectedAnswer')
        del body['startTime']
        assert self._record(anon_client, learner, body).get_json()['isCorrect'] is False
        body.update(userAnswer='水平', isFirstAttempt=False)
        assert self._record(anon_client, learner, body).get_json()['isCorrect'] is True
        body.pop('isFirstAttempt')
        assert self._record(anon_client, learner, body).get_json()['recorded'] is True
        rows = self._extra_rows(app, sid)
        assert [r['is_retry'] for r in rows] == [False, True, True], '这一节里已经有过一条的，没标也是重考'
        assert 1.99 < (rows[0]['created_at'] - rows[0]['answered_at']).total_seconds() / 3600 < 2.01

    def test_retry_that_arrives_first_does_not_turn_the_first_answer_into_a_retry(self, app, anon_client):
        """前端说了是不是重考就照它的：首答补传得晚，也还是首答，「上次答错的再考一次」要靠它"""
        learner, sid = _learner('extraorder'), 's-exo-1'
        self._start(anon_client, learner, sid, '水平')
        self._record(anon_client, learner, self._extra_body(sid, '水平', 'listen', True, attemptId='o-2', isRetry=True))
        self._record(anon_client, learner, self._extra_body(sid, '水平', 'listen', False, attemptId='o-1', isRetry=False))
        assert [(r['attempt_id'], r['is_retry']) for r in self._extra_rows(app, sid)] == [('o-2', True), ('o-1', False)]

    def test_account_deleted_while_the_answer_is_on_its_way(self, app, anon_client, monkeypatch):
        """请求读到会话以后、写进去之前，账号删掉了：不留下没有主人的记录"""
        import app_phase as mod
        from sqlalchemy import text
        learner, sid = _learner('extragone'), 's-exg-1'
        self._start(anon_client, learner, sid, '水平')
        real = mod.review_round.load_materials
        def deleted_meanwhile(path):
            with mod.db.engine.begin() as other:
                other.execute(text('DELETE FROM learning_session WHERE session_id = :s'), {'s': sid})
            return real(path)
        monkeypatch.setattr(mod.review_round, 'load_materials', deleted_meanwhile)
        reply = self._record(anon_client, learner, self._extra_body(sid, '水平', 'listen', attemptId='g-1'))
        assert reply.status_code == 200 and reply.get_json() == {'success': True, 'recorded': False, 'reason': 'SESSION_GONE'}
        assert self._extra_rows(app, sid) == []

    def test_whatever_goes_wrong_is_not_an_error(self, app, anon_client, monkeypatch, capsys):
        """旧 App 的补传队列收到带 code 的 400、409、422 或 500 就停住：和新题有关的失败一律 200、recorded 为假"""
        import app_phase as mod
        learner, sid = _learner('extrafail'), 's-exf-1'
        self._start(anon_client, learner, sid, '水平')
        good = self._extra_body(sid, '水平', 'meaning')
        texts = good['options']
        number = self.IDS['水平']
        cases = [(reason, {**good, **changes}) for reason, changes in [
            ('UNKNOWN_QUESTION', {'questionId': 'meaning-999999'}),           # 不存在的词
            ('UNKNOWN_QUESTION', {'questionId': f"listen-{self.IDS['顺利']}"}),  # 和会话的词不一致
            ('UNKNOWN_QUESTION', {'questionId': 'meaning-'}),
            ('UNKNOWN_QUESTION', {'questionId': 'listen-abc'}),
            ('UNKNOWN_QUESTION', {'questionId': f'listen-0{number}'}),
            ('UNKNOWN_QUESTION', {'questionId': f'listen-{number}-1'}),
            ('UNKNOWN_QUESTION', {'questionId': 'listen-' + '9' * 80}),
            ('UNKNOWN_QUESTION', {'questionId': None}),
            ('UNKNOWN_QUESTION', {'questionId': f'definition-{number}'}),     # 题型是新题，题号不是
            ('INVALID_OPTIONS', {'options': None}),
            ('INVALID_OPTIONS', {'options': texts[:3]}),
            ('INVALID_OPTIONS', {'options': [*texts, 'more']}),
            ('INVALID_OPTIONS', {'options': [texts[0], texts[0], *texts[2:]]}),
            ('INVALID_OPTIONS', {'options': [*texts[:3], 4]}),
            ('INVALID_OPTIONS', {'options': [*texts[:3], 'x' * 201]}),
            ('INVALID_OPTIONS', {'options': [{'text': t} for t in texts]}),
            ('INVALID_OPTIONS', {'selectedAnswer': 'not an option'}),
            ('INVALID_OPTIONS', {'selectedAnswer': None}),
            ('INVALID_OPTIONS', {'selectedAnswer': 3}),
            # 短释义改过，现在的答案不在当时的选项里
            ('QUESTION_CHANGED', {'options': ['old gloss', *texts[2:], texts[0]], 'selectedAnswer': 'old gloss'}),
            ('QUESTION_CHANGED', {'correctAnswer': 'old gloss'}),
        ]]
        def check(reason, body):
            reply = self._record(anon_client, learner, body)
            assert reply.status_code == 200, (reason, body)
            assert reply.get_json() == {'success': True, 'recorded': False, 'reason': reason}, body
        for case in cases:
            check(*case)
        with monkeypatch.context() as patched:
            patched.setattr(mod, 'EXTRA_EXERCISE_SCHEMA_READY', False)
            check('NOT_READY', good)
        self.materials_path.unlink()  # 素材没了：看词选意思判不了，听音选词照样判得了
        check('QUESTION_CHANGED', good)
        self._write_materials()
        # 表没了、数据库出错
        with app.app_context():
            mod.db.session.execute(mod.text('ALTER TABLE extra_exercise_record RENAME TO extra_away'))
            mod.db.session.commit()
        try:
            check('SERVER_ERROR', {**good, 'attemptId': 'gone-1'})
            check('SERVER_ERROR', good)
        finally:
            with app.app_context():
                mod.db.session.execute(mod.text('ALTER TABLE extra_away RENAME TO extra_exercise_record'))
                mod.db.session.commit()
        assert self._extra_rows(app, sid) == []
        assert self._record(anon_client, learner, {**good, 'attemptId': 'gone-1'}).get_json()['recorded'] is True

    def test_session_problems_answer_as_before(self, app, anon_client):
        learner = _learner('extrasession')
        self._start(anon_client, learner, 's-exs-1', '水平')
        missing = self._record(anon_client, learner, self._extra_body('s-exs-none', '水平'))
        assert missing.status_code == 404 and missing.get_json()['code'] == 'SESSION_NOT_FOUND'
        foreign = self._record(anon_client, _learner('extrasessionother'), self._extra_body('s-exs-1', '水平'))
        assert foreign.status_code == 403 and foreign.get_json()['code'] == 'PERMISSION_DENIED'
        assert self._record(anon_client, learner, {**self._extra_body('s-exs-1', '水平'), 'sessionId': None}).status_code == 400
        assert self._extra_rows(app, 's-exs-1') == []

    def test_resent_answers_are_stored_once(self, app, anon_client):
        import threading
        learner, sid = _learner('extradup'), 's-exd-1'
        self._start(anon_client, learner, sid, '水平')
        body = self._extra_body(sid, '水平', attemptId='dup-1')
        assert self._record(anon_client, learner, body).get_json()['recorded'] is True
        again = self._record(anon_client, learner, {**body, 'options': None}).get_json()
        assert again['success'] is True and again['duplicate'] is True
        # 现场发送和后台补传同时到达
        body, replies, gate = {**body, 'attemptId': 'dup-2'}, [], threading.Barrier(6)
        def send():
            client = app.test_client()
            gate.wait()
            replies.append(self._record(client, learner, body))
        threads = [threading.Thread(target=send) for _ in range(6)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        assert all(r.status_code == 200 and (r.get_json().get('recorded') is True or r.get_json().get('duplicate') is True)
                   for r in replies), [r.get_json() for r in replies]
        assert [r['attempt_id'] for r in self._extra_rows(app, sid)] == ['dup-1', 'dup-2']

    def _everything_about(self, app, client, learner, tz=-480):
        """排期、掌握度、到期列表、看板、推荐看得到的全部状态（会话的内部编号除外，两个学习者各不相同）"""
        import app_phase as mod
        with app.app_context():
            word_ids = [w for (w,) in mod.db.session.query(mod.UserProgress.word_id).filter_by(user_id=learner)]
            states = {w: mod.review_state(learner, w) for w in word_ids}
            planned = {w: mod.planned_review(state) for w, state in states.items()}
            for state in states.values():
                del state['last_session'], state['last_change_session']
            progress = [{c.name: getattr(p, c.name) for c in p.__table__.columns
                         if c.name not in ('id', 'user_id', 'created_at', 'updated_at', 'first_studied')}
                        for p in mod.UserProgress.query.filter_by(user_id=learner).order_by(mod.UserProgress.word_id)]
        due = client.get(f'/api/review/user/{learner}/due?limit=50', headers=guest_headers(learner)).get_json()
        dashboard = client.get(f'/api/analytics/user/{learner}/dashboard?tzOffset={tz}',
                               headers=guest_headers(learner)).get_json()
        assert due['success'] and dashboard['success']
        return {'states': states, 'planned': planned, 'progress': progress, 'due': due, 'dashboard': dashboard}

    def test_schedule_mastery_and_dashboard_ignore_extra_questions(self, app, anon_client, monkeypatch):
        """同样的作答，一个学习者中间插进新题的作答（有对有错、有重考），另一个没有：
        插入前后、以及之后每一步，复习进度、日程、到期列表、掌握度、看板都完全相同"""
        import datetime as real
        import app_phase as mod

        now = [real.datetime.utcnow().replace(microsecond=0) - real.timedelta(minutes=5)]

        class Clock(real.datetime):
            """两个学习者的每次作答在同一时刻：服务器时间由测试拨"""
            @classmethod
            def utcnow(cls):
                return now[0]
        monkeypatch.setattr(mod, 'datetime', Clock)
        with_extra, without = _learner('extraneutral1'), _learner('extraneutral2')
        steps = [('顺利', {'collocation'}), ('水平', ()), ('生活', {'definition'}),
                 ('顺利', ()), ('水平', {'definition'}), ('顺利', {'fill_word'}), ('水平', ()), ('水平', ())]
        for number, (word, wrong) in enumerate(steps):
            now[0] += real.timedelta(seconds=20)
            for learner in (with_extra, without):
                self._practise(anon_client, learner, f's-exq-{learner[-13:]}-{number}', word, wrong=wrong,
                               initialLevel='D', tzOffset=-480)
            before = self._everything_about(app, anon_client, with_extra)
            sid = f's-exq-{with_extra[-13:]}-{number}'
            for kind, correct in (('listen', False), ('meaning', True), ('listen', True)):
                reply = self._record(anon_client, with_extra, self._extra_body(sid, word, kind, correct, tzOffset=-480))
                assert reply.get_json()['recorded'] is True
            assert self._everything_about(app, anon_client, with_extra) == before, '插入新题作答前后'
            assert self._everything_about(app, anon_client, without) == before, '和没做过新题的学习者'
            # 过两天再做下一节：有的到期了、有的还没到
            for learner in (with_extra, without):
                _wait_until_due(learner, 2)
        assert before['dashboard']['data']['todayStats']['exercisesCompleted'] == 1, '看板的题数不算新题'
        assert len(self._extra_rows(app, sid)) == 3, '(前提) 新题的作答确实存了'

    def test_deleting_the_account_deletes_extra_answers(self, app, client):
        import app_phase as mod
        def new_account(name):
            reg = client.post('/api/auth/register', json={'username': name, 'password': 'secret123'}).get_json()
            assert reg['success'], reg
            token = client.post('/api/auth/login', json={'username': name, 'password': 'secret123'}
                                ).get_json()['data']['session_token']
            client.delete_cookie('session_token')
            headers, sid = {'X-Session-Token': token}, f's-exdel-{name}'
            assert client.post('/api/learning/session/start', json={
                'sessionId': sid, 'wordId': self.IDS['水平'], 'sessionType': 'exercise', 'moduleType': 'exercise',
                'startTime': '2026-01-01T10:00:00'}, headers=headers).status_code == 200
            assert client.post('/api/learning/exercise/record', json=self._extra_body(sid, '水平'),
                               headers=headers).get_json()['recorded'] is True
            return headers, sid
        gone, gone_sid = new_account('extra_gone')
        _, kept_sid = new_account('extra_kept')
        assert client.post('/api/auth/account/delete', headers=gone).status_code == 200
        # 按会话号直接查：先删会话的话，这里就剩下没人认领的记录
        assert self._extra_rows(app, gone_sid) == []
        assert len(self._extra_rows(app, kept_sid)) == 1, '别人的不动'
        # 新题作答表没建成的库照样能删账号
        no_table, _ = new_account('extra_no_table')
        with app.app_context():
            mod.db.session.execute(mod.text('ALTER TABLE extra_exercise_record RENAME TO extra_away'))
            mod.db.session.commit()
        try:
            assert client.post('/api/auth/account/delete', headers=no_table).status_code == 200
        finally:
            with app.app_context():
                mod.db.session.execute(mod.text('ALTER TABLE extra_away RENAME TO extra_exercise_record'))
                mod.db.session.commit()

    def test_extra_answers_follow_a_guest_into_the_account(self, app, anon_client):
        import app_phase as mod
        guest, sid = _learner('extramerge'), 's-exm-1'
        self._practise(anon_client, guest, sid, '水平')
        assert self._record(anon_client, guest, self._extra_body(sid, '水平', 'listen', False)).get_json()['recorded'] is True
        reg = anon_client.post('/api/auth/register', json={'username': 'extra_merged', 'password': 'secret123'},
                               headers=guest_headers(guest)).get_json()
        assert reg['data']['guest_merge'] == 'done', reg
        account = reg['data']['user_id']
        with app.app_context():
            word_id = self.IDS['水平']
            assert mod.last_extra_answers(account, [word_id]) == {word_id: ('listen', False)}
            assert mod.last_extra_answers(guest, [word_id]) == {}
        # 注册以后接着做同一轮：这节的作答记到账号名下
        token = anon_client.post('/api/auth/login', json={'username': 'extra_merged', 'password': 'secret123'}
                                 ).get_json()['data']['session_token']
        anon_client.delete_cookie('session_token')
        headers = {'X-Session-Token': token}
        body = self._extra_body(sid, '水平', 'listen', True, isRetry=True)
        assert anon_client.post('/api/learning/exercise/record', json=body, headers=headers).get_json()['recorded'] is True
        item = anon_client.get(f'/api/review/user/{account}/round?words={word_id}', headers=headers).get_json()['data'][0]
        assert item['extra']['preferred'] == 'listen', '上次答错的那种再考一次'

    def test_table_is_created_at_startup(self, app, anon_client, monkeypatch, tmp_path, capsys):
        import sqlite3
        import app_phase as mod
        assert anon_client.get('/api/stats').get_json()['data']['extraExerciseSchema'] is True
        # 旧库：没有这张表。启动时 create_all 建表、ensure 补索引；重复执行没有影响
        with app.app_context():
            mod.db.session.execute(mod.text('ALTER TABLE extra_exercise_record RENAME TO extra_away'))
            for index in ('uq_extra_exercise_attempt', 'ix_extra_exercise_session'):
                mod.db.session.execute(mod.text(f'DROP INDEX {index}'))
            mod.db.session.commit()
            mod.db.create_all()
            mod.ensure_extra_exercise_table()
            mod.ensure_extra_exercise_table()
            # 换新连接再查：池里别的连接用 PRAGMA 看到的可能还是改之前的表结构
            mod.db.session.remove()
            mod.db.engine.dispose()
            indexes = {row[1]: row[2] for row in mod.db.session.execute(mod.text('PRAGMA index_list(extra_exercise_record)'))}
            assert indexes == {'uq_extra_exercise_attempt': 1, 'ix_extra_exercise_session': 0}
            mod.db.session.execute(mod.text('DROP TABLE extra_away'))
            mod.db.session.commit()
        assert mod.EXTRA_EXERCISE_SCHEMA_READY is True
        # 表没建成：只是新题用不了，统计接口报出来
        monkeypatch.setattr(mod, 'EXTRA_EXERCISE_SCHEMA_READY', True)
        sqlite3.connect(tmp_path / 'empty.db').close()
        mod.ensure_extra_exercise_table(str(tmp_path / 'empty.db'))
        assert 'extra_exercise_record 没建好' in capsys.readouterr().err
        stats = anon_client.get('/api/stats').get_json()['data']
        assert stats['extraExerciseSchema'] is False and stats['learningSessionSchema'] is True


# ================================================
# 一、二级词
# ================================================

class TestBeginnerLevels:
    """HSK 一、二级（scripts/import_hsk12.py）：导入、几份清单、单词和出题接口、混合复习、辨析。
    一、二级的词和三、四级的同一个词各是一行，三、四级那边一样都不能变"""

    PARTS = {'癸': {'parts': [], 'note': 'Just a shape.'},
             '请': {'parts': [{'part': '讠', 'meaning': 'speech', 'role': 'meaning'}, {'part': '青', 'pinyin': 'qīng', 'role': 'sound'}],
                    'note': 'You say it.', 'family': {'part': '讠', 'chars': [{'character': '说', 'pinyin': 'shuō', 'definition': 'say'}]}},
             '情': {'parts': [{'part': '忄', 'meaning': 'heart', 'role': 'meaning'}, {'part': '青', 'pinyin': 'qīng', 'role': 'sound'}]},
             '晴': {'parts': [{'part': '日', 'meaning': 'sun', 'role': 'meaning'}, {'part': '青', 'pinyin': 'qīng', 'role': 'sound'}]},
             '清': {'parts': [{'part': '氵', 'meaning': 'water', 'role': 'meaning'}, {'part': '青', 'pinyin': 'qīng', 'role': 'sound'}]}}
    PART = {'char': '请', 'missing': 0, 'answer': '讠', 'options': ['氵', '讠', '忄', '日']}
    ORDER = {'sentence': '请坐，喝水吧。', 'translation': 'Please sit down and have some water.', 'tiles': ['请', '坐，', '喝水', '吧。'], 'accept': []}

    @staticmethod
    def _glyph(*pieces, tall=False):
        """假的笔画数据（持续集成里跑后端测试时没有装 node_modules）：每个部件几横，排在哪一段"""
        lines = [((left, y), (right, y)) for count, left, right in pieces for y in [100 + 700 * i / max(count - 1, 1) for i in range(count)]]
        if tall:
            lines = [((y, x), (y, z)) for (x, y), (z, _) in lines]
        return {'strokes': [f'M {a} {b - 9} L {c} {d - 9} L {c} {d + 9} L {a} {b + 9} Z' for (a, b), (c, d) in lines],
                'medians': [[list(p), list(q)] for p, q in lines]}

    @classmethod
    def _word(cls, hanzi, level=1, order=1, pinyin='x', definition=None, sentence=None, collocations=(), items=None, builds=()):
        return {'hanzi': hanzi, 'pinyin': pinyin, 'definition': definition or f'n. {hanzi}', 'hsk_level': level, 'order': order, 'builds': list(builds),
                'audio': f'/api/audio/{abs(hash(hanzi)) % 16 ** 16:016x}.mp3',
                'characters': [{'character': c, 'pinyin': 'x', 'definition': 'x'} for c in hanzi],
                'collocations': [{'collocation': c, 'translation': t} for c, t in collocations],
                'examples': [{'sentence': sentence or f'{hanzi}。', 'pinyin': 'x', 'translation': 'x'}],
                'exercises': items or [{'question_type': 'definition', 'stem': hanzi, 'options': [hanzi, '甲'], 'correct_answer': hanzi}]}

    @classmethod
    def _lesson(cls, hanzi, order, pinyin, definition, **changes):
        """练习题齐全的词：释义、一条搭配、填字"""
        def item(kind, stem, options, answer):
            return {'question_type': kind, 'stem': stem, 'options': options, 'correct_answer': answer}
        others = [w for w in ('去', '说', '水', '请') if w != hanzi][:3]
        sentence = changes.pop('sentence', f'{hanzi}坐。')
        items = [item('definition', definition, [hanzi, *others], hanzi), item('collocation', '( ) 坐', [hanzi, *others], hanzi),
                 item('fill_word', sentence.replace(hanzi[-1], f' ( {pinyin} ) ', 1), [], hanzi[-1])]
        if changes.pop('no_collocation', False):
            del items[1]
        return cls._word(hanzi, order=order, pinyin=pinyin, definition=definition, sentence=sentence, items=items,
                         collocations=[(f'{hanzi} 坐', 'please sit')], **changes)

    @pytest.fixture
    def imp(self, app, tmp_path, monkeypatch):
        """导入脚本，清单写到临时目录、接口也从那里读；用完把导入的词删掉"""
        import json
        import sqlite3
        import app_phase as mod
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk12  # pyrefly: ignore  # 运行时动态路径
        for name, attr, manifest, cache in (('character_parts', 'CHARACTER_PARTS', 'CHARACTER_PARTS_MANIFEST', '_character_parts_cache'),
                                            ('word_builds', 'WORD_BUILDS', 'WORD_BUILDS_MANIFEST', '_word_builds_cache'),
                                            ('word_questions', 'WORD_QUESTIONS', 'WORD_QUESTIONS_MANIFEST', '_word_questions_cache'),
                                            ('part_strokes', 'PART_STROKES', None, None), ('part_meanings', 'PART_MEANINGS', None, None)):
            path = tmp_path / f'{name}.json'
            monkeypatch.setattr(import_hsk12, attr, path)
            if manifest:
                monkeypatch.setattr(mod, manifest, str(path))
                monkeypatch.setattr(mod, cache, {'mtime': None, 'characters': {}, 'builds': {}, 'words': {}})
        for name, cache, key in (('OPTION_AUDIO_MANIFEST', '_option_audio_cache', 'options'),
                                 ('BEGINNER_OPTION_AUDIO_MANIFEST', '_beginner_option_audio_cache', 'options'),
                                 ('COLLOCATION_PINYIN_MANIFEST', '_collocation_pinyin_cache', 'collocations')):
            monkeypatch.setattr(mod, name, str(tmp_path / f'{name}.json'))
            monkeypatch.setattr(mod, cache, {'mtime': None, key: {}})
        exceptions = tmp_path / 'beginner_questions.json'
        exceptions.write_text(json.dumps({'version': 'pytest-b', 'noMeaning': ['吗'], 'meaningConflicts': [], 'listenConflicts': [['书', '水']]}), encoding='utf-8')
        monkeypatch.setattr(mod, 'BEGINNER_QUESTIONS_PATH', str(exceptions))
        monkeypatch.setitem(mod._review_lexicon_cache, 'key', None)
        monkeypatch.setitem(mod._beginner_extras_cache, 'key', None)
        g = self._glyph
        left, right = (60, 260), (400, 900)
        glyphs = {'讠': g((2, 0, 900)), '忄': g((3, 0, 900)), '日': g((4, 0, 900)), '氵': g((3, 100, 900)), '青': g((8, 0, 900)),
                  '请': g((2, *left), (8, *right)), '情': g((3, *left), (8, *right)), '晴': g((4, *left), (8, *right)), '清': g((3, *left), (8, *right)),
                  '国': g((8, 100, 900), tall=True), '囗': g((3, 0, 900)), '玉': g((5, 0, 900)), '学': g((8, 0, 900)), '子': g((3, 0, 900))}
        monkeypatch.setattr(import_hsk12, 'stroke_data', glyphs.get)
        import_hsk12.db = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', '')
        import same_words
        same_words._cache.clear()  # 删掉的测试词，词号会再用
        yield import_hsk12
        same_words._cache.clear()
        conn = sqlite3.connect(import_hsk12.db)
        ids = [(i,) for (i,) in conn.execute("SELECT ref_id FROM hsk4_batch_owner WHERE kind = 'word' AND batch LIKE 'HSK12 %'")]
        conn.executemany('DELETE FROM confusable_exercise_records WHERE pair_id IN (SELECT id FROM confusable_pairs WHERE word1_id = ?)', ids)
        conn.executemany('DELETE FROM confusable_pairs WHERE word1_id = ?', ids)
        for table in ('exercise_record', 'extra_exercise_record'):
            conn.executemany(f'DELETE FROM {table} WHERE session_id IN (SELECT session_id FROM learning_session WHERE word_id = ?)', ids)
        for table in ('learning_session', 'user_progress', 'character', 'collocation', 'example', 'exercise_item'):
            conn.executemany(f'DELETE FROM {table} WHERE word_id = ?', ids)
        conn.executemany('DELETE FROM word WHERE id = ?', ids)
        conn.execute("DELETE FROM hsk4_batch_owner WHERE batch LIKE 'HSK12 %'")
        conn.commit()
        conn.close()
        monkeypatch.setitem(mod._review_lexicon_cache, 'key', None)
        monkeypatch.setitem(mod._beginner_extras_cache, 'key', None)

    def _ids(self, imp, beginner=True):
        import sqlite3
        conn = sqlite3.connect(imp.db)
        try:
            return imp.batches.hanzi_map(conn, beginner)
        finally:
            conn.close()

    def _rows(self, imp, sql, *args):
        import sqlite3
        conn = sqlite3.connect(imp.db)
        try:
            return conn.execute(sql, args).fetchall()
        finally:
            conn.close()

    # ---- 照片 ----

    def test_photo_only_for_beginner_words(self, client, imp, tmp_path, monkeypatch):
        """能拍出来的一、二级词带照片地址；没有照片的词、三、四级里同样写法的词都不带这一项"""
        import json
        import app_phase as mod
        photos = tmp_path / 'word_photos.json'
        photos.write_text(json.dumps({'photos': {'发生': {'file': 'aaaaaaaaaaaa.webp'}}}), encoding='utf-8')
        monkeypatch.setattr(mod, 'WORD_PHOTOS_MANIFEST', str(photos))
        monkeypatch.setattr(mod, '_word_photos_cache', {'mtime': None, 'photos': {}})
        old_id = self._ids(imp, beginner=False)['发生']
        imp.import_words(imp.db, {'batch': '试', 'words': [self._word('壬水', order=2), self._word('发生', order=1)]})
        ids = self._ids(imp)
        photo = lambda word_id: client.get(f'/word/{word_id}').get_json().get('photo', 'none')
        assert [photo(ids['发生']), photo(ids['壬水']), photo(old_id)] == ['/word-photos/aaaaaaaaaaaa.webp', 'none', 'none']
        photos.unlink()
        assert photo(ids['发生']) == 'none', '清单不在时照常能用'

    def test_photos_in_the_repository(self):
        """清单里的图都在，文件夹里没有多的；真实照片都记了来源、作者和许可，AI 画的都标明"""
        import json
        photos = json.loads((PROJECT_ROOT / 'data/word_photos.json').read_text(encoding='utf-8'))['photos']
        assert len(photos) > 100
        assert sorted(photo['file'] for photo in photos.values()) == sorted(path.name for path in (PROJECT_ROOT / 'public/word-photos').iterdir())
        drawn = {word for word, photo in photos.items() if 'ai' in photo}
        assert drawn and all(set(photos[word]) == {'file', 'ai'} for word in drawn)
        assert all(photo['source'].startswith('http') and photo['author'] and ('CC0' in photo['license'] or '公共领域' in photo['license'])
                   for word, photo in photos.items() if word not in drawn)

    # ---- 导入 ----

    def test_same_word_at_both_levels_is_two_rows(self, app, imp):
        """三、四级已有的词（发生）另建一行：那一行的内容、等级、题一个字不动；重复运行只同步，不越导越多"""
        old_id = self._ids(imp, beginner=False)['发生']
        everything = lambda: [self._rows(imp, f'SELECT * FROM {table} WHERE {key} = ? ORDER BY id', old_id) for table, key in (
            ('word', 'id'), ('character', 'word_id'), ('collocation', 'word_id'), ('example', 'word_id'), ('exercise_item', 'word_id'))]
        before, words = everything(), self._ids(imp, beginner=False)
        material = {'batch': '试', 'words': [self._word('壬水', order=2), self._word('壬', 2, 301), self._word('发生', order=1)]}
        counts = imp.import_words(imp.db, material)
        assert (counts['added'], counts['synced'], counts['items_added']) == (3, 0, 3)
        counts = imp.import_words(imp.db, material)
        assert (counts['added'], counts['synced'], counts['items_added'], counts['items_updated'], counts['items_removed']) == (0, 3, 0, 0, 0)
        ids = self._ids(imp)
        assert set(ids) == {'壬水', '壬', '发生'} and ids['发生'] != old_id
        assert self._ids(imp, beginner=False) == words, '平时按汉字找词，找到的还是三、四级那一行'
        assert self._rows(imp, 'SELECT id, hsk_level, freq_rank FROM word WHERE id IN (?, ?, ?) ORDER BY freq_rank', *ids.values()) == [
            (ids['发生'], 1, 1), (ids['壬水'], 1, 2), (ids['壬'], 2, 301)], '学习顺序'
        # 改过的内容、换过的批次和级别：同步到同一个词、同一组题
        material['batch'], material['words'][0] = '二', self._word('壬水', 2, 302, sentence='新的壬水。')
        assert imp.import_words(imp.db, material)['items_added'] == 0
        assert self._ids(imp) == ids
        assert self._rows(imp, 'SELECT sentence FROM example WHERE word_id = ?', ids['壬水']) == [('新的壬水。',)]
        assert self._rows(imp, 'SELECT hsk_level, freq_rank, freq_tier FROM word WHERE id = ?', ids['壬水']) == [(2, 302, None)]
        # 旧版后端在导入后的库上启动过，会照三、四级的词表写上档位：重新导入要清掉，不然三级的学习者会被推荐到它
        with app.app_context():
            import app_phase as mod
            word = mod.db.session.get(mod.Word, ids['壬水'])
            word.freq_tier, word.hsk_level, word.freq_rank = '高频', 3, 5
            mod.db.session.commit()
        imp.import_words(imp.db, material)
        assert self._rows(imp, 'SELECT hsk_level, freq_rank, freq_tier FROM word WHERE id = ?', ids['壬水']) == [(2, 302, None)]
        assert everything() == before

    def test_a_failed_import_leaves_nothing_behind(self, imp):
        """做到一半出错（这里是第二个词的字缺释义）：词、字、归属整个撤回，不留半个词"""
        everything = lambda: [self._rows(imp, f'SELECT * FROM {table} ORDER BY 1, 2') for table in ('word', 'character', 'example', 'exercise_item', 'hsk4_batch_owner')]
        before = everything()
        broken = self._word('癸亥', order=2)
        del broken['characters'][1]['definition']
        with pytest.raises(KeyError):
            imp.import_words(imp.db, {'batch': '试', 'words': [self._word('壬水'), broken]})
        assert everything() == before

    def test_importing_again_keeps_what_learners_did(self, app, anon_client, imp):
        """有人学过以后再导一遍（内容、级别、批次都改过）：词号不变，进度、会话、作答一条不动，做过的题还是那道题"""
        words = [self._lesson(w, i + 1, 'x', f'n. {w}') for i, w in enumerate(('去', '说', '水', '请'))]
        imp.import_words(imp.db, {'batch': '试', 'words': words})
        ids, learner = self._ids(imp), _learner('b12keep')
        self._practise(anon_client, learner, 's-b12keep', ids['水'], can='')
        everything = lambda: [self._rows(imp, sql, learner) for sql in (
            'SELECT * FROM user_progress WHERE user_id = ?', 'SELECT * FROM learning_session WHERE user_id = ?',
            'SELECT * FROM exercise_record WHERE session_id IN (SELECT session_id FROM learning_session WHERE user_id = ?) ORDER BY id')]
        before, questions = everything(), [q['id'] for q in self._set(anon_client, ids['水'])]
        assert all(before)
        words[2] = {**words[2], 'definition': 'n. water (to drink)', 'hsk_level': 2, 'order': 301, 'examples': [{'sentence': '喝水。', 'pinyin': 'x', 'translation': 'x'}]}
        counts = imp.import_words(imp.db, {'batch': '二', 'words': [*words, self._word('壬水', order=5)]})
        assert (counts['added'], counts['synced'], counts['items_added'], counts['items_removed']) == (1, 4, 1, 0)
        assert {hanzi: word for hanzi, word in self._ids(imp).items() if hanzi != '壬水'} == ids
        assert everything() == before and [q['id'] for q in self._set(anon_client, ids['水'])] == questions

    def test_order_can_come_from_the_word_list(self, imp, tmp_path):
        word = self._word('壬水')
        del word['order']
        path = tmp_path / '词序.csv'
        path.write_text('\ufeff序,词\n7,壬水\n', encoding='utf-8')
        with pytest.raises(SystemExit):
            imp.import_words(imp.db, {'batch': '试', 'words': [word]})
        assert '壬水' not in self._ids(imp), '缺顺序的一个都不导'
        imp.import_words(imp.db, {'batch': '试', 'words': [word]}, imp.read_order(path))
        assert self._rows(imp, 'SELECT freq_rank FROM word WHERE id = ?', self._ids(imp)['壬水']) == [(7,)]
        with pytest.raises(SystemExit):
            imp.import_words(imp.db, {'batch': '试', 'words': [self._word('癸', 3)]})

    def test_other_scripts_only_see_their_own_row(self, app, imp):
        """启动时的词频等级同步、录音清单都按汉字找词：不能写到一、二级那一行上，也不把它当成没有来源的词"""
        old_id = self._ids(imp, beginner=False)['发生']
        imp.import_words(imp.db, {'batch': '试', 'words': [self._word('发生', order=5), self._word('壬水', order=6)]})
        ids = self._ids(imp)
        imp.batches.apply_frequency_tiers(imp.db)
        assert self._rows(imp, 'SELECT hsk_level, freq_rank FROM word WHERE id = ?', ids['发生']) == [(1, 5)]
        assert self._rows(imp, 'SELECT hsk_level, freq_rank FROM word WHERE id = ?', ids['壬水']) == [(1, 6)]
        assert self._rows(imp, 'SELECT hsk_level FROM word WHERE id = ?', old_id)[0][0] == 4
        assert not {ids['发生'], ids['壬水']} & {row[0] for row in imp.batches.unsourced_words(imp.db)}

    PAIR = {'word1': '壬水', 'word2': '发生', 'reason': 'r', 'difference': 'd', 'examples': '✓ 壬水。', 'tips': 't', 'difficulty_level': 1, 'word2_level': 1,
            'questions': [{'question_type': 'confusable', 'stem': '( ) 。', 'options': ['壬水', '发生'], 'correct_answer': '壬水', 'explanation': 'e'}]}

    def test_pairs_join_the_beginner_rows(self, imp):
        """词对里的词要找一、二级自己的那一行；重复运行只同步，三、四级的词对不动"""
        import json
        others = self._rows(imp, 'SELECT * FROM confusable_pairs ORDER BY id')
        imp.import_words(imp.db, {'batch': '试', 'words': [self._word('壬水', order=2), self._word('发生', order=1)]})
        ids = self._ids(imp)
        lost = {**self.PAIR, 'word2': '明白'}  # 三、四级有，一、二级没有
        assert imp.import_pairs(imp.db, [self.PAIR, lost]) == (1, 0, ['壬水/明白'])
        assert imp.import_pairs(imp.db, [self.PAIR]) == (0, 0, [])
        changed = {**self.PAIR, 'tips': 'new', 'questions': [{**self.PAIR['questions'][0], 'explanation': 'better'}]}
        assert imp.import_pairs(imp.db, [changed]) == (0, 1, [])
        mine = self._rows(imp, 'SELECT word1_id, word2_id, tips, word2_level, questions FROM confusable_pairs WHERE word1_id = ?', ids['壬水'])
        assert [row[:4] for row in mine] == [(ids['壬水'], ids['发生'], 'new', 1)] and json.loads(mine[0][4])[0]['explanation'] == 'better'
        assert [row for row in self._rows(imp, 'SELECT * FROM confusable_pairs ORDER BY id') if row[1] != ids['壬水']] == others
        assert imp.import_pairs(imp.db, []) == (0, 0, [])
        # 素材里两个词换了先后：还是那一对，词号跟着换，讲解、等级才对得上
        ends = lambda: tuple(self._rows(imp, 'SELECT id, word1_id, word2_id FROM confusable_pairs ORDER BY id')[-1])
        number, first, second = ends()
        swapped = {**changed, 'word1': changed['word2'], 'word2': changed['word1']}
        assert imp.import_pairs(imp.db, [swapped]) == (0, 1, []) and ends() == (number, second, first)
        assert imp.import_pairs(imp.db, [swapped]) == (0, 0, [])

    def test_a_pair_can_have_its_own_readings(self, imp, anon_client):
        """这一对里读法和词条不同的词（「过/了」的「过」读轻声）、例句和题干的拼音：导入时存进 questions，接口取出来放在该放的地方；
        没有这几样的词照词条的，三、四级的词对一点不变；题目版本号不变，以前的作答还算数"""
        import json
        from confusable_api import question_version
        imp.import_words(imp.db, {'batch': '试', 'words': [self._word('壬水', order=2), self._word('发生', order=1)]})
        ids, question = self._ids(imp), {**self.PAIR['questions'][0], 'reading': '壬水/rénshuǐ 。'}
        sound = {'pinyin': 'renshui', 'audio': '/api/audio/light.mp3', 'definition': 'part. light'}
        pair = {**self.PAIR, 'word1_reading': sound, 'readings': {'壬水。': '壬水/rénshuǐ 。'}, 'questions': [question, {**question, 'stem': '不 ( ) 。', 'reading': '不/bù 壬水/rénshuǐ 。'}]}
        assert imp.import_pairs(imp.db, [self.PAIR]) == (1, 0, [])
        pair_id, plain = self._rows(imp, 'SELECT id, questions FROM confusable_pairs WHERE word1_id = ?', ids['壬水'])[0]
        assert json.loads(plain) == self.PAIR['questions'], '没有这几样的，存的和以前一样'
        before = anon_client.get(f'/api/confusable/pair/{pair_id}').get_json()['pair']
        assert 'readings' not in before and before['word1']['pinyin'] != 'renshui'
        assert [imp.import_pairs(imp.db, [pair]) for _ in range(2)] == [(0, 1, []), (0, 0, [])], '加了拼音是更新，再导一遍不变'
        single = anon_client.get(f'/api/confusable/pair/{pair_id}').get_json()['pair']
        learner = _learner('b12ownread')
        assert anon_client.put(f'/api/users/{learner}/hsk-level', json={'level': 1}, headers=guest_headers(learner)).status_code == 200
        listed = [p for p in anon_client.get('/api/confusable/pairs', headers=guest_headers(learner)).get_json()['pairs'] if p['id'] == pair_id]
        for got in (single, *listed):
            assert got['word1'] == {**before['word1'], **sound} and got['word2'] == before['word2']
            assert got['readings'] == pair['readings']
            assert [q['reading'] for q in got['questions']] == [q['reading'] for q in pair['questions']]
            assert not any('pair' in q for q in got['questions'])
            assert got['questions'][0]['version'] == before['questions'][0]['version'] == question_version(self.PAIR['questions'][0])
        assert len(listed) == 1
        with pytest.raises(ValueError):
            imp.import_pairs(imp.db, [{**pair, 'questions': []}])

    def test_strokes_of_each_part(self, imp, capsys):
        import json
        strokes = lambda character, parts: [p.get('strokes') for p in imp.with_strokes(character, [{'part': part} for part in parts])]
        assert strokes('请', ['讠', '青']) == [[0, 1], [2, 3, 4, 5, 6, 7, 8, 9]]
        assert imp.with_strokes('请', [{'part': '讠', 'strokes': [0, 1]}]) == [{'part': '讠', 'strokes': [0, 1]}], '写好的照用'
        for character, parts, why in (('学', ['讠', '子'], '笔画数对不上'), ('国', ['囗', '玉'], '笔画数对得上，形状不像：外框分两次写'), ('癸', ['讠'], '没有数据')):
            assert strokes(character, parts) == [None] * len(parts), why
            assert character in capsys.readouterr().err, '要说出来，好手写'
        imp.PART_STROKES.write_text(json.dumps({'characters': {'国': [[0, 1, 7], [2, 3, 4, 5, 6]]}}), encoding='utf-8')
        assert strokes('国', ['囗', '玉']) == [[0, 1, 7], [2, 3, 4, 5, 6]], '手写的优先'

    def _characters(self, imp):
        return imp.update_manifest(imp.CHARACTER_PARTS, 'characters', {c: {**info, 'parts': imp.with_strokes(c, info['parts'])} for c, info in self.PARTS.items()})

    def test_missing_part_question(self, imp):
        """缺口是哪几笔、在哪；四个选项各照一个真有这个部件的字来画，正确的那个就用这个字自己的"""
        question = imp.word_questions({'请': {'glyph': {'char': '请', 'mode': 'part'}, 'part': self.PART}}, self._characters(imp))['请']
        part = question['part']
        assert question['glyph'] == {'char': '请', 'mode': 'part'}
        assert (part['char'], part['strokes'], part['answer'], part['note']) == ('请', [0, 1], '讠', 'You say it.')
        assert part['about'] == {'role': 'meaning', 'meaning': 'speech'}
        assert [o['part'] for o in part['options']] == ['氵', '讠', '忄', '日']
        drawn = {o['part']: (o['char'], o['strokes'], o.get('meaning')) for o in part['options']}
        assert drawn == {'氵': ('清', [0, 1, 2], 'water'), '讠': ('请', [0, 1], 'speech'), '忄': ('情', [0, 1, 2], 'heart'), '日': ('晴', [0, 1, 2, 3], 'sun')}
        assert part['box'] == [60, 91, 260, 809]

    def test_what_a_part_means_on_its_own(self, imp):
        """选错以后说的「X means …」：手写的优先（清单里的意思是照某一个字讲的），照哪个字画也算；正确的那个照这个字自己的讲解"""
        import json
        characters = self._characters(imp)
        ask = lambda **changes: {o['part']: (o['char'], o.get('meaning'), o.get('pinyin')) for o in imp.word_questions(
            {'请': {'glyph': {'char': '请', 'mode': 'part'}, 'part': {**self.PART, **changes}}}, characters)['请']['part']['options']}
        write = lambda **written: imp.PART_MEANINGS.write_text(json.dumps(written), encoding='utf-8')
        assert ask()['日'] == ('晴', 'sun', None), '没有手写的，照清单里别的字的讲解'
        write(meaning={'日': 'day', '讠': 'wrong'}, inside={'氵': {'清': 'drops of water'}}, pinyin={'忄': 'xīn'})
        assert ask() == {'氵': ('清', 'drops of water', None), '讠': ('请', 'speech', None), '忄': ('情', None, 'xīn'), '日': ('晴', 'day', None)}
        # 照别的字画的，不用那一条；从清单里数意思时也不把它算进来
        write(meaning={}, inside={'日': {'晴': 'the sun in the sky'}}, pinyin={})
        characters['明'] = {'parts': [{'part': '日', 'meaning': 'light', 'role': 'meaning', 'strokes': [0, 1, 2, 3]}]}
        glyphs = imp.PartGlyphs(characters)
        assert (glyphs.about('日', '晴'), glyphs.about('日', '明')) == ({'meaning': 'the sun in the sky'}, {'meaning': 'light'})
        assert glyphs.about('𠃓', '场') == {}, '哪里都没有说法的不带，选错了只说不对'

    def test_a_part_that_looks_different_in_one_character_is_drawn_from_another(self, imp, monkeypatch):
        """「木」当干扰项时不照「条」画（那里写成朩），哪怕位置最合适；「条」自己缺这一块时照样用它的"""
        assert imp.DRAWN_DIFFERENTLY == {'木': '条'}
        monkeypatch.setattr(imp, 'DRAWN_DIFFERENTLY', {'日': '晴'})
        characters = {**self._characters(imp), '明': {'parts': [{'part': '日', 'meaning': 'sun', 'role': 'meaning', 'strokes': [0, 1, 2, 3]}]}}
        glyph = imp.stroke_data
        monkeypatch.setattr(imp, 'stroke_data', lambda c: self._glyph((4, 60, 300)) if c == '明' else glyph(c))
        assert imp.PartGlyphs(characters).option('日', (60, 91, 260, 809))['char'] == '明'
        own = {'char': '晴', 'missing': 0, 'answer': '日', 'options': ['日', '讠', '忄', '氵']}
        question, _ = imp.part_question(imp.PartGlyphs(characters), characters, own)
        assert next(o for o in question['options'] if o['part'] == '日')['char'] == '晴'

    def test_questions_that_cannot_be_drawn_fall_back_to_writing(self, imp, capsys):
        characters = self._characters(imp)
        make = lambda **changes: imp.word_questions({'请': {'glyph': {'char': '请', 'mode': 'part'}, 'part': {**self.PART, **changes}}}, characters)['请']
        assert make(answer='青')['glyph']['mode'] == 'write', '缺的部件和清单对不上'
        for bad in ({'options': ['讠', '氵', '忄']}, {'options': ['讠', '讠', '氵', '忄']}, {'options': ['氵', '忄', '日', '青']}, {'options': ['讠', '氵', '忄', '𠃓']}, {'missing': 5}):
            question = make(**bad)
            assert 'part' not in question and question['glyph']['mode'] == 'write', bad
        assert '请' in capsys.readouterr().err
        shared = {**characters, '请': {'parts': [{'part': '讠', 'strokes': [0, 1, 2]}, {'part': '青', 'strokes': [2, 3]}]}}
        assert imp.part_question(imp.PartGlyphs(shared), shared, self.PART)[0] is None, '两块共用一笔'
        written = imp.word_questions({'请': {'glyph': {'char': '请', 'mode': 'write'}, 'part': self.PART}}, characters)['请']
        assert written['glyph']['mode'] == 'write' and 'part' in written, '平时手写的字，补部件留给复习'

    def test_order_question(self, imp):
        assert imp.order_question(self.ORDER) == (self.ORDER, None)
        for bad in ({'sentence': '请坐，喝茶吧。'}, {'tiles': ['请坐，', '喝水吧。']}, {'tiles': ['请 坐，', '喝水', '吧。'], 'sentence': '请 坐，喝水吧。'},
                    {'accept': [['坐，', '请', '喝水']]}):
            assert imp.order_question({**self.ORDER, **bad})[0] is None, bad

    LINE = '请/qǐng 坐/zuò ， 喝/hē 水/shuǐ 吧/ba 。'

    def test_tiles_get_their_pinyin(self, imp, capsys):
        """词块上标的拼音从例句校对过的拼音行里按字对出来，另写要考的词在第几块；对不上的说出来，题照出"""
        def order(word='请', tiles=None, line=self.LINE):
            question = {**self.ORDER, **({'tiles': tiles, 'sentence': ''.join(tiles)} if tiles else {})}
            made = imp.word_questions({word: {'glyph': {'char': word[0], 'mode': 'write'}, 'order': question}}, {},
                                      {(word, question['sentence']): line})[word]['order']
            assert {key: made[key] for key in question} == question
            return made.get('tilePinyin'), made.get('target'), capsys.readouterr().err
        assert order() == (['qǐng', 'zuò', 'hē shuǐ', 'ba'], 0, ''), '标点不带，一块里两个词空格连起来'
        assert order('水')[:2] == (['qǐng', 'zuò', 'hē shuǐ', 'ba'], 2)
        assert order('汉语', ['我', '在中国', '学', '“汉语”。'], '我/wǒ 在/zài 中国/Zhōngguó 学/xué “ 汉语/Hànyǔ ” 。') == (
            ['wǒ', 'zài Zhōngguó', 'xué', 'Hànyǔ'], 3, ''), '专名大写、句首小写，照拼音行'
        for changes, problem in (({'line': ''}, '没有拼音行'), ({'line': self.LINE.replace('水', '茶')}, '对不上'),
                                 ({'line': self.LINE.replace('坐/zuò ， 喝/hē', '坐喝/zuòhē')}, '对不上'),
                                 ({'line': self.LINE.replace('水/shuǐ 吧/ba', '水吧/shuǐba')}, '从一个词中间断开'),
                                 ({'line': self.LINE.replace('水/shuǐ', '水')}, '有词没有拼音'), ({'line': self.LINE.replace('坐/zuò', '坐/')}, '有词没有拼音'),
                                 ({'word': '吗'}, '要考的词在 0 个词块里'),
                                 ({'tiles': ['请', '坐，', '请', '喝水。'], 'line': '请/qǐng 坐/zuò ， 请/qǐng 喝/hē 水/shuǐ 。'}, '要考的词在 2 个词块里')):
            reading, target, said = order(**changes)
            assert (reading, target) == (None, None) and problem in said and '连词成句标不了拼音' in said, (changes, said)

    def test_missing_pinyin_is_reported(self, imp, tmp_path, monkeypatch):
        """搭配换了、拼音清单没跟着重跑：页面上只是少一行，导入时要说出来"""
        path = tmp_path / '搭配拼音.json'
        monkeypatch.setattr(imp, 'COLLOCATION_PINYIN', path)
        material = {'words': [{'collocations': [{'collocation': '请 坐'}, {'collocation': '请（一级） 进'}]}]}
        assert imp.without_pinyin(material) == ['请 坐', '请（一级） 进'], '没有清单'
        path.write_text('{"collocations": {"请进": "请/qǐng 进/jìn"}}', encoding='utf-8')
        assert imp.without_pinyin(material) == ['请 坐']

    def test_manifests_keep_what_other_batches_wrote(self, imp):
        import json
        update = lambda entries: list(imp.update_manifest(imp.WORD_BUILDS, 'builds', entries))
        assert update({'水': [{'hanzi': '水果'}], '八': []}) == ['水']
        assert update({'打': [{'hanzi': '打开'}]}) == ['水', '打']
        assert list(json.loads(imp.WORD_BUILDS.read_text(encoding='utf-8'))['builds']) == ['水', '打']
        assert update({'水': []}) == ['打'], '撤掉的去掉'

    def test_a_broken_write_leaves_the_old_manifest(self, imp, monkeypatch):
        """写清单写到一半断了（磁盘满）：原来那份还在、还读得出来"""
        import json
        imp.update_manifest(imp.WORD_BUILDS, 'builds', {'水': [{'hanzi': '水果'}]})
        def half(self, text, **_):
            with open(self, 'w', encoding='utf-8') as f:
                f.write(text[:20])
            raise OSError('No space left on device')
        monkeypatch.setattr(type(imp.WORD_BUILDS), 'write_text', half)
        with pytest.raises(OSError):
            imp.update_manifest(imp.WORD_BUILDS, 'builds', {'打': [{'hanzi': '打开'}]})
        assert list(json.loads(imp.WORD_BUILDS.read_text(encoding='utf-8'))['builds']) == ['水']

    def test_several_files_in_one_run(self, imp, tmp_path, capsys):
        """命令行：几份素材一起导，词对里的词可以在后面那份里；再跑一遍什么都不变"""
        import json
        please = {**self._word('请', order=3), 'examples': [{'sentence': self.ORDER['sentence'], 'pinyin': self.LINE, 'translation': 'x'}]}
        files = {'一.json': {'batch': '一', 'words': [self._word('壬水', order=2), please], 'confusable_pairs': [self.PAIR]},
                 '二.json': {'batch': '二', 'words': [self._word('发生', order=1)]}, '部件.json': self.PARTS,
                 '题.json': {'请': {'glyph': {'char': '请', 'mode': 'part'}, 'part': self.PART, 'order': self.ORDER}}}
        for name, data in files.items():
            (tmp_path / name).write_text(json.dumps(data), encoding='utf-8')
        path = lambda name: str(tmp_path / name)
        command = [path('一.json'), path('二.json'), '--parts', path('部件.json'), '--extras', path('题.json'), '--db', imp.db]
        assert imp.main(command) == 0
        assert '易混淆词对：新增 1，更新 0' in capsys.readouterr().out
        questions = json.loads(imp.WORD_QUESTIONS.read_text(encoding='utf-8'))
        assert set(questions['words']['请']) == {'glyph', 'part', 'order'}
        assert questions['words']['请']['order']['tilePinyin'] == ['qǐng', 'zuò', 'hē shuǐ', 'ba'], '拼音行取自素材里的例句'
        everything = lambda: [self._rows(imp, f'SELECT * FROM {table} ORDER BY id') for table in ('word', 'example', 'confusable_pairs')]
        before = everything()
        assert imp.main(command) == 0 and everything() == before
        printed = capsys.readouterr().out
        assert '易混淆词对：新增 0，更新 0' in printed and '这次素材里没有' not in printed
        # 素材里删掉的词和词对：不去删库里的，说出来
        everything_kept = everything()
        (tmp_path / '一.json').write_text(json.dumps({'batch': '一', 'words': [self._word('癸', order=2), please]}), encoding='utf-8')
        assert imp.main(command) == 0
        printed = capsys.readouterr().out
        assert '这次素材里没有的一、二级词 1 个' in printed and printed.split('一、二级词 1 个')[1].splitlines()[0].endswith('：壬水')
        assert '这次素材里没有的一、二级易混淆词对 1 个' in printed and '壬水/发生' in printed
        assert everything()[2] == everything_kept[2] and '壬水' in self._ids(imp)

    def test_manifests_are_where_the_server_reads_them(self):
        """导入脚本写到哪，接口就从哪读。题目清单里有教材原句，要在不提交的素材文件夹里"""
        import app_phase as mod
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk12  # pyrefly: ignore  # 运行时动态路径
        for name in ('CHARACTER_PARTS', 'WORD_BUILDS', 'WORD_QUESTIONS'):
            assert getattr(import_hsk12, name) == Path(getattr(mod, f'{name}_MANIFEST')), name
        ignored = (PROJECT_ROOT / '.gitignore').read_text(encoding='utf-8').splitlines()
        assert any(f'/{folder.relative_to(PROJECT_ROOT)}/' in ignored for folder in import_hsk12.WORD_QUESTIONS.parents if folder.is_relative_to(PROJECT_ROOT))

    # ---- 单词接口、推荐 ----

    def test_word_api_adds_notes_only_to_beginner_words(self, app, client, imp):
        """部件和带出的词只附加在一、二级词上；清单里没有的字、三四级的词（哪怕字在清单里）接口和以前一样"""
        import app_phase as mod
        old_fields = {'character', 'pinyin', 'definition', 'audio'}
        plain = old_fields | {'known'}
        build = {'hanzi': '请问', 'pinyin': 'qǐngwèn', 'definition': 'may I ask'}
        words = [self._word('请', builds=[build]), self._word('癸亥', order=2), self._word('发生', order=3)]
        imp.import_words(imp.db, {'batch': '试', 'words': words})
        ids = self._ids(imp)
        fetch = lambda word_id: client.get(f'/word/{word_id}').get_json()
        assert 'builds' not in fetch(ids['请']) and set(fetch(ids['请'])['characters'][0]) == plain, '还没有清单'
        imp.update_manifest(imp.CHARACTER_PARTS, 'characters', {**self.PARTS, '生': self.PARTS['癸']})
        imp.update_manifest(imp.WORD_BUILDS, 'builds', {'请': [build], '发生': [build]})
        word = fetch(ids['请'])
        assert word['builds'] == [build]
        assert {k: word['characters'][0][k] for k in ('parts', 'note', 'family')} == self.PARTS['请']
        gui, hai = fetch(ids['癸亥'])['characters']
        assert set(gui) == plain | {'note'}, '空着的部件不带'
        assert set(hai) == plain and 'builds' not in fetch(ids['癸亥'])
        assert fetch(ids['发生'])['builds'] == [build]
        old = fetch(self._ids(imp, beginner=False)['发生'])
        assert 'builds' not in old and all(set(c) == old_fields for c in old['characters'])
        with app.app_context():
            mod.db.session.get(mod.Word, ids['请']).hsk_level = 3
            mod.db.session.commit()
        assert 'builds' not in fetch(ids['请']) and set(fetch(ids['请'])['characters'][0]) == old_fields

    def test_characters_learned_in_other_words(self, app, anon_client, imp, monkeypatch):
        """字页只细讲没学过的字：每个字说明以前学的别的词里有没有它（读音也相同）。字全学过的词从词页开始"""
        import app_phase as mod
        def word(hanzi, order, *readings, level=1):
            made = self._word(hanzi, level, order)
            return {**made, 'characters': [{'character': c, 'pinyin': p, 'definition': 'x'} for c, p in zip(hanzi, readings)]}
        imp.import_words(imp.db, {'batch': '试', 'words': [
            word('你', 1, 'nǐ'), word('好', 2, 'hǎo'), word('你好', 3, 'nǐ', 'hǎo'), word('爱好', 4, 'ài', 'hào'), word('爱', 5, 'ài'),
            word('里面', 6, 'lǐ', 'miàn'), word('里', 7, 'lǐ')]})
        imp.update_manifest(imp.CHARACTER_PARTS, 'characters', {c: {'note': 'x'} for c in '你好爱里面'})
        ids, learner = self._ids(imp), _learner('b12known')
        with app.app_context():
            noodles = mod.Word(pinyin='miànbāo', definition='x', hsk_level=3)
            mod.db.session.add(noodles)
            mod.db.session.flush()
            level3 = noodles.id
            same = mod.Word(pinyin='nǐ', definition='x', hsk_level=4)
            mod.db.session.add(same)
            mod.db.session.flush()
            level4 = same.id
            mod.db.session.add_all([mod.Character(character=c, pinyin=p, definition='x', audio='', word_id=w)
                                    for c, p, w in (('面', 'mian4', level3), ('包', 'bao1', level3), ('你', 'nǐ', level4))])
            mod.db.session.commit()
        def known(hanzi, headers=None):
            characters = anon_client.get(f'/word/{ids[hanzi]}', headers=guest_headers(learner) if headers is None else headers).get_json()['characters']
            return [c['known'] for c in characters]
        def learned(word_id, day, who=learner):
            with app.app_context():
                mod.db.session.add(mod.UserProgress(user_id=who, word_id=word_id, first_studied=mod.datetime(2026, 1, day)))
                mod.db.session.commit()
        start = lambda hanzi, module, n: anon_client.post('/api/learning/session/start', headers=guest_headers(learner), json={
            'sessionId': f's-b12known-{n}', 'wordId': ids[hanzi], 'sessionType': 'learning', 'moduleType': module, 'startTime': '2026-01-01T10:00:00', 'initialLevel': 'A'})
        def module(word_id):
            with app.app_context():
                return mod.study_module(learner, word_id, 'character')
        try:
            learned(ids['你好'], 1, _learner('b12someone'))
            assert known('你好') == [False, False] and module(ids['你好']) == 'character', '别人学过的不算'
            learned(ids['你'], 2)
            assert known('你好') == [True, False] and module(ids['你好']) == 'character', '还有一个字没学过'
            assert known('你') == [False], '正在学的这个词自己不算'
            learned(ids['好'], 3)
            assert known('你好') == [True, True] and module(ids['你好']) == 'word'
            assert known('爱好') == [False, False], '好 hǎo 学过，hào 没有'
            assert known('你好', {}) == [False, False], '没带身份：都当没学过'
            assert known('你好', guest_headers(_learner('b12nobody'))) == [False, False]
            # 首页、推荐里写的从哪一步开始
            assert anon_client.put(f'/api/users/{learner}/hsk-level', json={'level': 1}, headers=guest_headers(learner)).status_code == 200
            assert start('你好', 'character', 1).status_code == 200
            due = anon_client.get(f'/api/review/user/{learner}/due', headers=guest_headers(learner)).get_json()
            assert (due['unfinished']['wordId'], due['unfinished']['module'], due['unfinished']['entryModule']) == (ids['你好'], 'word', 'word')
            assert start('爱好', 'character', 2).status_code == 200
            due = anon_client.get(f'/api/review/user/{learner}/due', headers=guest_headers(learner)).get_json()
            assert (due['unfinished']['wordId'], due['unfinished']['module'], due['unfinished']['entryModule']) == (ids['爱好'], 'character', 'character')
            advice = lambda: anon_client.get(f'/api/adaptive/recommendation/{learner}', query_string={'context': '{"vks_level": "A"}'}, headers=guest_headers(learner)).get_json()['data']
            assert (advice()['word_id'], advice()['recommended_module']) == (ids['爱好'], 'character')
            # 学完「你好」回头看「你」：是在「你」里先学的，照样细讲
            learned(ids['你好'], 4)
            assert known('你') == known('好') == [False] and known('你好') == [True, True]
            # 三级学过的字也算，那边的拼音写成 mian4
            assert known('里面') == [False, False]
            learned(level3, 5)
            assert known('里面') == [False, True]
            assert all('known' not in c for c in anon_client.get(f'/word/{level3}', headers=guest_headers(learner)).get_json()['characters'])
            learned(ids['里'], 6)
            assert module(ids['里面']) == 'word' and module(level3) == module(level4) == 'character', '三、四级的照旧，哪怕字都学过'
            import auth
            def locked(self, token):
                raise __import__('sqlite3').OperationalError('database is locked')
            monkeypatch.setattr(auth.AuthManager, 'validate_session', locked)
            assert known('你好', {'X-Session-Token': 'x'}) == [False, False], '认不出是谁：词照样看得到'
        finally:
            with app.app_context():
                for word_id in (level3, level4):
                    mod.UserProgress.query.filter_by(word_id=word_id).delete()
                    mod.Character.query.filter_by(word_id=word_id).delete()
                    mod.db.session.delete(mod.db.session.get(mod.Word, word_id))
                mod.db.session.commit()

    def test_levels_do_not_mix_when_the_engine_is_off(self, app, imp):
        """推荐引擎用不了时的简化推荐：一级的学习者先学一级词，按学习顺序；三、四级的学完了也不会推一、二级词"""
        import app_phase as mod
        imp.import_words(imp.db, {'batch': '试', 'words': [self._word('壬水', order=2), self._word('癸亥', 2, 3), self._word('癸', order=1)]})
        ids = self._ids(imp)
        learner = _learner('simplelevel')
        with app.app_context():
            profile = mod.UserProfile(user_id=learner, hsk_level=1)
            others = [w for (w,) in mod.db.session.query(mod.Character.word_id).distinct() if w not in ids.values()]
            progress = [mod.UserProgress(user_id=learner, word_id=w) for w in others]
            mod.db.session.add_all([profile, *progress])
            mod.db.session.commit()
            try:
                assert mod.get_simple_recommendation(learner, {})['word_id'] == ids['癸']
                done = [mod.UserProgress(user_id=learner, word_id=ids[w]) for w in ('癸', '壬水')]
                progress += done
                mod.db.session.add_all(done)
                mod.db.session.commit()
                finished = mod.get_simple_recommendation(learner, {})
                assert (finished['type'], finished['word_id']) == ('all_caught_up', None), '一级学完了：不接着推二级和没有等级的旧词'
                for level in (3, 4):
                    profile.hsk_level = level
                    mod.db.session.commit()
                    assert mod.get_simple_recommendation(learner, {})['word_id'] not in ids.values()
            finally:
                for row in (*progress, profile):
                    mod.db.session.delete(row)
                mod.db.session.commit()

    # ---- 练习 ----

    @pytest.fixture
    def lessons(self, imp, tmp_path):
        """八个一级词，两种新题的清单、搭配拼音"""
        import json
        words = [('去', 'qù', 'v. to go'), ('七', 'qī', 'num. seven'), ('水', 'shuǐ', 'n. water'), ('说', 'shuō', 'v. to say'), ('书', 'shū', 'n. book'),
                 ('吗', 'ma', 'part. used at the end of a question'), ('妈', 'mā', 'n. mom'), ('请', 'qǐng', 'v. please')]
        lessons = [self._lesson(hanzi, i + 1, pinyin, definition, no_collocation=hanzi == '吗') for i, (hanzi, pinyin, definition) in enumerate(words)]
        ask = lessons[-1]
        ask['examples'] = [{'sentence': '请坐。', 'pinyin': '请/qǐng 坐/zuò 。', 'translation': 'Please sit down.', 'audio': ''},
                           {'sentence': self.ORDER['sentence'], 'pinyin': '请/qǐng 坐/zuò ， 喝/hē 水/shuǐ 吧/ba 。', 'translation': 'x', 'audio': '/api/audio/00000000000000aa.mp3'}]
        imp.import_words(imp.db, {'batch': '试', 'words': lessons})
        write = {'glyph': {'char': '请', 'mode': 'part'}, 'part': self.PART, 'order': self.ORDER}
        questions = {'请': write, '水': {'glyph': {'char': '水', 'mode': 'write'}, 'part': {**self.PART}, 'order': self.ORDER},
                     '吗': {'glyph': {'char': '吗', 'mode': 'write'}, 'order': self.ORDER}}
        lines = {(word, self.ORDER['sentence']): self.LINE for word in questions}
        imp.update_manifest(imp.WORD_QUESTIONS, 'words', imp.word_questions(questions, self._characters(imp), lines))
        (tmp_path / 'COLLOCATION_PINYIN_MANIFEST.json').write_text(json.dumps({'collocations': {'请坐': '请/qǐng 坐/zuò'}}), encoding='utf-8')
        return self._ids(imp)

    CAN = 'listen,part,order'

    def _set(self, client, word_id, learner=None, **params):
        reply = client.get(f'/api/learning/word/{word_id}/exercises', query_string={'limit': 5, 'options': 4, **params}, headers=guest_headers(learner) if learner else {})
        return reply.get_json()['data']['questions']

    def test_first_practice_order(self, anon_client, lessons):
        """听音选词、看英文选词、选搭配、字形题；没有搭配的词在字形题前面换成连词成句。旧版 App 不说认得哪些，只给论文的三种"""
        types = lambda word, **params: [q['type'] for q in self._set(anon_client, lessons[word], **params)]
        assert types('请', can=self.CAN) == ['listen', 'definition', 'collocation', 'fill_word']
        assert types('吗', can=self.CAN) == ['listen', 'definition', 'order', 'fill_word']
        for word in ('请', '吗'):
            assert 'listen' not in types(word) and 'order' not in types(word)
            assert all('part' not in q for q in self._set(anon_client, lessons[word]))
        assert types('吗', can='listen') == ['listen', 'definition', 'fill_word']
        assert types('吗', can='order,nonsense') == ['definition', 'order', 'fill_word']

    def test_first_practice_contents(self, anon_client, lessons):
        listen, definition, collocation, fill = self._set(anon_client, lessons['请'], can=self.CAN)
        assert (listen['id'], listen['correctAnswer'], listen['question']) == (f"listen-{lessons['请']}", '请', '')
        assert len(set(listen['options'])) == 4 and '请' in listen['options'] and {'去', '七'} & set(listen['options']), '有一个开头听着像'
        assert listen['audio'] == listen['optionAudio']['请'] and '请' not in listen['optionMeaning']
        assert set(definition['optionMeaning']) == {'去', '说', '水'} and definition['optionMeaning']['水'] == 'water', '意思用一、二级词库里的'
        assert 'reading' not in definition
        assert collocation['reading'] == '请/qǐng 坐/zuò' and collocation['gloss'] == 'please sit'
        assert fill['reading'] == '请/qǐng 坐/zuò 。' and fill['correctAnswer'] == '请'
        assert fill['translation'] and 'translation' not in collocation, '整句的英文跟着填字题一起给'
        assert fill['part']['answer'] == '讠' and fill['id'].startswith('authored-')
        order = self._set(anon_client, lessons['吗'], can=self.CAN)[2]
        assert (order['id'], order['question'], order['options']) == (f"order-{lessons['吗']}", self.ORDER['translation'], self.ORDER['tiles'])
        assert order['order']['sentence'] == self.ORDER['sentence'] and order['order']['pinyin'] == '', '这个词的例句里没有这一句：没有拼音，照样能做'
        assert 'tilePinyin' not in order['order'] and 'target' not in order['order'], '句子里没有要考的词，词块拼音没标上'
        assert 'part' not in self._set(anon_client, lessons['水'], can=self.CAN)[-1], '平时手写的字，第一次练习里手写'

    def test_listening_shows_how_each_option_is_read(self, anon_client, lessons):
        """选错了要说得出错在读音：每个选项带上在自己这边的拼音。补部件题的题面要整词的拼音（词条接口出错时），和题一起给"""
        listen = self._set(anon_client, lessons['请'], can=self.CAN)[0]
        spelled = dict(zip(('去', '七', '水', '说', '书', '吗', '妈', '请'), ('qù', 'qī', 'shuǐ', 'shuō', 'shū', 'ma', 'mā', 'qǐng')))
        assert listen['optionPinyin'] == {word: spelled[word] for word in listen['options']}
        fetch = lambda word_id: anon_client.get(f'/api/learning/word/{word_id}/exercises').get_json()['data']
        assert fetch(lessons['请'])['pinyin'] == 'qǐng' and 'pinyin' not in fetch(1), '三、四级的接口不变'
        others = {o for _ in range(40) for o in self._set(anon_client, lessons['书'], can='listen')[0]['options']}
        assert '水' not in others and '说' in others, '手写的「听着分不开」的不同题'

    def test_quiet_leaves_out_the_listening_question(self, app, anon_client, lessons):
        """说了现在不方便听（quiet=1）：第一次练习不出听音；复习里另加的题在其余几种里轮，不会每次都等听音。不带的照旧"""
        types = lambda word, **params: [q['type'] for q in self._set(anon_client, lessons[word], can=self.CAN, **params)]
        assert types('请', quiet='1') == ['definition', 'collocation', 'fill_word'] and types('吗', quiet='1') == ['definition', 'order', 'fill_word']
        assert types('请', quiet='0')[0] == types('请')[0] == 'listen'
        learner = _learner('b12quiet')
        self._practise(anon_client, learner, 's-b12q-1', lessons['水'], kinds={'definition', 'collocation', 'fill_word'})
        assert [self._review(anon_client, learner, lessons['水'], n, quiet='1') for n in range(4)] == ['meaning', 'part', 'order', 'meaning']
        _wait_until_due(learner)
        for can in ('part,order', ''):
            item, = self._round(anon_client, learner, lessons['水'], can=can, quiet='1')
            assert item['extra']['listen'] is None
        assert self._round(anon_client, learner, lessons['水'], can='part,order')[0]['extra']['preferred'] == 'listen', '又方便听了'

    def test_part_options_change_places(self, anon_client, lessons):
        seen = {''.join(o['part'] for o in self._set(anon_client, lessons['请'], can='part')[-1]['part']['options']) for _ in range(20)}
        assert len(seen) > 1 and all(sorted(order) == sorted('氵讠忄日') for order in seen)

    def test_trouble_with_the_new_questions_does_not_stop_practice(self, anon_client, lessons, monkeypatch, capsys):
        import app_phase as mod
        monkeypatch.setattr(mod, 'beginner_extras', lambda: 1 / 0)
        monkeypatch.setattr(mod, 'option_meanings', lambda *args: {})
        assert [q['type'] for q in self._set(anon_client, lessons['请'], can=self.CAN)] == ['definition', 'collocation', 'fill_word']
        assert '新题没配出来' in capsys.readouterr().err

    def _practise(self, client, learner, session_id, word_id, kinds=None, wrong=(), can=CAN):
        """做一节练习。wrong 里的题型答错；kinds 是只答这些"""
        client.post('/api/learning/session/start', json={'sessionId': session_id, 'wordId': word_id, 'sessionType': 'exercise', 'moduleType': 'exercise',
                    'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        questions = self._set(client, word_id, learner, can=can)
        for q in questions:
            if kinds is None or q['type'] in kinds:
                reply = client.post('/api/learning/exercise/record', json=self._body(session_id, q, q['type'] not in wrong), headers=guest_headers(learner))
                assert reply.status_code == 200 and reply.get_json()['isCorrect'] is (q['type'] not in wrong), reply.get_json()
        return [q['type'] for q in questions]

    @staticmethod
    def _body(session_id, question, correct=True, **changes):
        body = _answer_body(session_id, question, correct, **_sent())
        if question['type'] in ('listen', 'meaning', 'part', 'order'):
            wrong = ' '.join(reversed(question['options'])) if question['type'] == 'order' else next(o for o in question['options'] if o != question['correctAnswer'])
            body.update(selectedAnswer=question['correctAnswer'] if correct else wrong, options=question['options'], isRetry=False)
        return {**body, **changes}

    def test_coming_back_to_a_first_practice_left_halfway(self, app, anon_client, lessons):
        """第一次练习做到一半离开：回来不再考已经考过的听音；做完以后的单词复习里没有听音和连词成句，字形题照样能补部件"""
        learner = _learner('b12resume')
        assert self._practise(anon_client, learner, 's-b12-1', lessons['请'], kinds={'listen'}) == ['listen', 'definition', 'collocation', 'fill_word']
        assert [q['type'] for q in self._set(anon_client, lessons['请'], learner, can=self.CAN)] == ['definition', 'collocation', 'fill_word']
        assert [q['type'] for q in self._set(anon_client, lessons['请'], _learner('b12other'), can=self.CAN)][0] == 'listen', '别人的不受影响'
        self._practise(anon_client, learner, 's-b12-2', lessons['请'], wrong={'fill_word'})
        assert self._practise(anon_client, learner, 's-b12-3', lessons['吗']) == ['listen', 'definition', 'order', 'fill_word']
        _wait_until_due(learner)
        with app.app_context():
            import app_phase as mod
            mod.db.session.execute(mod.db.text('DELETE FROM extra_exercise_record'))
            mod.db.session.commit()
        for word in ('请', '吗'):
            questions = self._set(anon_client, lessons[word], learner, can=self.CAN)
            assert not {'listen', 'order'} & {q['type'] for q in questions}, '第一次练习已经做完了'
        assert 'part' in [q for q in self._set(anon_client, lessons['请'], learner, can=self.CAN) if q['type'] == 'fill_word'][0]

    def test_new_questions_do_not_count_towards_the_schedule(self, app, anon_client, lessons):
        """听音、连词成句答错：掌握度、复习次数、下次复习时间都和没考过一样"""
        import app_phase as mod
        def progress(learner, wrong, can):
            self._practise(anon_client, learner, f's-{learner}', lessons['吗'], wrong=wrong, can=can)
            with app.app_context():
                row = mod.UserProgress.query.filter_by(user_id=learner, word_id=lessons['吗']).one()
                return row.mastery_level, row.review_count, row.next_review_suggested.date()
        assert progress(_learner('b12withnew'), {'listen', 'order'}, self.CAN) == progress(_learner('b12without'), (), '')

    def test_option_audio_has_its_own_list(self, app, anon_client, lessons, tmp_path):
        """同一个字两边学的读音不同（只：量词 zhī、只有 zhǐ）：一、二级的题先查自己那份清单，三、四级的只看原来的"""
        import json
        import app_phase as mod
        address = lambda n: f'/api/audio/{n:016x}.mp3'
        (tmp_path / 'OPTION_AUDIO_MANIFEST.json').write_text(json.dumps({'options': {'水': address(1), '说': address(2)}}), encoding='utf-8')
        (tmp_path / 'BEGINNER_OPTION_AUDIO_MANIFEST.json').write_text(json.dumps({'options': {'水': address(3)}}), encoding='utf-8')
        audio = lambda: next(q for q in self._set(anon_client, lessons['请']) if q['type'] == 'definition')['optionAudio']
        assert (audio()['水'], audio()['说']) == (address(3), address(2)), '自己的清单里没有的退回原来那份'
        with app.app_context():
            word = mod.db.session.get(mod.Word, lessons['请'])
            assert mod.option_audio(['水'], word) == {'水': address(3)}
            word.hsk_level = 4
            assert mod.option_audio(['水'], word) == {'水': address(1)}
            mod.db.session.rollback()

    def test_made_up_questions_stay_on_their_side(self, app, anon_client, imp, lessons):
        """没有现成题的词，干扰项从词库里随机抽：两边各抽各的"""
        import app_phase as mod
        with app.app_context():
            mod.ExerciseItem.query.filter(mod.ExerciseItem.word_id.in_([lessons['妈'], lessons['书']])).delete()
            mod.db.session.commit()
        options = lambda word: {o for _ in range(15) for o in self._set(anon_client, lessons[word])[0]['options']}
        assert options('妈') <= set(lessons) and '发生' not in options('妈')
        with app.app_context():
            mod.db.session.get(mod.Word, lessons['书']).hsk_level = 4
            mod.db.session.commit()
        assert '书' not in options('妈')
        assert not options('书') & (set(lessons) - {'书'} - set(self._ids(imp, beginner=False)))

    def test_no_question_list(self, app, anon_client, lessons, tmp_path, monkeypatch, capsys):
        """题目清单没跟着素材复制过来：字形题都手写、不出另加的两种题，别的照常；启动时说出来"""
        import app_phase as mod
        check = lambda: (mod.check_word_questions(), capsys.readouterr().err)[1]
        capsys.readouterr()
        with app.app_context():
            assert check() == ''
            monkeypatch.setattr(mod, 'WORD_QUESTIONS_MANIFEST', str(tmp_path / '没有.json'))
            assert '8 个一、二级的词' in check()
            mod.initialize_database()
            assert '没有.json' in capsys.readouterr().err, '启动时查'
            monkeypatch.setattr(mod, 'BEGINNER_LEVELS', (7,))
            assert check() == '', '库里没有一、二级的词'
            monkeypatch.setattr(mod, 'BEGINNER_LEVELS', (1, 2))
        assert [q['type'] for q in self._set(anon_client, lessons['请'], can=self.CAN)] == ['listen', 'definition', 'collocation', 'fill_word']
        assert [q['type'] for q in self._set(anon_client, lessons['吗'], can=self.CAN)] == ['listen', 'definition', 'fill_word']
        assert all('part' not in q for q in self._set(anon_client, lessons['请'], can=self.CAN))

    # ---- 混合复习 ----

    def _round(self, client, learner, *word_ids, **params):
        reply = client.get(f'/api/review/user/{learner}/round', query_string={'words': ','.join(map(str, word_ids)), **params}, headers=guest_headers(learner)).get_json()
        return reply['data']

    def _review(self, client, learner, word_id, n, kind=None, correct=True, can='part,order', **params):
        """到期、复习一次，新题答 correct。返回这次出的新题"""
        _wait_until_due(learner)
        item, = self._round(client, learner, word_id, can=can, **params)
        session_id = f's-{learner}-{word_id}-{n}'
        client.post('/api/learning/session/start', json={'sessionId': session_id, 'wordId': word_id, 'sessionType': 'exercise', 'moduleType': 'exercise',
                    'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        for q in item['questions']:
            client.post('/api/learning/exercise/record', json=_answer_body(session_id, q, True, **_sent()), headers=guest_headers(learner))
        extra = item['extra']
        chosen = extra[extra['preferred']]
        question = {'id': chosen['id'], 'type': chosen['type'], 'options': [o['text'] for o in chosen['options']], 'correctAnswer': chosen['answer']}
        reply = client.post('/api/learning/exercise/record', json=self._body(session_id, question, correct), headers=guest_headers(learner)).get_json()
        assert reply == {'success': True, 'recorded': True, 'isCorrect': correct}, (question, reply)
        return extra['preferred']

    def test_review_questions_take_turns(self, app, anon_client, lessons):
        """每个词另加一道，没考过的先考，答错的下次再考。连词成句第二次复习起才出；补部件只给平时手写的字"""
        learner = _learner('b12turns')
        self._practise(anon_client, learner, 's-b12t-1', lessons['水'], wrong={'listen'})
        self._practise(anon_client, learner, 's-b12t-2', lessons['请'])
        first = [self._review(anon_client, learner, lessons['水'], n, correct=n != 1) for n in range(6)]
        assert first == ['listen', 'meaning', 'meaning', 'part', 'order', 'listen'], '听音第一次练习时错了，先再考；看词选意思错了再考一次'
        second = [self._review(anon_client, learner, lessons['请'], n) for n in range(4)]
        assert second == ['meaning', 'order', 'listen', 'meaning'], '「请」平时就补部件，不再另出'

    def test_order_waits_for_the_second_review(self, app, anon_client, lessons):
        learner = _learner('b12second')
        self._practise(anon_client, learner, 's-b12s-1', lessons['请'])
        with app.app_context():
            import app_phase as mod
            from sqlalchemy import text
            session = 's-b12s-1'
            for i, kind in enumerate(('meaning', 'listen')):
                mod.db.session.add(mod.ExtraExerciseRecord(session_id=session, word_id=lessons['请'], question_type=kind, options='[]', selected='x', is_correct=True, is_retry=False))
            mod.db.session.commit()
        _wait_until_due(learner)
        item, = self._round(anon_client, learner, lessons['请'], can='part,order')
        assert item['extra']['preferred'] != 'order', '别的都考过了，第一次复习也不出'
        self._review(anon_client, learner, lessons['请'], 1)
        _wait_until_due(learner)
        item, = self._round(anon_client, learner, lessons['请'], can='part,order')
        order = item['extra']['order']['order']
        assert item['extra']['preferred'] == 'order' and order['pinyin'] == self.LINE, 'pinyin 是整句的'
        assert (order['tiles'], order['tilePinyin'], order['target']) == (self.ORDER['tiles'], ['qǐng', 'zuò', 'hē shuǐ', 'ba'], 0)

    def test_order_waits_until_most_of_the_sentence_is_known(self, app, anon_client, imp, lessons, twin):
        """句子里别的一、二级词，没学过的超过一个就只能猜：复习里不出连词成句，轮到别的题。第一次练习刚看过那句话，照出"""
        line = '自己/zìjǐ 去/qù 说/shuō ， 水/shuǐ 在/zài 这儿/zhèr 。'
        order = {'sentence': '自己去说，水在这儿。', 'translation': 'x', 'tiles': ['自己', '去说，', '水', '在这儿。'], 'accept': []}
        please = {**self._lesson('水', 3, 'shuǐ', 'n. water'), 'examples': [{'sentence': order['sentence'], 'pinyin': line, 'translation': 'x', 'audio': ''}]}
        silent = {**self._lesson('吗', 6, 'ma', 'part. used at the end of a question', no_collocation=True), 'examples': please['examples']}
        imp.import_words(imp.db, {'batch': '再试', 'words': [please, silent]})
        ids = self._ids(imp)
        imp.update_manifest(imp.WORD_QUESTIONS, 'words', imp.word_questions(
            {word: {'glyph': {'char': word, 'mode': 'write'}, 'order': order} for word in ('水', '吗')}, {}, {('水', order['sentence']): line}))
        learner = _learner('b12toonew')
        assert 'order' in self._practise(anon_client, learner, 's-b12n-0', ids['吗']), '第一次练习照出'
        self._practise(anon_client, learner, 's-b12n-1', ids['水'])
        assert [self._review(anon_client, learner, ids['水'], n) for n in range(4)] == ['meaning', 'listen', 'meaning', 'listen'], '自己、去、说都没学过'
        def offered():
            _wait_until_due(learner)
            item, = self._round(anon_client, learner, ids['水'], can='part,order')
            return item['extra']['preferred']
        _practised(learner, ids['去'])
        assert offered() != 'order', '还有两个'
        _practised(learner, twin['自己3'])
        assert offered() == 'order', '「自己」在三级学过也算；还剩一个，这儿、在不在词表里不管'
        with app.app_context():
            import app_phase as mod
            question = mod.order_payload(mod.db.session.get(mod.Word, ids['水']), '水')
            assert mod.order_words_known(question, '水', mod.beginner_extras()[0], {'去', '自己'}), '要考的词自己不算没学过'
            assert not mod.order_words_known(question, '水', mod.beginner_extras()[0], {'去', '水'}), '自己、说'

    def test_older_apps_only_get_what_they_know(self, app, anon_client, lessons):
        learner = _learner('b12oldapp')
        self._practise(anon_client, learner, 's-b12o-1', lessons['水'], can='')
        _wait_until_due(learner)
        for n in range(4):
            item, = self._round(anon_client, learner, lessons['水'])
            assert set(item['extra']) == {'preferred', 'listen', 'meaning'} and item['extra']['preferred'] in ('listen', 'meaning')
            assert all('part' not in q for q in item['questions']) and 'level' not in item
            self._review(anon_client, learner, lessons['水'], n, can='')
        item, = self._round(anon_client, learner, lessons['水'], can='order')
        assert item['extra']['preferred'] == 'order' and item['extra']['part'] is None

    def test_answers_are_checked_against_the_current_question(self, app, anon_client, imp, lessons):
        """补部件、连词成句由后端判分；题改过、撤下、选项不对的都不存，也不回错误码"""
        import json
        import app_phase as mod
        learner, sid = _learner('b12grade'), 's-b12g-1'
        water, please = lessons['水'], lessons['请']
        anon_client.post('/api/learning/session/start', json={'sessionId': sid, 'wordId': water, 'sessionType': 'exercise', 'moduleType': 'exercise',
                         'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        part = {'id': f'part-{water}', 'type': 'part', 'options': ['氵', '讠', '忄', '日'], 'correctAnswer': '讠'}
        order = {'id': f'order-{water}', 'type': 'order', 'options': ['吧。', '请', '喝水', '坐，'], 'correctAnswer': '请 坐， 喝水 吧。'}
        send = lambda q, correct=True, **changes: (lambda r: (r.status_code, r.get_json()))(
            anon_client.post('/api/learning/exercise/record', json=self._body(sid, q, correct, **changes), headers=guest_headers(learner)))
        saved = lambda correct: (200, {'success': True, 'recorded': True, 'isCorrect': correct})
        refused = lambda reason: (200, {'success': True, 'recorded': False, 'reason': reason})
        assert send(part) == saved(True) and send(part, False) == saved(False)
        assert send(order) == saved(True) and send(order, False) == saved(False)
        assert send(order, isCorrect=True, selectedAnswer='吧。 请 喝水 坐，') == saved(False), '不信客户端报的对错'
        for bad in ({'selectedAnswer': '请 坐， 喝水'}, {'selectedAnswer': '请 坐， 喝水 吧。 吧。'}, {'options': ['请', '坐，']}, {'options': [1, 2, 3, 4]}):
            assert send(order, **bad) == refused('INVALID_OPTIONS'), bad
        assert send(part, selectedAnswer='口') == refused('INVALID_OPTIONS')
        assert send(part, options=['讠', '讠', '忄', '日']) == refused('INVALID_OPTIONS')
        assert send(part, options=['氵', '口', '忄', '日'], selectedAnswer='口', correctAnswer='口') == refused('QUESTION_CHANGED')
        assert send({**order, 'options': ['吧。', '请', '喝茶', '坐，'], 'correctAnswer': '请 坐， 喝茶 吧。'}) == refused('QUESTION_CHANGED')
        imp.update_manifest(imp.WORD_QUESTIONS, 'words', {'水': {**json.loads(imp.WORD_QUESTIONS.read_text(encoding='utf-8'))['words']['水'],
                            'order': {**self.ORDER, 'accept': [['坐，', '请', '喝水', '吧。']]}}})
        assert send(order, selectedAnswer='坐， 请 喝水 吧。') == saved(True), '另一种也对的'
        imp.update_manifest(imp.WORD_QUESTIONS, 'words', {'水': {}})
        assert send(part) == refused('QUESTION_CHANGED') and send(order) == refused('QUESTION_CHANGED')
        meaning = {'id': f'meaning-{water}', 'type': 'meaning', 'options': ['water', 'book', 'mom', 'to go'], 'correctAnswer': 'water'}
        assert send(meaning, materialVersion='2026-old') == saved(True)
        with app.app_context():
            rows = mod.ExtraExerciseRecord.query.filter_by(session_id=sid).order_by(mod.ExtraExerciseRecord.id).all()
            assert [(r.question_type, r.is_correct) for r in rows] == [('part', True), ('part', False), ('order', True), ('order', False), ('order', False), ('order', True), ('meaning', True)]
            assert {r.material_version for r in rows} == {'pytest-b'}, '记一、二级那份素材的版本'
        assert please not in {r.word_id for r in rows}

    def test_other_levels_never_get_the_new_questions(self, app, anon_client, imp, lessons):
        """三、四级的词（清单里正好有同一个汉字词也一样）：出题、混合复习、作答都和以前一样"""
        import app_phase as mod
        old = self._ids(imp, beginner=False)['发生']
        imp.update_manifest(imp.WORD_QUESTIONS, 'words', {'发生': {'glyph': {'char': '生', 'mode': 'part'}, 'part': {**self.PART, 'char': '生'}, 'order': self.ORDER}})
        strip = lambda questions: [{**q, 'options': sorted(q['options'])} for q in questions]
        plain = strip(self._set(anon_client, old))
        assert strip(self._set(anon_client, old, can=self.CAN)) == plain
        assert all('reading' not in q and 'part' not in q for q in plain) and {q['type'] for q in plain} <= {'definition', 'collocation', 'fill_word'}
        learner = _learner('b12fourth')
        self._practise(anon_client, learner, 's-b12f-1', old)
        _wait_until_due(learner)
        item, = self._round(anon_client, learner, old, can='part,order')
        assert not item['extra'] or set(item['extra']) == {'preferred', 'listen', 'meaning'}
        order = {'id': f'order-{old}', 'type': 'order', 'options': self.ORDER['tiles'], 'correctAnswer': ' '.join(self.ORDER['tiles'])}
        reply = anon_client.post('/api/learning/exercise/record', json=self._body('s-b12f-1', order), headers=guest_headers(learner))
        assert reply.get_json() == {'success': True, 'recorded': False, 'reason': 'QUESTION_CHANGED'}
        with app.app_context():
            assert mod.review_lexicon().by_word['发生'] is not None and not set(mod.review_lexicon().by_id) & set(lessons.values())
            assert set(mod.beginner_extras()[0].by_id) == set(lessons.values())

    def test_both_sides_in_one_round(self, app, anon_client, imp, lessons, monkeypatch):
        """换过等级的人，一轮里会有两边的词，包括同一个词的两行：各考各的，新题的选项各用自己那边的"""
        import app_phase as mod
        words = [self._lesson('发生', 20, 'fāshēng', 'v. to happen (beginner)')]
        imp.import_words(imp.db, {'batch': '试', 'words': words})
        mine, old = self._ids(imp)['发生'], self._ids(imp, beginner=False)['发生']
        learner = _learner('b12mixed')
        for i, word_id in enumerate((lessons['水'], mine, old)):
            self._practise(anon_client, learner, f's-b12m-{i}', word_id)
        _wait_until_due(learner)
        theirs = {'preferred': 'meaning', 'listen': None, 'meaning': {'id': f'meaning-{old}'}}
        asked = []
        monkeypatch.setattr(mod, 'standard_extras', lambda user, items, materials, quiet: asked.extend(i['wordId'] for i in items) or {old: theirs})
        items = self._round(anon_client, learner, lessons['水'], mine, old, can='part,order')
        assert [(item['wordId'], item['word']) for item in items] == [(lessons['水'], '水'), (mine, '发生'), (old, '发生')]
        assert items[1]['definition'] == 'v. to happen (beginner)' != items[2]['definition']
        assert set(items[0]['extra']) == set(mod.review_round.BEGINNER_QUESTION_TYPES) | {'preferred'}
        assert asked == [old] and items[2]['extra'] == theirs, '三、四级的词走原来那一套'
        assert {o['word'] for o in items[0]['extra']['meaning']['options']} <= {*lessons, '发生'}
        assert all('reading' in q for q in items[1]['questions'] if q['type'] != 'definition') and all('reading' not in q for q in items[2]['questions'])

    # ---- 两边的同一个词 ----

    @pytest.fixture
    def twin(self, app, imp):
        """三级的两个词、一级里的同一个词，和一对三级的辨析。返回 {名字: 词号}"""
        import app_phase as mod
        with app.app_context():
            made = {}
            for name, hanzi, pinyin in (('自己3', '自己', 'zìjǐ'), ('还3', '还', 'huán'), ('别人3', '别人', 'biérén')):
                word = mod.Word(pinyin=pinyin, definition='x', hsk_level=3, freq_rank=len(made) + 1, freq_tier='高频')
                mod.db.session.add(word)
                mod.db.session.flush()
                made[name] = word.id
                mod.db.session.add_all([mod.Character(character=c, pinyin='x', definition='x', audio='', word_id=word.id) for c in hanzi])
                mod.db.session.add_all([mod.Example(sentence=f'{hanzi}。', pinyin='x', translation='x', audio='', word_id=word.id),
                                        mod.ExerciseItem(word_id=word.id, question_type='definition', stem=name, options_json='["甲"]', correct_answer=hanzi, source_deck='pytest-twin', source_slide=1)])
            pair = mod.ConfusablePair(word1_id=made['别人3'], word2_id=made['自己3'], reason='r', difference='d', examples='e', tips='t', difficulty_level=1, questions='[]', word2_level=2)
            mod.db.session.add(pair)
            mod.db.session.commit()
            made_pair = pair.id
        imp.import_words(imp.db, {'batch': '试', 'words': [self._word('自己', order=1, pinyin='zì jǐ'), self._word('还', order=2, pinyin='hái')]})
        ids = self._ids(imp)
        yield {**made, '自己': ids['自己'], '还': ids['还']}
        with app.app_context():
            mod.db.session.delete(mod.db.session.get(mod.ConfusablePair, made_pair))
            for word_id in made.values():
                for model in (mod.Character, mod.Example, mod.ExerciseItem, mod.UserProgress, mod.LearningSession):
                    model.query.filter_by(word_id=word_id).delete()
                mod.db.session.delete(mod.db.session.get(mod.Word, word_id))
            mod.db.session.commit()

    def test_opened_here_learned_there_is_not_resumed(self, app, anon_client, twin):
        """在三级打开过「自己」没练，后来在一级学了：换回三级，不叫人接着学三级那一个。没学过的「还」照样提醒"""
        import app_phase as mod
        from datetime import datetime
        learner = _learner('b12reopen')
        def opened(word_id, session_id):
            with app.app_context():
                mod.db.session.add(mod.LearningSession(session_id=session_id, user_id=learner, word_id=word_id, session_type='learning', module_type='word',
                                                       start_time=datetime.utcnow(), created_at=datetime.utcnow()))
                mod.db.session.commit()
        unfinished = lambda: anon_client.get(f'/api/review/user/{learner}/due?next=1', headers=guest_headers(learner)).get_json()['unfinished']
        anon_client.put(f'/api/users/{learner}/hsk-level', json={'level': 3}, headers=guest_headers(learner))
        opened(twin['自己3'], 'b12reopen-1')
        assert unfinished()['wordId'] == twin['自己3']
        _practised(learner, twin['自己'])
        assert unfinished() is None
        opened(twin['还3'], 'b12reopen-2')
        assert unfinished()['wordId'] == twin['还3']

    def test_a_word_learned_on_either_side_counts_once(self, app, anon_client, twin):
        """「学了几个」：在一级学过「自己」，三级也算学过（推荐会跳过它，不算的话三级永远学不完）；读音不同的「还」不算。复习仍各归各的"""
        import app_phase as mod
        def studied(learner):
            data = anon_client.get(f'/api/analytics/user/{learner}/dashboard', headers=guest_headers(learner)).get_json()['data']['overallProgress']
            return {level: count['studied'] for level, count in data['levels'].items()}, data['studiedWords']
        up, down, both = _learner('b12up'), _learner('b12down'), _learner('b12both')
        _practised(up, twin['自己'], twin['还'])
        assert studied(up) == ({'1': 2, '2': 0, '3': 1, '4': 0}, 2)
        _practised(down, twin['自己3'], twin['还3'])
        assert studied(down) == ({'1': 1, '2': 0, '3': 2, '4': 0}, 2)
        _practised(both, twin['自己'], twin['自己3'])
        assert studied(both) == ({'1': 1, '2': 0, '3': 1, '4': 0}, 2), '两边都学过的不重复算'
        # 三级剩下的新词里没有「自己」，学完就到头
        put = lambda level: anon_client.put(f'/api/users/{up}/hsk-level', json={'level': level}, headers=guest_headers(up))
        put(3)
        advice = lambda: anon_client.get(f'/api/review/user/{up}/due?next=1', headers=guest_headers(up)).get_json()
        assert advice()['nextWord']['wordId'] == twin['还3']
        with app.app_context():
            assert mod.get_simple_recommendation(up, {})['word_id'] == twin['还3'], '引擎用不了时也一样'
            total = mod.Word.query.filter_by(hsk_level=3).count()
            others = [w for (w,) in mod.db.session.query(mod.Word.id).filter(mod.Word.hsk_level == 3) if w != twin['自己3']]
        _practised(up, *others)
        assert studied(up)[0]['3'] == total
        assert [review['word_id'] for review in advice()['data']] == [], '没到期的不出来；学过的行才有日程'

    def test_contrast_accepts_practice_on_either_side(self, app, twin, monkeypatch):
        """辨析「别人/自己」：在一、二级学过的「自己」和三级的「自己」是一个词，练过哪一行都解锁"""
        import app_phase as mod
        ready = set()
        monkeypatch.setattr(mod, 'word_ready_for_contrast', lambda user, word_id, is_target: (word_id, is_target) in ready)
        unlocked = lambda: mod.confusable_pair_unlocked('u', twin['别人3'], twin['自己3'], 3)
        with app.app_context():
            ready.add((twin['别人3'], True))
            assert not unlocked()
            ready.add((twin['自己'], True))
            assert unlocked()
            ready.discard((twin['自己'], True))
            ready.add((twin['自己3'], True))
            assert unlocked()

    # ---- 辨析 ----

    def test_pairs_of_a_lower_level_partner_unlock_with_the_target(self, app, imp, monkeypatch):
        """直接从后面几级开始的人不会另去学一、二级的搭档：目标词学过就解锁。同一级的两个词、四级词的三级搭档仍要都学过"""
        import app_phase as mod
        imp.import_words(imp.db, {'batch': '试', 'words': [self._word('壬水', 2, 301), self._word('癸亥', 2, 302), self._word('癸', 1, 1)]})
        ids, ready = self._ids(imp), set()
        monkeypatch.setattr(mod, 'word_ready_for_contrast', lambda user, word_id, is_target: (word_id, is_target) in ready)
        unlocked = lambda partner, level: mod.confusable_pair_unlocked('u', ids['壬水'], ids[partner], level)
        with app.app_context():
            assert not unlocked('癸', 1)
            ready.add((ids['壬水'], True))
            assert unlocked('癸', 1) and not unlocked('癸亥', 2)
            ready.add((ids['癸亥'], True))
            assert unlocked('癸亥', 2)
            old = self._ids(imp, beginner=False)['发生']
            ready.add((old, True))
            assert mod.confusable_pair_unlocked('u', old, ids['癸'], 1), '三、四级目标词的一级搭档也当作已经会了'
            assert not mod.confusable_pair_unlocked('u', old, ids['癸亥'], 3), '四级目标词的三级搭档仍要学过、复习过一次'

    def test_half_learned_words_of_another_level_are_not_offered(self, app, anon_client, imp):
        """四级的学习者打开过没有等级的旧词，换到一级：不再接着推它（例句是给四级写的）；换回来还在"""
        import app_phase as mod
        imp.import_words(imp.db, {'batch': '试', 'words': [self._word('壬水', order=1), self._word('癸亥', 2, 301)]})
        ids, learner = self._ids(imp), _learner('b12half')
        with app.app_context():
            old = mod.Word(pinyin='de', definition='x')
            mod.db.session.add(old)
            mod.db.session.flush()
            old_id = old.id
            mod.db.session.add_all([mod.Character(character='的', pinyin='de', definition='x', audio='', word_id=old_id), mod.Example(sentence='的。', pinyin='x', translation='x', audio='', word_id=old_id),
                                    mod.ExerciseItem(word_id=old_id, question_type='definition', stem='x', options_json='["甲"]', correct_answer='的', source_deck='pytest-half', source_slide=1)])
            mod.db.session.commit()
        put = lambda level: anon_client.put(f'/api/users/{learner}/hsk-level', json={'level': level}, headers=guest_headers(learner))
        opened = lambda word_id, n: anon_client.post('/api/learning/session/start', headers=guest_headers(learner), json={
            'sessionId': f's-b12half-{n}', 'wordId': word_id, 'sessionType': 'learning', 'moduleType': 'word', 'startTime': '2026-01-01T10:00:00'})
        def due(current):
            reply = anon_client.get(f'/api/review/user/{learner}/due?next=1&current={current}', headers=guest_headers(learner)).get_json()
            return reply['unfinished'] and reply['unfinished']['wordId'], reply['current']['practiced']
        try:
            put(4)
            assert opened(old_id, 1).status_code == 200 and due(old_id) == (old_id, False)
            put(1)
            assert due(old_id) == (None, True)
            assert opened(ids['壬水'], 2).status_code == 200 and due(ids['壬水']) == (ids['壬水'], False)
            put(2)
            assert due(ids['壬水']) == (None, True), '一级学到一半的，换到二级也不算'
            put(4)
            assert due(old_id) == (old_id, False)
        finally:
            with app.app_context():
                for model in (mod.LearningSession, mod.Character, mod.Example, mod.ExerciseItem, mod.UserProgress):
                    model.query.filter_by(word_id=old_id).delete()
                mod.db.session.delete(mod.db.session.get(mod.Word, old_id))
                mod.db.session.commit()

    def test_pair_list_follows_the_level(self, app, anon_client, imp):
        """辨析的词对：在学一、二级的只看一、二级的，按后学的那个词的先后；三、四级的、没登录的只看原来那些"""
        import app_phase as mod
        before = anon_client.get('/api/confusable/pairs?limit=100').get_json()
        words = [self._word(w, order=i + 1) for i, w in enumerate(('发生', '出现', '壬水', '癸亥'))]
        imp.import_words(imp.db, {'batch': '试', 'words': words})
        pair = lambda a, b, hard: {**self.PAIR, 'word1': a, 'word2': b, 'difficulty_level': hard}
        imp.import_pairs(imp.db, [pair('癸亥', '壬水', 1), pair('出现', '发生', 3), pair('壬水', '发生', 2)])
        names = lambda reply: [(p['word1']['hanzi'], p['word2']['hanzi']) for p in reply['pairs']]
        beginner, third = _learner('b12pairs'), _learner('b12pairs3')
        with app.app_context():
            mod.db.session.add_all([mod.UserProfile(user_id=beginner, hsk_level=2), mod.UserProfile(user_id=third, hsk_level=3)])
            mod.db.session.commit()
        fetch = lambda headers, query='limit=100': anon_client.get(f'/api/confusable/pairs?{query}', headers=headers).get_json()
        assert names(fetch(guest_headers(beginner))) == [('出现', '发生'), ('壬水', '发生'), ('癸亥', '壬水')]
        assert len(names(fetch(guest_headers(beginner), 'limit=1'))) == 3, '页面只取一次：一共几十对，都给'
        assert names(fetch(guest_headers(beginner), 'difficulty=2')) == [('壬水', '发生')]
        for headers in (guest_headers(third), guest_headers(_learner('b12nolevel')), {}):
            assert fetch(headers) == before
        # 练习结束带出的辨析按词号找，本来就分两边
        ids = self._ids(imp)
        old = self._ids(imp, beginner=False)
        pairs = dict(self._rows(imp, 'SELECT id, word1_id FROM confusable_pairs WHERE word1_id = ? OR word2_id = ?', old['发生'], old['发生']))
        assert not set(pairs.values()) & set(ids.values())

    # ---- 学完一级 ----

    def test_finishing_a_level_points_to_the_next_one(self, app, anon_client, imp, monkeypatch):
        """一、二级学完、没有新词了：看板接口和推荐接口告诉前端学完了几个词、接着去哪一级。没学完、三、四级都没有这一项"""
        import app_phase as mod
        words = [self._word('壬', order=1), self._word('癸', order=2), self._word('壬水', 2, 301), self._word('癸亥', 2, 302)]
        imp.import_words(imp.db, {'batch': '试', 'words': words})
        ids = self._ids(imp)
        learner = _learner('b12finish')
        assert anon_client.put(f'/api/users/{learner}/hsk-level', json={'level': 1}, headers=guest_headers(learner)).status_code == 200
        dashboard = lambda: anon_client.get(f'/api/analytics/user/{learner}/dashboard', headers=guest_headers(learner)).get_json()['data']['overallProgress']
        advice = lambda: anon_client.get(f'/api/adaptive/recommendation/{learner}?context=%7B%22new_only%22%3A%20true%7D', headers=guest_headers(learner)).get_json()['data']
        level = lambda n: anon_client.put(f'/api/users/{learner}/hsk-level', json={'level': n}, headers=guest_headers(learner))
        assert dashboard()['levels']['1'] == {'words': 2, 'studied': 0} and dashboard()['levels']['2'] == {'words': 2, 'studied': 0}, '词数从库里数'
        _practised(learner, ids['壬'])
        assert 'finishedLevel' not in dashboard() and 'finishedLevel' not in advice()
        _practised(learner, ids['癸'])
        assert dashboard()['finishedLevel'] == advice()['finishedLevel'] == {'level': 1, 'words': 2, 'next': 2}
        level(2)
        assert 'finishedLevel' not in dashboard() and advice()['word_id'] == ids['壬水']
        _practised(learner, ids['壬水'], ids['癸亥'])
        assert dashboard()['finishedLevel'] == {'level': 2, 'words': 2, 'next': 4 if not dashboard()['levels']['3']['words'] else 3}
        level(1)
        assert dashboard()['finishedLevel']['next'] > 2, '二级也学完了：越过它'
        level(2)
        # 二级词的搭档（一级词）还没学：还有新词，不说学完了
        with monkeypatch.context() as partner:
            partner.setattr(mod, 'upcoming_new_word', lambda user_id: {'wordId': 1, 'word': 'x'})
            assert 'finishedLevel' not in dashboard()
            # 反过来：推荐给不出新词（引擎出错之类），这一级却还有词没学过，也不说学完了
            partner.setattr(mod, 'upcoming_new_word', lambda user_id: None)
            with app.app_context():
                some_left = {str(n): {'words': 3, 'studied': 2} for n in (1, 2, 3, 4)}
                assert mod.finished_level(learner, some_left) is None
                assert mod.finished_level(learner, {**some_left, '2': {'words': 3, 'studied': 3}}) == {'level': 2, 'words': 3, 'next': 3}
        # 三级学完了接着去四级；四级上面没有了，不说「接着去」
        with monkeypatch.context() as partner:
            partner.setattr(mod, 'upcoming_new_word', lambda user_id: None)
            done = {str(n): {'words': 3, 'studied': 3} for n in (1, 2, 3, 4)}
            level(3)
            with app.app_context():
                assert mod.finished_level(learner, {**done, '4': {'words': 3, 'studied': 2}}) == {'level': 3, 'words': 3, 'next': 4}
                assert mod.finished_level(learner, done) is None, '四级也学完了'
                assert mod.finished_level(learner, {**done, '3': {'words': 3, 'studied': 2}}) is None
            level(4)
            with app.app_context():
                assert mod.finished_level(learner, {**done, '3': {'words': 3, 'studied': 2}}) is None


# ================================================
# 五级
# ================================================

class TestLevelFive(_RoundCase):
    """五级的词（scripts/import_hsk4_batches.py --level 5）：导入、等级、只在复习里出的两种题、词条、混合复习。
    ROUND_WORDS 里的「喝、写」五级再教一个：读音不同的、读音一样意思不同的"""
    CAN = 'sentence,typed'
    SENTENCES = {'采购': ['公司派他去采购电脑。', '我们每周采购一次水果。'], '反而': ['他没生气，反而笑了。', '吃了药，反而更疼了。']}

    @staticmethod
    def _material(hanzi, pinyin, definition, tier='know', collocations=3, reviews=2, typing=(), new=True, fill=True, **changes):
        """一个词的素材，格式同 学习资料制作/工具/五六级/合成.py 的成品"""
        def item(kind, stem, options, answer):
            return {'question_type': kind, 'stem': stem, 'options': options, 'correct_answer': answer}
        options = lambda: [hanzi, '顺利', '水平', '睡觉']
        texts = TestLevelFive.SENTENCES.get(hanzi) or [f'第{n}句话里有{hanzi}这个词。' for n in '一二三四'[:reviews]]
        said = [{'sentence': s, 'translation': f'Review {i}.', 'sense': 0, 'options': options()} for i, s in enumerate(texts)]
        return {'hanzi': hanzi, 'pinyin': pinyin, 'definition': definition, 'audio': f'/api/audio/{"5" * 16}.mp3', 'hsk_level': 5,
                'characters': [{'character': c, 'pinyin': pinyin, 'definition': f'{c} now', 'new': new} for c in hanzi],
                'collocations': [{'collocation': f'{hanzi} 第{n}', 'translation': f'phrase {n}'} for n in range(collocations)],
                'examples': [{'sentence': f'我学{hanzi}。', 'pinyin': 'x', 'translation': 'Example.'}],
                'exercises': [item('definition', definition, options(), hanzi),
                              *(item('collocation', f'( ) 第{n}', options(), hanzi) for n in range(collocations)),
                              *([item('fill_word', f'我学{hanzi[:-1]} ( ) 。', [], hanzi[-1])] if fill else [])],
                'reviews': said, 'tier': tier, 'tone': '', 'use': '', 'unlike': None, 'gloss': f'gloss of {hanzi}', 'near': [], 'contrast': [['x', 'y']],
                'typing': [{'sentence': said[i]['sentence'] if kind == 'review' else f'我学{hanzi}。', 'translation': 'Type it.', 'also': also, 'from': kind, 'index': i}
                           for kind, i, also in typing], **changes}

    @pytest.fixture
    def imp(self, app, tmp_path, monkeypatch):
        """导入脚本，五级的素材从临时目录读；用完把导入的词删掉"""
        import sqlite3
        import app_phase as mod
        import same_words
        sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
        import import_hsk4_batches as batches  # pyrefly: ignore  # 运行时动态路径
        for level in (5, 6):
            folder = tmp_path / f'hsk{level}'
            folder.mkdir()
            monkeypatch.setattr(batches, f'HSK{level}_BATCH_DIR', folder)
        batches.db, self.folder = app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', ''), tmp_path
        monkeypatch.setattr(mod, '_upper_extras_cache', {})
        for cache in ('_review_lexicon_cache', '_beginner_extras_cache'):
            monkeypatch.setitem(getattr(mod, cache), 'key', None)
        same_words._cache.clear()
        yield batches
        same_words._cache.clear()
        conn = sqlite3.connect(batches.db)
        ids = [(i,) for i in batches.upper_ids(conn)]
        for table in ('exercise_record', 'extra_exercise_record'):
            conn.executemany(f'DELETE FROM {table} WHERE session_id IN (SELECT session_id FROM learning_session WHERE word_id = ?)', ids)
        for table in ('learning_session', 'user_progress', 'character', 'collocation', 'example', 'exercise_item'):
            conn.executemany(f'DELETE FROM {table} WHERE word_id = ?', ids)
        conn.executemany('DELETE FROM word WHERE id = ?', ids)
        conn.execute("DELETE FROM hsk4_batch_owner WHERE batch LIKE 'HSK5 %' OR batch LIKE 'HSK6 %'")
        conn.commit()
        conn.close()

    def _import(self, imp, *words, status='审核通过', batch=None, level=5):
        """导入，记下这些词的词号，返回 import_details"""
        import json
        import sqlite3
        batch = batch or ('五级01' if level == 5 else '六级01')
        for word in words:
            word['hsk_level'] = level
        (self.folder / f'hsk{level}' / f'{batch}.json').write_text(json.dumps({'batch': batch, 'status': status, 'words': words, 'confusable_pairs': []}, ensure_ascii=False), encoding='utf-8')
        counts = imp.import_details(imp.db, level=level)
        conn = sqlite3.connect(imp.db)
        setattr(self, f'IDS{level}', imp.hanzi_map(conn, upper_level=level))
        conn.close()
        return counts

    def _sql(self, imp, sql, *args):
        import sqlite3
        conn = sqlite3.connect(imp.db)
        try:
            return conn.execute(sql, args).fetchall()
        finally:
            conn.close()

    @pytest.fixture
    def lessons(self, imp, request):
        self.level = level = getattr(request, 'param', 5)
        self._import(imp, self._material('采购', 'cǎigòu', 'v. to buy', 'use', typing=[('review', 0, ['购买', '买'])]),
                     self._material('反而', "fǎn'ér", 'adv. instead', 'use', collocations=0),
                     self._material('运费', 'yùnfèi', 'n. shipping fee', collocations=2, typing=[('review', 0, [])]), level=level)
        return getattr(self, f'IDS{level}')

    def _pair(self, word1, word2, level2, **changes):
        ask = lambda right: {'question_type': 'confusable', 'stem': f'( ) {right}', 'options': [word1, word2], 'correct_answer': right, 'explanation': 'x', 'translation': 'x'}
        return {'word1': word1, 'word2': word2, 'reason': 'r', 'difference': 'd', 'examples': f'✓ {word1}。', 'tips': 't', 'difficulty_level': 2,
                'questions': [ask(word1), ask(word2)], 'word2_level': level2, **changes}

    def _put_pairs(self, imp, level, *pairs):
        import json
        path = self.folder / f'hsk{level}' / ('五级01.json' if level == 5 else '六级01.json')
        path.write_text(json.dumps({**json.loads(path.read_text(encoding='utf-8')), 'confusable_pairs': pairs}, ensure_ascii=False), encoding='utf-8')
        return {k: v for k, v in imp.import_details(imp.db, level=level).items() if k.startswith('pairs')}

    @pytest.fixture
    def pairs(self, app, imp):
        """五级 采购 对四级 壬水（测试库里原有的 1 号词）、六级 运费 对五级 采购"""
        self._import(imp, self._material('采购', 'cǎigòu', 'v. to buy', 'use'), self._material('冲', 'chòng', 'prep. toward', 'use'))
        self._import(imp, self._material('运费', 'yùnfèi', 'n. shipping fee'), self._material('冲', 'chōng', 'v. to rush'), level=6)
        old = self._sql(imp, 'SELECT id FROM confusable_pairs')
        four = next(h for h, i in imp.hanzi_map(__import__('sqlite3').connect(imp.db)).items() if i == 1)
        first = self._put_pairs(imp, 5, self._pair('采购', four, 4)), self._put_pairs(imp, 6, self._pair('运费', '采购', 5), self._pair('冲', '采购', 5))
        assert first == ({'pairs_added': 1, 'pairs_updated': 0}, {'pairs_added': 2, 'pairs_updated': 0})
        yield four
        import sqlite3
        conn = sqlite3.connect(imp.db)
        keep = [0, *(i for i, in old)]   # NOT IN () 和 NOT IN (NULL) 都删不掉东西
        marks = ','.join('?' * len(keep))
        conn.execute(f'DELETE FROM confusable_exercise_records WHERE pair_id NOT IN ({marks})', keep)
        conn.execute(f'DELETE FROM confusable_pairs WHERE id NOT IN ({marks})', keep)
        conn.commit()
        conn.close()

    def test_pairs_join_the_words_of_their_own_levels(self, imp, pairs):
        rows = set(self._sql(imp, 'SELECT p.word1_id, p.word2_id FROM confusable_pairs p JOIN word w ON w.id = p.word1_id WHERE w.hsk_level >= 5'))
        assert rows == {(self.IDS5['采购'], 1), (self.IDS6['运费'], self.IDS5['采购']), (self.IDS6['冲'], self.IDS5['采购'])}
        again = self._put_pairs(imp, 5, self._pair('采购', pairs, 4)), self._put_pairs(imp, 6, self._pair('运费', '采购', 5, tips='new'), self._pair('冲', '采购', 5))
        assert again == ({'pairs_added': 0, 'pairs_updated': 0}, {'pairs_added': 0, 'pairs_updated': 1}), '重复导入不变，改了的只更新那一对'

    def test_pair_list_shows_the_learners_own_level(self, imp, anon_client, pairs):
        def firsts(level):
            learner = _learner(f'pairlist{level}')
            anon_client.put(f'/api/users/{learner}/hsk-level', json={'level': level}, headers=guest_headers(learner))
            return {p['word1']['id'] for p in anon_client.get('/api/confusable/pairs?limit=100', headers=guest_headers(learner)).get_json()['pairs']}
        assert firsts(5) == {self.IDS5['采购']}
        assert firsts(6) == {self.IDS6['运费'], self.IDS6['冲']}
        assert not firsts(4) & {*self.IDS5.values(), *self.IDS6.values()}

    @pytest.mark.parametrize('done, unlocked', [(True, True), (False, False)])
    def test_upper_pair_unlocks_without_the_easier_word(self, app, imp, pairs, monkeypatch, done, unlocked):
        """直接从五、六级开始的人没学过低级的搭档：后学的词学完就解锁；同级的两个词都要学完"""
        import app_phase as mod
        target = self.IDS6['运费']
        monkeypatch.setattr(mod, 'word_ready_for_contrast', lambda user, word, is_target: done and word == target)
        with app.app_context():
            assert mod.confusable_pair_unlocked('u', target, self.IDS5['采购'], 5) is unlocked
            assert mod.confusable_pair_unlocked('u', target, 1, 4) is unlocked
            assert mod.confusable_pair_unlocked('u', target, self.IDS6['冲'], 6) is False

    def test_upper_partner_is_not_recommended_after_switching_down(self, imp, pairs):
        import sqlite3
        import adaptive_engine
        conn = sqlite3.connect(imp.db)
        try:
            conn.execute("INSERT INTO user_profile (user_id, hsk_level) VALUES ('switchdown', 4)")
            conn.execute("INSERT INTO user_progress (user_id, word_id, first_studied) VALUES ('switchdown', ?, '2026-01-01')", (self.IDS6['运费'],))
            engine = adaptive_engine.AdaptiveRecommendationEngine(imp.db)
            assert engine.next_new_word(conn.cursor(), 'switchdown')[0] != self.IDS5['采购']
        finally:
            conn.rollback()
            conn.close()

    def _questions(self, client, learner, word_id, can=CAN, **params):
        reply = client.get(f'/api/learning/word/{word_id}/exercises', query_string={'can': can, **params}, headers=guest_headers(learner))
        assert reply.status_code == 200, reply.get_json()
        return reply.get_json()['data']['questions']

    def _session(self, client, learner, word_id, name, wrong=(), can=CAN, kinds=None, wait=True, **extra):
        """做一节（先等到到期）。wrong 里的题型或 face 答错。返回这一节的题"""
        if wait:
            _wait_until_due(learner)
        questions = self._questions(client, learner, word_id, can)
        client.post('/api/learning/session/start', json={'sessionId': name, 'wordId': word_id, 'sessionType': 'exercise', 'moduleType': 'exercise',
                    'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        for q in questions:
            if kinds is None or q['type'] in kinds:
                right = not {q['type'], q.get('face')} & set(wrong)
                reply = client.post('/api/learning/exercise/record', json={**_answer_body(name, q, right, **_sent()), **extra}, headers=guest_headers(learner)).get_json()
                assert reply['isCorrect'] is right, reply
        return questions

    @staticmethod
    def _shape(questions):
        """每道题的样子：题型／face，搭配题带上是第几条，句子的带上是第几句"""
        said = [s for texts in TestLevelFive.SENTENCES.values() for s in texts]
        return [q['face'] + str(said.index(q['sentence']) % 2 if q['sentence'] in said else q['sentence']) if 'face' in q
                else q['type'] + (q['question'][-1] if q['type'] == 'collocation' else '') for q in questions]

    # ---- 导入 ----

    def test_import_keeps_each_side_apart(self, app, imp):
        """写法和低级词一样的各是一行，低级那一行一个字不动；没审核通过的不导；重复导什么都不变，学过的题号也不变"""
        words = [self._material('喝', 'hè', 'v. to shout'), self._material('采购', 'cǎigòu', 'v. to buy', 'use', typing=[('review', 0, ['购买'])], use='Say it.', near=['买'])]
        whole = lambda word_id: [self._sql(imp, f'SELECT * FROM {table} WHERE {key} = ? ORDER BY id', word_id) for table, key in (
            ('word', 'id'), ('character', 'word_id'), ('exercise_item', 'word_id'))]
        old = whole(self.IDS['喝'])
        assert self._import(imp, *words, status='待审')['words_added'] == 0 and self.IDS5 == {}
        assert self._import(imp, *words)['words_added'] == 2
        assert self.IDS5['喝'] != self.IDS['喝'] and whole(self.IDS['喝']) == old
        import sqlite3
        conn = sqlite3.connect(imp.db)
        assert imp.hanzi_map(conn)['喝'] == self.IDS['喝'] and '采购' not in imp.hanzi_map(conn) and '采购' not in imp.hanzi_map(conn, beginner=True)
        assert imp.owners(conn, 'word')[self.IDS5['采购']] == 'HSK5 五级01'
        conn.close()
        assert self._sql(imp, 'SELECT hsk_level, notes FROM word WHERE id = ?', self.IDS5['采购']) == [
            (5, '{"tier": "use", "use": "Say it.", "gloss": "gloss of 采购", "near": ["买"]}')]
        items = lambda: self._sql(imp, 'SELECT id, question_type, face, source_slide, stem FROM exercise_item WHERE word_id = ? ORDER BY source_slide', self.IDS5['采购'])
        first = items()
        assert [row[1:4] for row in first] == [('definition', None, 1), ('collocation', None, 2), ('collocation', None, 3), ('collocation', None, 4), ('fill_word', None, 5),
                                              ('collocation', 'sentence', 101), ('collocation', 'sentence', 102), ('fill_word', 'typed', 201)]
        assert first[-1][-1] == '公司派他去 ( ) 电脑。', '看不出几个字'
        before = whole(self.IDS5['采购'])
        again = self._import(imp, *words)
        assert [again[k] for k in ('words_added', 'words_skipped', 'items_added', 'items_updated', 'items_removed')] == [0] * 5
        assert whole(self.IDS5['采购']) == before
        # 平常的题少一道、复习句换了一句：别的题号不动，换了的那句还是原来那一行
        del words[1]['exercises'][3]
        words[1]['reviews'][1]['sentence'] = '他在市场采购蔬菜。'
        self._import(imp, *words)
        after = items()
        assert [row[0] for row in after if row[2]] == [row[0] for row in first if row[2]] and '蔬菜' in after[-2][-1]

    def test_a_sentence_without_the_word_stops_the_import(self, imp):
        broken = self._material('采购', 'cǎigòu', 'v. to buy')
        broken['reviews'][1]['sentence'] = '这句话里没有它。'
        with pytest.raises(ValueError, match='要正好出现一次'):
            self._import(imp, self._material('运费', 'yùnfèi', 'n. fee'), broken)
        assert self._sql(imp, "SELECT COUNT(*) FROM hsk4_batch_owner WHERE batch LIKE 'HSK5 %' OR batch LIKE 'HSK6 %'") == [(0,)], '一个词都不留'

    @pytest.mark.parametrize('field,value', [
        ('characters', []), ('characters', [{'character': c, 'pinyin': 'x', 'definition': 'x'} for c in '而反']),
        ('examples', []), ('gloss', None), ('gloss', '　'), ('gloss', 1),
        ('near', 1), ('near', [None]), ('also', None), ('also', ['另外', 1]),
        ('reviews', None), ('typing', [None]),
        ('options', ['反而', '甲', '乙', '丙', '甲']), ('options', ['反而', '甲', '乙', ' ']),
        ('options', ['反而', '甲', '乙', 1]), ('options', ['反而', '甲', '乙', '乙']),
        ('options', ['丁', '甲', '乙', '丙']), ('options', '反而甲乙'),
    ])
    @pytest.mark.parametrize('level', [5, 6])
    def test_bad_upper_material_rolls_back(self, imp, field, value, level):
        good = self._material('采购', 'cǎigòu', 'to buy')
        word = self._material('反而', "fǎn'ér", 'instead', 'use', typing=[('review', 0, [])])
        target = {'options': word['reviews'][0], 'also': word['typing'][0]}.get(field, word)
        if value is None and field == 'gloss':
            del target[field]
        else:
            target[field] = value
        with pytest.raises(ValueError, match=f'反而.*{field}'):
            self._import(imp, good, word, level=level)
        assert self._sql(imp, 'SELECT id FROM word WHERE hsk_level = ?', level) == []

    def test_typing_leaves_two_distinct_sentences_without_phrases(self, imp):
        word = self._material('反而', "fǎn'ér", 'instead', 'use', collocations=0, typing=[('example', 0, []), ('review', 0, [])])
        word['reviews'].append(dict(word['reviews'][1]))
        with pytest.raises(ValueError, match='反而.*typing.*reviews'):
            self._import(imp, word)
        word['reviews'][-1]['sentence'] = '他反而很高兴。'
        assert self._import(imp, word)['words_added'] == 1

    @pytest.mark.parametrize('level', [5, 6])
    def test_upper_command_syncs_only_its_own_tiers(self, imp, tmp_path, level):
        import json
        import subprocess
        batch = {'batch': '第01批', 'status': '审核通过', 'words': [self._material('喝', 'hè', 'to shout')]}
        (tmp_path / '第01批.json').write_text(json.dumps(batch), encoding='utf-8')
        tiers = tmp_path / 'tiers.csv'
        tiers.write_text('rank,word,tier\n8,喝,高频\n', encoding='utf-8')
        lower = lambda: self._sql(imp, 'SELECT freq_rank, freq_tier, hsk_level FROM word WHERE id = ?', self.IDS['喝'])
        old = lower()
        subprocess.run([sys.executable, imp.__file__, '--db', imp.db, '--level', str(level)], check=True,
                       env={**os.environ, f'HSK{level}_BATCH_DIR': str(tmp_path), f'HSK{level}_TIERS': str(tiers)})
        assert lower() == old
        assert self._sql(imp, 'SELECT freq_rank, freq_tier FROM word WHERE hsk_level = ?', level) == [(8, '高频')]

    def test_frequency_table_of_its_own(self, imp, tmp_path):
        """五级的词只照五级那张表；表里没有的、表丢了的还是五级，不会变成没有等级混进四级"""
        self._import(imp, self._material('喝', 'hè', 'v. to shout'), self._material('采购', 'cǎigòu', 'v. to buy'))
        old = self._sql(imp, 'SELECT id, freq_rank, freq_tier, hsk_level FROM word WHERE id NOT IN (?, ?)', *self.IDS5.values())
        three, four, five = (tmp_path / f'{n}.csv' for n in (3, 4, 5))
        for path, words in ((three, ['喝']), (four, ['采购']), (five, ['喝'])):
            path.write_text('rank,word,tier\n' + ''.join(f'{i},{w},低频\n' for i, w in enumerate(words, 7)), encoding='utf-8')
        mine = lambda: self._sql(imp, 'SELECT freq_rank, freq_tier, hsk_level FROM word WHERE id IN (?, ?) ORDER BY id', self.IDS5['喝'], self.IDS5['采购'])
        try:
            imp.apply_frequency_tiers(imp.db, four, three, five)
            assert mine()[0] == (7, '低频', 5)
            imp.apply_frequency_tiers(imp.db, four, three, tmp_path / 'gone.csv')
            assert mine() == [(None, None, 5), (None, None, 5)]
            imp.apply_frequency_tiers(imp.db, four, three, five)
            assert mine() == [(7, '低频', 5), (None, None, 5)]
            assert self._sql(imp, 'SELECT freq_rank, freq_tier, hsk_level FROM word WHERE id = ?', self.IDS['喝']) == [(7, '低频', 3)]
        finally:
            import sqlite3
            conn = sqlite3.connect(imp.db)
            conn.executemany('UPDATE word SET freq_rank = ?, freq_tier = ?, hsk_level = ? WHERE id = ?', [(*row[1:], row[0]) for row in old])
            conn.commit()
            conn.close()

    @pytest.mark.parametrize('broken', [3, 5, 6, 'missing'])
    def test_frequency_sync_survives_other_side_errors(self, imp, tmp_path, broken):
        import shutil
        import sqlite3
        self._import(imp, self._material('喝', 'hè', 'to shout'))
        self._import(imp, self._material('喝', 'hē', 'a drink'), level=6)
        files = {n: tmp_path / f'{n}.csv' for n in (3, 4, 5, 6)}
        for n, path in files.items():
            if broken == 'missing' and n == 3:
                continue
            rank = 'x' if n == broken else n
            path.write_text(f'rank,word,tier\n{rank},喝,中频\n', encoding='utf-8')
        # 三四级同步会清掉小词表里没有的词的档位，在临时副本上验证
        db = shutil.copy(imp.db, tmp_path / 'tiers.db')
        imp.apply_frequency_tiers(db, files[4], files[3], files[5], files[6])
        with sqlite3.connect(db) as conn:
            for level, ids in ((4, self.IDS), (5, self.IDS5), (6, self.IDS6)):
                if level == 4 and broken in (3, 'missing'):
                    continue
                assert conn.execute('SELECT freq_rank, hsk_level FROM word WHERE id = ?', (ids['喝'],)).fetchone() == (
                    None if broken == level else level, level)
        # 六级表撤下只清六级排名，等级和五级的排名都保留
        imp.apply_upper_frequency_tiers(db, tmp_path / 'gone.csv', 6)
        with sqlite3.connect(db) as conn:
            assert conn.execute('SELECT freq_rank, hsk_level FROM word WHERE hsk_level >= 5 ORDER BY hsk_level').fetchall() == [
                (None if broken == 5 else 5, 5), (None, 6)]

    @pytest.mark.parametrize('level', [5, 6])
    def test_frequency_table_in_the_repository(self, imp, level):
        """正式的表：每个词一行，排名连着，三档一样多"""
        tiers = imp.read_tiers(PROJECT_ROOT / f'data/hsk{level}_frequency_tiers.csv', level)
        assert len(tiers) == {5: 1594, 6: 1790}[level]
        assert sorted(rank for rank, *_ in tiers.values()) == list(range(1, len(tiers) + 1)) and len(tiers) > 1500
        from collections import Counter
        counts = Counter(tier for _, tier, _ in tiers.values())
        assert set(counts) == {'高频', '中频', '低频'} and max(counts.values()) - min(counts.values()) <= 1

    # ---- 等级 ----

    def test_choosing_level_five(self, app, anon_client, imp):
        """库里没有五级的词时选不了、各级进度里也没有它；有了以后能选，推荐的只有五级的词"""
        import app_phase as mod
        learner = _learner('l5choose')
        choose = lambda level: anon_client.put(f'/api/users/{learner}/hsk-level', json={'level': level}, headers=guest_headers(learner))
        progress = lambda **params: anon_client.get(f'/api/analytics/user/{learner}/dashboard', query_string=params, headers=guest_headers(learner)).get_json()['data']['overallProgress']
        assert choose(5).status_code == 400 and '5' not in progress()['levels']
        self._import(imp, self._material('采购', 'cǎigòu', 'v. to buy'), self._material('喝', 'hè', 'v. to shout'))
        assert choose(5).status_code == 200
        assert progress(maxLevel=5)['levels']['5'] == {'words': 2, 'studied': 0} and progress(maxLevel=5)['totalWords'] == 2
        assert progress(maxLevel=5)['hskLevel'] == 5
        assert progress()['hskLevel'] == 4, '旧版 App 不认得 5，一个词没学过的会被它重新问一遍、存成一级'
        advice = lambda: anon_client.get(f'/api/adaptive/recommendation/{learner}', headers=guest_headers(learner)).get_json()['data']
        assert advice()['word_id'] == min(self.IDS5.values())
        with app.app_context():
            assert mod.get_simple_recommendation(learner, {})['word_id'] in self.IDS5.values()
            assert mod.recommendation_engine.get_fallback_recommendation(learner)['word_id'] in self.IDS5.values()
        _practised(learner, *self.IDS5.values())
        assert progress()['hskLevel'] == 5, '学过词的不会再问，如实说'
        with app.app_context():
            assert mod.upcoming_new_word(learner) is None, '学完就是学完了，不拿四级的词、没有等级的旧词顶上'
            assert mod.get_simple_recommendation(learner, {})['word_id'] is None
            assert mod.recommendation_engine.get_fallback_recommendation(learner)['word_id'] is None

    def test_lower_levels_never_get_level_five_words(self, app, anon_client, imp, monkeypatch):
        """四级全学完了：不拿五级的词顶上；新客户端说接着去五级，旧版 App 不说（它没有五级的示例词，首页会崩）"""
        import app_phase as mod
        learner = _learner('l4done')
        self._import(imp, self._material('采购', 'cǎigòu', 'v. to buy'))
        with app.app_context():
            others = [i for (i,) in mod.db.session.query(mod.Word.id).filter(mod.Word.id != self.IDS5['采购'])]
            assert not {i for (i,) in mod.db.session.query(mod.Word.id).filter(mod.words_on_side(False))} & set(self.IDS5.values())
            assert not {i for (i,) in mod.db.session.query(mod.Word.id).filter(mod.taught_at_level(4))} & set(self.IDS5.values())
            assert {i for (i,) in mod.db.session.query(mod.Word.id).filter(mod.taught_at_level(5))} == set(self.IDS5.values())
            # 三级学完、四级也早学完了：旧版 App 上不能越过四级、说接着去五级
            left = {str(n): {'words': 3, 'studied': 0 if n == 5 else 3} for n in mod.HSK_LEVELS}
            mod.db.session.add(mod.UserProfile(user_id=_learner('l3done'), hsk_level=3))
            mod.db.session.commit()
        _practised(learner, *others)
        try:
            with app.app_context():
                assert mod.upcoming_new_word(learner) is None
                assert mod.recommendation_engine.get_fallback_recommendation(learner)['word_id'] is None
                with mod.app.test_request_context():
                    with monkeypatch.context() as patched:
                        patched.setattr(mod, 'upcoming_new_word', lambda user_id: None)
                        assert [mod.finished_level(_learner('l3done'), left, top) for top in (4, 5)] == [None, {'level': 3, 'words': 3, 'next': 5}]
            get = lambda url, **params: anon_client.get(url, query_string=params, headers=guest_headers(learner)).get_json()['data']
            dashboard, advice = f'/api/analytics/user/{learner}/dashboard', f'/api/adaptive/recommendation/{learner}'
            assert get(dashboard, maxLevel=5)['overallProgress']['finishedLevel']['next'] == 5
            assert 'finishedLevel' not in get(dashboard)['overallProgress']
            assert get(advice, maxLevel=5)['finishedLevel']['next'] == 5 and 'finishedLevel' not in get(advice)
        finally:
            with app.app_context():
                mod.UserProgress.query.filter_by(user_id=learner).delete()
                mod.db.session.commit()

    # ---- 出题 ----

    @pytest.mark.parametrize('lessons', [5, 6], indirect=True)
    def test_first_practice(self, anon_client, lessons):
        """意思 1、搭配 2（第 1、2 条）、补字 1；第三条搭配、没见过的句子、打整词都不出。旧版 App 照旧题型"""
        learner = _learner('l5first')
        assert self._shape(self._questions(anon_client, learner, lessons['采购'])) == ['definition', 'collocation0', 'collocation1', 'fill_word']
        assert self._shape(self._questions(anon_client, learner, lessons['反而'])) == ['definition', 'fill_word']
        assert self._shape(self._questions(anon_client, learner, lessons['采购'], can='')) == ['definition', 'collocation0', 'collocation1', 'collocation2', 'fill_word']

    @pytest.mark.parametrize('lessons', [5, 6], indirect=True)
    def test_reviews_take_turns(self, app, anon_client, lessons):
        """r 是做完过几次复习：句子 r、搭配 r + 2 轮着来；会用的词第二次复习（r = 1）起打整词，排在最前面，
        句子选词和它不是同一句"""
        learner = _learner('l5turns')
        self._session(anon_client, learner, lessons['采购'], 's-l5t', wrong=['definition'], wait=False)  # 释义答错：复习里也有意思题
        seen = [self._shape(self._session(anon_client, learner, lessons['采购'], f's-l5t{n}')) for n in range(4)]
        assert seen == [['definition', 'sentence0', 'collocation2', 'fill_word'],
                        ['typed0', 'definition', 'sentence1', 'collocation0'],
                        ['typed0', 'definition', 'sentence1', 'collocation1'],  # r = 2 轮到第 0 句，和打整词撞了，换另一句
                        ['typed0', 'definition', 'sentence1', 'collocation2']]

    def test_reviews_after_completion_keep_turning(self, anon_client, lessons):
        """学习期做完、进了巩固期：接着往下轮，四个题型都出"""
        learner = _learner('l5later')
        for n in range(6):
            self._session(anon_client, learner, lessons['运费'], f's-l5later{n}')
        # 做过 5 次复习（没有自评按 5 次），r = 5。「认得」的词不打整词，哪怕素材里有
        assert self._shape(self._questions(anon_client, learner, lessons['运费'])) == ['definition', 'sentence第二句话里有运费这个词。', 'collocation1', 'fill_word']

    def test_only_counted_consolidation_sessions_rotate_questions(self, app, anon_client, lessons):
        import app_phase as mod
        learner, word_id = _learner('l5partial'), lessons['采购']
        for n in range(6):
            self._session(anon_client, learner, word_id, f's-l5p{n}')
        before = self._session(anon_client, learner, word_id, 's-l5partial', kinds=['fill_word'])
        with app.app_context():
            state = mod.review_state(learner, word_id)
            assert (state['reviews_done'], state['after_completion']) == (5, 1)
        assert self._shape(self._session(anon_client, learner, word_id, 's-l5complete')) == self._shape(before)
        assert self._shape(self._questions(anon_client, learner, word_id)) != self._shape(before)

    @pytest.mark.parametrize('lessons', [5, 6], indirect=True)
    def test_a_word_without_phrases(self, app, anon_client, lessons):
        """没有搭配的词：两道都是句子。它们不进复习计划：提前加练不会把日程往后推，也不用等它们答满"""
        import app_phase as mod
        learner = _learner('l5nophrase')
        word_id = lessons['反而']
        self._session(anon_client, learner, word_id, 's-l5n', wait=False)

        def plan():
            with app.app_context():
                found = mod.review_state(learner, word_id)
                due = mod.UserProgress.query.filter_by(user_id=learner, word_id=word_id).one().next_review_suggested
                return found['targets'], found['pending'], found['reviews_done'], due
        first = plan()
        assert first[:3] == ({'definition': 0, 'fill_word': 5}, [], 0)
        assert self._shape(self._questions(anon_client, learner, word_id)) == ['sentence0', 'sentence1', 'fill_word']
        self._session(anon_client, learner, word_id, 's-l5n-early', kinds=['collocation'], wait=False)
        assert plan() == first, '还没到期就加练了两道句子：计划、日程都不动'
        assert self._shape(self._session(anon_client, learner, word_id, 's-l5n1')) == ['sentence0', 'sentence1', 'fill_word']
        assert plan()[2] == 1
        assert self._shape(self._questions(anon_client, learner, word_id))[:2] == ['sentence1', 'sentence0']

    def test_only_phrases_left(self, anon_client, lessons):
        """只剩搭配要复习时，同样是一道句子、一道搭配"""
        learner = _learner('l5onlyphrase')
        client, word_id = anon_client, lessons['采购']
        client.post('/api/learning/session/start', json={'sessionId': 's-l5o', 'wordId': word_id, 'sessionType': 'exercise', 'moduleType': 'exercise', 'initialLevel': 'E',
                    'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        for q in self._questions(client, learner, word_id):
            client.post('/api/learning/exercise/record', json=_answer_body('s-l5o', q, q['type'] != 'collocation', **_sent()), headers=guest_headers(learner))
        for n in range(2):  # 释义不用复习，填空 2 次，搭配答错了 6 次
            self._session(client, learner, word_id, f's-l5o{n}')
        assert self._shape(self._questions(client, learner, word_id)) == ['sentence0', 'collocation1']

    def test_client_that_knows_only_one_of_them(self, anon_client, lessons):
        learner = _learner('l5half')
        for n in range(2):
            self._session(anon_client, learner, lessons['采购'], f's-l5h{n}')
        assert self._shape(self._questions(anon_client, learner, lessons['采购'], can='sentence')) == ['sentence1', 'collocation0', 'fill_word']
        assert self._shape(self._questions(anon_client, learner, lessons['采购'], can='typed')) == ['typed0', 'collocation0', 'collocation1']
        old = self._shape(self._questions(anon_client, learner, lessons['采购'], can='listen,part,order'))
        assert old == ['collocation0', 'collocation1', 'collocation2', 'fill_word'], '旧版 App'

    @pytest.mark.parametrize('lessons', [5, 6], indirect=True)
    def test_what_the_new_questions_carry(self, anon_client, lessons):
        learner = _learner('l5fields')
        for n in range(2):
            self._session(anon_client, learner, lessons['采购'], f's-l5f{n}')
        typed, sentence = self._questions(anon_client, learner, lessons['采购'])[:2]
        assert {k: typed[k] for k in ('type', 'face', 'question', 'correctAnswer', 'options', 'sentence', 'translation', 'audio', 'also', 'startWithHint')} == {
            'type': 'fill_word', 'face': 'typed', 'question': '公司派他去 ( ) 电脑。', 'correctAnswer': '采购', 'options': [], 'sentence': '公司派他去采购电脑。',
            'translation': 'Type it.', 'audio': '', 'also': ['购买', '买'], 'startWithHint': False}
        assert {k: sentence[k] for k in ('type', 'face', 'question', 'correctAnswer', 'sentence', 'translation', 'gloss')} == {
            'type': 'collocation', 'face': 'sentence', 'question': '我们每周 ( ) 一次水果。', 'correctAnswer': '采购', 'sentence': '我们每周采购一次水果。',
            'translation': 'Review 1.', 'gloss': None}
        assert sorted(sentence['options']) == sorted(['采购', '顺利', '水平', '睡觉']) and sentence['optionMeaning']['水平'] == 'level'

    @pytest.mark.parametrize('field', ['sentence', 'also'])
    def test_changed_typing_question_with_same_id(self, anon_client, imp, lessons, field):
        name = 's-l5change' + field
        learner, word_id = _learner('l5change' + field), lessons['采购']
        for n in range(2):
            self._session(anon_client, learner, word_id, name + str(n))
        old = self._session(anon_client, learner, word_id, name, kinds=[])[0]
        assert old['face'] == 'typed' and 0 < len(old['contentVersion']) <= 16
        word = self._material('采购', 'cǎigòu', 'v. to buy', 'use', typing=[('review', 0, ['购买', '买'])])
        word['typing'][0][field] = '我去采购。' if field == 'sentence' else ['购买', '买', '选购']
        self._import(imp, word)
        new = self._questions(anon_client, learner, word_id)[0]
        assert new['id'] == old['id'] and new['contentVersion'] != old['contentVersion']
        send = lambda **extra: self._record(anon_client, learner, _answer_body(name, old, True, **extra)).get_json()
        reply = send(contentVersion=old['contentVersion'])
        assert reply['recorded'] is False and reply['code'] == 'QUESTION_CHANGED'
        assert not self._sql(imp, 'SELECT id FROM exercise_record WHERE session_id = ?', name)
        assert send(contentVersion=new['contentVersion'])['isCorrect']
        assert send()['isCorrect'], '没带版本的旧轮次照旧'

    @pytest.mark.parametrize('lag', [0, 0.01])
    def test_missed_typing_starts_with_the_first_character_next_time(self, app, anon_client, lessons, lag):
        """上一次打整词第一下就打错的，这次一开始给第一个字；这一轮末尾重考对了不改变，下次打对了就不再给"""
        import app_phase as mod
        learner, word_id = _learner('l5missed'), lessons['采购']
        for n in range(2):
            self._session(anon_client, learner, word_id, f's-l5m{n}')
        typed = self._session(anon_client, learner, word_id, 's-l5m2', wrong=['typed'])[0]
        # 弱网下照打的答案排队等了 36 秒，倒推的作答时间比首答还早
        again = _answer_body('s-l5m2', typed, True, attemptId='again', **_sent(hours_ago=lag))
        assert self._record(anon_client, learner, again).get_json()['isCorrect']
        assert typed['startWithHint'] is False
        assert self._session(anon_client, learner, word_id, 's-l5m3', hintUsed=True)[0]['startWithHint'] is True
        assert self._questions(anon_client, learner, word_id)[0]['startWithHint'] is False
        with app.app_context():
            rows = mod.ExerciseRecord.query.filter_by(session_id='s-l5m3').order_by(mod.ExerciseRecord.id).all()
            assert [(r.question_type, r.face, r.hint_used) for r in rows] == [('fill_word', 'typed', True), ('collocation', 'sentence', None), ('collocation', None, None)]

    @pytest.mark.parametrize('lessons', [5, 6], indirect=True)
    def test_grading_a_typed_word(self, app, imp, lessons):
        """空格、全角不管；也说得通的词算对；含着完整的词、最多多出 2 个字的算对"""
        import app_phase as mod
        typed, fill = (self._sql(imp, f'SELECT id FROM exercise_item WHERE word_id = ? AND question_type = "fill_word" AND face IS {face}', lessons['采购'])[0][0]
                       for face in ('NOT NULL', 'NULL'))
        with app.app_context():
            grade = lambda answer, item=typed: mod.grade_exercise_answer(lessons['采购'], f'authored-{item}', answer)
            for answer in ('采购', '采\ufeff购', ' 采 购\u3000', '采购了', '去采购了', '购买', '买'):
                assert grade(answer) == ('fill_word', '采购', True), answer
            for answer in ('', '采', '采\u0085购', '购采', '采了购', '去采购东西', '购买了', '出售'):
                assert grade(answer)[2] is False, answer
            assert grade('购', fill)[2] is True and grade('采购', fill)[2] is False, '补字题照旧，只认那个字'

    def test_the_two_new_questions_do_not_change_what_a_word_needs(self, app, lessons, imp):
        import app_phase as mod
        with app.test_request_context():
            single = {w: mod.question_requirements(i) for w, i in lessons.items()}
            mod.prefetch_review_inputs('nobody', list(lessons.values()))
            assert {w: mod.question_requirements(i) for w, i in lessons.items()} == single
            assert single == {'采购': {'definition': 1, 'collocation': 2, 'fill_word': 1}, '反而': {'definition': 1, 'fill_word': 1},
                              '运费': {'definition': 1, 'collocation': 2, 'fill_word': 1}}

    # ---- 词条 ----

    def test_word_page(self, app, anon_client, imp):
        """讲解只带有的；写法一样的低级词：读音不同的自评时带拼音，读音一样的说清问的不是它；复习句不在例句里"""
        self._import(imp, self._material('喝', 'hè', 'v. to shout'), self._material('写', 'xiě', 'n. sketch', tone='written', unlike={'word': '画', 'text': 'x'}, use='Say it.'),
                     self._material('采购', 'cǎigòu', 'v. to buy'))
        page = {w: anon_client.get(f'/word/{i}').get_json() for w, i in self.IDS5.items()}
        assert page['写']['notes'] == {'tone': 'written', 'use': 'Say it.', 'unlike': {'word': '画', 'text': 'x'}}
        assert 'notes' not in page['采购'] and 'notes' not in anon_client.get(f"/word/{self.IDS['写']}").get_json()
        assert [(page[w]['ambiguousReading'], page[w]['notMeaning']) for w in ('喝', '写', '采购')] == [(True, None), (False, 'to write'), (False, None)]
        assert [e['sentence'] for e in page['采购']['examples']] == ['我学采购。'] and len(page['采购']['collocations']) == 3
        lower = anon_client.get(f"/word/{self.IDS['喝']}").get_json()
        assert (lower['ambiguousReading'], lower['notMeaning']) == (False, None) and 'known' not in lower['characters'][0]

    def test_characters_already_learned(self, app, anon_client, imp):
        """学过这个字、读音相同就跳过；标了新意思的，还要学过的那个词里释义一字不差。全部跳过的词从词页开始"""
        import app_phase as mod
        learner = _learner('l5chars')
        self._import(imp, self._material('购买', 'gòu', 'v. to purchase', new=False), self._material('采购', 'gòu', 'v. to buy', new=False),
                     self._material('购入', 'gòu', 'v. x'), self._material('网购', 'gǒu', 'v. x', new=False))
        ids = self.IDS5
        known = lambda word, who=learner: [c['known'] for c in anon_client.get(f'/word/{ids[word]}', headers=guest_headers(who)).get_json()['characters']]
        assert known('采购') == [False, False]
        _practised(learner, ids['购买'])
        assert known('采购') == [False, True] and known('网购') == [False, False], '读音不同的不算'
        assert known('购入') == [True, False], '标了新意思，释义和学过的一字不差'
        with app.app_context():
            mod.Character.query.filter_by(word_id=ids['购入'], character='购').one().definition = 'another meaning'
            mod.db.session.commit()
        assert known('购入') == [False, False] and known('采购', _learner('l5nobody')) == [False, False]
        module = lambda word: mod.study_module(learner, ids[word], 'character')
        with app.app_context():
            assert module('采购') == 'character'
        self._import(imp, self._material('购', 'gòu', 'v. x', new=False), batch='五级02')
        ids = self.IDS5
        with app.app_context():
            assert module('购') == 'word'

    # ---- 混合复习 ----

    # ---- 四级的词也有复习句 ----

    @pytest.fixture
    def level4(self, imp, tmp_path, monkeypatch):
        """导入四级的词（只有复习句，没有五级的那几样），返回 {词: 词号}；用完删掉"""
        import json
        import sqlite3
        folder = tmp_path / 'hsk4'
        folder.mkdir()
        monkeypatch.setattr(imp, 'BATCH_DIR', folder)
        made = {}

        def put(*words):
            keep = ('hanzi', 'pinyin', 'definition', 'audio', 'characters', 'collocations', 'examples', 'exercises', 'reviews')
            words = [{k: w[k] for k in keep if k in w} for w in words]
            (folder / '复习句.json').write_text(json.dumps({'batch': '复习句', 'status': imp.APPROVED, 'words': words}, ensure_ascii=False), encoding='utf-8')
            counts = imp.import_details(imp.db, level=4)
            conn = sqlite3.connect(imp.db)
            made.update({h: i for h, i in imp.hanzi_map(conn).items() if h in {w['hanzi'] for w in words}})
            conn.executemany('UPDATE word SET hsk_level = 4 WHERE id = ?', [(i,) for i in made.values()])
            conn.commit()
            conn.close()
            return counts
        put.ids = made
        yield put
        conn = sqlite3.connect(imp.db)
        ids = [(i,) for i in made.values()]
        conn.executemany('DELETE FROM exercise_record WHERE session_id IN (SELECT session_id FROM learning_session WHERE word_id = ?)', ids)
        for table in ('learning_session', 'user_progress', 'character', 'collocation', 'example', 'exercise_item'):
            conn.executemany(f'DELETE FROM {table} WHERE word_id = ?', ids)
        conn.executemany('DELETE FROM word WHERE id = ?', ids)
        conn.execute("DELETE FROM hsk4_batch_owner WHERE batch = '复习句'")
        conn.commit()
        conn.close()

    def test_level_four_import_with_review_sentences(self, imp, level4):
        """复习句排在平常的题后面；重复导不变；撤掉就删；词上不写五级的那几列；格式不对的整个退回"""
        word = self._material('采购', 'cǎigòu', 'v. to buy', collocations=2)
        bare = {k: v for k, v in word.items() if k != 'reviews'}
        items = lambda: self._sql(imp, 'SELECT id, question_type, face, source_slide FROM exercise_item WHERE word_id = ? ORDER BY source_slide', level4.ids['采购'])
        level4(bare)
        plain = items()
        assert level4(word)['items_added'] == 2
        full = items()
        assert full[:4] == plain and [row[1:] for row in full[4:]] == [('collocation', 'sentence', 101), ('collocation', 'sentence', 102)]
        assert self._sql(imp, 'SELECT notes FROM word WHERE id = ?', level4.ids['采购']) == [(None,)]
        again = level4(word)
        assert [again[k] for k in ('words_added', 'items_added', 'items_updated', 'items_removed')] == [0] * 4 and items() == full
        broken = {**word, 'reviews': [word['reviews'][0], {**word['reviews'][1], 'options': ['甲', '乙', '丙', '丁']}]}
        with pytest.raises(ValueError, match='采购.*options'):
            level4(broken)
        with pytest.raises(ValueError, match='采购.*translation'):
            level4({**word, 'reviews': [{**r, 'translation': None} for r in word['reviews']]})
        assert items() == full
        assert level4(bare)['items_removed'] == 2 and items() == plain

    def test_level_four_reviews_use_new_sentences(self, app, anon_client, level4):
        """第一次练习和没有复习句时一样；复习时一道搭配换成没见过的句子，两句轮着来，题数不变；没有搭配的考两句；
        旧版 App 照旧；做完一节照样算一次复习"""
        level4(self._material('采购', 'cǎigòu', 'v. to buy', collocations=2), self._material('反而', "fǎn'ér", 'adv. instead', collocations=0),
               {k: v for k, v in self._material('运费', 'yùnfèi', 'n. fee', collocations=2).items() if k != 'reviews'})
        buy, instead, plain = (level4.ids[w] for w in ('采购', '反而', '运费'))
        learner = _learner('l4reviews')
        first = ['definition', 'collocation0', 'collocation1', 'fill_word']
        assert self._shape(self._questions(anon_client, learner, buy)) == first
        assert self._shape(self._session(anon_client, learner, buy, 'four-0', wait=False, wrong=('definition', 'collocation', 'fill_word'))) == first
        assert self._shape(self._questions(anon_client, learner, buy, can='listen,part,order')) == first, '旧版 App'
        seen = [self._session(anon_client, learner, buy, f'four-{n}') for n in (1, 2, 3)]
        assert [self._shape(q) for q in seen] == [['definition', f'sentence{n}', f'collocation{c}', 'fill_word'] for n, c in ((0, 0), (1, 1), (0, 0))]
        asked = seen[0][1]
        assert asked['translation'] == 'Review 0.' and asked['type'] == 'collocation' and 'also' not in asked and sorted(asked['options']) == sorted(['采购', '顺利', '水平', '睡觉'])
        with app.app_context():
            import app_phase as mod
            assert mod.review_state(learner, buy)['reviews_done'] == 3
        self._session(anon_client, learner, instead, 'four-i0', wait=False, wrong=('definition', 'fill_word'))
        assert self._shape(self._session(anon_client, learner, instead, 'four-i1')) == ['definition', 'sentence0', 'sentence1', 'fill_word']
        self._session(anon_client, learner, plain, 'four-p0', wait=False, wrong=('definition', 'collocation', 'fill_word'))
        _wait_until_due(learner)
        assert self._shape(self._questions(anon_client, learner, plain)) == first, '没有复习句的词照旧'
        two = self._material('深', 'shēn', 'adj. deep', collocations=2)
        two['exercises'].append({**two['exercises'][0], 'stem': 'adj. (of color) dark'})
        level4(two)
        self._session(anon_client, learner, level4.ids['深'], 'four-d0', wait=False, wrong=('definition', 'collocation', 'fill_word'))
        meanings = [self._session(anon_client, learner, level4.ids['深'], f'four-d{n}')[0]['question'] for n in (1, 2)]
        assert len(set(meanings)) == 2, '两个意思的释义题轮着来'
        mixed = anon_client.get(f'/api/review/user/{learner}/round?words={buy},{plain}&can=part,order,{self.CAN}', headers=guest_headers(learner)).get_json()['data']
        assert [self._shape(item['questions']) for item in mixed] == [['definition', 'sentence1', 'collocation1', 'fill_word'], first]
        assert all('notes' not in item for item in mixed)

    @pytest.mark.parametrize('lessons', [5, 6], indirect=True)
    def test_a_round_with_upper_words(self, app, anon_client, lessons):
        """一轮里各级混着：五级的带讲解、两种新题照复习次数出；四级的字段和以前一样"""
        learner = _learner(f'l{self.level}round')
        for n in range(2):
            self._session(anon_client, learner, lessons['采购'], f's-l{self.level}r{n}')
        self._practise(anon_client, learner, f's-l{self.level}r-old', '顺利')
        ids = f"{lessons['采购']},{self.IDS['顺利']}"
        fetch = lambda can: anon_client.get(f'/api/review/user/{learner}/round', query_string={'words': ids, 'can': can}, headers=guest_headers(learner)).get_json()['data']
        five, four = fetch('part,order,' + self.CAN)
        assert self._shape(five['questions']) == ['typed0', 'sentence1', 'collocation0'] and five['notes'] == {}
        assert five['questions'][0]['contentVersion'] == self._questions(anon_client, learner, lessons['采购'])[0]['contentVersion']
        assert 'notes' not in four and 'level' not in five and not any('face' in q for q in four['questions'])
        assert set(five['extra']) == {'preferred', 'listen', 'meaning'}
        assert self._shape(fetch('part,order')[0]['questions']) == ['collocation0', 'collocation1', 'collocation2', 'fill_word']

    @pytest.mark.parametrize('lessons', [5, 6], indirect=True)
    def test_upper_distractors_count_the_whole_round(self, app, lessons):
        import app_phase as mod
        learner, word_id = _learner(f'l{self.level}options'), lessons['采购']
        lower = {'顺利', '水平', '生活'}
        items = [{'wordId': self.IDS[w], 'word': w, 'level': 4} for w in lower]
        items.append({'wordId': word_id, 'word': '采购', 'level': self.level})
        _practised(learner, *(item['wordId'] for item in items))
        with app.app_context():
            extra = mod.round_extras(learner, items, mod.round_materials(4))[word_id]
            assert len({o['text'] for o in extra['listen']['options']} & lower) <= 1
            assert len({o['word'] for o in extra['meaning']['options']} & lower) <= 1

    def test_meaning_question_uses_its_own_gloss(self, app, anon_client, imp):
        """看词选意思：短释义用素材的；近义词不同题，两个方向都算；干扰项可以是三、四级的词，反过来四级的题里没有五级的词"""
        import app_phase as mod
        words = [self._material(w, p, d, **more) for w, p, d, more in (
            ('采购', 'cǎigòu', 'v. to buy goods', {'near': ['买', '收购']}), ('收购', 'shōugòu', 'v. to acquire', {}),
            ('喝', 'hè', 'v. to shout', {}), ('写', 'xiě', 'n. sketch', {}))]
        self._import(imp, *words)
        with app.app_context():
            lexicon, materials = mod.upper_extras(5)
            assert materials.gloss['采购'] == 'gloss of 采购' and materials.gloss['水平'] == 'level'
            assert materials.meaning_conflicts['收购'] == {'采购'} and '采购' in materials.meaning_conflicts['买']
            assert materials.pinyin_hint == {'得': 'děi', '喝': 'hè'} and materials.as_option('写') == 'to write; gloss of 写'
            assert lexicon.by_word['喝'] is lexicon.by_id[self.IDS5['喝']] and self.IDS['喝'] not in lexicon.by_id
            for _ in range(30):
                extras = mod.standard_extras('nobody', [{'wordId': self.IDS5[w], 'word': w} for w in ('采购', '收购')], materials, True, 5)
                assert '收购' not in {o['word'] for o in extras[self.IDS5['采购']]['meaning']['options']}
                assert '采购' not in {o['word'] for o in extras[self.IDS5['收购']]['meaning']['options']}
            assert not set(mod.review_lexicon().by_id) & set(self.IDS5.values())
            assert '采购' not in mod.round_materials(4).gloss
        # 作答照素材的短释义判
        learner = _learner('l5gloss')
        anon_client.post('/api/learning/session/start', json={'sessionId': 's-l5g', 'wordId': self.IDS5['采购'], 'sessionType': 'exercise', 'moduleType': 'exercise',
                         'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(learner))
        body = {'sessionId': 's-l5g', 'questionId': f"meaning-{self.IDS5['采购']}", 'questionType': 'meaning', 'options': ['gloss of 采购', 'a', 'b', 'c'],
                'selectedAnswer': 'gloss of 采购', **_sent()}
        assert self._record(anon_client, learner, body).get_json() == {'success': True, 'recorded': True, 'isCorrect': True}

    def test_same_writing_is_not_the_same_word(self, app, imp):
        """五级的「写」和一级的「写」读音一样也是两个词：学过低级的，五级的照常推荐"""
        import app_phase as mod
        self._import(imp, self._material('写', 'xiě', 'n. sketch'))
        learner = _learner('l5twin')
        with app.app_context():
            mod.db.session.get(mod.Word, self.IDS['写']).hsk_level = 1  # 当作一级的：同一个词只在一、二级和别的级之间配对
            mod.db.session.add(mod.UserProfile(user_id=learner, hsk_level=5))
            mod.db.session.commit()
        _practised(learner, self.IDS['写'])
        with app.app_context():
            assert self.IDS5['写'] not in mod.twin_words() and mod.upcoming_new_word(learner)['wordId'] == self.IDS5['写']
            assert mod.level_progress(learner)['5'] == {'words': 1, 'studied': 0}
            mod.db.session.get(mod.Word, self.IDS['写']).hsk_level = 3
            mod.db.session.commit()

    def test_only_six_is_installed(self, anon_client, imp):
        learner = _learner('l6alone')
        self._import(imp, self._material('定位', 'dìngwèi', 'locate'), level=6)
        headers = guest_headers(learner)
        choose = lambda level: anon_client.put(f'/api/users/{learner}/hsk-level', json={'level': level}, headers=headers)
        assert choose(5).status_code == 400 and choose(6).status_code == 200
        progress = lambda top: anon_client.get(f'/api/analytics/user/{learner}/dashboard?maxLevel={top}', headers=headers).get_json()['data']['overallProgress']
        assert '5' not in progress(6)['levels'] and progress(6)['levels']['6']['words'] == 1
        assert progress(4)['hskLevel'] == 4 and progress(6)['hskLevel'] == 6
        assert '6' not in progress(5)['levels']

    def test_six_after_five(self, app, anon_client, imp):
        """学完五级才引去六级。五级版和更早的客户端既看不到六级统计，也收不到跳转。"""
        import app_phase as mod
        learner = _learner('l6next')
        headers = guest_headers(learner)
        choose = lambda n: anon_client.put(f'/api/users/{learner}/hsk-level', json={'level': n}, headers=headers)
        get = lambda path, top: anon_client.get(path, query_string={'maxLevel': top} if top else {}, headers=headers).get_json()['data']
        progress = lambda top: get(f'/api/analytics/user/{learner}/dashboard', top)['overallProgress']
        advice = lambda top: get(f'/api/adaptive/recommendation/{learner}', top)
        self._import(imp, self._material('冲', 'chōng', 'rush'))
        assert choose(5).status_code == 200 and choose(6).status_code == 400
        assert '6' not in progress(6)['levels']
        _practised(learner, self.IDS5['冲'])
        assert 'finishedLevel' not in progress(6)
        old = [progress(top) for top in (None, 4, 5)]
        self._import(imp, self._material('冲', 'chòng', 'toward'), self._material('定位', 'dìngwèi', 'locate'), level=6)
        assert [progress(top) for top in (None, 4, 5)] == old
        assert all('finishedLevel' not in advice(top) for top in (None, 4, 5))
        assert progress(6)['finishedLevel'] == advice(6)['finishedLevel'] == {'level': 5, 'words': 1, 'next': 6}
        assert progress(6)['totalWords'] == 1 and progress(6)['levels']['6'] == {'words': 2, 'studied': 0}
        assert choose(6).status_code == 200
        assert progress(6)['totalWords'] == 2 and progress(6)['hskLevel'] == 6
        assert progress(5)['hskLevel'] == 5
        assert advice(6)['word_id'] == self.IDS6['冲']
        with app.app_context():
            assert mod.get_simple_recommendation(learner, {})['word_id'] in self.IDS6.values()
            assert mod.recommendation_engine.get_fallback_recommendation(learner)['word_id'] in self.IDS6.values()
        _practised(learner, *self.IDS6.values())
        assert 'finishedLevel' not in progress(6) and advice(6)['word_id'] is None

    def test_six_distinguishes_five(self, app, anon_client, imp):
        import app_phase as mod
        learner = _learner('l6chars')
        self._import(imp, self._material('冲', 'chōng', 'rush', gloss='rush'), self._material('购买', 'gòu', 'buy'))
        six = [self._material('冲', 'chòng', 'toward', gloss='toward', near=['向'], use='Use before a noun.'),
               self._material('购', 'gòu', 'purchase', new=False), self._material('购入', 'gòu', 'buy'),
               self._material('定位', 'dìngwèi', 'locate', 'use', typing=[('review', 0, ['GPS'])])]
        six[2]['characters'][0]['definition'] = 'new meaning'
        assert self._import(imp, *six, level=6, status='待审')['words_added'] == 0
        assert self._import(imp, *six, level=6)['words_added'] == 4
        ids = self.IDS6
        again = self._import(imp, *six, level=6)
        assert self.IDS6 == ids and again['words_synced'] == 4
        assert not any(v for k, v in again.items() if k != 'words_synced')
        assert self.IDS5['冲'] != self.IDS6['冲']
        assert self._sql(imp, "SELECT batch FROM hsk4_batch_owner WHERE kind='word' AND ref_id=?", self.IDS6['冲']) == [('HSK6 六级01',)]
        _practised(learner, *self.IDS5.values())
        page = lambda i: anon_client.get(f'/word/{i}', headers=guest_headers(learner)).get_json()
        assert not page(self.IDS5['冲'])['ambiguousReading']
        assert page(self.IDS6['冲'])['ambiguousReading'] and page(self.IDS6['冲'])['notes']['use'] == 'Use before a noun.'
        assert page(self.IDS6['购'])['characters'][0]['known']
        assert not page(self.IDS6['购入'])['characters'][0]['known']
        with app.app_context():
            assert mod.study_module(learner, self.IDS6['购'], 'character') == 'word'
            assert mod.study_module(learner, self.IDS6['购入'], 'character') == 'character'
            five, six = mod.upper_extras(5), mod.upper_extras(6)
            assert five[1].gloss['冲'] == 'rush' and '定位' not in five[0].by_word
            assert six[1].gloss['冲'] == 'toward' and six[1].pinyin_hint['冲'] == 'chòng'
            assert '冲' in six[1].meaning_conflicts['向'] and mod.upper_extras(5) is five
            assert six[0].by_word['冲'] is six[0].by_id[self.IDS6['冲']] and self.IDS5['冲'] not in six[0].by_id
            assert '购买' in six[0].by_word and '水平' in six[0].by_word
            assert mod.option_meanings(['定位', '购买'], '', 6) == {'定位': 'gloss of 定位', '购买': 'gloss of 购买'}
            typed = mod.ExerciseItem.query.filter_by(word_id=self.IDS6['定位'], face='typed').one()
            assert mod.grade_exercise_answer(typed.word_id, f'authored-{typed.id}', 'ＧＰＳ')[2]
            items = [{'wordId': ids['冲'], 'word': '冲', 'level': level} for level, ids in ((5, self.IDS5), (6, self.IDS6))]
            extras = mod.round_extras(learner, items, mod.round_materials(4))
            assert [extras[item['wordId']]['meaning']['answer'] for item in items] == ['rush', 'toward']

    # ---- 旧库升级 ----

    def test_old_database_gets_the_new_columns(self, app, tmp_path, capsys):
        """旧库补上几列、原来的内容不动；补不上时 /api/stats 看得出来"""
        import sqlite3
        import app_phase as mod
        path = str(tmp_path / 'old.db')
        conn = sqlite3.connect(path)
        conn.executescript("""CREATE TABLE word (id INTEGER PRIMARY KEY, pinyin TEXT, definition TEXT);
            CREATE TABLE character (id INTEGER PRIMARY KEY, character TEXT);
            CREATE TABLE exercise_item (id INTEGER PRIMARY KEY, stem TEXT);
            INSERT INTO exercise_item VALUES (1, 'x')""")
        try:
            mod.ensure_material_columns(path)
            assert mod.MATERIAL_SCHEMA_READY
            assert conn.execute('SELECT * FROM exercise_item').fetchall() == [(1, 'x', None, None)]
            assert {'notes', 'hsk_level'} <= {row[1] for row in conn.execute('PRAGMA table_info(word)')} and 'new_sense' in {row[1] for row in conn.execute('PRAGMA table_info(character)')}
            conn.execute('DROP TABLE character')
            mod.ensure_material_columns(path)
            assert 'character' in capsys.readouterr().err
            assert app.test_client().get('/api/stats').get_json()['data']['materialSchema'] is False
        finally:
            conn.close()
            mod.ensure_material_columns()
        assert app.test_client().get('/api/stats').get_json()['data']['materialSchema'] is True
        assert {'face', 'hint_used'} <= {name for name, _ in mod.EXERCISE_RECORD_COLUMNS}


# ================================================
# 访客删除自己的数据；访客编号不进网址和日志
# ================================================

def _user_tables(conn):
    """库里所有存用户数据的表：有 user_id 或 session_id 列的。新加的表自动算进来"""
    tables = {}
    for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall():
        columns = {row[1] for row in conn.execute(f'PRAGMA table_info({name})')}
        column = 'user_id' if 'user_id' in columns else 'session_id' if 'session_id' in columns else None
        if column:
            tables[name] = column
    return tables


def _rows_of(app, user_id, sessions):
    """这个人在各表里有几行。挂在会话上的按会话号直接数：先删了会话的话，经会话表去查就查不出漏删的"""
    import sqlite3
    conn = sqlite3.connect(app.config['SQLALCHEMY_DATABASE_URI'].replace('sqlite:///', ''))
    try:
        counts = {}
        for table, column in _user_tables(conn).items():
            values = [user_id] if column == 'user_id' else sessions
            counts[table] = sum(conn.execute(f'SELECT COUNT(*) FROM {table} WHERE {column} = ?', (v,)).fetchone()[0] for v in values)
        return counts
    finally:
        conn.close()


class TestGuestDeletion:
    @pytest.fixture(autouse=True)
    def _start_and_end_clean(self, app):
        import app_phase as mod
        import user_data_isolation
        user_data_isolation._deleted_users.clear()
        yield
        user_data_isolation._deleted_users.clear()
        # 这一组在请求里套请求、开线程，连接池里会多出几个连接。留着的话，后面改表结构的测试用 PRAGMA 查，
        # 恰好轮到旧连接时看到的还是改之前的
        with app.app_context():
            mod.db.engine.dispose()

    def _study(self, app, client, user_id, headers, session_id):
        """在每张存用户数据的表里都留下记录（登录态表只有账号有）"""
        import app_phase as mod
        question = _word_questions(1)[0]
        for path, body in (
                ('/api/learning/session/start', {'sessionId': session_id, 'wordId': 1, 'sessionType': 'exercise',
                                                 'moduleType': 'exercise', 'startTime': '2026-01-01T10:00:00'}),
                ('/api/learning/exercise/record', _answer_body(session_id, question, True))):
            r = client.post(path, json=body, headers=headers)
            assert r.status_code == 200 and r.get_json()['success'], r.get_json()
        _insert_legacy_event(app, session_id)
        assert client.put(f'/api/users/{user_id}/learning-state', json={
            'wordId': 1, 'module': 'word', 'clientId': 'tab', 'seq': 1}, headers=headers).get_json()['applied'] is True
        with app.app_context():
            mod.db.session.add(mod.AdaptiveRecommendation(user_id=user_id, recommendation_type='next_word', target_word_id=1))
            mod.db.session.add(mod.ConfusableExerciseRecord(user_id=user_id, pair_id=1, is_correct=True))
            mod.db.session.add(mod.ExtraExerciseRecord(session_id=session_id, word_id=1, question_type='listen', options='[]',
                                                       selected='x', is_correct=True, is_retry=False))
            mod.db.session.commit()

    def test_guest_can_delete_everything(self, app, anon_client):
        guest, other = 'guest_' + 'd3l3t3m3d3l3t3m3', 'guest_' + 'k33pm3k33pm3k33p'
        self._study(app, anon_client, guest, guest_headers(guest), 'gone-s-del-1')
        self._study(app, anon_client, other, guest_headers(other), 'gone-s-keep-1')
        before = _rows_of(app, guest, ['gone-s-del-1'])
        assert all(n > 0 for table, n in before.items() if table != 'user_session'), f'(前提) 每张表都有记录：{before}'
        kept = _rows_of(app, other, ['gone-s-keep-1'])

        r = anon_client.post('/api/guest/delete', json={'confirm_user_id': guest}, headers=guest_headers(guest))
        assert r.status_code == 200 and r.get_json()['success'] is True, r.get_json()
        assert not any(_rows_of(app, guest, ['gone-s-del-1']).values()), _rows_of(app, guest, ['gone-s-del-1'])
        assert _rows_of(app, other, ['gone-s-keep-1']) == kept, '别人的一条不少'
        # 响应丢了再点一次：同样答成功
        again = anon_client.post('/api/guest/delete', json={'confirm_user_id': guest}, headers=guest_headers(guest))
        assert again.status_code == 200 and again.get_json()['success'] is True

    def test_account_deletion_covers_the_same_tables(self, app, client):
        name = {'username': 'delete_all_tables', 'password': 'secret123'}
        user_id = client.post('/api/auth/register', json=name).get_json()['data']['user_id']
        headers = {'X-Session-Token': client.post('/api/auth/login', json=name).get_json()['data']['session_token']}
        client.delete_cookie('session_token')
        self._study(app, client, user_id, headers, 'gone-s-del-acc')
        before = _rows_of(app, user_id, ['gone-s-del-acc'])
        assert all(before.values()), f'(前提) 每张表都有记录：{before}'
        assert client.post('/api/auth/account/delete', json={'confirm_user_id': user_id}, headers=headers).status_code == 200
        assert not any(_rows_of(app, user_id, ['gone-s-del-acc']).values())

    def test_only_the_guest_in_the_header_and_only_when_confirmed(self, app, auth_session):
        guest = 'guest_' + 'c0nf1rmc0nf1rm00'
        c = app.test_client()
        self._study(app, c, guest, guest_headers(guest), 'gone-s-conf-1')
        ok = {'confirm_user_id': guest}
        # 只带 cookie 的（别的网站用表单发来的也会带上）不算数
        c.set_cookie('guest_id', guest)
        assert c.post('/api/guest/delete', json=ok).status_code == 401
        # 登录着的不接：删账号走另一个接口
        assert c.post('/api/guest/delete', json=ok, headers={**guest_headers(guest), 'X-Session-Token': auth_session[1]}).status_code == 401
        assert c.post('/api/guest/delete', json=ok, headers=guest_headers('guest_short')).status_code == 401
        # 界面上确认的和请求头对不上（别的标签页已经换了访客）、没带确认的
        for body in ({'confirm_user_id': OTHER_GUEST}, {}, None, [guest]):
            assert c.post('/api/guest/delete', json=body, headers=guest_headers(guest)).status_code == 409, body
        assert _rows_of(app, guest, ['gone-s-conf-1'])['learning_session'] == 1

    def test_failing_half_way_deletes_nothing_and_can_be_retried(self, app, anon_client):
        import app_phase as mod
        guest = 'guest_' + 'ha1fwayha1fway00'
        self._study(app, anon_client, guest, guest_headers(guest), 'gone-s-half-1')
        before = _rows_of(app, guest, ['gone-s-half-1'])
        with app.app_context():
            # 删到最后一张表时出错
            mod.db.session.execute(mod.text("CREATE TRIGGER no_delete BEFORE DELETE ON user_profile BEGIN SELECT RAISE(ABORT, 'no'); END"))
            mod.db.session.commit()
        try:
            r = anon_client.post('/api/guest/delete', json={'confirm_user_id': guest}, headers=guest_headers(guest))
            assert r.status_code == 503 and r.get_json()['success'] is False
        finally:
            with app.app_context():
                mod.db.session.execute(mod.text('DROP TRIGGER no_delete'))
                mod.db.session.commit()
        assert _rows_of(app, guest, ['gone-s-half-1']) == before, '前面几张表也退回来了'
        assert anon_client.get(f'/api/review/user/{guest}/due', headers=guest_headers(guest)).status_code == 200, '没删成，照常能学'
        assert anon_client.post('/api/guest/delete', json={'confirm_user_id': guest}, headers=guest_headers(guest)).status_code == 200

    def test_late_requests_do_not_bring_the_guest_back(self, app, anon_client, monkeypatch):
        import app_phase as mod
        import user_data_isolation as isolation
        guest = 'guest_' + 'latelatelatelate'
        headers = guest_headers(guest)
        start = {'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise', 'startTime': '2026-01-01T10:00:00'}
        delete = lambda: app.test_client().post('/api/guest/delete', json={'confirm_user_id': guest}, headers=headers)
        assert delete().status_code == 200
        # 删完才到的
        assert anon_client.post('/api/learning/session/start', json={**start, 'sessionId': 'gone-s-late-1'}, headers=headers).status_code == 401
        assert anon_client.put(f'/api/users/{guest}/hsk-level', json={'level': 1}, headers=headers).status_code == 401
        # 两分钟以后照常：响应丢了、客户端还在用这个编号的，不能一直学不了
        monkeypatch.setattr(isolation, 'DELETED_USER_SECONDS', 0)
        assert delete().status_code == 200
        assert anon_client.put(f'/api/users/{guest}/hsk-level', json={'level': 1}, headers=headers).status_code == 200
        monkeypatch.undo()
        # 验过身份、正要写的时候删掉的：写入作废。建会话（ORM）、记学习位置（直接执行 SQL）都一样
        real = isolation.get_guest_id
        def deleted_meanwhile():
            found = real()
            if found:
                assert delete().status_code == 200
            return found
        monkeypatch.setattr(isolation, 'get_guest_id', deleted_meanwhile)
        for send in (
                lambda: anon_client.post('/api/learning/session/start', json={**start, 'sessionId': 'gone-s-late-2'}, headers=headers),
                lambda: anon_client.put(f'/api/users/{guest}/learning-state', json={
                    'wordId': 1, 'module': 'word', 'clientId': 'tab', 'seq': 1}, headers=headers)):
            isolation._deleted_users.clear()
            assert send().status_code == 500
            assert not any(_rows_of(app, guest, ['gone-s-late-2']).values()), _rows_of(app, guest, ['gone-s-late-2'])

    def test_writes_waiting_for_the_lock_are_dropped_too(self, app):
        """删除在这次写入等写锁的时候完成：拿到锁以后再核对一次。直接执行 SQL 的在提交前核对，ORM 的在 flush 以后核对"""
        import app_phase as mod
        import user_data_isolation as isolation
        guest = 'guest_' + 'wa1t1ngwa1t1ng00'
        def write(work):
            with app.test_request_context():
                mod.g.guest_user_id = guest
                try:
                    work()
                    mod.db.session.commit()
                except mod.UserDeleted:
                    mod.db.session.rollback()
                    return 'dropped'
                return 'written'
        def raw_sql():
            mod.db.session.execute(mod.text("INSERT INTO user_profile (user_id) VALUES (:u)"), {'u': guest})
            isolation.block_deleted_user(guest)
        assert write(raw_sql) == 'dropped'
        isolation.unblock_deleted_user(guest)
        deleted_while_waiting = lambda *_: isolation.block_deleted_user(guest)
        mod.db_event.listen(mod.db.session, 'before_flush', deleted_while_waiting)
        try:
            assert write(lambda: mod.db.session.add(mod.UserProfile(user_id=guest))) == 'dropped'
        finally:
            mod.db_event.remove(mod.db.session, 'before_flush', deleted_while_waiting)
        assert _rows_of(app, guest, [])['user_profile'] == 0
        isolation.unblock_deleted_user(guest)
        assert write(lambda: mod.db.session.add(mod.UserProfile(user_id=guest))) == 'written', '没删的照常写'

    def _account(self, app, name):
        """新账号：(编号, 请求头)"""
        body = {'username': name, 'password': 'secret123'}
        user_id = app.test_client().post('/api/auth/register', json=body).get_json()['data']['user_id']
        return user_id, {'X-Session-Token': app.test_client().post('/api/auth/login', json=body).get_json()['data']['session_token']}

    def _delete(self, app, user_id, headers):
        path = '/api/guest/delete' if user_id.startswith('guest_') else '/api/auth/account/delete'
        r = app.test_client().post(path, json={'confirm_user_id': user_id}, headers=headers)
        assert r.status_code == 200, r.get_json()

    def test_a_recommendation_still_being_worked_out_is_not_saved(self, app, monkeypatch):
        """推荐引擎自己开连接写库，不经过 db.session：推荐算好了、还没存的时候删掉了，也不能存进去。访客和账号都一样"""
        import app_phase as mod
        if mod.recommendation_engine is None:
            pytest.skip('没有推荐引擎（缺 numpy）')
        real = mod.recommendation_engine.save_recommendation
        guest = 'guest_' + 'rec0mmendrec0mme'
        for user_id, headers in ((guest, guest_headers(guest)), self._account(app, 'late_recommendation')):
            get = lambda: app.test_client().get('/api/adaptive/recommendation/me', headers=headers)
            assert get().get_json()['data']['recommendationId'], '(前提) 平时存得进去'
            assert _rows_of(app, user_id, [])['adaptive_recommendation'] == 1
            def deleted_meanwhile(*args):
                self._delete(app, user_id, headers)
                return real(*args)
            monkeypatch.setattr(mod.recommendation_engine, 'save_recommendation', deleted_meanwhile)
            late = get()
            assert late.status_code == 200 and late.get_json()['data']['recommendationId'] is None, late.get_json()
            monkeypatch.setattr(mod.recommendation_engine, 'save_recommendation', real)
            assert not any(_rows_of(app, user_id, []).values()), _rows_of(app, user_id, [])

    def test_late_writes_do_not_bring_a_deleted_account_back(self, app, monkeypatch):
        """账号：验过登录以后、写库以前删掉的，写入作废；正在登录的时候删掉的，不留没有主人的登录"""
        import app_phase as mod
        import auth
        import user_data_isolation as isolation
        user_id, headers = self._account(app, 'late_account')
        real = isolation.get_current_user_from_request
        def deleted_meanwhile():
            found = real()
            self._delete(app, user_id, headers)
            return found
        monkeypatch.setattr(isolation, 'get_current_user_from_request', deleted_meanwhile)
        r = app.test_client().post('/api/learning/session/start', json={
            'sessionId': 'gone-s-late-acc', 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00'}, headers=headers)
        assert r.status_code == 500
        monkeypatch.undo()
        assert not any(_rows_of(app, user_id, ['gone-s-late-acc']).values()), _rows_of(app, user_id, ['gone-s-late-acc'])

        user_id, headers = self._account(app, 'late_login')
        check = auth.check_password_hash
        def deleted_while_checking(*args):
            if not isolation.is_deleted_user(user_id):
                self._delete(app, user_id, headers)
            return check(*args)
        monkeypatch.setattr(auth, 'check_password_hash', deleted_while_checking)
        r = app.test_client().post('/api/auth/login', json={'username': 'late_login', 'password': 'secret123'})
        assert r.status_code == 401
        assert not any(_rows_of(app, user_id, []).values()), _rows_of(app, user_id, [])

    def test_signing_up_while_the_guest_is_deleted_leaves_no_empty_profile(self, app, monkeypatch):
        """注册归并也是自己开的连接：归并前访客在别的标签页删掉了数据，不能再给他留一条空档案"""
        import app_phase as mod
        guest = 'guest_' + 'mergemergemerge0'
        assert app.test_client().put('/api/users/me/hsk-level', json={'level': 2}, headers=guest_headers(guest)).status_code == 200
        real = mod.merge_guest_into_user
        def deleted_meanwhile(guest_id, user_id):
            self._delete(app, guest, guest_headers(guest))
            return real(guest_id, user_id)
        monkeypatch.setattr(mod, 'merge_guest_into_user', deleted_meanwhile)
        reg = app.test_client().post('/api/auth/register', json={'username': 'late_merge', 'password': 'secret123'},
                                     headers=guest_headers(guest)).get_json()
        assert reg['success'] and reg['data']['guest_merge'] == 'none', reg
        assert not any(_rows_of(app, guest, []).values()), _rows_of(app, guest, [])
        assert _rows_of(app, reg['data']['user_id'], [])['user_profile'] == 1

    def test_deleting_while_everything_keeps_writing_leaves_nothing(self, app):
        """几个线程不停地写（开会话、交作答、位置、等级、推荐），中间删掉：一行不剩。访客、账号各几轮"""
        import threading
        question = _word_questions(1)[0]
        for turn in range(6):
            if turn % 2:
                user_id, headers = self._account(app, f'stress_{turn}')
            else:
                user_id = f'guest_str3ss{turn}' + 'x' * 12
                headers = guest_headers(user_id)
            stop, sessions, answers = threading.Event(), [], []
            def write(worker):
                client, n = app.test_client(), 0
                while not stop.is_set():
                    n += 1
                    sid = f'gone-s-stress-{turn}-{worker}-{n}'
                    sessions.append(sid)
                    for method, path, body in (
                            ('post', '/api/learning/session/start', {'sessionId': sid, 'wordId': 1, 'sessionType': 'exercise',
                                                                     'moduleType': 'exercise', 'startTime': '2026-01-01T10:00:00'}),
                            ('post', '/api/learning/exercise/record', _answer_body(sid, question, True)),
                            ('put', '/api/users/me/learning-state', {'wordId': 1, 'module': 'word', 'clientId': f'c{worker}', 'seq': n}),
                            ('put', '/api/users/me/hsk-level', {'level': 1}),
                            ('get', '/api/adaptive/recommendation/me', None)):
                        answers.append(getattr(client, method)(path, json=body, headers=headers).status_code)
            threads = [threading.Thread(target=write, args=(k,)) for k in range(5)]
            for thread in threads:
                thread.start()
            time.sleep(0.25)
            self._delete(app, user_id, headers)
            time.sleep(0.15)
            stop.set()
            for thread in threads:
                thread.join()
            assert answers.count(200) > 5, f'(前提) 删之前真的写进去了：{answers[:20]}'
            left = _rows_of(app, user_id, sessions)
            assert not any(left.values()), (turn, left)


class TestGuestIdStaysOutOfAddressesAndLogs:
    PATHS = ('/api/review/user/{}/due', '/api/review/user/{}/round?words=1', '/api/analytics/user/{}/dashboard',
             '/api/analytics/user/{}/progress', '/api/adaptive/recommendation/{}', '/api/users/{}/learning-state',
             '/api/users/{}/sessions/recent', '/api/confusable/user/{}/statistics',
             '/api/review/user/{}/round/status?sessions=1:&since=2026-01-01T00:00:00Z')

    @pytest.mark.parametrize('path', PATHS)
    def test_me_means_whoever_is_asking(self, anon_client, auth_session, path):
        account, token = auth_session
        for user_id, headers in ((GUEST, guest_headers()), (account, {'X-Session-Token': token})):
            # 旧版 App 的网址照样能用，两种写法都通
            old, new = (anon_client.get(path.format(who), headers=headers) for who in (user_id, 'me'))
            assert old.status_code == new.status_code == 200, (old.get_json(), new.get_json())
            assert new.get_json().keys() == old.get_json().keys()
        # 凭证已经换成别人的了（另一个标签页登录了账号）：这一页说明了是替谁发的，不把那个人的给它
        stolen = anon_client.get(path.format('me'), headers={'X-Session-Token': token, 'X-User-Id': GUEST})
        assert stolen.status_code == 403 and stolen.get_json()['code'] == 'PERMISSION_DENIED'
        assert anon_client.get(path.format('me'), headers={**guest_headers(), 'X-User-Id': GUEST}).status_code == 200
        assert anon_client.get(path.format('me')).status_code == 401

    def test_answers_are_never_cached(self, app, anon_client, tmp_path, monkeypatch):
        """访客的网址都一样以后，浏览器或代理留着上一个人的响应，下一个访客就会看到。因人而异但网址里没有编号的也一样；
        发音音频的长缓存不能丢"""
        import app_phase as mod
        others = ('/word/1', '/words', '/api/learning/word/1/exercises', '/api/confusable/for-word/1', '/api/confusable/pairs', '/api/auth/validate')
        for path in [p.format('me') for p in self.PATHS] + [p.format(GUEST) for p in self.PATHS] + list(others):
            r = anon_client.get(path, headers=guest_headers())
            assert r.headers.get('Cache-Control') == 'private, no-store', (path, r.status_code, r.headers.get('Cache-Control'))
        assert anon_client.get('/api/users/me/learning-state').headers['Cache-Control'] == 'private, no-store', '出错的响应也一样'
        name = 'a' * 16 + '.mp3'
        (tmp_path / name).write_bytes(b'ID3')
        monkeypatch.setattr(mod, 'AUDIO_DIR', str(tmp_path))
        audio = anon_client.get(f'/api/audio/{name}')
        assert audio.status_code == 200 and 'max-age=31536000' in audio.headers['Cache-Control'] and 'no-store' not in audio.headers['Cache-Control']

    def test_every_user_route_understands_me(self, app):
        """新加的带 <user_id> 的接口也要列进上面，都试一遍"""
        routes = {rule.rule for rule in app.url_map.iter_rules() if '<user_id>' in rule.rule}
        tried = {path.split('?')[0].replace('{}', '<user_id>') for path in self.PATHS}
        assert routes - tried == {'/api/users/<user_id>/hsk-level'}, '（选等级只有 PUT，见下一项）'

    def test_writes_through_me_go_to_the_asker(self, anon_client):
        guest = 'guest_' + 'wr1t3m3wr1t3m300'
        headers = {**guest_headers(guest), 'X-User-Id': guest}
        assert anon_client.put('/api/users/me/hsk-level', json={'level': 2}, headers=headers).status_code == 200
        assert anon_client.put('/api/users/me/learning-state', json={'wordId': 1, 'module': 'word', 'clientId': 'c', 'seq': 1},
                               headers=headers).get_json()['applied'] is True
        assert anon_client.get(f'/api/users/{guest}/learning-state', headers=headers).get_json()['data']['wordId'] == 1
        assert anon_client.get(f'/api/analytics/user/{guest}/dashboard', headers=headers).get_json()['data']['overallProgress']['hskLevel'] == 2

    def test_round_status_takes_the_sessions_in_the_body(self, anon_client):
        guest = 'guest_' + 'b0dyb0dyb0dyb0dy'
        headers, question = guest_headers(guest), _word_questions(1)[0]
        assert anon_client.post('/api/learning/session/start', json={
            'sessionId': 'gone-s-body-1', 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00'}, headers=headers).status_code == 200
        assert anon_client.post('/api/learning/exercise/record', json=_answer_body('gone-s-body-1', question, True), headers=headers
                                ).status_code == 200
        since = '2025-12-31T00:00:00Z'
        def ask(sessions, **changed):
            return anon_client.post('/api/review/user/me/round/status', headers=headers,
                                    json={'since': since, 'sessions': sessions, **changed})
        assert ask({'1': 'gone-s-body-1', '2': ''}).get_json()['data'] == {'1': {'superseded': False}, '2': {'superseded': False}}
        assert ask({'1': 'another'}).get_json()['data'] == {'1': {'superseded': True}}, '在别的会话里答过'
        old = anon_client.get('/api/review/user/me/round/status', query_string={'since': since, 'sessions': '1:another'}, headers=headers)
        assert old.get_json() == ask({'1': 'another'}).get_json(), '和旧写法一样'
        for sessions, since in ((['1'], since), ({'1': 5}, since), ({}, 'x'), ({}, None)):
            assert ask(sessions).status_code == 400, (sessions, since)

    def test_logs_carry_a_digest_instead(self, app, anon_client, monkeypatch, capsys, caplog):
        import app_phase as mod
        from log_privacy import hide_guest_ids
        guest = 'guest_' + 'l0gl0gl0gl0gl0g0'
        assert hide_guest_ids(f'{guest}_12_1735000000_ab {OTHER_GUEST}') != hide_guest_ids(f'{OTHER_GUEST}_12_1735000000_ab {OTHER_GUEST}')
        assert hide_guest_ids('user_0123456789ab 词 3') == 'user_0123456789ab 词 3'
        # 会话编号里拼着访客编号的（旧版前端建的）、直接打用户编号的，出错时都打摘要
        session_id = f'{guest}_1_1735000000_abc'
        assert anon_client.post('/api/learning/session/start', json={
            'sessionId': session_id, 'wordId': 1, 'sessionType': 'exercise', 'moduleType': 'exercise',
            'startTime': '2026-01-01T10:00:00'}, headers=guest_headers(guest)).status_code == 200
        monkeypatch.setattr(mod, 'accumulate_exercise_into_progress', lambda *a: 1 / 0)
        monkeypatch.setattr(mod, 'recover_progress', lambda *a: None)
        assert anon_client.post('/api/learning/exercise/record', json=_answer_body(session_id, _word_questions(1)[0], True),
                                headers=guest_headers(guest)).status_code == 200
        monkeypatch.setattr(mod, 'get_word_hanzi', lambda *a: 1 / 0)
        assert anon_client.post('/api/learning/exercise/record', json={
            'sessionId': session_id, 'questionId': 'x-listen-1', 'questionType': 'listen', 'attemptId': 'a1', 'options': ['1', '2', '3', '4'],
            'selectedAnswer': '1'}, headers=guest_headers(guest)).status_code == 200
        # 没被接口接住的异常：Flask 自己记的日志带着请求网址和异常原文
        try:
            raise RuntimeError(f'params: {guest}')
        except RuntimeError:
            app.logger.exception('Exception on %s [GET]', f'/api/review/user/{guest}/due')
        logged = ''.join(capsys.readouterr()) + caplog.text
        assert '用户进度累加失败' in logged and '新题作答没存上' in logged and 'Exception on' in logged, logged
        assert guest not in logged, logged
        assert logged.count(hide_guest_ids(guest)) >= 4, logged


def test_gunicorn_logs_hide_guest_ids(tmp_path):
    """旧版 App 的网址里还有访客编号：gunicorn 的访问日志、错误日志都换成摘要。配置里用的就是这个类"""
    pytest.importorskip('gunicorn')
    import datetime as dt
    from types import SimpleNamespace
    from gunicorn.config import Config
    conf = os.path.join(os.path.dirname(__file__), '..', 'gunicorn.conf.py')
    with open(conf, encoding='utf-8') as f:
        assert "logger_class = 'log_privacy.GunicornLogger'" in f.read()
    cfg = Config()
    cfg.set('accesslog', str(tmp_path / 'access.log'))
    cfg.set('errorlog', str(tmp_path / 'error.log'))
    cfg.set('logger_class', 'log_privacy.GunicornLogger')
    log = cfg.logger_class(cfg)
    try:
        uri = f'/api/review/user/{GUEST}/round/status?sessions=1:{GUEST}_1_17_x'
        log.access(SimpleNamespace(status='200 OK', sent=5, headers=[]), SimpleNamespace(headers=[]), {
            'REQUEST_METHOD': 'GET', 'RAW_URI': uri, 'SERVER_PROTOCOL': 'HTTP/1.1', 'PATH_INFO': uri, 'QUERY_STRING': '',
            'HTTP_REFERER': f'https://x/{GUEST}', 'HTTP_USER_AGENT': 'Zici/1.0.1'}, dt.timedelta(milliseconds=5))
        log.error('Error handling request %s', uri)
    finally:
        for logger in (log.access_log, log.error_log):
            for handler in list(logger.handlers):
                handler.close()
                logger.removeHandler(handler)
    access, error = ((tmp_path / name).read_text(encoding='utf-8') for name in ('access.log', 'error.log'))
    assert 'round/status' in access and 'Zici/1.0.1' in access and '" 200 5 ' in access, access
    assert 'Error handling request' in error
    assert GUEST not in access + error and 'guest#' in access and 'guest#' in error
