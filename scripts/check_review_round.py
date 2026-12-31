#!/usr/bin/env python3
"""
混合复习的两种新题（听音选词、看词选意思）逐词核对：给词库里每个词模拟几种学习者，经真实接口各取几次一轮的题，核对选项规则。

三、四级（和论文词库）的词，素材在 data/review_questions.json：只学过 1、4、30 个词的学习者。另外统计哪些词出不了、
同一轮两道题的选项重复多少、取一轮要多久，以及两种不看题就能猜中的情况：听音题三个干扰项开头都不像答案，
选意思只有答案的词性对得上（占比高了只提醒，不算违反规则）。
一、二级的词（库里导入过才查），例外写在 data/beginner_questions.json：刚学完 4 个、按顺序学到这里、随便学过 40 个的学习者。
查写到的词都在库里、每个词出得了题、该挡的一对没有同题、干扰项的级别不比答案高、连词成句的词块拼音和例句的拼音行对得上。
五、六级的词（库里导入过才查）：规则和三、四级的一样，短释义、近义词用素材里这些词自己的，干扰项也可以是三、四级的词。

换了素材文件、一、二级词的释义或词库以后跑一遍。规则在这里另写一份，不用 review_round.py 里的判断，
不然两边错得一样就查不出来。词库先复制到临时目录，不改原库。

用法: python3 scripts/check_review_round.py <词库副本.db> [--times 3] [--seed 1]
有违反规则的题时退出码为 1。
"""

import argparse
import json
import os
import random
import re
import shutil
import statistics
import sys
import tempfile
import time
import unicodedata
from collections import Counter
from datetime import datetime, timedelta
from itertools import combinations
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SIZES = (1, 4, 30)
# 能猜中的题占到多少就提醒
GUESSABLE_LIMIT = 0.02


def load_app(db_path, workdir):
    copied = os.path.join(workdir, 'words.db')
    shutil.copy(db_path, copied)
    os.environ['WORDS_DB_PATH'] = copied
    # 启动时不导入本机的批次素材和音频清单，词库就用给的这一份
    for key in ('HSK6_BATCH_DIR', 'HSK5_BATCH_DIR', 'HSK4_BATCH_DIR', 'HSK3_BATCH_DIR'):
        os.environ[key] = tempfile.mkdtemp(dir=workdir)
    os.environ['AUDIO_MANIFEST'] = os.path.join(workdir, 'none.json')
    sys.path.insert(0, str(ROOT))
    import app_phase
    return app_phase


def add_learner(mod, user, word_ids):
    """这个学习者做完了这些词的第一次练习（全对），两天前做的，现在都到期"""
    done = datetime.utcnow() - timedelta(days=2)
    db = mod.db
    for word_id in word_ids:
        session_id = f'{user}_{word_id}_1'
        db.session.add(mod.LearningSession(session_id=session_id, user_id=user, word_id=word_id, session_type='exercise',
                                           module_type='exercise', initial_level='B', start_time=done, created_at=done))
        for kind, count in mod.question_requirements(word_id).items():
            for n in range(count):
                db.session.add(mod.ExerciseRecord(session_id=session_id, question_id=f'{kind}-{n}', question_type=kind,
                                                  user_answer='x', correct_answer='x', is_correct=True,
                                                  question_start_time=done, created_at=done, answered_at=done))
        db.session.add(mod.UserProgress(user_id=user, word_id=word_id, mastery_level=1.0, review_count=1,
                                        next_review_suggested=done + timedelta(days=1)))


