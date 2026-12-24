"""例句和词条拼音的统一写法（scripts/pinyin_style.py）"""
import os
import sys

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
