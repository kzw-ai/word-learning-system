"""第 8c 步　检查录音有没有把多音字读错（2026-12-24 加）。

用法：学习资料制作/.venv/bin/python 学习资料制作/工具/step8c_check_audio.py 第01批 [第02批 …]
      学习资料制作/.venv/bin/python 学习资料制作/工具/step8c_check_audio.py --thesis [--db 路径]
      三级的批次加 HSK_LEVEL=3。要装 ffmpeg。

为什么要查：第 8 步只在「校对过的拼音和 pypinyin 的默认读法不同」时才指定读音，默认读法本来就对的交给 Azure 自己读，
而 Azure 偶尔会读成另一个音：「价格差很多」的「差」读成了 chā，「我还给它们照了照片」的「还」读成了 huán。

怎么查（都用 Azure 的免费档，录音不离开它原来的服务）：
1. 单独一个多音字：没有上下文，评测工具也只会猜，所以直接合成一个「指定读音」的版本，和录音比声音。
2. 词、搭配、例句：用语音识别的「发音评测」得到每个字实际读的音，和校对过的拼音比（搭配没有校对的拼音，用 pypinyin 按词的读法）。
   评测也会误报（「好、谁、以为」），所以对不上的再各合成一个「读对」和「读错」的版本，看录音和哪个像。
比声音：同一个读音两次合成几乎一模一样（距离 0.3 以下），读音不同时距离在 2 以上。

结果只列出来，不改素材。确认读错的，在 tts.py 的 MISREAD_ALONE、MISREAD_IN 里登记，再重跑第 8 步。
评测过的结果存在 2_加工结果/发音检查/，再跑时不重复请求。免费档每月 5 小时语音识别、每次只能一个请求，
也不要和配音同时跑，两边会互相限流（HTTP 429）。
"""
import base64
import difflib
import json
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

from pypinyin import Style, lazy_pinyin

import common
import tts
from step8_audio import AUDIO, THESIS_DB, THESIS_MANIFEST, URL, collocation_tokens, sentence_tokens, thesis_words

CACHE = common.OUT_HSK4 / '发音检查'
# 同一个字的两种说法，不算读错：这 zhèi、那 nèi、哪 něi、谁 shuí 是口语里的常见读法
SAME_WORD = [{'zhe', 'zhei'}, {'na', 'nei'}, {'shei', 'shui'}]
DIFFERENT = 1.0  # 声音距离超过这个数就不是同一个读音


def recordings(words):
    """[(文件名, 种类, [(汉字, 拼音或 None)])]，同一个文件只列一次"""
    out = {}
    for w in words:
        rows = [('整词', [(w['hanzi'], w['pinyin'])], w)]
        rows += [('字', [(c['character'], c['pinyin'])], c) for c in w['characters']]
        rows += [('搭配', collocation_tokens(c['collocation'], w['hanzi'], w['pinyin']), c) for c in w['collocations']]
        rows += [('例句', sentence_tokens(e['sentence'], e.get('pinyin')), e) for e in w['examples']]
        for kind, tokens, item in rows:
            out.setdefault(item['audio'][len(URL):], (kind, tokens))
    return [(name, kind, tokens) for name, (kind, tokens) in out.items()]


def expected(tokens):
    """[(汉字, 不带调的拼音, 声调)]：有校对过的拼音就用它，没有的用 pypinyin 按词的读法；儿化的「儿」不算一个音节"""
    out = []
    for text, py in tokens:
        syllables = tts.split_syllables(text, py) if py else None
        if not syllables:
            han = re.findall('[一-鿿]+', text)
            pairs = [p for run in han for p in zip(run, lazy_pinyin(run, style=Style.TONE))]
        else:
            pairs = [(ch, s) for ch, s in zip(text, syllables) if '一' <= ch <= '鿿']
        out += [(ch, *tts.split_tone(s)) for ch, s in pairs if not (ch == '儿' and s == 'r')]
    return out


def heard(result):
    """发音评测的结果 → [(不带调的拼音, 声调, 分数)]"""
    out = []
    for w in (result.get('NBest') or [{}])[0].get('Words', []):
        for p in w.get('Phonemes', []) if w.get('ErrorType') != 'Omission' else []:
            base, _, tone = p['Phoneme'].partition(' ')
            if tone:
                out.append((base, int(tone), p['AccuracyScore']))
    return out


