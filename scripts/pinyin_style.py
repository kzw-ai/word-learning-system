"""例句拼音行的统一写法（2026-12-24）。

例句的拼音是分批做的，同一个词写法不一（「一样」yīyàng / yíyàng，「事情」shìqíng / shìqing，「北京」大小写都有）。
这里把一整行「我/wǒ 想/xiǎng 。」改成同一种写法，学习页上看到的拼音和听到的读音一致：

1. 「一」「不」写实际读的声调：第四声前 yí、bú（一样 yíyàng、不是 búshì），「一」在别的声调前 yì（一起 yìqǐ）；
   「第一」「星期一」这类数目、单念或在停顿前仍写 yī；夹在中间的轻声写 yi、bu（试一试、找不到、来不及）。
2. 轻声按《现代汉语词典》：名词后面的「上」「里」、补语「上」写 shang、li；趋向补语（起来、下去）写全调。
   词典里轻读重读两可的（关系、看法、困难、态度、知道）各取一种，和词条的拼音一致。
3. 人名、地名、语言名首字母大写。
4. 数字写出读法（5 分钟 → wǔ）。
5. 标点和例句一样（fill_punctuation）：23 条论文例句的拼音行整句没有标点，照例句补上。

scripts/clean_materials.py 对论文词库的例句用它，学习资料制作/工具/step7_build.py 对批次素材用它。重复跑结果不变。
"""
import re
import unicodedata

# 词 → 统一的写法。多个读音都用得到的词（得、地、过、还、长……）不在这里
WORDS = {
    '个': 'gè', '一个': 'yígè', '两个': 'liǎnggè', '几个': 'jǐgè', '半个': 'bàngè', '十几个': 'shíjǐgè', '第五个': 'dìwǔgè',
    '一个月': 'yígèyuè', '下个': 'xiàgè', '下个月': 'xiàgèyuè', '上个星期': 'shànggèxīngqī',
    '谁': 'shéi', '喜欢': 'xǐhuan', '东西': 'dōngxi', '朋友': 'péngyou', '别人': 'biéren', '漂亮': 'piàoliang', '告诉': 'gàosu',
    '还是': 'háishi', '事情': 'shìqing', '知道': 'zhīdào', '女儿': "nǚ'ér", '关系': 'guānxi', '关系密切': 'guānximìqiè',
    '看到': 'kàndào', '那里': 'nàlǐ', '看看': 'kànkan', '学生': 'xuésheng', '明白': 'míngbai', '态度': 'tàidù',
    '地方': 'dìfang',  # 素材里都是「处所」；和「中央」相对的 dìfāng 没有出现
    '困难': 'kùnnán', '要是': 'yàoshi', '厉害': 'lìhai', '差不多': 'chàbuduō', '看法': 'kànfa', '聪明': 'cōngming',
    '男孩子': 'nánháizi', '第二天': "dì'èrtiān", '方案': "fāng'àn", '那时候': 'nàshíhou', '打听': 'dǎting', '乡下': 'xiāngxia',
    '下面': 'xiàmiàn', '上面': 'shàngmiàn', '后面': 'hòumiàn', '外边': 'wàibian', '好好': 'hǎohǎo',
    '起来': 'qǐlái', '上去': 'shàngqù', '下去': 'xiàqù', '下来': 'xiàlái', '回去': 'huíqù', '瘦下来': 'shòuxiàlái', '退下去': 'tuìxiàqù', '买回来': 'mǎihuílái',
    '心里': 'xīnli', '家里': 'jiāli', '怀里': 'huáili', '眼里': 'yǎnli', '脑子里': 'nǎozili', '城里': 'chéngli', '庙里': 'miàoli',
    '车上': 'chēshang', '脸上': 'liǎnshang', '桥上': 'qiáoshang', '树上': 'shùshang', '墙上': 'qiángshang', '床上': 'chuángshang', '一路上': 'yílùshang',
    '天上': 'tiānshang', '网上': 'wǎngshang', '种上': 'zhòngshang', '考上': 'kǎoshang',
}
# 名词后面表示地方、方面的「上」「里」读轻声；这些词后面的、这些字前面的「上」是动词，写 shàng
_VERB_SHANG_AFTER = {'我', '你', '他', '她', '我们', '你们', '他们', '能', '会', '地', '了', '去', '要', '想', '不', '再', '就', '都', '也'}
_VERB_SHANG_BEFORE = {'楼', '课', '网', '班', '车', '个', '次'}
_SCHOOLS = {'大学', '中学', '小学', '高中', '学'}  # 「孩子上大学」的「上」也是动词
PROPER = set((
    '亚洲 中国 中国人 中国话 中方 中文 汉语 现代汉语 英语 北京 北京人 北京城 北京动物园 北海 上海 上海人 广州 昆明 成都 青岛 苏州 义乌人 清华大学 '
    '长城 长江 黄河 美国 英国 法国 日本 韩国 泰国 首尔 牛津 好莱坞 城隍庙 豫园 海尔 春秋战国 秦始皇 秦裕伯 武则天 唐高宗 王皇后 爱迪生 李连杰 李阳 '
    '卢恩泳 一巧 张三 张远 王静 王强 马克 人大 李进 李月 李总 李老师 王老师 老金 小王 小林 小云 小丽 小雨 小明 丽丽 阿明 大山 马可 西美 家驹 钟书 陈六子 贾俊'
).split())
# 分开写的称呼「小 王」「李 老师」：姓和「小」都大写
_SURNAMES = {'王', '李', '夏', '高', '周'}
_AFTER_XIAO = _SURNAMES | {'刚', '明'}  # 「小 刚」「小 明」
_TITLES = {'老师', '经理', '先生', '小姐'}
NUMBERS = {
    '1': 'yī', '2': 'liǎng', '3': 'sān', '5': 'wǔ', '6': 'liù', '8': 'bā', '9': 'jiǔ', '10': 'shí', '12': "shí'èr", '13': 'shísān',
    '20': 'èrshí', '21': 'èrshíyī', '22': "èrshí'èr", '25': 'èrshíwǔ', '27': 'èrshíqī', '40': 'sìshí', '47': 'sìshíqī', '50': 'wǔshí',
    '70': 'qīshí', '71%': 'bǎifēnzhīqīshíyī', '200': 'èrbǎi', '320': "sānbǎi'èrshí", '500': 'wǔbǎi', '800': 'bābǎi',
    '999': 'jiǔbǎijiǔshíjiǔ', '1200': "yìqiān'èrbǎi", '1500': 'yìqiānwǔbǎi', '1957': 'yījiǔwǔqī', '3000': 'sānqiān',
}
# 「一」在这些说法里是数目，不变调
_ORDINAL = re.compile('万一|唯一|第一|一月|一号|一楼|一班|一年级|星期一|周一|[二三四五六七八九]?十一|五一|统一|之一|一一')
# 「不」不在词头、但不读轻声的
_FULL_BU = {'不得不', '要不然', '绝不', '从不', '并不', '毫不', '决不'}
# 分开写的「找 不 到」「听 不 懂」：前面是这些动词、后面是这些结果，「不」读轻声
_COMPLEMENT_VERBS = set('找听看想买吃做说猜尝发记睡受拿起移劝')
_COMPLEMENTS = {'到', '懂', '得', '出', '出去', '出来', '见', '完', '了', '起', '着', '成', '住'}
# 「见 过」「吃 过」：分开写的「过」在这些动词后面读轻声
_GUO_VERBS = {'见', '看', '吃', '住', '做', '去', '到', '听', '说', '学'}

