"""混合复习两种新题的选项规则（review_round.py），以及仓库里素材文件的格式。接口的测试在 test_api.py 的 TestReviewRound"""
import json
import os
import random
import re
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))
import review_round as rr  # noqa: E402


@pytest.mark.parametrize('spelling, expected', [
    ('shùnlì', ('s', 'un')),     # 平翘舌按一样算
    ('cānjiā', ('c', 'an')),
    ('chángchéng', ('c', 'an')),  # 前后鼻音按一样算
    ('dànǎo', ('d', 'a')),       # 不是 dan + ao
    ("dá'àn", ('d', 'a')),
    ("nǚ'ér", ('n', 'ü')),
    ('yuányīn', ('y', 'üan')),    # j、q、x、y 后面的 u 是 ü
    ('jùzi', ('j', 'ü')),
    ('xuéxí', ('x', 'üe')),
    ('shùxué', ('s', 'u')),
    ('shìjiè', ('s', '-i')),      # 知、资、日这些音节的 i 和 qǐ 的 i 不是一个音
    ('zìjǐ', ('z', '-i')),
    ('rìjì', ('r', '-i')),
    ('qǐchuáng', ('q', 'i')),
    ("ǒu'ěr", ('', 'ou')),
    ('ěrduo', ('', 'er')),
    ('？', ('', '')),
])
def test_first_syllable(spelling, expected):
    assert rr.first_syllable(spelling) == expected


def test_parts_of_speech_written_in_full():
    """一、二级的释义里写全称的词性，和三、四级的缩写算同一种"""
    assert rr.parts_of_speech('modal verb can; may') == rr.parts_of_speech('aux. can') == ['aux']
    assert rr.parts_of_speech('measure word for people') == ['m']
    assert rr.parts_of_speech('measure word: yuan (Chinese money) | measure word for a piece') == ['m', 'm']
    assert rr.parts_of_speech('n. door | measure word: years old') == ['n', 'm'] and rr.parts_of_speech('n. word: what you say') == ['n']
    assert rr.parts_of_speech('v. to want | modal verb to be going to') == ['v', 'aux']
    assert rr.parts_of_speech('n. a phrase you say') == ['n'], '只认每一段开头的'


def test_readings():
    entry = rr.make_entry('只', 'zhǐ / zhī')
    assert entry.readings == {'zhǐ', 'zhī'} and entry.toneless == {'zhi'}
    assert rr.make_entry('长江', 'Chángjiāng').readings == {'chángjiāng'}
    assert rr.make_entry('更好', 'gèng hǎo').readings == {'gènghǎo'}
    assert rr.make_entry('女', 'nǚ').toneless == {'nü'}, 'ü 的两点不是声调'


def test_parts_of_speech():
    assert rr.parts_of_speech('n. science; knowledge | adj. scientific') == ['n', 'adj']
    assert rr.parts_of_speech('adj./adv. on time') == ['adj', 'adv']
    assert rr.parts_of_speech('m. classifier for games, films etc.') == ['m']
    assert rr.parts_of_speech('happen; occur') == []


def test_gloss_fragments():
    assert rr.gloss_fragments('to bring; to lead (sb)') == {'bring', 'lead (sb)'}
    assert rr.gloss_fragments('The  end; an idea;') == {'end', 'idea'}
    assert rr.gloss_fragments('total') == {'total'}, '不是开头的 to 加空格就不去'


