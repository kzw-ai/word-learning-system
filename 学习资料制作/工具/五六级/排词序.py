"""新大纲五级词的学习顺序和高、中、低频三档，办法同三、四级（三四级补词/排词序.py，论文 5.3.1）：0.7 × 教材 + 0.3 × BCC 词频，
各自最小–最大规范化，按总分排，三等分。教材次数（这个词在几句课文里出现）和 BCC 词频都从备料里取，备料.py 已经数好了。
  python3 学习资料制作/工具/五六级/排词序.py [学习资料制作 在哪] [输出文件]
产出：data/hsk5_frequency_tiers.csv（应用启动时照它写五级词的排名、档位，提交在仓库里；格式同三、四级的）。
这张表只管五级：写法和低级词一样的（喂 wèi 喂饭）在表里说的是五级教的那个，应用按级别分开找词，不会写到低级那一行上。"""
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
# 写法和低级词一样的：两份词频都把几个意思合在一起数，按五级这个意思大约占的份量折算（估计的，只影响先学后学）。
# 词表.csv 的 twin 列有内容的都要写在这里，少一个就报错
SHARE = {'本': .1, '好': .005, '看': .01, '喂': .4, '别': .02, '面': .1, '头': .02, '才': .02, '为': .02, '行': .1,
         '背': .5, '当': .05, '倒': .3, '量': .6, '数': .3}
# 最前面几个人工排，都是高频档里意思具体的：按词频，头一个是「精神」，接着就是「所、以、其、便」这样的虚词，刚到五级第一个词就学它不合适
START = '老板 心理 情绪 产品 享受 充满'.split()


def main(made=ROOT / '学习资料制作', out=ROOT / 'data/hsk5_frequency_tiers.csv'):
    here = Path(made) / '2_加工结果/五六级'
    skip = json.loads((Path(made) / '工具/五六级/特殊词.json').read_text(encoding='utf-8'))['skip']
    with open(here / '词表.csv', encoding='utf-8') as f:
        rows = [r for r in csv.DictReader(f) if r['level'] == '5' and f"5|{r['word']}" not in skip]
    counted = {}
    for path in [*sorted((here / '试点').glob('试?-备料.json')), *sorted((here / '批次').glob('五级*/备料.json'))]:
        for x in json.loads(path.read_text(encoding='utf-8'))['words']:
            counted[x['word']] = x['textbook_total'], x['bcc']
    words = [r['word'] for r in rows]
    if gone := sorted(set(words) ^ set(counted)):
        raise SystemExit(f'词表和备料对不上：{gone}')
    if gone := sorted({r['word'] for r in rows if r['twin']} ^ set(SHARE)):
        raise SystemExit(f'写法和低级词一样的词和 SHARE 对不上：{gone}')

    if gone := set(START) - set(words):
        raise SystemExit(f'START 里有不是五级的词：{gone}')

    def scaled(k):
        xs = {w: counted[w][k] * SHARE.get(w, 1) for w in words}
        low, high = min(xs.values()), max(xs.values())
        return {w: (x - low) / (high - low) for w, x in xs.items()}

    book, bcc = scaled(0), scaled(1)
    score = {w: .7 * book[w] + .3 * bcc[w] for w in words}
    order = sorted(words, key=lambda w: (w not in START, START.index(w) if w in START else 0, -score[w], w))
    n = len(order)
    with open(out, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f, lineterminator='\n')
        w.writerow(['rank', 'word', 'tier'])
        w.writerows([i, word, '高频' if i <= round(n / 3) else '中频' if i <= round(2 * n / 3) else '低频'] for i, word in enumerate(order, 1))
    print(n, 'words, not in the textbooks', sum(not counted[w][0] for w in words), '|', ' '.join(order[:80]))
    print('last', ' '.join(order[-30:]), '| twins', {w: order.index(w) + 1 for w in SHARE})


if __name__ == '__main__':
    main(*sys.argv[1:])
