"""scripts/pm2_switch_helper.py：切换 PM2 后端启动方式时取旧进程信息、验收（scripts/pm2_switch_backend.sh 调用）"""
import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
import pm2_switch_helper as helper  # noqa: E402  # pyrefly: ignore

SECRET = 'ab' * 32
NAME = 'learn-backend'


def proc(tmp_path, **overrides):
    env = {'SECRET_KEY': SECRET, 'PATH': '/usr/bin:/bin', 'HOME': '/root',
           # PM2 自己加的、登录会话的、切换脚本的：都不算应用的环境变量
           'PM2_HOME': '/root/.pm2', 'unique_id': 'x', NAME: '{}', 'SSH_CONNECTION': '1 2 3 4', 'STABLE_SECONDS': '5'}
    env.update(overrides.pop('env', {}))
    pm2_env = {'status': 'online', 'pm_exec_path': '/usr/bin/bash', 'pm_cwd': str(tmp_path),
               'args': ['-c', '/venv/bin/python app_phase.py'], 'restart_time': 0, 'env': env}
    pm2_env.update(overrides)
    return {'name': NAME, 'pid': 4242, 'pm2_env': pm2_env}


BASE = 'http://127.0.0.1:5004'


def capture(tmp_path, procs, app_dir=None, **kw):
    return helper.capture(procs, NAME, str(app_dir or tmp_path), BASE, '/root/.pm2', **kw)


class TestCapture:
    def test_state_round_trips_through_bash(self, tmp_path):
        tricky = "it's $HOME and \"quotes\" and spaces"
        state, env = capture(tmp_path, [proc(tmp_path, env={'WORDS_DB_PATH': tricky})])
        assert set(env) == {'SECRET_KEY', 'PATH', 'HOME', 'WORDS_DB_PATH'}
        assert SECRET not in state and tricky not in state, 'state.sh 里不放环境变量的值'
        (tmp_path / 'state.sh').write_text(state)
        out = subprocess.run(['bash', '-c', '. ./state.sh; printf "%s\\n" "$NAME" "$BASE" "$OLD_EXEC" "$OLD_CWD" "$OLD_WORKERS" "${OLD_ARGS[@]}"'],
                             cwd=tmp_path, capture_output=True, text=True, check=True).stdout.splitlines()
        assert out == [NAME, BASE, '/usr/bin/bash', str(tmp_path), '0', '-c', '/venv/bin/python app_phase.py']

    def test_validate_needs_the_saved_pm2_home(self, tmp_path):
        state, env = helper.capture([proc(tmp_path)], NAME, str(tmp_path), BASE, '')
        (tmp_path / 'state.sh').write_text(state)
        (tmp_path / 'env.json').write_text(json.dumps(env))
        (tmp_path / 'baseline.json').write_text('{}')
        with pytest.raises(helper.Problem, match='state.sh'):
            helper.validate(str(tmp_path))

    @pytest.mark.parametrize('overrides, message', [
        ({'status': 'errored'}, '不是 online'),
        ({'args': ['-c', 'python app_phase.py', 'extra']}, 'bash -c'),
        # 命令里改环境变量、换目录、加载别的配置：新进程不再执行这些，不按这个脚本处理
        ({'args': ['-c', 'WORDS_DB_PATH=/x.db /venv/bin/python app_phase.py']}, '认得的写法'),
        ({'args': ['-c', 'cd /elsewhere && exec /venv/bin/python app_phase.py']}, '认得的写法'),
        ({'args': ['-c', '. ./env.sh; /venv/bin/python app_phase.py']}, '认得的写法'),
        ({'args': ['-c', '/venv/$(id)/bin/python app_phase.py']}, '认得的写法'),
        ({'args': ['-c', 'exec /venv/bin/gunicorn -c other.conf.py app_phase:app']}, '认得的写法'),
        ({'pm_exec_path': '/usr/bin/python3'}, 'bash -c'),
        ({'env': {'FLASK_DEBUG': '1'}}, 'FLASK_DEBUG'),
        ({'env': {'GUNICORN_CMD_ARGS': '-w 4'}}, 'GUNICORN_CMD_ARGS'),
        ({'env': {'SECRET_KEY': 'short'}}, 'SECRET_KEY'),
        ({'env': {'bad-name': 'x'}}, 'bad-name'),
    ])
    def test_refuses(self, tmp_path, overrides, message):
        with pytest.raises(helper.Problem, match=message):
            capture(tmp_path, [proc(tmp_path, **overrides)])

    def test_refuses_another_working_directory(self, tmp_path):
        other = tmp_path / 'other'
        other.mkdir()
        with pytest.raises(helper.Problem, match='工作目录'):
            capture(tmp_path, [proc(tmp_path)], app_dir=other)

    def test_refuses_missing_working_directory(self, tmp_path, monkeypatch):
        monkeypatch.chdir(tmp_path)  # realpath('') 是当前目录：不能因此算对
        for cwd in (None, ''):
            with pytest.raises(helper.Problem, match='工作目录'):
                capture(tmp_path, [proc(tmp_path, pm_cwd=cwd)])

    def test_needs_exactly_one_process(self, tmp_path):
        with pytest.raises(helper.Problem, match='2 个'):
            capture(tmp_path, [proc(tmp_path), proc(tmp_path)])

    def test_gunicorn_command_expects_one_worker(self, tmp_path):
        command = 'exec /venv/bin/gunicorn -c gunicorn.conf.py app_phase:app'
        state, _ = capture(tmp_path, [proc(tmp_path, args=['-c', command])])
        assert "OLD_WORKERS=1" in state

    def test_unhealthy_old_process_only_when_asked(self, tmp_path):
        with pytest.raises(helper.Problem, match='不是 online'):
            capture(tmp_path, [proc(tmp_path, status='errored')])
        assert capture(tmp_path, [proc(tmp_path, status='errored')], unhealthy=True)[1]['SECRET_KEY'] == SECRET


