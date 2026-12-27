"""三、四级换成 2025 年大纲：scripts/switch_syllabus.py 撤词、收论文词、加新词，和换完以后启动、推荐、辨析怎么走。

每条测试自己做一份小词库和小素材，不碰正式的词表。
"""
import csv
import importlib
import json
import sqlite3
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(PROJECT_ROOT), str(PROJECT_ROOT / 'scripts')]

SCHEMA = '''
CREATE TABLE word (id INTEGER PRIMARY KEY, pinyin TEXT, definition TEXT, audio TEXT, freq_rank INTEGER, freq_tier TEXT, hsk_level INTEGER);
CREATE TABLE character (id INTEGER PRIMARY KEY, character TEXT, pinyin TEXT, definition TEXT, audio TEXT, word_id INTEGER);
CREATE TABLE collocation (id INTEGER PRIMARY KEY, collocation TEXT, translation TEXT, audio TEXT, word_id INTEGER);
CREATE TABLE example (id INTEGER PRIMARY KEY, sentence TEXT, pinyin TEXT, translation TEXT, audio TEXT, word_id INTEGER);
CREATE TABLE exercise_item (id INTEGER PRIMARY KEY, word_id INTEGER, question_type TEXT, stem TEXT, options_json TEXT, correct_answer TEXT, source_deck TEXT, source_slide INTEGER, created_at TEXT,
    UNIQUE (source_deck, source_slide, question_type, stem));
CREATE TABLE confusable_pairs (id INTEGER PRIMARY KEY AUTOINCREMENT, word1_id INTEGER, word2_id INTEGER, reason TEXT, difference TEXT, examples TEXT, tips TEXT, difficulty_level INTEGER, questions TEXT, word2_level INTEGER);
CREATE TABLE confusable_exercise_records (id INTEGER PRIMARY KEY, user_id TEXT, pair_id INTEGER);
CREATE TABLE user_profile (user_id TEXT, current_word_id INTEGER, current_word TEXT, current_module TEXT, current_vks_level TEXT, current_recommendation_id INTEGER, hsk_level INTEGER);
CREATE TABLE user_progress (id INTEGER PRIMARY KEY, user_id TEXT, word_id INTEGER, first_studied TEXT);
CREATE TABLE learning_session (id INTEGER PRIMARY KEY, session_id TEXT, user_id TEXT, word_id INTEGER);
CREATE TABLE exercise_record (id INTEGER PRIMARY KEY, session_id TEXT, question_id TEXT);
CREATE TABLE learning_event (id INTEGER PRIMARY KEY, session_id TEXT);
CREATE TABLE extra_exercise_record (id INTEGER PRIMARY KEY, session_id TEXT, word_id INTEGER);
CREATE TABLE adaptive_recommendation (id INTEGER PRIMARY KEY, target_word_id INTEGER);
'''


def lesson(hanzi, definition='v. x', stems=None):
    return {'hanzi': hanzi, 'pinyin': 'x', 'definition': definition, 'audio': '',
            'characters': [{'character': c, 'pinyin': 'x', 'definition': 'x'} for c in hanzi],
            'collocations': [{'collocation': f'{hanzi} 了', 'translation': 'x'}],
            'examples': [{'sentence': f'我们{hanzi}。', 'pinyin': 'x', 'translation': 'x'}],
            'exercises': [{'question_type': 'definition', 'stem': stem, 'options': [hanzi], 'correct_answer': hanzi} for stem in stems or ['x']]}


def pair(a, b, level):
    return {'word1': a, 'word2': b, 'reason': 'r', 'difference': 'd', 'examples': 'e', 'tips': 't', 'difficulty_level': 1, 'word2_level': level, 'questions': []}


