#!/usr/bin/env bash
# 重建 PM2 里的 learn-backend 进程，换后端的启动方式（在服务器项目目录里以 root 运行）：
#   scripts/pm2_switch_backend.sh gunicorn   换成 gunicorn，参数在 gunicorn.conf.py
#   scripts/pm2_switch_backend.sh flask      换成 Flask 自带的服务器
#   scripts/pm2_switch_backend.sh restore    按上次切换前保存的命令和环境变量重建（切换后出了问题时退回）
#   scripts/pm2_switch_backend.sh done       切换确认无误、已 pm2 save 之后，删除保存的恢复信息
# 当前进程已经坏了（不在线、接口不通）还要切换（应急退回）：加 ALLOW_UNHEALTHY=1。这时没有可退的：
# 旧进程验收不过（本来就坏了）、或者旧命令的程序已经没了，都不会退回旧命令——切换期间不理会 Ctrl-C / kill，
# 新命令验收不过就让它保持原样（退出码 2）。旧进程验收不过时也没有基线可比，新进程只做固定的验收。
#
# 为什么要脚本：PM2 改不了已有进程的启动命令，只能删掉重建；重建的进程拿到的是执行 pm2 start 那一刻的环境变量，
# 而线上进程环境里有 SECRET_KEY 等登录 shell 里没有的变量。
#
# 切换（gunicorn / flask）的步骤：
#   1. 拿到锁（同一时间只有一个本脚本在动 PM2 进程）。建恢复信息目录（默认 ~/.learn-backend-switch，只有本用户能读）：
#      已有一份可用的恢复信息（上次切换还没 done / restore）就不动手。取出旧进程的启动命令和环境变量存进去（不打印值）。
#      检查旧进程是 bash -c <直接运行 python 或 gunicorn>、工作目录就是本项目、SECRET_KEY 是 64 位、没有禁用的变量；
#      对旧进程验收一遍，记下基线（/api/stats、词库摘要、一个能出题的词）。都齐了才写 ready 标记。
#   2. 删除旧进程，等端口空出来，用新命令重建。新进程的环境变量和旧进程一模一样（不混进当前 shell 的）。
#   3. 验收：两个引擎都启用、词数和词库内容与基线相同、出题正常；PM2 里的启动参数和环境变量是预期的、没重启过；
#      子进程个数对（gunicorn 一个工作进程）；再观察一段时间，PM2 进程、子进程都没换，接口一直正常。
#   4. 哪一步失败或被 Ctrl-C / kill 打断，都用旧命令和旧环境变量重建，再验收一次。恢复期间不理会 Ctrl-C / kill。
#      （应急切换没有可退的时候除外，见上面 ALLOW_UNHEALTHY。）
#      SSH 断开不打断脚本（忽略 SIGHUP、SIGPIPE），过程同时记在恢复信息目录的 switch.log 里。
# 切换成功后恢复信息保留：外网冒烟、普通 pm2 restart 都通过后 pm2 save，再运行 done。在那之前要退回就运行 restore。
# 重启会截断正在处理的请求（PM2 默认发 SIGINT，gunicorn 和 Flask 自带服务器都立即退出），避开有人在学的时段。
#
# 退出码：0 成功；1 切换失败，已恢复旧命令并验收通过；2 失败且没恢复成功（恢复信息保留，处理后运行 restore；
#        应急切换没有可退的时候不能 restore，按日志里的提示处理）；3 动手之前的检查没过，什么都没改。

set -u -o pipefail
umask 077
trap '' HUP PIPE
# 原来的标准输出、错误另存一份：信号处理可能在某个「>/dev/null」的调用里面运行，进度提示照样要看得到
exec 7>&1 8>&2

MODE="${1:-}"
NAME="${PM2_BACKEND_NAME:-learn-backend}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
HELPER="$APP_DIR/scripts/pm2_switch_helper.py"
VENV="${LEARN_BACKEND_VENV:-/home/coder/venvs/learn-backend}"
PORT="${LEARN_BACKEND_PORT:-5004}"
BASE="http://127.0.0.1:${PORT}"
STATE_DIR="${LEARN_BACKEND_SWITCH_STATE:-$HOME/.learn-backend-switch}"
START_TIMEOUT="${START_TIMEOUT:-180}"   # 等新进程开始响应的秒数（启动时要跑迁移和素材同步）
STABLE_SECONDS="${STABLE_SECONDS:-20}"  # 验收通过之后再观察多久
case "${ALLOW_UNHEALTHY:-}" in
  ''|0) UNHEALTHY= ;;
  1) UNHEALTHY=1 ;;
  *) echo "ALLOW_UNHEALTHY 只能是 1（打开）或者不设" >&2; exit 3 ;;