def suspicious(want, got):
    """读音对不上的字：[(第几个字, 汉字, 应读, 听到)]。变调、轻声、不是多音字的（评测误差）不算。
    先按不带调的拼音对齐：数字（「13层」）原文里没有汉字，句尾的「啊」常常听不到，这些地方跳过"""
    plain = lambda s: s.replace('ü', 'u').replace('v', 'u')
    pairs = []
    for op, a1, a2, b1, b2 in difflib.SequenceMatcher(None, [plain(w[1]) for w in want], [plain(g[0]) for g in got],
                                                      autojunk=False).get_opcodes():
        if op == 'equal' or (op == 'replace' and a2 - a1 == b2 - b1):
            pairs += zip(range(a1, a2), got[b1:b2])
    out = []
    for i, (base2, tone2, _) in pairs:
        ch, base, tone = want[i]
        same = plain(base) == plain(base2) or {base, base2} in SAME_WORD
        sandhi = 5 in (tone, tone2) or (tone, tone2) == (3, 2) or ch in tts.SANDHI
        if tts.is_polyphonic(ch) and not (same and (tone == tone2 or sandhi)):
            out.append((i, ch, f'{base} {tone}', f'{base2} {tone2}'))
    return out


def to_wav(mp3, wav):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(mp3), '-ar', '16000', '-ac', '1', str(wav)], check=True)


def assess(mp3, text):
    """Azure 发音评测（短音频接口），结果按文件名存下来"""
    saved = CACHE / (mp3.stem + '.json')
    if saved.exists():
        return json.loads(saved.read_text(encoding='utf-8'))
    key, region = tts._key()
    config = {'ReferenceText': text, 'GradingSystem': 'HundredMark', 'Granularity': 'Phoneme',
              'Dimension': 'Comprehensive', 'EnableMiscue': 'True', 'PhonemeAlphabet': 'SAPI'}
    headers = {'Ocp-Apim-Subscription-Key': key, 'Accept': 'application/json', 'User-Agent': 'stt-client',
               'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
               'Pronunciation-Assessment': base64.b64encode(json.dumps(config).encode()).decode()}
    url = f'https://{region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=zh-CN&format=detailed'
    with tempfile.TemporaryDirectory() as d:
        wav = Path(d) / 'a.wav'
        to_wav(mp3, wav)
        body = wav.read_bytes()
    result = retry(lambda: json.load(urllib.request.urlopen(
        urllib.request.Request(url, data=body, headers=headers, method='POST'), timeout=60)))
    CACHE.mkdir(parents=True, exist_ok=True)
    saved.write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
    return result


def retry(call):
    """免费档限流（429）、偶发的 401 和 5xx、断网：隔一会儿再试，5 次还不行就停"""
    for n in range(5):
        try:
            return call()
        except (urllib.error.URLError, TimeoutError, SystemExit) as e:  # tts.synthesize 出错是 SystemExit
            if n == 4 or (isinstance(e, urllib.error.HTTPError) and e.code not in (401, 429, 500, 503)):
                raise
            time.sleep(10 * (n + 1))


def spectrum(wav):
    """去掉首尾静音后，每 10 毫秒一帧的分频能量"""
    import wave

    import numpy as np
    with wave.open(str(wav)) as w:
        x = np.frombuffer(w.readframes(w.getnframes()), np.int16) / 32768
    loud = np.where(np.abs(x) > .01)[0]
    x = x[max(0, loud[0] - 800):loud[-1] + 800]
    frames = np.lib.stride_tricks.sliding_window_view(x, 400)[::160] * np.hanning(400)
    power = np.abs(np.fft.rfft(frames, 512)) ** 2
    edges = np.geomspace(3, 250, 27).astype(int)
    return np.stack([np.log(power[:, a:b + 1].mean(1) + 1e-7) for a, b in zip(edges, edges[1:])], 1)


def distance(mp3_a, mp3_b):
    """两段录音差多少（动态时间规整）：同一个读音在 0.3 以下，读音不同在 2 以上"""
    import numpy as np
    with tempfile.TemporaryDirectory() as d:
        for name, mp3 in (('a.wav', mp3_a), ('b.wav', mp3_b)):
            to_wav(mp3, Path(d) / name)
        a, b = spectrum(Path(d) / 'a.wav'), spectrum(Path(d) / 'b.wav')
    cost = np.sqrt(((a[:, None] - b[None]) ** 2).sum(-1))
    n, m = cost.shape
    total = np.full((n + 1, m + 1), np.inf)
    total[0, 0] = 0
    for i in range(n):
        middle = i * m // n
        for j in range(max(0, middle - 60), min(m, middle + 60)):
            total[i + 1, j + 1] = cost[i, j] + min(total[i, j], total[i, j + 1], total[i + 1, j])
    return total[-1, -1] / (n + m)


