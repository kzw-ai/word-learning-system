#!/usr/bin/env python3
"""查学习者看得到的每一句里还有没有教材的句子：例句、填字题、连词成句、辨析题和辨析讲解。

  python3 学习资料制作/工具/教材重合.py [--write 清单.json]     # 在仓库根目录跑；两三分钟以内

算有的：标着来自教材、改写自教材、没标来源的例句；整句（六个字以上）在教材里原样出现，或者有连续九个字相同。
教材文字是 1_源数据/ 里的课文和扫描识别的全书，只在这台机器上有。「你叫什么名字」这样谁都会说的短句不算。
"""
import glob
import json
import re
import sys
import zipfile
from pathlib import Path

W = Path(__file__).resolve().parent.parent
M = W.parent / 'data' / 'learning_materials'
WHOLE, RUN = 6, 9
hanzi = lambda text: re.sub(r'[^一-鿿]', '', text)
own = lambda source: bool(source) and '编写' in source and '改写' not in source


def textbooks():
    source, parts = W / '1_源数据', []
    for path in sorted([*(source / '教材语料').rglob('*'), *(source / '教材PDF' / '识别结果').rglob('*')]):
        if path.suffix in ('.txt', '.md', '.csv', '.json'):
            parts.append(hanzi(path.read_text(encoding='utf-8', errors='ignore')))
        elif path.suffix == '.docx':
            parts.append(hanzi(re.sub(r'<[^>]+>', '', zipfile.ZipFile(path).read('word/document.xml').decode('utf-8'))))
    text = '|'.join(filter(None, parts))
    if len(text) < 500_000:
        raise SystemExit('教材文字不全')
    return text


BOOKS = None


def same(sentence):
    """和教材相同的那一段，没有为空。几句的分开看"""
    global BOOKS
    BOOKS = BOOKS or textbooks()
    for one in map(hanzi, re.split('[。！？!?]', sentence)):
        if len(one) >= WHOLE and one in BOOKS:
            return one
    text = hanzi(sentence)
    return next((text[i:i + RUN] for i in range(len(text) - RUN + 1) if text[i:i + RUN] in BOOKS), '')


def filled(question):
    return re.sub(r'\([^()]*\)', question['correct_answer'], question['stem'])


def main(argv):
    found = {'examples': [], 'fills': [], 'orders': [], 'pairs': [], 'notes': []}
    root = Path(argv[argv.index('--root') + 1]) if '--root' in argv else M   # --root：查别处的一套素材（换教材句/成品）
    files = [root / 'hsk12' / '素材.json', *map(Path, sorted(glob.glob(str(root / 'hsk[34]' / '*.json'))))]
    made = root / 'hsk12' / '词的题目.json'
    orders = json.loads(made.read_text(encoding='utf-8'))['words'] if made.exists() else json.loads((root / 'hsk12' / '题型素材.json').read_text(encoding='utf-8'))
    for path in files:
        data, name = json.loads(path.read_text(encoding='utf-8')), f'{path.parent.name}/{path.name}'
        for w in data['words']:
            texts = [e['sentence'] for e in w['examples']]
            for i, e in enumerate(w['examples']):
                run = same(e['sentence'])
                if run or not own(e.get('book')):
                    found['examples'].append({'file': name, 'word': w['hanzi'], 'at': i, 'sentence': e['sentence'], 'book': e.get('book'), 'same': run})
            for i, q in enumerate(w['exercises']):
                if q['question_type'] in ('definition', 'collocation'):
                    continue
                # 用的就是上面某条例句的，跟着例句换
                if hanzi(filled(q)) not in map(hanzi, texts) and (run := same(filled(q))):
                    found['fills'].append({'file': name, 'word': w['hanzi'], 'at': i, 'sentence': filled(q), 'same': run})
            order = orders.get(w['hanzi'], {}).get('order') if path.parent.name == 'hsk12' else None
            if order and order['sentence'] not in texts and (run := same(order['sentence'])):
                found['orders'].append({'word': w['hanzi'], 'sentence': order['sentence'], 'same': run})
        for p in data.get('confusable_pairs') or []:
            pair = f'{p["word1"]}/{p["word2"]}'
            for i, q in enumerate(p['questions']):
                if run := same(filled(q)):
                    found['pairs'].append({'file': name, 'pair': pair, 'at': i, 'sentence': filled(q), 'answer': q['correct_answer'], 'same': run})
            for key in ('examples', 'difference', 'reason', 'tips'):
                for text in re.findall(r'[一-鿿，、：“”。？！]+', p[key]):
                    if run := same(text):
                        found['notes'].append({'file': name, 'pair': pair, 'field': key, 'sentence': text, 'same': run})
    for key, items in found.items():
        print(key, len(items), '，涉及', len({x.get('word') or x['pair'] for x in items}))
    if '--write' in argv:
        Path(argv[argv.index('--write') + 1]).write_text(json.dumps(found, ensure_ascii=False, indent=1), encoding='utf-8')
    return found


if __name__ == '__main__':
    main(sys.argv[1:])
