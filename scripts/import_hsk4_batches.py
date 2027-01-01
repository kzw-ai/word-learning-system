#!/usr/bin/env python3
"""导入按论文 5.3 节流程批量制作的三、四级词学习资料（学习资料制作/ 第 7 步的产出）。
三级用 --level 3，素材在 data/learning_materials/hsk3/；三级批次和四级批次同名
（都从「第01批」起），归属表里记作「HSK3 第01批」，练习题来源记作「HSK3 <批> <词>」，四级照旧。

2026-12-27 起三、四级的词照 2025 年的新大纲（素材由 学习资料制作/工具/三四级补词/并入.py 合成）。以前按 2012 年大纲做的批次留在原来的
目录里，级别变了的词没有搬家：hsk3/ 里也有现在是四级的词。每个词在哪一级只看 data/hsk3_frequency_tiers.csv、hsk4_frequency_tiers.csv。
词库第一次换成新大纲要跑 scripts/switch_syllabus.py：导入只加词、改词，不删词。

五、六级（--level 5 或 6）的素材在 data/learning_materials/hsk5/、hsk6/，由 学习资料制作/工具/五六级/合成.py 合成，status 是「审核通过」的才导入，归属记作
「HSK5 五级01」「HSK6 六级01」。写法和低级词一样的（喂：一级是接电话，五级是喂饭）也各是一行，见 hanzi_map。比三、四级多存的见 upper_exercises、upper_notes。

素材文件放在 data/learning_materials/hsk4/<批>.json，格式见 学习资料制作/制作流程.md 第 7 步。
这个目录不提交到仓库（素材里有教材例句，仓库是公开的），部署时单独复制到服务器的同一位置。

只导入 status 为「作者已审核」的批次；应用启动时自动同步，重复运行是幂等的。
批次插入的词和易混淆词对记在 hsk4_batch_owner 表里（归属），之后按归属同步：
- 词库里还没有的词：插入词、字、搭配、例句和练习题（来源记为「HSK4 <批> <词>」），记下归属。
- 归属这个批次的词：与素材同步——拼音、释义更新；字、搭配、例句有变化时整组替换；
  练习题按 (来源, 序号, 题型, 题干) 更新、新增、删除已撤下的。重新审核后的修改因此能生效。
- 词库里已有、但不归属这个批次的词：整个跳过，不往旧词里混入新内容。
- 易混淆词对：还没有就插入并记下归属；归属这个批次的按素材同步全部内容；
  不归属任何批次的旧词对，讲解保持原样，只补辨析题（连同易混淆词等级）：还没有题时补上并记下「题目归属」（kind = pair_questions），
  之后由这个批次继续同步这些题（修改、撤下都能生效）。
"""

from __future__ import annotations

import csv
import json
import os
import re
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
# HSK4_BATCH_DIR 可覆盖（测试指向空目录，免得导入真实的审核批次）
BATCH_DIR = Path(os.environ.get('HSK4_BATCH_DIR') or PROJECT_ROOT / 'data' / 'learning_materials' / 'hsk4')
HSK3_BATCH_DIR = Path(os.environ.get('HSK3_BATCH_DIR') or PROJECT_ROOT / 'data' / 'learning_materials' / 'hsk3')
HSK5_BATCH_DIR = Path(os.environ.get('HSK5_BATCH_DIR') or PROJECT_ROOT / 'data' / 'learning_materials' / 'hsk5')
HSK6_BATCH_DIR = Path(os.environ.get('HSK6_BATCH_DIR') or PROJECT_ROOT / 'data' / 'learning_materials' / 'hsk6')
DB_PATH = PROJECT_ROOT / 'words_extended.db'
APPROVED = '作者已审核'
# 一、二级词归属的批次名都以它开头（scripts/import_hsk12.py 导入，不在三、四级的批次目录里）。
# 一、二级的词总是自己的一行：和三、四级的同一个词（要、得、可以……）汉字一样，内容和级别不同，见 hanzi_map
HSK12_OWNER = 'HSK12 '
# 五级及以上：素材、题型、按汉字找词都另算一边
UPPER_LEVEL = 5
UPPER_LEVELS = (5, 6)
UPPER_APPROVED = ('审核通过', APPROVED)


