"""例句和词条拼音的统一写法（scripts/pinyin_style.py），和用它给辨析的句子配拼音的脚本"""
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'scripts'))
from pinyin_style import fill_punctuation, syllables, tidy_line, tidy_word, tone  # noqa: E402


def test_syllables_and_tones():
    assert syllables('yíyàng') == ['yí', 'yàng']
    assert syllables("nǚ'ér") == ['nǚ', "'ér"]
    assert [tone(s) for s in syllables('dōngxi')] == [1, 0]


@pytest.mark.parametrize('line, expected', [
    # 「一」「不」写实际读的声调
    ('我们/wǒmen 一样/yīyàng 。', '我们/wǒmen 一样/yíyàng 。'),
    ('一/yī 起/qǐ 去/qù', '一/yì 起/qǐ 去/qù'),
    ('他/tā 不/bù 是/shì 老师/lǎoshī 。', '他/tā 不/bú 是/shì 老师/lǎoshī 。'),
    ('他/tā 不/bù 来/lái 。', '他/tā 不/bù 来/lái 。'),
    ('一个/yīgè 人/rén', '一个/yígè 人/rén'),
    # 数目、停顿前仍读第一声
    ('第一/dìyī 次/cì', '第一/dìyī 次/cì'),
    ('星期一/xīngqīyī 见面/jiànmiàn', '星期一/xīngqīyī 见面/jiànmiàn'),
    # 夹在中间的轻声
    ('试一试/shìyīshì 吧/ba', '试一试/shìyishì 吧/ba'),
    ('来不及/láibùjí 了/le', '来不及/láibují 了/le'),
    ('不得不/bùdébù 走/zǒu', '不得不/bùdébù 走/zǒu'),
    # 词典里读轻声的词、名词后面的「上」「里」
    ('这/zhè 件/jiàn 事情/shìqíng', '这/zhè 件/jiàn 事情/shìqing'),
    ('什么/shénme 地方/dìfāng', '什么/shénme 地方/dìfang'),
    ('桌子/zhuōzi 上/shàng', '桌子/zhuōzi 上/shang'),
    ('冰箱/bīngxiāng 里/lǐ', '冰箱/bīngxiāng 里/li'),
    ('我/wǒ 上/shàng 楼/lóu', '我/wǒ 上/shàng 楼/lóu'),
    ('坐/zuò 上/shàng 车/chē', '坐/zuò 上/shàng 车/chē'),
    ('孩子/háizi 上/shàng 大学/dàxué', '孩子/háizi 上/shàng 大学/dàxué'),
    ('家里/jiālǐ 见/jiàn 过/guò', '家里/jiāli 见/jiàn 过/guo'),
    ('劝/quàn 不住/bùzhù 他/tā', '劝/quàn 不住/buzhù 他/tā'),
    # 一个词里「一」「不」挨着；数目
    ('一不小心/yībùxiǎoxīn', '一不小心/yíbùxiǎoxīn'),
    ('万一/wànyī 下雨/xiàyǔ', '万一/wànyī 下雨/xiàyǔ'),
    ('第/dì 一/yī 次/cì', '第/dì 一/yī 次/cì'),
    ('2/2 月/yuè', '2/èr 月/yuè'),
    # 分开写的姓名
    ('小/xiǎo 王/wáng ， 李/lǐ 老师/lǎoshī', '小/Xiǎo 王/Wáng ， 李/Lǐ 老师/lǎoshī'),
    ('小/xiǎo 刚/gāng 刚/gāng 走/zǒu', '小/Xiǎo 刚/Gāng 刚/gāng 走/zǒu'),
    # 专名大写、数字写读法、粘着的标点分开
    ('他/tā 在/zài 北京/běijīng 。', '他/tā 在/zài 北京/Běijīng 。'),
    ('5/5 分钟/fēnzhōng', '5/wǔ 分钟/fēnzhōng'),
    ('很/hěn 好/hǎo ，其实/qíshí', '很/hěn 好/hǎo ， 其实/qíshí'),
])
def test_tidy_line(line, expected):
    assert tidy_line(line) == expected
    assert tidy_line(expected) == expected, '再跑一遍不变'


