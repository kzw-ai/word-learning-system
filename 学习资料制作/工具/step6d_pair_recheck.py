"""第 6d 步　辨析讲解、辨析题和释义的复查（2026-12-22），见 制作流程.md。

用法：.venv/bin/python 工具/step6d_pair_recheck.py            # 只看会改什么
      .venv/bin/python 工具/step6d_pair_recheck.py --apply    # 写回素材（三级词加环境变量 HSK_LEVEL=3）

复查结果在 3_审核/辨析复查.json（三级在 3_审核/三级/；含语料库统计和教材例句，不提交）：
{"batches": {"第08批": {
    "pairs": [{"word1": "本来", "word2": "原来", "why": ["…"], "old": {"reason": "…"}, "new": {"reason": "…"}}],
    "definitions": [{"word": "原来", "old": "…", "new": "…", "stem": {"old": "…", "new": "…"}}]}}}
old、new 只列改了的字段；释义题的题干也要改时加 stem。同一对复查过几次的，old 是流水线生成的原样，new 是最后一次的。单字词的字就是这个词，字的释义（第 7 步取第一个义项）跟着改；要写得和第一个义项不一样时，用 character 写明。写回 data/learning_materials/hsk4/<批>.json 和 3_审核/<批>/素材.json，别的内容一个字不动；
第 7 步重新生成时也用这份结果。现在的内容和 old 对不上（素材重做过）就不改，提醒重新复查。
"""
import json
import sys

PAIR_FIELDS = ('reason', 'difference', 'examples', 'tips', 'questions')


def replace_fields(target, old, new):
    """target 里 old 的各字段都还是旧内容就整组换成 new，返回 'changed'；已经是新内容返回 'same'；别的情况不动，返回 'stale'"""
    if set(old) != set(new):
        raise ValueError(f'old 和 new 的字段不一样：{sorted(old)}、{sorted(new)}')
    if all(target.get(k) == v for k, v in new.items()):
        return 'same'
    if any(target.get(k) != v for k, v in old.items()):
        return 'stale'
    target.update(json.loads(json.dumps(new)))
    return 'changed'


def apply_fixes(fixes, words=(), pairs=()):
    """fixes：一批的复查结果；words、pairs：这批素材的 words、confusable_pairs（就地修改）。返回 (改了几处, 提醒)"""
    changed, notes = 0, []
    for d in fixes.get('definitions', []):
        found = next((w for w in words if w['hanzi'] == d['word']), None)
        result = replace_fields(found, {'definition': d['old']}, {'definition': d['new']}) if found else 'stale'
        changed += result == 'changed'
        if result != 'stale' and len(d['word']) == 1:
            old = {'definition': d['old'].split(' | ')[0]}
            new = {'definition': d.get('character') or d['new'].split(' | ')[0]}
            changed += sum(replace_fields(c, old, new) == 'changed' for c in found.get('characters', []))
        if result != 'stale' and 'stem' in d:
            stem = next((r for q in found.get('exercises', []) if q['question_type'] == 'definition'
                         and (r := replace_fields(q, {'stem': d['stem']['old']}, {'stem': d['stem']['new']})) != 'stale'), 'stale')
            changed += stem == 'changed'
            if stem == 'stale':
                notes.append(f"⚠ 「{d['word']}」的释义题题干和第 6d 步复查时不一样，复查结果没用上，需要重新复查")
        if result == 'stale':
            notes.append(f"⚠ 「{d['word']}」的释义和第 6d 步复查时不一样，复查结果没用上，需要重新复查")
    for p in fixes.get('pairs', []):
        name = f"{p['word1']} / {p['word2']}"
        if set(p['old']) - set(PAIR_FIELDS):
            raise ValueError(f"{name}：不认识的字段 {sorted(set(p['old']) - set(PAIR_FIELDS))}")
        found = next((x for x in pairs if (x['word1'], x['word2']) == (p['word1'], p['word2'])), None)
        result = replace_fields(found, p['old'], p['new']) if found else 'stale'
        changed += result == 'changed'
        if result == 'stale':
            notes.append(f"⚠ 「{name}」的辨析和第 6d 步复查时不一样，复查结果没用上，需要重新复查")
    return changed, notes


def load(batch, review):
    """这一批的复查结果；没有复查过返回空"""
    path = review / '辨析复查.json'
    return json.loads(path.read_text(encoding='utf-8'))['batches'].get(batch, {}) if path.exists() else {}


def main(apply=False):
    import common
    path = common.REVIEW / '辨析复查.json'
    total, stale = 0, 0
    for batch, fixes in json.loads(path.read_text(encoding='utf-8'))['batches'].items():
        for p in (common.MATERIALS / f'{batch}.json', common.REVIEW / batch / '素材.json'):
            doc = json.loads(p.read_text(encoding='utf-8'))
            changed, notes = apply_fixes(fixes, doc['words'], doc['confusable_pairs'])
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