MATERIALS = {
    'version': 'v1',
    'gloss': {'顺利': 'smooth; going well', '顺便': 'on the way', '水平': 'level', '睡觉': 'to sleep', '生活': 'life',
              '意思': 'meaning', '意见': 'opinion; view', '看法': 'view', '得': 'must', '买': 'to buy', '卖': 'to sell',
              '辆': 'measure word: cars', '张': 'measure word: flat things', '位': 'measure word: people',
              '条': 'measure word: long things', '高速公路': 'highway', '不得不': 'to have to'},
    'fillerGloss': {'好看': 'good-looking', '次': 'measure word: times'},
    'noMeaning': ['把'], 'noExtra': ['的'], 'pinyinHint': {'得': 'děi'},
    'meaningConflicts': [['看法', '意思']],
    'listenConflicts': [['顺利', '生活']],
}
ROWS = [
    # 词号、汉字、拼音、释义、录音、等级
    (1, '顺利', 'shùnlì', 'adj. smooth', 'a1', 4), (2, '顺便', 'shùnbiàn', 'adv. on the way', 'a2', 4),
    (3, '水平', 'shuǐpíng', 'n. level', 'a3', 4), (4, '睡觉', 'shuìjiào', 'v. to sleep', 'a4', None),
    (5, '生活', 'shēnghuó', 'n. life', 'a5', 4), (6, '意思', 'yìsi', 'n. meaning', 'a6', 4),
    (7, '意见', 'yìjiàn', 'n. opinion', 'a7', 4), (8, '看法', 'kànfǎ', 'n. view', 'a8', 4),
    (9, '得', 'děi / dé', 'aux. must', 'a9', 4), (10, '买', 'mǎi', 'v. to buy', 'a10', 3), (11, '卖', 'mài', 'v. to sell', 'a11', 3),
    (12, '辆', 'liàng', 'm. classifier', 'a12', 3), (13, '张', 'zhāng', 'm. classifier', 'a13', 3),
    (14, '位', 'wèi', 'm. classifier', 'a14', 3), (15, '条', 'tiáo', 'm. classifier', 'a15', 4),
    (16, '高速公路', 'gāosù gōnglù', 'n. highway', 'a16', 4), (17, '不得不', 'bùdébù', 'adv. have to', 'a17', 4),
    (18, '的', 'de', 'part. of', 'a18', 3), (19, '把', 'bǎ', 'prep. (disposal)', 'a19', 3),
    (20, '没录音', 'méi lùyīn', 'n. silent', '', 4),
]


def _questions(learned=(), round_words=(), rows=ROWS, pairs=((6, 7),), seed=0, **changes):
    lexicon = rr.Lexicon(rows, pairs)
    return rr.ExtraQuestions(rr.Materials({**MATERIALS, **changes}), lexicon, [lexicon.by_word[w] for w in learned],
                             round_words, random.Random(seed))


def _texts(question):
    return [option['text'] for option in question['options']]


def _many(word_id, kind, times=60, **kwargs):
    """同一个词出很多次（随机），每次的选项"""
    return [_texts(_questions(seed=seed, **kwargs).for_word(word_id)[kind]) for seed in range(times)]


def test_question_shapes():
    extra = _questions().for_word(9)
    listen, meaning = extra['listen'], extra['meaning']
    assert (listen['id'], listen['type'], listen['audio'], listen['answer']) == ('listen-9', 'listen', 'a9', '得')
    assert {o['text']: o['audio'] for o in listen['options']}['得'] == 'a9', '词库里的词用自己的录音'
    assert (meaning['id'], meaning['type'], meaning['stem'], meaning['answer']) == ('meaning-9', 'meaning', '得', 'must')
    assert meaning['pinyin'] == 'děi', '多音字带拼音：词库里有两个读音，只写短释义对应的那个'
    assert _questions().for_word(1)['meaning']['pinyin'] is None
    for question in (listen, meaning):
        assert len(set(_texts(question))) == 4 and question['answer'] in _texts(question)


def test_answer_position_varies():
    assert len({options.index('顺利') for options in _many(1, 'listen')}) == 4


def test_words_without_extra_questions():
    questions = _questions()
    assert questions.for_word(18) is None, 'noExtra'
    assert questions.for_word(19)['meaning'] is None and questions.for_word(19)['listen'], 'noMeaning 只考听音'
    assert questions.for_word(19)['preferred'] == 'listen'
    assert questions.for_word(20) is None, '没有录音、素材里也没有英文'
    assert questions.for_word(999) is None
    four = questions.for_word(16)
    assert four['listen'] is None and four['meaning'], '四个字的词凑不够同样字数的选项：不出，不拿别的长度硬凑'


def test_meaning_conflicts():
    for options in _many(8, 'meaning'):  # 看法 view
        assert 'opinion; view' not in options, '有相同的英文片段'
        assert 'meaning' not in options, '素材里标了不能同题的'
    for options in _many(6, 'meaning'):  # 意思
        assert 'opinion; view' not in options, '易混淆词对里的一对'
    # 干扰项之间也不能有相同的片段、不能是标了不能同题的一对
    for options in _many(1, 'meaning', times=200):
        assert not {'opinion; view', 'view'} <= set(options)
        assert not {'meaning', 'view'} <= set(options)