def test_empty_and_unknown_tokens_stay():
    assert tidy_line('') == '' and tidy_line(None) == ''
    assert tidy_line('KTV 在/zài 那儿/nàr 。') == 'KTV 在/zài 那儿/nàr 。'


@pytest.mark.parametrize('word, pinyin, expected', [
    ('不过', 'bùguò', 'búguò'), ('一会儿', 'yīhuìr', 'yíhuìr'), ('一切', 'yīqiè', 'yíqiè'), ('受不了', 'shòu bu liǎo', 'shòubuliǎo'),
    ('长城', 'chángchéng', 'Chángchéng'), ('明白', 'míngbái', 'míngbai'), ('暖和', 'nuǎn huo', 'nuǎnhuo'),
    ('一', 'yī', 'yī'), ('不', 'bù', 'bù'), ('只', 'zhǐ / zhī', 'zhǐ / zhī'), ('更好', 'gèng hǎo', 'gèng hǎo'), ('原因', 'yuányīn', 'yuányīn'),
])
def test_tidy_word(word, pinyin, expected):
    assert tidy_word(word, pinyin) == expected == tidy_word(word, expected)


@pytest.mark.parametrize('sentence, line, expected', [
    ('小王：真棒。李老师：是我孙子。', '小/Xiǎo 王/Wáng 真/zhēn 棒/bàng 李/Lǐ 老师/lǎoshī 是/shì 我/wǒ 孙子/sūnzi',
     '小/Xiǎo 王/Wáng ： 真/zhēn 棒/bàng 。 李/Lǐ 老师/lǎoshī ： 是/shì 我/wǒ 孙子/sūnzi 。'),
    ('他说：“好。”', '他/tā 说/shuō 好/hǎo', '他/tā 说/shuō ：“ 好/hǎo 。”'),
    ('他来了。', '他/tā 来/lái 了/le 。', '他/tā 来/lái 了/le 。'),
    # 拼音行缺字、和例句对不上的不动
    ('他昨天来了。', '他/tā 来/lái 了/le', '他/tā 来/lái 了/le'),
    ('他来了吗？', '他/tā 来/lái 了/le', '他/tā 来/lái 了/le'),
    ('他来了。', '', ''),
])
def test_fill_punctuation(sentence, line, expected):
    assert fill_punctuation(sentence, line) == expected
    assert fill_punctuation(sentence, expected) == expected, '再跑一遍不变'


