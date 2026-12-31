# Zici（字词）— 项目指令 (Claude Code Custom Instructions)

## 项目概述

2026-12-29 起对外的名字是 **Zici**（字词，zìcí），完整写法 `Zici: Learn Chinese Words`，以前叫 Word Learning；GitHub 仓库叫 `kzw-ai/zici-learn-chinese`。本机和服务器上的文件夹、PM2 进程、网址、App 包名、本机存储的键都保持原来的名字，不要跟着改。

这是一个面向中文作为外语 (CFL) 学习者的**自适应词汇学习系统**，源自北京大学硕士论文研究。
前端使用 Next.js + React + TypeScript + Tailwind CSS，后端使用 Python Flask，通过 Nginx 反向代理对外暴露。

## 运行架构

### ⚠️ 重要：所有服务通过 PM2 管理，不要手动启动 python3 或 node 进程！

| 服务 | PM2 名称 | 端口 | 启动命令 | 说明 |
|------|----------|------|----------|------|
| 前端 | `learn-frontend` | 3002 (内部) | `npm start -- -p 3002` | Next.js 生产模式 |
| 后端 | `learn-backend` | 5004 | `exec /home/coder/venvs/learn-backend/bin/gunicorn -c gunicorn.conf.py app_phase:app` | Flask API 服务，gunicorn 单进程 8 线程（Python 3.12 虚拟环境，见下） |

### 后端的 Python 与 gunicorn
- 后端用 `/home/coder/venvs/learn-backend` 里的 Python 3.12（uv 装的，不碰系统自带的 3.9）。依赖变了要装进这个环境：
  `/root/.local/bin/uv pip install --python /home/coder/venvs/learn-backend/bin/python -r requirements.txt`
- 由 gunicorn 跑（2026-12-19 起，此前是 Flask 自带的开发服务器）。参数都在 `gunicorn.conf.py`，改了只需 `pm2 restart learn-backend`。
  **只能一个工作进程**：登录注册限流和几处缓存在进程内存里，多进程会各数各的；并发靠线程（`threads`）。
- 访问日志（每个请求一行，含状态码）在 `pm2 logs` 的 out 日志里，gunicorn 自己的启停信息在 error 日志里。
- 线上进程环境里有 `SECRET_KEY`（和 PM2 里保存的配置一起）。换启动方式只能 `pm2 delete` 再 `pm2 start`，
  新进程只带执行命令那个 shell 的环境变量，所以**用脚本重建，不要手敲**：
  ```bash
  cd "/home/coder/word learning system"
  scripts/pm2_switch_backend.sh gunicorn   # 换成 gunicorn；换成 Flask 自带服务器：scripts/pm2_switch_backend.sh flask
  # 外网冒烟、普通 pm2 restart learn-backend 都通过后：
  pm2 save && scripts/pm2_switch_backend.sh done
  # 在 done 之前要退回切换前的启动方式（新进程挂了也行），退回后同样要 pm2 save（应急切换没有可退的，restore 会拒绝）：
  scripts/pm2_switch_backend.sh restore
  ```
  - 脚本把旧进程的启动命令和环境变量（原样，不混进当前 shell 的，不打印值）存进 `~/.learn-backend-switch`
    （只有 root 能读，`env.json` 里有密钥），用它们重建新进程；删除前对旧进程验收一遍、记下基线。
    旧进程要是 `bash -c` 直接运行 python 或 gunicorn（命令里不改环境变量、不换目录），否则不处理。
  - 新进程验收：两个引擎启用、词数和词库内容不变、出题正常、PM2 里的命令和环境变量对、没重启过、gunicorn 正好一个工作进程，
    再观察 20 秒。不过、或者被 Ctrl-C / kill 打断，就自动用旧命令重建（恢复期间不理会 Ctrl-C / kill）。
  - 它**不执行 `pm2 save`**。退出码 0 成功；1 失败但已恢复旧命令；2 失败且没恢复成功（排除故障后运行 `restore`；应急切换没有可退的时候按日志提示处理）；
    3 动手前的检查没过，什么都没改。同一时间只能跑一个（锁 `~/.learn-backend-switch.lock`）；
    上次切换还没 `done` / `restore` 时不会开始新的切换。
  - 当前进程已经坏了（`done` 之后 gunicorn 起不来之类）要应急换回：`ALLOW_UNHEALTHY=1 scripts/pm2_switch_backend.sh flask`
    （PM2 里还得有这个进程的记录，errored / stopped 都行，被 `pm2 delete` 掉了就不行）。旧进程验收不过（本来就坏了）
    或者旧命令的程序已经没了（虚拟环境重建过之类）时没有可退的：切换期间不理会 Ctrl-C / kill，新命令验收不过就让它
    保持原样、退出码 2，不要急着 `done`，按日志里的提示处理（通常是排除故障后 `pm2 restart learn-backend`）。
    旧进程验收不过时也没有基线可比，新进程只做固定的验收。
  - 在服务器上用 `setsid nohup` 跑，SSH 断了也不影响，退出码记进日志，看到 `EXIT=0` 才往下做：
    `(umask 077; setsid nohup bash -c 'scripts/pm2_switch_backend.sh gunicorn; echo "EXIT=$?"' > ~/switch-$(date +%m%d%H%M%S).log 2>&1 < /dev/null &)`