def test_conflicts_cover_words_with_the_same_gloss():
    """名单写了「顺便」不能配「睡觉」；「生活」的英文和「睡觉」一字不差，学习者看到的是同一个选项，也不能配"""
    gloss = {**MATERIALS['gloss'], '生活': 'to rest', '睡觉': 'to rest'}
    for options in _many(2, 'meaning', gloss=gloss, meaningConflicts=[['顺便', '睡觉']]):
        assert 'to rest' not in options


def test_measure_words_only_go_with_measure_words():
    for options in _many(12, 'meaning'):
        assert all(text.startswith('measure word') for text in options)
    # 别的词不强求；量词不够 3 个就不出
    few = [row for row in ROWS if row[1] not in ('位', '条')]
    assert _questions(rows=few).for_word(12)['meaning'] is None
    # 补位的低级词按英文里写没写 measure word 算
    questions = _questions(rows=[row for row in ROWS if row[1] != '条'])
    assert 'measure word: times' in _texts(questions.for_word(12, [questions.entry('次'), questions.entry('好看')])['meaning'])


def test_listen_options_have_the_same_length_and_different_sounds():
    rows = ROWS + [(21, '顺力', 'shùnlì', 'n. (同音)', 'a21', 4), (22, '麦', 'mài', 'n. wheat', 'a22', 4),
                   (23, '埋', 'mái', 'v. to bury', 'a23', 4), (24, '喝', 'hē', 'v. to drink', 'a24', 4),
                   (25, '吃', 'chī', 'v. to eat', 'a25', 4)]
    for options in _many(1, 'listen', rows=rows):
        assert all(len(text) == 2 for text in options)
        assert '顺力' not in options, '同音'
        assert '生活' not in options, '素材里标了不能同题的'
    for word_id, limit in ((10, 2), (24, 1)):  # 答案是「买」时可以有一个只差声调的；是「喝」时，「买卖埋麦」最多来一个
        for options in _many(word_id, 'listen', rows=rows, times=100):
            assert len(set(options) & {'买', '卖', '麦', '埋'}) <= limit, '两个干扰项同音或只差声调，学习者就知道都不是答案'
            assert '的' not in options, '虚词不当选项'


@pytest.mark.parametrize('one, other, same', [
    ('hǎo', 'hào', False), ('miàn', 'mian4', True), ('zi', 'zi5', True), ('zǐ', 'zi', False), ('zhǐ / zhī', 'zhī', False),
    ('Zhōng', 'zhōng', True), ('lǜ', 'lù', False), ('nǚ', 'nü3', True), ('jué', 'jiào', False), ('', 'a', False)])
def test_same_reading_of_a_character(one, other, same):
    assert (rr.character_readings(one) == rr.character_readings(other)) is same


def test_listen_prefers_similar_first_syllable():
    near = {'顺便', '水平', '睡觉'}  # 声母 sh；生活不能同题，其余三个听开头就能排除
    for options in _many(1, 'listen'):
        assert set(options) == near | {'顺利'}


def test_one_distractor_starts_like_the_answer():
    """听音题：学过的词开头都不像时，从别处找一个像的，另外两个仍用学过的；找不到像的也照样出"""
    learned = ('意思', '意见', '看法')
    for options in _many(3, 'listen', learned=learned):  # 水平
        assert len(set(options) & set(learned)) == 2 and len(set(options) & {'顺利', '顺便', '睡觉', '生活'}) == 1
    for options in _many(3, 'listen', learned=(*learned, '睡觉')):
        assert '睡觉' in options and len(set(options) & set(learned)) == 2, '学过的里面有像的就用学过的'
    lonely = [row for row in ROWS if row[1] in ('水平', *learned)]
    assert _questions(rows=lonely).for_word(3)['listen']


def test_words_with_a_twin_say_both_meanings_when_they_are_the_wrong_choice():
    """大纲按意思分成两个词的（两：two、50 grams）：考它自己写要考的那个意思，当别的词的错误选项时两个都写，
    不然只学过前一个的以为自己记错了。两个意思都要和别的选项分得开"""
    both = {'optionGloss': {'水平': 'life; level', '好看': 'good-looking; fine', '没有': 'not in the pool'}}
    question = _questions(**both).for_word(3)['meaning']
    assert question['answer'] == 'level' and 'level' in _texts(question)
    seen = set()
    for word_id in (1, 2, 5, 6):
        for texts in _many(word_id, 'meaning', **both):
            assert 'level' not in texts and 'not in the pool' not in texts
            assert not {'life', 'life; level'} <= set(texts), '「life; level」和「life」不能同题'
            seen |= set(texts)
    assert 'life; level' in seen
    # 听音题的选项选错以后告诉学习者的意思也一样；答案自己的不变
    for seed in range(60):
        for option in _questions(seed=seed, **both).for_word(3)['listen']['options']:
            assert option['text'] != '水平' or option['meaning'] == 'level'
        for option in _questions(seed=seed, **both).for_word(1)['listen']['options']:
            assert option['text'] != '水平' or option['meaning'] == 'life; level'


