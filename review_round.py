#!/usr/bin/env python3
"""
混合复习里不计排期的几种题怎么配：听音选词（listen）、看词选意思（meaning）；一、二级的词还有补部件（part）、
连词成句（order），这两种的内容是现成的（data/learning_materials/hsk12/词的题目.json），这里只管轮到哪一种。

只有纯逻辑：读素材文件、给词库建索引、选干扰项。查数据、判对错、入库在 app_phase.py。
素材文件 data/review_questions.json 的键是汉字词，不是词号：本机库和线上库的词号不同。

选项规则（四个选项两两都要满足，不只是干扰项和答案之间：两个干扰项同音或同义，学习者就知道它们都不是答案）：
- meaning：不能是素材里标了不能同题的、易混淆词对里的一对，英文意思不能有相同的一段；量词只配量词。
  候选依次是学过的同词性的词、这个词释义题里现成的干扰项、词库里同等级同词性的词、其余的词（学过的也在内）：
  学过的不分词性都排前面的话，常常只有答案是动词，不认识这个词也选得出来。答案带括号时尽量也有一个干扰项带括号。
- listen：字数和答案相同，读音各不相同，不能是素材里标了不能同题的；只差声调的最多一对，而且要有答案在内。
  候选依次是学过的词、现成的干扰项、词库里同等级同词性的词、其余的词，但先保证有一个开头听着像答案的：
  三个都不像，听第一个音就选出来了。只保证一个：保证两个的话，学过的词用得太少。
- 凑不够 3 个就不出，不放宽规则；上面「尽量」「先保证」的找不到就算了，照样出。

五级及以上的词规则和三、四级的一样，词库和素材是三、四级加五级的（with_upper_words）；三、四级的词不拿五级的当干扰项。

一、二级的词是另一套（BeginnerMaterials、BeginnerQuestions）：词库、释义都用它们自己的，和三、四级互不掺和；
干扰项只用不比答案级别高的词，先用学过的，再用同一级里排在它前面的，刚开始学的那几个词才用后面紧接着的。
"""

import json
import os
import random
import re
import sys
import unicodedata
from typing import NamedTuple

EXTRA_QUESTION_TYPES = ('listen', 'meaning')
# 一、二级的词。轮着来的先后也照它
BEGINNER_QUESTION_TYPES = ('listen', 'meaning', 'part', 'order')
DISTRACTORS = 3
# 一道题里最多放几个同一轮的词。只学过几个词的人，学过的就是这一轮的几个：每题都放全的话，四道题的选项一模一样，
# 做到最后一道用排除法就能选对
SAME_ROUND_LIMIT = 1


# ---- 拼音 ----

_TONES = dict.fromkeys(map(ord, '\u0300\u0301\u0304\u030c'))  # 四个声调符号；ü 的两点（U+0308）不算
_INITIAL = r'(?:zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])?'
_FINALS = ('iang', 'iong', 'uang', 'iao', 'ian', 'ing', 'ang', 'eng', 'ong', 'uai', 'uan', 'uei',
           'ai', 'ei', 'ao', 'ou', 'an', 'en', 'in', 'un', 'er', 'ia', 'ie', 'iu', 'io', 'ua', 'uo', 'ui', 'ue',
           'üan', 'ün', 'üe', 'a', 'o', 'e', 'i', 'u', 'ü')
# 后面不能紧跟元音：零声母的音节前面有隔音符号，紧跟着就说明多吃了一个辅音（dànǎo 不是 dan + ao）
_FIRST_SYLLABLE = re.compile(f'({_INITIAL})({"|".join(_FINALS)})(?![aeiouü])')


def spellings_of(pinyin):
    """一个词的各个读音，照拼音原来的写法：「zhǐ / zhī」有两个"""
    parts = (unicodedata.normalize('NFC', part).strip().lower() for part in (pinyin or '').split('/'))
    return [part for part in parts if part]


def sound_key(spelling):
    """比同音用：去掉空格和隔音符号，声调留着"""
    return re.sub(r"[\s'’·-]+", '', spelling)


def without_tones(spelling):
    return unicodedata.normalize('NFC', unicodedata.normalize('NFD', spelling).translate(_TONES))