def load_batches(include_unreviewed=False, level=4):
    batches = []
    approved = UPPER_APPROVED if level >= UPPER_LEVEL else (APPROVED,)
    for path in sorted({3: HSK3_BATCH_DIR, 4: BATCH_DIR, 5: HSK5_BATCH_DIR, 6: HSK6_BATCH_DIR}[level].glob('*.json')):
        data = json.loads(path.read_text(encoding='utf-8'))
        if data.get('status') in approved or include_unreviewed:
            batches.append(data)
    return batches


def ensure_schema(conn):
    """归属表；confusable_pairs 加 questions（辨析题，论文 3.2.4）、word2_level（易混淆词等级）列，
    word 加 audio（整词发音地址）列；五级的词要用的几列。应用启动时已补过列，这里给单独运行时兜底。"""
    conn.execute('''CREATE TABLE IF NOT EXISTS hsk4_batch_owner (
        kind TEXT NOT NULL, ref_id INTEGER NOT NULL, batch TEXT NOT NULL, PRIMARY KEY (kind, ref_id))''')
    for table, wanted in (('word', (('audio', 'VARCHAR(200)'), ('freq_rank', 'INTEGER'), ('freq_tier', 'VARCHAR(10)'),
                                    ('hsk_level', 'INTEGER'), ('notes', 'TEXT'))),
                          ('character', (('new_sense', 'BOOLEAN'),)),
                          ('exercise_item', (('face', 'VARCHAR(10)'), ('detail', 'TEXT'))),
                          ('confusable_pairs', (('questions', 'TEXT'), ('word2_level', 'INTEGER')))):
        columns = {row[1] for row in conn.execute(f'PRAGMA table_info({table})')}
        for column, ddl in wanted:
            if columns and column not in columns:
                conn.execute(f'ALTER TABLE {table} ADD COLUMN {column} {ddl}')


def owners(conn, kind):
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'hsk4_batch_owner'").fetchone():
        return {}
    return dict(conn.execute('SELECT ref_id, batch FROM hsk4_batch_owner WHERE kind = ?', (kind,)))


def claim(conn, kind, ref_id, batch):
    conn.execute('INSERT INTO hsk4_batch_owner (kind, ref_id, batch) VALUES (?, ?, ?)', (kind, ref_id, batch))


def word_hanzi(conn):
    """word_id -> 汉字。按 character.id 的顺序拼字（与页面显示一致）；GROUP_CONCAT 不保证顺序。"""
    chars = {}
    for word_id, ch in conn.execute('SELECT word_id, character FROM character ORDER BY word_id, id'):
        chars.setdefault(word_id, []).append(ch)
    return {word_id: ''.join(cs) for word_id, cs in chars.items()}


def beginner_ids(conn):
    """一、二级词的 word_id"""
    return {word_id for word_id, batch in owners(conn, 'word').items() if batch.startswith(HSK12_OWNER)}


def upper_levels(conn):
    """五级及以上的 word_id → 等级。看归属的批次名（「HSK5 五级01」），不看 hsk_level：等级被改坏了也认得出"""
    return {word_id: int(match[1]) for word_id, batch in owners(conn, 'word').items()
            if (match := re.match(r'HSK(\d) ', batch)) and int(match[1]) >= UPPER_LEVEL}


def upper_ids(conn):
    return set(upper_levels(conn))


def hanzi_map(conn, beginner=False, upper_level=None):
    """汉字 -> word_id。按汉字找词都用它：一、二级的词和三、四级的同一个词各是一行，平时只找三、四级的
    （和一、二级词导入以前完全一样），beginner 为真只找一、二级的，五级起每级单独找（冲、划、炸、结、扇两级都教）"""
    beginners, uppers = beginner_ids(conn), upper_levels(conn)
    return {hanzi: word_id for word_id, hanzi in word_hanzi(conn).items()
            if (word_id in beginners) == beginner and uppers.get(word_id) == upper_level}


# 发音地址（audio）由学习资料制作第 8 步写进素材；没跑第 8 步的素材为空，前端改用浏览器朗读
CONTENT = {
    'character': ('characters', ('character', 'pinyin', 'definition', 'audio')),
    'collocation': ('collocations', ('collocation', 'translation', 'audio')),
    'example': ('examples', ('sentence', 'pinyin', 'translation', 'audio')),
}