class TestValidateAndStart:
    def write_state(self, tmp_path):
        state, env = capture(tmp_path, [proc(tmp_path)])
        (tmp_path / 'state.sh').write_text(state)
        (tmp_path / 'env.json').write_text(json.dumps(env))
        (tmp_path / 'baseline.json').write_text('{}')
        return env

    def test_validate(self, tmp_path):
        self.write_state(tmp_path)
        helper.validate(str(tmp_path))
        (tmp_path / 'state.sh').write_text("NAME=learn-backend\n")  # 写到一半
        with pytest.raises(helper.Problem, match='state.sh'):
            helper.validate(str(tmp_path))
        self.write_state(tmp_path)
        (tmp_path / 'env.json').write_text('{"SECRET_KEY": "x"}')
        with pytest.raises(helper.Problem, match='env.json'):
            helper.validate(str(tmp_path))
        self.write_state(tmp_path)
        (tmp_path / 'baseline.json').write_text('[')
        with pytest.raises(ValueError):
            helper.validate(str(tmp_path))
        (tmp_path / 'baseline.json').write_text('{"totalWords": 3}')  # 合法 JSON 但缺字段
        with pytest.raises(helper.Problem, match='baseline.json'):
            helper.validate(str(tmp_path))
        (tmp_path / 'baseline.json').write_text(json.dumps(
            {'totalWords': 3, 'totalUsers': 5, 'words_sha256': 'a' * 64, 'test_word': True}))
        with pytest.raises(helper.Problem, match='baseline.json'):
            helper.validate(str(tmp_path))
        (tmp_path / 'baseline.json').write_text(json.dumps(
            {'totalWords': 3, 'totalUsers': 5, 'words_sha256': 'a' * 64, 'test_word': 3}))
        helper.validate(str(tmp_path))
        state = (tmp_path / 'state.sh').read_text()
        (tmp_path / 'state.sh').write_text(state.replace("OLD_WORKERS=0", "OLD_WORKERS=1"))
        with pytest.raises(helper.Problem, match='旧命令'):
            helper.validate(str(tmp_path))

    def test_runnable_checks_the_old_command_still_starts(self, tmp_path, monkeypatch):
        import shutil
        python = tmp_path / 'venv' / 'bin' / 'python'
        python.parent.mkdir(parents=True)
        python.write_text('#!/bin/sh\n')
        python.chmod(0o755)
        (tmp_path / 'app_phase.py').write_text('')
        p = proc(tmp_path, pm_exec_path=shutil.which('bash'), args=['-c', f'{python} app_phase.py'])
        state, env = helper.capture([p], NAME, str(tmp_path), BASE, '/root/.pm2')
        (tmp_path / 'state.sh').write_text(state)
        (tmp_path / 'env.json').write_text(json.dumps(env))
        (tmp_path / 'baseline.json').write_text('{}')
        monkeypatch.setenv('PM2_HOME', '/root/.pm2')
        pm2 = tmp_path / 'pm2'
        pm2.write_text('#!/usr/bin/env sh\n')
        pm2.chmod(0o755)
        helper.runnable(str(tmp_path), str(pm2))
        (tmp_path / 'app_phase.py').unlink()
        with pytest.raises(helper.Problem, match='app_phase.py'):
            helper.runnable(str(tmp_path), str(pm2))
        helper.runnable(str(tmp_path), str(pm2), env_only=True)  # 应急切换：旧程序不全也放行
        (tmp_path / 'app_phase.py').write_text('')
        python.write_text('#!/no/such/interpreter\n')  # 文件在、有执行权限，但运行不了
        with pytest.raises(helper.Problem, match='python'):
            helper.runnable(str(tmp_path), str(pm2))
        python.write_text('#!/bin/sh\n')
        pm2.write_text('#!/usr/bin/env sh\nexit 1\n')  # pm2 用保存的环境跑不起来
        with pytest.raises(helper.Problem, match='ping'):
            helper.runnable(str(tmp_path), str(pm2), env_only=True)
        # 连的是切换时保存的 PM2 目录，不是当前 shell 的（restore 可能在另一个会话里运行）
        pm2.write_text('#!/usr/bin/env sh\n[ "$PM2_HOME" = /root/.pm2 ]\n')
        monkeypatch.setenv('PM2_HOME', '/somewhere/else')
        helper.runnable(str(tmp_path), str(pm2))
        # 退出码：只有旧命令自己的程序、入口文件不行是 7；pm2 之类新命令也要用的不行是 1
        (tmp_path / 'app_phase.py').unlink()
        assert helper.main(['h', 'runnable', str(tmp_path), str(pm2)]) == helper.OLD_GONE
        assert helper.main(['h', 'runnable', str(tmp_path), str(pm2), 'env-only']) == 0
        pm2.write_text('#!/usr/bin/env sh\nexit 1\n')
        assert helper.main(['h', 'runnable', str(tmp_path), str(pm2)]) == 1
        # 旧程序被信号杀掉（或超时）：说不准，不能当成「旧程序没了」去放弃回退
        pm2.write_text('#!/usr/bin/env sh\n')
        (tmp_path / 'app_phase.py').write_text('')
        python.write_text('#!/bin/sh\nkill -TERM $$\n')
        assert helper.main(['h', 'runnable', str(tmp_path), str(pm2)]) == 1
        python.write_text('#!/bin/sh\nexit 3\n')  # 出错退出：确定不行
        assert helper.main(['h', 'runnable', str(tmp_path), str(pm2)]) == helper.OLD_GONE

    def test_new_program_runs_with_the_saved_environment(self, tmp_path, monkeypatch):
        """新程序用旧进程的环境变量跑（新进程实际拿到的），不是当前 shell 的"""
        self.write_state(tmp_path)  # 保存的 PATH 是 /usr/bin:/bin、SECRET_KEY 是 SECRET
        monkeypatch.setenv('PM2_HOME', '/root/.pm2')
        monkeypatch.setenv('SECRET_KEY', 'cd' * 32)
        prog = tmp_path / 'gunicorn'
        prog.write_text(f'#!/bin/sh\n[ "$SECRET_KEY" = {SECRET} ] && [ "$PATH" = /usr/bin:/bin ]\n')
        prog.chmod(0o755)
        helper.newprog(str(tmp_path), str(prog))
        # 解释器只在当前 shell 的 PATH 里有、保存的 PATH 里没有：要报出来
        only_here = tmp_path / 'login-bin'
        only_here.mkdir()
        interp = only_here / 'login-only-sh'
        interp.write_text('#!/bin/sh\nexit 0\n')
        interp.chmod(0o755)
        monkeypatch.setenv('PATH', f'{only_here}:' + os.environ['PATH'])
        prog.write_text('#!/usr/bin/env login-only-sh\n')
        assert subprocess.run([str(prog), '--version']).returncode == 0  # 用当前 shell 的环境跑得了
        with pytest.raises(helper.Problem, match='--version'):
            helper.newprog(str(tmp_path), str(prog))

    def test_checks_run_with_a_time_limit(self, monkeypatch):
        seen = {}

        def fake_run(argv, **kw):
            seen.update(kw)
            return subprocess.CompletedProcess(argv, 0)
        monkeypatch.setattr(helper.subprocess, 'run', fake_run)
        assert helper.run_result(['x'], {}) == 'ok'
        assert seen['timeout'] == 30

    def test_same_ignores_status_but_not_command_or_env(self, tmp_path):
        expected = helper.app_env(proc(tmp_path)['pm2_env'], NAME)
        command = '/venv/bin/python app_phase.py'
        helper.same([proc(tmp_path, status='errored', restart_time=5)], NAME, command, expected)
        with pytest.raises(helper.Problem, match='启动参数'):
            helper.same([proc(tmp_path)], NAME, 'exec other', expected)
        with pytest.raises(helper.Problem, match='SECRET_KEY'):
            helper.same([proc(tmp_path)], NAME, command, dict(expected, SECRET_KEY='ef' * 32))
        with pytest.raises(helper.Problem, match='0 个'):
            helper.same([], NAME, command, expected)
        # 执行的程序、工作目录也要对（同名进程被别的操作重建成另一份项目之类）
        helper.same([proc(tmp_path)], NAME, command, expected, '/usr/bin/bash', str(tmp_path))
        with pytest.raises(helper.Problem, match='执行的程序'):
            helper.same([proc(tmp_path, pm_exec_path='/bin/sh')], NAME, command, expected, '/usr/bin/bash', str(tmp_path))
        with pytest.raises(helper.Problem, match='工作目录'):
            helper.check_pm2([proc(tmp_path, pm_cwd='/elsewhere')], NAME, command, expected,
                             '/usr/bin/bash', str(tmp_path))

    def test_env_only_still_checks_bash(self, tmp_path, monkeypatch):
        """应急切换不查旧命令里的程序，但 bash 新命令也要用"""
        bash = tmp_path / 'bin' / 'bash'
        bash.parent.mkdir()
        bash.write_text('#!/no/such/interpreter\n')
        bash.chmod(0o755)
        p = proc(tmp_path, pm_exec_path=str(bash), args=['-c', '/gone/bin/python app_phase.py'])
        state, env = helper.capture([p], NAME, str(tmp_path), BASE, '/root/.pm2')
        (tmp_path / 'state.sh').write_text(state)
        (tmp_path / 'env.json').write_text(json.dumps(env))
        (tmp_path / 'baseline.json').write_text('{}')
        pm2 = tmp_path / 'pm2'
        pm2.write_text('#!/usr/bin/env sh\n')
        pm2.chmod(0o755)
        with pytest.raises(helper.Problem, match='新旧命令都要用'):
            helper.runnable(str(tmp_path), str(pm2), env_only=True)

    def test_absent_and_known_command(self, tmp_path):
        helper.absent([proc(tmp_path)], 'other')
        with pytest.raises(helper.Problem):
            helper.absent([proc(tmp_path)], NAME)
        assert helper.main(['h', 'knowncmd', 'exec /v/bin/gunicorn -c gunicorn.conf.py app_phase:app', '1']) == 0
        assert helper.main(['h', 'knowncmd', 'exec /v w/bin/gunicorn -c gunicorn.conf.py app_phase:app', '1']) == 1
        assert helper.main(['h', 'knowncmd', 'exec /v/bin/python app_phase.py', '1']) == 1

    def test_start_passes_exactly_the_saved_environment(self, tmp_path, monkeypatch):
        """pm2 拿到的环境变量只有保存的那些（加上 PM2_HOME），值不出现在命令行参数里"""
        env = self.write_state(tmp_path)
        fake = tmp_path / 'fake-pm2'
        fake.write_text('#!/bin/sh\nenv > "$(dirname "$0")/seen-env"\nprintf "%s\\n" "$@" > "$(dirname "$0")/seen-args"\n')
        fake.chmod(0o755)
        monkeypatch.setenv('SECRET_KEY', 'cd' * 32)
        monkeypatch.setenv('WORDS_DB_PATH', '/other.db')
        monkeypatch.setenv('PM2_HOME', '/root/.pm2')
        helper.start(str(fake), NAME, '/usr/bin/bash', str(tmp_path), str(tmp_path / 'env.json'), ['-c', 'exec x'])
        seen = dict(line.split('=', 1) for line in (tmp_path / 'seen-env').read_text().splitlines() if '=' in line)
        assert seen['SECRET_KEY'] == SECRET and 'WORDS_DB_PATH' not in seen and seen['PM2_HOME'] == '/root/.pm2'
        assert set(seen) - {'PWD', 'SHLVL', '_'} == set(env) | {'PM2_HOME'}
        args = (tmp_path / 'seen-args').read_text().splitlines()
        assert args == ['start', '/usr/bin/bash', '--name', NAME, '--cwd', str(tmp_path), '--', '-c', 'exec x']

    def test_startable_needs_the_interpreter_on_the_saved_path(self, tmp_path, monkeypatch):
        self.write_state(tmp_path)  # 保存的 PATH 是 /usr/bin:/bin
        monkeypatch.setenv('PM2_HOME', '/root/.pm2')
        pm2 = tmp_path / 'pm2'
        pm2.write_text('#!/usr/bin/env sh\n')
        helper.startable(str(pm2), str(tmp_path / 'env.json'), '/root/.pm2')
        pm2.write_text('#!/usr/bin/env no-such-node\n')
        with pytest.raises(helper.Problem, match='no-such-node'):
            helper.startable(str(pm2), str(tmp_path / 'env.json'), '/root/.pm2')