_SYLLABLE = re.compile(r"(?:zh|ch|sh|[bpmfdtnlgkhjqxzcsryw])?[aeiouü\u0300-\u0304\u0301\u030c]+(?:ngr?(?![aeiouü])|nr?(?![aeiouü])|r(?![aeiouü]))?", re.I)
_HANZI = re.compile('[\u4e00-\u9fff]')
_WORD = re.compile('[0-9A-Za-z%\u4e00-\u9fff]')
_PAUSE = re.compile('[，。！？；：、“”（）…《》,.!?;:]')
_TONES = {'\u0304': 1, '\u0301': 2, '\u030c': 3, '\u0300': 4}


def syllables(pinyin):
    """「yíyàng」→ ['yí', 'yàng']；隔音符号留在后一个音节前面"""
    text = unicodedata.normalize('NFD', pinyin).replace('u\u0308', 'ü')
    parts, at = [], 0
    for m in _SYLLABLE.finditer(text):
        parts.append(text[at:m.end()])
        at = m.end()
    if at != len(text):
        return []
    return [unicodedata.normalize('NFC', p) for p in parts]


def tone(syllable):
    """声调 1 到 4，轻声 0"""
    return next((_TONES[ch] for ch in unicodedata.normalize('NFD', syllable) if ch in _TONES), 0)


def _split(word, pinyin):
    """一个词拆成 [(汉字, 音节)]；字数和音节数对不上（带数字、儿化）时返回 None"""
    parts = syllables(pinyin)
    chars = list(word)
    if len(chars) == len(parts) + 1 and chars[-1] == '儿':
        chars = chars[:-1]
    return list(zip(chars, parts)) if parts and len(chars) == len(parts) and all(_HANZI.fullmatch(c) for c in chars) else None


def _capital(pinyin):
    return pinyin[:1].upper() + pinyin[1:]


def _yi_bu(word, parts, k, previous, following):
    """「一」「不」这个音节实际怎么读。following 是后面紧接着的 (字, 音节)，停顿前为 None"""
    char = parts[k][0]
    inside = 0 < k < len(parts) - 1
    after = parts[k + 1] if k + 1 < len(parts) else following
    if char == '不':
        if inside and word not in _FULL_BU and word[k - 1] != '一' or (k > 0 and len(parts) == 2 and word[0] in _COMPLEMENT_VERBS):
            return 'bu'
        if k == 0 and previous and previous in _COMPLEMENT_VERBS and following_word(word, following) in _COMPLEMENTS:
            return 'bu'
        return 'bú' if after and tone(after[1]) == 4 else 'bù'
    if inside and word[k - 1] == word[k + 1]:
        return 'yi'  # 试一试
    if (any(m.start() <= k < m.end() for m in _ORDINAL.finditer(word)) or not after
            or (len(word) == 1 and (previous == '第' or following[2][:1] == '月'))):
        return 'yī'
    # 「个」写 gè，前面照第四声变；别的轻声字按原来的第四声处理的在素材里没有出现
    return 'yí' if tone(after[1]) == 4 else 'yì'


