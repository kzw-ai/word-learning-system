"""仓库里带的样例（data/sample_materials/）和安装脚本 scripts/import_sample_materials.py。

安装都在仓库的临时副本里跑：正式素材和词库在仓库目录里，测试不能碰。
"""
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SAMPLE = PROJECT_ROOT / 'data' / 'sample_materials'
CONTENT = ('word', 'character', 'collocation', 'example', 'exercise_item', 'confusable_pairs', 'hsk4_batch_owner')


def read(name):
    return json.loads((SAMPLE / name).read_text(encoding='utf-8'))


BATCHES = {'hsk1-2.json': (1, 2), 'hsk3.json': (3,), 'hsk4.json': (4,)}


def test_sample_has_what_the_pages_need():
    pinyin, questions = read('collocation_pinyin.json')['collocations'], read('word_questions.json')['words']
    names = {name: [w['hanzi'] for w in read(name)['words']] for name in BATCHES}
    assert sum(map(len, names.values())) == 100
    assert set(questions) == set(names['hsk1-2.json']), '一、二级每个词都要有字形题的出法'
    assert {'write', 'part'} <= {q['glyph']['mode'] for q in questions.values()} and any('order' in q for q in questions.values())
    for name, levels in BATCHES.items():
        words = read(name)['words']
        assert len(set(names[name])) == len(words) and {w['hsk_level'] for w in words} == set(levels)
        for w in words:
            assert ''.join(c['character'] for c in w['characters']) == w['hanzi'] and w['examples'], w['hanzi']
            assert all(re.sub(r'（[^）]*）|\s+', '', c['collocation']) in pinyin for c in w['collocations']), w['hanzi']
            assert {q['question_type'] for q in w['exercises']} >= ({'definition', 'collocation', 'fill_word'} if w['collocations'] else {'definition', 'fill_word'}), w['hanzi']
            assert all(not q['options'] or q['correct_answer'] in q['options'] for q in w['exercises']), w['hanzi']
        for p in read(name)['confusable_pairs']:
            assert p['word1'] in names[name] and p['questions'], p['word1']
            near = names['hsk1-2.json'] if p['word2_level'] in (1, 2) else names['hsk3.json'] + names['hsk4.json']
            assert p['word2'] in near, f'{p["word1"]} / {p["word2"]}'


def test_sample_carries_no_recordings_or_sources():
    """录音没有提交，带着地址只会先报一次 404；来源（book、source、corpus）是制作时用的"""
    def keys(node):
        if isinstance(node, dict):
            yield from node
            for value in node.values():
                yield from keys(value)
        elif isinstance(node, list):
            for value in node:
                yield from keys(value)
    for path in SAMPLE.glob('*.json'):
        assert not {'audio', 'book', 'source', 'corpus'} & set(keys(json.loads(path.read_text(encoding='utf-8')))), path.name


@pytest.fixture
def copy(tmp_path):
    """刚下载下来的仓库：没有词库，没有正式素材"""
    home = tmp_path / 'repo'
    home.mkdir()
    for path in PROJECT_ROOT.glob('*.py'):
        shutil.copy(path, home)
    shutil.copytree(PROJECT_ROOT / 'scripts', home / 'scripts', ignore=shutil.ignore_patterns('__pycache__'))
    shutil.copytree(PROJECT_ROOT / 'data', home / 'data', ignore=shutil.ignore_patterns('learning_materials', 'review_rounds_off'))
    return home


def run(home, *args, **extra):
    dropped = ('WORDS_DB_PATH', 'SEED_TEST_DATA', 'FLASK_DEBUG', 'HSK3_BATCH_DIR', 'HSK4_BATCH_DIR', 'HSK5_BATCH_DIR', 'HSK6_BATCH_DIR', 'HSK3_TIERS', 'HSK4_TIERS', 'HSK5_TIERS', 'HSK6_TIERS', 'AUDIO_MANIFEST')
    env = {**{k: v for k, v in os.environ.items() if k not in dropped}, 'PYTHONDONTWRITEBYTECODE': '1', 'ALLOW_USER_ID_PARAM': '1', **extra}
    return subprocess.run([sys.executable, *args], cwd=home, env=env, capture_output=True, text=True, timeout=120)