class TestCheckPm2:
    COMMAND = '/venv/bin/python app_phase.py'

    def expected(self, tmp_path):
        return capture(tmp_path, [proc(tmp_path)])[1]

    def test_matches(self, tmp_path):
        assert helper.check_pm2([proc(tmp_path)], NAME, self.COMMAND, self.expected(tmp_path)) == 'online 4242 0'

    def test_still_launching(self, tmp_path):
        with pytest.raises(helper.NotReady):
            helper.check_pm2([proc(tmp_path, status='launching')], NAME, self.COMMAND, self.expected(tmp_path))

    def test_launching_but_already_restarted_is_wrong(self, tmp_path):
        with pytest.raises(helper.Problem, match='重启过 2 次'):
            helper.check_pm2([proc(tmp_path, status='launching', restart_time=2)], NAME, self.COMMAND,
                             self.expected(tmp_path))

    def test_env_problems_name_variables_but_not_values(self, tmp_path):
        expected = self.expected(tmp_path)
        p = proc(tmp_path, env={'SECRET_KEY': 'cd' * 32, 'WORDS_DB_PATH': '/tmp/copy.db'})
        with pytest.raises(helper.Problem) as err:
            helper.check_pm2([p], NAME, self.COMMAND, expected)
        message = str(err.value)
        assert 'SECRET_KEY' in message and 'WORDS_DB_PATH' in message
        assert SECRET not in message and 'cd' * 32 not in message and '/tmp/copy.db' not in message

    def test_wrong_command_or_status(self, tmp_path):
        expected = self.expected(tmp_path)
        with pytest.raises(helper.Problem, match='启动参数不是预期的'):
            helper.check_pm2([proc(tmp_path)], NAME, 'exec gunicorn', expected)
        with pytest.raises(helper.Problem, match='errored'):
            helper.check_pm2([proc(tmp_path, status='errored')], NAME, self.COMMAND, expected)

    def test_online_without_pid_is_not_ready(self, tmp_path):
        """pid 为 0 时拿去查子进程会查到系统进程"""
        p = proc(tmp_path)
        p['pid'] = 0
        with pytest.raises(helper.NotReady, match='pid'):
            helper.check_pm2([p], NAME, self.COMMAND, self.expected(tmp_path))


