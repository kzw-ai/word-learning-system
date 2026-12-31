#!/usr/bin/env python3
"""
易混淆词辨析 API扩展
添加到 app_phase.py 中
"""

import hashlib
import json
import re

from flask import jsonify, request
from sqlalchemy import text

from api_errors import internal_error as _internal_error
from user_data_isolation import AuthBackendUnavailable, get_current_user_from_request
from datetime import datetime

# 无 character 行的词，pinyin 列里混写了汉字，形如 '突然 tūrán'
HANZI_PREFIX = re.compile(r'^([\u4e00-\u9fff]+)\s+(.+)$')

def question_version(question):
    """一道辨析题的版本号：题干、选项、答案任何一项改了，版本号就变。作答记下它，改过的题以前的作答不再算数"""
    key = {k: question.get(k) for k in ('stem', 'options', 'correct_answer')}
    return hashlib.sha256(json.dumps(key, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:16]


def _stored_questions(raw):
    try:
        questions = json.loads(raw) if raw else []
    except ValueError:
        return []
    return [q for q in questions if isinstance(q, dict)] if isinstance(questions, list) else []


def parse_questions(raw):
    """confusable_pairs.questions（JSON）→ 辨析题列表，每题附上 version；旧数据没有这一列的值时为空列表。
    答完题显示的解释换成弯引号（见 curly_quotes），题干、选项、答案照原文：版本号和判分都按它们。
    一、二级的题另有 reading：题干填好以后的拼音行；translation：整句的英文"""
    return [{**{k: v for k, v in q.items() if k != 'pair'}, 'version': question_version(q),
             **({'explanation': curly_quotes(q['explanation'])} if 'explanation' in q else {})} for q in _stored_questions(raw)]


def pair_notes(raw):
    """跟着整对走的几样，导入时存在第一道题的 pair 里（见 scripts/import_hsk4_batches.py 的 stored_questions）：
    word1_reading、word2_reading 是这个词在这一对里的拼音、录音、释义（「过/了」的「过」读轻声），没有的照词条的；
    readings 是例句和常见错误的拼音行 {句子: 拼音行}。三、四级的词对都没有，返回空"""
    notes = next((q.get('pair') for q in _stored_questions(raw)), None)
    return notes if isinstance(notes, dict) else {}


def curly_quotes(value):
    """讲解里的直引号换成弯引号，和页面上别的文字一致（素材里中文、英文讲解都用的是键盘上的直引号）。
    双引号按行配对，一行里不成对的不动；单引号前面是空白、左括号、左双引号的是开头，其余是撇号或结尾"""
    if not isinstance(value, str) or not re.search('["\']', value):
        return value
    lines = []
    for line in value.split('\n'):
        if line.count('"') % 2 == 0:
            line = re.sub('"([^"]*)"', '“\\1”', line)
        lines.append(re.sub(r"(^|[\s(（\[“])'", '\\1‘', line).replace("'", '’'))
    return '\n'.join(lines)


CORPUS_NAME = 'HSK Dynamic Composition Corpus'
# 素材里的统计句（75 对里 74 对有），固定句式
_CORPUS_LINE = re.compile(
    r'In the HSK Dynamic Composition Corpus, learners made \d+ mistakes where (.+?) was needed; '
    r'\d+ of them \((\d+%)\) used (.+?) instead\.')
_CORPUS_REVERSE = re.compile(
    r'The other way round, of \d+ mistakes where (.+?) was needed, \d+ \((\d+%)\) used (.+?)(?: instead)?\.')


def plain_reason(reason):
    """讲「为什么会混」的第一段里那句语料库统计是论文口吻（「learners made 74 mistakes where 考虑 was needed;
    31 of them (42%) used 想 instead」），换成学习者一眼能懂的说法，比例照旧。返回 (文字, 出处)，没有统计句时出处为空"""
    if not isinstance(reason, str):
        return reason, None
    said, n = _CORPUS_LINE.subn(r'This is a common mix-up: when learners got \1 wrong in real HSK essays, they wrote \3 \2 of the time.', reason)
    said = _CORPUS_REVERSE.sub(r'The other way round, when they got \1 wrong, they wrote \3 \2 of the time.', said)
    return said, CORPUS_NAME if n else None


def examples_without_answers(examples, questions, words=()):
    """讲解里的例句去掉下面小测的答案句（填上答案就是那句，或是它的缩短版，标点不算）：不然往上一翻就是答案。
    但两个词都要留着至少一句对的（✓）：只剩错句的话，看着像这个词总是错的。全去掉就没有例句了时照原样"""
    if not isinstance(examples, str) or not questions:
        return examples
    hanzi = lambda value: re.sub(r'[^\u4e00-\u9fff]', '', value)
    answers = [hanzi(re.sub(r'\(\s*\)', str(q.get('correct_answer') or ''), str(q.get('stem') or ''))) for q in questions]

    def gives_away(line):
        # 「✓ 对句 (英文)」「✗ 错句 → 对句 (英文) 讲解」：只比对句，括号里和后面的讲解不算
        said = hanzi(re.split(r'[(（]', line.split('→')[-1])[0])
        return any(answer and (answer in said or (len(said) >= 4 and said in answer)) for answer in answers)

    lines = [line for line in examples.split('\n') if line.strip()]
    kept = {i for i, line in enumerate(lines) if not gives_away(line)}
    words = [word for word in words if word]

    def right(word):
        # 「离开」「过去」的句子不能算成「离」「过」的：先去掉包含它的那个词再找
        longer = [other for other in words if other != word and word in other]
        found = []
        for i, line in enumerate(lines):
            rest = line
            for other in longer:
                rest = rest.replace(other, ' ')
            if line.lstrip().startswith('✓') and word in rest:
                found.append(i)
        return found

    for word in words:
        if right(word) and not kept & set(right(word)):
            kept.add(right(word)[0])
    return '\n'.join(line for i, line in enumerate(lines) if i in kept) if kept else examples


def register_confusable_apis(app, db, require_authentication, check_ownership, pair_due=None, pair_unlocked=None,
                             schema_ready=None, for_beginner=None, for_upper=None):
    """注册易混淆词相关的API端点。

    schema_ready() 为假时（启动时没能补齐辨析题需要的列和唯一索引），不带出辨析，作答接口返回 503。

    pair_due(user_id, pair_id, word1_id, word2_id, questions, word2_level) 判断练习结束时要不要带出这一对的辨析
    （论文 2.2.4：两个词分别掌握到一定程度后再对比学习）；不传时只要有词对就带出。
    pair_unlocked(user_id, word1_id, word2_id, word2_level) 判断这一对的辨析解锁了没有：没解锁时辨析题作答不入库
    （直接打开辨析页也能看到题，答了不能算过关，否则真到解锁时这一对就不再带出）；不传时不检查。
    for_beginner() 说这位学习者在不在学一、二级，for_upper() 说他在学五级还是六级（都不是时为空），词对列表按它们分；不传时都按不在。
    """

    def word_display(word_id, raw_pinyin, characters=None):
        """返回 (汉字, 拼音)。word 表没有汉字列，按 character 表顺序拼出（characters 是预先查好的单字，按顺序）；
        拼不出时尝试从 pinyin 列拆出混写的汉字，都没有则汉字为 None。"""
        if characters is None:
            characters = [r[0] for r in db.session.execute(
                text("SELECT character FROM character WHERE word_id = :id ORDER BY id"),
                {'id': word_id}
            ).fetchall()]
        if characters:
            return ''.join(characters), raw_pinyin
        match = HANZI_PREFIX.match(raw_pinyin or '')
        if match:
            return match.group(1), match.group(2)
        return None, raw_pinyin

    def word_payload(word_id, raw_pinyin, definition, prefetched=None):
        """prefetched 是 prefetch_words 一次查好的 {'characters': {词: [单字]}, 'audio': {词: 地址}}，
        列表接口用它，免得每个词各查两次"""
        if prefetched is not None:
            hanzi, pinyin = word_display(word_id, raw_pinyin, prefetched['characters'].get(word_id, []))
            audio = prefetched['audio'].get(word_id)
        else:
            hanzi, pinyin = word_display(word_id, raw_pinyin)
            # 整词发音（晓晓录音）。没有时前端用手机自带的朗读，iPhone 静音时不出声
            audio = db.session.execute(text("SELECT audio FROM word WHERE id = :id"), {'id': word_id}).scalar()
        return {'id': word_id, 'hanzi': hanzi, 'pinyin': pinyin, 'definition': definition, 'audio': audio or None}

    def pair_payload(row, prefetched=None):
        """词对的一行（列的先后见下面两处查询）→ 接口返回的样子"""
        questions, notes = parse_questions(row[12]), pair_notes(row[12])
        reason, source = plain_reason(row[7])
        word1 = {**word_payload(row[1], row[3], row[5], prefetched), **notes.get('word1_reading', {})}
        word2 = {**word_payload(row[2], row[4], row[6], prefetched), **notes.get('word2_reading', {})}
        return {
            'id': row[0],
            'word1': word1,
            'word2': word2,
            'reason': curly_quotes(reason),
            'reason_source': source,
            'difference': curly_quotes(row[8]),
            'examples': curly_quotes(examples_without_answers(row[9], questions, (word1['hanzi'], word2['hanzi']))),
            'tips': curly_quotes(row[10]),
            'difficulty_level': row[11],
            'questions': questions,
            **({'readings': notes['readings']} if notes.get('readings') else {}),
        }

    def prefetch_words(word_ids):
        """一次查齐这些词的单字（按 character 表顺序）和整词发音"""
        word_ids = sorted(set(word_ids))
        prefetched = {'characters': {}, 'audio': {}}
        for start in range(0, len(word_ids), 500):  # 分批，避开 SQLite 变量个数上限
            chunk = word_ids[start:start + 500]
            names = ', '.join(f':w{i}' for i in range(len(chunk)))
            params = {f'w{i}': word_id for i, word_id in enumerate(chunk)}
            for word_id, character in db.session.execute(text(
                    f"SELECT word_id, character FROM character WHERE word_id IN ({names}) ORDER BY word_id, id"), params):
                prefetched['characters'].setdefault(word_id, []).append(character)
            for word_id, audio in db.session.execute(text(f"SELECT id, audio FROM word WHERE id IN ({names})"), params):
                prefetched['audio'][word_id] = audio
        return prefetched

    @app.route('/api/confusable/pairs', methods=['GET'])
    def get_confusable_pairs():
        """获取易混淆词对列表。一、二级和三、四级各有各的（有几对两边都有，讲法不同），只列学习者这一边的：
        初学者先看到的不能是三、四级的词。一、二级按后学的那个词学到的先后排，一共四十来对，一次都给
        （页面只取一次，按 limit 只给前 20 对的话，二级的看不到）；三、四级照旧；五级、六级各只列本级的（后学的那个词在这一级）"""
        try:
            # 一页最多 100 对（页面要 20 对）；每对要拼两个词的汉字、发音
            limit = max(1, min(request.args.get('limit', 10, type=int), 100))
            offset = max(0, request.args.get('offset', 0, type=int))
            difficulty = request.args.get('difficulty', type=int)
            beginner = bool(for_beginner and for_beginner())
            upper = None if beginner or not for_upper else for_upper()
            if beginner:
                limit = 100
            
            sql = """
                SELECT 
                    cp.id,
                    cp.word1_id,
                    cp.word2_id,
                    w1.pinyin as word1_pinyin,
                    w2.pinyin as word2_pinyin,
                    w1.definition as word1_definition,
                    w2.definition as word2_definition,
                    cp.reason,
                    cp.difference,
                    cp.examples,
                    cp.tips,
                    cp.difficulty_level,
                    cp.questions
                FROM confusable_pairs cp
                JOIN word w1 ON cp.word1_id = w1.id
                JOIN word w2 ON cp.word2_id = w2.id
                WHERE """ + ('w1.hsk_level = :upper' if upper else
                              '(COALESCE(w1.hsk_level, 0) IN (1, 2)) = :beginner AND COALESCE(w1.hsk_level, 0) < 5')
            
            if difficulty:
                sql += " AND cp.difficulty_level = :difficulty"
            
            sql += f" ORDER BY {'w1.freq_rank, w2.freq_rank' if beginner else 'cp.difficulty_level'}, cp.id LIMIT :limit OFFSET :offset"
            
            params = {'limit': limit, 'offset': offset, **({'upper': upper} if upper else {'beginner': beginner})}
            if difficulty:
                params['difficulty'] = difficulty
            
            rows = db.session.execute(text(sql), params).fetchall()
            prefetched = prefetch_words([row[1] for row in rows] + [row[2] for row in rows])
            pairs = [pair_payload(row, prefetched) for row in rows]

            return jsonify({
                'success': True,
                'pairs': pairs,
                'total': len(pairs)
            })
            
        except AuthBackendUnavailable:
            raise
        except Exception as e:
            return _internal_error('confusable/pairs', e)

    @app.route('/api/confusable/for-word/<int:word_id>', methods=['GET'])
    def get_confusable_for_word(word_id):
        """查询练习结束时要不要带出这个词的辨析环节：有易混淆词对，且这位学习者两个词都已
        掌握到一定程度、这一对还没练过关（见 pair_due）。认不出身份时不带出。"""
        try:
            rows = db.session.execute(text("""
                SELECT id, word1_id, word2_id, questions, word2_level FROM confusable_pairs
                WHERE word1_id = :word_id OR word2_id = :word_id
                ORDER BY id
            """), {'word_id': word_id}).fetchall()
            if pair_due is None:
                return jsonify({'success': True, 'pair_id': rows[0][0] if rows else None})
            viewer_id, _ = get_current_user_from_request()
            if not viewer_id or (schema_ready and not schema_ready()):
                return jsonify({'success': True, 'pair_id': None})
            # 有辨析题、还没过关的词对优先；没有题的旧词对解锁后一直到期，排在后面才不会挡住新词对
            rows = sorted(rows, key=lambda r: (not parse_questions(r[3]), r[0]))
            due = next((r[0] for r in rows if pair_due(viewer_id, r[0], r[1], r[2], parse_questions(r[3]), r[4])), None)
            # 以前做过这一对的辨析题（上次没全对才会再带出）：页面直接展开讲解
            attempted = due is not None and db.session.execute(text("""
                SELECT 1 FROM confusable_exercise_records
                WHERE user_id = :user_id AND pair_id = :pair_id AND question_index IS NOT NULL LIMIT 1
            """), {'user_id': str(viewer_id), 'pair_id': due}).first() is not None
            return jsonify({'success': True, 'pair_id': due, 'attempted': attempted})
        except AuthBackendUnavailable:
            # 认证库出错：交给统一的 503，不当成服务器内部错误
            raise
        except Exception as e:
            return _internal_error('confusable/for-word', e)

    @app.route('/api/confusable/pair/<int:pair_id>', methods=['GET'])
    def get_confusable_pair(pair_id):
        """获取单个易混淆词对的详细信息"""
        try:
            query = text("""
                SELECT 
                    cp.id,
                    cp.word1_id,
                    cp.word2_id,
                    w1.pinyin as word1_pinyin,
                    w2.pinyin as word2_pinyin,
                    w1.definition as word1_definition,
                    w2.definition as word2_definition,
                    cp.reason,
                    cp.difference,
                    cp.examples,
                    cp.tips,
                    cp.difficulty_level,
                    cp.questions
                FROM confusable_pairs cp
                JOIN word w1 ON cp.word1_id = w1.id
                JOIN word w2 ON cp.word2_id = w2.id
                WHERE cp.id = :pair_id
            """)
            
            result = db.session.execute(query, {'pair_id': pair_id}).fetchone()
            
            if not result:
                return jsonify({'success': False, 'error': '未找到该易混淆词对'}), 404
            
            return jsonify({
                'success': True,
                'pair': pair_payload(result)
            })
            
        except Exception as e:
            return _internal_error('confusable/pair', e)

    @app.route('/api/confusable/exercise/record', methods=['POST'])
    @require_authentication(reject_stale_token=True)
    def record_confusable_exercise(current_user_id=None, **kwargs):
        """记录易混淆词辨析练习。

        辨析题传 question_index（questions 里的下标）、question_version（作答时那道题的 version）、user_answer，
        由这里对照题目判分，客户端给的 is_correct 不用；题目改过或撤下了（页面过期）时返回 409 QUESTION_CHANGED。
        attempt_id 是客户端为这次作答生成的编号，重试沿用同一个，同一用户的同一编号只记一次；
        同一编号却带着不同内容时返回 409 ATTEMPT_CONFLICT。
        过关看每道题最近一次作答（见 app_phase.contrast_passed）。不带题号的旧调用照旧记录客户端的 is_correct。
        """
        try:
            if schema_ready and not schema_ready():
                return jsonify({'success': False, 'error': 'Saving answers is temporarily unavailable'}), 503
            data = request.get_json(silent=True)
            if not isinstance(data, dict):
                return jsonify({'success': False, 'error': 'JSON object expected'}), 400
            is_int = lambda v: isinstance(v, int) and not isinstance(v, bool)
            pair_id = data.get('pair_id')
            response_time = data.get('response_time')
            attempt_id = data.get('attempt_id')
            if not is_int(pair_id):
                return jsonify({'success': False, 'error': 'pair_id must be an integer'}), 400
            if response_time is not None and not (isinstance(response_time, (int, float))
                                                  and not isinstance(response_time, bool) and response_time >= 0):
                return jsonify({'success': False, 'error': 'response_time must be a non-negative number'}), 400
            if attempt_id is not None and not (isinstance(attempt_id, str) and 0 < len(attempt_id) <= 64):
                return jsonify({'success': False, 'error': 'attempt_id must be a short string'}), 400
            row = db.session.execute(text("""
                SELECT questions, word1_id, word2_id, word2_level FROM confusable_pairs WHERE id = :id
            """), {'id': pair_id}).fetchone()
            if row is None:
                return jsonify({'success': False, 'error': 'Pair not found'}), 404

            def prior_attempt(user_id, attempt):
                """这个用户用这个作答编号记过的作答；没带编号或没记过时为 None"""
                if attempt is None:
                    return None
                return db.session.execute(text("""
                    SELECT pair_id, question_index, question_version, user_answer, is_correct
                    FROM confusable_exercise_records WHERE user_id = :user_id AND attempt_id = :attempt_id
                """), {'user_id': user_id, 'attempt_id': attempt}).fetchone()

            question_index = data.get('question_index')
            user_answer = data.get('user_answer')
            version = correct_answer = None
            if question_index is not None:
                questions = parse_questions(row[0])
                if not is_int(question_index):
                    return jsonify({'success': False, 'error': 'Invalid question_index'}), 400
                question = questions[question_index] if 0 <= question_index < len(questions) else None
                if question is None or data.get('question_version') != question['version']:
                    return jsonify({'success': False, 'error': 'This question has changed. Please reload.',
                                    'code': 'QUESTION_CHANGED'}), 409
                if user_answer not in question.get('options', []):
                    return jsonify({'success': False, 'error': 'user_answer is not one of the options'}), 400
                version, correct_answer = question['version'], question.get('correct_answer')
                is_correct = user_answer == correct_answer
                # 两个词还没分别学到位（目标词学习期没复习完等）：这次作答不算数、不入库。
                # 正常流程只在解锁以后从练习结束带进辨析页；直接打开页面的可以看题和讲解，答了不记。
                # 同一个作答编号已经记过（存好了、响应却丢了，之后又不满足解锁了）：先按重试处理，
                # 不能把已经存下的作答说成「不算数」
                if (pair_unlocked is not None and not prior_attempt(current_user_id, attempt_id)
                        and not pair_unlocked(current_user_id, row[1], row[2], row[3])):
                    return jsonify({'success': False, 'code': 'CONTRAST_LOCKED', 'correct_answer': correct_answer,
                                    'is_correct': is_correct,
                                    'error': 'This check opens after you finish reviewing both words.'}), 403
            else:
                is_correct = data.get('is_correct')
                if not isinstance(is_correct, bool):
                    return jsonify({'success': False, 'error': '缺少必要参数'}), 400
                user_answer = None
                # 不带题号的旧调用也要等解锁：不然直接调接口就能在解锁前记进辨析统计（作答次数、正确率）
                if (pair_unlocked is not None and not prior_attempt(current_user_id, attempt_id)
                        and not pair_unlocked(current_user_id, row[1], row[2], row[3])):
                    return jsonify({'success': False, 'code': 'CONTRAST_LOCKED', 'is_correct': is_correct,
                                    'error': 'This check opens after you finish reviewing both words.'}), 403

            query = text("""
                INSERT OR IGNORE INTO confusable_exercise_records
                (user_id, pair_id, is_correct, response_time, question_index, question_version, user_answer, attempt_id,
                 created_at)
                VALUES (:user_id, :pair_id, :is_correct, :response_time, :question_index, :question_version,
                        :user_answer, :attempt_id, :created_at)
            """)

            result = db.session.execute(query, {
                'user_id': current_user_id,
                'pair_id': pair_id,
                'is_correct': is_correct,
                'response_time': response_time,
                'question_index': question_index,
                'question_version': version,
                'user_answer': user_answer,
                'attempt_id': attempt_id,
                # 原生 SQL 不走模型的默认值：不写的话作答时间一直是空的（与模型一样记 UTC）
                'created_at': datetime.utcnow(),
            })
            if result.rowcount == 0 and attempt_id is not None:
                # 这个作答编号已经记过：内容一致就是重试，返回当时的结果；不一致是冲突，不能报告保存成功
                prior = prior_attempt(current_user_id, attempt_id)
                db.session.rollback()
                if prior is None or tuple(prior[:4]) != (pair_id, question_index, version, user_answer):
                    return jsonify({'success': False, 'error': 'attempt_id was already used for a different answer',
                                    'code': 'ATTEMPT_CONFLICT'}), 409
                is_correct = bool(prior[4])
            else:
                db.session.commit()

            return jsonify({
                'success': True,
                'is_correct': is_correct,
                'correct_answer': correct_answer,
                'message': '练习记录已保存'
            })
            
        except Exception as e:
            db.session.rollback()
            return _internal_error('confusable/exercise/record', e)

    @app.route('/api/confusable/user/<user_id>/statistics', methods=['GET'])
    @require_authentication()
    @check_ownership()
    def get_confusable_statistics(user_id, current_user_id=None, **kwargs):
        """获取用户的易混淆词辨析统计"""
        try:
            query = text("""
                SELECT 
                    COUNT(*) as total_exercises,
                    SUM(CASE WHEN is_correct THEN 1 ELSE 0 END) as correct_count,
                    AVG(response_time) as avg_response_time
                FROM confusable_exercise_records
                WHERE user_id = :user_id
            """)
            
            result = db.session.execute(query, {'user_id': user_id}).fetchone()
            
            total = result[0] or 0
            correct = result[1] or 0
            accuracy = (correct / total * 100) if total > 0 else 0
            
            return jsonify({
                'success': True,
                'statistics': {
                    'total_exercises': total,
                    'correct_count': correct,
                    'accuracy': round(accuracy, 2),
                    'avg_response_time': round(result[2] or 0, 2)
                }
            })
            
        except Exception as e:
            return _internal_error('confusable/statistics', e)
    
    print("✅ 易混淆词辨析API已注册")