esac
PORT_TIMEOUT=30
LOG=/dev/null
PHASE=prep
NO_ROLLBACK=  # 应急切换、旧命令已经跑不了：失败或被打断时没有可退的

say() {  # 进度提示：写原来的标准输出和日志；写日志失败不影响结果
  echo "[切换] $*" >&7
  echo "$(date '+%F %T') $*" >> "$LOG" 2>/dev/null || echo "[切换] （写不了日志 ${LOG}）" >&8
  return 0
}

usage() { echo "用法: $0 gunicorn|flask|restore|done" >&2; exit 3; }
int_in() {  # 十进制整数且在 [$2, $3] 里
  case "$1" in ''|0*|*[!0-9]*) return 1 ;; esac
  [ "$1" -ge "$2" ] && [ "$1" -le "$3" ]
}

case "$MODE" in
  gunicorn) NEW_BIN="$VENV/bin/gunicorn"; NEW_CMD="exec $NEW_BIN -c gunicorn.conf.py app_phase:app"; NEW_WORKERS=1 ;;
  flask)    NEW_BIN="$VENV/bin/python";   NEW_CMD="exec $NEW_BIN app_phase.py"; NEW_WORKERS=0 ;;
  restore|done) ;;
  *) usage ;;
esac
int_in "$START_TIMEOUT" 10 900 || { echo "START_TIMEOUT 要是 10 到 900 的整数" >&2; exit 3; }
int_in "$STABLE_SECONDS" 5 300 || { echo "STABLE_SECONDS 要是 5 到 300 的整数" >&2; exit 3; }
int_in "$PORT" 1 65535 || { echo "LEARN_BACKEND_PORT 要是 1 到 65535 的整数" >&2; exit 3; }
for tool in pm2 python3 curl pgrep; do
  command -v "$tool" >/dev/null || { echo "找不到 $tool" >&2; exit 3; }
done
[ -f "$HELPER" ] || { echo "找不到 $HELPER" >&2; exit 3; }
PM2_BIN="$(command -v pm2)"
# 去掉末尾的 / 等（锁文件 "$STATE_DIR.lock" 要在目录外面）
STATE_DIR="$(python3 -c 'import os, sys; print(os.path.abspath(sys.argv[1]))' "$STATE_DIR")"
[ "$STATE_DIR" != / ] || { echo "LEARN_BACKEND_SWITCH_STATE 不能是根目录" >&2; exit 3; }
OWNER_MARK=learn-backend-switch
# PM2 的目录定下来，本脚本对 PM2 的每次调用、新进程的 pm2 start 都用它（恢复时用切换时保存的）
export PM2_HOME="${PM2_HOME:-$HOME/.pm2}"

# 锁：文件描述符 9 指向锁文件，由 python 加 flock（锁跟着打开的文件走，python 退出后由本脚本继续持有，脚本退出自动释放）。
# 本脚本启动的命令都先关掉 7、8、9，免得 PM2 守护进程之类跟着持有
exec 9>>"$STATE_DIR.lock" || { echo "打不开锁文件 $STATE_DIR.lock" >&2; exit 3; }
python3 -c 'import fcntl; fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)' 7>&- 8>&- 2>/dev/null \
  || { echo "另一个切换或恢复正在运行（$STATE_DIR.lock 被锁着）" >&2; exit 3; }

# ---- 工具函数 ----
helper() { python3 "$HELPER" "$@" 7>&- 8>&- 9>&-; }
# pm2 是 Node 程序：Node 启动时把继承来的「忽略信号」重置成默认，恢复期间照样会被终端的 Ctrl-C 杀掉。
# 放进新会话里运行（终端发给前台进程组的信号到不了它），两分钟不返回就杀掉、按失败处理。
# 外面这层 python 也不理会 Ctrl-C / kill、等 pm2 返回：不然它先被杀，pm2 delete 之类在后台接着跑，和随后的恢复抢着改 PM2
pm2() {
  python3 -c 'import signal, subprocess, sys
signal.signal(signal.SIGINT, signal.SIG_IGN)
signal.signal(signal.SIGTERM, signal.SIG_IGN)
try:
    sys.exit(subprocess.run(sys.argv[1:], start_new_session=True, timeout=120).returncode)
except subprocess.TimeoutExpired:
    sys.exit("pm2 两分钟没返回")' "$PM2_BIN" "$@" 7>&- 8>&- 9>&-
}

