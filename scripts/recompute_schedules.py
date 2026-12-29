#!/usr/bin/env python3
"""按作答历史重算每个「学习者 × 词」的下次复习时间、复习次数和连对连错（app_phase.reschedule_word 的算法）。

2026-12-20 起日程完全由作答历史推出：每交一道题都按这个词的全部作答重排，补传、乱序到达的作答也一样。
以前遇到「这个词已有更新的会话作答」就不重排，旧会话晚到的错题可能让推算已经回底、库里的日程还在几个月后；
这样的词在到期列表里看不见，等不到下一次作答来纠正。这个脚本把库里已有的日程一次性对齐。

做法：
- 先把库拷到临时文件（SQLite 备份接口，读的时候别的进程照常写），在副本上导入 app_phase、算出结果。
  导入 app_phase 会像后端启动一样迁移那个库（补列，并按本目录的素材同步题库），所以只在副本上导入；
  导入前后比对副本的素材表，素材被同步改动过（脚本所在代码的素材和这个库不是同一版）就中止：
  题库决定「哪些题型要练」，用别的版本的素材算出的日程不适用于这个库。先部署、重启后端，再在服务器上跑。
- 原库只在 --apply 时写：拿写锁，先核对原库的素材和拷贝时一样（不一样整批不写），再逐行附条件：
  这一行和这个词的作答历史（会话、档位、每条作答的全部字段）在拷贝之后都没变过才写，变过的跳过并报出来
  （学习者又交了作答等，下次交作答时会自己按历史排）。

和库里差不到 1 分钟的日程不算不一致（以前巩固期从排期那一刻起算，现在从最后一次作答的时间起算，只差几毫秒）。
没有作答记录的行不动。有作答却没有进度行的「学习者 × 词」只列出来（另行处理）。

用法：
    python3 scripts/recompute_schedules.py --db <库路径>            # 只列出，不写任何库
    python3 scripts/recompute_schedules.py --db <库路径> --apply    # 写入

在生产库上 --apply 前先备份数据库，并且先问过作者（改的是学习者的数据）。
"""
from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import sqlite3
import sys
import tempfile
from contextlib import closing
from datetime import timedelta
from pathlib import Path
from urllib.parse import quote

PROJECT_ROOT = Path(__file__).resolve().parent.parent
TOLERANCE = timedelta(minutes=1)
# 拷贝之后这些列没变，才认为这一行没被改过
GUARD_COLUMNS = ('user_id', 'word_id', 'updated_at', 'total_attempts', 'next_review_suggested', 'review_count',
                 'consecutive_correct', 'consecutive_incorrect')
# 决定「这个词要练哪些题型」的素材表（question_requirements 用到的）
MATERIAL_TABLES = ('word', 'character', 'collocation', 'example', 'exercise_item')


def sqlite_datetime(value):
    """SQLAlchemy 存 SQLite DATETIME 的格式"""
    return value.strftime('%Y-%m-%d %H:%M:%S.%f') if value is not None else None


def material_digest(conn):
    """素材表的指纹（全部行）：导入 app_phase 前后不同，说明按本目录的素材同步过题库"""
    digest = hashlib.sha256()
    for table in MATERIAL_TABLES:
        digest.update(table.encode())
        try:
            for row in conn.execute(f'SELECT * FROM {table} ORDER BY rowid'):
                digest.update(repr(row).encode())
        except sqlite3.Error as e:
            digest.update(f'missing: {e}'.encode())
    return digest.hexdigest()


def history_fingerprint(conn, user_id, word_id):
    """这个「学习者 × 词」的作答历史的指纹：每节会话的编号、档位、取这一轮的时间、判不了分的题，每条作答推算用到的字段（review_state 读的）。
    会影响推算的变化（新作答、补写档位、会话换了主人、作答被改过）都会改变它"""
    digest = hashlib.sha256()
    for row in conn.execute("""
        SELECT ls.id, ls.session_id, ls.initial_level, ls.round_started_at, ls.unjudged, er.id, er.question_id, er.question_type, er.is_correct,
               er.answered_at, er.created_at, er.hesitation_count, er.response_time_seconds, er.confidence_level,
               er.tz_offset
        FROM learning_session ls LEFT JOIN exercise_record er ON er.session_id = ls.session_id
        WHERE ls.user_id = ? AND ls.word_id = ? ORDER BY ls.id, er.id
    """, (user_id, word_id)):
        digest.update(repr(row).encode())
    return digest.hexdigest()


