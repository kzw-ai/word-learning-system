"""scripts/check_review_round.py：换了复习题的素材或词库以后跑的核对。库里有了一、二级的词照样能查三、四级，一、二级另查一份"""
import os
import subprocess
import sys
from pathlib import Path

import pytest

from tests.test_level_sides import databases  # noqa: F401  # 夹具：没有一、二级的库、加了一、二级的库

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / 'scripts'))
import check_review_round  # noqa: E402  # pyrefly: ignore


@pytest.mark.parametrize('beginner', [False, True])
def test_runs_with_and_without_beginner_words(databases, beginner):  # noqa: F811
    """两边都有的词（要、自己）曾经让它报 KeyError 退出"""
    db = databases[beginner]
    result = subprocess.run([sys.executable, 'scripts/check_review_round.py', str(db), '--times', '1'], cwd=PROJECT_ROOT, capture_output=True, text=True,
                            env={k: v for k, v in os.environ.items() if k not in ('WORDS_DB_PATH', 'ALLOW_USER_ID_PARAM')}, timeout=120)
    assert 'Traceback' not in result.stderr, result.stderr[-2000:]
    problems = [line for line in result.stdout.split('违反规则：')[1].splitlines()[1:] if not line.startswith('⚠️')]
    assert all('一、二级' in line or 'beginner_questions.json' in line for line in problems), problems
    assert '词 7 个' in result.stdout, '只数三、四级和论文词库的'
    if beginner:
        assert result.returncode == 1 and '词库里没有' in result.stdout, '假库里只有几个一、二级的词：例外清单里写的大多不在，要说出来'
    else:
        assert result.returncode == 0 and '库里没有一、二级的词' in result.stdout


@pytest.mark.parametrize('level,label', [(5, '五级'), (6, '六级')])
def test_upper_words_are_checked_with_their_own_material(databases, tmp_path, level, label):  # noqa: F811
    """五级的词另查一份：三、四级那份的词数不变；没有短释义的要说出来"""
    import json
    import shutil
    import sqlite3
    db = tmp_path / 'words.db'
    shutil.copy(databases[0], db)
    conn = sqlite3.connect(db)
    for i, (hanzi, notes) in enumerate({'采购': {'gloss': 'to purchase', 'near': ['讨论']}, '运费': {}}.items()):
        word = conn.execute("INSERT INTO word (pinyin, definition, audio, hsk_level, notes) VALUES (?, 'v. x', '/api/audio/x.mp3', ?, ?)", ('abcd'[i], level, json.dumps(notes))).lastrowid
        conn.execute("INSERT INTO hsk4_batch_owner (kind, ref_id, batch) VALUES ('word', ?, ?)", (word, f'HSK{level} {label}01'))
        conn.executemany("INSERT INTO character (character, pinyin, definition, audio, word_id) VALUES (?, 'x', 'x', '', ?)", [(c, word) for c in hanzi])
        conn.execute("INSERT INTO exercise_item (word_id, question_type, stem, options_json, correct_answer, source_deck, source_slide) VALUES (?, 'definition', 'x', '[]', ?, ?, 1)", (word, hanzi, hanzi))
    conn.commit()
    conn.close()
    result = subprocess.run([sys.executable, 'scripts/check_review_round.py', str(db), '--times', '1'], cwd=PROJECT_ROOT, capture_output=True, text=True,
                            env={k: v for k, v in os.environ.items() if k not in ('WORDS_DB_PATH', 'ALLOW_USER_ID_PARAM')}, timeout=120)
    assert 'Traceback' not in result.stderr, result.stderr[-2000:]
    assert '词 7 个' in result.stdout and f'{label}：词 2 个' in result.stdout
    problems = result.stdout.split('违反规则：')[1].splitlines()[1:]
    assert result.returncode == 1 and [line for line in problems if '⚠️' not in line] == [f'  {label} 运费：没有短释义（1 次）'], problems