pm2_check() {  # $1 = 期望的 bash -c 命令。打印「状态 pid 重启次数」；不对返回 1，还在启动返回 4
  pm2 jlist 2>/dev/null | helper pm2 "$NAME" "$1" "$STATE_DIR/env.json" "$OLD_EXEC" "$OLD_CWD"
}

pm2_absent() {  # PM2 里已经没有 ${NAME}（查不了也算没确认）
  pm2 jlist 2>/dev/null | helper absent "$NAME" 2>/dev/null
}

pm2_same() {  # PM2 里的 $NAME 是 bash -c $1、工作目录和环境变量和保存的一样（不管状态）：是 0，确定不是 9，
  # 其他（查不清、辅助程序自己出错）都不能当成「不是」。$2 = 已经取到的 pm2 jlist
  local jl
  if [ $# -ge 2 ]; then jl="$2"; else jl="$(pm2 jlist 2>/dev/null)" || return 8; fi
  printf '%s' "$jl" | helper same "$NAME" "$1" "$STATE_DIR/env.json" "$OLD_EXEC" "$OLD_CWD" 2>/dev/null
}

path_state() {  # $1 在 0、确定不在 9、查不了 8（辅助程序自己出错也算查不了）
  helper exists "$1" 2>/dev/null; case $? in 0) return 0 ;; 9) return 9 ;; *) return 8 ;; esac
}

children() {  # 打印 $1 的子进程 pid；$1 已经不在了、pgrep 出错（不是「没有」）就返回 1
  local out rc
  kill -0 "$1" 2>/dev/null || return 1
  out="$(pgrep -P "$1" 7>&- 8>&- 9>&-)"; rc=$?
  [ $rc -le 1 ] || return 1
  [ -n "$out" ] || return 0
  printf '%s\n' $out | sort -n | tr '\n' ' '
}

http_check() {  # $1 = 这次验收总共最多几秒。正常返回 0（有提醒就打印一次），没响应 4，其他是不对
  local msg rc
  msg="$(helper check "$BASE" "$STATE_DIR/baseline.json" "$1" 2>&1)"; rc=$?
  if [ $rc -eq 0 ]; then
    [ -z "$msg" ] || [ "$msg" = "${LAST_NOTE:-}" ] || { LAST_NOTE="$msg"; say "${msg#\[切换\] }"; }
  elif [ $rc -ne 4 ]; then
    say "${msg#\[切换\] }"
  fi
  return $rc
}

wait_port_free() {  # curl 退出码 7 = 连不上，端口已空
  local deadline=$((SECONDS + PORT_TIMEOUT)) rc
  while :; do
    curl --noproxy '*' -s -o /dev/null -m 1 "$BASE/" 7>&- 8>&- 9>&-; rc=$?
    [ $rc -eq 7 ] && return 0
    [ $SECONDS -ge $deadline ] && break
    sleep 0.5
  done
  say "✗ ${PORT_TIMEOUT} 秒后 ${BASE} 还连得上"
  return 1
}