# 五级及以上的词：词页、答错的讲解里多出来的几样，和复习题用的短释义、不能同题的词
NOTE_KEYS = ('tier', 'tone', 'use', 'unlike', 'gloss', 'near')
# 只在复习里出的题排在平常的题后面，各从一个固定的序号起：平常的题多一道少一道，它们的题号不变
FACE_SLIDES = {'sentence': 101, 'typed': 201}


def blanked(hanzi, sentence):
    """句子里把这个词挖空：不看得出几个字"""
    if sentence.count(hanzi) != 1:
        raise ValueError(f'「{hanzi}」在 sentence 里要正好出现一次：{sentence}')
    return sentence.replace(hanzi, ' ( ) ').strip()


def validate_upper(w):
    """写入前一起查：下次导入靠字表认词，推荐要有例句，混合复习不能借用低级同形词的短释义。"""
    hanzi = w['hanzi']

    def strings(values):
        return isinstance(values, list) and all(isinstance(v, str) for v in values)

    chars = w.get('characters')
    if (not isinstance(chars, list) or not chars
            or not all(isinstance(c, dict) and isinstance(c.get('character'), str) for c in chars)
            or ''.join(c['character'] for c in chars) != hanzi):
        raise ValueError(f'「{hanzi}」的 characters 要按顺序拼成 hanzi')
    if not isinstance(w.get('examples'), list) or not w['examples']:
        raise ValueError(f'「{hanzi}」的 examples 不能为空')
    if not isinstance(w.get('gloss'), str) or not w['gloss'].strip():
        raise ValueError(f'「{hanzi}」的 gloss 要是非空字符串')
    if not strings(w.get('near')):
        raise ValueError(f'「{hanzi}」的 near 要是字符串数组')
    validate_reviews(w)
    if not isinstance(w.get('typing'), list) or not all(isinstance(row, dict) and isinstance(row.get('sentence'), str) for row in w['typing']):
        raise ValueError(f'「{hanzi}」的 typing 要是每条都有 sentence 的数组')
    sentences = {r['sentence'] for r in w['reviews']}
    for t in w['typing']:
        if not strings(t.get('also')):
            raise ValueError(f'「{hanzi}」的 typing.also 要是字符串数组')
        # 打整词要避开同一句，没有搭配可补的词还得给两个题位各留一句
        if not w['collocations'] and len(sentences - {t['sentence']}) < 2:
            raise ValueError(f'「{hanzi}」去掉 typing 的同一句后，reviews 还要有两句不同的句子')


def validate_reviews(w):
    """复习句：每条有句子、英文，四个选项互不相同、含答案"""
    hanzi, rows = w['hanzi'], w.get('reviews')
    if not isinstance(rows, list) or not all(isinstance(r, dict) and isinstance(r.get('sentence'), str) for r in rows):
        raise ValueError(f'「{hanzi}」的 reviews 要是每条都有 sentence 的数组')
    for r in rows:
        options = r.get('options')
        if (not isinstance(options, list) or len(options) != 4 or not all(isinstance(o, str) and o.strip() for o in options)
                or len(set(options)) != 4 or hanzi not in options):
            raise ValueError(f'「{hanzi}」的 reviews.options 要有四个不同的非空字符串，含答案')
        if not isinstance(r.get('translation'), str) or not r['translation'].strip():
            raise ValueError(f'「{hanzi}」的 reviews.translation 不能为空')


def sentence_exercises(w):
    """没见过的句子里选词（exercise_item.face = sentence），算搭配题，只在复习里出。五级及以上的词都有，四级的词也有"""
    hanzi = w['hanzi']
    return [{'question_type': 'collocation', 'face': 'sentence', 'slide': FACE_SLIDES['sentence'] + i,
             'stem': blanked(hanzi, r['sentence']), 'options': r['options'], 'correct_answer': hanzi,
             'detail': {'sentence': r['sentence'], 'translation': r['translation'], 'audio': r.get('audio', ''), 'index': i}}
            for i, r in enumerate(w['reviews'])]


