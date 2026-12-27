"""句子复杂度（论文 5.3.2，附录 L、M）：句中每个词的复杂度相加；词的复杂度 = 1 / log(BCC 词频)，再规范化到 0 到 1。教材句和自编句用同一把尺子。
分词：结巴切完以后，切出来的不是大纲里的词、但能拆成大纲里的词的再拆开（太热 → 太、热；写错 → 写、错）。不拆的话，常用词连在一起会被当成生僻词，
「今天太热了，我想喝水。」算出来比四级课文还难。词频表里没有的词，按各个字相加。"""
import functools, json, re, sys
from pathlib import Path
W = Path(__file__).resolve().parents[2]; sys.path.insert(0, str(W / '工具'))
import pickle
OUT = W / '2_加工结果/三四级补词'
LEVEL = json.loads((OUT / '等级.json').read_text())
# 大纲里没有单列、或者只列了更难的意思，一、二级就天天用的（白色、绿色、说话、画画儿都在二级以内）
LEVEL.update({w: 2 for w in ('没', '儿', '点儿', '哪儿', '这儿', '那儿', '话', '白', '绿', '妈', '爸', '玩儿', '花儿', '画儿', '画画儿', '度')})
APART = {'都会', '不下', '就是', '别看', '不上', '还会', '也会', '再见面', '花都', '还要', '才能', '得了', '从头', '不准', '没收', '不算', '一瓶', '写作文', '在线'}  # 结巴当成一个词（大都会、不下于），例句里几乎都是两个词
CACHE = OUT / '缓存.pickle'  # 词频表、词典读一次要半分钟，存下来；改了源数据就删掉它重建


def cached(name, make):
    data = pickle.loads(CACHE.read_bytes()) if CACHE.exists() else {}
    if name not in data:
        data[name] = make(); CACHE.write_bytes(pickle.dumps(data))
    return data[name]


def _names():
    """人名、地名（词典里每个读音都是大写开头的）：不拆，也不算超级别（上海不能拆成「上、海」）"""
    import common
    return {w for w, es in common.cedict().items() if len(w) > 1 and w not in LEVEL and w not in APART and all(e['pinyin'][:1].isupper() for e in es) and w[-1] != '人' and w[0] != '周'}  # 西方人、周六照常拆


def _complexity():
    import common
    return common.word_complexity()


FIXED = {**{x + t: (x, t) for x in '王李张' for t in ('先生', '老师', '女士', '医生', '经理')}, '十分钟': ('十', '分钟'), '几分钟': ('几', '分钟')}  # 「十分」也是词，别切成 十分、钟

import jieba
jieba.setLogLevel(60)
CX, NAMES = cached('complexity', _complexity), cached('names', _names)
for _w in (*LEVEL, *NAMES, *FIXED): jieba.add_word(_w)
han = lambda s: ''.join(re.findall(r'[\u4e00-\u9fff]', s))
# 三、四级现有例句里教材原句的第 90 百分位（难度.py --limits 算的）：自己写的、挑的都不能比它难
LIMIT = {3: 0.67, 4: 0.84}


@functools.lru_cache(None)
def split(t):
    """拆成大纲里的词，块数最少的那种；拆不开时为 None"""
    if t in FIXED: return FIXED[t]
    if t in LEVEL and t not in APART: return (t,)
    best = None
    for n in range(len(t) - 1, 0, -1):
        if t[:n] in LEVEL and (rest := split(t[n:])) and (best is None or len(rest) + 1 < len(best)): best = (t[:n], *rest)
    return best


def words(sentence, keep=()):
    out = []
    for t in jieba.lcut(sentence, HMM=False):
        if re.search(r'[\u4e00-\u9fff0-9０-９]', t): out += [t] if t in keep or t in NAMES else (split(t) or (t,))
    return out


def one(w):
    """一个词的复杂度。儿化的按不带「儿」的算（聊天儿写得少，不是难）；数字一位算一个「二」；查不到的按各个字相加"""
    if not re.search(r'[\u4e00-\u9fff]', w): return CX['二'] * len(re.sub(r'\D', '', w) or '0')
    if w in '王李张': return CX['二']  # 王先生、李老师：姓不算难
    xs = [CX[x] for x in (w, w[:-1] if len(w) > 1 and w[-1] == '儿' else w) if x in CX]
    return min(xs) if xs else sum(CX.get(c, 0) for c in w)


def measure(sentence, keep=()):
    """(复杂度, [词…])"""
    ws = words(sentence, keep)
    return round(sum(map(one, ws)), 3), ws


if __name__ == '__main__':
    q = lambda a, p: sorted(a)[min(len(a) - 1, int(len(a) * p))]
    for l in (3, 4):
        box = {'textbook': [], 'self': []}
        for f in (W.parent / f'data/learning_materials/hsk{l}').glob('第*.json'):
            for w in json.loads(f.read_text())['words']:
                for e in w['examples']:
                    b = e.get('book') or ''; box['self' if '编写' in b else 'textbook'].append(measure(e['sentence'])[0]) if b else None
        for k, v in box.items(): print(l, k, len(v), 'median', q(v, .5), 'p75', q(v, .75), 'p90', q(v, .9), 'max', max(v))