class Library:
    def __init__(self, home, monkeypatch):
        self.home, self.db = home, home / 'words.db'
        for level in (3, 4):
            (home / f'hsk{level}').mkdir()
            monkeypatch.setenv(f'HSK{level}_BATCH_DIR', str(home / f'hsk{level}'))
            monkeypatch.setenv(f'HSK{level}_TIERS', str(home / f'tiers{level}.csv'))
        # 批次目录在加载时定下来：换了环境变量要重新加载
        for name in ('import_hsk4_batches', 'parse_answer_decks', 'switch_syllabus'):
            sys.modules.pop(name, None)
        self.batches = importlib.import_module('import_hsk4_batches')
        self.decks = importlib.import_module('parse_answer_decks')
        self.script = importlib.import_module('switch_syllabus')
        with self.connect() as conn:
            conn.executescript(SCHEMA)
            self.batches.ensure_schema(conn)

    def connect(self):
        return sqlite3.connect(self.db)

    def rows(self, sql, *args):
        with self.connect() as conn:
            return conn.execute(sql, args).fetchall()

    def add(self, hanzi, level=None, owner=None, deck='第一课', stems=('x',)):
        """直接写进词库的一个旧词"""
        with self.connect() as conn:
            word_id = conn.execute("INSERT INTO word (pinyin, definition, audio, hsk_level) VALUES ('x', 'old', '', ?)", (level,)).lastrowid
            conn.executemany("INSERT INTO character (character, pinyin, definition, audio, word_id) VALUES (?, 'x', 'x', '', ?)", [(c, word_id) for c in hanzi])
            conn.execute("INSERT INTO collocation (collocation, translation, audio, word_id) VALUES ('c', 'x', '', ?)", (word_id,))
            conn.execute("INSERT INTO example (sentence, pinyin, translation, audio, word_id) VALUES (?, 'x', 'x', '', ?)", (f'旧{hanzi}。', word_id))
            for slide, stem in enumerate(stems, 1):
                conn.execute("INSERT INTO exercise_item (word_id, question_type, stem, options_json, correct_answer, source_deck, source_slide) VALUES (?, 'definition', ?, ?, ?, ?, ?)",
                             (word_id, stem, json.dumps([hanzi], ensure_ascii=False), hanzi, f'{deck} {hanzi}', slide))
            if owner:
                self.batches.claim(conn, 'word', word_id, owner)
        return word_id

    def materials(self, level, batch, words, pairs=()):
        path = self.home / f'hsk{level}' / f'{batch}.json'
        path.write_text(json.dumps({'batch': batch, 'status': '作者已审核', 'words': words, 'confusable_pairs': list(pairs)}, ensure_ascii=False), encoding='utf-8')

    def tiers(self, **levels):
        for level in (3, 4):
            with open(self.home / f'tiers{level}.csv', 'w', newline='', encoding='utf-8') as f:
                out = csv.writer(f)
                out.writerow(['rank', 'word', 'tier'])
                out.writerows([i, w, '高频'] for i, w in enumerate(levels[f'l{level}'].split(), 1))

    def words(self):
        with self.connect() as conn:
            return {hanzi: word_id for hanzi, word_id in self.batches.hanzi_map(conn).items()}


@pytest.fixture
def library(tmp_path, monkeypatch):
    yield Library(tmp_path, monkeypatch)
    for name in ('import_hsk4_batches', 'parse_answer_decks', 'switch_syllabus'):
        sys.modules.pop(name, None)


@pytest.fixture
def old(library):
    """换大纲以前：批次里的 考虑（留下）、熊猫（撤掉）、两（换了意思），论文的 发生，没有等级的搭档 想；一、二级的 想、两"""
    ids = {name: library.add(name, level, owner) for name, level, owner in (
        ('考虑', 4, '第01批'), ('熊猫', 3, 'HSK3 第01批'), ('两', None, '第53批'), ('想', None, '第01批'))}
    ids['发生'] = library.add('发生', 4, None, 'the answer of the first time of learning', ('留着的题', '撤掉的题'))
    ids['想1'] = library.add('想', 1, 'HSK12 一二级', 'HSK12')
    ids['两1'] = library.add('两', 1, 'HSK12 一二级', 'HSK12')
    with library.connect() as conn:
        for a, b, owner in ((ids['考虑'], ids['想'], '第01批'), (ids['两1'], ids['想1'], 'HSK12 辨析')):
            pair_id = conn.execute("INSERT INTO confusable_pairs (word1_id, word2_id, reason, difference, examples, tips, difficulty_level, questions, word2_level) VALUES (?, ?, 'r', 'd', 'e', 't', 1, '[]', 1)", (a, b)).lastrowid
            library.batches.claim(conn, 'pair', pair_id, owner)
            conn.execute("INSERT INTO confusable_exercise_records (user_id, pair_id) VALUES ('u', ?)", (pair_id,))
        for name in ('熊猫', '考虑', '想1'):
            conn.execute("INSERT INTO user_progress (user_id, word_id, first_studied) VALUES ('u', ?, '2026-01-01')", (ids[name],))
            conn.execute("INSERT INTO learning_session (session_id, user_id, word_id) VALUES (?, 'u', ?)", (f's-{name}', ids[name]))
            conn.execute("INSERT INTO exercise_record (session_id, question_id) VALUES (?, '1')", (f's-{name}',))
        conn.execute("INSERT INTO user_profile VALUES ('u', ?, '熊猫', 'word', 'A', 1, 3)", (ids['熊猫'],))
        conn.execute("INSERT INTO user_profile VALUES ('v', ?, '考虑', 'word', 'A', 1, 4)", (ids['考虑'],))
    library.materials(4, '第01批', [lesson('考虑')], [pair('考虑', '想', 1)])
    library.materials(3, '论文词', [lesson('发生', stems=['留着的题', '新加的题'])])
    library.materials(4, '新大纲01', [lesson('两', 'measure word: 50 grams'), lesson('线上')])
    library.tiers(l3='发生', l4='考虑 两 线上')
    return library, ids