- `pm2 restart` 会截断正在处理的请求（PM2 默认发 SIGINT，gunicorn 立即退出，以前的 Flask 自带服务器也一样），避开有人在学的时段。

### 常用操作
```bash
# 查看服务状态
pm2 list

# 重启前端（改代码后需要先 npm run build）
cd "/home/coder/word learning system" && npm run build && pm2 restart learn-frontend

# 重启后端
pm2 restart learn-backend

# 查看日志
pm2 logs learn-frontend --lines 50
pm2 logs learn-backend --lines 50
```

### Nginx 反向代理配置
- 配置文件：`/etc/nginx/conf.d/learn.conf`
- 域名：`learnchinese.kzwbelieve.top`（支持 HTTPS）
- `/api/` → 转发至 Flask 后端 (5004)
- `^/(words|word)(/|$)` → 转发至 Flask 后端 (5004)
- `/` → 其余请求转发至 Next.js 前端 (3002)

### 端口说明
- **3002**：Next.js 前端（PM2 管理）
- **5004**：Flask 后端（PM2 管理）
- **3000, 3001**：未使用，访问会 Connection Refused，这是**正常的**
- **80/443**：Nginx 对外端口

## 启动和构建时的警告

### ⚠️ `自适应引擎模块未找到，将使用简化版本`（线上出现就不正常）
线上跑的是完整的推荐引擎和间隔重复算法（`adaptive_engine.py`，依赖 numpy）。这条警告只在缺依赖的本地环境里算正常；
**线上出现就是出了问题**（虚拟环境缺包、导入失败），复习会退回固定间隔。部署、重建虚拟环境、换启动方式之后，
都要确认 `/api/stats` 返回的 `adaptiveEngine` 和 `spacedRepetition` 都是 `true`；
`learningSessionSchema`、`materialSchema` 也要是 `true`（为假说明启动时给旧库补列失败：前者开会话、交作答会出错，后者词条、出题会出错，看 `pm2 logs` 的报错排除后重启后端）。

### ⚠️ `Browserslist: browsers data is X months old`
这是 Next.js 构建时的兼容性数据提示，不影响构建结果。可忽略。

## 项目结构

```
word learning system/
├── pages/                          # Next.js 页面
│   ├── word-learning-entrance.tsx  # VKS 入口页（词汇知识量表选择）
│   ├── character-learning.tsx      # 字学习模块
│   ├── word-learning.tsx           # 词学习模块
│   ├── collocation-learning.tsx    # 搭配学习模块
│   ├── sentence-learning.tsx       # 例句学习模块
│   ├── exercise.tsx                # 练习/测验模块
│   ├── learning-dashboard.tsx      # 学习看板
│   ├── today-review.tsx            # 今日复习
│   └── settings.tsx                # 设置：等级、自动发音、账号、关于
├── src/
│   ├── context/                    # React Context (LearningContext, LearningSessionContext)
│   ├── hooks/                      # 自定义 hooks (useLearningNavigation)
│   └── lib/                        # 工具库 (apiClient.ts)
├── hooks/                          # 追踪 hooks (useTimeTracking)
├── components/                     # UI 组件 (AudioPlayer, Onboarding 等)
│   ├── app/                        # 全站公用的界面组件：页面外壳、顶栏、按钮、卡片、表单、图标
│   ├── exercise/                   # 练习页用的：题目、选项、作答区、结果面板、小结
│   └── learning/                   # 学习页用的：步骤条、笔顺动画、手写板等
├── app_phase.py                   # Flask 后端主入口
├── package.json                    # Node.js 依赖
└── CLAUDE.md                       # 本文件
```

## 开发规范

### 前端修改流程
1. 编辑 `pages/` 或 `components/` 下的文件
2. 运行 `npm run build` 构建生产包
3. 构建成功后运行 `pm2 restart learn-frontend`
4. **不要**运行 `npm run dev`，生产环境使用 `npm start`

### 后端修改流程
1. 编辑 `app_phase.py` 或相关 Python 文件
2. 运行 `pm2 restart learn-backend`

### 混合复习的应急开关
复习时几个词混着出题（`/api/review/.../round`，规则见 `docs/core/开发文档.md`）。线上出问题时不用发版、不用重启：
```bash
cd "/home/coder/word learning system"
touch data/review_rounds_off   # 马上退回逐词复习
rm data/review_rounds_off      # 恢复
```
新题的素材（短释义、不能同题的词）在 `data/review_questions.json`，改了以后跑 `python3 scripts/check_review_round.py <词库副本.db>` 核对。
一、二级的另有一份：不能同题的词、不考意思的词手写在 `data/beginner_questions.json`，改了同样跑上面这个脚本（库里要导入过一、二级，它两份都查）；
补部件和连词成句的题目清单是 `data/learning_materials/hsk12/词的题目.json`，由 `scripts/import_hsk12.py` 从素材生成，不提交（教材原句 2026-12-30 起已全部换掉），
改了素材就重新导入，看它最后列出的提醒，不要手改清单。服务器上没有这个文件时，启动日志里有 ❌，字形题全部变成手写。

