"""学习资料制作第 3–7 步的纯函数：句首杂质清理、回答整理、单字词的字音。不联网，不调用大模型。"""
import sys
from pathlib import Path

import pytest

pytest.importorskip('pypinyin')
pytest.importorskip('jieba')
pytest.importorskip('openpyxl')
pytest.importorskip('xlrd')
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / '学习资料制作' / '工具'))

import step3_candidates as s3  # noqa: E402  # pyrefly: ignore
import step5_select as s5  # noqa: E402  # pyrefly: ignore
import step6_check_tasks as s6  # noqa: E402  # pyrefly: ignore
import step7_build as s7  # noqa: E402  # pyrefly: ignore
import step6b_fill_from_example as s6b  # noqa: E402  # pyrefly: ignore
import step6d_pair_recheck as s6d  # noqa: E402  # pyrefly: ignore
import step6e_similar_options as s6e  # noqa: E402  # pyrefly: ignore
import step6f_content_fixes as s6f  # noqa: E402  # pyrefly: ignore

SPEAKERS = {'王静', '朋友', '售货员'}


def clean(sentence, word='讨论'):
    return s3.clean_start(sentence, word, SPEAKERS)


class TestCleanStart:
    def test_strips_speaker_quote_and_item_number(self):
        assert clean('朋友：她去年秋天出生的，刚过完一岁生日。', '出生') == '她去年秋天出生的，刚过完一岁生日。'
        assert clean('”3孩子出生以后，从医院回到家中。', '出生') == '孩子出生以后，从医院回到家中。'
        assert clean('”王静：“你别担心。”', '担心') == '“你别担心。”'
        assert clean('6如果你最喜欢灰色。', '如果') == '如果你最喜欢灰色。'
        assert clean('2、时间很紧张。', '紧张') == '时间很紧张。'
        assert clean('2.年龄很重要。', '年龄') == '年龄很重要。'
        assert clean('13797915397002000“那妻子的字条呢？', '字条') == '“那妻子的字条呢？'

    def test_keeps_numbers_that_belong_to_the_sentence(self):
        for s in ('20世纪的黄昏已经来临。', '3天后再讨论。', '8：30开始讨论。', '8:00了，我开始讨论。',
                  '20~30人参加讨论。', '2.5倍的人参加讨论。', '28岁的人参加讨论。'):
            assert clean(s) == s

    def test_keeps_colons_that_are_not_speakers(self):
        assert clean('我决定：明天参加讨论。') == '我决定：明天参加讨论。', '只出现一两次的不是说话人'
        assert clean('售货员：这件衣服打折。', '售货员') == '这件衣服打折。', '标签里的目标词不算用法，后面按分词筛掉'

    def test_speakers_are_labels_seen_at_least_three_times(self):
        sents = [('书', s) for s in ['小丽：好。', '小丽：走吧。', '小丽：对。', '我决定：去。', '罗伟说：好。'] * 1]
        sents += [('书', '罗伟说：好。')] * 3
        assert s3.speaker_labels(sents) == {'小丽'}, '以说话动作结尾的不算'

    def test_sentence_without_prefix_is_unchanged(self):
        assert clean('我们明天再讨论这个问题。') == '我们明天再讨论这个问题。'


class TestTidyCheck:
    def test_joins_split_syllables(self):
        a = {'examples': [{'sentence': '一个活动', 'pinyin': '一个/yí ge 活动/huódòng'}]}
        s6.join_split_pinyin(a)
        assert a['examples'][0]['pinyin'] == '一个/yíge 活动/huódòng'

    def test_fixes_known_wrong_readings(self):
        a = {'examples': [{'sentence': '这个地方很美。', 'pinyin': '这个/zhège 地方/dìfāng 很/hěn 美/měi 。'}]}
        s6.fix_pinyin(a)
        assert a['examples'][0]['pinyin'] == '这个/zhège 地方/dìfang 很/hěn 美/měi 。'

    def test_drops_conflicts_outside_options_and_restores_collocation_spaces(self):
        task = {'collocations': ['收 好'], 'examples': [], 'exercises': {
            'collocation1': {'options': ['流行', '北京'], 'spares': ['饿'], 'correct_answer': '流行'}}}
        a = {'distractor_conflicts': {'collocation1': ['听', '北京', '流行']}, 'collocations': [{'collocation': '收好'}]}
        s6.tidy_check(a, task)
        assert a['distractor_conflicts']['collocation1'] == ['北京']
        assert a['collocations'][0]['collocation'] == '收 好'