def character_readings(pinyin):
    """一个字的读音 {(不带声调的拼音, 声调)}，比两个词里的同一个字读音是不是相同用；轻声的声调是 0。
    四级批次有一些写成 mian4、zi5，和 miàn、zi 算同一个写法"""
    found = set()
    for spelling in spellings_of(pinyin):
        letters, number = re.fullmatch(r'(.*?)([1-5]?)', sound_key(spelling)).groups()
        marks = [n for n, mark in enumerate('\u0304\u0301\u030c\u0300', 1) if mark in unicodedata.normalize('NFD', letters)]
        found.add((without_tones(letters), marks[0] if marks else int(number or 0) % 5))
    return frozenset(found)


def first_syllable(spelling):
    """第一个音节的 (声母, 韵母)，平翘舌、前后鼻音按一样算：学习者最容易听混的就是这几组。
    韵母按读音，不按写法：shì 的 i 和 qǐ 的 i 不是一个音，记成 -i；jù 的 u 其实是 ü。认不出的为空"""
    match = _FIRST_SYLLABLE.match(without_tones(spelling))
    if not match:
        return '', ''
    initial, final = match.groups()
    if final == 'i' and initial in ('zh', 'ch', 'sh', 'r', 'z', 'c', 's'):
        final = '-i'
    elif final.startswith('u') and initial in ('j', 'q', 'x', 'y'):
        final = 'ü' + final[1:]
    return initial.replace('h', '') if len(initial) == 2 else initial, re.sub('ng$', 'n', final)


# ---- 词 ----

_POS = re.compile(r'(?:^|\|)\s*((?:[a-z]+\.\s*/?\s*)+)')
# 一、二级的释义里写全称的词性，换成和别的一样的缩写。量词有两种写法：数什么的「measure word for books」，
# 自己有意思的「measure word: years old」
_FULL_POS = {'measure word': 'm.', 'modal verb': 'aux.', 'phrase': 'phr.', 'suffix': 'suf.', 'prefix': 'pref.'}
_FULL = re.compile(rf'((?:^|\|)\s*)({"|".join(_FULL_POS)})(?=[\s:])')


def parts_of_speech(definition):
    """词库释义里标的词性，按出现的先后：「n. science | adj. scientific」是 ['n', 'adj']。没标的为空"""
    text = _FULL.sub(lambda match: match[1] + _FULL_POS[match[2]], definition or '')
    return [tag for group in _POS.findall(text) for tag in re.findall(r'[a-z]+', group)]


class Entry(NamedTuple):
    """一个能当选项的词"""
    word: str
    audio: str
    level: object
    pos: frozenset
    measure: bool        # 量词
    readings: frozenset  # 不知道读音的为空，不进听音题
    toneless: frozenset
    sounds: frozenset    # 各个读音第一个音节的声母、韵母
    order: int = 0       # 一、二级：第几个学
    pinyin: str = ''     # 词库里原来的写法，可能有两个读音


def make_entry(word, pinyin='', audio='', level=None, pos=(), measure=False, order=0):
    spellings = spellings_of(pinyin)
    readings = frozenset(map(sound_key, spellings))
    syllables = [first_syllable(spelling) for spelling in spellings]
    return Entry(word, audio or '', level, frozenset(pos), measure, readings,
                 frozenset(map(without_tones, readings)),
                 frozenset([('initial', i) for i, _ in syllables if i] + [('final', f) for _, f in syllables if f]), order or 0, pinyin or '')


class Lexicon:
    """词库的索引。rows：(词号, 汉字, 拼音, 释义, 录音地址, 等级, 第几个学)；pairs：易混淆词对的 (词号, 词号)。
    一、二级和三、四级各建一份：有的词两边都有，内容不同，by_word 只认自己这边的"""

    def __init__(self, rows, pairs):
        self.by_id, self.by_word, self._by_kind = {}, {}, {}
        for word_id, word, pinyin, definition, audio, level, *order in rows:
            pos = parts_of_speech(definition)
            entry = make_entry(word, pinyin, audio, level, pos, pos[:1] == ['m'], *order)
            self.by_id[word_id] = self.by_word[word] = entry
            for tag in entry.pos:
                self._by_kind.setdefault((level, tag), []).append(entry)
        self.confusable = {}
        for a, b in pairs:
            if a in self.by_id and b in self.by_id:
                a, b = self.by_id[a].word, self.by_id[b].word
                self.confusable.setdefault(a, set()).add(b)
                self.confusable.setdefault(b, set()).add(a)

    def same_kind(self, entry):
        """同等级、有相同词性的词"""
        found = {}
        for tag in entry.pos:
            for other in self._by_kind.get((entry.level, tag), ()):
                found[other.word] = other
        found.pop(entry.word, None)
        return list(found.values())


