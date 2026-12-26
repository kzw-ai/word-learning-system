"""一、二级词的学习顺序（方案第 6 节）。用 学习资料制作/.venv/bin/python 运行；教材语料、部件表改了以后重跑。

1. 词频：0.7 × 教材词频 + 0.3 × BCC 词频，各自最小–最大规范化，做法同论文 5.3.1。
   分词用结巴；结巴合在一起、词表里又没有的词（「八点」「喝水」）再按词表拆开，不然「八」「水」会少算很多。
2. 最前面 START 人工排。之后先一级后二级，每一步在词频最高的 WINDOW 个里挑一个：
   词频排位 + 刚学过的部件只见过一次、趁热再见 + 刚学的字带出的词 − 新字多 − 同一个字已经连着带了 3 个词 − 和刚学的字样子像。
3. 挑中的词里，部件或单字本身就是这一级要学、还没学的词，先学那个（口 先于 吃，学 先于 学生）。
产出：词序.csv、词序-摘要.txt
"""
import collections, csv, json, re, sys
from pathlib import Path
import jieba
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[1] / '2_加工结果/一二级'; ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / '学习资料制作' / '工具')); import common
# 排完以后再动的：口（家里几口人）等学过「个」再学，量词先学最常用的；二级开头先学看得见的动作，语法词隔开
AFTER = {'口': '个'}
START2 = '一起 打 快 得 画 次 就 每 过 跟 啊 着 但 但是'.split()
START = '一 二 三 人 我 你 女 好 你好 口 吗 日 是 不 也 他 她 叫 什么 名字 的 这 那 们 我们 有 个 大 小 很 谢谢 再见'.split()
WINDOW, REPEAT, KIN, LOAD, CROWDED = 30, .6, .5, .1, 1
ALIKE = ['买卖', '那哪', '日目', '大太天', '人八', '几九', '千十', '我找', '在再', '问间', '左右', '白百', '午牛', '住往', '小少', '明朋', '第弟', '快块', '请情晴', '喝渴', '个介', '休体', '跑跟', '手毛', '早昨', '末本', '力刀', '拿找', '听吃', '话语说', '晚晴', '楼样', '票要', '黑点', '借错', '读卖', '睡睛', '难准', '远近']
ALIKE_GAP = 6
han = lambda s: ''.join(re.findall(r'[\u4e00-\u9fff]', s))
# 部件写在左边、底下时的变体 → 单独成字时的写法
WHOLE = dict(zip('氵扌亻讠忄钅饣纟犭灬刂⺮艹礻衤𧾷', '水手人言心金食糸犬火刀竹艸示衣足'))

rows = [(han(r['hanzi']), r['pinyin'], int(r['level'][0])) for r in csv.DictReader(open(HERE / '新大纲词表-第三方整理.csv', encoding='utf-8-sig')) if r['level'][0].isdigit()]
level, pinyin = {}, {}
for w, p, lv in rows:
    if w and w not in level: level[w], pinyin[w] = lv, p
vocab, longest = set(level), max(map(len, level))
targets = [w for w in level if level[w] <= 2]
PARTS = json.load(open(HERE / '部件/部件-371字.json', encoding='utf-8'))
def parts(c): return {WHOLE.get(p['part'], p['part']) for p in PARTS[c]['parts'] if p['role'] in ('meaning', 'sound')} - {c}
uses = collections.Counter(p for c in PARTS for p in parts(c))

def split(tok):
    """词表里没有的词，从左到右按最长的词表词拆开；拆不动的字单独算"""
    out, i = [], 0
    while i < len(tok):
        n = next((n for n in range(min(longest, len(tok) - i), 0, -1) if tok[i:i + n] in vocab), 1)
        out.append(tok[i:i + n]); i += n
    return out

def book_counts():
    for w in vocab: jieba.add_word(w)
    books = {}
    for f in sorted((ROOT / '学习资料制作/1_源数据/教材语料/一二级').glob('*课文语料.txt')):
        lines = [l for l in f.read_text(encoding='utf-8').splitlines()[1:] if l and not l.startswith('#')]
        text = '\n'.join(re.sub(r'^[^：，。？！]{1,8}：', '', l) for l in lines)   # 说话人不算
        books[f.name.removesuffix(' 课文语料.txt')] = collections.Counter(t for tok in jieba.cut(text) if han(tok) for t in ([tok] if tok in vocab else split(han(tok))))
    return books