class TestSingleCharacterReading:
    def test_follows_the_kept_sense(self):
        sel = {'characters': [{'character': '转', 'pinyin': 'zhuǎn', 'pos': 'v.', 'definition': 'to turn'}]}
        senses = [{'pos': 'v.', 'definition': 'to revolve; to turn; to circle'}]
        assert s7.characters('转', sel, {'word_pinyin': 'zhuàn'}, senses) == \
            [{'character': '转', 'pinyin': 'zhuàn', 'definition': 'v. to revolve; to turn; to circle'}]

    def test_multi_character_words_keep_step4_entries(self):
        sel = {'characters': [{'character': '出', 'pinyin': 'chū', 'pos': 'v.', 'definition': 'to go out'},
                              {'character': '生', 'pinyin': 'shēng', 'pos': 'v.', 'definition': 'to be born'}]}
        assert [c['pinyin'] for c in s7.characters('出生', sel, {'word_pinyin': 'chūshēng'}, [{}])] == ['chū', 'shēng']


class TestTrimLongSentences:
    ORIGINAL = '每天早上9点上班，工资三千来块，试用期一个月。'

    def test_only_a_clause_bounded_by_punctuation(self):
        assert s6.is_clause_of(self.ORIGINAL, '工资三千来块，试用期一个月。')
        assert s6.is_clause_of(self.ORIGINAL, '工资三千来块。'), '末尾的逗号可以改成句号'
        assert not s6.is_clause_of(self.ORIGINAL, '早上9点上班。'), '不能从分句中间截'
        assert not s6.is_clause_of(self.ORIGINAL, '工资三千块，试用期一个月。'), '不能改字'
        assert not s6.is_clause_of(self.ORIGINAL, self.ORIGINAL), '要比原句短'

    def test_validate_trim(self):
        task = {'sentences': {'1': self.ORIGINAL, '2': '他特意拿了个旧书包，要我同他一起到附近的银行取钱。'}}
        assert s6.validate_trim({'trims': {'1': '工资三千来块，试用期一个月。', '2': None}}, task) == []
        assert s6.validate_trim({'trims': {'1': '工资很高。', '2': None}}, task)
        assert s6.validate_trim({'trims': {'1': None}}, task), '漏答'

    def test_apply_keeps_original_and_is_idempotent(self):
        e = {'sentence': self.ORIGINAL, 'tokens': [], 'book': '书', 'complexity': 1.0, 'hsk4_6_words': []}
        sel = {'senses': [{'example': e}], 'exercises': {'fill_word': None}}
        trims = {self.ORIGINAL: '工资三千来块，试用期一个月。'}
        assert s6.apply_trims('工资', sel, trims, {}, {}) == 1
        ex = sel['senses'][0]['example']
        assert (ex['sentence'], ex['original']) == ('工资三千来块，试用期一个月。', self.ORIGINAL)
        s6.apply_trims('工资', sel, trims, {}, {})
        assert sel['senses'][0]['example']['original'] == self.ORIGINAL

    def test_trim_without_the_target_word_is_ignored(self):
        e = {'sentence': self.ORIGINAL, 'tokens': [], 'book': '书', 'complexity': 1.0, 'hsk4_6_words': []}
        sel = {'senses': [{'example': e}], 'exercises': {'fill_word': None}}
        assert s6.apply_trims('上班', sel, {self.ORIGINAL: '工资三千来块，试用期一个月。'}, {}, {}) == 0
        assert sel['senses'][0]['example']['sentence'] == self.ORIGINAL

    def test_bad_trims_fall_back_to_the_original(self):
        task = {'sentences': {'1': self.ORIGINAL, '2': '电视里有很多精彩的体育节目，大家都爱看。'}}
        a = {'trims': {'1': '工资三千来块，试用期一个月。', '2': '电视里有精彩的体育节目。'}}
        s6.drop_bad_trims(a, task)
        assert a['trims']['2'] is None and a['rejected'] == {'2': '电视里有精彩的体育节目。'}
        assert s6.validate_trim(a, task) == []