class TestBeginnerRules:
    """选项规则另写了一份，每条都要真的挡得住"""
    WORDS = {'吧': ('ba', 'part. x', 'a1', 1), '八': ('bā', 'num. eight', 'a2', 1), '爸': ('bà', 'n. dad', 'a3', 1), '水': ('shuǐ', 'n. water', 'a4', 1),
             '书': ('shū', 'n. book', 'a5', 1), '茶': ('chá', 'n. tea', 'a6', 1), '巴': ('bā', 'x', 'a7', 1), '难': ('nán', 'adj. hard', 'a8', 2), '老师': ('lǎoshī', 'n. teacher', 'a9', 1)}
    DATA = {'noMeaning': ['吧'], 'meaningConflicts': [['水', '茶']], 'listenConflicts': [['吧', '八']]}

    def rules(self, **changes):
        return check_review_round.BeginnerRules({**self.DATA, **changes}, self.WORDS, {frozenset(('书', '茶'))})

    def listen(self, *words, **changes):
        return {'type': 'listen', 'answer': words[0], 'audio': self.WORDS[words[0]][2],
                'options': [{'text': w, 'audio': self.WORDS[w][2], 'pinyin': self.WORDS[w][0], **changes} for w in words]}

    def meaning(self, *words, **texts):
        return {'type': 'meaning', 'options': [{'word': w, 'text': texts.get(w, f'to {w}')} for w in words]}

    def test_good_questions_pass(self):
        assert self.rules().unknown == []
        assert self.rules().check('八', self.listen('八', '爸', '水', '茶')) == []
        assert self.rules().check('水', self.meaning('水', '八', '爸', '书')) == []

    @pytest.mark.parametrize('words, changes, problem', [
        (('八', '吧', '水', '书'), {}, '不能同题'), (('八', '巴', '水', '书'), {}, '同音'), (('水', '八', '爸', '书'), {}, '两个干扰项只差声调'),
        (('八', '难', '水', '书'), {}, '级别比答案高'), (('八', '老师', '水', '书'), {}, '字数不同'), (('八', '水', '书', '书'), {}, '四个不同的'),
        (('八', '爸', '水', '书'), {'pinyin': None}, '拼音不是词库自己的')])
    def test_bad_listening_options(self, words, changes, problem):
        assert any(problem in found for found in self.rules().check(words[0], self.listen(*words, **changes)))

    @pytest.mark.parametrize('words, texts, problem', [
        (('水', '茶', '八', '爸'), {}, '不能同题'), (('书', '茶', '八', '爸'), {}, '不能同题'), (('水', '吧', '八', '爸'), {}, '不该考意思'),
        (('水', '书', '八', '爸'), {'水': 'x; to read', '书': 'read'}, '有相同的意思')])
    def test_bad_meaning_options(self, words, texts, problem):
        assert any(problem in found for found in self.rules().check(words[0], self.meaning(*words, **texts)))

    def test_words_that_are_not_in_the_list(self):
        assert self.rules(noMeaning=['吗'], listenConflicts=[['叫', '教']]).unknown == ['叫', '吗', '教']


@pytest.mark.parametrize('changes, problem', [
    ({}, None), ({'tilePinyin': None}, '不是一一对应'), ({'tilePinyin': ['tā de shū', 'zài']}, '不是一一对应'), ({'tilePinyin': ['tā de shū', 'zài', '']}, '不是一一对应'),
    ({'tilePinyin': ['tā de shū', 'zài', 'zhèli']}, '拼音行不一样'), ({'target': None}, '没有要考的词'), ({'target': 1}, '没有要考的词'), ({'target': 3}, '没有要考的词')])
def test_tile_pinyin(changes, problem):
    order = {'tiles': ['他的书', '在', '这儿。'], 'tilePinyin': ['tā de shū', 'zài', 'zhèr'], 'target': 0, **changes}
    found = check_review_round.check_order('书', order, '他/tā 的/de 书/shū 在/zài 这儿/zhèr 。')
    assert found == [] if problem is None else problem in ''.join(found)