verify() {  # $1 = 期望的 bash -c 命令；$2 = 期望的子进程个数
  local deadline=$((SECONDS + START_TIMEOUT)) end rc state state2 pid kids kids2 n left
  while :; do
    # 进程已经崩过（重启过、errored）或者参数、环境变量不对，就不再等它响应
    state="$(pm2_check "$1" 2>&1)"; rc=$?
    [ $rc -eq 0 ] || [ $rc -eq 4 ] || { say "${state#\[切换\] }"; return 1; }
    if [ $rc -eq 0 ]; then
      left=$((deadline - SECONDS)); [ $left -gt 30 ] && left=30; [ $left -lt 1 ] && left=1
      http_check "$left"; rc=$?
      [ $rc -eq 0 ] && break
      [ $rc -eq 4 ] || return 1
    fi
    [ $SECONDS -lt $deadline ] || { say "✗ ${START_TIMEOUT} 秒内没有响应"; return 1; }
    sleep 2
  done
  pid="${state#* }"; pid="${pid%% *}"
  kids="$(children "$pid")" || { say "✗ 查不了 $pid 的子进程"; return 1; }
  n=$(echo $kids | wc -w | tr -d ' ')
  [ "$n" -eq "$2" ] || { say "✗ 子进程有 $n 个，应为 $2"; return 1; }
  say "观察 ${STABLE_SECONDS} 秒…"
  end=$((SECONDS + STABLE_SECONDS))
  while :; do
    state2="$(pm2_check "$1" 2>&1)" && [ "$state2" = "$state" ] \
      || { say "✗ PM2 进程有变化：$state -> ${state2#\[切换\] }"; return 1; }
    http_check 10 || { [ $? -eq 4 ] && say "✗ 观察期内接口没有响应"; return 1; }
    # 接口查完再看子进程：查接口的这段时间里工作进程被换掉也能发现
    kids2="$(children "$pid")" && [ "$kids2" = "$kids" ] \
      || { say "✗ 进程或子进程有变化：${kids:-无} -> ${kids2:-无}"; return 1; }
    [ $SECONDS -lt $end ] || break
    sleep 5
  done
  state2="$(pm2_check "$1" 2>&1)" && [ "$state2" = "$state" ] \
    || { say "✗ PM2 进程有变化：$state -> ${state2#\[切换\] }"; return 1; }
  say "验收通过：${state}，子进程 ${kids:-无}"
  return 0
}

STATE_FILES="ready no_rollback state.sh env.json baseline.json jlist.json switch.log"
clean_state() {  # 删恢复信息目录：只删本脚本建的（有归属标记、只有认得的文件），归属标记最后删
  local f name
  path_state "$STATE_DIR"; case $? in
    9) return 0 ;;
    0) ;;
    *) say "✗ 查不了 ${STATE_DIR}（读盘出错之类），不动它"; return 1 ;;
  esac
  [ -d "$STATE_DIR" ] && [ ! -L "$STATE_DIR" ] || { say "✗ ${STATE_DIR} 不是目录（或是软链接），不动它"; return 1; }
  [ "$(cat "$STATE_DIR/.owner" 2>/dev/null)" = "$OWNER_MARK" ] \
    || { say "✗ ${STATE_DIR} 不是本脚本建的，不删"; return 1; }
  for f in "$STATE_DIR"/* "$STATE_DIR"/.[!.]* "$STATE_DIR"/..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue  # 没匹配上的通配符原样留下，跳过；悬空的软链接也算
    name="${f##*/}"
    case "$name" in
      ready|no_rollback|state.sh|env.json|baseline.json|jlist.json|switch.log|.owner) ;;
      *) say "✗ ${STATE_DIR} 里有不认得的 ${name}，没删"; return 1 ;;
    esac
  done
  LOG=/dev/null  # 日志也要删：之后的提示不再写它（不然又建出一个）
  for name in $STATE_FILES; do
    rm -f "$STATE_DIR/$name" || { say "✗ 删不掉 ${STATE_DIR}/${name}（里面可能有密钥），处理后运行 $0 done"; return 1; }
  done
  rm -f "$STATE_DIR/.owner" && rmdir "$STATE_DIR" \
    || { say "✗ 删不掉 ${STATE_DIR}，手工处理"; return 1; }
}

recreate() {  # 删掉 PM2 里的 ${NAME}、确认记录没了、等端口空出来，再用 bash -c "$2" 和保存的环境变量重建。
  # 哪步没成（偶发失败）就从删除重来，最多三次；pm2 start 报错但进程其实建好了，就不删它、接着验收
  local attempt jl rc
  for attempt in 1 2 3; do
    [ $attempt -eq 1 ] || say "删除或启动没成功，再来一次（第 $attempt 次）"
    pm2 delete "$NAME" >/dev/null 2>&1
    pm2_absent || continue
    wait_port_free || continue
    helper start "$PM2_BIN" "$NAME" "$OLD_EXEC" "$OLD_CWD" "$STATE_DIR/env.json" -- "$@" && return 0
    # 进程可能其实建好了：查不清就不再删了重来（交给失败处理：有旧命令就退回，没有就保持现状）
    jl="$(pm2 jlist 2>/dev/null)" || { say "pm2 start 报错，PM2 也查不了，不再重来"; return 1; }
    pm2_same "$2" "$jl"; rc=$?
    [ $rc -eq 0 ] && { say "pm2 start 报错，但进程已经建好了，接着验收"; return 0; }
    [ $rc -eq 9 ] || { say "pm2 start 报错，PM2 的状态查不清，不再重来"; return 1; }
  done
  return 1
}

