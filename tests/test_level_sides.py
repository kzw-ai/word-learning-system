"""库里有了 HSK 3.0 一、二级的词（scripts/import_hsk12.py 导入，和三、四级的同一个词各是一行）以后：
后端启动不碰它们，三、四级的学习者看到的和没导入时一样。

一、二级的行这里直接写进库（不用导入脚本），每份库各在自己的进程里启动后端：app_phase 一个进程只能连一个库。
"""
import json
import os
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parent.parent

# 启动一次后端；给了输出文件就再把学习者看得到的接口都取一遍存进去
PROBE = r'''
import json, random, sys
import app_phase as mod
if len(sys.argv) > 1:
    from datetime import datetime, timedelta
    client, db, seen = mod.app.test_client(), mod.db, {}
    volatile = {'nextReviewAt', 'next_review_at', 'calendar', 'startedAt', 'asOf', 'recommendationId', 'dailyProgress'}

    def clean(value):
        if isinstance(value, dict):
            return {k: clean(v) for k, v in value.items() if k not in volatile}
        return [clean(v) for v in value] if isinstance(value, list) else value

    def get(url, user):
        random.seed(1)
        reply = client.get(url, headers={'X-Guest-Id': user})
        assert reply.status_code == 200, (url, reply.get_data(as_text=True))
        return clean(reply.get_json())

    with mod.app.app_context():
        words = {mod.get_word_hanzi(w.id): w.id for w in mod.Word.query.order_by(mod.Word.id)
                 if w.hsk_level not in (1, 2, 5, 6)}
        for level in (3, 4):
            for count in (0, 3, len(words)):
                user = f'guest_side{level}x{count:04d}xxxxxxxxxx'
                done = datetime.utcnow() - timedelta(days=2)
                db.session.add(mod.UserProfile(user_id=user, hsk_level=level))
                for word in sorted(words.values())[:count]:
                    session = f'{user}-{word}'
                    db.session.add(mod.LearningSession(session_id=session, user_id=user, word_id=word, session_type='exercise', module_type='exercise',
                                                       initial_level='B', start_time=done, created_at=done))
                    for kind, n in mod.question_requirements(word).items():
                        for i in range(n):
                            db.session.add(mod.ExerciseRecord(session_id=session, question_id=f'{kind}-{i}', question_type=kind, user_answer='x', correct_answer='x',
                                                              is_correct=True, question_start_time=done, created_at=done, answered_at=done))
                    db.session.add(mod.UserProgress(user_id=user, word_id=word, mastery_level=1.0, review_count=1, first_studied=done, last_studied=done,
                                                    next_review_suggested=done + timedelta(days=1)))
                db.session.commit()
                mine = ','.join(str(w) for w in sorted(words.values())[:min(count, 4)])
                for url in (f'/api/adaptive/recommendation/{user}', f'/api/review/user/{user}/due?limit=200&next=1', '/api/confusable/pairs?limit=100',
                            f'/api/review/user/{user}/round?words={mine}', f'/api/analytics/user/{user}/dashboard'):
                    seen[f'{level} {count} {url}'] = get(url, user)
                levels = seen[f'{level} {count} /api/analytics/user/{user}/dashboard']['data']['overallProgress']
                levels['levels'] = {k: levels['levels'][k] for k in ('3', '4')}
                with mod.app.test_request_context():
                    seen[f'{level} {count} fallback'] = mod.recommendation_engine.get_fallback_recommendation(user)
                    seen[f'{level} {count} simple'] = clean(mod.get_simple_recommendation(user, {}))
        for hanzi, word in words.items():
            seen[f'word {hanzi}'] = get(f'/word/{word}', user)
            questions = lambda: get(f'/api/learning/word/{word}/exercises', user)['data']['questions']
            if questions()[0]['id'].startswith('authored-'):
                seen[f'exercises {hanzi}'] = questions()
                continue
            # 没有现成题的词，干扰项由数据库随机抽：抽到过的不能有一、二级的
            made_up = {option for _ in range(40) for q in questions() for option in q['options']}
            assert made_up <= {*words}, made_up
        lexicon = mod.review_lexicon()
        seen['lexicon'] = {word: [entry.audio, sorted(entry.readings)] for word, entry in lexicon.by_word.items()}
    json.dump(seen, open(sys.argv[1], 'w'), ensure_ascii=False, default=str)
'''