def test_dry_run_changes_nothing(old):
    library, _ = old
    before = library.db.read_bytes()
    assert library.script.main(['--db', str(library.db)]) == 0
    assert library.db.read_bytes() == before and not (library.home / 'words.db.before-2025-syllabus').exists()


def test_switch(old, capsys):
    library, ids = old
    assert library.script.main(['--db', str(library.db), '--apply']) == 0
    said = capsys.readouterr().out
    assert '撤掉 3 个，论文原有、收进批次 1 个，新加 2 个' in said and '1 个人' in said and 'user_progress 1' in said
    words = library.words()
    assert set(words) == {'考虑', '发生', '两', '线上'}
    assert words['考虑'] == ids['考虑'] and words['发生'] == ids['发生'], '留下的词词号不变'
    assert words['两'] != ids['两'], '意思换了的是新的一行，以前的记录不算到它头上'
    assert dict(library.rows('SELECT id, hsk_level FROM word')) == {
        ids['想1']: 1, ids['两1']: 1, words['发生']: 3, words['考虑']: 4, words['两']: 4, words['线上']: 4}
    # 撤掉的词什么都不留，别的词的记录一条不少
    for table in ('character', 'collocation', 'example', 'exercise_item', 'user_progress', 'learning_session'):
        assert {w for (w,) in library.rows(f'SELECT DISTINCT word_id FROM {table}')} <= {*words.values(), ids['想1'], ids['两1']}, table
    assert library.rows('SELECT session_id FROM exercise_record ORDER BY 1') == [('s-想1',), ('s-考虑',)]
    assert library.rows("SELECT current_word_id, current_module FROM user_profile WHERE user_id = 'u'") == [(None, None)]
    assert library.rows("SELECT current_word_id, current_module FROM user_profile WHERE user_id = 'v'") == [(ids['考虑'], 'word')]
    # 搭档换成一级那一行；一、二级自己的词对不动
    pairs = library.rows('SELECT word1_id, word2_id FROM confusable_pairs ORDER BY id')
    assert pairs == [(ids['两1'], ids['想1']), (ids['考虑'], ids['想1'])]
    assert len(library.rows('SELECT * FROM confusable_exercise_records')) == 1
    # 论文词：题干没变的题号不变，撤掉的删了，新的加上
    items = library.rows('SELECT id, stem, source_deck FROM exercise_item WHERE word_id = ? ORDER BY source_slide', ids['发生'])
    assert [row[1:] for row in items] == [('留着的题', 'HSK3 论文词 发生'), ('新加的题', 'HSK3 论文词 发生')]
    assert items[0][0] in {i for (i,) in library.rows('SELECT id FROM exercise_item')} and items[0][0] < items[1][0]
    # 备份是换以前的样子；再跑一遍什么都不改，备份也不覆盖
    backup = library.home / 'words.db.before-2025-syllabus'
    with sqlite3.connect(backup) as conn:
        assert conn.execute('SELECT COUNT(*) FROM word').fetchone()[0] == 7
    dump = lambda: [library.rows(f'SELECT * FROM {t}') for t in ('word', 'example', 'exercise_item', 'confusable_pairs', 'user_progress', 'hsk4_batch_owner')]
    first, saved = dump(), backup.read_bytes()
    assert library.script.main(['--db', str(library.db), '--apply']) == 0
    assert dump() == first and backup.read_bytes() == saved
    assert '撤掉 0 个，论文原有、收进批次 0 个，新加 0 个' in capsys.readouterr().out