class Rules:
    """选项规则，按技术约定另写的一份"""

    def __init__(self, data, words, confusable, first_sounds):
        self.gloss = {**data.get('fillerGloss', {}), **data['gloss']}
        self.fillers = data.get('fillerGloss', {})
        self.no_extra, self.no_meaning = set(data['noExtra']), set(data['noMeaning'])
        self.hint = data['pinyinHint']
        self.meaning_bad = {frozenset(p) for p in data['meaningConflicts']} | confusable
        self.listen_bad = {frozenset(p) for p in data['listenConflicts']}
        self.words = words  # 汉字 → (拼音, 释义, 录音)
        self.heads = {word: self.head(pinyin) for word, pinyin in first_sounds.items()}
        self.by_gloss = {}
        for word, gloss in self.gloss.items():
            self.by_gloss.setdefault(gloss.strip(), []).append(word)
        # 当错误选项时写得更全的（两：two; 50 grams）
        for word, text in data.get('optionGloss', {}).items():
            if word in self.gloss:
                self.by_gloss.setdefault(text, []).append(word)

    @staticmethod
    def fragments(gloss):
        return {re.sub(r'^(to|a|an|the) ', '', p.strip().lower()).strip() for p in gloss.split(';')} - {''}

    @staticmethod
    def sounds(pinyin, tones=True):
        found = set()
        for part in pinyin.split('/'):
            part = unicodedata.normalize('NFD', part.lower())
            keep = '\u0308' if not tones else '\u0300\u0301\u0304\u030c\u0308'
            found.add(''.join(c for c in part if c.isalpha() or c in keep))
        return found

    @staticmethod
    def head(pinyin):
        """第一个字的声母和韵母（拼音取自单字表，不用从整词里切音节；有几个字的写法是 mian4），平翘舌、前后鼻音不分"""
        found = set()
        for part in pinyin.lower().split('/'):
            plain = unicodedata.normalize('NFD', part.strip())
            plain = unicodedata.normalize('NFC', ''.join(c for c in plain if c not in '\u0300\u0301\u0304\u030c'))
            initial, final = re.fullmatch('([bpmfdtnlgkhjqxrzcsyw]h?)?(.*?)[1-5]?', plain).groups()
            if (initial or '')[:1] in ('z', 'c', 's', 'r') and final == 'i':
                final = 'i（舌尖）'
            if initial in ('j', 'q', 'x', 'y') and final[:1] == 'u':
                final = 'ü' + final[1:]
            found |= {('声母', (initial or '')[:1]), ('韵母', final.removesuffix('g'))}
        return found - {('声母', '')}

    def starts_unlike(self, question):
        """听音题的三个干扰项开头都不像答案：听第一个音就选得出来"""
        answer = question['answer']
        return not any(self.heads[answer] & self.heads[o['text']] for o in question['options'] if o['text'] != answer)

    @staticmethod
    def pos(definition):
        return {tag for group in re.findall(r'(?:^|\|)\s*((?:[a-z]+\.[\s/]*)+)', definition)
                for tag in re.findall('[a-z]+', group)}

    def only_answer_has_pos(self, word, question):
        """选意思的三个干扰项都和答案词性不同。答案没标词性的判断不了，不算；词库里没有的低级词没标词性，
        按英文是不是 to 开头（动词）看"""
        wanted = self.pos(self.words[word][1])

        def same(text):
            return any(self.pos(self.words[w][1]) & wanted if w in self.words else text.startswith('to ') == ('v' in wanted)
                       for w in self.by_gloss[text])
        return bool(wanted) and not any(same(o['text']) for o in question['options'] if o['text'] != question['answer'])

    def is_measure(self, word):
        if word in self.words:
            # 两种写法：旧词的「m. kind; type」，2026-12-27 按新大纲补的词的「measure word for sentences」
            return self.words[word][1].startswith(('m.', 'measure word'))
        return 'measure word' in self.fillers.get(word, '')

    def check_meaning(self, word, question):
        texts = [o['text'] for o in question['options']]
        problems = []
        if word in self.no_extra | self.no_meaning:
            problems.append('不该考意思')
        if question['stem'] != word or question['answer'] != self.gloss[word]:
            problems.append('题干或答案不对')
        if question['pinyin'] != self.hint.get(word):
            problems.append('拼音提示不对')
        if word in self.hint and not self.sounds(self.hint[word]) <= self.sounds(self.words[word][0]):
            problems.append('提示的读音词库里没有')
        for a, b in combinations(texts, 2):
            if self.fragments(a) & self.fragments(b):
                problems.append(f'有相同的意思 {a!r} {b!r}')
        for text in texts:
            if text not in self.by_gloss:
                problems.append(f'选项不在素材里 {text!r}')
            elif self.is_measure(word) and not any(map(self.is_measure, self.by_gloss[text])):
                problems.append(f'量词配了别的词 {text!r}')
        for a, b in combinations(texts, 2):
            # 同一段英文可能是好几个词的短释义：学习者看到的是英文，只要其中一个词冲突就算
            for x in self.by_gloss.get(a, []):
                for y in self.by_gloss.get(b, []):
                    if frozenset((x, y)) in self.meaning_bad:
                        problems.append(f'不能同题 {x} {y}')
        return texts, problems

    def check_listen(self, word, question):
        texts = [o['text'] for o in question['options']]
        problems = []
        if word in self.no_extra:
            problems.append('不该出')
        if question['answer'] != word or question['audio'] != self.words[word][2]:
            problems.append('答案或录音不对')
        tone_only = 0
        for option in question['options']:
            text = option['text']
            if len(text) != len(word):
                problems.append(f'字数不同 {text}')
            if text in self.no_extra:
                problems.append(f'虚词当了选项 {text}')
            if text not in self.words:
                problems.append(f'查不到拼音 {text}')
            elif option['audio'] != self.words[text][2]:
                problems.append(f'录音不是词库自己的 {text}')
        for a, b in combinations([t for t in texts if t in self.words], 2):
            pa, pb = self.words[a][0], self.words[b][0]
            if self.sounds(pa) & self.sounds(pb):
                problems.append(f'同音 {a} {b}')
            if frozenset((a, b)) in self.listen_bad:
                problems.append(f'不能同题 {a} {b}')
            if self.sounds(pa, tones=False) & self.sounds(pb, tones=False):
                tone_only += 1
                if word not in (a, b):
                    problems.append(f'两个干扰项只差声调 {a} {b}')
        if tone_only > 1:
            problems.append('只差声调的不止一对')
        return texts, problems

    def check(self, word, question):
        texts, problems = getattr(self, f"check_{question['type']}")(word, question)
        if len(texts) != 4 or len(set(texts)) != 4 or question['answer'] not in texts:
            problems.append('选项不是四个不同的、含答案的')
        return problems