def ordered(score):
    out, seen, first_at, met = [], set(), {}, collections.Counter()
    def add(w):
        if w in out: return
        for x in sorted((x for c in w if c not in seen for x in {c, *parts(c)} if x != w and x in level and level[x] <= level[w] and x not in out), key=lambda x: -score[x]): add(x)
        out.append(w)
        for c in w:
            if c not in seen:
                seen.add(c)
                for p in parts(c): first_at.setdefault(p, len(out)); met[p] += 1
    for w in START: add(w)
    for lv in (1, 2):
        rank = sorted((w for w in targets if level[w] == lv), key=lambda w: -score[w])
        while left := [w for w in rank if w not in out][:WINDOW]:
            n, recent = len(out), out[-10:]
            def value(w):
                fresh = set(w) - seen; v = 1 - left.index(w) / WINDOW - LOAD * len(fresh)
                v += REPEAT * any(met[p] == 1 and uses[p] > 1 and 3 <= n - first_at[p] <= 15 for c in fresh for p in parts(c))
                kin = max((sum(c in x for x in recent) for c in w), default=0)
                v += KIN if len(w) > 1 and kin in (1, 2) else 0
                v -= CROWDED * (kin >= 3)
                v -= CROWDED * any(c in g and any(d != c and d in x for x in out[-ALIKE_GAP:] for d in g) for g in ALIKE for c in fresh)
                return v
            add(max(left, key=value))
    for w, x in AFTER.items():
        out.remove(w); out.insert(out.index(x) + 1, w)
    n = next(i for i, w in enumerate(out) if level[w] == 2)
    assert set(out[n:n + len(START2)]) == set(START2), out[n:n + len(START2)]   # 只在这几个里换先后，后面的不动
    out[n:n + len(START2)] = START2
    return out, first_at, met

if __name__ == '__main__':
    books = book_counts(); counts = sum(books.values(), collections.Counter()); bcc = common.bcc_counts()
    def norm(d):
        xs = [d.get(w, 0) for w in targets]; lo, hi = min(xs), max(xs)
        return {w: (d.get(w, 0) - lo) / (hi - lo) for w in targets}
    tb, bc = norm(counts), norm(bcc); score = {w: .7 * tb[w] + .3 * bc[w] for w in targets}
    order, first_at, met = ordered(score); assert len(order) == len(set(order)) == len(targets)
    with open(HERE / '词序.csv', 'w', newline='', encoding='utf-8-sig') as f:
        out = csv.writer(f); out.writerow(['序', '词', '拼音', '级别', '分数', '教材次数', '几本教材有', 'BCC'])
        for i, w in enumerate(order, 1): out.writerow([i, w, pinyin[w], level[w], round(score[w], 5), counts[w], sum(c[w] > 0 for c in books.values()), bcc.get(w, 0)])
    pos = {w: i for i, w in enumerate(order)}; total = sum(counts[w] for w in targets)
    late = [(w, x) for w in order for c in w for x in parts(c) | {c} if x in pos and level[x] <= level[w] and pos[x] > pos[w]]
    text = f'教材 {len(books)} 本：' + '，'.join(f'{b} {sum(c.values())} 词' for b, c in books.items())
    text += '\n学完前 N 个词认得教材里多少：' + '，'.join(f'{n}：{100 * sum(counts[w] for w in order[:n]) / total:.0f}%' for n in (32, 50, 100, 150, 300))
    text += f'\n部件字、单字排在用它的词后面：{len(late)} 处 {late}\n教材里没出现的：{"、".join(w for w in targets if not counts[w])}\n'
    text += '\n'.join(f'{i + 1:>3}  ' + '、'.join(order[i:i + 20]) for i in range(0, len(order), 20)) + '\n'
    (HERE / '词序-摘要.txt').write_text(text, encoding='utf-8'); print(text)