restore_old() {
  trap '' INT TERM  # 先忽略信号再改阶段（恢复期间不理会 Ctrl-C / kill；python、curl 等继承，pm2 另放在新会话里）
  PHASE=restoring
  say "用旧命令重建…"
  recreate "${OLD_ARGS[@]}" || return 1
  verify "${OLD_ARGS[1]}" "$OLD_WORKERS"  # 验收不过不重来
}

fail() {
  trap '' INT TERM  # 进来就不再理会信号（免得再进一次 fail）
  PHASE=restoring
  say "✗ $1"
  if [ -n "$NO_ROLLBACK" ]; then
    say "✗ 没有可退的旧命令，不自动恢复，PM2 里的进程保持现在的样子（pm2 list、pm2 logs $NAME 查看）。"
    say "  恢复信息留在 ${STATE_DIR}（env.json 是切换前的环境变量，内含密钥），先别运行 done。"
    pm2_same "$NEW_CMD"; rc=$?
    if [ $rc -eq 0 ]; then
      say "  PM2 里的 $NAME 已经是新命令、环境变量和切换前一样：排除故障后 pm2 restart ${NAME}，确认正常再 pm2 save、$0 done"
    else
      if [ $rc -eq 9 ]; then
        say "  PM2 里的 $NAME 不在、或者命令和环境变量不是预期的。"
      else
        say "  PM2 现在查不清。等 pm2 list 能用了先核对 ${NAME}：已经是新命令、环境变量也对，就排除故障后 pm2 restart ${NAME}，"
        say "  确认正常再 pm2 save、$0 done。不在或者不对的话："
      fi
      say "  排除故障、确认 PM2 里没有 $NAME（有就 pm2 delete）之后，用保存的环境变量重建（密钥不经过命令行）："
      say "    $(printf 'PM2_HOME=%q python3 %q start %q %q %q %q %q -- -c %q' "$PM2_HOME" "$HELPER" "$PM2_BIN" \
        "$NAME" "$OLD_EXEC" "$OLD_CWD" "$STATE_DIR/env.json" "$NEW_CMD")"
      say "  再看 pm2 list、${BASE}/api/stats，正常了 pm2 save、$0 done"
    fi
    exit 2
  fi
  if restore_old; then
    say "已恢复旧命令，验收通过。PM2 保存的配置没有改动。"
    clean_state || say "（服务已恢复；恢复信息没删干净，处理后运行 $0 done）"
    exit 1
  fi
  say "✗ 旧命令也没有恢复成功。旧命令、环境变量（内含密钥）和日志在 ${STATE_DIR}，查明原因后运行 $0 restore"
  exit 2
}

on_signal() {
  case "$PHASE" in
    prep) trap '' INT TERM; say "✗ 被中断，还没动进程"; clean_state; exit 3 ;;  # 清理时不再理会信号（免得重入）
    switching) fail "被中断" ;;
    switched) exit 0 ;;
    *) ;;  # 恢复中：做完再说
  esac
}

# ---- done / restore ----
if [ "$MODE" = done ]; then
  path_state "$STATE_DIR"; case $? in
    9) echo "[切换] 没有恢复信息，不用清理"; exit 0 ;;
    0) ;;
    *) echo "查不了 ${STATE_DIR}（读盘出错之类），没有清理" >&2; exit 3 ;;
  esac
  clean_state || exit 3
  echo "[切换] 已删除恢复信息 $STATE_DIR"
  exit 0