def main(argv):
    parser = argparse.ArgumentParser(description='按作答历史重算复习日程', allow_abbrev=False)  # --ap 之类不算 --apply
    parser.add_argument('--db', required=True, help='数据库路径')
    parser.add_argument('--apply', action='store_true', help='写入（默认只列出）')
    args = parser.parse_args(argv)
    source = Path(args.db).resolve()
    if not source.is_file():
        print(f'找不到数据库 {source}', file=sys.stderr)
        return 2

    workdir = Path(tempfile.mkdtemp(prefix='recompute-schedules-'))
    try:
        copy = workdir / 'copy.db'
        with closing(sqlite3.connect(f'file:{quote(str(source))}?mode=ro', uri=True)) as src, \
                closing(sqlite3.connect(copy)) as dst:
            src.backup(dst)
        # 拷贝时每行的原值和历史指纹（导入 app_phase 之前读）：写回原库时用来判断改没改过
        with closing(sqlite3.connect(copy)) as conn:
            for table, needed in (('exercise_record', {'answered_at', 'tz_offset'}), ('learning_session', {'round_started_at', 'unjudged'})):
                if not needed <= {row[1] for row in conn.execute(f'PRAGMA table_info({table})')}:
                    print(f"这个库的 {table} 还没补 {'、'.join(sorted(needed))} 列：先部署新代码、重启后端，再运行", file=sys.stderr)
                    return 3
            guards = {row[0]: row[1:] for row in conn.execute(
                f"SELECT id, {', '.join(GUARD_COLUMNS)} FROM user_progress")}
            histories = {row_id: history_fingerprint(conn, guard[0], guard[1]) for row_id, guard in guards.items()}
            materials_before = material_digest(conn)

        os.environ['WORDS_DB_PATH'] = str(copy)
        sys.path.insert(0, str(PROJECT_ROOT))
        import app_phase as m  # noqa: E402  路径要在导入前设好

        with closing(sqlite3.connect(copy)) as conn:
            if material_digest(conn) != materials_before:
                print('素材和这个库不是同一版（导入 app_phase 时按本目录的素材同步过题库）：算出的日程不适用于这个库。'
                      '先部署新代码、重启后端，再在服务器上对线上库运行', file=sys.stderr)
                return 3
        if m.spaced_repetition is None:
            print('自适应引擎没加载（缺 numpy？），巩固期的日程算不了，不运行', file=sys.stderr)
            return 2
        changes = []
        with m.app.app_context():
            for progress in m.UserProgress.query.order_by(m.UserProgress.id).all():
                state = m.review_state(progress.user_id, progress.word_id)
                if state is None:
                    continue
                old = (progress.next_review_suggested, progress.review_count,
                       progress.consecutive_correct, progress.consecutive_incorrect)
                new_next, new_count = m.planned_review(state, old[0])
                new = (new_next, new_count) + tuple(state['current_streaks'])
                moved = old[0] is None or abs(new_next - old[0]) > TOLERANCE
                if moved or new[1:] != old[1:]:
                    changes.append((progress.id, progress.user_id, progress.word_id, old, new, state['completed']))
            orphans = m.db.session.execute(m.text("""
                SELECT ls.user_id, ls.word_id, COUNT(*)
                FROM learning_session ls JOIN exercise_record er ON er.session_id = ls.session_id
                WHERE NOT EXISTS (SELECT 1 FROM user_progress up
                                  WHERE up.user_id = ls.user_id AND up.word_id = ls.word_id)
                GROUP BY ls.user_id, ls.word_id ORDER BY ls.user_id, ls.word_id
            """)).fetchall()

        for row_id, user_id, word_id, old, new, completed in changes:
            phase = '巩固期' if completed else '学习期'
            print(f'user_progress #{row_id}  {user_id}  词 {word_id}（{phase}）：'
                  f'日程 {old[0]} → {new[0]}；次数 {old[1]} → {new[1]}；连对连错 {old[2:]} → {new[2:]}')
        print(f'共 {len(changes)} 行要改')
        for user_id, word_id, answers in orphans:
            print(f'有作答、没有进度行：{user_id}  词 {word_id}（{answers} 条作答）')
        if orphans:
            print(f'共 {len(orphans)} 个「学习者 × 词」没有进度行（这个脚本不建，另行处理）')

        if not args.apply:
            if changes:
                print('加 --apply 才写入（没有写任何库）')
            return 0
        if not changes:
            return 0
        written, skipped = 0, []
        with closing(sqlite3.connect(source, timeout=30)) as conn:
            try:
                conn.execute('BEGIN IMMEDIATE')  # 拿写锁：比对和写入之间不会插进别的作答
                if material_digest(conn) != materials_before:
                    # 拷贝之后原库的素材变了（同步了题库等）：算出的日程不适用了
                    conn.rollback()
                    print('拷贝之后原库的素材变了：没有写入。重新运行这个脚本', file=sys.stderr)
                    return 3
                now = sqlite_datetime(m.datetime.utcnow())
                where = ' AND '.join(f'{column} IS ?' for column in GUARD_COLUMNS)
                for row_id, user_id, word_id, _old, new, _completed in changes:
                    if history_fingerprint(conn, user_id, word_id) != histories[row_id]:
                        skipped.append((row_id, user_id, word_id))
                        continue
                    cursor = conn.execute(
                        'UPDATE user_progress SET next_review_suggested = ?, review_count = ?, '
                        f'consecutive_correct = ?, consecutive_incorrect = ?, updated_at = ? WHERE id = ? AND {where}',
                        (sqlite_datetime(new[0]), new[1], new[2], new[3], now, row_id, *guards[row_id]))
                    if cursor.rowcount:
                        written += 1
                    else:
                        skipped.append((row_id, user_id, word_id))
                conn.commit()
            except BaseException:
                conn.rollback()
                raise
        print(f'已写入 {written} 行')
        for row_id, user_id, word_id in skipped:
            print(f'跳过 user_progress #{row_id}  {user_id}  词 {word_id}：拷贝之后改过（又交了作答、补写了档位等），'
                  f'下次交作答时会自己按历史排')
        return 0
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
