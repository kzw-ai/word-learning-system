"""一、二级和三、四级里的同一个词。

两边的释义、例句、题目都不同，在 word 表里各是一行（要、可以、喜欢……，scripts/import_hsk12.py 导入）。汉字、读音都相同的算
同一个词，学过哪一行都算学过：另一行不再当新词推荐，「学了几个」把它算上，辨析解锁也认它的练习记录。
读音不同的（得 de / děi，还 hái / huán，只，长）是两个词，照常各学各的。读音也相同、大纲却按意思分开列的（OTHER_MEANING）同样各学各的：
会（能力）和会（会议）。复习不归这里管：仍按行排期。

五级及以上和低级写法一样的词（喂：接电话、喂饭；看 kàn、看 kān）教的都是另一个意思，读音一样也是两个词，各学各的，不在这里配对。
"""
import threading
import time

from review_round import sound_key, spellings_of

# 2025 年大纲里读音一样、分在两级的不同的词：会（can）和会（meeting），两（two）和两（50 克），等（wait）和等（etc.），过去（go over）和过去（the past）。
# 当成同一个词的话，学过前一个，后一个就永远不推荐，进度却算学过。
# {词: 一、二级那个的意思}：三、四级的自评页只给字，学过前一个的会按它来自评，所以写上「不是这个意思的那个」
OTHER_MEANING = {'会': 'can', '两': 'two', '等': 'wait', '过去': 'go over'}
# 五级及以上的词自成一边（见上）
UPPER_LEVEL = 5
# 对照表在内存里留多久（秒）。同 app_phase.REVIEW_LEXICON_SECONDS：词库只在启动时和手动跑脚本时变
KEEP_SECONDS = 600
_cache = {}
_lock = threading.Lock()


def twins(cursor):
    """{词号: (另一边同一个词的词号…)}，没有的词不在里面。cursor：sqlite3 的连接或游标。
    推荐接口每次都用，所以缓存：换了词库、加了词、哪边有几个词变了或过了 KEEP_SECONDS 才重算"""
    path = cursor.execute('PRAGMA database_list').fetchone()[2]
    counts = cursor.execute('SELECT MAX(id), COUNT(*), SUM(hsk_level IN (1, 2)) FROM word').fetchone()
    known = _cache.get(path)
    if known and known[0] == counts and time.monotonic() - known[1] < KEEP_SECONDS:
        return known[2]
    found = _find(cursor) if counts[2] else {}
    with _lock:
        if len(_cache) > 8:  # 线上只有一个库；测试一个进程里会换很多个
            _cache.clear()
        _cache[path] = counts, time.monotonic(), found
    return found


def _find(cursor):
    hanzi = {}
    for word_id, character in cursor.execute('SELECT word_id, character FROM character ORDER BY word_id, id').fetchall():
        hanzi[word_id] = hanzi.get(word_id, '') + character
    sides = {}  # (汉字, 读音) → (三、四级的词号, 一、二级的词号)
    for word_id, pinyin, level in cursor.execute('SELECT id, pinyin, hsk_level FROM word ORDER BY id').fetchall():
        if (level or 0) >= UPPER_LEVEL:
            continue
        readings = frozenset(map(sound_key, spellings_of(pinyin)))
        if word_id in hanzi and readings and hanzi[word_id] not in OTHER_MEANING:
            sides.setdefault((hanzi[word_id], readings), ([], []))[level in (1, 2)].append(word_id)
    found = {}
    for others, beginners in sides.values():
        found.update({word_id: tuple(beginners) for word_id in others if beginners})
        found.update({word_id: tuple(others) for word_id in beginners if others})
    return found


def learned_elsewhere(cursor, user_id):
    """自己这一行没学过、但学过另一边那一行的词号"""
    pairs = twins(cursor)
    if not pairs:
        return set()
    studied = {word_id for (word_id,) in cursor.execute('SELECT word_id FROM user_progress WHERE user_id = ?', (user_id,)).fetchall()}
    return {twin for word_id in studied for twin in pairs.get(word_id, ())} - studied
