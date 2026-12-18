#!/usr/bin/env python3
"""scripts/pm2_switch_backend.sh 的辅助：读 PM2 里的进程信息、启动进程、对后端做验收。

服务器上用系统自带的 python3（3.9）运行，只用标准库。不打印环境变量的值。

    capture NAME JLIST APP_DIR OUT_DIR [unhealthy]
        取出旧进程的启动命令和环境变量：OUT_DIR/state.sh（命令、进程名、端口等，不含密钥）、env.json（环境变量）。
        unhealthy：旧进程不在线也照取（应急退回）
    validate STATE_DIR                   恢复信息齐全、格式对（删旧进程之前、restore 删进程之前查）
    runnable STATE_DIR PM2 [env-only]    恢复信息里的旧命令现在还能启动：bash、命令里的程序（用保存的环境跑 --version）、
                                         工作目录和入口文件都在，用保存的环境运行得了 pm2（ping，连切换时的 PM2 目录）。
                                         只有旧命令自己的程序、入口文件确定不行（不在、不能执行、出错退出）时退出码 7
                                         （应急切换可以照样切、不回退）；超时、被信号杀掉这类说不准的是 1。
                                         env-only：不查旧命令里的程序和入口文件（旧进程本来就坏了，不会退回它）
    newprog STATE_DIR PROGRAM            用旧进程的环境变量运行得了 PROGRAM --version（30 秒内）
    knowncmd COMMAND CHILDREN            新命令是认得的写法、子进程数对（下次还能用本脚本切换）
    absent NAME                          （stdin 是 pm2 jlist）PM2 里已经没有名为 NAME 的进程（jlist 格式不对是 8）
    exists PATH                          PATH 在 0，确定不在 9，查不了（EIO 之类）8
    rollbackable STATE_DIR               restore 能退回旧命令 0；应急切换（有 no_rollback，或者没有基线）9；
                                         恢复信息查不清 8
    cleanable STATE_DIR OWNER NAMES...   恢复信息目录能删：.owner 是内容为 OWNER 的普通文件，其余每一项都在 NAMES 里 0；
                                         不是本脚本的、有不认得的 9；查不了 8
「确定的否定回答」都用 9：本程序自己出错（含 python 没处理的异常）是 1 或别的值，调用方一律当成查不清。    same NAME COMMAND ENV_JSON EXEC CWD  （stdin 是 pm2 jlist）PM2 里正好一个 NAME，是 EXEC -c COMMAND、工作目录 CWD、
                                         环境变量和 ENV_JSON 一样（不管状态；pm2 start 报错时看进程到底建好没有）。
                                         是 0，确定不是 9，查不清（jlist 解析不了、读不了 ENV_JSON）8
    start PM2 NAME EXEC CWD ENV_JSON -- ARGS...
        用 ENV_JSON 里的环境变量（只用它们，不带当前 shell 的；另加当前的 PM2_HOME）执行 pm2 start；
        值不出现在任何命令行参数里
    baseline BASE OUT                    对现在的后端验收，记下基线（词数、用户数、词库摘要、能出题的词）；
                                         接口不对（含返回的不是预期的结构）退出码 6，没有响应 4，写文件失败 5
    check BASE BASELINE SECONDS          按基线验收（基线为空就只做固定的检查），总共最多 SECONDS 秒；
                                         退出码 0 正常，6 接口不对，4 没有响应
其他出错（参数不对、本程序自己的错）退出码 1 或别的值，不会是 4、6。
    pm2 NAME COMMAND ENV_JSON EXEC CWD   （stdin 是 pm2 jlist）进程在线、没重启过、是 EXEC -c COMMAND、工作目录 CWD、
                                         环境变量和 ENV_JSON 一样；打印「状态 pid 重启次数」。还在启动时退出码 4
"""
from __future__ import annotations

import errno
import hashlib
import http.client
import json
import os
import re
import shlex
import shutil
import signal
import stat
import subprocess
import sys
import time
import urllib.error
import urllib.request

# 每个登录会话本来就不同的变量：不带进后端进程，也不比较
SESSION = {'_', 'PWD', 'OLDPWD', 'SHLVL', 'SSH_CLIENT', 'SSH_CONNECTION', 'SSH_TTY', 'SSH_AUTH_SOCK',
           'XDG_SESSION_ID', 'XDG_SESSION_TYPE', 'XDG_SESSION_CLASS'}