# ---- 素材 ----

def gloss_fragments(gloss):
    """短释义里的各个意思：按分号切开，去掉开头的 to、a、an、the"""
    parts = (re.sub(r'^(?:to|an?|the)\s+', '', ' '.join(part.lower().split())) for part in gloss.split(';'))
    return frozenset(part for part in parts if part)


class Materials:
    """素材文件的内容。格式不对时抛 ValueError：宁可不出新题，也不拿缺了一半的名单出错题"""

    def __init__(self, data):
        def check(ok, what):
            if not ok:
                raise ValueError(what)

        def texts(key):
            value = data.get(key, {})
            check(isinstance(value, dict) and all(isinstance(v, str) and v.strip() for v in value.values()), key)
            return value

        def words(key):
            value = data.get(key, [])
            check(isinstance(value, list) and all(isinstance(v, str) for v in value), key)
            return frozenset(value)

        def pairs(key):
            value, table = data.get(key, []), {}
            check(isinstance(value, list), key)
            for pair in value:
                check(isinstance(pair, list) and len(pair) == 2 and all(isinstance(v, str) for v in pair), key)
                for a, b in (pair, pair[::-1]):
                    table.setdefault(a, set()).add(b)
            return table

        check(isinstance(data, dict), '不是 JSON 对象')
        self.data = data  # 五级的词在它上面加自己的（with_upper_words）
        self.version = data.get('version')
        check(isinstance(self.version, str) and self.version, 'version')
        check(data.get('gloss'), 'gloss')
        self.no_extra, self.no_meaning = words('noExtra'), words('noMeaning')
        # 考意思时题干要带拼音的多音字：{词: 和短释义对得上的那个读音}。词库里的拼音可能有两个（只 zhǐ / zhī），照抄等于没提示
        self.pinyin_hint = texts('pinyinHint')
        self.meaning_conflicts, self.listen_conflicts = pairs('meaningConflicts'), pairs('listenConflicts')
        self.fillers = texts('fillerGloss')
        # 可有可无：补位的低级词的拼音。没有拼音的查不了同音和只差声调，不进听音题
        self.filler_pinyin = texts('fillerPinyin')
        self.gloss = {word: gloss.strip() for word, gloss in {**self.fillers, **texts('gloss')}.items()
                      if word not in self.no_meaning and word not in self.no_extra}
        # 可有可无：当别的词的错误选项时写的意思。大纲按意思分成两个词的写全（会：can; meeting），不然只学过前一个的以为自己记错了；
        # 三、四级题里当干扰项的一、二级词也在这里，它们不进 gloss：进了就会当新题的干扰项，要另外查意思近不近
        self.option_gloss = texts('optionGloss')
        self.fragments = {word: gloss_fragments(gloss) | gloss_fragments(self.option_gloss.get(word, '')) for word, gloss in self.gloss.items()}
        # 短释义一字不差的词：选项里只看得到英文，名单里写了「商量」不能配「谈」，和「谈」英文一样的词也不能配
        self.same_gloss = {}
        for word, gloss in self.gloss.items():
            self.same_gloss.setdefault(gloss, []).append(word)

    def as_option(self, word):
        """这个词当别的词的错误选项时写什么意思，没有的是 None"""
        return self.option_gloss.get(word) or self.gloss.get(word)