class BeginnerRules:
    """一、二级的选项规则，同样另写一份。words：汉字 → (拼音, 释义, 录音, 等级)"""

    def __init__(self, data, words, confusable):
        self.words, self.no_meaning = words, set(data['noMeaning'])
        self.meaning_bad = {frozenset(pair) for pair in data['meaningConflicts']} | confusable
        self.listen_bad = {frozenset(pair) for pair in data['listenConflicts']}
        named = self.no_meaning | {word for key in ('meaningConflicts', 'listenConflicts') for pair in data[key] for word in pair}
        self.unknown = sorted(named - words.keys())

    def check(self, word, question):
        kind = question['type']
        names = [option['word' if kind == 'meaning' else 'text'] for option in question['options']]
        problems = []
        if len(names) != 4 or len(set(names)) != 4 or len({option['text'] for option in question['options']}) != 4 or word not in names:
            problems.append('选项不是四个不同的、含答案的')
        if set(names) - self.words.keys():
            return [*problems, f'选项不是一、二级的词 {set(names) - self.words.keys()}']
        problems += [f'级别比答案高 {name}' for name in names if self.words[name][3] > self.words[word][3]]
        bad = self.meaning_bad if kind == 'meaning' else self.listen_bad
        problems += [f'不能同题 {a} {b}' for a, b in combinations(names, 2) if frozenset((a, b)) in bad]
        if kind == 'meaning':
            problems += [f'不该考意思 {name}' for name in names if name in self.no_meaning]
            problems += [f'有相同的意思 {a["text"]!r} {b["text"]!r}' for a, b in combinations(question['options'], 2)
                         if Rules.fragments(a['text']) & Rules.fragments(b['text'])]
            return problems
        if question['answer'] != word or question['audio'] != self.words[word][2]:
            problems.append('答案或录音不对')
        for option in question['options']:
            if (option['audio'], option.get('pinyin')) != (self.words[option['text']][2], self.words[option['text']][0]):
                problems.append(f'录音或拼音不是词库自己的 {option["text"]}')
        tone_only = 0
        for a, b in combinations(names, 2):
            if Rules.sounds(self.words[a][0]) & Rules.sounds(self.words[b][0]):
                problems.append(f'同音 {a} {b}')
            elif Rules.sounds(self.words[a][0], tones=False) & Rules.sounds(self.words[b][0], tones=False):
                tone_only += 1
                if word not in (a, b):
                    problems.append(f'两个干扰项只差声调 {a} {b}')
        return problems + (['只差声调的不止一对'] if tone_only > 1 else []) + [f'字数不同 {name}' for name in names if len(name) != len(word)]