class FakeBackend(BaseHTTPRequestHandler):
    """/api/stats、/words、出题接口。words 里第一个词没有汉字，第二个出不了题"""
    stats = {'adaptiveEngine': True, 'spacedRepetition': True, 'totalWords': 3, 'totalUsers': 5}
    words = [{'id': 1, 'hanzi': None}, {'id': 2, 'hanzi': '发生'}, {'id': 3, 'hanzi': '方面'}]
    stats_raw = None  # 设了就原样返回这段（不是 JSON 之类）
    questions = [{'id': 'q'}]  # 词 3 的题
    truncate = False  # 声明的长度比实际发的多，发一半就断开

    def do_GET(self):
        if self.path == '/api/stats' and (self.stats_raw is not None or self.truncate):
            data = self.stats_raw or b'{"success": true, "data": {'
            self.send_response(200)
            self.send_header('Content-Length', str(len(data) + (100 if self.truncate else 0)))
            self.end_headers()
            self.wfile.write(data)
            return
        if self.path == '/api/stats':
            body = {'success': True, 'data': self.stats}
        elif self.path == '/words':
            body = self.words
        elif self.path.startswith('/api/learning/word/'):
            word_id = int(self.path.split('/')[4])
            if word_id == 1:
                self.send_error(404)
                return
            body = {'success': True, 'data': {'questions': self.questions if word_id == 3 else []}}
        else:
            self.send_error(404)
            return
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