def with_upper_words(data, words, taught):
    """五级及以上的词用的素材：三、四级素材文件的内容，加上这些词自己的短释义和近义词。三、四级的词照旧能当干扰项：
    五级的学习者学过的、释义题里现成的干扰项多半是它们。
    words：[(汉字, 拼音, 短释义, [不能同题的词])]；taught：{写法一样的低级词: [拼音]}"""
    own = {word for word, *_ in words}
    keep = lambda key: {word: text for word, text in data.get(key, {}).items() if word not in own}
    hints, options = keep('pinyinHint'), keep('optionGloss')
    lower = {**data.get('fillerGloss', {}), **data['gloss'], **data.get('optionGloss', {})}
    for word, pinyin, gloss, _ in words:
        spellings, before = spellings_of(pinyin), [reading for text in taught.get(word, ()) for reading in spellings_of(text)]
        # 自己有两个读音（调 tiáo / diào），或低级学的是另一个读音（看 kàn）：题干带拼音。短释义对的是第一个读音
        if spellings and set(map(sound_key, spellings + before)) != {sound_key(spellings[0])}:
            hints[word] = spellings[0]
        # 读音一样、低级学的是另一个意思（别：don’t）：当错误选项时两个意思都写，不然以为自己记错了
        elif before and lower.get(word):
            options[word] = f'{lower[word]}; {gloss}'
    return Materials({
        **data, 'gloss': {**data['gloss'], **{word: gloss for word, _, gloss, _ in words}},
        'pinyinHint': hints, 'optionGloss': options,
        # 这几份名单说的是低级的那个词（之、倒）
        'noMeaning': [word for word in data.get('noMeaning', []) if word not in own],
        'noExtra': [word for word in data.get('noExtra', []) if word not in own],
        'meaningConflicts': [*data.get('meaningConflicts', []), *([word, other] for word, *_, near in words for other in near)]})


def first_meaning(definition):
    """词库释义的第一条意思，不带词性：「v. please (to ask politely) | v. to invite」是「please (to ask politely)」"""
    first = re.split(r'\s*\|\s*', definition or '')[0]
    return re.sub(r'^(?:(?:[a-z]{1,6}\.|modal verb|phrase|suffix|prefix)\s+)+', '', first).strip()


# 选项里的意思超过这么长，括号里的补充就不写了
LONG_GLOSS = 42
# 比两条意思有没有相同的词时不算的：到处都有，相同了也不说明意思近
_COMMON_WORDS = frozenset('a an the to be of or used for word words someone something somebody measure'.split())


def meaning_words(text):
    """一条意思里的实词"""
    return frozenset(re.findall(r'[a-z]+', text.lower().replace('’', ''))) - _COMMON_WORDS


def shares_a_word(a, b):
    """两组实词有没有相同的：sick 和 sickness、store 和 bookstore、child 和 children 都算"""
    return bool(a & b) or any(len(x) >= 4 and len(y) >= 4 and (x in y or y in x) for x in a for y in b)


class BeginnerMaterials:
    """一、二级的素材：短释义就是词库里的第一条意思。data：手写的几条例外（data/beginner_questions.json）。
    别的地方和 Materials 一样用"""

    def __init__(self, data, words):
        """words：(汉字, 拼音, 释义)"""
        def ok(value, item):
            return isinstance(value, list) and all(map(item, value))

        def pairs(key):
            table = {}
            for pair in data[key]:
                for a, b in (pair, pair[::-1]):
                    table.setdefault(a, set()).add(b)
            return table

        if not (isinstance(data, dict) and isinstance(data.get('version'), str) and data['version']
                and ok(data.get('noMeaning'), lambda v: isinstance(v, str))
                and all(ok(data.get(key), lambda v: ok(v, lambda w: isinstance(w, str)) and len(v) == 2)
                        for key in ('meaningConflicts', 'listenConflicts'))):
            raise ValueError('beginner_questions.json 的格式不对')
        self.version = data['version']
        self.no_extra, self.no_meaning = frozenset(), frozenset(data['noMeaning'])
        self.meaning_conflicts, self.listen_conflicts = pairs('meaningConflicts'), pairs('listenConflicts')
        self.fillers, self.filler_pinyin, self.pinyin_hint = {}, {}, {}
        self.meanings, self.gloss, self._words = {}, {}, {}
        for word, pinyin, definition in words:
            # 选错了告诉学习者的意思：语法词也有
            self.meanings[word] = first_meaning(definition)
            if word in self.no_meaning or not self.meanings[word]:
                continue
            gloss = self.meanings[word]
            if len(gloss) > LONG_GLOSS:
                gloss = re.sub(r'\s*\([^()]*\)', '', gloss).strip() or gloss
            self.gloss[word] = gloss
            # 几条意思都算：「饭店」是餐馆，也是旅馆，不能拿「旅馆」当它的干扰项
            self._words[word] = meaning_words(gloss), meaning_words(definition)

    def as_option(self, word):
        return self.gloss.get(word)

    def same_meaning(self, answer, other):
        """不能同题：两条意思分不开"""
        return (other in self.meaning_conflicts.get(answer, ())
                or shares_a_word(self._words[answer][1], self._words[other][0])
                or shares_a_word(self._words[answer][0], self._words[other][1]))