class TestContrastPinyin:
    """一、二级辨析的例句、题干配拼音（工具/一二级/辨析/辨析拼音.py）。素材不在仓库里：脚本复制到临时目录，配一小份素材"""

    @pytest.fixture
    def tool(self, tmp_path, monkeypatch):
        import importlib
        import json
        import shutil
        root, home = Path(__file__).resolve().parent.parent, tmp_path / '学习资料制作'
        code, data = home / '工具/一二级/辨析', home / '2_加工结果/一二级'
        for folder in (code, data / '成品', data / '辨析', tmp_path / 'scripts'):
            folder.mkdir(parents=True)
        shutil.copy(root / '学习资料制作/工具/一二级/辨析/辨析拼音.py', code)
        shutil.copy(root / 'scripts/pinyin_style.py', tmp_path / 'scripts')
        words = {'我': 'wǒ', '你': 'nǐ', '有': 'yǒu', '时间': 'shíjiān', '有时': 'yǒushí', '哪': 'nǎ', '那': 'nà', '哪个': 'nǎge', '个': 'gè', '要': 'yào', '不': 'bù', '去': 'qù',
                 '今天': 'jīntiān', '十': 'shí', '二': 'èr', '两': 'liǎng', '岁': 'suì', '过': 'guò / guo', '中国': 'Zhōngguó', '点儿': 'diǎnr', '女儿': "nǚ'ér", '吃': 'chī', '得': 'de'}
        examples = [{'sentence': '你去过中国。', 'pinyin': '你/nǐ 去/qù 过/guo 中国/Zhōngguó 。'}]
        (data / '成品/素材.json').write_text(json.dumps({'words': [{'hanzi': w, 'pinyin': p, 'examples': examples if w == '过' else []} for w, p in words.items()]}, ensure_ascii=False), encoding='utf-8')
        (data / '辨析/拼音改正.json').write_text(json.dumps({'词': {'有时': None}, '拆': {'哪/那': ['哪个'], '两/二': ['十二']}, '句': {'我得去。': '我/wǒ 得/děi 去/qù 。'}}, ensure_ascii=False), encoding='utf-8')
        monkeypatch.syspath_prepend(str(code))
        monkeypatch.delitem(sys.modules, '辨析拼音', raising=False)
        yield importlib.import_module('辨析拼音')
        sys.modules.pop('辨析拼音', None)

    def test_reads_and_splits(self, tool):
        line = lambda text, *words, blank=None: tool.line_of(text, list(words), blank)[0]
        assert line('你去过中国。', '过', '了') == '你/nǐ 去/qù 过/guo 中国/Zhōngguó 。', '例句库里有的用校对过的'
        assert line('我不去。', '不', '没') == '我/wǒ 不/bú 去/qù 。', '变调'
        assert line('你要哪个？', '哪', '那') == '你/nǐ 要/yào 哪/nǎ 个/ge ？', '这一对的词单独一段，「个」照 nǎge 读轻声'
        assert line('你要哪个？', '你', '我') == '你/nǐ 要/yào 哪个/nǎge ？', '别的对里不拆'
        assert line('我十二岁。', '两', '二') == '我/wǒ 十/shí 二/èr 岁/suì 。'
        assert line('我十二岁。', '我', '你') == "我/wǒ 十二/shí'èr 岁/suì 。", '数目连写，要隔音符号'
        assert line('今天你有时间。', '你', '我') == '今天/jīntiān 你/nǐ 有/yǒu 时间/shíjiān 。', '不切成「有时｜间」'
        assert line('我得去。', '得', '的') == '我/wǒ 得/děi 去/qù 。', '登记过的句子照登记的'
        assert line('你要哪个中国？', '哪', '那', blank=(2, 3)) == '你/nǐ 要/yào 哪/nǎ 个/ge 中国/Zhōngguó ？', '题干在空位两边切开'

    def test_readings_of_a_pair_and_its_problems(self, tool):
        pair = {'word1': '哪', 'word2': '那', 'examples': '✓ 你要哪个？ (Which one?)\n✗ 你要那个？ → 你要哪个？ (Which one?) 哪 asks.',
                'reason': 'Why.\nCommon mistakes:\n· For “x”, don’t say 我去那 ✗. Say 我去哪 ✓.',
                'questions': [{'stem': '你要 ( ) 个中国？', 'correct_answer': '哪'}]}
        lines, stems, _, bad = tool.readings(pair)
        assert set(lines) == {'你要哪个？', '你要那个？', '我去那', '我去哪'} and stems == ['你/nǐ 要/yào 哪/nǎ 个/ge 中国/Zhōngguó ？'] and bad == []
        wrong = lambda text, line, blank=None: tool.problems(text, line, ['哪', '那'], blank)
        assert wrong('我女儿吃点儿。', "我/wǒ 女儿/nǚ'ér 吃/chī 点儿/diǎnr 。") == [], '儿化两个字一个音节，「女儿」两个'
        assert wrong('我去。', '我/wǒ 不/bú 去/qù 。') and wrong('我去。', '我/wǒ 去 。') and wrong('中国。', '中国/Zhōng 。')
        assert wrong('你要哪个？', '你/nǐ 要/yào 哪个/nǎge ？', (2, 3)) == ['空位不是单独一段']