def test_starting_the_server_afterwards_changes_nothing(old):
    """启动时的批次导入、词频等级、课件的题：换完以后都不再改；课件里撤掉的词不算找不到，收进批次的词题不从课件来"""
    library, _ = old
    library.script.main(['--db', str(library.db), '--apply'])
    dump = lambda: [library.rows(f'SELECT * FROM {t}') for t in ('word', 'character', 'collocation', 'example', 'exercise_item', 'confusable_pairs', 'hsk4_batch_owner')]
    before = dump()
    library.batches.import_into(library.db)
    library.batches.import_into(library.db, level=3)
    library.batches.import_pairs_into(library.db)
    assert library.batches.apply_frequency_tiers(library.db) == 0
    slides = [{'deck': 'the answer of the first time of learning', 'slide': 1, 'word': word, 'items': [
        {'question_type': 'definition', 'stem': '撤掉的题', 'options': [], 'correct_answer': word}]} for word in ('发生', '熊猫')]
    counts, unmatched = library.decks.sync_database(library.db, slides)
    assert counts == (0, 0, 0) and unmatched == [] and dump() == before
    assert library.batches.unsourced_words(library.db) == []


def test_decks_still_supply_words_the_batches_do_not_own(library):
    """没换大纲、没有论文词批次的库（刚建的）：课件的题照旧导入，找不到的照旧报"""
    word_id = library.add('发生', 4)
    slides = [{'deck': 'd', 'slide': 1, 'word': word, 'items': [{'question_type': 'definition', 'stem': 's', 'options': [], 'correct_answer': word}]} for word in ('发生', '没有的')]
    counts, unmatched = library.decks.sync_database(library.db, slides)
    assert counts[0] == 1 and unmatched == ['没有的']
    assert library.rows("SELECT word_id FROM exercise_item WHERE source_deck = 'd'") == [(word_id,)]


@pytest.mark.parametrize('spoil, message', [
    (lambda lib: lib.tiers(l3='发生', l4='考虑 两'), '词频分级表和素材对不上'),
    (lambda lib: (lib.home / 'hsk3' / '论文词.json').unlink(), '不是新大纲的素材'),
])
def test_wrong_files_stop_it_before_anything_changes(old, spoil, message):
    library, _ = old
    spoil(library)
    before = library.db.read_bytes()
    with pytest.raises(SystemExit, match=message):
        library.script.main(['--db', str(library.db), '--apply'])
    assert library.db.read_bytes() == before


def test_a_failed_check_puts_everything_back(old, capsys):
    """换完核对不对（素材里有一对的搭档哪边都没有）：整个退回"""
    library, _ = old
    library.materials(4, '第01批', [lesson('考虑')], [pair('考虑', '想', 1), pair('考虑', '没有的', 1)])
    before = library.rows('SELECT * FROM word'), library.rows('SELECT * FROM user_progress')
    assert library.script.main(['--db', str(library.db), '--apply']) == 1
    assert (library.rows('SELECT * FROM word'), library.rows('SELECT * FROM user_progress')) == before
    assert '没有的' in capsys.readouterr().err


def test_beginner_partners_are_not_recommended_as_new_words(old):
    """四级词「考虑」的搭档「想」在一级：学过考虑以后，不把「想」当新词带出来；同样情况的三级搭档照旧带"""
    from adaptive_engine import AdaptiveRecommendationEngine
    library, ids = old
    library.script.main(['--db', str(library.db), '--apply'])
    engine = AdaptiveRecommendationEngine(str(library.db))
    words = library.words()
    with library.connect() as conn:
        conn.execute("UPDATE word SET pinyin = 'y' || id")  # 读音不同，不算同一个词
        assert engine.next_new_word(conn.cursor(), 'v')[0] != ids['想1']
        conn.execute("INSERT INTO user_progress (user_id, word_id, first_studied) VALUES ('v', ?, '2026-01-01')", (ids['考虑'],))
        assert engine.next_new_word(conn.cursor(), 'v')[0] in (words['两'], words['线上'])
        conn.execute('UPDATE confusable_pairs SET word2_id = ?, word2_level = 3 WHERE word1_id = ?', (words['发生'], ids['考虑']))
        assert engine.next_new_word(conn.cursor(), 'v')[0] == words['发生']
