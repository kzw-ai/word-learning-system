"""线上后端的 gunicorn 配置（PM2 进程 learn-backend 在项目目录执行
`<venv>/bin/gunicorn -c gunicorn.conf.py app_phase:app`）。

改这里的参数只需普通 `pm2 restart learn-backend`，不用重建 PM2 进程。
"""
import sys

# 只能一个工作进程：登录、注册限流（rate_limit.py）和几处缓存都在进程内存里，
# 多个进程各数各的，限流就形同虚设。并发靠进程内的线程
workers = 1
worker_class = 'gthread'
threads = 8

# 不开控制套接字（gunicorn 25.1 起默认开在 ~/.gunicorn/gunicorn.ctl）：用不到，它的 `worker add` 能在运行中
# 加工作进程，破坏上面的单进程前提；路径固定，同一用户再起一个 gunicorn（比如冒烟用的临时实例）会抢同一个
control_socket_disable = True

# 工作进程多久没心跳就被主进程杀掉重来。gthread 主循环每秒心跳一次，与单个请求跑多久无关；
# 启动时导入应用（建表、迁移、素材同步）在第一次心跳之前。gunicorn 27.0.1 第一次心跳前不计时（实测导入睡 6 秒、
# timeout 2 秒也没被杀），但这是它的实现细节、不是文档承诺，换版本可能变：放宽到 120 秒，启动慢也不会被反复杀掉。
# 代价只是主循环真卡死时要等两分钟才重启
timeout = 120

# 只听本机，由 nginx 转发（/api/、/words、/word → 5004）
bind = '127.0.0.1:5004'

# 访问日志写标准输出、错误日志写标准错误，由 PM2 收进它的日志文件
accesslog = '-'
errorlog = '-'

# 访客编号就是访客的凭证，不写进日志：旧版 App 的请求网址里还有它，换成摘要再记（log_privacy.py）
logger_class = 'log_privacy.GunicornLogger'

# PM2 收日志走管道，Python 默认按块缓冲：程序里 print 的启动信息、告警会攒着不出来。
# 改成按行刷新（这里在主进程里改，工作进程是 fork 出来的，跟着生效）
sys.stdout.reconfigure(line_buffering=True)
sys.stderr.reconfigure(line_buffering=True)
