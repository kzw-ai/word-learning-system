"""第 6e 步　选择题换上同类的干扰项、例句拼音统一写法（2026-12-24），见 制作流程.md。

用法：.venv/bin/python 工具/step6e_similar_options.py            # 只看会改什么
      .venv/bin/python 工具/step6e_similar_options.py --apply    # 写回素材（三级词加环境变量 HSK_LEVEL=3）

干扰项原来是随机抽的（论文附录 AD），不认识答案也能排除。重挑的结果在 3_审核/干扰项重选.json（三级在 3_审核/三级/；不提交）：
{"batches": {"第01批": {"原因": [{"stem": "知道 ( )", "correct_answer": "原因", "old": ["…"], "options": ["…"]}]}}}
old 是第 6c 步复查以后的选项，options 是现在用的；题干也改了的加 new_stem（释义题里有意放了易混淆词，英文要写到分得开）；
搭配本身也换掉的（「笨 学生」）加 swap：{"old": "笨 学生（一级）", "collocation": …, "translation": …, "source": …, "mutual_information": …}，
素材里那条搭配一起换，换完要重跑第 8 步配音。写回 data/learning_materials/hsk4/<批>.json 和 3_审核/<批>/素材.json；
第 7 步重新生成时先用第 6c 步的结果、再用这一份。选项和 old 对不上（素材重做过）就不换，提醒重新挑。
拼音的写法在 scripts/pinyin_style.py，论文词库的例句由 scripts/clean_materials.py 用同一份规则改。
"""
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / 'scripts'))
from pinyin_style import tidy_line, tidy_word  # noqa: E402

FILE = '干扰项重选.json'


def load(batch, review):
    """这一批重挑的干扰项 {词: [...]}；没有时返回空"""
    path = review / FILE
    return json.loads(path.read_text(encoding='utf-8'))['batches'].get(batch, {}) if path.exists() else {}


def swap_collocation(word, swap):
    """把这个词的一条搭配换成另一条（就地修改）。返回换了没有；新旧都找不到时返回 None"""
    lists = [word.get('collocations', [])] + [s.get('collocations', []) for s in word.get('senses', [])]
    new = {k: v for k, v in swap.items() if k != 'old'}
    found, changed = False, False
    for rows in lists:
        for i, c in enumerate(rows):
            if c['collocation'] == swap['old']:
                rows[i], found, changed = dict(new), True, True
            found = found or c['collocation'] == new['collocation']
    return changed if found else None


def apply_options(picks, words):
    """picks：{词: [{stem, correct_answer, old, options}]}；words：这批素材的 words（就地修改）。返回 (换了几处, 提醒)"""
    changed, notes = 0, []
    by_word = {w['hanzi']: w for w in words}
    for word, rows in picks.items():
        for r in rows:
            if 'swap' in r and word in by_word:
                swapped = swap_collocation(by_word[word], r['swap'])
                if swapped is None:
                    notes.append(f"⚠ 「{word}」没有要换掉的搭配「{r['swap']['old']}」")
                changed += bool(swapped)
            done = (r.get('new_stem', r['stem']), r['options'])
            q = next((q for q in by_word.get(word, {}).get('exercises', [])
                      if q['stem'] in (r['stem'], done[0]) and q['correct_answer'] == r['correct_answer']), None)
            if q and (q['stem'], q['options']) == done:
                continue
            if q and (q['stem'], q['options']) == (r['stem'], r['old']):
                q['stem'], q['options'] = done[0], list(r['options'])
                changed += 1
            else:
                notes.append(f"⚠ 「{word}」的「{r['stem']}」和重挑干扰项时不一样，结果没用上，需要重新挑")
    return changed, notes


def tidy_pinyin(words):
    """词条和例句的拼音改成统一写法（就地修改），返回改了几处"""
    changed = 0
    for w in words:
        examples = w.get('examples', []) + [s['example'] for s in w.get('senses', []) if s.get('example')]
        for target, value in [(w, tidy_word(w['hanzi'], w['pinyin']))] + [(e, tidy_line(e['pinyin'])) for e in examples]:
            if target['pinyin'] != value:
                target['pinyin'] = value
                changed += 1
    return changed


def main(apply=False):
    import common
    total = stale = 0
    for path in sorted(common.MATERIALS.glob('*.json')):
        for p in (path, common.REVIEW / path.stem / '素材.json'):
            doc = json.loads(p.read_text(encoding='utf-8'))
            options, notes = apply_options(load(path.stem, common.REVIEW), doc['words'])
            pinyin = tidy_pinyin(doc['words'])
            total, stale = total + options + pinyin, stale + len(notes)
            if options or pinyin or notes:
                print(f"{p.relative_to(common.W.parent)}：{'改了' if apply else '会改'}选择题和搭配 {options} 处、拼音 {pinyin} 处")
            for n in notes:
                print('  ' + n)
            if apply and (options or pinyin):
                common.write_json(p, doc)
    print(f'共 {total} 处' + ('' if apply else '（加 --apply 写回）') + (f'，{stale} 处对不上' if stale else ''))
    return 1 if stale else 0


if __name__ == '__main__':
    raise SystemExit(main('--apply' in sys.argv[1:]))