class TestShortExamplesFirst:
    def test_short_usable_sentence_wins_over_lower_complexity_long_one(self):
        long_s = {'sentence': '每天早上9点上班，工资三千来块，试用期一个月，下个月开始转正。', 'tokens': [], 'complexity': 0.5}
        short_s = {'sentence': '他的工资不高。', 'tokens': ['他', '的', '工资', '不', '高', '。'], 'complexity': 0.9}
        judgment = {'senses': [{'id': 's1', 'pos': 'n.', 'definition': 'wages'}],
                    'sentence_senses': {'1': 's1', '2': 's1'}, 'collocation_senses': {}, 'characters': []}
        candidates = {'sentences': [long_s, short_s], 'collocations_edu': [], 'collocations_wiki': [],
                      'confusables': [], 'hsk_level': 4}
        pool = [f'词{i}' for i in range(40)]
        result = s5.select('工资', candidates, judgment, pool)
        assert result['senses'][0]['example']['sentence'] == '他的工资不高。'


class TestWordsTheTokenizerGlues:
    def test_split_glued_measure_words_and_complements(self):
        assert s3.split_glued(['墙边', '种着', '几棵', '小', '果树'], '棵') == ['墙边', '种着', '几', '棵', '小', '果树']
        assert s3.split_glued(['很帅'], '帅') == ['很', '帅']
        assert s3.split_glued(['桥上', '走'], '桥') == ['桥', '上', '走']
        assert s3.split_glued(['到底'], '底') == ['到底'], '到底不是「底」'

    def test_force_token_for_drafted_sentences(self):
        assert s3.force_token(['我们', '班有', '百分之六十', '的'], '百分之') == ['我们', '班有', '百分之', '六十', '的']
        assert s3.force_token(['这', '篇'], '篇') == ['这', '篇']

    def test_draft_validation(self):
        import draft_examples as d  # noqa: E402  # pyrefly: ignore
        task = {'word': '签证'}
        good = ['我需要先办签证。', '我的签证下个月到期。', '别忘了带签证。', '办签证要几天？']
        assert d.validate({'sentences': good}, task) == []
        assert d.validate({'sentences': good[:3]}, task), '至少 4 句'
        assert d.validate({'sentences': good[:3] + ['签证签证都办好了。']}, task), '目标词只能出现一次'
        assert d.validate({'sentences': good[:3] + ['我需要先办签证']}, task), '要有句末标点'