# 切换脚本自己的调节变量
KNOBS = {'START_TIMEOUT', 'STABLE_SECONDS', 'LEARN_BACKEND_VENV', 'LEARN_BACKEND_PORT', 'PM2_BACKEND_NAME',
         'LEARN_BACKEND_SWITCH_STATE', 'ALLOW_UNHEALTHY'}
# 线上进程环境里不能有的变量（GUNICORN_CMD_ARGS 会盖过 gunicorn.conf.py 里的 workers 等设置）
FORBIDDEN = ('ALLOW_USER_ID_PARAM', 'CORS_EXTRA_ORIGINS', 'DISABLE_AUTH_RATE_LIMIT', 'FLASK_DEBUG', 'FLASK_ENV',
             'GUNICORN_CMD_ARGS')
# 认得的启动命令：直接运行（不在命令里改环境、换目录）。值是这种命令下 PM2 进程该有的子进程数
PATH_CHARS = r'/[A-Za-z0-9._+-][A-Za-z0-9._+/-]*'
COMMANDS = (
    (re.compile(rf'(?:exec )?({PATH_CHARS}/python[0-9.]*) app_phase\.py'), 0, ('app_phase.py',)),
    (re.compile(rf'exec ({PATH_CHARS}/gunicorn) -c gunicorn\.conf\.py app_phase:app'), 1,
     ('app_phase.py', 'gunicorn.conf.py')),
)
NOT_READY = 4
WRITE_FAILED = 5
BAD_RESPONSE = 6
OLD_GONE = 7
UNCLEAR = 8
NO = 9
# 本机自己的资源问题：连不上后端不能怪后端
LOCAL_TROUBLE = (errno.EMFILE, errno.ENFILE, errno.ENOMEM, errno.ENOBUFS, errno.EADDRNOTAVAIL, errno.EACCES,
                 errno.EPERM)


class Problem(Exception):
    pass


class NotReady(Exception):
    pass


class NotResponding(NotReady):
    pass


class WriteFailed(Exception):
    pass


class BadResponse(Problem):
    """后端接口的回答不对（应急切换时只有它和「没有响应」才允许不要基线）"""


class Unclear(Exception):
    """查不清（不能据此做删除之类的决定）"""


class No(Exception):
    """确定的否定回答（exists 不在、same 不是、rollbackable 不能退回），退出码 9"""


class OldGone(Problem):
    """旧命令自己的程序、入口文件不在或运行不了（bash、工作目录、pm2 这些新命令也要用的都没问题）"""


def process(procs, name):
    found = [p for p in procs if p.get('name') == name]
    if len(found) != 1:
        raise Problem(f'PM2 里名为 {name} 的进程有 {len(found)} 个，要正好一个')
    return found[0]


def app_env(pm2_env, name):
    """进程环境里属于应用的变量：去掉 PM2 自己加的（重建时它会再加）、登录会话的、切换脚本的"""
    def internal(key):
        return key in (name, 'unique_id', 'NODE_APP_INSTANCE') or key.startswith(('PM2_', 'pm_', 'axm_'))
    return {k: str(v) for k, v in (pm2_env.get('env') or {}).items()
            if not internal(k) and k not in SESSION and k not in KNOBS}


def parse_command(command):
    """认得的命令返回 (命令里的程序, 子进程个数, 工作目录里要有的文件)，否则 None"""
    for pattern, children, files in COMMANDS:
        m = pattern.fullmatch(command)
        if m:
            return m.group(1), children, files
    return None


def expected_children(command):
    parsed = parse_command(command)
    return None if parsed is None else parsed[1]