def version(tokens, index, sapi):
    """同一段文字，把第 index 个汉字指定成 sapi 这个读音，合成一个 mp3 备比较；别的字照原来的标注"""
    parts = re.findall(r'<phoneme[^>]*>[^<]*</phoneme>|&\w+;|.', tts.marked(tokens))
    han = [i for i, p in enumerate(parts) if re.search('[一-鿿]', p)]
    ch = re.search('[一-鿿]', parts[han[index]]).group()
    parts[han[index]] = f'<phoneme alphabet="sapi" ph="{sapi}">{ch}</phoneme>'
    doc = tts.ssml([]).replace('</prosody>', ''.join(parts) + '</prosody>')
    path = CACHE / '比较用' / tts.file_name(doc)
    path.parent.mkdir(parents=True, exist_ok=True)
    retry(lambda: tts.synthesize(doc, path))
    return path


def check(name, tokens):
    """一条录音 → 确认读错的 [(汉字, 应读, 实际读)]"""
    text, mp3 = ''.join(t for t, _ in tokens), AUDIO / name
    want = expected(tokens)
    if len(want) == 1 == len(text):
        ch, base, tone = want[0]
        if not tts.is_polyphonic(ch) or '<phoneme' in tts.marked(tokens):
            return []
        sapi = tts.to_sapi(next(py for t, py in tokens if t))
        # 词里读轻声的字（「收拾」的「拾」），单独念成它本来的声调（shí）也对；读成别的音（「钥匙」的「匙」读 chí）才算错
        accept = [sapi] + ([f'{base} {n}' for n in sorted({tts.split_tone(r)[1] for r in tts.readings(ch)
                                                           if tts.split_tone(r)[0] == base} - {5})] if tone == 5 else [])
        return [] if any(distance(mp3, version(tokens, 0, s)) <= DIFFERENT for s in accept) else [(ch, sapi, '另一个音')]
    wrong = []
    for i, ch, right, other in suspicious(want, heard(assess(mp3, text))):
        if ch == '嗯':  # 没有对应的音标，合不出比较用的录音（见 tts.NO_MARK）
            continue
        ok, bad = (distance(mp3, version(tokens, i, s)) for s in (right.replace('ü', 'v'), other))
        if bad < ok and ok > DIFFERENT:
            wrong.append((ch, right, other))
    return wrong


def main(args):
    if args and args[0] == '--thesis':
        known = {w['hanzi']: w for w in thesis_words(args[args.index('--db') + 1] if '--db' in args else THESIS_DB)}
        words = []
        for m in json.loads(THESIS_MANIFEST.read_text(encoding='utf-8'))['words']:  # 清单里没有拼音，从库里补
            w = known.get(m['hanzi'])
            if w and len(w['characters']) == len(m['characters']):
                line = {e['sentence']: e['pinyin'] for e in w['examples']}
                words.append(m | {'pinyin': w['pinyin'],
                                  'characters': [a | b for a, b in zip(w['characters'], m['characters'])],
                                  'examples': [e | {'pinyin': line.get(e['sentence'])} for e in m['examples']]})
    else:
        words = [w for b in args for w in json.loads((common.REVIEW / b / '素材.json').read_text(encoding='utf-8'))['words']]
    todo, bad = recordings(words), 0
    print(f'共 {len(todo)} 条录音', flush=True)
    for n, (name, kind, tokens) in enumerate(todo, 1):
        for ch, right, other in check(name, tokens):
            bad += 1
            print(f'读错：{kind}「{"".join(t for t, _ in tokens)}」的「{ch}」应读 {right}，录音读成 {other}（{name}）'
                  + ('；搭配没有校对过的拼音，先确认应读什么' if kind == '搭配' else ''), flush=True)
        if n % 100 == 0:
            print(f'  {n}/{len(todo)}', flush=True)
    print(f'查完 {len(todo)} 条，读错 {bad} 处')


if __name__ == '__main__':
    main(sys.argv[1:])