def test_meaning_prefers_learned_words_of_the_same_kind():
    """选意思：先用学过的同词性的词，再用现成的干扰项；学过、但词性不同的排在后面，不然只有答案的词性对得上"""
    # 意思、意见是易混淆词对里的一对，只能放一个；睡觉是动词
    seen = {tuple(sorted(set(options) - {'level', 'life', 'highway'}))
            for options in _many(3, 'meaning', learned=('生活', '高速公路', '意思', '意见', '睡觉'))}
    assert seen == {('meaning',), ('opinion; view',)}, '够 3 个就只用这些；随机取，不总是同样几个'
    for seed in range(30):
        questions = _questions(learned=('生活', '睡觉', '顺便'), seed=seed)
        own = [questions.entry(word) for word in ('意思', '好看')]
        assert set(_texts(questions.for_word(3, own)['meaning'])) == {'level', 'life', 'meaning', 'good-looking'}
        # 现成的、同等级同词性的都没有时，再用学过的别的词
        questions = _questions(rows=[row for row in ROWS if row[1] in ('水平', '买', '卖', '睡觉', '得', '不得不')],
                               learned=('睡觉', '买'), seed=seed)
        assert {'to sleep', 'to buy'} <= set(_texts(questions.for_word(3)['meaning']))


def test_brackets_do_not_give_the_answer_away():
    """答案带括号时，有带括号的干扰项就放一个；没有也照样出"""
    gloss = {**MATERIALS['gloss'], '水平': 'level (of ability)', '买': 'to buy (things)'}
    for options in _many(3, 'meaning', gloss=gloss, learned=('生活', '意思', '高速公路')):
        assert 'to buy (things)' in options
        assert len(set(options) & {'life', 'meaning', 'highway'}) == 2
    gloss['买'] = 'to buy'
    for options in _many(3, 'meaning', times=5, gloss=gloss):
        assert len(options) == 4


def test_at_most_one_word_from_the_same_round():
    """只学过这一轮四个词的人：每题最多放一个同一轮的词，不然四道题选项一样，最后一道能用排除法"""
    numbers = {row[1]: row[0] for row in ROWS}
    for kind, round_words in (('listen', ('顺利', '顺便', '水平', '睡觉')), ('meaning', ('水平', '生活', '意思', '高速公路'))):
        words = {MATERIALS['gloss'][w] if kind == 'meaning' else w for w in round_words}
        for seed in range(30):
            questions = _questions(learned=round_words, round_words=round_words, seed=seed)
            for word in round_words:
                question = questions.for_word(numbers[word])[kind]
                assert len(words & set(_texts(question)) - {question['answer']}) == 1


def test_own_distractors_come_before_the_word_list():
    questions = _questions()
    own = [questions.entry('好看'), questions.entry('意思'), questions.entry('生活')]
    extra = questions.for_word(1, own)
    assert set(_texts(extra['meaning'])) == {'smooth; going well', 'good-looking', 'meaning', 'life'}
    assert '好看' not in _texts(extra['listen']), '不知道读音的查不了同音，不进听音题'
    questions = _questions(fillerPinyin={'好看': 'hǎokàn'})
    filler = questions.entry('好看', audio='f1')
    listen = questions.for_word(1, [filler, *own[1:]])['listen']
    assert {'text': '好看', 'audio': 'f1', 'meaning': 'good-looking', 'pinyin': 'hǎokàn'} in listen['options'], '素材给了拼音就能用'


def test_preferred_type():
    both = ['listen', 'meaning']
    assert {rr.preferred_type(n, None, both) for n in (1, 2)} == set(both), '没考过的按词号奇偶'
    assert rr.preferred_type(1, ('listen', False), both) == 'listen', '答错的那种再考一次'
    assert rr.preferred_type(1, ('listen', True), both) == 'meaning'
    assert rr.preferred_type(1, ('meaning', True), both) == 'listen'
    assert rr.preferred_type(1, ('listen', True), ['listen']) == 'listen', '只出得了一种就考那种'
    assert rr.preferred_type(1, None, []) is None


