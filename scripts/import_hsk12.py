#!/usr/bin/env python3
"""导入 HSK 一、二级词（2025 年版大纲）的学习资料，并生成三份清单：字页的部件、带出的词、补部件和连词成句两种题。

  python3 scripts/import_hsk12.py <素材.json>… [--parts <部件.json>…] [--extras <题型素材.json>…] [--order <词序.csv>] [--db 词库.db]
  python3 scripts/import_hsk12.py --check-parts <部件.json>…      # 只查各字的笔画按部件分不分得开，什么都不写

- 素材的格式同三、四级批次（data/learning_materials/hsk3/第01批.json），每个词多了 hsk_level（1 或 2）、order（学习顺序，1 最先学，
  存进 word.freq_rank，推荐新词按它排；素材里没有的从 --order 的词序.csv 取）和 builds（单字词带出的词）。
  词、字、搭配、例句、练习题进库，写法和三、四级批次一样（import_hsk4_batches）；重复运行只同步改过的内容，不重复导入。
- 一、二级的词总是自己的一行，和三、四级的同一个词（要、得、可以……79 个）各是各的：两级的释义、例句、题目都不同，
  三、四级那一行一个字不动。所以凡是按汉字找词的地方都要分清是哪一边的（见 import_hsk4_batches.hanzi_map）。
- 素材里的 confusable_pairs 是易混淆词对（格式同三、四级，word1 是后学的那个），两个词都在一、二级自己的那几行里找。
  所有素材的词都导完以后再导词对：词对里的词可能在后面那份里。重复运行只同步改过的内容。
  词对比三、四级多出来的读音、例句拼音怎么存，见 import_hsk4_batches.stored_questions。
- 部件、带出的词、两种新题不进库，写成清单：data/ 下的 character_parts.json、word_builds.json（提交在仓库里），
  data/learning_materials/hsk12/词的题目.json（连词成句是教材原句，不提交，部署时和素材一起复制到服务器）。
  换了清单不用重启后端。清单里已有、这次素材里没有的留着，可以一批一批导。
- 素材里删掉、改了名的词和词对留在库里照常推荐，导入不会去删（学习者可能已经学过）：最后列出「库里有、这次素材里没有」的，人来定。
- 每个部件是这个字的哪几笔（strokes，从 0 数，数据是 hanzi-writer-data，先 npm install）也写进清单：字页把那几笔描黑，补部件的题
  把那几笔挖掉。按部件的先后依次分笔画；外框分两次写的（国、因、医）、部件不挨着写的（可、候）、部件只是大概样子的（第、桌）分不开，
  手写在 data/part_strokes.json 里（{字: [第一个部件的笔画, 第二个部件的笔画…]}）。漏了的、分得像是不对的，导入时会列出来。
- 补部件的四个选项各记下照哪个字里的哪几笔画（𠃓、𢀖、⺍ 这些字体里没有）：从有这个部件的字里挑位置、大小和缺口最像的。
  选错以后说的「X means …」：正确的那个照这个字自己的讲解，别的先查手写的 data/part_meanings.json，没有的取各字讲解里最常见的说法。
- 连词成句各词块的拼音（tilePinyin）从这句例句的拼音行里按字对出来，另记要考的词在第几块（target）：对不上的列出来，那道题不带拼音。
  所以 --extras 里的词，素材也要一起给。
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import re
import sys
from collections import Counter
from datetime import datetime
from functools import lru_cache
from pathlib import Path

import import_hsk4_batches as batches

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA = PROJECT_ROOT / 'data'
STROKE_DATA = PROJECT_ROOT / 'node_modules' / 'hanzi-writer-data'
CHARACTER_PARTS = DATA / 'character_parts.json'
PART_STROKES = DATA / 'part_strokes.json'
PART_MEANINGS = DATA / 'part_meanings.json'
WORD_BUILDS = DATA / 'word_builds.json'
WORD_QUESTIONS = DATA / 'learning_materials' / 'hsk12' / '词的题目.json'
COLLOCATION_PINYIN = DATA / 'learning_materials' / '搭配拼音.json'
LEVELS = (1, 2)
PART_OPTIONS = 4


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


# ---- 词、字、搭配、例句、练习题 ----

def import_words(db_path, material, order=None):
    """返回 {新增, 同步（以前导入过的）, 新增题, 更新题, 删除题}。order：素材里没写学习顺序的词从这里取"""
    order = order or {}
    bad = [w['hanzi'] for w in material['words'] if w.get('hsk_level') not in LEVELS]
    if bad:
        raise SystemExit(f'这些词的 hsk_level 不是 1 或 2：{"、".join(bad)}')
    places = {w['hanzi']: w.get('order') or order.get(w['hanzi']) for w in material['words']}
    bad = [word for word, place in places.items() if not isinstance(place, int)]
    if bad:
        raise SystemExit(f'这些词没有学习顺序（order），推荐新词时不知道排在哪：{"、".join(bad)}')
    counts = dict.fromkeys(('added', 'synced', 'items_added', 'items_updated', 'items_removed'), 0)
    owner = batches.HSK12_OWNER + material['batch']

    def work(conn):
        now = datetime.now()
        known = batches.hanzi_map(conn, beginner=True)
        for w in material['words']:
            word_id = known.get(w['hanzi'])
            if word_id is None:
                word_id = conn.execute('INSERT INTO word (pinyin, definition, audio) VALUES (?, ?, ?)',
                                       (w['pinyin'], w['definition'], w.get('audio', ''))).lastrowid
                batches.claim(conn, 'word', word_id, owner)
                known[w['hanzi']] = word_id
                counts['added'] += 1
            else:
                counts['synced'] += 1
            batches.write_content(conn, word_id, w)
            # 一、二级没有词频档位。留着的话（旧版后端在导入后的库上启动过，会照三、四级的词表写上），三级的学习者会被推荐到它
            conn.execute('UPDATE word SET hsk_level = ?, freq_rank = ?, freq_tier = NULL WHERE id = ?', (w['hsk_level'], places[w['hanzi']], word_id))
            # 练习题来源不带批次名：词换到别的批次、改了级别以后同步的还是同一组题
            for key, n in zip(('items_added', 'items_updated', 'items_removed'),
                              batches.sync_exercises(conn, word_id, batches.HSK12_OWNER + w['hanzi'], w['exercises'], now)):
                counts[key] += n

    batches.in_transaction(db_path, work)
    return counts


# 词对归属的名字：不带批次名，词对换到别的批次以后同步的还是同一对
PAIR_OWNER = batches.HSK12_OWNER + '辨析'


def import_pairs(db_path, pairs):
    """返回 (新增, 更新, 没导入的（有一个词不在一、二级里）)"""
    def work(conn):
        known = batches.hanzi_map(conn, beginner=True)
        pair_owners, question_owners = batches.owners(conn, 'pair'), batches.owners(conn, 'pair_questions')
        results, missing = Counter(), []
        for p in pairs:
            ids = known.get(p['word1']), known.get(p['word2'])
            if None in ids:
                missing.append(f'{p["word1"]}/{p["word2"]}')
                continue
            results[batches.sync_pair(conn, p, *ids, PAIR_OWNER, pair_owners, question_owners)] += 1
        return results['inserted'], results['updated'], missing

    return batches.in_transaction(db_path, work) if pairs else (0, 0, [])


def not_in_materials(db_path, words, pairs):
    """库里有、这次素材里没有的一、二级 (词, 词对「甲/乙」)。words：素材里的汉字词；pairs：素材里的词对"""
    wanted = {frozenset((p['word1'], p['word2'])) for p in pairs}

    def work(conn):
        names = {word_id: hanzi for hanzi, word_id in batches.hanzi_map(conn, beginner=True).items()}
        mine = [pair_id for pair_id, owner in batches.owners(conn, 'pair').items() if owner == PAIR_OWNER]
        found = [conn.execute('SELECT word1_id, word2_id FROM confusable_pairs WHERE id = ?', (pair_id,)).fetchone() for pair_id in mine]
        kept = [(names.get(a, '？'), names.get(b, '？')) for a, b in filter(None, found)]
        return [hanzi for hanzi in names.values() if hanzi not in words], ['/'.join(pair) for pair in kept if frozenset(pair) not in wanted]

    return batches.in_transaction(db_path, work)


def read_order(path):
    with open(path, encoding='utf-8-sig', newline='') as f:
        return {row['词']: int(row['序']) for row in csv.DictReader(f)}


# ---- 笔画 ----

@lru_cache(maxsize=None)
def stroke_data(character):
    path = STROKE_DATA / f'{character}.json'
    return read_json(path) if path.exists() else None


def bounds(points):
    xs, ys = [x for x, _ in points], [y for _, y in points]
    return min(xs), min(ys), max(xs), max(ys)


def glyph_box(character, strokes):
    """这几笔的外框（1024 见方，纵轴朝上）。按笔画轮廓上的点算，曲线的控制点也算在内，差不了几个单位"""
    numbers = [[float(n) for n in re.findall(r'-?\d+(?:\.\d+)?', stroke_data(character)['strokes'][i])] for i in strokes]
    return tuple(round(v) for v in bounds([point for path in numbers for point in zip(path[::2], path[1::2])]))


def _sampled(stroke, n=16):
    """沿一笔的中线等距取 n 个点"""
    lengths = [0.0]
    for a, b in zip(stroke, stroke[1:]):
        lengths.append(lengths[-1] + math.dist(a, b))
    out, j = [], 1
    for k in range(n):
        at = lengths[-1] * k / (n - 1)
        while j < len(stroke) - 1 and lengths[j] < at:
            j += 1
        span = min(1.0, (at - lengths[j - 1]) / ((lengths[j] - lengths[j - 1]) or 1))
        out.append(tuple(p + (q - p) * span for p, q in zip(stroke[j - 1], stroke[j])))
    return out


def shape_gap(medians, others):
    """两组笔画一一对应时最不像的那一笔差多少（各按自己的外框缩放到 1）"""
    def fitted(strokes):
        left, bottom, right, top = bounds([p for s in strokes for p in s])
        side = max(right - left, top - bottom) or 1
        across, up = (size if size > side * 0.15 else side for size in (right - left, top - bottom))
        return [_sampled([((x - left) / across, (y - bottom) / up) for x, y in s]) for s in strokes]
    return max(sum(map(math.dist, a, b)) / len(a) for a, b in zip(fitted(medians), fitted(others)))


# 分好的笔画和部件单独写时差得比这个多，多半是分错了（国的「囗」0.65，对的里面最大的 0.48：比的左半边、班中间变了形的刀）
WRONG_SHAPE = 0.5


def split_strokes(character, parts):
    """各部件是这个字的哪几笔：[[0, 1], [2, 3…]]；分不出来为 None。手写的优先"""
    written = read_json(PART_STROKES)['characters'].get(character) if PART_STROKES.exists() else None
    if written is not None:
        return written if len(written) == len(parts) else None
    whole = stroke_data(character)
    pieces = [[stroke_data(c) for c in p['part']] for p in parts]
    if whole is None or any(None in piece for piece in pieces):
        return None
    counts = [sum(len(d['strokes']) for d in piece) for piece in pieces]
    if sum(counts) != len(whole['strokes']):
        return None
    out, start = [], 0
    for piece, count in zip(pieces, counts):
        mine = list(range(start, start + count))
        start += count
        # 笔画数对得上，先后也可能对不上：「告」的上半不是照「牛」的笔顺写的，但是同几笔，只看整体的外形
        if len(piece) == 1 and count > 0 and character not in LOOKS_FINE and shape_gap(
                [whole['medians'][i] for i in mine], piece[0]['medians']) > WRONG_SHAPE:
            return None
        out.append(mine)
    return out


# 形状和部件单独写时差得多、逐个看过没有分错的：「告」的上半笔顺和「牛」不同（同几笔），「所」的左边比「户」扁
LOOKS_FINE = '告所'


def with_strokes(character, parts):
    """给每个部件写上它是哪几笔；分不出来（见文件开头）时原样返回，字页退回单独显示部件"""
    if not parts or all('strokes' in p for p in parts):
        return parts
    strokes = split_strokes(character, parts)
    if strokes is None:
        print(f'⚠️  「{character}」的笔画没法按部件分开，要在 data/part_strokes.json 里手写', file=sys.stderr)
        return parts
    return [{**part, 'strokes': mine} for part, mine in zip(parts, strokes)]


def check_parts(paths):
    """笔画分不开、要手写的字。返回这些字"""
    parts = {c: info['parts'] for path in paths for c, info in read_json(path).items() if info.get('parts')}
    bad = [c for c in parts if split_strokes(c, parts[c]) is None]
    written = [c for c in parts if c in read_json(PART_STROKES)['characters']] if PART_STROKES.exists() else []
    print(f'有部件的字 {len(parts)} 个，手写了笔画的 {len(written)} 个（{"".join(written)}），还分不开的 {len(bad)} 个')
    for c in bad:
        data = stroke_data(c)
        print(f'  {c}（{len(data["strokes"]) if data else "没有笔画数据"} 笔）：'
              + '、'.join(p['part'] + '（' + '+'.join(str(len(d['strokes'])) if (d := stroke_data(x)) else '？' for x in p['part']) + '）' for p in parts[c]))
    return bad


# ---- 补部件、连词成句 ----

# 当选项时不照这些字画：「条」的下半写成朩，竖和撇捺不相连，单独放着不像学过的「木」
DRAWN_DIFFERENTLY = {'木': '条'}


def said(part):
    """一个部件怎么说：有意思说意思，没有的说读音"""
    return next(({key: part[key]} for key in ('meaning', 'pinyin') if part.get(key)), {})


class PartGlyphs:
    """部件怎么画从清单里已有的字来；是什么意思先查手写的（data/part_meanings.json），没有的也从清单里来"""

    def __init__(self, characters):
        written = read_json(PART_MEANINGS) if PART_MEANINGS.exists() else {}
        self.written, self.inside = {key: written.get(key, {}) for key in ('meaning', 'pinyin')}, written.get('inside', {})
        self.places, meanings, readings = {}, {}, {}
        for character, info in characters.items():
            parts = info.get('parts') or []
            for i, part in enumerate(parts):
                if part.get('meaning') and character not in self.inside.get(part['part'], {}):
                    meanings.setdefault(part['part'], Counter())[part['meaning']] += 1
                if part.get('pinyin') and part['role'] == 'sound':
                    readings.setdefault(part['part'], part['pinyin'])
                shared = {s for j, other in enumerate(parts) if j != i for s in other.get('strokes', ())}
                if part.get('strokes') and not shared & set(part['strokes']):
                    self.places.setdefault(part['part'], []).append((character, part['strokes']))
        self.meaning = {part: found.most_common(1)[0][0] for part, found in meanings.items()}
        self.pinyin = readings

    def about(self, part, character):
        """选错以后告诉学习者的意思（或读音）。清单里的意思是照某一个字讲的（「多」里的夕是一块肉），单独说会错，所以手写的优先；
        照哪个字画也有关系：右边的阝是城，左边的是山坡"""
        inside = self.inside.get(part, {}).get(character)
        return (said({'meaning': inside}) or said({key: self.written[key].get(part) for key in self.written})
                or said({'meaning': self.meaning.get(part), 'pinyin': self.pinyin.get(part)}))

    def option(self, part, box):
        """选项里的一个部件：照哪个字的哪几笔画、外框，和它的意思（或读音）。box：缺口的外框，挑位置、大小最像的"""
        places = [place for place in self.places.get(part, []) if place[0] not in DRAWN_DIFFERENTLY.get(part, '')]
        if len(part) == 1 and stroke_data(part):
            places.append((part, list(range(len(stroke_data(part)['strokes'])))))
        if not places:
            return None
        boxed = [(character, strokes, glyph_box(character, strokes)) for character, strokes in places]
        character, strokes, own = min(boxed, key=lambda place: sum(abs(a - b) for a, b in zip(place[2], box)))
        return {'part': part, 'char': character, 'strokes': strokes, 'box': list(own), **self.about(part, character)}


def part_question(glyphs, characters, question):
    """补部件题：缺哪几笔（strokes）、缺口在哪（box）、四个选项。做不出来时返回 (None, 原因)"""
    character, missing = question['char'], question['missing']
    parts = characters.get(character, {}).get('parts') or []
    if not 0 <= missing < len(parts) or parts[missing]['part'] != question['answer']:
        return None, '缺的部件和部件清单对不上'
    if len(set(question['options'])) != PART_OPTIONS or question['answer'] not in question['options']:
        return None, '选项不是四个不同的部件，或者没有答案'
    strokes = parts[missing].get('strokes')
    if not strokes:
        return None, '不知道缺的部件是哪几笔'
    if any(set(strokes) & set(other.get('strokes', ())) for i, other in enumerate(parts) if i != missing):
        return None, '缺的部件和别的部件共用一笔，挖掉以后剩下的不成样子'
    box = glyph_box(character, strokes)
    options = []
    for part in question['options']:
        # 正确的那块就用这个字自己的：拼上去正好，意思也照这个字的讲解说
        option = ({'part': part, 'char': character, 'strokes': strokes, 'box': list(box), **said(parts[missing])}
                  if part == question['answer'] else glyphs.option(part, box))
        if option is None:
            return None, f'「{part}」没有笔画可画'
        options.append(option)
    # 这个字里它表意还是表音，照这个字的讲解说
    role = {key: parts[missing][key] for key in ('role', 'meaning', 'pinyin') if parts[missing].get(key)}
    return {'char': character, 'strokes': strokes, 'box': list(box), 'answer': question['answer'], 'options': options,
            'about': role, **({'note': characters[character]['note']} if characters[character].get('note') else {})}, None


def tile_readings(tiles, line):
    """各词块的拼音，和 tiles 一一对应；line 是这句例句校对过的拼音行（「谢谢/xièxie 你/nǐ 。」）。一块里有几个词就用空格
    连起来，标点不带。大小写照拼音行：专名大写，句首的普通词小写，大写了一眼就看出哪块排最前面。对不上时返回 (None, 原因)"""
    words, readings = [token.partition('/') for token in line.split()], []
    if ''.join(hanzi for hanzi, _, _ in words) != ''.join(tiles):
        return None, f'拼音行和词块对不上：{line or "没有拼音行"}'
    for tile in tiles:
        inside = []
        while sum(len(hanzi) for hanzi, _, _ in inside) < len(tile):
            inside.append(words.pop(0))
        if ''.join(hanzi for hanzi, _, _ in inside) != tile:
            return None, f'词块「{tile}」从一个词中间断开'
        if any(not reading and re.search(r'\w', hanzi) for hanzi, _, reading in inside) or not any(reading for *_, reading in inside):
            return None, f'词块「{tile}」有词没有拼音'
        readings.append(' '.join(reading for *_, reading in inside if reading))
    return readings, None


def order_question(question):
    """连词成句：正确顺序、也算对的顺序、原句和英文。做不出来时返回 (None, 原因)"""
    tiles, accept = question['tiles'], question.get('accept', [])
    if ''.join(tiles) != re.sub(r'\s', '', question['sentence']):
        return None, '词块拼起来不是原句'
    if len(tiles) < 3 or any(re.search(r'\s', tile) for tile in tiles):
        return None, '词块太少，或者词块里有空格'
    if any(sorted(other) != sorted(tiles) for other in accept):
        return None, '也算对的顺序和词块对不上'
    return {key: question[key] for key in ('sentence', 'translation', 'tiles')} | {'accept': accept}, None


def tile_notes(word, question, line):
    """连词成句的词块上标什么：tilePinyin 各块的拼音，target 要考的词在第几块（从 0 起；答完以前这一块不标拼音）。
    缺哪一样，那道题照出，只是没有拼音可标，返回 (标的, [原因])"""
    readings, problem = tile_readings(question['tiles'], line)
    places = [i for i, tile in enumerate(question['tiles']) if word in tile]
    problems = [problem] if problem else []
    if len(places) != 1:
        problems.append(f'要考的词在 {len(places)} 个词块里')
    return ({} if problems else {'tilePinyin': readings, 'target': places[0]}), problems


def word_questions(extras, characters, lines=None):
    """一个个词的两种新题和字形题的出法 {词: {glyph, part, order}}。做不出来的那道不写，列出来。
    lines：例句的拼音行 {(词, 例句): 拼音行}"""
    glyphs, out = PartGlyphs(characters), {}
    for word, extra in extras.items():
        entry = {'glyph': extra['glyph']}
        for kind, build in (('part', lambda q: part_question(glyphs, characters, q)), ('order', order_question)):
            if extra.get(kind):
                question, problem = build(extra[kind])
                if question:
                    entry[kind] = question
                else:
                    print(f'⚠️  「{word}」的{"补部件" if kind == "part" else "连词成句"}出不了：{problem}', file=sys.stderr)
        if 'order' in entry:
            notes, problems = tile_notes(word, entry['order'], (lines or {}).get((word, entry['order']['sentence']), ''))
            entry['order'] = {**entry['order'], **notes}
            for problem in problems:
                print(f'⚠️  「{word}」的连词成句标不了拼音：{problem}', file=sys.stderr)
        # 字形题要补部件、补部件又出不了的：退回手写
        if entry['glyph']['mode'] == 'part' and entry.get('part', {}).get('char') != entry['glyph']['char']:
            entry['glyph'] = {**entry['glyph'], 'mode': 'write'}
        out[word] = entry
    return out


# ---- 清单 ----

def update_manifest(path, key, entries):
    """清单里加上、换掉这些；内容没变就不写文件。返回清单现在的内容"""
    old = read_json(path) if path.exists() else {}
    merged = {**old.get(key, {}), **entries}
    merged = {name: merged[name] for name in merged if merged[name]}
    if merged != old.get(key):
        # 一个字一行：改了哪个字，提交记录里一眼看得出
        path.parent.mkdir(parents=True, exist_ok=True)
        rows = ',\n'.join(f'  {json.dumps(k, ensure_ascii=False)}: {json.dumps(v, ensure_ascii=False)}' for k, v in merged.items())
        # 先写到旁边再换过去：写到一半断了，原来的还在，后端也不会读到半个文件
        beside = path.with_name(path.name + '.new')
        beside.write_text(f'{{"{key}": {{\n{rows}\n}}}}\n', encoding='utf-8')
        os.replace(beside, path)
    return merged


def without_pinyin(material):
    """还没有拼音的搭配：页面上只是少一行，不报错，初学者却读不出来，所以导入时提醒"""
    known = (read_json(COLLOCATION_PINYIN)['collocations'] if COLLOCATION_PINYIN.exists() else {})
    texts = [c['collocation'] for w in material['words'] for c in w['collocations']]
    return [t for t in texts if re.sub(r'（[^）]*）|\s+', '', t) not in known]


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('materials', nargs='*', help='素材.json，可以几批一起')
    parser.add_argument('--parts', nargs='+', default=[], help='部件.json，几份里都有的字以后面的为准')
    parser.add_argument('--extras', nargs='+', default=[], help='题型素材.json')
    parser.add_argument('--order', help='词序.csv：素材里没有 order 的词从这里取')
    parser.add_argument('--db', default=batches.DB_PATH)
    parser.add_argument('--check-parts', nargs='+', metavar='部件.json')
    args = parser.parse_args(argv)
    if args.check_parts:
        return 1 if check_parts(args.check_parts) else 0
    if not args.materials:
        parser.error('要给素材.json')
    order, builds, missing, pairs, lines = read_order(args.order) if args.order else {}, {}, [], [], {}
    for path in args.materials:
        material = read_json(path)
        counts = import_words(args.db, material, order)
        builds.update({w['hanzi']: w.get('builds', []) for w in material['words']})
        missing += without_pinyin(material)
        pairs += material.get('confusable_pairs', [])
        lines.update({(w['hanzi'], e['sentence']): e['pinyin'] for w in material['words'] for e in w['examples']})
        print(f'{material["batch"]}：' + '，'.join(f'{k} {v}' for k, v in counts.items()))
    added, updated, unknown = import_pairs(args.db, pairs)
    print(f'易混淆词对：新增 {added}，更新 {updated}，一共 {len(pairs)}')
    if unknown:
        print(f'⚠️  这几对有一个词不在一、二级里，没有导入：{"、".join(unknown)}')
    parts = {c: info for path in args.parts for c, info in read_json(path).items()}
    characters = update_manifest(CHARACTER_PARTS, 'characters', {
        c: {**{k: v for k, v in info.items() if k not in ('basis', 'level')}, 'parts': with_strokes(c, info.get('parts', []))} for c, info in parts.items()})
    extras = {word: extra for path in args.extras for word, extra in read_json(path).items()}
    questions = update_manifest(WORD_QUESTIONS, 'words', word_questions(extras, characters, lines))
    print(f'清单里有 {len(characters)} 个字的部件、{len(update_manifest(WORD_BUILDS, "builds", builds))} 个词的带出词、'
          f'{len(questions)} 个词的新题（补部件 {sum("part" in q for q in questions.values())}、连词成句 {sum("order" in q for q in questions.values())}）')
    for what, names in zip(('词', '易混淆词对'), not_in_materials(args.db, set(builds), pairs)):
        if names:
            print(f'⚠️  库里有、这次素材里没有的一、二级{what} {len(names)} 个（只导其中几份素材时正常；素材里删掉、改了名的，学习者还会学到）：{"、".join(names)}')
    if missing:
        print(f'⚠️  {len(missing)} 条搭配还没有拼音，学习页上不显示，要重跑 学习资料制作/工具/一二级/搭配拼音.py、把结果合进 data/learning_materials/搭配拼音.json：{"、".join(missing)}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