def lesson(hanzi, pinyin, bare=False):
    """批次素材里的一个词。bare：没有练习题，接口现配"""
    def item(kind, stem, options, answer):
        return {'question_type': kind, 'stem': stem, 'options': options, 'correct_answer': answer}
    return {'hanzi': hanzi, 'pinyin': pinyin, 'definition': f'v. {hanzi} (batch)', 'audio': f'/api/audio/{hanzi}.mp3',
            'characters': [{'character': c, 'pinyin': 'x', 'definition': 'x'} for c in hanzi],
            'collocations': [{'collocation': f'{hanzi} 问题', 'translation': 'x'}],
            'examples': [{'sentence': f'我们{hanzi}。', 'pinyin': 'x', 'translation': 'x'}],
            'exercises': [] if bare else [item('definition', f'v. {hanzi}', [hanzi, '考虑', '讨论', '安排'][:4], hanzi),
                                          item('fill_word', f'我们{hanzi[:-1]} ( ) 。', [], hanzi[-1])]}


@pytest.fixture(scope='module')
def databases(tmp_path_factory):
    """(没有一、二级的库, 加了一、二级的库, 启动用的环境变量)"""
    home = tmp_path_factory.mktemp('sides')
    batches = {'hsk4': {'batch': '第01批', 'status': '作者已审核', 'words': [lesson('考虑', 'kǎolǜ'), lesson('讨论', 'tǎolùn'), lesson('安排', 'ānpái'), lesson('要', 'yào', bare=True)],
                        'confusable_pairs': [{'word1': '考虑', 'word2': '自己', 'reason': 'r', 'difference': 'd', 'examples': '✓ 我考虑。', 'tips': 't', 'difficulty_level': 1,
                                              'word2_level': 3, 'questions': []}]},
               'hsk3': {'batch': '第01批', 'status': '作者已审核', 'words': [lesson('自己', 'zìjǐ'), lesson('跟', 'gēn')], 'confusable_pairs': []}}
    for name, batch in batches.items():
        (home / name).mkdir()
        (home / name / '第01批.json').write_text(json.dumps(batch, ensure_ascii=False), encoding='utf-8')
    for level, words in ((4, '发生 考虑 讨论 安排'), (3, '自己 跟')):
        (home / f'tiers{level}.csv').write_text('rank,word,tier\n' + ''.join(f'{i},{w},高频\n' for i, w in enumerate(words.split(), 1)), encoding='utf-8')
    env = {'PYTHONHASHSEED': '0', 'HSK4_TIERS': str(home / 'tiers4.csv'), 'HSK3_TIERS': str(home / 'tiers3.csv'), 'HSK4_BATCH_DIR': str(home / 'hsk4'), 'HSK3_BATCH_DIR': str(home / 'hsk3'), 'HSK5_BATCH_DIR': str(home / 'none'), 'HSK6_BATCH_DIR': str(home / 'none'), 'AUDIO_MANIFEST': str(home / '论文词库.json')}
    (home / '论文词库.json').write_text(json.dumps({'words': [{'hanzi': '发生', 'audio': '/api/audio/f.mp3', 'characters': [], 'collocations': [], 'examples': []}]}), encoding='utf-8')
    plain, both = home / 'plain.db', home / 'both.db'
    start(plain, env)
    shutil.copy(plain, both)
    conn = sqlite3.connect(both)
    ids = {}
    # 三、四级也有的词（发生、考虑、要、自己）和只有一、二级才有的
    for order, (hanzi, level) in enumerate([('要', 1), ('壬水', 1), ('发生', 1), ('自己', 2), ('考虑', 2)], 1):
        word = ids[hanzi] = conn.execute("INSERT INTO word (pinyin, definition, audio, hsk_level, freq_rank) VALUES ('x', 'n. beginner', '', ?, ?)", (level, order)).lastrowid
        conn.execute("INSERT INTO hsk4_batch_owner (kind, ref_id, batch) VALUES ('word', ?, 'HSK12 一二级')", (word,))
        conn.executemany("INSERT INTO character (character, pinyin, definition, audio, word_id) VALUES (?, 'x', 'x', '', ?)", [(c, word) for c in hanzi])
        conn.execute("INSERT INTO example (sentence, pinyin, translation, audio, word_id) VALUES (?, 'x', 'x', '', ?)", (f'{hanzi}。', word))
        conn.execute("INSERT INTO collocation (collocation, translation, audio, word_id) VALUES (?, 'x', '', ?)", (f'{hanzi} 了', word))
        conn.execute("""INSERT INTO exercise_item (word_id, question_type, stem, options_json, correct_answer, source_deck, source_slide, created_at)
                        VALUES (?, 'definition', 'x', '["甲"]', ?, ?, 1, '2026-12-26')""", (word, hanzi, f'HSK12 {hanzi}'))
    pair = conn.execute("""INSERT INTO confusable_pairs (word1_id, word2_id, reason, difference, examples, tips, difficulty_level, questions, word2_level)
                           VALUES (?, ?, 'r', 'd', 'e', 't', 1, '[]', 1)""", (ids['壬水'], ids['要'])).lastrowid
    conn.execute("INSERT INTO hsk4_batch_owner (kind, ref_id, batch) VALUES ('pair', ?, 'HSK12 辨析')", (pair,))
    conn.commit()
    conn.close()
    return plain, both, env


