#!/usr/bin/env python3
"""把词库的三、四级从 2012 年的大纲换成 2025 年的新大纲（HSK 3.0）。只需要跑一次，重复跑什么都不会改。

  python3 scripts/switch_syllabus.py --db 词库.db            # 只说会改什么
  python3 scripts/switch_syllabus.py --db 词库.db --apply    # 先备份到 词库.db.before-2025-syllabus，再改

平时的批次导入只加词、改词，从来不删；换大纲时素材里没有的词要撤掉，所以单独有这个脚本。跑之前先停后端，新素材
（data/learning_materials/hsk3/、hsk4/、搭配拼音.json）和词频分级表要放好。一、二级的词不动。做三件事，在一个事务里：

1. 撤词：三、四级这边（包括没有等级的搭档词）素材里没有的，连同它的字、搭配、例句、题目、辨析词对一起删掉。学习者在这些词上的
   学习记录也一起删掉：先列出有多少条、几个人，--apply 之前自己看一眼。
2. 论文原有的词收进「论文词」批次：归属记上，内容以后跟素材走；原来的题目换个来源名，题号不变，以前的作答还对得上。
3. 照新素材导入两级的词、辨析词对，再照词频分级表写每个词的级别和学习顺序。

汉字一样、教的意思换了的（两：二 → 五十克；地 de → 地 dì）按撤掉旧的、加上新的算，不改在原来那一行上。
最后核对一遍：词和素材一一对应，辨析词对都在，每个词都有字、例句、题目和级别。有一样不对就整个退回，退出码 1。
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import import_hsk4_batches as batches  # noqa: E402
from parse_answer_decks import THESIS_BATCHES  # noqa: E402

LEVELS = (3, 4)
BACKUP = '.before-2025-syllabus'


def tables(conn):
    return {name for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}


def plan(conn, sources):
    """(要撤的 {词号: 汉字}, 要收进论文词批次的 {词号: 汉字}, 要新加的 [汉字])。sources：{汉字: 归属名}"""
    owned, beginners = batches.owners(conn, 'word'), batches.beginner_ids(conn)
    retired, adopted, kept = {}, {}, set()
    for word_id, hanzi in batches.word_hanzi(conn).items():
        if word_id in beginners:
            continue
        source, owner = sources.get(hanzi), owned.get(word_id)
        if source and owner == source:
            kept.add(hanzi)
        elif source in THESIS_BATCHES and owner is None:
            adopted[word_id] = hanzi
        else:
            retired[word_id] = hanzi
    return retired, adopted, [hanzi for hanzi in sources if hanzi not in kept and hanzi not in adopted.values()]


def marks(ids):
    return ', '.join('?' * len(ids))


def records(conn, word_ids):
    """学习者在这些词上的记录 {表: 条数}，和一共几个人"""
    found, have = Counter(), tables(conn)
    ids = list(word_ids)
    for table, column in (('user_progress', 'word_id'), ('learning_session', 'word_id'), ('extra_exercise_record', 'word_id'),
                          ('adaptive_recommendation', 'target_word_id')):
        if table in have:
            found[table] = conn.execute(f'SELECT COUNT(*) FROM {table} WHERE {column} IN ({marks(ids)})', ids).fetchone()[0]
    people = conn.execute(f'SELECT COUNT(DISTINCT user_id) FROM user_progress WHERE word_id IN ({marks(ids)})', ids).fetchone()[0] if 'user_progress' in have else 0
    return found, people


def retire(conn, word_ids):
    """删掉这些词和指着它们的一切"""
    ids, have = list(word_ids), tables(conn)
    if not ids:
        return
    where = f'IN ({marks(ids)})'
    pairs = f'SELECT id FROM confusable_pairs WHERE word1_id {where} OR word2_id {where}'
    if 'confusable_exercise_records' in have:
        conn.execute(f'DELETE FROM confusable_exercise_records WHERE pair_id IN ({pairs})', ids + ids)
    conn.execute(f"DELETE FROM hsk4_batch_owner WHERE kind IN ('pair', 'pair_questions') AND ref_id IN ({pairs})", ids + ids)
    conn.execute(f'DELETE FROM confusable_pairs WHERE word1_id {where} OR word2_id {where}', ids + ids)
    if 'learning_session' in have:
        for table in ('exercise_record', 'extra_exercise_record', 'learning_event'):
            if table in have:
                conn.execute(f'DELETE FROM {table} WHERE session_id IN (SELECT session_id FROM learning_session WHERE word_id {where})', ids)
    for table, column in (('learning_session', 'word_id'), ('extra_exercise_record', 'word_id'), ('user_progress', 'word_id'),
                          ('adaptive_recommendation', 'target_word_id'), ('exercise_item', 'word_id'),
                          ('character', 'word_id'), ('collocation', 'word_id'), ('example', 'word_id')):
        if table in have:
            conn.execute(f'DELETE FROM {table} WHERE {column} {where}', ids)
    # 学习位置停在撤掉的词上的：清空，回到首页，不指着一个不存在的词
    if 'user_profile' in have:
        conn.execute(f'''UPDATE user_profile SET current_word_id = NULL, current_word = NULL, current_module = NULL,
            current_vks_level = NULL, current_recommendation_id = NULL WHERE current_word_id {where}''', ids)
    conn.execute(f"DELETE FROM hsk4_batch_owner WHERE kind = 'word' AND ref_id {where}", ids)
    conn.execute(f'DELETE FROM word WHERE id {where}', ids)


def adopt(conn, word_ids, sources, materials):
    """论文原有的词记上归属。题目原来的来源是课件，题干没变的换成批次的来源名，题号留着；变了的由导入删掉重加"""
    for word_id, hanzi in word_ids.items():
        batches.claim(conn, 'word', word_id, sources[hanzi])
        level, w = materials[hanzi]
        deck = f'HSK{level} 论文词 {hanzi}'
        for index, q in enumerate(w['exercises'], 1):
            row = conn.execute('SELECT id FROM exercise_item WHERE word_id = ? AND question_type = ? AND stem = ? AND source_deck != ? ORDER BY id LIMIT 1',
                               (word_id, q['question_type'], q['stem'], deck)).fetchone()
            if row:
                conn.execute('UPDATE exercise_item SET source_deck = ?, source_slide = ? WHERE id = ?', (deck, index, row[0]))
        conn.execute('DELETE FROM exercise_item WHERE word_id = ? AND source_deck != ?', (word_id, deck))


def load(conn, loaded, tiers):
    """照新素材导入词、词对，写级别和顺序。做的事和应用启动时一样，只是都在这一个事务里"""
    now = datetime.now()
    for level in LEVELS:
        for batch in loaded[level]:
            batches.import_batch(conn, batch, now, level)
    for level in LEVELS:
        for batch in loaded[level]:
            batches.import_pairs(conn, batch, level)
    conn.executemany('UPDATE word SET freq_rank = ?, freq_tier = ?, hsk_level = ? WHERE id = ?',
                     [(*tiers.get(hanzi, (None, None, None)), word_id) for hanzi, word_id in batches.hanzi_map(conn).items()])


def problems(conn, sources, loaded):
    """换完以后不对的地方"""
    found = []
    hanzi, beginners = batches.word_hanzi(conn), batches.beginner_ids(conn)
    here = Counter(h for word_id, h in hanzi.items() if word_id not in beginners)
    for text, words in (('素材里有、词库里没有', set(sources) - set(here)), ('词库里有、素材里没有', set(here) - set(sources)),
                        ('一个词有两行', {h for h, n in here.items() if n > 1})):
        if words:
            found.append(f'{text}：{"、".join(sorted(words))}')
    rows = conn.execute('''SELECT id, hsk_level, freq_tier, (SELECT COUNT(*) FROM example e WHERE e.word_id = w.id),
        (SELECT COUNT(*) FROM exercise_item x WHERE x.word_id = w.id) FROM word w''').fetchall()
    for word_id, level, tier, examples, items in rows:
        if word_id not in beginners and (level not in LEVELS or not tier or not examples or not items or word_id not in hanzi):
            found.append(f'「{hanzi.get(word_id)}」（{word_id}）：级别 {level}、档位 {tier}、例句 {examples} 条、题 {items} 道')
    wanted = {frozenset((p['word1'], p['word2'])) for level in LEVELS for b in loaded[level] for p in b.get('confusable_pairs', [])}
    stored = {}
    for pair_id, a, b in conn.execute('SELECT id, word1_id, word2_id FROM confusable_pairs').fetchall():
        if a not in hanzi or b not in hanzi:
            found.append(f'辨析词对 {pair_id} 指着不存在的词')
        elif a not in beginners:
            stored[frozenset((hanzi[a], hanzi[b]))] = pair_id
    for text, some in (('素材里有、词库里没有', wanted - set(stored)), ('词库里有、素材里没有', set(stored) - wanted)):
        if some:
            found.append(f'辨析词对{text}：{"、".join(sorted("/".join(sorted(p)) for p in some))}')
    return found


class Wrong(Exception):
    pass


def switch(db_path, apply=False, tiers_paths=(batches.HSK3_FREQUENCY_TIERS, batches.FREQUENCY_TIERS)):
    """返回 (撤掉的词, 收进批次的词, 新加的词)"""
    loaded = {level: batches.load_batches(level=level) for level in LEVELS}
    materials = {w['hanzi']: (level, w) for level in LEVELS for b in loaded[level] for w in b['words']}
    sources = {w['hanzi']: batches.owner_name(level, b['batch']) for level in LEVELS for b in loaded[level] for w in b['words']}
    if not THESIS_BATCHES & set(sources.values()):
        raise SystemExit('data/learning_materials/hsk3、hsk4 里不是新大纲的素材（没有「论文词」批次），什么都没有改')
    tiers = {**batches.read_tiers(tiers_paths[0], 3), **batches.read_tiers(tiers_paths[1], 4)}
    if set(tiers) != set(sources):
        raise SystemExit(f'词频分级表和素材对不上，什么都没有改：{"、".join(sorted(set(tiers) ^ set(sources))[:20])}')
    conn = sqlite3.connect(db_path, timeout=30, isolation_level=None)
    try:
        conn.execute('BEGIN IMMEDIATE')
        try:
            batches.ensure_schema(conn)
            retired, adopted, new = plan(conn, sources)
            counts, people = records(conn, retired)
            print(f'素材：三、四级 {len(sources)} 个词。撤掉 {len(retired)} 个，论文原有、收进批次 {len(adopted)} 个，新加 {len(new)} 个')
            print('撤掉的：' + '、'.join(sorted(retired.values())))
            print(f'这些词上的学习记录（{people} 个人）：' + '，'.join(f'{table} {n}' for table, n in counts.items()))
            retire(conn, retired)
            adopt(conn, adopted, sources, materials)
            load(conn, loaded, tiers)
            wrong = problems(conn, sources, loaded)
            if wrong:
                raise Wrong('\n'.join(wrong))
            print('换完以后各级的词数：' + '，'.join(f'{level} 级 {n}' for level, n in conn.execute(
                'SELECT hsk_level, COUNT(*) FROM word GROUP BY hsk_level ORDER BY hsk_level')) + f'；辨析词对 {conn.execute("SELECT COUNT(*) FROM confusable_pairs").fetchone()[0]} 对')
            if not apply:
                conn.execute('ROLLBACK')
                print('只是试跑，没有改词库。加 --apply 才改')
                return retired, adopted, new
            conn.execute('COMMIT')
        except BaseException:
            if conn.in_transaction:
                conn.execute('ROLLBACK')
            raise
    finally:
        conn.close()
    return retired, adopted, new


def back_up(db_path):
    """备份一份完整的词库；已经有备份的不覆盖（那是换大纲以前的样子）"""
    path = Path(f'{db_path}{BACKUP}')
    if path.exists():
        print(f'已经有备份，不覆盖：{path}')
        return
    beside = path.with_name(path.name + '.new')
    source, target = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True), sqlite3.connect(beside)
    with target:
        source.backup(target)
    source.close()
    ok = target.execute('PRAGMA integrity_check').fetchone()[0]
    target.close()
    if ok != 'ok':
        raise SystemExit(f'备份不完整，什么都没有改：{ok}')
    beside.rename(path)
    path.chmod(0o600)
    print(f'已备份：{path}')


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--db', default=str(batches.DB_PATH))
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args(argv)
    if not Path(args.db).exists():
        parser.error(f'没有这个词库：{args.db}')
    if args.apply:
        back_up(args.db)
    try:
        switch(args.db, args.apply)
    except Wrong as e:
        print(f'❌ 换完以后核对不对，已经全部退回：\n{e}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