fi
if [ "$MODE" = restore ]; then
  path_state "$STATE_DIR/ready" && [ -f "$STATE_DIR/ready" ] && [ ! -L "$STATE_DIR/ready" ] \
    || { echo "没有可用的恢复信息（$STATE_DIR/ready 不在、不是普通文件或者查不了）" >&2; exit 3; }
  # 应急切换（no_rollback，或者没有基线）退回旧命令没有用；恢复信息查不清也不动
  out="$(helper rollbackable "$STATE_DIR" 2>&1)"; rc=$?
  if [ $rc -eq 9 ]; then
    echo "${out#\[切换\] ✗ }：restore 退回它没有用，没有动进程。现在的进程确认正常后 pm2 save，再运行 $0 done" >&2
    exit 3
  elif [ $rc -ne 0 ]; then
    echo "${out#\[切换\] ✗ }（没有动进程）" >&2
    exit 3
  fi
  # 删当前进程之前：恢复信息完整、旧命令现在还能启动
  out="$(helper runnable "$STATE_DIR" "$PM2_BIN" 2>&1)" || { echo "${out#\[切换\] }（没有动进程）" >&2; exit 3; }
  LOG="$STATE_DIR/switch.log"
  # 进程名、端口、PM2 目录都用切换时保存的（刚查过，这里再读不了就不动进程）
  . "$STATE_DIR/state.sh" && [ -n "${SAVED_PM2_HOME:-}" ] && [ -n "${OLD_ARGS[1]:-}" ] \
    || { echo "读不了 $STATE_DIR/state.sh（没有动进程）" >&2; exit 3; }
  export PM2_HOME="$SAVED_PM2_HOME"
  pm2 ping >/dev/null 2>&1 || { echo "PM2 守护进程连不上（${PM2_HOME}）" >&2; exit 3; }
  if restore_old; then
    say "✓ 已恢复切换前的启动命令。确认无误后 pm2 save"
    clean_state || say "（服务已恢复；恢复信息没删干净，处理后运行 $0 done）"
    exit 0
  fi
  say "✗ 恢复没有成功，恢复信息保留在 $STATE_DIR"
  exit 2
fi

# ---- 切换 ----
path_state "$STATE_DIR/ready"; rc=$?
if [ $rc -eq 0 ]; then
  if helper rollbackable "$STATE_DIR" >/dev/null 2>&1; then
    echo "$STATE_DIR 里有上次切换的恢复信息：先确认后运行 $0 done，或者用 $0 restore 退回" >&2
  else
    echo "$STATE_DIR 里有上次切换的恢复信息（应急切换没有可退的旧命令，或者查不清）：现在的进程确认正常、pm2 save 之后运行 $0 done" >&2
  fi
  exit 3
elif [ $rc -ne 9 ]; then
  echo "查不了 $STATE_DIR/ready（读盘出错之类），什么都没改" >&2
  exit 3
fi
if [ -e "$STATE_DIR" ]; then  # ready 确定不在：上次准备到一半就停了，还没动进程
  clean_state 2>/dev/null || { echo "$STATE_DIR 已经存在、又不是本脚本留下的，换个 LEARN_BACKEND_SWITCH_STATE" >&2; exit 3; }
fi
mkdir "$STATE_DIR" && echo "$OWNER_MARK" > "$STATE_DIR/.owner" || { echo "建不了 $STATE_DIR" >&2; exit 3; }
LOG="$STATE_DIR/switch.log"
trap on_signal INT TERM
precheck_fail() { trap '' INT TERM; say "✗ $1（什么都没改）"; clean_state; exit 3; }

[ -f "$NEW_BIN" ] && [ -x "$NEW_BIN" ] || precheck_fail "找不到 $NEW_BIN"
# 新命令也得是认得的写法：不然这次切过去，下次就没法再用本脚本切换
helper knowncmd "$NEW_CMD" "$NEW_WORKERS" 2>/dev/null || precheck_fail "新命令不是认得的写法（虚拟环境路径里有空格之类）：$NEW_CMD"
[ -f "$APP_DIR/app_phase.py" ] || precheck_fail "$APP_DIR 里没有 app_phase.py"
if [ "$MODE" = gunicorn ]; then
  [ -f "$APP_DIR/gunicorn.conf.py" ] || precheck_fail "$APP_DIR 里没有 gunicorn.conf.py"
fi

pm2 jlist > "$STATE_DIR/jlist.json" 2>/dev/null || precheck_fail "pm2 jlist 失败"
out="$(helper capture "$NAME" "$STATE_DIR/jlist.json" "$APP_DIR" "$STATE_DIR" "$BASE" ${UNHEALTHY:+unhealthy} 2>&1)"; rc=$?
rm -f "$STATE_DIR/jlist.json"
[ $rc -eq 0 ] || precheck_fail "${out#\[切换\] ✗ }"
say "$out"
. "$STATE_DIR/state.sh" && [ -n "${OLD_EXEC:-}" ] && [ -n "${OLD_ARGS[1]:-}" ] || precheck_fail "读不了刚写的 $STATE_DIR/state.sh"
say "旧命令：${OLD_ARGS[1]}"
[ "${OLD_ARGS[1]}" != "$NEW_CMD" ] || precheck_fail "现在就是这个启动命令"
pm2 ping >/dev/null 2>&1 || precheck_fail "PM2 守护进程连不上（${PM2_HOME}）"
out="$(helper baseline "$BASE" "$STATE_DIR/baseline.json" 2>&1)"; rc=$?
if [ $rc -eq 0 ]; then
  say "$out"
