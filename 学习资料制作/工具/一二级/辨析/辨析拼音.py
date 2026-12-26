"""辨析例句、常见错误、小测题干的拼音行（「我/wǒ 去/qù 过/guo 。」，写法同例句，见 写作规范.md）。组装辨析.py 用它写进素材。
python3 辨析/辨析拼音.py 第1份 …      # 逐句列出来看；<< 后面是要留心的：读音不止一种的字、词表里没有的词、这一对的词藏在别的词里的

读音依次取自：同一句例句校对过的拼音行、成品/素材.json 里例句和词表的读音，都没有的用 pypinyin（那时要用 学习资料制作/.venv/bin/python 跑）。
「一、不」变调、「上、里」轻声由 scripts/pinyin_style.py 统一。配完每一句都要人看，看出来的登记在 2_加工结果/一二级/辨析/拼音改正.json，重做时照用：
  {"词": {词: 读音，写 null 的不当一个词（「有时间」不切成「有时｜间」）}, "拆": {"甲/乙": [词…]}, "句": {句子: 拼音行}}
这一对的两个词在句子里要单独一段，页面才标得出来。「哪个、你们」这些要拆的写在「拆」里；「现在」里的「在」、「今年」里的「年」不是在讲的词，不拆。"""
import collections, json, re, sys
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[2] / '2_加工结果/一二级/辨析'
sys.path.insert(0, str(CODE.parents[3] / 'scripts'))
from pinyin_style import syllables, tidy_line
HAN = '[\u4e00-\u9fff]'
NUMBER = re.compile('[一二三四五六七八九十百千]{2,}')
MANY = {'只': 'zhǐ', '得': 'de', '过': 'guo', '长': 'cháng', '还': 'hái', '着': 'zhe', '地': 'de', '好': 'hǎo', '都': 'dōu', '行': 'xíng', '觉': 'jué'}  # 多音字：先按辨析里最常用的读音，每一处都列出来看
FIX = {'词': {}, '拆': {}, '句': {}, **(json.loads((HERE / '拼音改正.json').read_text()) if (HERE / '拼音改正.json').exists() else {})}
LINES, SEEN, KNOWN = {}, collections.defaultdict(collections.Counter), {}
for w in json.loads((HERE.parent / '成品/素材.json').read_text())['words']:
    KNOWN[w['hanzi']] = re.split(r'\s*/', w['pinyin'])[0].replace(' ', '')
    for e in w['examples']:
        LINES[e['sentence']] = e['pinyin']
        for word, reading in re.findall(rf'({HAN}+)/(\S+)', e['pinyin']):
            SEEN[word][reading] += 1
KNOWN.update({word: c.most_common(1)[0][0] for word, c in SEEN.items()})
KNOWN.update(MANY)
KNOWN = {word: reading for word, reading in {**KNOWN, **FIX['词']}.items() if reading}


def sounds_of(reading):
    """「shí'èr」→ ['shí', 'èr']"""
    return [s for part in reading.split("'") for s in syllables(part)]


def read(word):
    """一个词的读音；数目（十一、二十二）按字拼。词表里没有、也不是数目的返回 None"""
    if word in KNOWN: return KNOWN[word]
    if NUMBER.fullmatch(word):
        parts = [KNOWN[c] for c in word]
        return parts[0] + ''.join(("'" if p[0] in 'èéě' else '') + p for p in parts[1:])


def cut(text, words):
    """一段汉字切成词：从左往右取最长的"""
    out, i = [], 0
    while i < len(text):
        n = next((n for n in range(min(5, len(text) - i), 0, -1) if read(text[i:i + n]) or text[i:i + n] in words), 1)
        out.append(text[i:i + n]); i += n
    return out


def split(word, reading, words):
    """「那个/nàge」拆成「那/nà 个/ge」"""
    pieces = [p for p in re.split('(' + '|'.join(sorted(words, key=len, reverse=True)) + ')', word) if p]
    sounds, out = sounds_of(reading), []
    for piece in pieces:
        out.append(f"{piece}/{''.join(sounds[:len(piece)])}"); sounds = sounds[len(piece):]
    return out