def test_bad_materials(tmp_path, capsys):
    path = tmp_path / 'review_questions.json'
    assert rr.load_materials(str(path)) is None, '文件不在'
    good = json.dumps(MATERIALS, ensure_ascii=False)
    for number, broken in enumerate((
            good[:50], '[]', 'null', '{}', json.dumps({**MATERIALS, 'version': 3}), json.dumps({**MATERIALS, 'gloss': []}),
            json.dumps({**MATERIALS, 'gloss': {}}), json.dumps({**MATERIALS, 'gloss': {'看': 1}}),
            json.dumps({**MATERIALS, 'gloss': {'看': ' '}}), json.dumps({**MATERIALS, 'noExtra': '的'}), json.dumps({**MATERIALS, 'pinyinHint': ['得']}),
            json.dumps({**MATERIALS, 'meaningConflicts': [['看法']]}), json.dumps({**MATERIALS, 'listenConflicts': {'重': '种'}}))):
        path.write_text(broken, encoding='utf-8')
        os.utime(path, (number, number))
        capsys.readouterr()
        assert rr.load_materials(str(path)) is None, broken
        assert rr.load_materials(str(path)) is None
        assert capsys.readouterr().err.count('素材用不了') == 1, '同一份坏文件只报一次'
    path.write_text(good, encoding='utf-8')
    materials = rr.load_materials(str(path))
    assert materials.version == 'v1', '换成好的不用重启'
    assert rr.load_materials(str(path)) is materials, '没改过不重读'


def test_materials_in_the_repository():
    path = PROJECT_ROOT / 'data' / 'review_questions.json'
    materials = rr.load_materials(str(path))
    assert materials is not None, '仓库里的素材文件格式不对'
    data = json.loads(path.read_text(encoding='utf-8'))
    # 名单里的词两边都要写对：写错一个字，这条规则就悄悄不起作用
    known = set(data['gloss']) | set(data['fillerGloss']) | set(data['noMeaning']) | set(data['noExtra'])
    for key in ('meaningConflicts', 'listenConflicts'):
        assert {word for pair in data[key] for word in pair} <= known, key
        assert all(a != b for a, b in data[key]), key
    assert set(data['pinyinHint']) <= known
    # 同音同形的另一个词：两个意思都写
    from same_words import OTHER_MEANING
    assert all(first in data['optionGloss'][word].split(';')[0] and data['optionGloss'][word] != data['gloss'][word] for word, first in OTHER_MEANING.items())


# ---- 一、二级 ----

# 词号、汉字、拼音、释义、录音、等级、第几个学
BEGINNER_ROWS = [
    (1, '我', 'wǒ', 'pron. I; me', 'b1', 1, 1), (2, '你', 'nǐ', 'pron. you', 'b2', 1, 2), (3, '好', 'hǎo', 'adj. good; fine', 'b3', 1, 3),
    (4, '吃', 'chī', 'v. to eat', 'b4', 1, 4), (5, '茶', 'chá', 'n. tea', 'b5', 1, 5), (6, '水', 'shuǐ', 'n. water', 'b6', 1, 6),
    (7, '车', 'chē', 'n. car', 'b7', 1, 7), (8, '书', 'shū', 'n. book', 'b8', 1, 8), (9, '学生', 'xuésheng', 'n. student', 'b9', 1, 9),
    (10, '老师', 'lǎoshī', 'n. teacher', 'b10', 1, 10), (11, '朋友', 'péngyou', 'n. friend', 'b11', 1, 11), (12, '吗', 'ma', 'part. used at the end of a question', 'b12', 1, 12),
    (13, '商店', 'shāngdiàn', 'n. store', 'b13', 1, 13), (14, '饭店', 'fàndiàn', 'n. restaurant | n. hotel', 'b14', 1, 14),
    (21, '请', 'qǐng', 'v. please (to ask someone politely to do something for you) | v. to invite', 'b21', 2, 21), (22, '书店', 'shūdiàn', 'n. bookstore', 'b22', 2, 22),
    (23, '旅馆', 'lǚguǎn', 'n. hotel', 'b23', 2, 23), (24, '超市', 'chāoshì', 'n. supermarket', 'b24', 2, 24),
    (25, '常', 'cháng', 'adv. often', 'b25', 2, 25), (26, '春', 'chūn', 'n. spring', 'b26', 2, 26), (27, '错', 'cuò', 'adj. wrong', 'b27', 2, 27),
]
BEGINNER_EXCEPTIONS = {'version': 'b1', 'noMeaning': ['吗'], 'meaningConflicts': [['商店', '超市']], 'listenConflicts': []}