def start(db, env, output=None):
    """启动一次后端，返回启动日志。本进程的环境变量在这里才合进来，不放进夹具：测试失败时 pytest 会把夹具原样打印出来"""
    inherited = {k: v for k, v in os.environ.items() if k not in ('ALLOW_USER_ID_PARAM', 'SEED_TEST_DATA', 'FLASK_DEBUG')}
    result = subprocess.run([sys.executable, '-c', PROBE, *([str(output)] if output else [])], cwd=PROJECT_ROOT,
                            env={**inherited, **env, 'WORDS_DB_PATH': str(db)}, capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr[-3000:]
    return result.stdout + result.stderr


def tables(db):
    conn = sqlite3.connect(db)
    try:
        return {name: conn.execute(f'SELECT * FROM {name} ORDER BY 1, 2').fetchall()
                for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").fetchall()}
    finally:
        conn.close()


def test_starting_the_server_leaves_beginner_words_alone(databases, tmp_path):
    """启动时的批次导入、词对同步、词频等级、录音清单都按汉字找词：不能写到一、二级那一行上。
    一、二级的词曾经整批被抹掉等级，还多出几十对一头是三、四级、一头是一、二级的词对"""
    _, both, env = databases
    db = tmp_path / 'words.db'
    shutil.copy(both, db)
    before = tables(db)
    for _ in range(2):
        log = start(db, env)
        after = tables(db)
        assert {name for name in before if before[name] != after[name]} == set()
        assert '找不到审核通过的批次素材' not in log, '一、二级的词不在三、四级的批次里，不是丢了素材'


@pytest.mark.parametrize('bad,good_level', [(5, 6), (6, 5)])
def test_bad_upper_material_does_not_block_other_levels(databases, tmp_path, bad, good_level):
    """先写入一个好批次再碰到坏批次。坏的那一级全部撤回，另一级启动、再启动都能用。"""
    _, both, env = databases
    db = tmp_path / 'words.db'
    shutil.copy(both, db)
    env = env.copy()
    for level, name in ((5, '五级'), (6, '六级')):
        folder = tmp_path / name
        folder.mkdir()
        env[f'HSK{level}_BATCH_DIR'] = str(folder)
        good = {**lesson('冲', 'x'), 'near': [], 'gloss': 'rush', 'reviews': [], 'typing': []}
        batch = {'batch': name + '01', 'status': '审核通过', 'words': [good]}
        (folder / '01.json').write_text(json.dumps(batch), encoding='utf-8')
        if level == bad:
            broken = {**batch, 'batch': name + '02', 'words': [{**good, 'near': 1}]}
            (folder / '02.json').write_text(json.dumps(broken), encoding='utf-8')
    log = start(db, env)
    assert ('五级' if bad == 5 else '六级') + '词批次导入失败' in log and '冲' in log and 'near' in log
    with sqlite3.connect(db) as conn:
        assert conn.execute('SELECT hsk_level FROM word WHERE hsk_level >= 5').fetchall() == [(good_level,)]
        for table in ('character', 'collocation', 'example'):
            plan = conn.execute(f'EXPLAIN QUERY PLAN SELECT * FROM {table} WHERE word_id = 1').fetchone()[3]
            assert 'SEARCH' in plan and 'word_id' in plan, plan
    before = tables(db)
    assert '找不到审核通过的批次素材' not in start(db, env)
    assert tables(db) == before


def test_other_learners_see_no_difference(databases, tmp_path):
    """三、四级学习者的推荐（含退路）、到期列表、看板、复习的一轮题、辨析列表、单词和练习，有没有一、二级、五级和六级的词都一样"""
    plain, both, env = databases
    # 五级：写法和三、四级一样的（考虑、要）和五级才有的
    words = [{**lesson(hanzi, 'x'), 'tier': 'use', 'gloss': f'to {hanzi}', 'near': ['讨论'], 'exercises': lesson(hanzi, 'x')['exercises'][:1],
              'reviews': [{'sentence': f'他{hanzi}了。', 'translation': 'x', 'options': [hanzi, '甲', '乙', '丙']}],
              'typing': [{'sentence': f'他{hanzi}了。', 'translation': 'x', 'also': [], 'from': 'review', 'index': 0}]} for hanzi in ('考虑', '要', '采购', '发生')]
    (tmp_path / 'hsk5').mkdir()
    (tmp_path / 'hsk5' / '五级01.json').write_text(json.dumps({'batch': '五级01', 'status': '审核通过', 'words': words, 'confusable_pairs': []}, ensure_ascii=False), encoding='utf-8')
    (tmp_path / 'hsk6').mkdir()
    (tmp_path / 'hsk6' / '六级01.json').write_text(json.dumps({'batch': '六级01', 'status': '审核通过', 'words': words}), encoding='utf-8')
    five = {'HSK5_BATCH_DIR': str(tmp_path / 'hsk5')}
    six = {**five, 'HSK6_BATCH_DIR': str(tmp_path / 'hsk6')}
    seen = []
    for name, source, more in (('plain', plain, {}), ('both', both, {}), ('five', both, five), ('six', both, six)):
        db, output = tmp_path / f'{name}.db', tmp_path / f'{name}.json'
        shutil.copy(source, db)
        start(db, {**env, **more}, output)
        seen.append(json.loads(output.read_text(encoding='utf-8')))
    conn = sqlite3.connect(tmp_path / 'six.db')
    assert conn.execute('SELECT hsk_level, COUNT(*) FROM word WHERE hsk_level >= 5 GROUP BY 1').fetchall() == [(5, 4), (6, 4)]
    conn.close()
    for other in seen[1:]:
        assert seen[0].keys() == other.keys()
        assert {key: (seen[0][key], other[key]) for key in seen[0] if seen[0][key] != other[key]} == {}
    assert seen[0]['lexicon'].keys() == {'发生', '考虑', '讨论', '安排', '要', '自己', '跟'}


def test_six_frequency_uses_its_own_batches(tmp_path):
    """词表的 twin 只标到四级；六级还要折算五级教过的同形词，不能混入五级试点的次数。"""
    import csv
    import runpy
    script = PROJECT_ROOT / '学习资料制作/工具/五六级/排词序.py'
    generator = runpy.run_path(str(script))
    folder = tmp_path / '2_加工结果/五六级'
    batch = folder / '批次/六级01'
    batch.mkdir(parents=True)
    (folder / '试点').mkdir()
    (folder / '试点/试一-备料.json').write_text('五级试点不应读取', encoding='utf-8')
    tools = tmp_path / '工具/五六级'
    tools.mkdir(parents=True)
    (tools / '特殊词.json').write_text('{"skip": {"6|略": "略"}}', encoding='utf-8')
    twins = set('冲划炸结扇')
    counts = {w: (0, 0) for w in [*generator['START6'], *generator['SHARE6']]}
    counts.update({'甲': (10, 0), '乙': (0, 20), '丙': (5, 10), '冲': (10, 0)})
    with (folder / '词表.csv').open('w', encoding='utf-8', newline='') as f:
        writer = csv.writer(f)
        writer.writerow(['level', 'word', 'twin'])
        writer.writerows([5, w, ''] for w in twins)
        writer.writerows([6, w, '低级' if w in generator['SHARE6'] and w not in twins else ''] for w in [*counts, '略'])
    words = [{'word': w, 'textbook_total': a, 'bcc': b} for w, (a, b) in counts.items()]
    out = tmp_path / 'six.csv'
    material = batch / '备料.json'
    material.write_text(json.dumps({'words': words}), encoding='utf-8')
    subprocess.run([sys.executable, script, '--level', '6', tmp_path, out], check=True)
    with out.open(encoding='utf-8') as f:
        ranked = [r['word'] for r in csv.DictReader(f)]
    assert set(ranked) == set(counts) and ranked[:10] == [*generator['START6'], '甲', '丙', '乙', '冲']
    material.write_text(json.dumps({'words': words[:-1]}), encoding='utf-8')
    with pytest.raises(SystemExit, match='词表和备料对不上'):
        generator['main'](tmp_path, out, 6)