def upper_exercises(w):
    """五级及以上的词的题：平常的几道，加上只在复习里出的两种（exercise_item.face）——sentence 没见过的句子里选词，
    算搭配题；typed 打出整个词，算填词题。句子、英文、录音放在 detail 里，不进例句表：例句页只显示学过的那一句"""
    hanzi, asks = w['hanzi'], [*w['exercises'], *sentence_exercises(w)]
    for i, t in enumerate(w['typing']):
        asks.append({'question_type': 'fill_word', 'face': 'typed', 'slide': FACE_SLIDES['typed'] + i,
                     'stem': blanked(hanzi, t['sentence']), 'options': [], 'correct_answer': hanzi,
                     'detail': {'sentence': t['sentence'], 'translation': t['translation'], 'audio': t.get('audio', ''),
                                'also': t['also'], 'from': t['from'], 'index': t['index']}})
    return asks


def upper_notes(w):
    """五级及以上的词存进 word.notes 的 JSON，没有的不存"""
    return json.dumps({key: w[key] for key in NOTE_KEYS if w.get(key)}, ensure_ascii=False)


def write_upper(conn, word_id, deck, w, exercises, level):
    """五级及以上的词多出来的几列：等级（导入时就写，不等词频表：没有等级的词会混进三、四级那边）、讲解、字是不是新的意思、题的 face。
    和 write_content、sync_exercises 分开写，三、四级的词只写题的 face"""
    conn.execute('UPDATE word SET hsk_level = ?, notes = ? WHERE id = ?', (level, upper_notes(w), word_id))
    ids = [row[0] for row in conn.execute('SELECT id FROM character WHERE word_id = ? ORDER BY id', (word_id,))]
    conn.executemany('UPDATE character SET new_sense = ? WHERE id = ?', [(bool(c.get('new', True)), i) for c, i in zip(w['characters'], ids)])
    write_faces(conn, deck, exercises)


def write_faces(conn, deck, exercises):
    """题是哪一种（face），和只在复习里出的题的整句、英文、录音（detail）"""
    conn.executemany('UPDATE exercise_item SET face = ?, detail = ? WHERE source_deck = ? AND source_slide = ? AND question_type = ?',
                     [(q.get('face'), json.dumps(q['detail'], ensure_ascii=False) if 'detail' in q else None, deck, q.get('slide', index), q['question_type'])
                      for index, q in enumerate(exercises, 1)])


def write_content(conn, word_id, w):
    """词的拼音、释义、发音，以及字、搭配、例句写入。字、搭配、例句和素材一致时不动，
    有变化时整组替换（这几张表没有被别的表引用）。"""
    conn.execute('UPDATE word SET pinyin = ?, definition = ?, audio = ? WHERE id = ?',
                 (w['pinyin'], w['definition'], w.get('audio', ''), word_id))
    same = all(
        conn.execute(f'SELECT {", ".join(cols)} FROM {table} WHERE word_id = ? ORDER BY id', (word_id,)).fetchall()
        == [tuple(item.get(c, '') for c in cols) for item in w[key]]
        for table, (key, cols) in CONTENT.items())
    if same:
        return
    for table in ('character', 'collocation', 'example'):
        conn.execute(f'DELETE FROM {table} WHERE word_id = ?', (word_id,))
    conn.executemany('INSERT INTO character (character, pinyin, definition, audio, word_id) VALUES (?, ?, ?, ?, ?)',
                     [(c['character'], c['pinyin'], c['definition'], c.get('audio', ''), word_id) for c in w['characters']])
    conn.executemany('INSERT INTO collocation (collocation, translation, audio, word_id) VALUES (?, ?, ?, ?)',
                     [(c['collocation'], c['translation'], c.get('audio', ''), word_id) for c in w['collocations']])
    conn.executemany('INSERT INTO example (sentence, pinyin, translation, audio, word_id) VALUES (?, ?, ?, ?, ?)',
                     [(e['sentence'], e['pinyin'], e['translation'], e.get('audio', ''), word_id) for e in w['examples']])