def _beginner(learned=(), round_words=(), seed=0, rows=BEGINNER_ROWS, pairs=(), **changes):
    lexicon = rr.Lexicon(rows, pairs)
    materials = rr.BeginnerMaterials({**BEGINNER_EXCEPTIONS, **changes}, [(row[1], row[2], row[3]) for row in rows])
    return rr.BeginnerQuestions(materials, lexicon, [lexicon.by_word[w] for w in learned], round_words, random.Random(seed))


def test_beginner_glosses_come_from_the_word_list():
    materials = _beginner().materials
    assert materials.gloss['好'] == 'good; fine' and materials.gloss['饭店'] == 'restaurant', '第一条意思，不带词性'
    assert materials.gloss['请'] == 'please', '太长的不写括号里的'
    assert '吗' not in materials.gloss and materials.meanings['吗'] == 'used at the end of a question', '语法词不考意思，选错了照样告诉它的意思'
    assert rr.first_meaning('modal verb can; may (it is allowed)') == 'can; may (it is allowed)'
    assert rr.first_meaning('phrase hello; hi') == 'hello; hi'


def test_measure_words_written_either_way_go_together():
    """自己有意思的量词写成「measure word: years old」：照样只和量词同题，选项照原样写"""
    texts = {'岁': 'measure word: years old', '次': 'measure word: times (as in “three times”)', '本': 'measure word for books', '间': 'measure word for rooms',
             '水': 'n. water', '茶': 'n. tea', '人': 'n. person', '去': 'v. to go'}
    rows = [(i, word, f'{"bpmfdtnl"[i - 1]}ā', text, f'/a/{i}.mp3', 1, i) for i, (word, text) in enumerate(texts.items(), 1)]
    for seed in range(20):
        questions = _beginner(learned='水茶人', seed=seed, rows=rows)
        assert {o['text'] for o in questions._meaning(1, questions.lexicon.by_id[1], ())['options']} == {texts[word] for word in '岁次本间'}


def test_beginner_meanings_that_are_too_close_never_share_a_question():
    materials = _beginner().materials
    assert materials.same_meaning('商店', '超市') and materials.same_meaning('超市', '商店'), '手写的'
    assert materials.same_meaning('商店', '书店'), 'store 和 bookstore'
    assert materials.same_meaning('旅馆', '饭店') and materials.same_meaning('饭店', '旅馆'), '第二条意思也算'
    assert not materials.same_meaning('茶', '水')
    for seed in range(60):
        texts = {o['word'] for o in _beginner(seed=seed)._meaning(24, _beginner().lexicon.by_id[24], ())['options']}
        assert '商店' not in texts, texts


@pytest.mark.parametrize('learned', [(), ('你', '好'), ('书店', '超市', '春', '错', '常')])
def test_beginner_distractors_never_come_from_a_higher_level(learned):
    """一级词的干扰项都是一级的，哪怕学习者已经学过二级词"""
    lexicon = _beginner().lexicon
    for seed in range(60):
        questions = _beginner(learned=learned, seed=seed)
        for word_id in (4, 5):
            for question in (questions._listen(word_id, lexicon.by_id[word_id], ()), questions._meaning(word_id, lexicon.by_id[word_id], ())):
                words = {o.get('word') or o['text'] for o in question['options']}
                assert all(lexicon.by_word[w].level == 1 for w in words), words