elif { [ $rc -eq 6 ] || [ $rc -eq 4 ]; } && [ -n "$UNHEALTHY" ]; then  # 只有「接口不对 / 没响应」才降级
  say "旧进程验收没过（${out#\[切换\] }）；ALLOW_UNHEALTHY：没有基线，新进程只做固定的验收"
  echo '{}' > "$STATE_DIR/baseline.json" || precheck_fail "写不了 $STATE_DIR/baseline.json"
  NO_ROLLBACK="旧进程验收不过"  # 旧进程本来就坏了：新进程不行也不退回它
elif [ $rc -ne 6 ] && [ $rc -ne 4 ]; then
  precheck_fail "验收程序出错（退出码 ${rc}）：${out#\[切换\] ✗ }"
else
  precheck_fail "旧进程验收没过：${out#\[切换\] }。它本来就坏了、要应急切换的话加 ALLOW_UNHEALTHY=1"
fi
# 删旧进程之前：恢复信息写全了、读得回来，旧命令也能再启动（不然失败时恢复不了）。
# 没有可退的时候只查恢复信息和 bash、pm2 这些新命令也要用的
if [ -n "$NO_ROLLBACK" ]; then
  out="$(helper runnable "$STATE_DIR" "$PM2_BIN" env-only 2>&1)" || precheck_fail "${out#\[切换\] ✗ }"
else
  out="$(helper runnable "$STATE_DIR" "$PM2_BIN" 2>&1)"; rc=$?
  if [ $rc -eq 7 ] && [ -n "$UNHEALTHY" ]; then  # 旧命令自己的程序、入口文件没了（不是偶发的出错）
    NO_ROLLBACK="旧命令的程序或入口文件没了"
    say "注意：${out#\[切换\] ✗ }"
  elif [ $rc -ne 0 ]; then
    precheck_fail "${out#\[切换\] ✗ }"
  fi
fi
[ -z "$NO_ROLLBACK" ] || say "ALLOW_UNHEALTHY：没有可退的旧命令，切换期间不理会 Ctrl-C / kill，新命令验收不过也不自动恢复"
# 新进程实际拿到的是旧进程的环境变量：用它们跑一下新程序
out="$(helper newprog "$STATE_DIR" "$NEW_BIN" 2>&1)" || precheck_fail "${out#\[切换\] ✗ }"
# 「没有可退的」也记进恢复信息：之后的 restore 不会去退回坏的旧命令
if [ -n "$NO_ROLLBACK" ]; then
  echo "$NO_ROLLBACK" > "$STATE_DIR/no_rollback" && [ -s "$STATE_DIR/no_rollback" ] \
    || precheck_fail "写不了 $STATE_DIR/no_rollback"
fi
: > "$STATE_DIR/ready" && [ -f "$STATE_DIR/ready" ] || precheck_fail "写不了 $STATE_DIR/ready"

[ -z "$NO_ROLLBACK" ] || trap '' INT TERM  # 没有可退的：打断了也只会更糟，做完为止（先忽略信号再改阶段）
PHASE=switching
say "删除旧进程，用新命令重建：$NEW_CMD"
recreate -c "$NEW_CMD" || fail "删除旧进程或启动新进程没成功"
verify "$NEW_CMD" "$NEW_WORKERS" || fail "新进程验收没通过"

PHASE=switched
say "✓ 已切换到 ${MODE}。切换前的命令和环境变量（内含密钥）保留在 ${STATE_DIR}："
say "  外网冒烟、普通 pm2 restart $NAME 都通过后，pm2 save，再运行 $0 done"
if [ -n "$NO_ROLLBACK" ]; then
  say "  （切换前的进程本来就坏了或程序已经没了，restore 退回它没有用）"
else
  say "  要退回切换前的启动方式：$0 restore"
fi
exit 0