_materials_cache = {'key': None, 'materials': None}


def load_materials(path):
    """素材文件的内容，文件改了才重新读。不在、读不了、格式不对时返回 None（两种新题都不出），原因写进错误日志，
    同一份坏文件只报一次"""
    try:
        stat = os.stat(path)
        key = (path, stat.st_mtime_ns, stat.st_size)
    except OSError:
        key = (path, None, None)
    if key != _materials_cache['key']:
        materials = None
        try:
            with open(path, encoding='utf-8') as f:
                materials = Materials(json.load(f))
        except Exception as e:  # 不管坏成什么样都不能连累启动和论文三种题
            print(f'❌ 混合复习的素材用不了，听音选词和看词选意思都不出：{path}（{e}）', file=sys.stderr)
        _materials_cache.update(key=key, materials=materials)
    return _materials_cache['materials']


# ---- 出题 ----

def next_beginner_type(history, available):
    """一、二级的词这次考哪种。history：这个词以前考过的 [(题型, 对错)]，先后按时间，只看第一次作答。
    最近一次答错了的先再考；没有的话先考没考过的，都考过了考隔得最久的"""
    latest = {}
    for i, (kind, correct) in enumerate(history):
        latest[kind] = (i, correct)
    wrong = [kind for kind in available if kind in latest and not latest[kind][1]]
    if wrong:
        return max(wrong, key=lambda kind: latest[kind][0])
    return min(available, key=lambda kind: latest[kind][0] if kind in latest else -1, default=None)


def preferred_type(word_id, last, available):
    """这次考哪种：上次答错的那种再考一次，答对了换另一种，没考过的按词号奇偶。last 是上次的 (题型, 对错)"""
    if last is None:
        wanted = EXTRA_QUESTION_TYPES[word_id % 2]
    else:
        kind, correct = last
        wanted = next(t for t in EXTRA_QUESTION_TYPES if t != kind) if correct else kind
    return wanted if wanted in available else next(iter(available), None)