def test_beginner_listening_uses_earlier_words_and_one_that_starts_alike():
    """听音的干扰项：学过的，再是同一级里排在前面的；读音不同，至少一个开头听着像"""
    lexicon = _beginner().lexicon
    for seed in range(80):
        question = _beginner(seed=seed).listen(7)  # 车 chē 第 7 个学
        others = [o['text'] for o in question['options'] if o['text'] != '车']
        assert len(others) == 3 and all(lexicon.by_word[w].order < 7 for w in others), others
        assert {'吃', '茶'} & set(others), 'ch 开头的至少一个'
        assert question['answer'] == '车' and question['audio'] == 'b7'
    # 第一个学的词前面什么都没有：用后面紧接着的，照样出得来
    assert len(_beginner().listen(3)['options']) == 4
    # 选错了要告诉的意思：语法词的也有
    options = [o for seed in range(40) for o in _beginner(learned=('吗',), seed=seed).listen(1)['options']]
    assert {o['meaning'] for o in options if o['text'] == '吗'} <= {'used at the end of a question'}


def test_later_words_come_in_only_when_there_are_not_enough_earlier_ones(monkeypatch):
    syllables = ['bā', 'pō', 'mī', 'fū', 'dē', 'tà', 'nì', 'lú', 'gé', 'kě']
    rows = [(i, f'词{i}', syllables[i % 10] + 'ng' * (i // 10), 'n. x', f'c{i}', 1, i) for i in range(1, 90)]
    monkeypatch.setattr(rr, 'NEARBY', 10)
    for seed in range(30):
        words = _texts(_beginner(rows=rows, seed=seed).listen(2))
        assert all(int(w[1:]) <= 12 for w in words), f'先用紧接着要学的：{words}'


def test_beginner_question_types_take_turns():
    every = ['listen', 'meaning', 'part', 'order']
    pick = rr.next_beginner_type
    assert pick([], every) == 'listen', '没考过的按先后'
    assert pick([('listen', True)], every) == 'meaning'
    assert pick([('listen', True), ('meaning', True), ('part', True)], every) == 'order'
    assert pick([('listen', False), ('meaning', True)], every) == 'listen', '上次答错的先再考'
    assert pick([('listen', False), ('listen', True)], every) == 'meaning', '后来答对了就换下一种'
    assert pick([('listen', False), ('meaning', False)], every) == 'meaning', '几种都错过：最近错的'
    assert pick([(kind, True) for kind in ('order', 'listen', 'part', 'meaning')], every) == 'order', '都考过了：隔得最久的'
    assert pick([('part', False)], ['listen', 'meaning']) == 'listen', '这次出不了的不等它'
    assert pick([], []) is None


def test_beginner_pick_gives_the_chosen_one_and_a_spare():
    part, order = {'id': 'part-5'}, {'id': 'order-5'}
    ready = {'part': part, 'order': order}
    questions = _beginner()
    first = questions.pick(5, [], ready)
    assert first['preferred'] == 'listen' and first['listen'] and first['meaning'] and not first['part'] and not first['order'], '不方便听时换看词选意思'
    third = questions.pick(5, [('listen', True), ('meaning', True)], ready)
    assert third['preferred'] == 'part' and third['part'] is part and third['meaning'] and not third['listen'] and not third['order'], '画不出部件时也换看词选意思'
    last = questions.pick(5, [('listen', True), ('meaning', True), ('part', True)], ready)
    assert (last['preferred'], last['order'], last['listen'], last['meaning'], last['part']) == ('order', order, None, None, None)
    assert questions.pick(5, [('listen', True)], {})['preferred'] == 'meaning'
    assert questions.pick(999, [], ready) is None
    assert questions.pick(12, [('listen', True)], {})['preferred'] == 'listen', '语法词不考意思，又没有别的：再听一次'


def test_listening_options_say_how_they_are_read():
    """只差声调的选错了，光说意思看不出错在哪。词库里写了两个读音的，照素材标的那个（录音读的也是它）；没标的拿不准，不带"""
    rows = [*ROWS, (90, '只', 'zhǐ / zhī', 'adv. only', 'w90', 3), (91, '差', 'chà / chā', 'adj. poor', 'w91', 3)]
    shown = {}
    for word_id in (90, 91):
        for seed in range(30):
            question = _questions(rows=rows, seed=seed, pinyinHint={'只': 'zhǐ'}).for_word(word_id)['listen']
            shown.update({o['text']: o.get('pinyin') for o in question['options']} if question else {})
    assert shown['只'] == 'zhǐ' and shown['差'] is None
    spelled = {row[1]: row[2] for row in rows}
    assert len(shown) > 5 and all(pinyin == spelled[word] for word, pinyin in shown.items() if '/' not in spelled[word])
    for option in _beginner().listen(7)['options']:
        assert option['pinyin'] == next(row[2] for row in BEGINNER_ROWS if row[1] == option['text'])


def test_no_listening_when_it_is_not_convenient():
    both = _questions().for_word(1)
    quiet = _questions().for_word(1, quiet=True)
    assert both['listen'] and both['meaning'] and quiet['listen'] is None and quiet['preferred'] == 'meaning' and quiet['meaning']
    assert _questions().for_word(1, last=('listen', False), quiet=True)['preferred'] == 'meaning', '上次听音错了也不再考'
    assert _questions(noMeaning=['顺利']).for_word(1, quiet=True) is None, '只出得了听音的词，这次没有新题'
    # 一、二级：听音从没考过，也不等它，在其余几种里轮
    ready, history = {'part': {'id': 'part-5'}, 'order': {'id': 'order-5'}}, [('listen', False)]
    for expected in ('meaning', 'part', 'order', 'meaning'):
        question = _beginner().pick(5, history, ready, quiet=True)
        assert (question['preferred'], question['listen']) == (expected, None)
        history.append((expected, True))
    assert _beginner().pick(12, [], {}, quiet=True) is None and _beginner().pick(12, [], {'order': ready['order']}, quiet=True)['preferred'] == 'order'


def test_beginner_words_that_sound_too_close_never_share_a_question():
    """读音不同、刚学的人却听不出的（吧、八）写在 listenConflicts，两个方向都不同题"""
    words = lambda word_id, **changes: {w for seed in range(60) for w in _texts(_beginner(seed=seed, **changes).listen(word_id))}
    assert '吃' in words(5) and '茶' in words(4)
    for pair in (['吃', '茶'], ['茶', '吃']):
        assert '吃' not in words(5, listenConflicts=[pair]) and '茶' not in words(4, listenConflicts=[pair])


def test_beginner_materials_in_the_repository():
    data = json.loads((PROJECT_ROOT / 'data' / 'beginner_questions.json').read_text(encoding='utf-8'))
    materials = rr.BeginnerMaterials(data, [('好', 'hǎo', 'adj. good')])
    assert materials.version == data['version']
    assert len({frozenset(pair) for pair in data['meaningConflicts']}) == len(data['meaningConflicts']), '没有写重的'
    for bad in ({**data, 'version': ''}, {**data, 'noMeaning': 'x'}, {**data, 'meaningConflicts': [['好']]}, {**data, 'listenConflicts': None}, []):
        with pytest.raises(ValueError):
            rr.BeginnerMaterials(bad, [])


QUESTION_LIST = PROJECT_ROOT / 'data' / 'learning_materials' / 'hsk12' / '词的题目.json'


@pytest.mark.skipif(not QUESTION_LIST.exists(), reason='含教材原句，不在仓库里，由 scripts/import_hsk12.py 生成')
def test_beginner_question_list():
    questions = json.loads(QUESTION_LIST.read_text(encoding='utf-8'))['words']
    for word, entry in questions.items():
        assert entry['glyph']['char'] in word and entry['glyph']['mode'] in ('write', 'part'), word
        if 'part' in entry:
            part = entry['part']
            assert part['char'] in word and part['answer'] in [o['part'] for o in part['options']] and len({o['part'] for o in part['options']}) == 4, word
            right = next(o for o in part['options'] if o['part'] == part['answer'])
            assert (right['char'], right['strokes'], right['box']) == (part['char'], part['strokes'], part['box']), word
            assert {key: right[key] for key in ('meaning', 'pinyin') if key in right}.items() <= part['about'].items(), f'{word}：正确的那个照这个字的讲解说'
            assert not any(o['part'] == '木' and o['char'] == '条' for o in part['options'] if o is not right), word
        if 'order' in entry:
            order = entry['order']
            assert ''.join(order['tiles']) == order['sentence'].replace(' ', '') and 3 <= len(order['tiles']) <= 10, word
            assert all(sorted(other) == sorted(order['tiles']) and other != order['tiles'] for other in order['accept']), word
            assert len(order['tilePinyin']) == len(order['tiles']) and word in order['tiles'][order['target']], word
            assert all(re.fullmatch(r"[^\W\d_]+(?:['’ ][^\W\d_]+)*", reading) for reading in order['tilePinyin']), f'{word}：词块拼音只有音节，{order["tilePinyin"]}'
        assert entry['glyph']['mode'] == 'write' or entry['part']['char'] == entry['glyph']['char'], word