@pytest.fixture
def backend(monkeypatch):
    # shell 里设了代理也不能把本机请求交给它
    monkeypatch.setenv('http_proxy', 'http://127.0.0.1:9')
    monkeypatch.setenv('HTTP_PROXY', 'http://127.0.0.1:9')
    monkeypatch.delenv('no_proxy', raising=False)
    monkeypatch.delenv('NO_PROXY', raising=False)
    monkeypatch.setattr(FakeBackend, 'stats', dict(FakeBackend.stats))
    monkeypatch.setattr(FakeBackend, 'words', list(FakeBackend.words))
    monkeypatch.setattr(FakeBackend, 'stats_raw', None)
    monkeypatch.setattr(FakeBackend, 'truncate', False)
    monkeypatch.setattr(FakeBackend, 'questions', [{'id': 'q'}])
    server = ThreadingHTTPServer(('127.0.0.1', 0), FakeBackend)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{server.server_address[1]}'
    server.shutdown()
    server.server_close()


class TestHttp:
    def test_baseline_picks_a_word_that_has_questions(self, backend):
        b = helper.baseline(backend, helper.Budget(5))
        assert (b['totalWords'], b['totalUsers'], b['test_word']) == (3, 5, 3)
        helper.check(backend, b, helper.Budget(5))

    def test_check_finds_changes(self, backend):
        b = helper.baseline(backend, helper.Budget(5))
        FakeBackend.words = FakeBackend.words + [{'id': 4, 'hanzi': '多'}]
        with pytest.raises(helper.Problem, match='/words'):
            helper.check(backend, b, helper.Budget(5))
        FakeBackend.stats = dict(FakeBackend.stats, spacedRepetition=False)
        with pytest.raises(helper.Problem, match='spacedRepetition'):
            helper.check(backend, b, helper.Budget(5))

    def test_fewer_users_is_only_a_note(self, backend):
        """有人注销账号用户数就会变少，不算失败"""
        b = dict(helper.baseline(backend, helper.Budget(5)), totalUsers=6)
        assert '用户数 6 -> 5' in helper.check(backend, b, helper.Budget(5))

    def test_word_order_does_not_matter(self, backend):
        b = helper.baseline(backend, helper.Budget(5))
        FakeBackend.words = list(reversed(FakeBackend.words))
        assert helper.check(backend, b, helper.Budget(5)) is None

    def test_without_baseline_only_fixed_checks(self, backend):
        assert helper.check(backend, {}, helper.Budget(5)) is None
        FakeBackend.stats = dict(FakeBackend.stats, adaptiveEngine=False)
        with pytest.raises(helper.Problem, match='adaptiveEngine'):
            helper.check(backend, {}, helper.Budget(5))

    def test_budget_covers_all_requests(self, backend, monkeypatch):
        """总时限是整次验收的：每个请求慢一点，加起来超过就算没响应"""
        b = helper.baseline(backend, helper.Budget(5))
        real_fetch = helper.fetch

        def slow_fetch(base, path, budget):
            import time
            time.sleep(0.4)
            return real_fetch(base, path, budget)
        monkeypatch.setattr(helper, 'fetch', slow_fetch)
        with pytest.raises(helper.NotResponding):
            helper.check(backend, b, helper.Budget(1))

    def test_write_failure_is_not_an_unhealthy_backend(self, backend, tmp_path):
        """基线写不进去（磁盘满之类）退出码 5，和接口验收不过（6）分开：前者不能当成「旧进程坏了」去应急切换"""
        missing_dir = tmp_path / 'no-such-dir' / 'baseline.json'
        assert helper.main(['helper', 'baseline', backend, str(missing_dir)]) == helper.WRITE_FAILED
        FakeBackend.stats = dict(FakeBackend.stats, adaptiveEngine=False)
        assert helper.main(['helper', 'baseline', backend, str(tmp_path / 'baseline.json')]) == helper.BAD_RESPONSE

    def test_malformed_answer_is_a_bad_response(self, backend, tmp_path):
        """返回的不是 JSON、缺字段：接口不对（6）；本程序自己的错不能算成接口不对"""
        out = str(tmp_path / 'baseline.json')
        FakeBackend.stats_raw = b'<html>502 Bad Gateway</html>'
        assert helper.main(['helper', 'baseline', backend, out]) == helper.BAD_RESPONSE
        FakeBackend.stats_raw = b'{"success": true}'
        assert helper.main(['helper', 'baseline', backend, out]) == helper.BAD_RESPONSE
        assert helper.main(['helper', 'check', backend, out.replace('baseline.json', 'none.json'), '5']) == 1
        (tmp_path / 'empty.json').write_text('{}')
        assert helper.main(['helper', 'check', backend, str(tmp_path / 'empty.json'), '5']) == helper.BAD_RESPONSE

    def test_internal_error_is_not_a_bad_response(self, backend, tmp_path, monkeypatch):
        out = str(tmp_path / 'baseline.json')

        def broken(*args):
            raise RuntimeError('bug')
        monkeypatch.setattr(helper, 'baseline', broken)
        with pytest.raises(RuntimeError):  # python 以退出码 1 结束，不是 4、6
            helper.main(['helper', 'baseline', backend, out])

        def type_bug(*args):
            raise TypeError('bug')
        monkeypatch.setattr(helper, 'baseline', type_bug)
        assert helper.main(['helper', 'baseline', backend, out]) == 1

    def test_answer_types_are_checked(self, backend, tmp_path):
        out = str(tmp_path / 'baseline.json')
        FakeBackend.stats = dict(FakeBackend.stats, totalWords='3')  # 写进基线就再也通不过 validate
        assert helper.main(['helper', 'baseline', backend, out]) == helper.BAD_RESPONSE
        FakeBackend.stats = dict(FakeBackend.stats, totalWords=3)
        FakeBackend.questions = 'not a list'  # 非空字符串不算有题
        assert helper.main(['helper', 'baseline', backend, out]) == helper.BAD_RESPONSE
        FakeBackend.questions = [{'id': 'q'}]
        FakeBackend.words = [{'id': '1', 'hanzi': '发生'}]
        assert helper.main(['helper', 'baseline', backend, out]) == helper.BAD_RESPONSE

    def test_alarm_is_cancelled_when_a_check_fails(self, backend, tmp_path):
        import signal
        FakeBackend.truncate = True
        (tmp_path / 'empty.json').write_text('{}')
        assert helper.main(['helper', 'check', backend, str(tmp_path / 'empty.json'), '5']) == helper.NOT_READY
        assert signal.alarm(0) == 0
        assert signal.getsignal(signal.SIGALRM) is not helper.on_alarm

    def test_truncated_answer_is_not_responding(self, backend, tmp_path):
        FakeBackend.truncate = True
        with pytest.raises(helper.NotResponding):
            helper.stats(backend, helper.Budget(5))
        (tmp_path / 'empty.json').write_text('{}')
        assert helper.main(['helper', 'check', backend, str(tmp_path / 'empty.json'), '5']) == helper.NOT_READY

    def test_not_responding(self, backend):
        port_without_server = 'http://127.0.0.1:9'
        with pytest.raises(helper.NotResponding):
            helper.baseline(port_without_server, helper.Budget(2))