def sync_exercises(conn, word_id, deck, exercises, now):
    """这个词的练习题与素材对齐：同键更新答案和选项，新题插入，撤下的删除。返回 (新增, 更新, 删除)。
    同一个位置、同一种题型换了题干的，改原来那一行、题号不变：正在复习的人交上来的旧题，后端才认得出（见 app_phase 的 note_unjudged）"""
    current = {}
    for index, q in enumerate(exercises, 1):
        options = json.dumps(q['options'], ensure_ascii=False) if q['options'] else None
        current[(q.get('slide', index), q['question_type'], q['stem'])] = (options, q['correct_answer'])
    existing = {(slide, qtype, stem): (item_id, options, answer) for item_id, slide, qtype, stem, options, answer in conn.execute(
        'SELECT id, source_slide, question_type, stem, options_json, correct_answer FROM exercise_item WHERE source_deck = ?',
        (deck,))}
    places = {key[:2]: key for key in existing if key not in current}
    for key in current:
        if key not in existing and key[:2] in places:
            item_id = existing.pop(places.pop(key[:2]))[0]
            conn.execute('UPDATE exercise_item SET stem = ? WHERE id = ?', (key[2], item_id))
            existing[key] = (item_id, None, None)  # 选项、答案下面一起更新
    stale = [v[0] for k, v in existing.items() if k not in current]
    conn.executemany('DELETE FROM exercise_item WHERE id = ?', [(i,) for i in stale])
    inserted = updated = 0
    for (index, qtype, stem), (options, answer) in current.items():
        old = existing.get((index, qtype, stem))
        if old is None:
            conn.execute('''INSERT INTO exercise_item
                (word_id, question_type, stem, options_json, correct_answer, source_deck, source_slide, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)''', (word_id, qtype, stem, options, answer, deck, index, now))
            inserted += 1
        elif old[1:] != (options, answer):
            conn.execute('UPDATE exercise_item SET word_id = ?, options_json = ?, correct_answer = ? WHERE id = ?',
                         (word_id, options, answer, old[0]))
            updated += 1
    return inserted, updated, len(stale)


def owner_name(level, name):
    """归属表里的批次名：四级就是「第01批」（已上线的数据照旧），其他等级加前缀"""
    return name if level == 4 else f'HSK{level} {name}'


# 一、二级的词对比三、四级多出来的、跟着整对走的几样：这一对里读法和词条不同的词（拼音、录音、释义），例句和常见错误的拼音行
PAIR_NOTES = ('word1_reading', 'word2_reading', 'readings')


def stored_questions(p):
    """素材里的辨析题 → 存进 questions 列的 JSON。PAIR_NOTES 几样放在第一道题的 pair 里：词对表里只有这一列是 JSON，
    读的时候由 confusable_api.pair_notes 取出来。旧版后端不认识它，照常出题；题目的版本号只看题干、选项、答案，不受影响"""
    questions = p.get('questions', [])
    notes = {key: p[key] for key in PAIR_NOTES if p.get(key)}
    if notes and not questions:
        raise ValueError(f'{p["word1"]}/{p["word2"]} 有拼音、没有辨析题，拼音没有地方存')
    return json.dumps([{**questions[0], 'pair': notes}, *questions[1:]] if notes else questions, ensure_ascii=False)


