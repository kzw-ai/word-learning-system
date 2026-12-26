"""第 6g 步　搭配的拼音（学习页「Common phrases」每条搭配下面的拼音行，2026-12-25），见 制作流程.md。

用法：学习资料制作/.venv/bin/python 学习资料制作/工具/step6g_collocation_pinyin.py [--db 路径]
        从库里（默认 words_extended.db；本地库比服务器旧时，用跑过启动初始化的副本）论文词库、三级、四级的所有搭配生成拼音，
        写到 data/learning_materials/搭配拼音.json（{去掉注释和空格的搭配: 拼音行}），单词接口按清单给每条搭配带上拼音。
        清单不提交，部署时连同批次素材复制到服务器；换了清单不用重启后端。
        一、二级的搭配也在这份清单里，拼音由 工具/一二级/搭配拼音.py 生成：这里不重做，清单里已有的原样留着。

拼音行和例句的写法一样（「改变/gǎibiàn 不/bu 了/liǎo」），由 pinyinLine 显示。读音依次取自：词条的拼音、READING、
例句拼音行里这个词最常用的读音、pypinyin；最后按 pinyin_style.tidy_line 统一写法。同一个字在搭配里读另一个音的登记在 FIXES。
新出现的、改过的搭配会列出来，里面有多个读音的、哪里都没有现成读音的词标「看一眼」，逐条看过再用；读错的加进 FIXES 重跑。
"""
import collections
import json
import re
import sqlite3
import sys

import jieba
from pypinyin import Style, lazy_pinyin

import common
from step8_audio import THESIS_DB
from step8b_option_audio import word_pinyin

sys.path.insert(0, str(common.W.parent / 'scripts'))
from pinyin_style import tidy_line  # noqa: E402

MANIFEST = common.W.parent / 'data' / 'learning_materials' / '搭配拼音.json'
NOTE = re.compile(r'（[^）]*）')
HANZI = re.compile('[\u4e00-\u9fff]')

# 搭配 → 其中读另一个音的词（整条的读音都要定时写整行）
FIXES = {
    '胳膊长': {'长': 'cháng'}, '鼻子长': {'长': 'cháng'}, '历史长': {'长': 'cháng'},
    '只老虎': {'只': 'zhī'}, '只猫': {'只': 'zhī'}, '只熊猫': {'只': 'zhī'},
    '还以为': {'还': 'hái'}, '还来得及': {'还': 'hái'}, '等地': {'地': 'dì'},
    '种葡萄': {'种': 'zhòng'}, '种树': {'种': 'zhòng'}, '种草': {'种': 'zhòng'}, '种植物': {'种': 'zhòng'},
    '改变不了': '改变/gǎibiàn 不/bu 了/liǎo',
}
# 库里没有这个词，pypinyin 的读法又和《现代汉语词典》不同的
READING = {'先生': 'xiānsheng', '妈妈': 'māma', '休息': 'xiūxi', '部分': 'bùfen', '一点儿': 'yìdiǎnr'}
# 没有按词分开的搭配里，jieba 切得不对的
SPLIT = {'从大到小': ['从', '大', '到', '小'], '读一': ['读', '一'], '喝一': ['喝', '一'], '不分': ['不', '分']}


def clean(text):
    """「改变 不（一级） 了」→「改变不了」；接口用同样的写法查清单（app_phase.collocation_pinyin）"""
    return re.sub(r'\s+', '', NOTE.sub('', text))


def words_of(text, known):
    """原文用空格分好了词；个别没分开的（「生活方便了」）再切一次"""
    for piece in re.sub(r'([，。！？])', r' \1 ', NOTE.sub(' ', text)).split():
        if piece in SPLIT:
            yield from SPLIT[piece]
        elif piece in known or not HANZI.search(piece):
            yield piece
        else:
            yield from jieba.lcut(piece)


def pinyin_line(text, entries, examples):
    """返回 (拼音行, 要看一眼的词)"""
    fix = FIXES.get(clean(text), {})
    if isinstance(fix, str):
        return fix, []
    out, doubtful = [], []
    for word in words_of(text, entries.keys() | examples.keys()):
        if not HANZI.search(word):
            out.append(word)
            continue
        entry, seen = entries.get(word, '').replace(' ', ''), examples.get(word, collections.Counter())
        if word in fix:
            py = fix[word]
        elif word == '上' and not out:
            py = 'shàng'  # 「上厕所」：开头的是动词；「关上」由 tidy_line 写成轻声
        else:
            if entry and '/' not in entry:
                py = entry
            elif word in READING:
                py = READING[word]
            elif seen:
                py = seen.most_common(1)[0][0]
            else:
                py = ''.join(lazy_pinyin(word, style=Style.TONE, v_to_u=True))
            # 「一」「不」的变调、人名地名的大写由 tidy_line 定，不用看
            if word not in '一不' and len({p.lower() for p in (entry, *seen) if p}) != 1:
                doubtful.append(f'{word} {py}')
        out.append(f'{word}/{py}')
    return tidy_line(' '.join(out)), doubtful


def example_readings(conn):
    """例句拼音行里每个词的读音和次数"""
    out = collections.defaultdict(collections.Counter)
    for (line,) in conn.execute(f'SELECT example.pinyin FROM example JOIN word ON word.id = word_id WHERE {common.NOT_BEGINNER}'):
        for token in (line or '').split():
            word, _, py = token.rpartition('/')
            if word:
                out[word][py] += 1
    return out


def main(db=THESIS_DB):
    conn = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
    entries, examples = word_pinyin(conn), example_readings(conn)
    texts = [t for (t,) in conn.execute(f'''SELECT collocation FROM collocation JOIN word ON word.id = word_id
                                            WHERE {common.NOT_BEGINNER} ORDER BY word_id, collocation.id''')]
    conn.close()
    old = json.loads(MANIFEST.read_text(encoding='utf-8'))['collocations'] if MANIFEST.exists() else {}
    manifest = {}
    for text in texts:
        line, doubtful = pinyin_line(text, entries, examples)
        key = clean(text)
        if ''.join(t.rsplit('/', 1)[0] for t in line.split()) != key:
            raise SystemExit(f'「{text}」的拼音行和原文对不上：{line}')
        if manifest.setdefault(key, line) != line:
            raise SystemExit(f'「{key}」有两种读法，要在 FIXES 里定一个：{manifest[key]} ／ {line}')
        if old.get(key) != line:
            print(('改  ' if key in old else '新  ') + line + (f'　← 看一眼：{"、".join(doubtful)}' if doubtful else ''))
    # 不是这里生成的：一、二级的（也可能是换掉的旧搭配，留着没有人用，不碍事）
    others = {key: line for key, line in old.items() if key not in manifest}
    common.write_json(MANIFEST, {'collocations': {**manifest, **others}})
    print(f'{len(manifest)} 条搭配 → {MANIFEST}' + (f'；清单里另外 {len(others)} 条原样留着' if others else ''))


if __name__ == '__main__':
    args = sys.argv[1:]
    main(args[args.index('--db') + 1] if '--db' in args else THESIS_DB)