class TestUnclearIsNotBroken:
    """查不清的情况不能当成「确定坏了 / 确定不是」：前者会放弃回退，后者会删掉可能已经建好的进程"""

    def test_file_that_cannot_be_read_is_unknown(self, tmp_path, monkeypatch):
        import errno
        f = tmp_path / 'gunicorn'
        f.write_text('#!/bin/sh\n')
        assert helper.file_state(str(f)) == 'ok'
        assert helper.file_state(str(tmp_path / 'missing')) == 'broken'
        assert helper.file_state(str(tmp_path)) == 'broken'  # 不是普通文件

        def eio(path):
            raise OSError(errno.EIO, 'Input/output error')
        monkeypatch.setattr(helper.os, 'stat', eio)
        assert helper.file_state(str(f)) == 'unknown'
        assert helper.program_state(str(f), {}) == 'unknown'

    def test_program_without_execute_permission_is_broken(self, tmp_path):
        f = tmp_path / 'gunicorn'
        f.write_text('#!/bin/sh\n')
        f.chmod(0o644)
        assert helper.program_state(str(f), {'PATH': '/usr/bin:/bin'}) == 'broken'

    def test_local_resource_trouble_is_not_a_dead_backend(self, monkeypatch):
        import errno
        import urllib.error

        def emfile(*args, **kw):
            raise urllib.error.URLError(OSError(errno.EMFILE, 'Too many open files'))
        monkeypatch.setattr(helper.OPENER, 'open', emfile)
        with pytest.raises(helper.Problem, match='本机资源'):
            helper.fetch(BASE, '/api/stats', helper.Budget(5))

        def refused(*args, **kw):
            raise urllib.error.URLError(ConnectionRefusedError(errno.ECONNREFUSED, 'Connection refused'))
        monkeypatch.setattr(helper.OPENER, 'open', refused)
        with pytest.raises(helper.NotResponding):
            helper.fetch(BASE, '/api/stats', helper.Budget(5))

    @pytest.mark.parametrize('cwd', [None, '', 'relative/dir'])
    def test_missing_working_directory_does_not_match(self, tmp_path, monkeypatch, cwd):
        monkeypatch.chdir(tmp_path)  # realpath('') 会是当前目录：不能因此算对
        expected = helper.app_env(proc(tmp_path)['pm2_env'], NAME)
        with pytest.raises(helper.Problem, match='工作目录'):
            helper.same([proc(tmp_path, pm_cwd=cwd)], NAME, '/venv/bin/python app_phase.py', expected,
                        '/usr/bin/bash', str(tmp_path))

    def test_same_exit_codes(self, tmp_path, monkeypatch):
        import io
        env_path = tmp_path / 'env.json'
        env_path.write_text(json.dumps(helper.app_env(proc(tmp_path)['pm2_env'], NAME)))
        argv = ['h', 'same', NAME, '/venv/bin/python app_phase.py', str(env_path), '/usr/bin/bash', str(tmp_path)]

        def run(stdin):
            monkeypatch.setattr(sys, 'stdin', io.StringIO(stdin))
            return helper.main(argv)
        assert run(json.dumps([proc(tmp_path)])) == 0
        assert run(json.dumps([proc(tmp_path, args=['-c', 'exec other'])])) == helper.NO
        assert run(json.dumps([])) == helper.NO  # 确定没有
        assert run('') == helper.UNCLEAR
        assert run('{"truncated": ') == helper.UNCLEAR
        assert run('[1, 2]') == helper.UNCLEAR
        env_path.unlink()
        assert run(json.dumps([proc(tmp_path)])) == helper.UNCLEAR