class TestFillFromExample:
    """第 6b 步：填字题改用学习页上的例句（论文 3.2 节）"""

    def sel(self, sentence, tokens):
        return {'senses': [{'example': {'sentence': sentence, 'tokens': tokens}}], 'exercises': {}}

    def test_blanks_the_last_character_of_the_word_in_the_example(self):
        fill = s6b.fill_from_example('原因', self.sel('我慢慢去想其中的原因。', ['我', '慢慢', '去', '想', '其中', '的', '原因', '。']))
        assert fill['stem'] == '我慢慢去想其中的原 ( ) 。' and fill['correct_answer'] == '因'
        assert fill['sentence'] == '我慢慢去想其中的原因。' and fill['from_example']

    def test_keeps_the_old_question_when_the_word_appears_twice(self):
        assert s6b.fill_from_example('想', self.sel('我想你想我。', ['我', '想', '你', '想', '我', '。'])) is None

    def test_hint_only_when_other_characters_fit(self):
        fill = {'stem': '人 ( ) 人之间应该多一些宽容。', 'correct_answer': '与'}
        assert s6b.question(fill, {'other_fits': [], 'hint': None})['stem'] == '人 ( ) 人之间应该多一些宽容。'
        q = s6b.question(fill, {'other_fits': ['和', '跟'], 'hint': 'yǔ'})
        assert q['stem'] == '人 ( y ) 人之间应该多一些宽容。' and q['hint'] == 'y'
        # 别的能填的字声母相同时给完整拼音（论文 3.2.4）
        assert s6b.question({'stem': '原 ( ) 是什么？', 'correct_answer': '因'}, {'other_fits': ['由'], 'hint': 'yīn'})['hint'] == 'yīn'
        # 提示写的是「拼音以 z 开头」：zh 也以 z 开头，区分不开（租 / 找）；反过来 zh 能和 z 区分开
        assert s6b.question({'stem': '他们就 ( ) 了一个房间。', 'correct_answer': '租'}, {'other_fits': ['找'], 'hint': 'zū'})['hint'] == 'zū'
        assert s6b.question({'stem': '他们就 ( ) 了一个房间。', 'correct_answer': '找'}, {'other_fits': ['租'], 'hint': 'zhǎo'})['hint'] == 'zh'

    def test_author_overrides(self):
        # 作者定下保留原题的：这一步不改
        assert s6b.fill_from_example('各', self.sel('大家各付各的钱。', ['大家', '各', '付', '各', '的', '钱', '。'])) is None
        # 指定了句子的：用那句出题，不用学习页例句，并记下理由
        fill = s6b.fill_from_example('页', self.sel('如果3分钟读一页书，半个小时就可以读10页。', ['如果']))
        assert fill['stem'] == '每天花半个小时来读书，一个月就可以读300 ( ) ，差不多就是一本书了。'
        assert fill['correct_answer'] == '页' and fill['override'] and not fill['same_as_example']

    def test_also_correct_goes_into_options(self):
        # 「师傅」「师父」同音：判分时「父」也算对，放在填字题的 options 里
        fill = {'stem': '我师 ( ) 教我怎么用这个机器。', 'correct_answer': '傅'}
        assert s6b.question(fill, {'other_fits': ['父'], 'hint': 'fu'}, '师傅')['options'] == ['父']
        assert s6b.question({'stem': '原 ( ) 是什么？', 'correct_answer': '因'}, {'other_fits': []}, '原因')['options'] == []

    def test_validate_and_tidy(self):
        task = {'answer': '与'}
        answer = {'other_fits': ['和', '与', '和 '], 'hint': ' Yǔ '}
        s6b.tidy(answer, task)
        assert answer == {'other_fits': ['和'], 'hint': 'yǔ'} and s6b.validate(answer, task) == []
        assert s6b.validate({'other_fits': ['和'], 'hint': None}, task)
        assert s6b.validate({'other_fits': ['和跟'], 'hint': 'yǔ'}, task)
        empty = {'other_fits': [], 'hint': 'yǔ'}
        s6b.tidy(empty, task)
        assert empty['hint'] is None and s6b.validate(empty, task) == []