def sync_pair(conn, p, id1, id2, batch, pair_owners, question_owners, level=4):
    """返回 'inserted' / 'updated' / None"""
    questions = stored_questions(p)
    fields = (p['reason'], p['difference'], p['examples'], p['tips'], p['difficulty_level'], questions, p.get('word2_level'))
    row = conn.execute('''SELECT id, reason, difference, examples, tips, difficulty_level, questions, word2_level
        FROM confusable_pairs
        WHERE (word1_id = ? AND word2_id = ?) OR (word1_id = ? AND word2_id = ?)''', (id1, id2, id2, id1)).fetchone()
    if row is None:
        pair_id = conn.execute('''INSERT INTO confusable_pairs
            (word1_id, word2_id, reason, difference, examples, tips, difficulty_level, questions, word2_level)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)''', (id1, id2, *fields)).lastrowid
        claim(conn, 'pair', pair_id, batch)
        pair_owners[pair_id] = batch
        return 'inserted'
    pair_id, old_questions = row[0], row[6]
    owner = pair_owners.get(pair_id)
    if owner == batch:
        # 素材里两个词换了先后：词号跟着换，不然讲解、读音、等级都对到另一个词上
        ids = conn.execute('SELECT word1_id, word2_id FROM confusable_pairs WHERE id = ?', (pair_id,)).fetchone()
        if tuple(row[1:]) != fields or ids != (id1, id2):
            conn.execute('''UPDATE confusable_pairs SET reason = ?, difference = ?, examples = ?, tips = ?,
                difficulty_level = ?, questions = ?, word2_level = ?, word1_id = ?, word2_id = ? WHERE id = ?''', (*fields, id1, id2, pair_id))
            return 'updated'
        return None
    if owner is not None:
        return None  # 别的批次的词对
    # 不归属任何批次的旧词对：讲解保持原样，只管辨析题和易混淆词等级。旧词对存的方向可能和素材相反，
    # 那样库里的 word2 是素材的目标词，等级记目标词的等级
    stored_word1 = conn.execute('SELECT word1_id FROM confusable_pairs WHERE id = ?', (pair_id,)).fetchone()[0]
    level = p.get('word2_level') if stored_word1 == id1 else level
    if question_owners.get(pair_id) == batch:
        if (old_questions, row[7]) != (questions, level):
            conn.execute('UPDATE confusable_pairs SET questions = ?, word2_level = ? WHERE id = ?', (questions, level, pair_id))
            return 'updated'
        return None
    if pair_id not in question_owners and (not old_questions or old_questions == '[]') and p.get('questions'):
        conn.execute('UPDATE confusable_pairs SET questions = ?, word2_level = ? WHERE id = ?', (questions, level, pair_id))
        claim(conn, 'pair_questions', pair_id, batch)
        question_owners[pair_id] = batch
        return 'updated'
    return None


def import_batch(conn, batch, now, level=4):
    """这个批次的词：字、搭配、例句和练习题。返回 [新增词, 跳过的已有词, 同步的已有词, 新增题, 更新题, 删除题]"""
    counts = [0] * 6
    name = owner_name(level, batch['batch'])
    upper = level >= UPPER_LEVEL
    known = hanzi_map(conn, upper_level=level if upper else None)
    word_owners = owners(conn, 'word')
    for w in batch['words']:
        hanzi = w['hanzi']
        if upper:
            validate_upper(w)
        word_id = known.get(hanzi)
        if word_id is not None and word_owners.get(word_id) == name:
            write_content(conn, word_id, w)
            counts[2] += 1
        elif word_id is not None:
            counts[1] += 1
            continue
        else:
            word_id = conn.execute('INSERT INTO word (pinyin, definition, audio) VALUES (?, ?, ?)',
                                   (w['pinyin'], w['definition'], w.get('audio', ''))).lastrowid
            write_content(conn, word_id, w)
            claim(conn, 'word', word_id, name)
            word_owners[word_id] = name
            known[hanzi] = word_id
            counts[0] += 1
        deck, exercises = f"HSK{level} {batch['batch']} {hanzi}", w['exercises']
        if upper:
            exercises = upper_exercises(w)
        elif 'reviews' in w:
            validate_reviews(w)
            exercises = [*exercises, *sentence_exercises(w)]
        for i, n in enumerate(sync_exercises(conn, word_id, deck, exercises, now)):
            counts[3 + i] += n
        if upper:
            write_upper(conn, word_id, deck, w, exercises, level)
        elif 'reviews' in w:
            write_faces(conn, deck, exercises)
    return counts


def import_pairs(conn, batch, level=4):
    """这个批次的易混淆词对，两个词都在库里才处理。返回 [新增词对, 更新词对]。
    在所有批次的词都导入之后再调用：词对里的词可能是后面的批次（或另一个等级）才新增的。
    易混淆词是一、二级的（word2_level 为 1、2：考虑／想、俩／两）就连到一、二级那一行，三、四级这边不另放一份；
    库里还没有一、二级的词时连到三、四级这边的。
    五级起后学的那个词（word1）只在本级里找，易混淆词按 word2_level 到它那一级找（六级的词可以和五级的词成一对）"""
    counts = [0, 0]
    if not batch.get('confusable_pairs'):
        return counts
    name = owner_name(level, batch['batch'])
    known, beginners = hanzi_map(conn), hanzi_map(conn, beginner=True)
    uppers = {n: hanzi_map(conn, upper_level=n) for n in UPPER_LEVELS} if level >= UPPER_LEVEL else {}
    pair_owners = owners(conn, 'pair')
    question_owners = owners(conn, 'pair_questions')
    for p in batch.get('confusable_pairs', []):
        id1 = uppers.get(level, known).get(p['word1'])
        id2 = uppers.get(p.get('word2_level'), known).get(p['word2'])
        if p.get('word2_level') in (1, 2):
            id2 = beginners.get(p['word2']) or id2
        if id1 and id2:
            result = sync_pair(conn, p, id1, id2, name, pair_owners, question_owners, level)
            counts[0] += result == 'inserted'
            counts[1] += result == 'updated'
    return counts