def following_word(word, following):
    """「找 不 到」里「不」后面的词；「不出」写在一起时是「出」"""
    return word[1:] if len(word) > 1 else (following[2] if following else '')


def tidy_line(line):
    """一行例句拼音改成统一的写法；格式不认识的部分原样留着"""
    if not line:
        return line or ''
    tokens = []
    for token in line.split():
        # 「，其实/qíshí」标点粘在词前面的分开
        m = re.match(r'^([，。！？；：、]+)(.+/.+)$', token)
        tokens += [m[1], m[2]] if m else [token]
    pairs = [tuple(t.rsplit('/', 1)) if '/' in t and not t.startswith('/') else (t, None) for t in tokens]

    fixed = []
    for i, (word, pinyin) in enumerate(pairs):
        if pinyin is None:
            fixed.append((word, None))
            continue
        before = pairs[i - 1][0] if i and pairs[i - 1][1] is not None else ''
        after = pairs[i + 1][0] if i + 1 < len(pairs) and pairs[i + 1][1] is not None else ''
        if word in WORDS:
            pinyin = WORDS[word]
        elif word in NUMBERS:
            pinyin = NUMBERS[word]
        elif word == '里' and before:
            pinyin = 'li'
        elif word == '上' and before and after[:1] not in _VERB_SHANG_BEFORE and after not in _SCHOOLS and (
                before not in _VERB_SHANG_AFTER or (before == '会' and not after)):  # 「会上，」是开会的时候
            pinyin = 'shang'
        elif word == '过' and before in _GUO_VERBS:
            pinyin = 'guo'
        elif (word in _SURNAMES and after in _TITLES) or (word in _AFTER_XIAO and before == '小') or (word == '小' and after in _AFTER_XIAO):
            pinyin = _capital(pinyin)
        fixed.append((word, pinyin))

    out = []
    for i, (word, pinyin) in enumerate(fixed):
        if pinyin is None:
            out.append(word)
            continue
        following = None
        if i + 1 < len(fixed) and fixed[i + 1][1] is not None and not _PAUSE.match(fixed[i + 1][0]):
            first = syllables(fixed[i + 1][1])
            following = (fixed[i + 1][0][:1], first[0], fixed[i + 1][0]) if first else None
        if ('一' in word or '不' in word) and word not in WORDS:
            parts = _split(word, pinyin)
            if parts:
                previous = fixed[i - 1][0] if i and fixed[i - 1][1] is not None else ''
                # 从后往前改：「一不小心」的「一」看「不」改过以后的声调
                for k in range(len(parts) - 1, -1, -1):
                    c, s = parts[k]
                    if c in '一不':
                        parts[k] = (c, ("'" if s.startswith("'") else '') + _yi_bu(word, parts, k, previous, following))
                pinyin = ''.join(s for _, s in parts)
        elif word in ('1', '2') and following and following[0] == '月':
            pinyin = {'1': 'yī', '2': 'èr'}[word]
        elif word == '1' and following:
            pinyin = 'yí' if tone(following[1]) == 4 else 'yì'
        if word in PROPER:
            pinyin = _capital(pinyin)
        out.append(f'{word}/{pinyin}')
    return ' '.join(out)


def fill_punctuation(sentence, line):
    """拼音行里缺的标点照例句补上；有字对不上时原样返回"""
    text = re.sub(r'\s', '', sentence)
    out, at = [], 0
    for token in (line or '').split():
        word = token.rsplit('/', 1)[0] if '/' in token else token
        found = text.find(word, at)
        if found < 0 or _WORD.search(text[at:found]):
            return line or ''
        out += [text[at:found], token] if found > at else [token]
        at = found + len(word)
    rest = text[at:]
    if not out or _WORD.search(rest):
        return line or ''
    return ' '.join(out + [rest] if rest else out)


# 词条拼音里一起改的：「一」「不」的变调、专名大写，和这几个。写着两个读音的（「只 zhǐ / zhī」）不动
_ENTRIES = {'明白': 'míngbai', '暖和': 'nuǎnhuo'}


def tidy_word(word, pinyin):
    """词条的拼音改成和例句一样的写法；和变调、专名无关的词原样返回"""
    if not pinyin or '/' in pinyin:
        return pinyin or ''
    if word in _ENTRIES:
        return _ENTRIES[word]
    if len(word) > 1 and ('一' in word or '不' in word or word in PROPER):
        return tidy_line(f"{word}/{pinyin.replace(' ', '')}").rsplit('/', 1)[1]
    return pinyin