class TestPairRecheck:
    """第 6d 步：辨析、释义的复查结果套用到素材"""

    def material(self):
        return ([{'hanzi': '原来', 'definition': 'adv. so'}],
                [{'word1': '本来', 'word2': '原来', 'reason': 'old', 'tips': 'tip', 'questions': [{'stem': 'a'}], 'word2_level': 4}])

    FIXES = {'definitions': [{'word': '原来', 'old': 'adv. so', 'new': 'adv. so; originally'}],
             'pairs': [{'word1': '本来', 'word2': '原来', 'why': [], 'old': {'reason': 'old', 'questions': [{'stem': 'a'}]},
                        'new': {'reason': 'new', 'questions': [{'stem': 'b'}]}}]}

    def test_replaces_only_the_listed_fields_and_is_idempotent(self):
        words, pairs = self.material()
        assert s6d.apply_fixes(self.FIXES, words, pairs) == (2, [])
        assert words == [{'hanzi': '原来', 'definition': 'adv. so; originally'}]
        assert pairs == [{'word1': '本来', 'word2': '原来', 'reason': 'new', 'tips': 'tip', 'questions': [{'stem': 'b'}], 'word2_level': 4}]
        assert s6d.apply_fixes(self.FIXES, words, pairs) == (0, [])
        pairs[0]['questions'].append({'stem': 'c'})
        assert self.FIXES['pairs'][0]['new']['questions'] == [{'stem': 'b'}], '素材和复查结果不共用同一个列表'

    def test_single_character_word_updates_its_character(self):
        # 单字词的字页显示同一个释义（第 7 步取第一个义项）：词已经改过、字还是旧的，再跑一次补上
        fixes = {'definitions': [{'word': '呢', 'old': 'part. and...?', 'new': 'part. and...?; going on now | part. other'}]}
        words = [{'hanzi': '呢', 'definition': 'part. and...?; going on now | part. other',
                  'characters': [{'character': '呢', 'definition': 'part. and...?'}]}]
        assert s6d.apply_fixes(fixes, words) == (1, [])
        assert words[0]['characters'][0]['definition'] == 'part. and...?; going on now'
        assert s6d.apply_fixes(fixes, words) == (0, [])
        # 只加了别的义项：字页的第一个义项没变
        fixes = {'definitions': [{'word': '错', 'old': 'adj. wrong', 'new': 'adj. wrong | n. mistake'}]}
        words = [{'hanzi': '错', 'definition': 'adj. wrong', 'characters': [{'character': '错', 'definition': 'adj. wrong'}]}]
        assert s6d.apply_fixes(fixes, words) == (1, []) and words[0]['characters'][0]['definition'] == 'adj. wrong'
        # 字的释义改过、和复查时不一样：不动
        words = [{'hanzi': '错', 'definition': 'adj. wrong | n. mistake', 'characters': [{'character': '错', 'definition': 'adj. bad'}]}]
        assert s6d.apply_fixes(fixes, words) == (0, []) and words[0]['characters'][0]['definition'] == 'adj. bad'

    def test_definition_stem_and_character_can_be_rewritten(self):
        # 「与」：释义题的题干跟着释义改；字的释义写得和第一个义项不一样
        fixes = {'definitions': [{'word': '与', 'old': 'conj. and; together with | prep. with; from', 'new': 'conj. and (formal) | prep. with (formal)',
                                  'character': 'conj. and; with (formal)', 'stem': {'old': 'and; together with', 'new': 'and; with (formal)'}}]}
        words = [{'hanzi': '与', 'definition': 'conj. and; together with | prep. with; from',
                  'characters': [{'character': '与', 'definition': 'conj. and; together with'}],
                  'exercises': [{'question_type': 'definition', 'stem': 'and; together with'}, {'question_type': 'fill_word', 'stem': '人 ( y ) 人'}]}]
        assert s6d.apply_fixes(fixes, words) == (3, [])
        assert words[0]['characters'][0]['definition'] == 'conj. and; with (formal)'
        assert [q['stem'] for q in words[0]['exercises']] == ['and; with (formal)', '人 ( y ) 人']
        assert s6d.apply_fixes(fixes, words) == (0, [])
        words[0]['exercises'][0]['stem'] = 'regenerated'
        changed, notes = s6d.apply_fixes(fixes, words)
        assert changed == 0 and len(notes) == 1 and '题干' in notes[0]

    def test_quiz_shortage_counts_the_final_questions(self):
        questions = [{'correct_answer': '本来'}] * s7.QUIZ_PER_WORD + [{'correct_answer': '原来'}]
        notes = s7.quiz_shortage(('本来', '原来'), questions)
        assert len(notes) == 1 and '「原来」的辨析题只有 1 道' in notes[0]
        assert s7.quiz_shortage(('本来', '原来'), questions + [{'correct_answer': '原来'}] * s7.QUIZ_PER_WORD) == []

    def test_leaves_regenerated_material_alone(self):
        # 素材重做过：有一个字段和复查时不一样，整对都不改（半新半旧的讲解和题目对不上）
        words, pairs = self.material()
        pairs[0]['reason'] = 'regenerated'
        words[0]['definition'] = 'adv. regenerated'
        changed, notes = s6d.apply_fixes(self.FIXES, words, pairs)
        assert changed == 0 and len(notes) == 2 and '原来' in notes[0] and '本来 / 原来' in notes[1]
        assert pairs[0]['questions'] == [{'stem': 'a'}] and words[0]['definition'] == 'adv. regenerated'

    def test_refuses_unknown_or_mismatched_fields(self):
        words, pairs = self.material()
        base = {'word1': '本来', 'word2': '原来'}
        with pytest.raises(ValueError):
            s6d.apply_fixes({'pairs': [{**base, 'old': {'word2_level': 4}, 'new': {'word2_level': 3}}]}, words, pairs)
        with pytest.raises(ValueError):
            s6d.apply_fixes({'pairs': [{**base, 'old': {'reason': 'old'}, 'new': {'tips': 'x'}}]}, words, pairs)