def install(home, **extra):
    return run(home, 'scripts/import_sample_materials.py', **extra)


def add_word(db, hanzi, owner=None):
    conn = sqlite3.connect(db)
    word = conn.execute("INSERT INTO word (pinyin, definition) VALUES ('x', 'x')").lastrowid
    conn.executemany("INSERT INTO character (character, pinyin, definition, audio, word_id) VALUES (?, 'x', 'x', '', ?)", [(c, word) for c in hanzi])
    if owner:
        conn.execute("INSERT INTO hsk4_batch_owner (kind, ref_id, batch) VALUES ('word', ?, ?)", (word, owner))
    conn.commit()
    conn.close()


def content(home, name='words_extended.db'):
    conn = sqlite3.connect(home / name)
    try:
        return {table: conn.execute(f'SELECT * FROM {table} ORDER BY 1, 2').fetchall() for table in CONTENT}
    finally:
        conn.close()


def files(home):
    return {str(p.relative_to(home)): p.read_bytes() for p in (home / 'data').rglob('*') if p.is_file()}


PROBE = '''
import json, app_phase
client = app_phase.app.test_client()
get = lambda url: client.get(url).get_json()
out = {'words': {}, 'missing': []}
with app_phase.app.app_context():
    rows = [(w.id, w.hsk_level) for w in app_phase.Word.query.all()]
for word_id, level in rows:
    word, questions = get(f'/word/{word_id}'), get(f'/api/learning/word/{word_id}/exercises?limit=10')['data']['questions']
    out['words'][word['hanzi']] = level
    if not (all(c['pinyin'] for c in word['collocations']) and word['examples'] and questions):
        out['missing'].append(word['hanzi'])
print('PROBE' + json.dumps(out))
'''


def test_install_from_a_fresh_copy(copy):
    result = install(copy)
    assert result.returncode == 0, result.stderr
    assert 'Ready: 100 sample words (HSK 1: 33, HSK 2: 22, HSK 3: 21, HSK 4: 24) and 13 pairs' in result.stdout
    before = content(copy)
    assert len(before['word']) == 100 and len(before['confusable_pairs']) == 13
    assert {row[-2] for row in before['word']} == {1, 2, 3, 4}, '每个词都有级别，示范词不留下'
    # 再装一遍、启动后端，都不再改
    assert install(copy).returncode == 0 and content(copy) == before
    started = run(copy, '-c', PROBE)
    assert started.returncode == 0, started.stderr
    log, _, probe = (started.stdout + '\n' + started.stderr).partition('PROBE')
    assert content(copy) == before
    assert '⚠️' not in log + started.stderr and '❌' not in log + started.stderr, log + started.stderr
    seen = json.loads(probe.splitlines()[0])
    assert len(seen['words']) == 100 and seen['missing'] == []


def test_install_replaces_the_demo_word(copy):
    """先启动过后端、库里只有示范词的：装样例时拿掉"""
    assert run(copy, '-c', 'import app_phase').returncode == 0
    assert len(content(copy)['word']) == 1 and len(content(copy)['exercise_item']) == 4
    assert install(copy).returncode == 0
    after = content(copy)
    assert len(after['word']) == 100
    words = {row[0] for row in after['word']}
    assert {row[1] for row in after['exercise_item']} == words and {row[-1] for row in after['example']} == words


def test_install_keeps_a_demo_word_someone_studied(copy):
    assert run(copy, '-c', 'import app_phase').returncode == 0
    conn = sqlite3.connect(copy / 'words_extended.db')
    conn.execute("INSERT INTO user_progress (user_id, word_id) SELECT 'me', id FROM word")
    conn.commit()
    conn.close()
    result = install(copy)
    assert result.returncode == 0, result.stderr
    assert len(content(copy)['word']) == 101
    assert install(copy).returncode == 0, '再装一遍也不当成别的词'