def check_order(word, order, pinyin_line):
    """连词成句的词块拼音：和词块一一对应，去掉空格连起来就是例句的拼音行；target 那块里有要考的词。返回违反了哪几条"""
    problems, readings = [], order.get('tilePinyin') or []
    if len(readings) != len(order['tiles']) or not all(readings):
        problems.append('词块拼音和词块不是一一对应')
    elif re.sub(r'\s', '', ''.join(readings)) != ''.join(token.partition('/')[2] for token in pinyin_line.split()):
        problems.append('词块拼音和例句的拼音行不一样')
    if type(order.get('target')) is not int or not 0 <= order['target'] < len(order['tiles']) or word not in order['tiles'][order['target']]:
        problems.append('target 那块里没有要考的词')
    return problems


def check_beginner(mod, client, times):
    """一、二级那份。返回违反规则的 Counter；库里没有一、二级的词时为空"""
    problems = Counter()
    with mod.app.app_context():
        rows = mod.Word.query.filter(mod.words_on_side(True)).order_by(mod.Word.hsk_level, mod.Word.freq_rank).all()
        if not rows:
            print('\n库里没有一、二级的词，不查那一份')
            return problems
        hanzi = {w.id: mod.get_word_hanzi(w.id) for w in rows}
        words = {hanzi[w.id]: (w.pinyin, w.definition, w.audio or '', w.hsk_level) for w in rows}
        confusable = {frozenset((hanzi[p.word1_id], hanzi[p.word2_id])) for p in mod.ConfusablePair.query.all() if p.word1_id in hanzi and p.word2_id in hanzi}
        with open(mod.BEGINNER_QUESTIONS_PATH, encoding='utf-8') as f:
            data = json.load(f)
        rules = BeginnerRules(data, words, confusable)
        orders = {hanzi[w.id]: mod.order_payload(w, hanzi[w.id]) for w in rows}
        for word, question in orders.items():
            for problem in check_order(word, question['order'], question['order']['pinyin']) if question else ():
                problems[f'一、二级 order {word}：{problem}'] += 1
        if rules.unknown:
            problems[f'{os.path.basename(mod.BEGINNER_QUESTIONS_PATH)} 里写的词库里没有：{"、".join(rules.unknown)}'] += 1
        order, learners = list(hanzi), []
        for start in range(0, len(order), 4):
            chunk = order[start:start + 4]
            for n, learned in enumerate(([], order[max(0, start - 60):start], random.sample(order, min(40, len(order))))):
                user = f'guest_beginner{n}x{start:05d}x'
                add_learner(mod, user, list(dict.fromkeys([*chunk, *learned])))
                learners.append((user, chunk))
        mod.db.session.commit()
    print(f'\n一、二级：词 {len(words)} 个，连词成句 {sum(map(bool, orders.values()))} 道，例外 {data["version"]}，学习者 {len(learners)} 个，每轮取 {times} 次')
    made, asked = {'listen': Counter(), 'meaning': Counter()}, Counter()
    for user, chunk in learners:
        fetch = lambda extra: client.get(f'/api/review/user/{user}/round?words={",".join(map(str, chunk))}{extra}', headers={'X-Guest-Id': user}).get_json()['data']
        for _ in range(times):
            items = fetch('')
            if [item['wordId'] for item in items] != chunk:
                problems[f'一、二级少了词 {chunk}'] += 1
            for item in items:
                word, extra = item['word'], item['extra'] or {}
                asked[word] += 1
                for kind in made:
                    if extra.get(kind):
                        made[kind][word] += 1
                        for problem in rules.check(word, extra[kind]):
                            problems[f'一、二级 {kind} {word}：{problem}'] += 1
        for item in fetch('&quiet=1&can=part,order'):
            if (item['extra'] or {}).get('listen'):
                problems[f'一、二级 {item["word"]}：说了不方便听还出听音'] += 1
    for kind, counts in made.items():
        missing = [word for word in asked if not counts[word]]
        print(f'  {kind}：{len(counts)} 个词出得了，{len(missing)} 个出不了：{"、".join(missing)}')
        if kind == 'meaning' and set(missing) != rules.no_meaning & asked.keys():
            problems[f'一、二级考不了意思的和 noMeaning 对不上：{"、".join(sorted(set(missing) ^ rules.no_meaning))}'] += 1
    for word in asked:
        if not any(counts[word] for counts in made.values()):
            problems[f'一、二级 {word}：一道也出不了'] += 1
    return problems


