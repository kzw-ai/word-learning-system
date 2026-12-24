"""论文课件题的解析：重挑的干扰项（data/answer_deck_options.json）和改过的题干、答案（ITEM_FIXES）在导入时替换，课件原文不动"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'scripts'))
import parse_answer_decks  # noqa: E402

FIXED = {(deck, slide, fix['stem']): stem for (deck, slide, stem), fix in parse_answer_decks.ITEM_FIXES.items() if 'stem' in fix}


def test_every_choice_question_gets_its_similar_options():
    """每道选择题都换上了重挑的选项：4 个互不相同、答案在里面、没有和答案同字的干扰项；数据文件里没有对不上课件的题"""
    slides, _ = parse_answer_decks.parse_all()
    picks = parse_answer_decks.load_options()
    used = set()
    for s in slides:
        for it in s['items']:
            if it['question_type'] == 'fill_word':
                continue
            key = (s['deck'], s['slide'], it['question_type'], FIXED.get((s['deck'], s['slide'], it['stem']), it['stem']))
            assert it['options'] == picks[key]['options'], key
            assert len(set(it['options'])) == 4 and it['options'].count(it['correct_answer']) == 1, key
            assert not [o for o in it['options'] if o != it['correct_answer'] and set(o) & set(it['correct_answer'])], key
            used.add(key)
    assert used == set(picks) and len(used) > 140


def test_options_wait_when_the_answer_changed(monkeypatch):
    """课件里的答案和重挑时不一样（课件重新解析过）：不套用，免得选项里没有答案"""
    picks = parse_answer_decks.load_options()
    key = next(iter(picks))
    monkeypatch.setattr(parse_answer_decks, 'load_options', lambda: {key: dict(picks[key], correct_answer='别的词')})
    slides, _ = parse_answer_decks.parse_all()
    item = next(it for s in slides for it in s['items'] if (s['deck'], s['slide'], it['question_type'], it['stem']) == key)
    assert item['options'] != picks[key]['options'] and item['correct_answer'] in item['options']


def test_author_item_fixes_apply_on_import():
    slides, _ = parse_answer_decks.parse_all()
    items = {(s['deck'], s['slide'], it['stem']): it for s in slides for it in s['items']}
    for (deck, slide, stem), fix in parse_answer_decks.ITEM_FIXES.items():
        item = items.get((deck, slide, fix.get('stem', stem)))
        assert item, f'修订对不上课件里的题：{stem}'
        assert all(item[k] == v for k, v in fix.items())
        assert 'stem' not in fix or (deck, slide, stem) not in items, '换掉的题干不再出现'


def test_fill_answers_complete_the_word():
    """填词题填上答案后要出现学的那个词：「变化」一页的答案曾是「好」，填「化」反而判错"""
    slides, _ = parse_answer_decks.parse_all()
    fills = [(s['word'], it['stem'].replace('( )', it['correct_answer']).replace(' ', ''))
             for s in slides for it in s['items'] if it['question_type'] == 'fill_word']
    assert len(fills) > 50
    assert [f for f in fills if f[0] not in f[1]] == []