@pytest.mark.parametrize('place', ['hsk3/第01批.json', 'hsk4/样例.json', 'hsk12/素材.json', '搭配拼音.json'])
def test_install_never_touches_full_materials(copy, place):
    path = copy / 'data' / 'learning_materials' / place
    path.parent.mkdir(parents=True)
    path.write_text('{}', encoding='utf-8')
    before = files(copy)
    result = install(copy)
    assert result.returncode == 1 and 'already has other materials' in result.stderr
    assert files(copy) == before and not (copy / 'words_extended.db').exists()


@pytest.mark.parametrize('owner', [None, '第01批', 'HSK12 一二级'])
def test_install_never_mixes_into_another_word_list(copy, owner):
    assert install(copy).returncode == 0
    add_word(copy / 'words_extended.db', '壬', owner)
    before, kept = content(copy), files(copy)
    result = install(copy)
    assert result.returncode == 1 and '1 word(s) that are not in the sample (壬)' in result.stderr
    assert content(copy) == before and files(copy) == kept


def test_install_refuses_a_word_list_from_an_old_version(copy):
    """2.1 版以前建的库没有练习题表、归属表：一样要认出里面的词，而且一个字节都不动"""
    db = copy / 'words_extended.db'
    conn = sqlite3.connect(db)
    conn.executescript("""CREATE TABLE word (id INTEGER PRIMARY KEY, pinyin TEXT, definition TEXT);
        CREATE TABLE character (id INTEGER PRIMARY KEY, character TEXT, pinyin TEXT, definition TEXT, audio TEXT, word_id INTEGER);""")
    conn.close()
    add_word(db, '气候')
    before, kept = db.read_bytes(), files(copy)
    result = install(copy)
    assert result.returncode == 1 and '气候' in result.stderr
    assert db.read_bytes() == before and files(copy) == kept


def test_install_ignores_files_the_file_manager_leaves(copy):
    assert install(copy).returncode == 0
    for name in ('hsk3/.DS_Store', 'hsk4/Thumbs.db'):
        (copy / 'data' / 'learning_materials' / name).write_bytes(b'x')
    assert install(copy).returncode == 0


def test_a_later_sample_can_drop_words(copy):
    """样例以后撤掉了词和词对：装过旧样例的再装，照样同步别的词，撤掉的留着"""
    assert install(copy).returncode == 0
    path = copy / 'data' / 'sample_materials' / 'hsk3.json'
    sample = json.loads(path.read_text(encoding='utf-8'))
    dropped = sample['words'].pop(0)['hanzi']
    sample['confusable_pairs'] = []
    sample['words'][0]['definition'] = 'n. changed'
    path.write_text(json.dumps(sample, ensure_ascii=False), encoding='utf-8')
    result = install(copy)
    assert result.returncode == 0, f'{dropped}：{result.stderr}'
    after = content(copy)
    assert len(after['word']) == 100 and [row for row in after['word'] if 'n. changed' in row]


def test_install_says_so_when_something_is_missing(copy):
    """词对里的词不在样例里，词对就连不上：不能说装好了"""
    path = copy / 'data' / 'sample_materials' / 'hsk1-2.json'
    sample = json.loads(path.read_text(encoding='utf-8'))
    sample['words'] = [w for w in sample['words'] if w['hanzi'] != '和']
    path.write_text(json.dumps(sample, ensure_ascii=False), encoding='utf-8')
    result = install(copy)
    assert result.returncode == 1 and 'incomplete: 99 of 99 words, 12 of 13 pairs' in result.stderr


def test_install_into_the_database_the_backend_uses(copy):
    """WORDS_DB_PATH 指到别处：装到那里，默认位置不多出一个库"""
    result = install(copy, WORDS_DB_PATH=str(copy / 'elsewhere.db'))
    assert result.returncode == 0, result.stderr
    assert len(content(copy, 'elsewhere.db')['word']) == 100 and not (copy / 'words_extended.db').exists()
