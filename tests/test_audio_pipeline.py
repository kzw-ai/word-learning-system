"""学习资料制作第 8 步（发音音频）的纯函数：读音标注、音标、对话说话人。不联网，不调用 Azure。"""
import sys
from pathlib import Path

import pytest

pytest.importorskip('pypinyin')
pytest.importorskip('jieba')
pytest.importorskip('openpyxl')
pytest.importorskip('xlrd')
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / '学习资料制作' / '工具'))

import step6g_collocation_pinyin as phrases  # noqa: E402  # pyrefly: ignore
import step8_audio  # noqa: E402  # pyrefly: ignore
import step8c_check_audio as check_audio  # noqa: E402  # pyrefly: ignore
import tts  # noqa: E402  # pyrefly: ignore


class TestPhonemeMarks:
    def test_sapi_notation(self):
        assert [tts.to_sapi(s) for s in ('děi', 'nǚ', 'lǜ', 'lüè', 'qù', 'ba')] == \
            ['dei 3', 'nv 3', 'lv 4', 'lue 4', 'qu 4', 'ba 5']

    def test_marks_only_where_the_usual_reading_differs(self):
        assert tts.marked([('我', 'wǒ'), ('得', 'děi'), ('走', 'zǒu'), ('了', 'le'), ('。', None)]) == \
            '我<phoneme alphabet="sapi" ph="dei 3">得</phoneme>走了。'
        assert tts.marked([('长城', 'chángchéng')]) == '长城', '默认就读对的不标'
        assert tts.marked([('喜欢', 'xǐhuan')]) == '喜欢', '只差轻声不标'

    def test_sandhi_and_erhua_are_left_to_the_engine(self):
        assert tts.marked([('不', 'bú'), ('去', 'qù')]) == '不去'
        assert tts.marked([('一个', 'yígè')]) == '一个'
        assert '<phoneme' not in tts.marked([('点儿', 'diǎnr')])

    def test_numbers_are_read_whole(self):
        assert tts.marked([('需要', 'xūyào'), ('47', '47'), ('分钟', 'fēnzhōng')]) == '需要47分钟'
        assert tts.marked([('71%', '71%'), ('1957', 'yījiǔwǔqī')]) == '71%1957'

    def test_known_misreadings_are_marked(self):
        """Azure 自己会读错、规则又不会标的（2026-12-24 查录音查出来的）：单独一个字、句子和搭配里的指定位置"""
        mark = '<phoneme alphabet="sapi" ph="{}">{}</phoneme>'.format
        assert tts.marked([('差', 'chà')]) == mark('cha 4', '差')
        assert tts.marked([('', None), ('种', 'zhǒng'), ('习惯', None)]) == mark('zhong 3', '种') + '习惯'
        assert tts.marked([('种', None), ('文化', 'wénhuà'), ('', None)]) == mark('zhong 3', '种') + '文化', '搭配里没有拼音的字也能标'
        assert tts.marked([('我', 'wǒ'), ('还', 'hái'), ('给', 'gěi'), ('它们', 'tāmen'), ('照', 'zhào')]) == '我' + mark('hai 2', '还') + '给它们照'
        # 别的读音、别的地方不受影响
        assert '<phoneme' not in tts.marked([('种', None), ('树', 'shù')]) + tts.marked([('差不多', 'chàbuduō')])
        assert tts.marked([('种', 'zhòng')]) == mark('zhong 4', '种'), '「种地」的种照原来的规则标'

    def test_misreading_tables_are_consistent(self):
        import re
        for ch, readings in tts.MISREAD_ALONE.items():
            assert len(ch) == 1 and all(tts.split_syllables(ch, py) for py in readings), ch
        for part, (i, py) in tts.MISREAD_IN.items():
            text = re.sub(r'[\^$]', '', re.sub(r'\((.*?)\|.*?\)', r'\1', part))
            assert tts.split_tone(py)[0] in {tts.split_tone(r)[0] for r in tts.readings(text[i])}, f'{part} 的第 {i} 个字不读 {py}'

    def test_numeric_tones_are_understood(self):
        assert [tts.to_sapi(s) for s in ('xiang4', 'de5')] == ['xiang 4', 'de 5']

    def test_text_is_escaped(self):
        assert tts.marked([('A<B&C', None)]) == 'A&lt;B&amp;C'


class TestSentenceTokens:
    def test_every_speaker_label_is_dropped(self):
        tokens = step8_audio.sentence_tokens(
            '小王：表演得真棒。李老师：是我孙子。',
            '小/xiǎo 王/wáng 表演/biǎoyǎn 得/de 真/zhēn 棒/bàng 李/lǐ 老师/lǎoshī 是/shì 我/wǒ 孙子/sūnzi')
        assert ''.join(t for t, _ in tokens) == '表演得真棒。是我孙子。'

    def test_reported_speech_is_read(self):
        for sentence in ('她想：幸亏当时自己没拒绝他的邀请。', '他说：我明天来。'):
            assert ''.join(t for t, _ in step8_audio.sentence_tokens(sentence, '')) == sentence

    def test_aligns_around_missing_punctuation_and_truncated_lines(self):
        assert step8_audio.sentence_tokens('生意就这样成了。', '生意/shēngyì 就/jiù 这样/zhèyàng 成/chéng') == \
            [('生意', 'shēngyì'), ('就', 'jiù'), ('这样', 'zhèyàng'), ('成', 'chéng'), ('了。', None)]

    def test_collocation_level_notes_are_removed(self):
        assert step8_audio.collocation_tokens('认真（三级） 考虑', '考虑', 'kǎolǜ') == \
            [('认真', None), ('考虑', 'kǎolǜ'), ('', None)]