### 用户身份（不要在生产环境放开）
- 身份只认两种凭证：登录 session token，或未登录访客的 `guest_id` cookie（前端首次访问自动生成，见 `src/lib/guestIdentity.ts`）
- **访客编号是凭证，不写进网址、会话编号和日志**：前端请求发出前把网址里的访客编号换成 `me`（`src/lib/selfPath.ts`），另带 `X-User-Id` 请求头给后端核对；
  日志里带用户编号、会话编号的地方套 `hide_guest_ids`，gunicorn 的访问日志由 `log_privacy.GunicornLogger` 换成摘要。旧版 App 仍用旧网址，nginx 自己的访问日志里会有
- 访客可以自己删数据（`POST /api/guest/delete`，设置页 → Delete my learning data）。新加存用户数据的表，要加进 `app_phase._delete_all_records`；
  给用户写库优先走 `db.session`（提交前会统一核对这个人没被删掉），自己开连接写的要在拿到写锁以后看一次 `is_deleted_user`
- 接口的响应一律 `Cache-Control: private, no-store`（`app_phase._never_cache_answers`）：访客的网址都一样，缓存会串人。要长缓存的（发音音频）自己写响应头
- 联系邮箱还是占位（`src/lib/contact.ts`）时 `npm run build` 会报错；只为测试构建的加 `PLACEHOLDER_CONTACT_OK=1`，**服务器上不要设**
- 隐私政策（`src/lib/privacyPolicy.ts`）、联系邮箱（`src/lib/contact.ts`）、素材许可（`src/lib/licenses/materials.json`）网页和 App 各有一份同样的文件，改了两边一起换
- 请求里的 `user_id`（URL / query / body）**不是**身份。只有设置环境变量 `ALLOW_USER_ID_PARAM=1` 时才被接受，用于本地开发切换测试用户（右下角 UserSwitcher）和 pytest
- **生产环境的 PM2 进程绝不能设置 `ALLOW_USER_ID_PARAM`**——设了就等于任何人在请求里填别人的 `user_id` 即可读写对方数据

### UI/UX 设计约定
- 网页和 App 用**同一套界面**（2026-12-25 起是新设计）：规范写在 `docs/core/界面检查记录.md`「设计规范」。先用 `components/app/`、`components/learning/` 里现成的组件，颜色用 `ios-*`，字号用 `text-title`、`text-body` 等几档，不要另写一份样式，不要写渐变、毛玻璃、emoji
- 白底页面，主角放在一块画板（`Panel`）里，高度跟内容走；大标题左对齐写在内容开头。灰底是看的，白底带边是点的（选项用 `OptionTile`）
- 「正在学的这个词」当主角时一律是深蓝画板（`Panel tone="brand"`）托着白色田字格（`WordTiles`），一屏最多一块深蓝
- **电脑和平板上整个应用装在一个手机大小的面板里**（`styles/globals.css` 的 `.app-shell`），里面的排版和手机一模一样。没有「电脑加宽版」，不要写 `desk:` 之类的断点；页面里不要写 `100dvh`、`100vw`、`env(safe-area-inset-*)`，用 `var(--app-h)`、`var(--safe-t)`、`var(--safe-b)`；弹层直接写在页面里，不要 `createPortal` 到 `body`（会盖满整个窗口）
- 四个主页面（学习、复习、进度、设置）底部有标签栏（`Screen` 的 `tab`）；学习、练习、自评、辨析是全屏任务，左上角一个 ✕
- 汉字：看字形、要写的（田字格、单字页、笔顺、手写对照）用楷体 `font-hanzi`，不加粗；认读的（标题里的词、词块、选项、句子、列表）用黑体 `font-zh`。汉字不染色，颜色只放在底、圈、勾叉上
- 英文和拼音用自带字体 WordSans（`font-sans`，由 `scripts/build_ui_font.py` 生成），不要换回系统字体：拼音声调在各平台上要一样清楚
- 蓝色只有两个意思：能点的操作，和正在学的这个词（深蓝画板，或浅蓝底加蓝圈，和日历上的复习日同一个样子）
- 正文 17px，说明 15px，再小的只给标签栏、星期、快捷键、步骤名；能点的至少 44px，主按钮高 54px，文字句首大写（Continue，不写 CONTINUE）

### 不要做的事情
- ❌ 不要手动运行 `python3 app_phase.py` 或 `node` 启动服务
- ❌ 不要修改 `/etc/nginx/` 配置（除非明确被要求）
- ❌ 不要在 3001 端口寻找服务或尝试启动服务
- ❌ 不要安装全局系统包
