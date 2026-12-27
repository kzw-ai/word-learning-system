"""新大纲三、四级词的学习顺序和高、中、低频三档（论文 5.3.1）：0.7 × 教材词频 + 0.3 × BCC 词频，各自最小–最大规范化，按总分排，每一级三等分。
学习资料制作/.venv/bin/python 排词序.py    先跑 并入.py。教材用三、四级的 13 本（同 step1_frequency.py），BCC 用多领域总表
产出：data/hsk3_frequency_tiers.csv、data/hsk4_frequency_tiers.csv（应用启动时照它写每个词的级别、排名、档位，提交在仓库里），词序-三四级.csv（带分数，给人看）
和旧大纲那次不同的地方：分词先按大纲的词切（难度.py），「一块儿、的话」这些结巴不认识的词才数得到。"""
import collections, csv, json, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; W = CODE.parents[1]; HERE = W / '2_加工结果/三四级补词'; DATA = Path(sys.argv[1]) if len(sys.argv) > 1 else W.parent / 'data'
sys.path[:0] = [str(CODE), str(W / '工具')]
import common, 难度
# 同一个写法在一、二级教另一个读音或意思的：词频是合在一起的，按这个意思大约占的份量折算（估计的，只影响先学后学）
SHARE = {'得': .1, '还': .05, '长': .35, '只': .7, '过去': .5, '会': .02, '地': .15, '等': .4, '两': .005, '着': .03, '啊': .15}
# 每一级最前面几个词人工排：按词频，三级第一个是「把」、四级是「而」，新来的人第一个词就学虚词不合适。都是高频档里意思具体的
START = {3: '生活 国家 地方 礼物 世界 文化'.split(), 4: '家庭 父母 幸福 活动 教育 成功'.split()}
level = json.loads((HERE / '并入报告.json').read_text())['level']
counts = collections.Counter()
for w in level: 难度.jieba.add_word(w)
for _, text in common.textbook_texts(): counts.update(难度.words(text))
bcc = common.bcc_counts()
for l in (3, 4):
    ws = [w for w in level if level[w] == l]
    def norm(c):
        xs = {w: c.get(w, 0) * SHARE.get(w, 1) for w in ws}; lo, hi = min(xs.values()), max(xs.values())
        return {w: (x - lo) / (hi - lo) for w, x in xs.items()}
    a, b = norm(counts), norm(bcc); score = {w: .7 * a[w] + .3 * b[w] for w in ws}
    order = sorted(ws, key=lambda w: (w not in START[l], START[l].index(w) if w in START[l] else 0, -score[w], w)); n = len(order); tier = lambda i: '高频' if i <= round(n / 3) else '中频' if i <= round(2 * n / 3) else '低频'
    with open(DATA / f'hsk{l}_frequency_tiers.csv', 'w', newline='', encoding='utf-8') as f:
        out = csv.writer(f, lineterminator='\n'); out.writerow(['rank', 'word', 'tier']); out.writerows([i, w, tier(i)] for i, w in enumerate(order, 1))
    with open(HERE / f'词序-{"三四"[l - 3]}级.csv', 'w', newline='', encoding='utf-8-sig') as f:
        out = csv.writer(f); out.writerow(['序', '词', '档', '总分', '教材次数', 'BCC']); out.writerows([i, w, tier(i), round(score[w], 5), counts[w], bcc.get(w, 0)] for i, w in enumerate(order, 1))
    print(l, n, 'not in the textbooks', sum(not counts[w] for w in ws), '|', ' '.join(order[:60])); print('   last', ' '.join(order[-30:]))
