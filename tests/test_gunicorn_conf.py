"""线上后端的 gunicorn 配置（gunicorn.conf.py）：只能一个工作进程，否则进程内存里的限流各数各的"""
import ast
from pathlib import Path

CONF = Path(__file__).resolve().parent.parent / 'gunicorn.conf.py'


def settings():
    """配置文件里顶层的常量赋值（不执行文件：它会改标准输出的缓冲方式）"""
    values = {}
    for node in ast.parse(CONF.read_text(encoding='utf-8')).body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            try:
                values[node.targets[0].id] = ast.literal_eval(node.value)
            except ValueError:
                pass
    return values


def test_single_worker_with_threads():
    conf = settings()
    assert conf['workers'] == 1, '限流计数和缓存在进程内存里，只能一个工作进程'
    assert conf['worker_class'] == 'gthread' and conf['threads'] >= 2, '并发靠进程内的线程'
    assert 'preload_app' not in conf, '不在主进程里先导入应用：fork 时不能带着打开的 SQLite 连接'
    assert conf.get('control_socket_disable') is True, '控制套接字能在运行中加工作进程，要关掉'


def test_listens_only_on_localhost_5004():
    assert settings()['bind'] == '127.0.0.1:5004', 'nginx 转发到本机 5004，不能对外直接开放'


def test_startup_is_not_killed_by_the_worker_timeout():
    assert settings()['timeout'] >= 120, '启动时导入应用要跑迁移和素材同步，不能被心跳超时杀掉'


def test_logs_go_to_pm2():
    conf = settings()
    assert conf['accesslog'] == '-' and conf['errorlog'] == '-'
