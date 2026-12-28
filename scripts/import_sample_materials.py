#!/usr/bin/env python3
"""Install the sample learning materials (data/sample_materials/, 100 words from HSK 1 to 4) for local use.

    python3 scripts/import_sample_materials.py

It creates words_extended.db if there is none. Running it again only brings the sample words up to date.

样例是从正式素材里挑出来的，由 学习资料制作/工具/生成样例.py 生成。这里把它放到正式素材该在的位置（data/learning_materials/，不提交），
再按平时的办法导入，所以后端、接口、页面都不用分「样例」和「正式」。
下面两种情况什么都不动、直接停：那个位置已经有别的素材（作者的电脑、服务器）；词库里有样例以外的词。
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import shutil
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SAMPLE = ROOT / 'data' / 'sample_materials'
MATERIALS = ROOT / 'data' / 'learning_materials'
# 装过样例的记号：有它，下面几个文件就是上次装的，可以换
MARKER = MATERIALS / '.sample'
PLACES = {
    'hsk3.json': MATERIALS / 'hsk3' / '样例.json',
    'hsk4.json': MATERIALS / 'hsk4' / '样例.json',
    'word_questions.json': MATERIALS / 'hsk12' / '词的题目.json',
    'collocation_pinyin.json': MATERIALS / '搭配拼音.json',
}
sys.path[:0] = [str(ROOT), str(ROOT / 'scripts')]
import import_hsk4_batches as batches  # noqa: E402
import import_hsk12  # noqa: E402


# 样例的词在归属表里的批次名（各文件的 batch 都是「样例」）
OWNERS = {batches.HSK12_OWNER + '样例', batches.owner_name(3, '样例'), batches.owner_name(4, '样例')}


def read(name):
    return json.loads((SAMPLE / name).read_text(encoding='utf-8'))


def other_materials():
    """正式素材的位置上不是我们放的文件。只看 .json：访达、资源管理器会往文件夹里放 .DS_Store、Thumbs.db"""
    found = [path for folder in ('hsk12', 'hsk3', 'hsk4') for path in sorted((MATERIALS / folder).glob('*.json'))]
    found += [path for path in (PLACES['collocation_pinyin.json'],) if path.exists()]
    return [path for path in found if not (MARKER.exists() and path in PLACES.values())]


def demo_word(conn):
    """空库里自带的示范词（app_phase.add_demo_word）的词号；没有为 None"""
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'exercise_item'").fetchone():
        return None  # 2.1 版以前建的库
    owned = batches.owners(conn, 'word')
    return next((word_id for (word_id,) in conn.execute("SELECT DISTINCT word_id FROM exercise_item WHERE source_deck = '示范词'") if word_id not in owned), None)


def other_words(db_path, beginners, others):
    """词库里样例和示范词以外的词。以前装的样例里有、现在撤掉了的不算"""
    if not Path(db_path).exists():
        return []
    with contextlib.closing(sqlite3.connect(db_path)) as conn:
        if not {'word', 'character'} <= {name for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}:
            return []
        ours = {word_id for word_id, owner in batches.owners(conn, 'word').items() if owner in OWNERS} | {demo_word(conn)}
        return [hanzi for side, names in ((True, beginners), (False, others))
                for hanzi, word_id in batches.hanzi_map(conn, beginner=side).items() if hanzi not in names and word_id not in ours]


def remove_demo_word(conn):
    """有人已经学过它就留着"""
    word_id = demo_word(conn)
    used = [('user_progress', 'word_id'), ('learning_session', 'word_id'), ('extra_exercise_record', 'word_id'), ('user_profile', 'current_word_id')]
    if word_id is None or any(conn.execute(f'SELECT 1 FROM {table} WHERE {column} = ?', (word_id,)).fetchone() for table, column in used):
        return
    conn.execute('DELETE FROM adaptive_recommendation WHERE target_word_id = ?', (word_id,))
    for table in ('exercise_item', 'example', 'collocation', 'character'):
        conn.execute(f'DELETE FROM {table} WHERE word_id = ?', (word_id,))
    conn.execute('DELETE FROM word WHERE id = ?', (word_id,))


def main():
    found = other_materials()
    if found:
        print(f'data/learning_materials/ already has other materials ({found[0].relative_to(ROOT)}). Nothing was changed.', file=sys.stderr)
        return 1
    beginner, third, fourth = read('hsk1-2.json'), read('hsk3.json'), read('hsk4.json')

    db_path = os.environ.get('WORDS_DB_PATH') or str(ROOT / 'words_extended.db')
    beginners, others = {w['hanzi'] for w in beginner['words']}, {w['hanzi'] for w in third['words'] + fourth['words']}
    extra = other_words(db_path, beginners, others)
    if extra:
        print(f'{db_path} already has {len(extra)} word(s) that are not in the sample ({", ".join(extra[:5])}{"…" if len(extra) > 5 else ""}). '
              'Nothing was changed. Rename or delete that file, then run this again.', file=sys.stderr)
        return 1

    MATERIALS.mkdir(parents=True, exist_ok=True)
    MARKER.write_text('Installed by scripts/import_sample_materials.py\n', encoding='utf-8')
    for name, place in PLACES.items():
        place.parent.mkdir(exist_ok=True)
        shutil.copyfile(SAMPLE / name, place)

    # 导入后端就会建表、导入三、四级的批次；启动日志只在出错时打印
    log = io.StringIO()
    with contextlib.redirect_stdout(log):
        import app_phase  # noqa: F401
    batches.in_transaction(db_path, remove_demo_word)
    import_hsk12.import_words(db_path, beginner)
    import_hsk12.import_pairs(db_path, beginner['confusable_pairs'])
    # 三、四级的词对里有一、二级的词（并 / 和）：两边的词都进库以后再连一遍
    for level in (3, 4):
        batches.import_pairs_into(db_path, level=level)

    with contextlib.closing(sqlite3.connect(db_path)) as conn:
        words = [len(wanted & set(batches.hanzi_map(conn, beginner=side))) for wanted, side in ((beginners, True), (others, False))]
        levels = dict(conn.execute('SELECT hsk_level, COUNT(*) FROM word GROUP BY hsk_level'))
        pairs = conn.execute('SELECT COUNT(*) FROM confusable_pairs').fetchone()[0]
    wanted_pairs = sum(len(b['confusable_pairs']) for b in (beginner, third, fourth))
    if words != [len(beginners), len(others)] or pairs < wanted_pairs:
        print(f'{log.getvalue()}\nThe import is incomplete: {sum(words)} of {len(beginners) + len(others)} words, {pairs} of {wanted_pairs} pairs.', file=sys.stderr)
        return 1
    print(f'Ready: {sum(words)} sample words (' + ', '.join(f'HSK {level}: {levels.get(level, 0)}' for level in (1, 2, 3, 4))
          + f') and {pairs} pairs of confusable words are in {db_path}.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