class TestRound49:
    """jlist 结构不对、恢复信息查不清：都不能当成「确定」去删进程或退回"""

    def test_same_with_odd_structures_is_unclear(self, tmp_path, monkeypatch):
        import io
        env_path = tmp_path / 'env.json'
        env_path.write_text(json.dumps(helper.app_env(proc(tmp_path)['pm2_env'], NAME)))
        argv = ['h', 'same', NAME, '/venv/bin/python app_phase.py', str(env_path), '/usr/bin/bash', str(tmp_path)]

        def run(stdin):
            monkeypatch.setattr(sys, 'stdin', io.StringIO(stdin))
            return helper.main(argv)
        assert run(json.dumps([{'pm2_env': {}}])) == helper.UNCLEAR  # 没有 name
        for odd in (['not', 'a', 'dict'], [], '', 0, False):
            bad_env = proc(tmp_path)
            bad_env['pm2_env']['env'] = odd
            assert run(json.dumps([bad_env])) == helper.UNCLEAR, odd
        env_path.write_text('[]')  # env.json 不是对象
        assert run(json.dumps([proc(tmp_path)])) == helper.UNCLEAR

    def test_absent_needs_a_real_process_list(self, monkeypatch):
        import io

        def run(stdin):
            monkeypatch.setattr(sys, 'stdin', io.StringIO(stdin))
            return helper.main(['h', 'absent', NAME])
        assert run('[]') == 0
        assert run('[{"name": "learn-frontend", "pm2_env": {}}]') == 0
        assert run('{}') == helper.UNCLEAR  # 不是列表：不能算「没有了」
        # 别的进程记录里其他字段怪一点不影响：只看名字（不然删了后端之后永远确认不了「没了」）
        assert run('[{"name": "learn-frontend", "pm2_env": {"env": []}}]') == 0
        assert run('[{"name": "learn-backend"}]') == 1
        assert run('[{}]') == helper.UNCLEAR
        assert run('') == helper.UNCLEAR

    def test_exists(self, tmp_path, monkeypatch):
        import errno
        (tmp_path / 'ready').write_text('')
        assert helper.main(['h', 'exists', str(tmp_path / 'ready')]) == 0
        assert helper.main(['h', 'exists', str(tmp_path / 'nope')]) == helper.NO

        def eio(path):
            raise OSError(errno.EIO, 'Input/output error')
        monkeypatch.setattr(helper.os, 'lstat', eio)
        assert helper.main(['h', 'exists', str(tmp_path / 'ready')]) == helper.UNCLEAR

    def test_rollbackable(self, tmp_path, monkeypatch):
        base = {'totalWords': 3, 'totalUsers': 5, 'words_sha256': 'a' * 64, 'test_word': 3}
        (tmp_path / 'baseline.json').write_text(json.dumps(base))
        assert helper.main(['h', 'rollbackable', str(tmp_path)]) == 0
        (tmp_path / 'no_rollback').write_text('')  # 空的也算：看在不在
        assert helper.main(['h', 'rollbackable', str(tmp_path)]) == helper.NO
        (tmp_path / 'no_rollback').unlink()
        os.mkfifo(tmp_path / 'no_rollback')  # 不能去读（没有写入的一方会一直卡住）
        assert helper.main(['h', 'rollbackable', str(tmp_path)]) == helper.NO
        (tmp_path / 'no_rollback').unlink()
        (tmp_path / 'baseline.json').write_text('{}')  # 以前版本应急切换留下的
        assert helper.main(['h', 'rollbackable', str(tmp_path)]) == helper.NO
        (tmp_path / 'baseline.json').write_text('[]')  # 格式不对：查不清，不说「能退回」
        assert helper.main(['h', 'rollbackable', str(tmp_path)]) == helper.UNCLEAR
        (tmp_path / 'baseline.json').unlink()  # 查不清
        assert helper.main(['h', 'rollbackable', str(tmp_path)]) == helper.UNCLEAR


