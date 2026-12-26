"""分批：把还没做的四级词排进第 02 批及以后，写出各批的 词表.txt（制作流程 第 1 步）。

- 每批约 10 个目标词。论文 5.2 节「每次学习安排相当的高频词、中频词、低频词」：三档各自均匀摊到每一批，
  档内按加权词频从高到低，所以高频词先做。
- 跳过：已写进某一批词表的词、论文词库（words_extended.db）里已有材料的词。
- 入选的易混淆词（第 2 步）排在它的目标词后面，单独学习（论文 2.2.4）；已在前面出现过的不再加。
- 论文词库里的词要参与辨析时（它是有入选易混淆词的四级词，或是易混淆词），注释标「只做辨析」排进来：
  走第 3–5 步给辨析题提供例句，不重做学习材料。

用法：学习资料制作/.venv/bin/python 学习资料制作/工具/plan_batches.py          # 只打印计划
      学习资料制作/.venv/bin/python 学习资料制作/工具/plan_batches.py --write  # 写出词表.txt，已有的批次不动
要先对这些词跑完第 2 步；有词没有第 2 步结果时只报出来，不写。
"""
import collections
import csv
import math
import re
import sqlite3
import sys

import common
import step2_confusables

PER_BATCH = 10
TIERS = ('高频', '中频', '低频')
DB = common.W.parent / 'words_extended.db'


def db_words():
    """论文词库里的词（按 character.id 的顺序拼字，同导入脚本）"""
    chars = {}
    with sqlite3.connect(DB) as conn:
        for word_id, ch in conn.execute(f'''SELECT word_id, character FROM character JOIN word ON word.id = word_id
                                            WHERE {common.NOT_BEGINNER} ORDER BY word_id, character.id'''):
            chars.setdefault(word_id, []).append(ch)
    return {''.join(cs) for cs in chars.values()}


def hsk4_batch_words():
    """四级各批词表里的词：做三级词时，四级批次里当易混淆词做过的三级词已经有材料"""
    words = set()
    for path in common.REVIEW_HSK4.glob('第*批/词表.txt'):
        for line in path.read_text(encoding='utf-8-sig').splitlines():
            if w := line.partition('#')[0].strip():
                words.add(w)
    return words


def existing_batches():
    """{批号: [词]}：3_审核 下已写好词表的批次"""
    out = {}
    for path in sorted(common.REVIEW.glob('第*批/词表.txt')):
        m = re.fullmatch(r'第(\d+)批', path.parent.name)
        if m:
            out[int(m.group(1))] = step2_confusables.words_from_args([path.parent.name])
    return out


def plan():
    """返回 (新批次 [(批名, [(词, 注释)])], 缺第 2 步结果的词)"""
    rows = list(csv.DictReader(open(common.TIERS_CSV, encoding='utf-8-sig')))
    done = existing_batches()
    # 系统里已有材料的词：论文词库；做三级词时还有四级批次里做过的（多是四级词的易混淆词）
    in_db = db_words() | (hsk4_batch_words() if common.TARGET_LEVEL != 4 else set())
    placed = {w for words in done.values() for w in words}
    done_words = set(placed)
    # 论文词库里的四级词只在有入选易混淆词时排进来（只做辨析）
    todo = [r for r in rows if r['word'] not in placed and (r['word'] not in in_db or step2_confusables.selected(r['word']))]
    n_batches = math.ceil(len(todo) / PER_BATCH)
    batches = [[] for _ in range(n_batches)]
    for tier in TIERS:
        words = [r for r in todo if r['tier'] == tier]  # 词频表已按加权词频排好
        for k, r in enumerate(words):
            batches[int((k + 0.5) * n_batches / len(words))].append((r['word'], tier))
    placed |= {r['word'] for r in todo}
    pair_only = f'；{"论文词库" if common.TARGET_LEVEL == 4 else "系统里"}已有材料，{step2_confusables.PAIR_ONLY}'

    analysed = {r['target'] for r in csv.DictReader(open(step2_confusables.RESULT, encoding='utf-8'))} \
        if step2_confusables.RESULT.exists() else set()
    # 论文词库里的词也要先跑第 2 步，才知道它要不要只做辨析
    missing = [r['word'] for r in rows if r['word'] not in done_words | analysed]
    levels = common.hsk_levels()
    first = max(done, default=0) + 1

    def confusables_of(word):
        """word 的入选易混淆词里还没排进任何一批的，作为词表行（排在 word 后面）"""
        lines = []
        for c in step2_confusables.selected(word):
            if c not in placed:
                placed.add(c)
                note = f'{word}的易混淆词（{common.LEVEL_NAMES[levels[c] - 1]}级）'
                lines.append((c, note + (pair_only if c in in_db else '')))
        return lines

    # 已写好的批次里的目标词，规则更新后新入选的易混淆词：补进第一个新批次；没有新目标词时单独成一批
    extra = [line for word in sorted(done_words) for line in confusables_of(word)]
    if extra and not batches:
        batches.append([])
    out = []
    for i, targets in enumerate(batches):
        lines = list(extra) if i == 0 else []
        for word, tier in targets:
            lines.append((word, tier + (pair_only if word in in_db else '')))
            lines += confusables_of(word)
        out.append((f'第{first + i:02d}批', lines))
    # 每一对入选的易混淆词，两个词都要排进某一批，否则第 6 步做不了这一对
    unplaced = [f"{r['target']} → {r['confused_with']}" for r in step2_confusables.selected_rows()
                if not missing and not {r['target'], r['confused_with']} <= placed]
    if unplaced:
        raise SystemExit(f'有入选的易混淆词对没排进任何一批：{"、".join(unplaced)}')
    return out, missing


def write(batches):
    for name, lines in batches:
        path = common.REVIEW / name / '词表.txt'
        path.parent.mkdir(parents=True, exist_ok=True)
        text = [f'# {name[:1]} {name[1:-1]} 批（# 后面是注释）。易混淆词排在目标词之后，单独学习（论文 2.2.4）。']
        text += [f'{w}{" " * max(1, 7 - 2 * len(w))}# {note}' for w, note in lines]
        path.write_text('\n'.join(text) + '\n', encoding='utf-8')


if __name__ == '__main__':
    batches, missing = plan()
    for name, lines in batches:
        tiers = collections.Counter(note[:2] for _, note in lines if note[:2] in TIERS)
        print(f"{name}（{'、'.join(f'{t}{tiers[t]}' for t in TIERS)}）：{' '.join(w for w, _ in lines)}")
    notes = [note for _, lines in batches for _, note in lines]
    only = sum(step2_confusables.PAIR_ONLY in n for n in notes)
    targets = sum(n[:2] in TIERS and step2_confusables.PAIR_ONLY not in n for n in notes)
    print(f'共 {len(batches)} 批：新做目标词 {targets} 个、易混淆词 {len(notes) - targets - only} 个，'
          f'论文词库里只做辨析的 {only} 个')
    if missing:
        print(f'⚠️ 还有 {len(missing)} 个词没跑第 2 步，先跑完再写：{" ".join(missing[:20])}{" …" if len(missing) > 20 else ""}')
    elif '--write' in sys.argv:
        write(batches)
        print('已写出词表.txt')