class ExtraQuestions:
    """给一轮里的词配新题。learned：学习者学过的词（Entry）；round_words：这一轮的词（汉字）"""

    def __init__(self, materials, lexicon, learned, round_words, rng=random):
        self.materials, self.lexicon, self.rng = materials, lexicon, rng
        self.learned, self.round_words = list(learned), frozenset(round_words)
        self._learned_words = {entry.word for entry in self.learned}
        self._used = set()  # 这一轮别的题已经当过干扰项的词，尽量不再用

    def entry(self, word, audio=''):
        """选项里的一个词：词库里有的用词库的（含它自己的录音），没有的是补位的低级词，录音用 audio"""
        known = self.lexicon.by_word.get(word)
        return known or make_entry(word, self.materials.filler_pinyin.get(word, ''), audio,
                                   measure='measure word' in self.materials.fillers.get(word, ''))

    def for_word(self, word_id, own_distractors=(), last=None, quiet=False):
        """own_distractors：这个词释义题里现成的干扰项（Entry）；last：上次考新题的 (题型, 对错)；quiet：不出听音。
        两种都配，由前端按「方不方便听」挑；都配不出来时返回 None"""
        answer = self.lexicon.by_id.get(word_id)
        if answer is None or answer.word in self.materials.no_extra:
            return None
        built = {'listen': None if quiet else self._listen(word_id, answer, own_distractors),
                 'meaning': self._meaning(word_id, answer, own_distractors)}
        available = [kind for kind in EXTRA_QUESTION_TYPES if built[kind]]
        return {'preferred': preferred_type(word_id, last, available), **built} if available else None

    def _listen(self, word_id, answer, own_distractors):
        if not (answer.audio and answer.readings):
            return None
        conflicts = self.materials.listen_conflicts

        def usable(entry):
            return (entry.readings and len(entry.word) == len(answer.word)
                    and entry.word not in self.materials.no_extra)

        def compatible(chosen, entry):
            if any(entry.readings & c.readings or entry.word in conflicts.get(c.word, ()) for c in chosen):
                return False
            # 干扰项之间只差声调的不行：都和录音不像，学习者一起排除。两个都只和答案差声调的，彼此也只差声调，同样管住了
            return not any(entry.toneless & c.toneless for c in chosen[1:])

        def alike(entry):
            return bool(entry.sounds & answer.sounds)

        # 除了保证的那一个，每一档里也先挑开头听着像的
        picked = self._pick(answer, (lambda: self._learned_for(answer), *self._other_tiers(answer, own_distractors)), usable, compatible,
                            rank=lambda entry: (not alike(entry), not entry.pos & answer.pos), wanted=alike)
        return picked and {
            'id': f'listen-{word_id}', 'type': 'listen', 'audio': answer.audio,
            # meaning、pinyin：选错了告诉学习者选的那个词是什么意思、怎么读（素材里没有意思的是 None，拿不准读音的不带）
            'options': [{'text': entry.word, 'audio': entry.audio, 'meaning': self._meaning_of(entry.word, entry is answer), **self._pinyin_of(entry)}
                        for entry in self._shuffled([answer, *picked])],
            'answer': answer.word,
        }

    def _meaning(self, word_id, answer, own_distractors):
        gloss, fragments = self.materials.gloss, getattr(self.materials, 'fragments', None)
        if answer.word not in gloss:
            return None
        conflicts, confusable = self.materials.meaning_conflicts, self.lexicon.confusable
        same_gloss = getattr(self.materials, 'same_gloss', None)

        def usable(entry):
            return entry.word in gloss and (entry.measure or not answer.measure)

        def compatible(chosen, entry):
            if isinstance(self.materials, BeginnerMaterials):
                return not any(self.materials.same_meaning(c.word, entry.word) or entry.word in confusable.get(c.word, ()) for c in chosen)
            return not any(
                fragments[entry.word] & fragments[c.word]
                or any(b in conflicts.get(a, ()) or b in confusable.get(a, ())
                       for a in same_gloss[gloss[c.word]] for b in same_gloss[gloss[entry.word]])
                for c in chosen)

        def same_pos():
            return [entry for entry in self._learned_for(answer) if entry.pos & answer.pos]

        bracketed = '(' in gloss[answer.word]
        picked = self._pick(answer, (same_pos, *self._other_tiers(answer, own_distractors)), usable, compatible,
                            rank=lambda entry: (not entry.pos & answer.pos, entry.word not in self._learned_words),
                            wanted=lambda entry: not bracketed or '(' in gloss[entry.word])
        return picked and {
            'id': f'meaning-{word_id}', 'type': 'meaning', 'stem': answer.word,
            # 多音字不带拼音就不知道问的是哪个意思
            'pinyin': self.materials.pinyin_hint.get(answer.word),
            # word：这个意思是哪个词的，选错了告诉学习者
            'options': [{'text': gloss[entry.word] if entry is answer else self.materials.as_option(entry.word), 'word': entry.word} for entry in self._shuffled([answer, *picked])],
            'answer': gloss[answer.word],
        }

    def _meaning_of(self, word, own):
        """听音题的选项是什么意思。own：就是这道题的答案"""
        return self.materials.gloss.get(word) if own else self.materials.as_option(word)

    def _pinyin_of(self, entry):
        """录音读的那个音。词库里写了两个读音的（只 zhǐ / zhī）照素材的 pinyinHint：整词录音读的也是它（2026-12-26 比过音高）；
        那里没有的拿不准，不带"""
        pinyin = entry.pinyin.strip()
        if len(entry.readings) > 1:
            pinyin = self.materials.pinyin_hint.get(entry.word, '')
        return {'pinyin': pinyin} if pinyin else {}

    def _learned_for(self, answer):
        return self.learned

    def _other_tiers(self, answer, own_distractors):
        """学过的词后面的几档候选（取用时才算）。最后一档是整个词库：没标词性的（发生、以为）、同类很少的（得、必须、
        公里、三个字的词）只靠前几档凑不够，而没学过几个词的人恰好最先遇到它们"""
        return lambda: own_distractors, lambda: self.lexicon.same_kind(answer), self.lexicon.by_word.values

    def _pick(self, answer, tiers, usable, compatible, rank, wanted):
        """按候选的先后挑 3 个干扰项，挑不够返回 None。先从头找一个合 wanted 的（没有就算了），再从头补满。
        同一档里先挑这一轮没用过的，再按 rank，其余随机"""
        def candidates(fits):
            for tier in tiers:
                entries = [entry for entry in tier() if entry.word != answer.word and usable(entry) and fits(entry)]
                entries.sort(key=lambda entry: (entry.word in self._used, rank(entry), self.rng.random()))
                yield from entries

        picked = []
        for total, fits in ((1, wanted), (DISTRACTORS, lambda entry: True)):
            for entry in candidates(fits):
                if len(picked) == total:
                    break
                same_round = [e for e in (*picked, entry) if e.word in self.round_words]
                if (all(entry.word != p.word for p in picked) and len(same_round) <= SAME_ROUND_LIMIT
                        and compatible([answer, *picked], entry)):
                    picked.append(entry)
        if len(picked) < DISTRACTORS:
            return None
        self._used.update(entry.word for entry in picked)
        return picked

    def _shuffled(self, entries):
        self.rng.shuffle(entries)
        return entries