class TestSimilarOptions:
    """第 6e 步：选择题换上同类的干扰项，例句拼音统一写法"""
    PICKS = {'理解': [
        {'stem': 'to understand', 'new_stem': 'to understand (why or how)', 'correct_answer': '理解',
         'old': ['苹果', '理解', '了解', '九'], 'options': ['相信', '理解', '了解', '记得']},
        {'stem': '难 ( )', 'correct_answer': '理解', 'old': ['理解', '船', '呢', '九'], 'options': ['理解', '回答', '选择', '忘记']}]}

    def material(self):
        return [{'hanzi': '理解', 'pinyin': 'lǐjiě', 'examples': [{'sentence': '不难理解。', 'pinyin': '不/bù 难/nán 理解/lǐjiě 。'},
                                                                 {'sentence': '一样难理解。', 'pinyin': '一样/yīyàng 难/nán 理解/lǐjiě 。'}],
                 'exercises': [{'question_type': 'definition', 'stem': 'to understand', 'options': ['苹果', '理解', '了解', '九'], 'correct_answer': '理解'},
                               {'question_type': 'collocation', 'stem': '难 ( )', 'options': ['理解', '船', '呢', '九'], 'correct_answer': '理解'}]}]

    def test_swaps_options_and_stem_once(self):
        words = self.material()
        assert s6e.apply_options(self.PICKS, words) == (2, [])
        assert [(q['stem'], q['options']) for q in words[0]['exercises']] == [
            ('to understand (why or how)', ['相信', '理解', '了解', '记得']), ('难 ( )', ['理解', '回答', '选择', '忘记'])]
        assert s6e.apply_options(self.PICKS, words) == (0, [])

    def test_regenerated_questions_are_reported_not_overwritten(self):
        words = self.material()
        words[0]['exercises'][1]['options'] = ['理解', '山', '水', '火']
        changed, notes = s6e.apply_options(self.PICKS, words)
        assert changed == 1 and len(notes) == 1 and '难 ( )' in notes[0]
        assert words[0]['exercises'][1]['options'] == ['理解', '山', '水', '火']
        assert len(s6e.apply_options(self.PICKS, [])[1]) == 2

    def test_collocation_swapped_together_with_its_question(self):
        swap = {'old': '笨 学生（一级）', 'collocation': '很（一级） 笨', 'translation': 'very stupid'}
        picks = {'笨': [{'stem': '( ) 学生', 'new_stem': '很 ( )', 'correct_answer': '笨', 'old': ['笨', '九'], 'options': ['坏', '笨'], 'swap': swap}]}
        words = [{'hanzi': '笨', 'exercises': [{'stem': '( ) 学生', 'options': ['笨', '九'], 'correct_answer': '笨'}],
                  'collocations': [{'collocation': '笨 学生（一级）', 'translation': 'stupid student', 'audio': '/a.mp3'}],
                  'senses': [{'collocations': [{'collocation': '笨 学生（一级）', 'translation': 'stupid student'}]}]}]
        assert s6e.apply_options(picks, words) == (2, [])
        new = [{'collocation': '很（一级） 笨', 'translation': 'very stupid'}]
        assert words[0]['collocations'] == new == words[0]['senses'][0]['collocations'], '旧录音的地址不留'
        assert words[0]['exercises'] == [{'stem': '很 ( )', 'options': ['坏', '笨'], 'correct_answer': '笨'}]
        assert s6e.apply_options(picks, words) == (0, [])
        words[0]['collocations'], words[0]['senses'] = [], []
        assert len(s6e.apply_options(picks, words)[1]) == 1

    def test_pinyin_of_entries_and_examples(self):
        words = self.material() + [{'hanzi': '不过', 'pinyin': 'bùguò', 'examples': []}]
        assert s6e.tidy_pinyin(words) == 2
        assert words[0]['examples'][1]['pinyin'] == '一样/yíyàng 难/nán 理解/lǐjiě 。' and words[1]['pinyin'] == 'búguò'
        assert s6e.tidy_pinyin(words) == 0