def in_transaction(db_path, work):
    """一个 IMMEDIATE 事务里做完 work(conn)，失败整体回滚"""
    conn = sqlite3.connect(db_path, timeout=30, isolation_level=None)
    try:
        conn.execute('BEGIN IMMEDIATE')
        try:
            ensure_schema(conn)
            result = work(conn)
            conn.execute('COMMIT')
            return result
        except Exception:
            conn.execute('ROLLBACK')
            raise
    finally:
        conn.close()


def import_into(db_path=DB_PATH, include_unreviewed=False, level=4):
    """返回 (新增词, 跳过的已有词, 新增练习题, 新增或更新的易混淆词对)。一个事务完成，失败整体回滚。
    更细的计数（同步的词、更新/删除的题）见 import_details。"""
    d = import_details(db_path, include_unreviewed, level)
    return d['words_added'], d['words_skipped'], d['items_added'], d['pairs_added'] + d['pairs_updated']


def import_details(db_path=DB_PATH, include_unreviewed=False, level=4):
    """先导入所有批次的词，再同步所有批次的词对"""
    names = ('words_added', 'words_skipped', 'words_synced', 'items_added', 'items_updated', 'items_removed',
             'pairs_added', 'pairs_updated')
    totals = dict.fromkeys(names, 0)
    batches = load_batches(include_unreviewed, level)
    if not batches:
        return totals

    def work(conn):
        now = datetime.now()
        for batch in batches:
            for name, n in zip(names[:6], import_batch(conn, batch, now, level)):
                totals[name] += n
        for batch in batches:
            for name, n in zip(names[6:], import_pairs(conn, batch, level)):
                totals[name] += n

    in_transaction(db_path, work)
    return totals


def import_pairs_into(db_path=DB_PATH, level=4):
    """只同步这个等级各批次的易混淆词对，返回新增或更新的词对数。启动时两个等级的词都导入之后再跑一遍四级的：
    四级词对里的易混淆词可能是三级批次这次才新增的词。"""
    batches = load_batches(level=level)
    if not batches:
        return 0
    return in_transaction(db_path, lambda conn: sum(sum(import_pairs(conn, b, level)) for b in batches))


def unsourced_words(db_path=DB_PATH):
    """归属批次的词里，在审核通过的批次素材中找不到的：[(word_id, 汉字, 归属批次)]（一、二级的另有脚本导入，不看）。
    素材没传到服务器、批次撤回审核或改了名、词从批次里删掉，都会这样。批次导入不再同步它们，
    要人工处理，所以启动时报出来。"""
    sourced = {(owner_name(level, b['batch']), w['hanzi'])
               for level in (6, 5, 4, 3) for b in load_batches(level=level) for w in b['words']}
    conn = sqlite3.connect(db_path, timeout=30)
    try:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'hsk4_batch_owner'").fetchone():
            return []
        hanzi = word_hanzi(conn)
        return [(word_id, hanzi.get(word_id, ''), batch) for word_id, batch in sorted(owners(conn, 'word').items())
                if (batch, hanzi.get(word_id)) not in sourced and not batch.startswith(HSK12_OWNER)]
    finally:
        conn.close()


# HSK6_TIERS、HSK5_TIERS、HSK4_TIERS、HSK3_TIERS 可覆盖（测试用自己的小词表，不跟着大纲变）
FREQUENCY_TIERS = Path(os.environ.get('HSK4_TIERS') or PROJECT_ROOT / 'data' / 'hsk4_frequency_tiers.csv')
HSK3_FREQUENCY_TIERS = Path(os.environ.get('HSK3_TIERS') or PROJECT_ROOT / 'data' / 'hsk3_frequency_tiers.csv')
HSK5_FREQUENCY_TIERS = Path(os.environ.get('HSK5_TIERS') or PROJECT_ROOT / 'data' / 'hsk5_frequency_tiers.csv')
HSK6_FREQUENCY_TIERS = Path(os.environ.get('HSK6_TIERS') or PROJECT_ROOT / 'data' / 'hsk6_frequency_tiers.csv')