class TestCheckAudio:
    """第 8c 步：发音评测的结果和校对过的拼音比，挑出可能读错的多音字"""

    SENTENCE = [('我', 'wǒ'), ('还', 'hái'), ('给', 'gěi'), ('它们', 'tāmen'), ('照', 'zhào'), ('了', 'le'), ('照片', 'zhàopiàn')]

    def heard(self, *syllables):
        return [(s[:-1], int(s[-1]), 100.0) for s in syllables]

    def test_expected_uses_checked_pinyin_then_word_readings(self):
        assert check_audio.expected([('了解', None), ('情况', 'qíngkuàng'), ('。', None)]) == \
            [('了', 'liao', 3), ('解', 'jie', 3), ('情', 'qing', 2), ('况', 'kuang', 4)]
        assert [c for c, *_ in check_audio.expected([('点儿', 'diǎnr')])] == ['点'], '儿化不算一个音节'

    def test_finds_the_misread_character_and_its_position(self):
        got = self.heard('wo3', 'huan2', 'gei3', 'ta1', 'men5', 'zhao4', 'le5', 'zhao4', 'pian4')
        assert check_audio.suspicious(check_audio.expected(self.SENTENCE), got) == [(1, '还', 'hai 2', 'huan 2')]

    def test_sandhi_neutral_tone_and_spoken_variants_are_not_misreadings(self):
        want = check_audio.expected([('那', 'nà'), ('一个', 'yígè'), ('好', 'hǎo'), ('朋友', 'péngyou')])
        assert check_audio.suspicious(want, self.heard('nei4', 'yi1', 'ge5', 'hao2', 'peng2', 'you3')) == []

    def test_numbers_and_dropped_particles_do_not_shift_the_comparison(self):
        want = check_audio.expected([('13', None), ('层', 'céng'), ('还', 'hái'), ('空', 'kōng'), ('啊', 'a')])
        assert check_audio.suspicious(want, self.heard('shi2', 'san1', 'ceng2', 'hai2', 'kong4')) == [(2, '空', 'kong 1', 'kong 4')]

    def test_single_characters(self, monkeypatch):
        """单独一个字不送评测，和指定读音的版本比；词里读轻声的字念本调不算错"""
        read_as = {}  # 录音实际读的音
        monkeypatch.setattr(check_audio, 'version', lambda tokens, i, sapi: sapi)
        monkeypatch.setattr(check_audio, 'distance', lambda mp3, sapi: 0.0 if read_as['now'] == sapi else 4.0)
        monkeypatch.setattr(check_audio, 'assess', lambda *a: pytest.fail('单字不该送评测'))
        monkeypatch.setattr(tts, 'MISREAD_ALONE', {})

        def check(ch, py, sapi):
            read_as['now'] = sapi
            return check_audio.check('a.mp3', [(ch, py)])
        assert check('拾', 'shi', 'shi 2') == [] and check('切', 'qiè', 'qie 4') == []
        assert check('匙', 'shi', 'chi 2') == [('匙', 'shi 5', '另一个音')]
        assert check('切', 'qiè', 'qie 1') == [('切', 'qie 4', '另一个音')]


class TestCollocationPinyin:
    """第 6g 步：搭配的拼音行"""
    ENTRIES = {'发生': 'fā shēng', '只': 'zhǐ / zhī', '还': 'huán', '不': 'bù', '一样': 'yíyàng'}
    EXAMPLES = {'容易': {'róngyì': 3}, '只': {'zhǐ': 5}, '上': {'shang': 9, 'shàng': 1}, '厕所': {'cèsuǒ': 1}, '关': {'guān': 2}, '对': {'duì': 4}}

    def line(self, text):
        import collections
        return phrases.pinyin_line(text, self.ENTRIES, {w: collections.Counter(c) for w, c in self.EXAMPLES.items()})

    def test_readings_come_from_entries_then_examples(self):
        assert self.line('容易（三级）发生') == ('容易/róngyì 发生/fāshēng', [])
        assert self.line('不（一级） 对') == ('不/bú 对/duì', []), '变调和例句一样'

    def test_readings_that_differ_inside_a_phrase(self):
        assert self.line('只（三级） 老虎')[0].startswith('只/zhī '), '量词'
        assert self.line('还（二级） 以为')[0].startswith('还/hái ')
        assert self.line('还 书')[0].startswith('还/huán ')
        assert self.line('改变 不（一级） 了')[0] == '改变/gǎibiàn 不/bu 了/liǎo'
        assert self.line('上（一级） 厕所')[0] == '上/shàng 厕所/cèsuǒ'
        assert self.line('关 上（一级）')[0] == '关/guān 上/shang'

    def test_placeholders_and_unspaced_text(self):
        assert self.line('因为 X，所以（二级） X')[0] == '因为/yīnwèi X ， 所以/suǒyǐ X'
        assert self.line('读一（一级） 遍')[0] == '读/dú 一/yí 遍/biàn'

    def test_words_without_a_settled_reading_are_listed(self):
        assert self.line('上（一级） 网站')[1] == ['网站 wǎngzhàn'], '哪里都没有的词要看一眼'

    def test_fixes_match_their_phrases(self):
        for text, fix in phrases.FIXES.items():
            words = {t.rsplit('/', 1)[0]: t for t in fix.split()} if isinstance(fix, str) else fix
            assert all(w in text for w in words), text
            assert not isinstance(fix, str) or ''.join(words) == text