class TestContentFixes:
    """第 6f 步：搭配、字释义、词释义、例句的勘误"""
    SNOW = {'sentence': '那场雪很大。', 'pinyin': '那/nà 场/cháng 雪/xuě 很/hěn 大/dà 。', 'translation': 'That was heavy snow.'}
    GAME = {'sentence': '我看了一场比赛。', 'pinyin': '我/wǒ 看/kàn 了/le 一/yì 场/chǎng 比赛/bǐsài 。', 'translation': 'I watched a match.'}
    FILM = {'sentence': '这场电影很长。', 'pinyin': '这/zhè 场/chǎng 电影/diànyǐng 很/hěn 长/cháng 。', 'translation': 'This movie is long.'}
    OLD = {'collocation': '场 雪（二级）', 'translation': 'a snowfall'}
    KEPT = {'collocation': '场 比赛（三级）', 'translation': 'a match'}
    NEW = {'collocation': '场 电影（一级）', 'translation': 'a movie', 'source': '维基库', 'mutual_information': 2.5}
    FIXES = {'场': {
        'definition': {'old': 'm. spell | m. for exams', 'new': 'm. for games and shows'},
        'collocations': {'old': [OLD, KEPT], 'new': [NEW, KEPT]},
        'examples': {'old': [SNOW, GAME], 'new': [FILM, GAME]}}}

    def material(self):
        return [{'hanzi': '场', 'definition': 'm. spell | m. for exams',
                 'collocations': [dict(self.OLD, audio='/old.mp3'), dict(self.KEPT, audio='/kept.mp3')],
                 'examples': [dict(self.SNOW, audio='/snow.mp3'), dict(self.GAME, audio='/game.mp3')],
                 'senses': [{'example': dict(self.SNOW), 'collocations': [dict(self.OLD)]},
                            {'example': dict(self.GAME), 'collocations': [dict(self.KEPT)]}]}]

    def test_applies_once_and_keeps_audio_of_unchanged_rows(self):
        words = self.material()
        assert s6f.apply_fixes(self.FIXES, words) == (3, [])
        w = words[0]
        assert w['definition'] == 'm. for games and shows'
        assert w['collocations'] == [self.NEW, dict(self.KEPT, audio='/kept.mp3')], '换掉的不留旧录音，没换的沿用'
        assert w['examples'] == [self.FILM, dict(self.GAME, audio='/game.mp3')]
        assert [s['example'] for s in w['senses']] == [self.FILM, self.GAME]
        assert [s['collocations'] for s in w['senses']] == [[self.NEW], [self.KEPT]]
        assert s6f.apply_fixes(self.FIXES, words) == (0, [])

    def test_translation_only_keeps_audio(self):
        words = self.material()
        better = dict(self.SNOW, translation='That was a heavy snowfall.')
        assert s6f.apply_fixes({'场': {'examples': {'old': [self.SNOW, self.GAME], 'new': [better, self.GAME]}}}, words) == (1, [])
        assert words[0]['examples'][0] == dict(better, audio='/snow.mp3')

    def test_two_examples_can_trade_places_and_one_can_go(self):
        words = self.material()
        trade = {'场': {'examples': {'old': [self.SNOW, self.GAME], 'new': [self.GAME, self.FILM]}}}
        assert s6f.apply_fixes(trade, words) == (1, []) and s6f.apply_fixes(trade, words) == (0, [])
        assert [s['example'] for s in words[0]['senses']] == [self.GAME, self.FILM]
        words = self.material()
        assert s6f.apply_fixes({'场': {'examples': {'old': [self.SNOW, self.GAME], 'new': [self.GAME]}}}, words) == (1, [])
        assert [s['example'] for s in words[0]['senses']] == [None, self.GAME]

    def test_changed_material_is_reported_not_overwritten(self):
        words = self.material()
        words[0]['definition'] = 'm. something else'
        changed, notes = s6f.apply_fixes(self.FIXES, words)
        assert changed == 2 and len(notes) == 1 and 'definition' in notes[0]
        assert words[0]['definition'] == 'm. something else'
        assert len(s6f.apply_fixes(self.FIXES, [])[1]) == 3

    def test_unknown_field(self):
        with pytest.raises(ValueError):
            s6f.apply_fixes({'场': {'pinyin': {'old': 'a', 'new': 'b'}}}, self.material())