class BeginnerQuestions(ExtraQuestions):
    """一、二级的词。词库和素材都只有一、二级的（Lexicon、BeginnerMaterials）"""

    def listen(self, word_id):
        """第一次练习的第一道：听音选词。配不出来时为 None"""
        answer = self.lexicon.by_id.get(word_id)
        return self._listen(word_id, answer, ()) if answer else None

    def pick(self, word_id, history, ready, quiet=False):
        """混合复习里这个词另加的那道题 {preferred, listen, meaning, part, order}，一道也出不了时为 None。
        ready：现成的题 {part: 题, order: 题}，出不了的不带；quiet：不出听音，在其余几种里轮。只给轮到的那种；
        轮到听音、补部件时看词选意思也给：当场不方便听、画不出笔画时换上"""
        answer = self.lexicon.by_id.get(word_id)
        if answer is None:
            return None
        built = {'listen': None if quiet else self._listen(word_id, answer, ()), 'meaning': self._meaning(word_id, answer, ()),
                 'part': ready.get('part'), 'order': ready.get('order')}
        kind = next_beginner_type(history, [kind for kind in BEGINNER_QUESTION_TYPES if built[kind]])
        if kind is None:
            return None
        given = {kind, 'meaning'} if kind in ('listen', 'part') else {kind}
        return {'preferred': kind, **{key: value if key in given else None for key, value in built.items()}}

    def _meaning_of(self, word, own):
        return self.materials.meanings.get(word)

    def _learned_for(self, answer):
        # 学过的二级词也不当一级词的干扰项
        return [entry for entry in self.learned if entry.level <= answer.level]

    def _other_tiers(self, answer, own_distractors):
        """学过的后面：同一级里排在它前面的，更低一级的，最后是同一级里紧接着它学的（刚开始的几个词前面没有几个）"""
        same = sorted((entry for entry in self.lexicon.by_word.values() if entry.level == answer.level), key=lambda entry: entry.order)
        before = [entry for entry in same if entry.order < answer.order]
        after = [entry for entry in same if entry.order > answer.order]
        lower = [entry for entry in self.lexicon.by_word.values() if entry.level < answer.level]
        return lambda: before, lambda: lower, lambda: after[:NEARBY], lambda: after[NEARBY:]


# 前面学过的词不够时，先用后面紧接着的这么多个
NEARBY = 40
