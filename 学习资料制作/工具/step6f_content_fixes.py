"""第 6f 步　内容勘误：搭配、字释义、词释义、例句（2026-12-24），见 制作流程.md。

用法：.venv/bin/python 工具/step6f_content_fixes.py            # 只看会改什么
      .venv/bin/python 工具/step6f_content_fixes.py --apply    # 写回素材（三级词加环境变量 HSK_LEVEL=3）

逐条审过四级、三级词以后定的改法，在 3_审核/内容勘误.json（三级在 3_审核/三级/；含教材例句，不提交）：
{"batches": {"第53批": {"乱": {"definition": {"old": "…", "new": "…"},
                              "collocations": {"old": [{…}, {…}], "new": [{…}, {…}]}}}}}
字段是 definition、characters、collocations、examples、exercises，列表整组记（不含录音地址），old 是第 6d、6e 步以后的内容。
写回 data/learning_materials/hsk4/<批>.json 和 3_审核/<批>/素材.json；第 7 步重新生成时最后用这一份。
现在的内容和 old 对不上（素材重做过）就不改，提醒重新审。改完要重跑第 8 步配音（换掉的搭配、例句没有录音地址）。
改过的词再单独跑第 6d、6e 步会报对不上，是正常的：它们的结果已经被这一步盖过。
"""
import copy
import json
import sys

FILE = '内容勘误.json'
FIELDS = ('definition', 'characters', 'collocations', 'examples', 'exercises')
TEXT = {'characters': 'character', 'collocations': 'collocation', 'examples': 'sentence'}


def load(batch, review):
    """这一批的勘误 {词: {字段: {old, new}}}；没有时返回空"""
    path = review / FILE
    return json.loads(path.read_text(encoding='utf-8'))['batches'].get(batch, {}) if path.exists() else {}


def without_audio(value):
    return [{k: v for k, v in row.items() if k != 'audio'} for row in value] if isinstance(value, list) else value


def with_audio(field, new, current):
    """new 里文字和读音没变的行，沿用现在的录音地址"""
    key = TEXT.get(field)
    known = {(r[key], r.get('pinyin')): r['audio'] for r in current if r.get('audio')} if key else {}
    rows = copy.deepcopy(new)
    for r in rows:
        if key and (audio := known.get((r[key], r.get('pinyin')))):
            r['audio'] = audio
    return rows


def update_senses(word, field, old, new):
    """各义项（senses）里的搭配、例句跟着换：条数一样时按位置对应，少了的是删掉的"""
    key = TEXT[field]
    pairs = zip(old, new) if len(old) == len(new) else ((o, next((n for n in new if n[key] == o[key]), None)) for o in old)
    swap = {o[key]: n for o, n in pairs}
    for s in word.get('senses', []):
        if field == 'collocations':
            rows = [swap.get(c['collocation'], c) for c in s.get('collocations', [])]
            s['collocations'] = [copy.deepcopy(c) for c in rows if c]
        elif s.get('example'):
            s['example'] = copy.deepcopy(swap.get(s['example']['sentence'], s['example']))


def apply_fixes(fixes, words):
    """fixes：{词: {字段: {old, new}}}；words：这批素材的 words（就地修改）。返回 (改了几处, 提醒)"""
    changed, notes = 0, []
    by_word = {w['hanzi']: w for w in words}
    for hanzi, fields in fixes.items():
        if unknown := set(fields) - set(FIELDS):
            raise ValueError(f'{hanzi}：不认识的字段 {sorted(unknown)}')
        word = by_word.get(hanzi)
        for field, change in fields.items():
            current = without_audio(word.get(field)) if word else None
            if word and current == change['new']:
                continue
            if word is None or current != change['old']:
                notes.append(f'⚠ 「{hanzi}」的 {field} 和第 6f 步审的时候不一样，勘误没用上，需要重新审')
                continue
            if isinstance(change['new'], list):
                word[field] = with_audio(field, change['new'], word[field])
                if field in ('collocations', 'examples'):
                    update_senses(word, field, change['old'], change['new'])
            else:
                word[field] = change['new']
            changed += 1
    return changed, notes


def main(apply=False):
    import common
    total = stale = 0
    for path in sorted(common.MATERIALS.glob('*.json')):
        fixes = load(path.stem, common.REVIEW)
        for p in (path, common.REVIEW / path.stem / '素材.json') if fixes else ():
            doc = json.loads(p.read_text(encoding='utf-8'))
            changed, notes = apply_fixes(fixes, doc['words'])
            total, stale = total + changed, stale + len(notes)
            print(f"{p.relative_to(common.W.parent)}：{'改了' if apply else '会改'} {changed} 处")
            for n in notes:
                print('  ' + n)
            if apply and changed:
                common.write_json(p, doc)
    print(f'共 {total} 处' + ('' if apply else '（加 --apply 写回）') + (f'，{stale} 处对不上' if stale else ''))
    return 1 if stale else 0


if __name__ == '__main__':
    raise SystemExit(main('--apply' in sys.argv[1:]))
