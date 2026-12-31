#!/usr/bin/env python3
"""把词库的三、四级从 2012 年的大纲换成 2025 年的新大纲（HSK 3.0）。只需要跑一次，重复跑什么都不会改。

  python3 scripts/switch_syllabus.py --db 词库.db            # 只说会改什么
  python3 scripts/switch_syllabus.py --db 词库.db --apply    # 先备份到 词库.db.before-2025-syllabus，再改

平时的批次导入只加词、改词，从来不删；换大纲时素材里没有的词要撤掉，所以单独有这个脚本。跑之前先停后端，新素材
（data/learning_materials/hsk3/、hsk4/、搭配拼音.json）和词频分级表要放好。一、二级和五级的词不动。做三件事，在一个事务里：

1. 撤词：三、四级这边（包括没有等级的搭档词）素材里没有的，连同它的字、搭配、例句、题目、辨析词对一起删掉；两个词都留下、素材里却没有了的
   词对也删。学习者在这些词上的学习记录一起删掉：先列出有多少条、几个人，--apply 之前自己看一眼。
2. 论文原有的词收进「论文词」批次：归属记上，内容以后跟素材走；原来的题目换个来源名，题号不变，以前的作答还对得上。
3. 照新素材导入两级的词、辨析词对，再照词频分级表写每个词的级别和学习顺序。

汉字一样、教的意思换了的（两：二 → 五十克；地 de → 地 dì）按撤掉旧的、加上新的算，不改在原来那一行上。
最后核对一遍：词和素材一一对应，辨析词对都在、连的是对的那一行，每个词都有字、例句、题目和级别；别的词上的学习记录一条不少。
有一样不对就整个退回，退出码 1。备份只在真的要改、而且改成了的时候留下。隔了几天再拿它退回，会丢掉这几天的学习记录。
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

LEVELS = (3, 4)
# 论文原有的词收进的批次（归属名）
THESIS_BATCHES = {'论文词', 'HSK3 论文词'}
BACKUP = '.before-2025-syllabus'


def tables(conn):
    return {name for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}


def plan(conn, sources):
    """(要撤的 {词号: 汉字}, 要收进论文词批次的 {词号: 汉字}, 要新加的 [汉字])。sources：{汉字: 归属名}"""
    owned, elsewhere = batches.owners(conn, 'word'), batches.beginner_ids(conn) | batches.upper_ids(conn)
    retired, adopted, kept = {}, {}, set()
    for word_id, hanzi in batches.word_hanzi(conn).items():
        if word_id in elsewhere:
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


def on_words(ids):
    """学习记录的各张表里，哪些行是这些词上的 {表: 条件}（条件里的问号按顺序都是 ids，有几处写几遍）"""
    where = f'IN ({marks(ids)})'
    session = f'session_id IN (SELECT session_id FROM learning_session WHERE word_id {where})'
    return {'user_progress': (f'word_id {where}', 1), 'learning_session': (f'word_id {where}', 1), 'exercise_record': (session, 1),
            'extra_exercise_record': (f'word_id {where} OR {session}', 2), 'learning_event': (session, 1),
            'adaptive_recommendation': (f'target_word_id {where}', 1),
            'confusable_exercise_records': (f'pair_id IN (SELECT id FROM confusable_pairs WHERE word1_id {where} OR word2_id {where})', 2)}


def records(conn, word_ids):
    """学习者在这些词上的记录 {表: 条数}、一共几个人，和别的词上的 {表: 条数}（这些一条都不能少）"""
    ids, have = list(word_ids), tables(conn)
    found, others, people = {}, {}, set()
    for table, (where, times) in on_words(ids).items():
        if table not in have:
            continue
        found[table] = conn.execute(f'SELECT COUNT(*) FROM {table} WHERE {where}', ids * times).fetchone()[0]
        others[table] = conn.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0] - found[table]
        if 'user_id' in {row[1] for row in conn.execute(f'PRAGMA table_info({table})')}:
            people |= {user for (user,) in conn.execute(f'SELECT DISTINCT user_id FROM {table} WHERE {where}', ids * times)}
    return found, len(people), others


def drop_pairs(conn, pair_ids):
    """删掉这些辨析词对，连同归属和作答"""
    for table, column, extra in (('confusable_exercise_records', 'pair_id', ''), ('hsk4_batch_owner', 'ref_id', " AND kind IN ('pair', 'pair_questions')"),
                                 ('confusable_pairs', 'id', '')):
        if table in tables(conn):
            conn.executemany(f'DELETE FROM {table} WHERE {column} = ?{extra}', [(pair_id,) for pair_id in pair_ids])


def stale_pairs(conn, loaded):
    """三、四级这边、素材里没有的词对：这一版素材去掉的，或者搭档改连到一、二级那一行、原来那对成了多余的"""
    names, wanted = pair_rows(conn, loaded)
    return [pair_id for pair_id, *ends in conn.execute('SELECT id, word1_id, word2_id FROM confusable_pairs').fetchall()
            if tuple(ends) not in wanted and ends[0] in names]


def pair_rows(conn, loaded):
    """(三、四级的 {词号: 汉字}, 素材里的词对各连哪两行 {(词号, 词号): 「甲/乙」})。和 import_pairs 找词的规则一样"""
    known, beginners = batches.hanzi_map(conn), batches.hanzi_map(conn, beginner=True)
    wanted = {}
    for level in LEVELS:
        for b in loaded[level]:
            for p in b.get('confusable_pairs', []):
                partner = beginners.get(p['word2']) if p.get('word2_level') in (1, 2) else None
                wanted[known.get(p['word1']), partner or known.get(p['word2'])] = f'{p["word1"]}/{p["word2"]}'
    return {word_id: hanzi for hanzi, word_id in known.items()}, wanted


def retire(conn, word_ids):
    """删掉这些词和指着它们的一切"""
    ids, have = list(word_ids), tables(conn)
    if not ids:
        return
    where = f'IN ({marks(ids)})'
    drop_pairs(conn, [pair_id for (pair_id,) in conn.execute(f'SELECT id FROM confusable_pairs WHERE word1_id {where} OR word2_id {where}', ids + ids).fetchall()])
    # 会话最后删：别的几张表靠它找出是哪个词的
    rows = on_words(ids)
    for table in sorted(rows, key=lambda name: name == 'learning_session'):
        if table in have and table != 'confusable_exercise_records':
            condition, times = rows[table]
            conn.execute(f'DELETE FROM {table} WHERE {condition}', ids * times)
    for table in ('exercise_item', 'character', 'collocation', 'example'):
        conn.execute(f'DELETE FROM {table} WHERE word_id {where}', ids)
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


def problems(conn, sources, loaded, others):
    """换完以后不对的地方。others：换之前别的词上的学习记录各有几条"""
    found = []
    hanzi, elsewhere = batches.word_hanzi(conn), batches.beginner_ids(conn) | batches.upper_ids(conn)
    here = Counter(h for word_id, h in hanzi.items() if word_id not in elsewhere)
    for text, words in (('素材里有、词库里没有', set(sources) - set(here)), ('词库里有、素材里没有', set(here) - set(sources)),
                        ('一个词有两行', {h for h, n in here.items() if n > 1})):
        if words:
            found.append(f'{text}：{"、".join(sorted(words))}')
    rows = conn.execute('''SELECT id, hsk_level, freq_tier, (SELECT COUNT(*) FROM example e WHERE e.word_id = w.id),
        (SELECT COUNT(*) FROM exercise_item x WHERE x.word_id = w.id) FROM word w''').fetchall()
    for word_id, level, tier, examples, items in rows:
        if word_id not in elsewhere and (level not in LEVELS or not tier or not examples or not items or word_id not in hanzi):
            found.append(f'「{hanzi.get(word_id)}」（{word_id}）：级别 {level}、档位 {tier}、例句 {examples} 条、题 {items} 道')
    names, wanted = pair_rows(conn, loaded)
    stored = {}
    for pair_id, a, b in conn.execute('SELECT id, word1_id, word2_id FROM confusable_pairs').fetchall():
        if a not in hanzi or b not in hanzi:
            found.append(f'辨析词对 {pair_id} 指着不存在的词')
        elif a in names:
            stored[a, b] = f'{hanzi[a]}/{hanzi[b]}'
    # 按词号比，不按汉字：「俩/两」要连到一级的「两」（two），不是四级的「两」（50 克）
    for text, some in (('素材里有、词库里没有（或者连错了行）', {ends: wanted[ends] for ends in wanted.keys() - stored.keys()}),
                       ('词库里有、素材里没有', {ends: stored[ends] for ends in stored.keys() - wanted.keys()})):
        if some:
            found.append(f'辨析词对{text}：{"、".join(sorted(some.values()))}')
    decks = {hanzi_: f'HSK{level} {b["batch"]} {hanzi_}' for level in LEVELS for b in loaded[level] for hanzi_ in (w['hanzi'] for w in b['words'])}
    left = Counter(names[word_id] for word_id, deck in conn.execute('SELECT word_id, source_deck FROM exercise_item') if word_id in names and deck != decks.get(names[word_id]))
    if left:
        found.append(f'还留着别的来源的题：{"、".join(sorted(left))}')
    for table, count in others.items():
        now = conn.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]
        if now != count:
            found.append(f'别的词上的学习记录对不上：{table} 应该剩 {count} 条，现在 {now} 条')
    return found


class Wrong(Exception):
    pass


def switch(db_path, apply=False, tiers_paths=(batches.HSK3_FREQUENCY_TIERS, batches.FREQUENCY_TIERS)):
    """返回 (撤掉的词, 收进批次的词, 新加的词, 另外删掉的词对)，都空就是早就换过了"""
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
            counts, people, others = records(conn, retired)
            print(f'素材：三、四级 {len(sources)} 个词。撤掉 {len(retired)} 个，论文原有、收进批次 {len(adopted)} 个，新加 {len(new)} 个')
            print('撤掉的：' + '、'.join(sorted(retired.values())))
            print(f'这些词上的学习记录（{people} 个人）：' + '，'.join(f'{table} {n}' for table, n in counts.items()))
            retire(conn, retired)
            adopt(conn, adopted, sources, materials)
            load(conn, loaded, tiers)
            stale = stale_pairs(conn, loaded)
            if stale and 'confusable_exercise_records' in others:
                others['confusable_exercise_records'] -= sum(conn.execute('SELECT COUNT(*) FROM confusable_exercise_records WHERE pair_id = ?', (pair_id,)).fetchone()[0] for pair_id in stale)
            drop_pairs(conn, stale)
            wrong = problems(conn, sources, loaded, others)
            if wrong:
                raise Wrong('\n'.join(wrong))
            print('换完以后各级的词数：' + '，'.join(f'{level} 级 {n}' for level, n in conn.execute(
                'SELECT hsk_level, COUNT(*) FROM word GROUP BY hsk_level ORDER BY hsk_level')) + f'；辨析词对 {conn.execute("SELECT COUNT(*) FROM confusable_pairs").fetchone()[0]} 对')
            if not apply:
                conn.execute('ROLLBACK')
                print('只是试跑，没有改词库。加 --apply 才改')
                return retired, adopted, new, stale
            conn.execute('COMMIT')
        except BaseException:
            if conn.in_transaction:
                conn.execute('ROLLBACK')
            raise
    finally:
        conn.close()
    return retired, adopted, new, stale


def back_up(db_path):
    """备份一份完整的词库，返回备份在哪；已经有备份的不覆盖（那是换大纲以前的样子），返回 None"""
    path = Path(f'{db_path}{BACKUP}')
    if path.exists():
        print(f'已经有备份，不覆盖：{path}')
        return None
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
    return path


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--db', default=str(batches.DB_PATH))
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args(argv)
    if not Path(args.db).exists():
        parser.error(f'没有这个词库：{args.db}')
    backup = back_up(args.db) if args.apply else None
    done = False
    try:
        done = any(switch(args.db, args.apply))
    except Wrong as e:
        print(f'❌ 换完以后核对不对，已经全部退回：\n{e}', file=sys.stderr)
        return 1
    finally:
        # 没改成、或者本来就换过了：这份备份不是「换之前的样子」，留着的话下次真换时会当成是，拿它退回就丢了中间的学习记录
        if backup and not done:
            backup.unlink()
            print(f'没有改词库，备份删掉了：{backup}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
