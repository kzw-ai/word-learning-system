"""接口内部出错时的日志摘要和给客户端的响应（app_phase.py、confusable_api.py 共用）。

不把异常原文回给客户端，日志里也不直接打印它：SQLAlchemy 的异常字符串带着 SQL 和参数（表名、会话令牌、
会话 ID，会话 ID 里含访客 ID，也就是访客的凭证）；网页和 App 的看板、今日复习、辨析页还会把 error 原样显示给用户。
"""
import os
import sqlite3
import traceback

from flask import jsonify

# 接口内部出错时给客户端的话
INTERNAL_ERROR_MESSAGE = 'Something went wrong on the server. Please try again.'

_PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))


def error_summary(e):
    """写日志用的异常摘要：异常类型；数据库错误加上原因（如 database is locked、no such table）；
    再加出错位置（项目自己代码里的最后一帧，文件名:行号）。

    原因只取驱动给的那一句：SQLAlchemy 包装的取 .orig，直接用 sqlite3 连接时抛的原生错误取它自己。
    这两种文字都只有原因、不带 SQL 参数。其他异常只记类型和位置。"""
    orig = getattr(e, 'orig', None)
    if orig is not None:
        summary = f"{type(e).__name__} ({type(orig).__name__}: {orig})"
    elif isinstance(e, sqlite3.Error):
        summary = f"{type(e).__name__}: {e}"
    else:
        summary = type(e).__name__
    ours = [f for f in traceback.extract_tb(e.__traceback__)
            if os.path.abspath(f.filename).startswith(_PROJECT_DIR + os.sep) and 'site-packages' not in f.filename]
    if ours:
        summary += f" @ {os.path.basename(ours[-1].filename)}:{ours[-1].lineno}"
    return summary


def internal_error(where, e):
    """接口内部出错：日志记接口名和异常摘要，客户端只拿到一句通用的话和 code，状态码 500"""
    print(f"⚠️  {where} 出错: {error_summary(e)}")
    return jsonify({'success': False, 'error': INTERNAL_ERROR_MESSAGE, 'code': 'INTERNAL_ERROR'}), 500
