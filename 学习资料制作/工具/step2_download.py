"""只下载语料、不统计：给新大纲要补的词用。已经下载过的跳过，可以随时停、随时接着跑。

用法：.venv/bin/python 工具/step2_download.py <词表.csv> [等级…]     词表要有 level、word 两列
规矩（作者 2026-10-29）：单线程，两次请求至少隔 5 秒（hsk_client 保证）；每 100 个词歇 10 分钟；
出错停 20 分钟再接着跑下一个，出错的词最后再各试一次；连续 3 个词出错就整个停下。
网站回答「没有匹配到数据」不算出错，记进 没有数据.txt，由人决定要不要再试、建不建 .无数据 标记。
"""
import csv
import sys
import time

import hsk_client
from step2_confusables import RAW

EMPTY = repr('没有匹配'.encode())[2:-1]
NO_DATA = RAW.parent / '没有数据.txt'


def fetch(word):
    try:
        data = hsk_client.download_keyword(word)
    except SystemExit as e:
        return 'empty' if EMPTY in str(e) else f'error {e}'
    except Exception as e:
        return f'error {type(e).__name__}'
    (RAW / f'{word}.csv').write_bytes(data)
    return 'ok'


def main(path, levels):
    words = [r['word'] for r in csv.DictReader(open(path, encoding='utf-8')) if not levels or r['level'] in levels]
    known = set(NO_DATA.read_text(encoding='utf-8').split()) if NO_DATA.exists() else set()
    todo = [w for w in words if w not in known and not (RAW / f'{w}.csv').exists() and not (RAW / f'{w}.无数据').exists()]
    print(f'{len(words)} words, {len(todo)} to download', flush=True)
    failed, streak, done = [], 0, 0
    for last_try in (False, True):
        queue, failed = (failed, []) if last_try else (todo, [])
        for word in queue:
            result = fetch(word)
            done += 1
            print(time.strftime('%H:%M:%S'), done, word, result, flush=True)
            if result == 'empty':
                with open(NO_DATA, 'a', encoding='utf-8') as f:
                    f.write(word + '\n')
            if not result.startswith('error'):
                streak = 0
                if done % 100 == 0:
                    time.sleep(600)
                continue
            streak += 1
            failed.append(word)
            if streak == 3:
                raise SystemExit(f'STOP: 3 errors in a row, {failed}')
            time.sleep(1200)
    print('DONE, still failing:', failed, flush=True)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2:])