def capture(procs, name, app_dir, base, pm2_home, unhealthy=False):
    """返回 (state.sh 的内容, 环境变量)。不满足条件时抛 Problem（消息里只有变量名）"""
    e = process(procs, name)['pm2_env']
    if e.get('status') != 'online' and not unhealthy:
        raise Problem(f'{name} 现在不是 online（{e.get("status")}）；它本来就坏了、要应急切换的话加 ALLOW_UNHEALTHY=1')
    args = e.get('args') or []
    if os.path.basename(e.get('pm_exec_path') or '') != 'bash' or len(args) != 2 or args[0] != '-c':
        raise Problem(f'{name} 不是用 bash -c <命令> 启动的，不按这个脚本处理')
    children = expected_children(args[1])
    if children is None:
        raise Problem(f'{name} 的启动命令不是认得的写法（直接运行 python app_phase.py 或 gunicorn），不按这个脚本处理')
    cwd = e.get('pm_cwd')
    if not (isinstance(cwd, str) and os.path.isabs(cwd) and os.path.realpath(cwd) == os.path.realpath(app_dir)):
        raise Problem(f'{name} 的工作目录 {e.get("pm_cwd")} 不是这个项目 {app_dir}')
    env = app_env(e, name)
    bad = sorted(k for k in env if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', k))
    if bad:
        raise Problem(f'旧进程有不能当环境变量传的名字：{bad}')
    set_forbidden = [k for k in FORBIDDEN if k in env]
    if set_forbidden:
        raise Problem(f'旧进程环境里设了 {set_forbidden}，线上不能有')
    if len(env.get('SECRET_KEY', '')) != 64:
        raise Problem('旧进程环境里没有 64 位的 SECRET_KEY')
    values = {'NAME': name, 'BASE': base, 'SAVED_PM2_HOME': pm2_home, 'OLD_EXEC': e['pm_exec_path'],
              'OLD_CWD': e['pm_cwd'], 'OLD_WORKERS': str(children)}
    lines = [f'{k}={shlex.quote(v)}' for k, v in values.items()]
    lines.append('OLD_ARGS=(' + ' '.join(shlex.quote(str(a)) for a in args) + ')')
    return '\n'.join(lines) + '\n', env


STATE_FIELDS = ('NAME', 'BASE', 'SAVED_PM2_HOME', 'OLD_EXEC', 'OLD_CWD', 'OLD_WORKERS')


def open_regular(path):
    """恢复信息目录里的文件只打开普通文件（FIFO 没有写入的一方会一直卡住，软链接可能指到别处）"""
    if not stat.S_ISREG(os.lstat(path).st_mode):
        raise Problem(f'{path} 不是普通文件')
    return open(path, encoding='utf-8')


def env_ok(env):
    """保存的环境变量：字符串到字符串，有 64 位的 SECRET_KEY"""
    return (isinstance(env, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in env.items())
            and len(env.get('SECRET_KEY', '')) == 64)


def load_state(state_dir):
    """在子 bash 里（set -u）加载 state.sh，返回各字段和旧命令；不完整抛 Problem"""
    state = os.path.join(state_dir, 'state.sh')
    open_regular(state).close()  # 先确认是普通文件，再让 bash 去读
    script = ('set -u; . "$1" || exit 1; [ ${#OLD_ARGS[@]} -eq 2 ] || exit 1; '
              'printf "%s\\0" ' + ' '.join(f'"${k}"' for k in STATE_FIELDS) + ' "${OLD_ARGS[0]}" "${OLD_ARGS[1]}"')
    run = subprocess.run(['bash', '-c', script, 'validate', state], capture_output=True, text=True)
    values = run.stdout.split('\0')[:-1]
    if run.returncode != 0 or len(values) != len(STATE_FIELDS) + 2 or not all(values):
        raise Problem(f'{state} 不完整或不对')
    fields = dict(zip(STATE_FIELDS, values))
    fields['OLD_ARGS'] = values[-2:]
    return fields


def validate(state_dir):
    """三个文件都在、能读、内容和格式都对"""
    fields = load_state(state_dir)
    if fields['OLD_ARGS'][0] != '-c' or expected_children(fields['OLD_ARGS'][1]) is None \
            or str(expected_children(fields['OLD_ARGS'][1])) != fields['OLD_WORKERS']:
        raise Problem('state.sh 里的旧命令不对')
    with open_regular(os.path.join(state_dir, 'env.json')) as f:
        env = json.load(f)
    if not env_ok(env):
        raise Problem('env.json 不完整或不对')
    with open_regular(os.path.join(state_dir, 'baseline.json')) as f:
        b = json.load(f)
    if not baseline_ok(b):
        raise Problem('baseline.json 不完整或不对')
    return fields


def baseline_ok(b):
    """{}（应急切换没有基线），或者四个字段齐全、类型对"""
    return b == {} or bool(
        isinstance(b, dict) and set(b) == {'totalWords', 'totalUsers', 'words_sha256', 'test_word'}
        and all(type(b[k]) is int for k in ('totalWords', 'totalUsers', 'test_word'))
        and isinstance(b['words_sha256'], str) and re.fullmatch(r'[0-9a-f]{64}', b['words_sha256']))


def run_result(argv, env, new_session=False):
    """用给定的环境运行一下（30 秒为限）：'ok' 正常退出；'broken' 程序或解释器不在、不能执行、出错退出；
    'unknown' 超时、被信号杀掉、资源不够这类说不准的"""
    try:
        code = subprocess.run(argv, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              timeout=30, start_new_session=new_session).returncode
    except subprocess.TimeoutExpired:
        return 'unknown'
    except OSError as err:
        return 'broken' if err.errno in (errno.ENOENT, errno.EACCES, errno.ENOEXEC, errno.ENOTDIR) else 'unknown'
    if code == 0:
        return 'ok'
    return 'unknown' if code < 0 else 'broken'


def runs(argv, env, new_session=False):
    return run_result(argv, env, new_session) == 'ok'


def file_state(path):
    """'ok' 是普通文件；'broken' 不在、不是普通文件；'unknown' 查不了（EIO 之类）"""
    try:
        st = os.stat(path)
    except (FileNotFoundError, NotADirectoryError):
        return 'broken'
    except OSError:
        return 'unknown'
    return 'ok' if stat.S_ISREG(st.st_mode) else 'broken'


def program_state(path, env):
    """程序是普通文件、用给定的环境跑得了 --version：返回 run_result 那三种之一
    （没有执行权限、解释器不在，由运行的结果判断）"""
    state = file_state(path)
    return state if state != 'ok' else run_result([path, '--version'], env)


def runs_ok(path, env):
    return program_state(path, env) == 'ok'


def runnable(state_dir, pm2, env_only=False):
    """恢复信息里的旧命令现在还能启动（restore 删进程之前、切换删旧进程之前都查）。
    用切换时保存的 PM2 目录（restore 可能在另一个会话里运行）。
    env_only：不查旧命令里的程序和入口文件（应急切换时旧程序可能已经没了，失败时也就恢复不了）；
    bash、工作目录新命令也要用，照样查"""
    fields = validate(state_dir)
    env_path = os.path.join(state_dir, 'env.json')
    startable(pm2, env_path, fields['SAVED_PM2_HOME'])
    env = start_env(env_path, fields['SAVED_PM2_HOME'])
    if not runs([pm2, 'ping'], env, new_session=True):
        raise Problem(f'用保存的环境运行不了 {pm2} ping')
    problems = [] if runs_ok(fields['OLD_EXEC'], env) else [fields['OLD_EXEC']]
    if not os.path.isdir(fields['OLD_CWD']):
        problems.append(fields['OLD_CWD'])
    if problems:
        raise Problem(f'这些不在或运行不了（新旧命令都要用）：{problems}')
    if env_only:
        return
    program, _, files = parse_command(fields['OLD_ARGS'][1])
    states = {program: program_state(program, env)}
    states.update({name: file_state(os.path.join(fields['OLD_CWD'], name)) for name in files})
    unclear = [k for k, v in states.items() if v == 'unknown']
    if unclear:  # 不能据此认定旧程序没了（那样会放弃回退）
        raise Problem(f'这些查不清（超时、被信号打断、读不了）：{unclear}，说不准旧命令还能不能启动')
    problems = [k for k, v in states.items() if v != 'ok']
    if problems:
        raise OldGone(f'旧命令现在启动不了，这些不在或运行不了：{problems}')


def newprog(state_dir, program):
    """新命令的程序用旧进程的环境变量（新进程实际拿到的）跑得起来"""
    env = start_env(os.path.join(state_dir, 'env.json'), os.environ.get('PM2_HOME', ''))
    if not runs_ok(program, env):
        raise Problem(f'用旧进程的环境变量运行不了 {program} --version')


def proc_list(procs):
    """pm2 jlist 的内容：每项有字符串 name、对象 pm2_env（其中 env 是对象或没有）；不是这样就查不清"""
    ok = isinstance(procs, list) and all(
        isinstance(p, dict) and isinstance(p.get('name'), str) and isinstance(p.get('pm2_env'), dict)
        and (p['pm2_env'].get('env') is None or isinstance(p['pm2_env'].get('env'), dict)) for p in procs)
    if not ok:
        raise Unclear('pm2 jlist 的内容不是预期的格式')
    return procs


def absent(procs, name):
    """只看名字（别的进程的记录里其他字段怪一点，不影响判断 NAME 在不在）"""
    if not (isinstance(procs, list) and all(isinstance(p, dict) and isinstance(p.get('name'), str) for p in procs)):
        raise Unclear('pm2 jlist 的内容不是预期的格式')
    if any(p['name'] == name for p in procs):
        raise Problem(f'PM2 里还有 {name}')


def cleanable(state_dir, owner_mark, names):
    """删恢复信息目录之前：一项一项列出来（含 .. 开头的、悬空的软链接），都认得、归属标记对才能删"""
    allowed = set(names) | {'.owner'}
    try:
        entries = [e.name for e in os.scandir(state_dir)]
    except OSError as err:
        raise Unclear(f'列不出 {state_dir}：{err}')
    unknown = sorted(n for n in entries if n not in allowed)
    if unknown:
        raise No(f'{state_dir} 里有不认得的 {unknown}')
    try:
        with open_regular(os.path.join(state_dir, '.owner')) as f:
            mark = f.read(100).strip()
    except (FileNotFoundError, Problem):
        raise No(f'{state_dir} 不是本脚本建的')
    except (OSError, ValueError) as err:
        raise Unclear(f'读不了 {state_dir}/.owner：{err}')
    if mark != owner_mark:
        raise No(f'{state_dir} 不是本脚本建的')


def exists(path):
    """在返回 True、确定不在返回 False，查不了抛 Unclear"""
    try:
        os.lstat(path)
        return True
    except (FileNotFoundError, NotADirectoryError):
        return False
    except OSError as err:
        raise Unclear(f'查不了 {path}：{err}')


def rollbackable(state_dir):
    """restore 能不能退回旧命令：应急切换（切换前的进程本来就坏了或程序已经没了）不能；查不清也不能"""
    marker = os.path.join(state_dir, 'no_rollback')
    if exists(marker):  # 看文件在不在；内容只用来说明原因，只读普通文件（FIFO 会卡住、软链接会带出别的文件）
        reason = ''
        try:
            if stat.S_ISREG(os.lstat(marker).st_mode):
                with open(marker, encoding='utf-8') as f:
                    reason = f.read(200).strip()
        except (OSError, ValueError):
            pass
        raise No(f'上次是应急切换，切换前的进程本来就坏了或程序已经没了（{reason or "原因没读出来"}）')
    try:
        with open_regular(os.path.join(state_dir, 'baseline.json')) as f:
            b = json.load(f)
    except (OSError, ValueError, Problem) as err:
        raise Unclear(f'读不了 baseline.json：{err}')
    if not baseline_ok(b):
        raise Unclear('baseline.json 不完整或不对')
    if b == {}:  # 只有旧进程验收不过的应急切换才没有基线（以前版本的脚本没写 no_rollback）
        raise No('上次是应急切换，切换前旧进程验收不过（没有基线）')


def start_env(env_path, pm2_home):
    """pm2 用的环境：保存的应用变量，加上切换脚本定下的 PM2_HOME（不按旧进程的 HOME 去猜，免得连到另一个 PM2）"""
    if not pm2_home:
        raise Problem('PM2_HOME 是空的')
    with open_regular(env_path) as f:
        env = json.load(f)
    if not env_ok(env):
        raise Problem(f'{env_path} 不完整或不对')
    env['PM2_HOME'] = pm2_home
    return env


def startable(pm2, env_path, pm2_home):
    """pm2 是脚本（#!/usr/bin/env node 之类）：用保存的 PATH 要找得到它的解释器"""
    env = start_env(env_path, pm2_home)
    with open(pm2, 'rb') as f:
        first = f.readline().decode('utf-8', 'replace').strip()
    if not first.startswith('#!'):
        return
    parts = first[2:].split()
    interpreter = parts[1] if os.path.basename(parts[0]) == 'env' and len(parts) > 1 else parts[0]
    found = shutil.which(interpreter, path=env.get('PATH', os.defpath)) if '/' not in interpreter else (
        interpreter if os.access(interpreter, os.X_OK) else None)
    if not found:
        raise Problem(f'按旧进程的 PATH 找不到 {pm2} 要的 {interpreter}')


def start(pm2, name, exec_path, cwd, env_path, args):
    env = start_env(env_path, os.environ.get('PM2_HOME', ''))
    # 新会话：pm2（Node）会把继承来的「忽略信号」重置，放在终端的前台进程组外面，Ctrl-C 打不断它
    try:
        run = subprocess.run([pm2, 'start', exec_path, '--name', name, '--cwd', cwd, '--', *args],
                             env=env, stdout=subprocess.DEVNULL, start_new_session=True, timeout=120)
    except subprocess.TimeoutExpired:
        raise Problem('pm2 start 两分钟没返回')
    if run.returncode != 0:
        raise Problem(f'pm2 start 失败（退出码 {run.returncode}）')


def mismatches(p, name, command, expected_env, exec_path=None, cwd=None):
    """进程的执行程序、工作目录、启动参数、环境变量和预期不一样的地方（只列变量名）"""
    e = p['pm2_env']
    problems = []
    if exec_path is not None and e.get('pm_exec_path') != exec_path:
        problems.append(f'执行的程序是 {e.get("pm_exec_path")}，不是 {exec_path}')
    actual_cwd = e.get('pm_cwd')
    if cwd is not None and not (isinstance(actual_cwd, str) and os.path.isabs(actual_cwd)
                                and os.path.realpath(actual_cwd) == os.path.realpath(cwd)):
        problems.append(f'工作目录是 {actual_cwd!r}，不是 {cwd}')
    if e.get('args') != ['-c', command]:
        problems.append('启动参数不是预期的')
    env = app_env(e, name)
    differ = sorted(k for k in expected_env if env.get(k) != expected_env[k])
    extra = sorted(k for k in env if k not in expected_env)
    if differ:
        problems.append(f'这些环境变量和旧进程不一样或没有：{differ}')
    if extra:
        problems.append(f'多了这些环境变量：{extra}')
    return problems


def same(procs, name, command, expected_env, exec_path=None, cwd=None):
    problems = mismatches(process(procs, name), name, command, expected_env, exec_path, cwd)
    if problems:
        raise Problem('PM2 里的进程不是预期的：' + '；'.join(problems))


def check_pm2(procs, name, command, expected_env, exec_path=None, cwd=None):
    """返回「状态 pid 重启次数」；还在启动抛 NotReady，不对时抛 Problem（只列变量名）"""
    p = process(procs, name)
    e = p['pm2_env']
    problems = []
    if e.get('status') not in ('online', 'launching'):
        problems.append(f'状态是 {e.get("status")}')
    if e.get('restart_time'):
        problems.append(f'重启过 {e.get("restart_time")} 次')
    problems += mismatches(p, name, command, expected_env, exec_path, cwd)
    if problems:
        raise Problem('PM2 里的进程不对：' + '；'.join(problems))
    if e.get('status') == 'launching':
        raise NotReady(f'{name} 还在启动')
    pid = p.get('pid')
    if type(pid) is not int or pid <= 0:  # 状态刚切换的一瞬间可能还没有 pid；拿 0 去查子进程会查到系统进程
        raise NotReady(f'{name} 还没有 pid（{pid!r}）')
    return f'{e.get("status")} {pid} {e.get("restart_time")}'


# 不走代理：shell 里设了 http_proxy 时，urllib 默认会把 127.0.0.1 的请求也交给代理
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class Budget:
    """一次验收总共能用的秒数：每个请求的超时都按剩下的算"""
    def __init__(self, seconds):
        self.deadline = time.monotonic() + seconds

    def left(self):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise NotResponding('超时')
        return remaining


def fetch(base, path, budget):
    try:
        with OPENER.open(base + path, timeout=budget.left()) as r:
            body = r.read()
        budget.left()  # 读完已经过了时限，也算没响应
        return body
    except urllib.error.HTTPError as err:
        raise BadResponse(f'{path} 返回 {err.code}')
    except (OSError, http.client.HTTPException) as err:  # 连不上、超时、响应读到一半断了
        reason = err.reason if isinstance(err, urllib.error.URLError) else err
        if isinstance(reason, OSError) and reason.errno in LOCAL_TROUBLE:
            raise Problem(f'本机资源不够，验收不了（不是后端的问题）：{reason!r}')
        raise NotResponding(f'{path}：{err!r}')


def parse_json(raw, path):
    try:
        return json.loads(raw)
    except ValueError as err:
        raise BadResponse(f'{path} 返回的不是 JSON：{err}')


def stats(base, budget):
    d = parse_json(fetch(base, '/api/stats', budget), '/api/stats')
    data = d.get('data') if isinstance(d, dict) and d.get('success') is True else None
    if not isinstance(data, dict):
        raise BadResponse('/api/stats 没有成功')
    off = [k for k in ('adaptiveEngine', 'spacedRepetition') if data.get(k) is not True]
    if off:
        raise BadResponse(f'没启用：{off}')
    bad = [k for k in ('totalWords', 'totalUsers') if type(data.get(k)) is not int]
    if bad:
        raise BadResponse(f'/api/stats 的 {bad} 不是整数')
    return data


def word_list(base, budget):
    words = parse_json(fetch(base, '/words', budget), '/words')
    if not isinstance(words, list) or not all(isinstance(w, dict) and type(w.get('id')) is int for w in words):
        raise BadResponse('/words 返回的不是带整数 id 的词列表')
    return words


def words_digest(words):
    """词库内容的摘要：按 id 排好、键排好再算，与接口返回的顺序和空白无关"""
    ordered = sorted(words, key=lambda w: w['id'])
    return hashlib.sha256(json.dumps(ordered, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def has_questions(base, word_id, budget):
    path = f'/api/learning/word/{word_id}/exercises?limit=3'
    d = parse_json(fetch(base, path, budget), path)
    if not isinstance(d, dict):
        raise BadResponse(f'{path} 返回的不是对象')
    data = d.get('data')
    questions = data.get('questions') if d.get('success') is True and isinstance(data, dict) else None
    return isinstance(questions, list) and len(questions) > 0


def baseline(base, budget):
    data = stats(base, budget)
    words = word_list(base, budget)
    test_word = None
    for w in words[:50]:
        if not w.get('hanzi'):
            continue
        try:
            if has_questions(base, w['id'], budget):
                test_word = w['id']
                break
        except BadResponse:
            continue
    if test_word is None:
        raise BadResponse('/words 前 50 个词里没有能出题的')
    return {'totalWords': data['totalWords'], 'totalUsers': data['totalUsers'],
            'words_sha256': words_digest(words), 'test_word': test_word}


def check(base, base_line, budget):
    """不对时抛 BadResponse；返回要提醒的话（用户数变少：有人注销账号也会这样，不算失败）"""
    if not base_line:
        baseline(base, budget)  # 没有基线（应急退回）：引擎启用、有词能出题
        return None
    data = stats(base, budget)
    problems = []
    if data['totalWords'] != base_line['totalWords']:
        problems.append(f'词数 {base_line["totalWords"]} -> {data["totalWords"]}')
    if words_digest(word_list(base, budget)) != base_line['words_sha256']:
        problems.append('/words 的内容和切换前不一样')
    if not has_questions(base, base_line['test_word'], budget):
        problems.append(f'词 {base_line["test_word"]} 出不了题')
    if problems:
        raise BadResponse('；'.join(problems))
    if data['totalUsers'] < base_line['totalUsers']:
        return f'用户数 {base_line["totalUsers"]} -> {data["totalUsers"]}（有人注销账号也会这样，核对一下）'
    return None


def write_private(path, text):
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
    except OSError as err:
        raise WriteFailed(f'写不了 {path}：{err}')


def on_alarm(signum, frame):
    raise NotResponding('整次验收超过时限')


def main(argv):
    cmd, args = argv[1], argv[2:]
    # 验收的硬时限：接口一点点往外吐数据时，单次读取的超时管不住总时间
    previous = signal.signal(signal.SIGALRM, on_alarm)
    try:
        return run_command(cmd, args)
    finally:  # 出错退出也取消闹钟（同一个进程里直接调用 main 时，不留给后面）
        signal.alarm(0)
        signal.signal(signal.SIGALRM, previous)


def run_command(cmd, args):
    try:
        if cmd == 'capture':
            name, jlist, app_dir, out_dir, base = args[:5]
            with open(jlist, encoding='utf-8') as f:
                state, env = capture(json.load(f), name, app_dir, base, os.environ.get('PM2_HOME', ''),
                                     unhealthy=args[5:] == ['unhealthy'])
            write_private(os.path.join(out_dir, 'state.sh'), state)
            write_private(os.path.join(out_dir, 'env.json'), json.dumps(env))
            print('旧进程的环境变量（只列名字，新进程原样带上）：' + ' '.join(sorted(env)))
        elif cmd == 'validate':
            validate(args[0])
        elif cmd == 'runnable':
            state_dir, pm2, *mode = args
            runnable(state_dir, pm2, env_only=mode == ['env-only'])
        elif cmd == 'knowncmd':
            command, children = args
            if expected_children(command) != int(children):
                raise Problem(f'新命令不是认得的写法：{command}')
        elif cmd == 'absent':
            try:
                procs = json.load(sys.stdin)
            except ValueError as err:
                raise Unclear(f'pm2 jlist 解析不了：{err}')
            absent(procs, args[0])
        elif cmd == 'cleanable':
            state_dir, owner_mark, *names = args
            cleanable(state_dir, owner_mark, names)
        elif cmd == 'exists':
            if not exists(args[0]):
                raise No(f'{args[0]} 不在')
        elif cmd == 'rollbackable':
            rollbackable(args[0])
        elif cmd == 'same':
            name, command, env_path, exec_path, cwd = args
            try:
                procs = proc_list(json.load(sys.stdin))
                with open_regular(env_path) as f:
                    expected = json.load(f)
            except (OSError, ValueError, Problem) as err:
                raise Unclear(f'查不清：{err}')
            if not env_ok(expected):
                raise Unclear(f'{env_path} 不是预期的格式')
            target = [p for p in procs if p['name'] == name]
            if len(target) == 1:  # 比较要用的字段缺了：信息不全，不能说「确定不是」
                e = target[0]['pm2_env']
                if not (isinstance(e.get('pm_exec_path'), str) and isinstance(e.get('pm_cwd'), str)
                        and isinstance(e.get('args'), list) and isinstance(e.get('env'), dict)):
                    raise Unclear(f'PM2 里 {name} 的记录不全')
            try:
                same(procs, name, command, expected, exec_path, cwd)
            except (KeyError, TypeError, AttributeError) as err:  # 比较不下去：不能当成「确定不是」
                raise Unclear(f'查不清：{err!r}')
            except Problem as err:
                raise No(str(err))
        elif cmd == 'newprog':
            newprog(*args)
        elif cmd == 'start':
            pm2, name, exec_path, cwd, env_path, dashes, *rest = args
            if dashes != '--':
                raise SystemExit('start 的参数不对')
            # pm2 start 在新会话里跑，Ctrl-C / kill 到不了它；这个 python 也不能先被杀掉，
            # 否则 pm2 start 会在后台接着跑，和切换脚本随后的恢复抢着改 PM2。等它返回（最多两分钟）再退出
            signal.signal(signal.SIGINT, signal.SIG_IGN)
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            start(pm2, name, exec_path, cwd, env_path, rest)
        elif cmd == 'baseline':
            base, out = args
            signal.alarm(70)
            b = baseline(base, Budget(60))
            signal.alarm(0)
            write_private(out, json.dumps(b))
            print(f'基线：词 {b["totalWords"]}，用户 {b["totalUsers"]}，验收用词 {b["test_word"]}')
        elif cmd == 'check':
            base, base_path, seconds = args
            with open_regular(base_path) as f:
                base_line = json.load(f)
            if not baseline_ok(base_line):  # [] null 0 这类不能当成「没有基线」
                raise Problem(f'{base_path} 不完整或不对')
            seconds = int(seconds)
            signal.alarm(seconds + 2)
            note = check(base, base_line, Budget(seconds))
            signal.alarm(0)
            if note:
                print(f'[切换] 注意：{note}', file=sys.stderr)
        elif cmd == 'pm2':
            name, command, env_path, exec_path, cwd = args
            with open(env_path, encoding='utf-8') as f:
                print(check_pm2(json.load(sys.stdin), name, command, json.load(f), exec_path, cwd))
        else:
            raise SystemExit(f'不认识的命令 {cmd}')
    except NotReady as err:
        print(f'[切换] 还没就绪：{err}', file=sys.stderr)
        return NOT_READY
    except WriteFailed as err:
        print(f'[切换] ✗ {err}', file=sys.stderr)
        return WRITE_FAILED
    except BadResponse as err:
        print(f'[切换] ✗ {err}', file=sys.stderr)
        return BAD_RESPONSE
    except OldGone as err:
        print(f'[切换] ✗ {err}', file=sys.stderr)
        return OLD_GONE
    except Unclear as err:
        print(f'[切换] ✗ {err}', file=sys.stderr)
        return UNCLEAR
    except No as err:
        print(f'[切换] ✗ {err}', file=sys.stderr)
        return NO
    except (Problem, OSError, ValueError, KeyError, TypeError) as err:
        print(f'[切换] ✗ {err}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