def read_tiers(path, level):
    """词表文件（rank,word,tier）→ {汉字: (排名, 档位, 等级)}。同一个词在表里有两个条目（三级的「只」「花」）时取排名靠前的"""
    tiers = {}
    if path is None or not Path(path).exists():
        return tiers
    with open(path, encoding='utf-8', newline='') as f:
        for r in csv.DictReader(f):
            tiers.setdefault(r['word'], (int(r['rank']), r['tier'], level))
    return tiers


def sync_tiers(db_path, tiers, upper_level=None):
    """同形词各查自己的表，五级起没查到排名时仍按归属保留等级。"""
    conn = sqlite3.connect(db_path, timeout=30)
    try:
        ensure_schema(conn)
        current = {row[0]: tuple(row[1:]) for row in conn.execute('SELECT id, freq_rank, freq_tier, hsk_level FROM word')}
        changes = []
        for hanzi, word_id in hanzi_map(conn, upper_level=upper_level).items():
            wanted = tiers.get(hanzi, (None, None, upper_level))
            if current[word_id] != wanted:
                changes.append((*wanted, word_id))
        conn.executemany('UPDATE word SET freq_rank = ?, freq_tier = ?, hsk_level = ? WHERE id = ?', changes)
        conn.commit()
        return len(changes)
    finally:
        conn.close()


def apply_upper_frequency_tiers(db_path, path, level):
    """五级起单独导入也要同步。缺表清旧排名，表损坏时保留上一次的结果。"""
    try:
        tiers = read_tiers(path, level)
        if not tiers:
            print(f'⚠️  HSK{level} 的词频分级表缺失或为空，该级的词不分先后：{path}')
        return sync_tiers(db_path, tiers, upper_level=level)
    except Exception as e:
        print(f'⚠️  HSK{level} 词频档位补入失败: {e}')
        return 0


def apply_frequency_tiers(db_path=DB_PATH, tiers_path=FREQUENCY_TIERS, hsk3_tiers_path=HSK3_FREQUENCY_TIERS,
                          hsk5_tiers_path=HSK5_FREQUENCY_TIERS, hsk6_tiers_path=HSK6_FREQUENCY_TIERS):
    """三四级、五级和六级分别读表、同步，一边出错不妨碍另一边。返回改动的词数，重复运行是幂等的。"""
    changed = 0
    try:
        hsk3_tiers, hsk4_tiers = read_tiers(hsk3_tiers_path, 3), read_tiers(tiers_path, 4)
        # 三四级不在两张表里的词连等级也清空，所以缺一张就不能同步
        if not hsk3_tiers or not hsk4_tiers:
            print(f'⚠️  词频分级表缺失或为空，跳过分级同步：{hsk3_tiers_path}（{len(hsk3_tiers)} 个词）、'
                  f'{tiers_path}（{len(hsk4_tiers)} 个词）')
        else:
            changed = sync_tiers(db_path, {**hsk3_tiers, **hsk4_tiers})
    except Exception as e:
        print(f'⚠️  三四级词频档位补入失败: {e}')
    return changed + apply_upper_frequency_tiers(db_path, hsk5_tiers_path, 5) + apply_upper_frequency_tiers(db_path, hsk6_tiers_path, 6)


if __name__ == '__main__':
    args = sys.argv[1:]
    db = Path(args[args.index('--db') + 1]) if '--db' in args else DB_PATH
    level = int(args[args.index('--level') + 1]) if '--level' in args else 4
    d = import_details(db, '--include-unreviewed' in args, level)
    if level >= UPPER_LEVEL:
        apply_upper_frequency_tiers(db, {5: HSK5_FREQUENCY_TIERS, 6: HSK6_FREQUENCY_TIERS}[level], level)
    print(f'✅ HSK{level} 批次导入：' + '，'.join(f'{k} {v}' for k, v in d.items()))
