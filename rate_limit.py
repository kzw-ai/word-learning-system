"""登录、注册的限流：按时间窗口数次数，超了就先拒绝一阵。

计数放在进程内存里：线上后端是 PM2 单进程，够用；重启后清零（最坏是攻击者多试一轮）。
换成多进程部署（gunicorn 多 worker）时，每个 worker 各数各的，要改成放进数据库或 Redis。

用法是「先占名额再办事」：reserve() 在同一把锁里检查并给每个键记一次，返回记下的时刻；
办完以后按结果 release()（这次不算，例如登录成功、服务器出错）或留着（这次算，例如密码错）。
这样并发打进来的一批请求不会都在「还没记上」的时候通过检查。
"""
from __future__ import annotations

import threading
import time
from collections import deque

_lock = threading.Lock()
# 键 -> (这个键的时间窗口秒数, 记下的时刻)
_hits: dict[str, tuple[float, deque]] = {}
# 键太多时（大量不同 IP、用户名）先清掉过期的，再不够就淘汰次数最少的五分之一，免得内存涨个没完
_MAX_KEYS = 50_000


def _prune(q: deque, window: float, now: float) -> None:
    while q and q[0] <= now - window:
        q.popleft()


def _wait(q: deque, limit: int, window: float, now: float) -> int:
    """窗口内已经有 limit 次：还要等几秒（向上取整，至少 1）；没到上限返回 0"""
    if len(q) < limit:
        return 0
    # 等到第 len(q) - limit + 1 早的那次过期，就又能试一次
    return max(1, int(q[len(q) - limit] + window - now + 0.999))


def _make_room(now: float) -> None:
    if len(_hits) < _MAX_KEYS:
        return
    for key in list(_hits):
        window, q = _hits[key]
        _prune(q, window, now)
        if not q:
            del _hits[key]
    if len(_hits) >= _MAX_KEYS:
        # 还是满的（有人灌了大量不同的用户名、IP）：淘汰次数最少的一批，次数多、已经被锁住的键留着。
        # 不整个清空：不然灌满一次就能把某个正被锁住的账号的失败次数清零
        drop = sorted(_hits, key=lambda k: (len(_hits[k][1]), _hits[k][1][-1]))[:_MAX_KEYS // 5]
        for key in drop:
            del _hits[key]


def reserve(checks: list[tuple[str, int]], window: float, now: float | None = None) -> tuple[int, float | None]:
    """checks 是 [(键, 上限), ...]。任一键在窗口内已到上限：返回 (要等的秒数, None)，什么都不记；
    否则给每个键记一次，返回 (0, 记下的时刻)，留着它以便 release()"""
    now = time.time() if now is None else now
    with _lock:
        wait = 0
        for key, limit in checks:
            entry = _hits.get(key)
            if entry:
                _prune(entry[1], entry[0], now)
                wait = max(wait, _wait(entry[1], limit, entry[0], now))
        if wait:
            return wait, None
        for key, _limit in checks:
            if key not in _hits:
                _make_room(now)
                _hits[key] = (window, deque())
            _hits[key][1].append(now)
        return 0, now


def release(keys: list[str], stamp: float | None) -> None:
    """退还 reserve() 记下的那一次（这次不算数）"""
    if stamp is None:
        return
    with _lock:
        for key in keys:
            entry = _hits.get(key)
            if not entry:
                continue
            try:
                entry[1].remove(stamp)
            except ValueError:
                pass
            if not entry[1]:
                del _hits[key]


def clear(key: str | None = None) -> None:
    """清掉一个键（登录成功后清这个账号的失败次数）；不给键就全清（测试用）"""
    with _lock:
        if key is None:
            _hits.clear()
        else:
            _hits.pop(key, None)