def check_upper(mod, client, times, data, level):
    """逐级核对。干扰项可来自三、四级到本级，同形词只取其中最高一级。"""
    label = {5: '五级', 6: '六级'}[level]
    problems = Counter()
    with mod.app.app_context():
        rows = mod.Word.query.filter(mod.same_side(level)).all()
        if not rows:
            print(f'\n库里没有{label}的词，不查那一份')
            return problems
        own = {w.id: mod.get_word_hanzi(w.id) for w in rows}
        lower = mod.Word.query.filter(mod.words_on_side(False)).all()
        upper = mod.Word.query.filter(mod.Word.hsk_level.between(mod.UPPER_LEVEL, level)).order_by(mod.Word.hsk_level).all()
        notes = {mod.get_word_hanzi(w.id): json.loads(w.notes or '{}') for w in upper}
        by_name = {mod.get_word_hanzi(w.id): w for w in lower + upper}
        words = {hanzi: (w.pinyin, w.definition, w.audio or '') for hanzi, w in by_name.items() if hanzi}
        names = {w.id: hanzi for hanzi, w in by_name.items()}
        confusable = {frozenset((names[p.word1_id], names[p.word2_id])) for p in mod.ConfusablePair.query.all() if p.word1_id in names and p.word2_id in names}
        first_sounds = {}
        for char in mod.Character.query.order_by(mod.Character.id):
            if char.word_id in names:
                first_sounds.setdefault(names[char.word_id], char.pinyin)
        known = mod.upper_extras(level)
        if known is None:
            return Counter([f'{label}的短释义、近义词用不了（见上面的报错）'])
        for hanzi in own.values():
            if not notes[hanzi].get('gloss'):
                problems[f'{label} {hanzi}：没有短释义'] += 1
        rules = Rules({**data, 'gloss': {**data['gloss'], **{w: n['gloss'] for w, n in notes.items() if n.get('gloss')}},
                       'noMeaning': [w for w in data['noMeaning'] if w not in notes], 'noExtra': [w for w in data['noExtra'] if w not in notes],
                       'pinyinHint': known[1].pinyin_hint, 'optionGloss': known[1].option_gloss,
                       'meaningConflicts': [*data['meaningConflicts'], *([w, other] for w, n in notes.items() for other in n.get('near', []))]}, words, confusable, first_sounds)
        order, learners = list(own), []
        for start in range(0, len(order), 4):
            chunk = order[start:start + 4]
            for n, learned in enumerate(([], random.sample(list(names), min(40, len(names))))):
                user = f'guest_upperlevel{level}{n}x{start:05d}x'
                add_learner(mod, user, list(dict.fromkeys([*chunk, *learned])))
                learners.append((user, chunk))
        mod.db.session.commit()
    made, asked = {'listen': Counter(), 'meaning': Counter()}, Counter()
    for user, chunk in learners:
        for _ in range(times):
            items = client.get(f'/api/review/user/{user}/round?words={",".join(map(str, chunk))}', headers={'X-Guest-Id': user}).get_json()['data']
            if [item['wordId'] for item in items] != chunk:
                problems[f'{label}少了词 {chunk}'] += 1
            for item in items:
                asked[item['word']] += 1
                for kind in made:
                    question = (item['extra'] or {}).get(kind)
                    if question:
                        made[kind][item['word']] += 1
                        for problem in rules.check(item['word'], question):
                            problems[f'{label} {kind} {item["word"]}：{problem}'] += 1
    print(f'\n{label}：词 {len(own)} 个，学习者 {len(learners)} 个，每轮取 {times} 次')
    for kind, counts in made.items():
        missing = [word for word in asked if not counts[word]]
        print(f'  {kind}：{len(counts)} 个词出得了，{len(missing)} 个出不了：{"、".join(missing[:40])}')
    return problems


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('db')
    parser.add_argument('--times', type=int, default=3, help='每一轮取几次')
    parser.add_argument('--seed', type=int, default=1)
    args = parser.parse_args()
    random.seed(args.seed)

    with tempfile.TemporaryDirectory() as workdir:
        mod = load_app(args.db, workdir)
        with open(mod.REVIEW_QUESTIONS_PATH, encoding='utf-8') as f:
            data = json.load(f)
        client = mod.app.test_client()
        with mod.app.app_context():
            # 一、二级的词另查（check_beginner）：和三、四级的同一个词各是一行，素材、规则都不同
            rows = mod.Word.query.filter(mod.words_on_side(False)).all()
            hanzi = {w.id: mod.get_word_hanzi(w.id) for w in rows}
            words = {hanzi[w.id]: (w.pinyin, w.definition, w.audio or '') for w in rows if hanzi[w.id]}
            confusable = {frozenset((hanzi[p.word1_id], hanzi[p.word2_id])) for p in mod.ConfusablePair.query.all() if p.word1_id in hanzi and p.word2_id in hanzi}
            first_sounds = {}
            for char in mod.Character.query.order_by(mod.Character.id):
                if char.word_id in hanzi:
                    first_sounds.setdefault(hanzi[char.word_id], char.pinyin)
            learners = []
            for size in SIZES:
                order = [w for w in hanzi if hanzi[w]]
                random.shuffle(order)
                for start in range(0, len(order), size):
                    user = f'guest_check{size:05d}x{start:05d}x'  # 定长：「4x4」「4x40」各自补零会补成同一个人
                    learners.append((size, user, order[start:start + size]))
                    add_learner(mod, user, learners[-1][2])
                mod.db.session.commit()
        rules = Rules(data, words, confusable, first_sounds)
        print(f'词 {len(words)} 个，素材 {data["version"]}，学习者 {len(learners)} 个，每轮取 {args.times} 次')

        problems, warnings, seconds = Counter(), [], []
        for size in SIZES:
            made = {'listen': Counter(), 'meaning': Counter()}
            asked, pairs, overlap, heavy = Counter(), 0, 0, 0
            distractors, known = Counter(), Counter()
            guessable = {'listen': Counter(), 'meaning': Counter()}
            for user, word_ids in ((u, ids) for s, u, ids in learners if s == size):
                learned = {hanzi[w] for w in word_ids}
                glosses = {rules.gloss.get(w) for w in learned}
                for start in range(0, len(word_ids), 4):
                    chunk = word_ids[start:start + 4]
                    for _ in range(args.times):
                        began = time.perf_counter()
                        answer = client.get(f'/api/review/user/{user}/round?words={",".join(map(str, chunk))}',
                                            headers={'X-Guest-Id': user}).get_json()
                        if len(chunk) == 4:
                            seconds.append(time.perf_counter() - began)
                        if [item['wordId'] for item in answer['data']] != chunk:
                            problems[f'少了词 {chunk}'] += 1
                        shown = []
                        for item in answer['data']:
                            word, extra = item['word'], item['extra'] or {}
                            asked[word] += 1
                            for kind in made:
                                question = extra.get(kind)
                                if not question:
                                    continue
                                made[kind][word] += 1
                                for problem in rules.check(word, question):
                                    problems[f'{kind} {word}：{problem}'] += 1
                                others = {o['text'] for o in question['options']} - {question['answer']}
                                distractors[kind] += len(others)
                                known[kind] += len(others & (learned if kind == 'listen' else glosses))
                                if (rules.starts_unlike(question) if kind == 'listen'
                                        else rules.only_answer_has_pos(word, question)):
                                    guessable[kind][word] += 1
                            if extra:
                                shown.append({o['text'] for o in extra[extra['preferred']]['options']})
                        for a, b in combinations(shown, 2):
                            pairs += 1
                            overlap += bool(a & b)
                            heavy += len(a & b) >= 2
            print(f'\n学过 {size} 个词：')
            for kind, counts in made.items():
                missing = sorted(w for w in asked if counts[w] == 0)
                partly = sorted(w for w in asked if 0 < counts[w] < asked[w])
                print(f'  {kind}：{len(counts)} 个词出得了，{len(missing)} 个出不了：{"、".join(missing)}'
                      + (f'；有时出不了：{"、".join(partly)}' if partly else ''))
            print('  干扰项里学过的词占：' + '，'.join(f'{kind} {known[kind] / max(distractors[kind], 1):.0%}' for kind in made))
            for kind, what in (('listen', '三个干扰项开头都不像答案'), ('meaning', '没有同词性干扰项')):
                rate = sum(guessable[kind].values()) / max(sum(made[kind].values()), 1)
                print(f'  {kind}：{what}的占 {rate:.1%}' + ''.join(
                    f'{"，多是" if i == 0 else "、"}{w}' for i, (w, _) in enumerate(guessable[kind].most_common(12))))
                if rate > GUESSABLE_LIMIT:
                    warnings.append(f'学过 {size} 个词，{kind}：{what}的占 {rate:.1%}')
            if pairs:
                print(f'  同一轮任意两道新题（按 preferred）：有选项重复的 {overlap}/{pairs}（{overlap / pairs:.1%}），'
                      f'重复两个以上的 {heavy}（{heavy / pairs:.1%}）')
        seconds.sort()
        print(f'\n取一轮（4 个词）：中位数 {statistics.median(seconds) * 1000:.0f} 毫秒，'
              f'95% 在 {seconds[int(len(seconds) * .95)] * 1000:.0f} 毫秒以内，最慢 {seconds[-1] * 1000:.0f} 毫秒（{len(seconds)} 次）')
        problems += check_beginner(mod, client, args.times)
        for level in (5, 6):
            problems += check_upper(mod, client, args.times, data, level)
        print(f'\n违反规则：{sum(problems.values())} 处')
        for problem, count in problems.most_common(40):
            print(f'  {problem}（{count} 次）')
        for warning in warnings:
            print(f'⚠️  不看题就能猜中的偏多（超过 {GUESSABLE_LIMIT:.0%}）：{warning}')
        return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
