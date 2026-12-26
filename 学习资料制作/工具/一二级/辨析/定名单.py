"""易混淆词.csv（统计）＋人工取舍 → 名单.json。没选的写明原因，见 REJECTED。"""
import collections, csv, glob, json, re
from pathlib import Path
CODE = Path(__file__).resolve().parent; HERE = CODE.parents[2] / '2_加工结果/一二级/辨析'; W = HERE.parent
RAW = W.parents[2] / '学习资料制作/1_源数据/HSK动态作文语料库/下载的语料'
CHOSEN = '''哪那 两二 地的 得的 件个 条个 词字 吗呢 吧吗 给对 跟给 跟对 卖买 小少 里上 那这 看见/看 完好 小时候/小时 一些/有些 都也 还也
这么/怎么 怎么/什么 别不 不/没有 你您 岁年 可能/可以 从在 离从 帮/帮忙 让给 说话/说 汉字/汉语 能会 那样/那么 着了 过了 太很 自己/我 回去 长多 告诉/说'''.split()
REJECTED = {
    '只是同音写错、少写字': '它→他 她→他 它们→他们 我们→我 他们→他 它们→它 女儿→女 小时候→时 回来→来 过去→过 记得→的 家→间 你→我 小学→小学生 多少→多',
    '不是词义混淆（语料标注或句式造成）': '贵→本 拿→对 这→一 那些→个 这些→个 每→个 点→个 下去→来 听→看 的→得（和 得→的 同一对）',
    '错在没教到的意思上': '了→的（是……的） 出来→起来 下来→起来 下去→下来 那么→那 下→上 次→个 啊→呢 吧→呢',
    '两种说法多半都通，或和选了的一对重复': '帮→给 时候→时 见→看（同 看见／看） 那里→这里（同 那／这）',
}
rows = {r['词']: r for r in csv.DictReader(open(W / '词序.csv', encoding='utf-8-sig'))}
stat = {}
for r in csv.DictReader(open(W / '易混淆词.csv', encoding='utf-8-sig')):
    if r['写成的词级别']: stat[(r['目标词'], r['写成'])] = r
words = {w['hanzi']: w for f in glob.glob(str(W / '批次/*/素材.json')) for w in json.load(open(f))['words']}
strip = lambda s: re.sub(r'^((n|v|adj|adv|pron|num|part|prep|conj|interj)\.|modal verb|suffix|prefix|phrase)\s*', '', s)
gloss = lambda w: '; '.join(strip(s) for s in words[w]['definition'].split(' | ')).replace('"', '”')
clean = lambda s: re.sub(r'\[[^\]]*\]', '', re.sub(r'\{C[DQJ][^}]*\}', '', s)).replace('\n', '')
out = []
for c in CHOSEN:
    a, b = c.split('/') if '/' in c else (c[0], c[1])
    found = [stat[k] for k in ((a, b), (b, a)) if k in stat]
    assert found, c
    best = max(found, key=lambda r: float(r['占比']))
    need, wrote = best['目标词'], best['写成']
    a, b = sorted((a, b), key=lambda w: -int(rows[w]['序']))  # 后学的在前
    seen = []
    for r in csv.DictReader(open(RAW / f'{need}.csv', encoding='utf-8-sig')):
        m = re.search(re.escape(need) + r'\{CC\d*' + wrote + r'\[?[A-Z]*\]?\}', r['检索原句'])
        if m: seen.append(clean(r['检索原句'][max(0, m.start() - 25):m.end() + 18]))
    out.append(dict(word1=a, word2=b, order1=int(rows[a]['序']), order2=int(rows[b]['序']), level1=int(rows[a]['级别']), level2=int(rows[b]['级别']),
                    def1=gloss(a), def2=gloss(b), needed=need, wrote=wrote, times=int(best['次数']), errors=int(best['写错次数']), share=round(int(best['次数']) / int(best['写错次数']), 4),
                    other_way=[dict(needed=r['目标词'], wrote=r['写成'], times=int(r['次数']), errors=int(r['写错次数'])) for r in found if r is not best],
                    learner_sentences=sorted(set(seen), key=len)[:10]))
out.sort(key=lambda p: p['order1'])
(HERE / '名单.json').write_text(json.dumps(out, ensure_ascii=False, indent=1))
print(len(out), 'pairs')
for i, p in enumerate(out): print(i, p['word1'], p['word2'], p['order1'], p['order2'], f"{p['needed']}→{p['wrote']} {p['times']}/{p['errors']}", '|', p['def1'], '|', p['def2'])