def line_of(text, words, blank=None):
    """(拼音行, [要留心的])。blank：小测的空位在第几个字到第几个字，那一段总是单独的"""
    if text in FIX['句']: return FIX['句'][text], []
    look, apart, tokens = [], FIX['拆'].get('/'.join(words), []), []
    if text in LINES and not blank:
        tokens = LINES[text].split()
    else:
        for piece in [text[:blank[0]], text[blank[0]:blank[1]], text[blank[1]:]] if blank else [text]:
            for run in re.findall(rf'{HAN}+|[^\u4e00-\u9fff]+', piece):
                if not re.match(HAN, run):
                    tokens.append(run); continue
                for word in [run] if run in words else cut(run, words):
                    if not read(word):
                        look.append(f'词表里没有 {word}')
                        from pypinyin import Style, lazy_pinyin
                    tokens.append(f"{word}/{read(word) or ''.join(lazy_pinyin(word, style=Style.TONE))}")
    line = tidy_line(' '.join(tokens))
    out = []
    for token in line.split():
        word, slash, reading = token.partition('/')
        if slash:
            if word in MANY or len(SEEN[word]) > 1 and word not in '一不': look.append(f'{word} 读 {reading}')
            look += [f'{word} 里有 {x}' + ('' if word not in apart else '（拆）') for x in words if x in word and word not in words]
        out += split(word, reading, words) if word in apart else [token]
    out = ['个/ge' if token == '个/gè' and i and out[i - 1][0] in '这那哪' else token for i, token in enumerate(out)]  # 拆开了也照 zhège、nàge 读
    return ' '.join(out), look


def problems(text, line, words, blank=None):
    """拼音行和句子对不对得上：字一个不差、每个词都有拼音、音节数和字数一样、空位单独一段"""
    pairs, out, at, edges = [token.partition('/') for token in line.split()], [], 0, {0}
    if ''.join(a for a, _, _ in pairs) != text: out.append('拼音行和句子对不上')
    for word, slash, reading in pairs:
        at += len(word); edges.add(at)
        if bool(slash) != bool(re.match(HAN, word)): out.append(f'{word} 少了或多了拼音')
        elif slash and len(word) not in (n := len(sounds_of(reading)), n + (word.endswith('儿') and reading.endswith('r'))):  # 儿化：两个字一个音节
             out.append(f'{word}/{reading} 音节数不对')
    if blank and not set(blank) <= edges: out.append('空位不是单独一段')
    return out


def readings(pair):
    """一对的素材 → ({例句或常见错误里的句子: 拼音行}, [每道小测题干填好以后的拼音行], [(句子, 拼音行, 要留心的)], [问题])"""
    words = [pair['word1'], pair['word2']]
    texts = [x for line in pair['examples'].split('\n') for x in re.split(r'\s*→\s*', re.sub(r'\s*\(.*', '', line[1:]).strip())]
    texts += [x for line in pair['reason'].split('Common mistakes:\n')[1].split('\n') for x in re.findall(rf'({HAN}[\u4e00-\u9fff，。？！：…]*)\s*[✗✓]', line)]
    lines, stems, seen, bad = {}, [], [], []
    jobs = [(t, None) for t in texts]
    for q in pair['questions']:
        before, after = (re.sub(r'\s', '', x) for x in q['stem'].split('( )'))
        jobs.append((before + q['correct_answer'] + after, (len(before), len(before) + len(q['correct_answer']))))
    for text, blank in jobs:
        line, look = line_of(text, words, blank)
        bad += [(text, line, p) for p in problems(text, line, words, blank)]
        seen.append((text, line, look))
        if blank: stems.append(line)
        else: lines[text] = line
    return lines, stems, seen, bad


if __name__ == '__main__':
    for name in sys.argv[1:]:
        for pair in json.loads((HERE / f'{name}-素材.json').read_text()):
            print(f"\n{pair['word1']}/{pair['word2']}")
            _, stems, seen, bad = readings(pair)
            for i, (text, line, look) in enumerate(seen): print('题' if i >= len(seen) - len(stems) else '句', line, '  << ' + '；'.join(look) if look else '')
            for b in bad: print('PROBLEM', *b)