class TestRound51:
    def test_same_with_incomplete_target_or_saved_env_is_unclear(self, tmp_path, monkeypatch):
        import io
        env_path = tmp_path / 'env.json'
        env_path.write_text(json.dumps(helper.app_env(proc(tmp_path)['pm2_env'], NAME)))
        argv = ['h', 'same', NAME, '/venv/bin/python app_phase.py', str(env_path), '/usr/bin/bash', str(tmp_path)]

        def run(stdin):
            monkeypatch.setattr(sys, 'stdin', io.StringIO(stdin))
            return helper.main(argv)
        assert run(json.dumps([{'name': NAME, 'pm2_env': {}}])) == helper.UNCLEAR  # 记录不全
        assert run(json.dumps([proc(tmp_path)])) == 0
        env_path.write_text('{}')  # 保存的环境变量不全（没有 SECRET_KEY）
        assert run(json.dumps([proc(tmp_path)])) == helper.UNCLEAR

    def test_cleanable(self, tmp_path):
        d = tmp_path / 'state'
        d.mkdir()
        names = ['ready', 'state.sh', 'env.json', 'switch.log']

        def run():
            return helper.main(['h', 'cleanable', str(d), 'learn-backend-switch', *names])
        assert run() == helper.NO  # 没有 .owner
        (d / '.owner').write_text('learn-backend-switch\n')
        (d / 'ready').write_text('')
        assert run() == 0
        for odd in ('..extra', 'ready state.sh'):
            (d / odd).write_text('')
            assert run() == helper.NO, odd
            (d / odd).unlink()
        (d / 'dangling').symlink_to(tmp_path / 'nowhere')
        assert run() == helper.NO
        (d / 'dangling').unlink()
        (d / '.owner').unlink()
        os.mkfifo(d / '.owner')  # 不能去读
        assert run() == helper.NO
        (d / '.owner').unlink()
        (d / '.owner').write_text('someone-else')
        assert run() == helper.NO

    def test_fifo_in_state_dir_does_not_block(self, tmp_path):
        os.mkfifo(tmp_path / 'baseline.json')
        assert helper.main(['h', 'rollbackable', str(tmp_path)]) == helper.UNCLEAR

    def test_check_refuses_a_malformed_baseline(self, tmp_path):
        (tmp_path / 'b.json').write_text('[]')  # 不能当成「没有基线」去跳过比较
        assert helper.main(['h', 'check', BASE, str(tmp_path / 'b.json'), '5']) == 1

    def test_local_connect_errors_are_not_a_dead_backend(self, monkeypatch):
        import errno
        import urllib.error
        for code in (errno.EADDRNOTAVAIL, errno.EPERM):
            def fail(*args, code=code, **kw):
                raise urllib.error.URLError(OSError(code, 'local'))
            monkeypatch.setattr(helper.OPENER, 'open', fail)
            with pytest.raises(helper.Problem, match='本机'):
                helper.fetch(BASE, '/api/stats', helper.Budget(5))