def test_answer_in_definition_stem_is_reported():
    shown = {'question_type': 'definition', 'stem': 'shopping (the activity, e.g. 网上购物)', 'correct_answer': '购物'}
    fine = {'question_type': 'definition', 'stem': 'two (spoken short form of 两个)', 'correct_answer': '俩'}
    phrase = {'question_type': 'collocation', 'stem': '( ) 中心', 'correct_answer': '购物'}
    notes = s7.answer_in_stem([shown, fine, phrase])
    assert len(notes) == 1 and '购物' in notes[0]


def test_planning_new_batches_ignores_beginner_words(tmp_path, monkeypatch):
    """排新批次时跳过词库里已有材料的词：一、二级的同一个词是另一行、另一份材料，不算已有"""
    import sqlite3
    import plan_batches  # pyrefly: ignore
    path = tmp_path / 'words.db'
    conn = sqlite3.connect(path)
    conn.executescript("""CREATE TABLE word (id INTEGER PRIMARY KEY, hsk_level INTEGER);
        CREATE TABLE character (id INTEGER PRIMARY KEY, character TEXT, word_id INTEGER);
        INSERT INTO word VALUES (1, NULL), (2, 4), (3, 1);
        INSERT INTO character (character, word_id) VALUES ('发', 1), ('生', 1), ('得', 2), ('要', 3);""")
    conn.close()
    monkeypatch.setattr(plan_batches, 'DB', path)
    assert plan_batches.db_words() == {'发生', '得'}
