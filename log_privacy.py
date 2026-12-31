"""日志里不留访客编号。

访客编号（guest_ 加随机串）就是访客的凭证：谁拿到它，谁就能读写这个访客的学习记录。写进日志前换成 guest#<8 位摘要>，
同一个访客的几行还能对得上，从摘要推不回编号。

- 程序自己打的日志：带用户编号、会话编号的地方套一层 hide_guest_ids（旧版前端建的会话，编号里拼着访客编号）；
- gunicorn 的访问日志：旧版 App 的请求网址里还有访客编号，由 GunicornLogger 换掉（gunicorn.conf.py 的 logger_class）。
"""
import hashlib
import logging
import re

# 前后都可能紧跟别的字符（guest_xxx_12_1735…），所以只认编号本身的写法，不要求单独成词
_GUEST_ID = re.compile(r'guest_[A-Za-z0-9]{16,64}')


def hide_guest_ids(text):
    """把一段文字里的访客编号都换成摘要；没有的原样返回"""
    return _GUEST_ID.sub(lambda m: 'guest#' + hashlib.sha256(m.group().encode()).hexdigest()[:8], str(text))


class HideGuestIds(logging.Filter):
    """挂在 logging 的处理器或记录器上：整条日志里的访客编号都换掉，连同参数和异常说明（SQLAlchemy 的异常带着 SQL 参数）"""

    def filter(self, record):
        if record.exc_info and not record.exc_text:
            record.exc_text = logging.Formatter().formatException(record.exc_info)
        if record.exc_text:
            record.exc_text = hide_guest_ids(record.exc_text)
        message = record.getMessage()
        hidden = hide_guest_ids(message)
        if hidden != message:
            record.msg, record.args = hidden, None
        return True


try:
    from gunicorn.glogging import Logger
except ImportError:
    # 本地开发不一定装了 gunicorn
    GunicornLogger = None
else:
    class GunicornLogger(Logger):
        """访问日志、错误日志都不留访客编号；其余和 gunicorn 自带的一样"""

        def setup(self, cfg):
            super().setup(cfg)
            for logger in (self.error_log, self.access_log):
                for handler in logger.handlers:
                    handler.addFilter(HideGuestIds())
