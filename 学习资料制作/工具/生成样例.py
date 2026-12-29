#!/usr/bin/env python3
"""从正式素材里挑出一份可以公开的样例，写进 data/sample_materials/（提交在仓库里，别人下载代码后用 scripts/import_sample_materials.py 装上）。

  python3 学习资料制作/工具/生成样例.py            # 只核对，不写
  python3 学习资料制作/工具/生成样例.py --write    # 核对通过才写

正式素材不公开：部分搭配取自没写明许可的语料库（例句、辨析题里的教材原句 2026-12-30 起已全部换成自己写的）。样例里的每个词都要满足：
1. 例句、搭配都标着是我们编写的（改写自教材的也不要）。
2. 它的例句、题干、连词成句，和本机所有教材的文字（课文和扫描识别的全书）比过，没有相同的：整句五个字以上在教材里原样出现，
   或者有连续八个字相同，都算。辨析题的题干有一些是教材原句，素材里没有标，所以每一句都要比。
   辨析讲解里举的短例子（「他跑得很快」「爸爸和妈妈」）谁都会这么写，只看有没有连续八个字相同。
有一条不满足就列出来、不写文件。只能在有 1_源数据/ 的机器上跑。

录音、来源这些字段不带：录音不提交，前端没有录音时用浏览器朗读。
"""
from __future__ import annotations

import csv
import json
import re
import sys
import zipfile
from pathlib import Path

W = Path(__file__).resolve().parent.parent
ROOT = W.parent
MATERIALS = ROOT / 'data' / 'learning_materials'
OUT = ROOT / 'data' / 'sample_materials'
BATCH = '样例'
APPROVED = '作者已审核'

# 四个级别都有；有照片的、补部件的、能连词成句的都有几个；三、四级高中低频都有；没有搭配的（他、那么、其实）只留几个，和正式词库的比例差不多
WORDS = {
    1: '一 二 三 你 女 日 他 她 的 月 个 和 里 天 今天 十 现在 明天 块 玩 本 觉得 件 小时 爸爸 上课 好看 起床 开车 打电话 做饭 中午 妹妹',
    2: '得 画 还是 那么 地 从 楼 让 条 跑步 身体 离 旅游 旁边 有意思 奶茶 游泳 门口 那样 小时候 帮忙 奶奶',
    3: '国家 以后 张 其实 后来 句 别的 有关 只能 变成 面前 运动员 懂得 小区 游客 留学生 路边 后天 放学 耳机 高铁',
    4: '并 之间 之中 之前 另 也许 能够 目前 表现 竟然 快递 加油 答应 日常 环保 公共 受伤 健身 气温 度假 教练 停车 网购 扫码',
}
SAME_RUN, WHOLE_SENTENCE = 8, 5
_NOT_HANZI = re.compile(r'[^一-鿿]')


def hanzi_only(text):
    return _NOT_HANZI.sub('', text)


def textbook_text():
    """本机所有教材的文字，只留汉字"""
    source, parts = W / '1_源数据', []
    for path in sorted([*(source / '教材语料').rglob('*'), *(source / '教材PDF' / '识别结果').rglob('*')]):
        if path.suffix in ('.txt', '.md', '.csv', '.json'):
            parts.append(hanzi_only(path.read_text(encoding='utf-8', errors='ignore')))
        elif path.suffix == '.docx':
            parts.append(hanzi_only(re.sub(r'<[^>]+>', '', zipfile.ZipFile(path).read('word/document.xml').decode('utf-8'))))
    text = '|'.join(filter(None, parts))
    if len(text) < 500_000:
        raise SystemExit(f'教材文字只有 {len(text)} 字，源数据不全，核对不了')
    return text


def copied(sentence, textbooks, whole=True):
    """这句和教材相同的那一段；没有为空。whole：短句整句相同也算（有几句的，一句句分开比）"""
    text = hanzi_only(sentence)
    for one in map(hanzi_only, re.split('[。！？]', sentence)) if whole else ():
        if len(one) >= WHOLE_SENTENCE and one in textbooks:
            return one
    return next((run for i in range(len(text) - SAME_RUN + 1) if (run := text[i:i + SAME_RUN]) in textbooks), '')


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def ours(source):
    return bool(source) and '编写' in source and '改写' not in source


def pick(item, *keys):
    return {key: item[key] for key in keys if key in item}


def slim(w, level, order=None):
    """只留导入要用的"""
    return {
        **pick(w, 'hanzi', 'pinyin', 'definition'),
        'hsk_level': level, **({'order': order} if order else {}),
        'characters': [pick(c, 'character', 'pinyin', 'definition') for c in w['characters']],
        'collocations': [pick(c, 'collocation', 'translation') for c in w['collocations']],
        'examples': [pick(e, 'sentence', 'pinyin', 'translation') for e in w['examples']],
        'exercises': [pick(q, 'question_type', 'stem', 'options', 'correct_answer') for q in w['exercises']],
    }


def slim_pair(p):
    out = pick(p, 'word1', 'word2', 'word2_level', 'reason', 'difference', 'examples', 'tips', 'difficulty_level', 'readings')
    for key in ('word1_reading', 'word2_reading'):
        if p.get(key):
            out[key] = pick(p[key], *(k for k in p[key] if k != 'audio'))
    return {**out, 'questions': [{k: v for k, v in q.items() if k != 'audio'} for q in p['questions']]}


def sentences(text):
    """讲解里的一个个中文句子：英文、括号、标点都当断开"""
    return re.findall(r'[一-鿿，、：“”]+', text)


def key_text(collocation):
    return re.sub(r'（[^）]*）|\s+', '', collocation)


def lines_of(content):
    """一个词（一条）一行：改了哪个词，提交记录里一眼看得出"""
    line = lambda value: json.dumps(value, ensure_ascii=False)
    parts = []
    for key, value in content.items():
        if isinstance(value, list):
            parts.append(f'{line(key)}: [\n' + ',\n'.join(map(line, value)) + '\n]')
        elif isinstance(value, dict):
            parts.append(f'{line(key)}: {{\n' + ',\n'.join(f'{line(k)}: {line(v)}' for k, v in value.items()) + '\n}')
        else:
            parts.append(f'{line(key)}: {line(value)}')
    return '{' + ',\n'.join(parts) + '}\n'


def main(argv):
    beginner = read(MATERIALS / 'hsk12' / '素材.json')
    batches = [read(path) for level in (3, 4) for path in sorted((MATERIALS / f'hsk{level}').glob('*.json'))]
    levels = {}
    for level in (3, 4):
        with open(ROOT / 'data' / f'hsk{level}_frequency_tiers.csv', encoding='utf-8', newline='') as f:
            levels.update({row['word']: level for row in csv.DictReader(f)})
    known = {(w['hsk_level'], w['hanzi']): w for w in beginner['words']}
    known.update({(levels.get(w['hanzi']), w['hanzi']): w for b in batches for w in b['words']})
    pairs = [*((p, None) for p in beginner['confusable_pairs']), *((p, b) for b in batches for p in b.get('confusable_pairs', []))]
    questions = read(MATERIALS / 'hsk12' / '词的题目.json')['words']
    pinyin = read(MATERIALS / '搭配拼音.json')['collocations']
    textbooks, problems = textbook_text(), []

    def check(what, texts):
        for text in texts:
            if run := copied(text, textbooks):
                problems.append(f'{what}：「{text}」和教材相同：{run}')

    chosen, lines, word_questions = {}, {}, {}
    for level, names in WORDS.items():
        for hanzi in names.split():
            w = known.get((level, hanzi))
            if w is None:
                problems.append(f'{level} 级没有「{hanzi}」')
                continue
            where = f'{level} 级「{hanzi}」'
            problems += [f'{where}的例句来自 {e.get("book")}：{e["sentence"]}' for e in w['examples'] if not ours(e.get('book'))]
            problems += [f'{where}的搭配来自 {c.get("source")}：{c["collocation"]}' for c in w['collocations'] if not ours(c.get('source'))]
            check(where, [e['sentence'] for e in w['examples']])
            check(where, [re.sub(r'\([^()]*\)', q['correct_answer'], q['stem']) for q in w['exercises'] if q['question_type'] not in ('definition', 'collocation')])
            for c in w['collocations']:
                if line := pinyin.get(key_text(c['collocation'])):
                    lines[key_text(c['collocation'])] = line
                else:
                    problems.append(f'{where}的搭配没有拼音：{c["collocation"]}')
            if level in (1, 2):
                word_questions[hanzi] = questions[hanzi]
                if order := questions[hanzi].get('order'):
                    check(where + '连词成句', [order['sentence']])
            chosen.setdefault(level, []).append(slim(w, level, w.get('order') if level in (1, 2) else None))

    # 两个词都在样例里的词对。word1 是后学的那个，归在它那一级
    beginners, others = ({h for level in side for h in WORDS[level].split()} for side in ((1, 2), (3, 4)))
    kept = {'hsk12': [], 3: [], 4: []}
    for p, batch in pairs:
        near = beginners if p.get('word2_level') in (1, 2) else others
        if p['word1'] not in (others if batch else beginners) or p['word2'] not in near:
            continue
        stems = [re.sub(r'\([^()]*\)', q['correct_answer'], q['stem']) for q in p['questions']]
        explained = [s for text in [*(p[key] for key in ('reason', 'difference', 'examples', 'tips')), *(q.get('explanation', '') for q in p['questions'])] for s in sentences(text)]
        found = [run for texts, whole in ((stems, True), (explained, False)) for text in texts if (run := copied(text, textbooks, whole))]
        if found:
            print(f'词对 {p["word1"]}/{p["word2"]} 里有教材的句子，不收：{"、".join(found)}')
            continue
        kept['hsk12' if batch is None else levels[p['word1']]].append(slim_pair(p))

    files = {
        'hsk1-2.json': {'batch': BATCH, 'status': APPROVED, 'words': sorted(chosen[1] + chosen[2], key=lambda w: w['order']), 'confusable_pairs': kept['hsk12']},
        'hsk3.json': {'batch': BATCH, 'status': APPROVED, 'words': chosen[3], 'confusable_pairs': kept[3]},
        'hsk4.json': {'batch': BATCH, 'status': APPROVED, 'words': chosen[4], 'confusable_pairs': kept[4]},
        'word_questions.json': {'words': word_questions},
        'collocation_pinyin.json': {'collocations': lines},
    }
    print('各级词数：' + '，'.join(f'{level} 级 {len(words)}' for level, words in chosen.items()) + f'，一共 {sum(map(len, chosen.values()))}')
    print('易混淆词对：' + '、'.join(f'{p["word1"]}/{p["word2"]}' for group in kept.values() for p in group))
    if problems:
        print(f'❌ {len(problems)} 处不能公开，什么都没有写：\n' + '\n'.join(problems), file=sys.stderr)
        return 1
    if '--write' in argv:
        OUT.mkdir(parents=True, exist_ok=True)
        for name, content in files.items():
            (OUT / name).write_text(lines_of(content), encoding='utf-8')
        print(f'已写入 {OUT}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
