# 测试说明

## 📋 测试套件

| 文件 | 类型 | 测试内容 | 是否需要启动服务 |
|------|------|----------|------------------|
| `test_adaptive_engine.py` | pytest 单元测试 | 改良 SM-2 间隔计算、质量因子、ease factor、模块推荐规则、到期复习优先级 | 否（临时数据库） |
| `test_api.py` | pytest 集成测试 | 核心 API、易混淆词、会话追踪、自适应推荐、混合复习、认证流程、用户数据隔离 | 否（Flask test client + 临时数据库） |
| `test_review_round.py` | pytest 单元测试 | 混合复习两种新题（听音选词、看词选意思）的选项规则，`data/review_questions.json` 的格式；一、二级的四种新题轮着来、干扰项不拿级别更高的词 | 否 |
| `test_level_sides.py` | pytest 集成测试 | 库里有了一、二级的词以后：后端启动两次不改它们，三、四级学习者看到的和没导入时一样 | 否（临时数据库，每份库另开一个进程） |
| `test_check_review_round.py` | pytest 单元测试 | 核对脚本 `scripts/check_review_round.py`：有没有一、二级的词都能跑，每条规则真的挡得住 | 否 |
| `unit/*.test.js` | Node 单元测试（`npm run test:unit`，持续集成里也跑） | 不用浏览器的前端逻辑：访客编号不进网址、访客删数据、许可页和来源一致、例句拼音拆到每个字上、界面字体文件齐全、释义拆成一条一条的、混合复习一轮的选词出题顺序和补交、一、二级的补部件和连词成句、辨析的例句和题干怎么标拼音、手写写成形近的另一个字、五级的打整词怎么判和混合复习里的两种新题 | 否 |
| `e2e/smoke.test.js` | E2E 冒烟测试 | 所有给学习者看的页面的渲染与运行时错误、正式构建里 4 个开发页打不开（404）、老用户回访水合、首页主按钮、标签栏、设置页入口与学习链路的页面跳转，`pages/` 里的页面都列进了测试 | **是**（前端 :3000 + 后端 :5004） |
| `test_time_tracking.js` | 手动脚本 | 时间追踪 API 手动验证 | 是（后端 :5004） |
| `web/learning_position.py` | 网页浏览器回归 | 多设备学习位置：保存的来源和先后判定、失败补传、第一次读取晚到、注册并号后不写回旧位置、后台补记（17 组场景，约 3 分钟） | **是**（前端 :3100 + 后端 :5004） |
| `web/learning_flow.py` | 网页浏览器回归 | 学习流程：字页不退回自评页、学习会话没建成时重建（含离开页面以后才失败）、Continue 连点、弱网下作答不逐条重试、收尾跨午夜不记成今天已复习、页面代码加载卡住时不重复记自评、离开途中不提交自评、收尾后不能再作答、整页跳转卡住时能恢复、被掐掉的结束会话和事件会补发、没有搭配的词跳过搭配页（98 项，约 18 分钟） | **是**（前端 :3100 + 后端 :5004） |
| `web/identity.py` | 网页浏览器回归 | 登录与身份：页面开着时登录失效马上提示、迟到的登录响应作废、浏览器禁用站点数据时提示访客进度保不住、登录着打开的注册页不并访客、作废不成的迟到登录下次接着作废、浏览器拒绝 cookie 时不动原来的登录，设置页退出失败时保住账号、别的标签页换号后退出的是新账号（33 项，约 5 分钟） | **是**（前端 :3100 + 后端 :5004） |
| `web/delete_data.py` | 网页浏览器回归 | 没注册的人删掉自己的学习数据、删账号：断网和服务器出错时什么都不动、焦点还在按钮上，删好以后焦点和标签页标题跟着换、服务器和本机都没有了、别的标签页有提示，返回时看不到上一个访客的数据（16 项，约 1 分钟） | **是**（前端 :3100 + 后端 :5004） |
| `web/pages.py` | 网页浏览器回归 | 各页面：首页、今日复习、看板放久和过夜后重取，辨析页离开前提醒和题目更新后重新加载，同屏只响一个发音，没有学习词时的提示，自评页换地址参数、结束后记的事件，例句和搭配的拼音行、自动发音、页面开着过了到期时间、放大字号时的引导、学到一半接着学、换等级后换成学新词（137 项，约 2 分钟） | **是**（前端 :3100 + 后端 :5004） |
| `web/desktop.py` | 网页浏览器回归 | 电脑和各种尺寸：键盘答题和翻页、答题反馈、填字默认打字、做完一个词的小结页、辨析页翻页、断网提示、连点两下不跳过反馈、也不跳过下一页、各尺寸没有横向滚动、主按钮和 App 在同一处、标签页标题、折行、加载中能返回、连点不误删账号（148 项，约 4 分钟） | **是**（前端 :3100 + 后端 :5004） |
| `web/review_round.py` | 网页浏览器回归 | 混合复习：4 个词一轮从头做到小结（错题重考、两种新题）、只有 1 个词、刷新和离开后接着做、断网补交、听音题的几种意外、两个标签页、两轮并存、别的设备上做过了、接口没有了或关掉后退回逐词、点单个词、只用键盘、五种尺寸、选错的词义和小结内容、注册（含没连上、有作答没交上时）、有没交上的作答时退出和换账号、两个标签页时退出、题目更新后补交、两台设备短时间切换、一直开着过夜、选错以后说不方便听（136 项，约 12 分钟） | **是**（前端 :3100 + 后端 :5004） |
| `web/upper.py` | 网页浏览器回归 | 五级：选等级的每一处、四级学完带去五级、学习页的用法说明、第一次练习到第三次复习从头走完、打整词（也说得通的词、只有拼音、第一个字、照着再打、末尾重考）、上次打错的先给提示、输入法组字时按回车、只用键盘、断网和刷新、一到四级不受影响（70 项，约 1 分钟） | **是**（前端 :3100 + 后端 :5004，库里要有五级的词） |
| `web/beginner.py` | 网页浏览器回归 | 一、二级词：每个词从自评走到小结（该有的步骤、字的讲解、带出的词）、单字词的汉字页能返回和接着学、部件的黑笔画和各种宽度不出框、选等级；新访客先说自己会多少中文、默认学一级（断网、网慢、没存完就关、两个标签页、注册和登录（网慢时也对）、老用户不动）、声调入门、量词、变调、两个三声连读的小字、例句页滚到底不自己往回退、学过的字收成一行、叠字词只放一块、学完一级的首页，304 项，约 12 分钟（默认走 10 个有代表性的词，`WALK_WORDS=all` 走全部；数据库副本里要先用 `scripts/import_hsk12.py` 导入，带上 `--parts` 和 `--extras`） | **是**（前端 :3100 + 后端 :5004） |
| `web/beginner_practice.py` | 网页浏览器回归 | 一、二级的练习和复习：十个词从自评做到小结，有对有错，过几天一轮一轮复习，听音、看词选意思、补部件、连词成句都轮得到；中途离开、断网、笔画数据取不到、连点、只用键盘、五种尺寸；学完一级去下一级；几个词性的词面板上不写错意思；辨析列表只列自己这一级的，小屏横屏上答完选项露得全，例句、常见错误、题干都标拼音，答题前后句子不动、选项不被盖住；三、四级不出新题（约 25 分钟；要先导入，同上） | **是**（前端 :3100 + 后端 :5004） |
| `web/practice_edges.py` | 网页浏览器回归 | 练习和复习里不常走到、走到了会卡住或误导人的情况：标签页标题不露答案、改手写只管这一道、笔画晚到和取不到、收尾时说听不了、排词块时切到后台、读屏器念的句子、焦点、连点、说过听不了以后不再出听音题、录音不多播一遍、词条取不到、听音题选错写拼音，部件块在窄屏上不出框（62 项，约 4 分钟；要先导入，同上） | **是**（前端 :3100 + 后端 :5004） |
| `web/beginner_writing.py` | 网页浏览器回归 | 一、二级练习和复习里给初学者的帮助：答题前的整句英文、第一次练习照着描、「Show me」、写成同音字、形近字说是哪个、打了拼音可以改手写；连词成句的拼音、空位、只标红位置不对的；专名大写；三、四级没有这些；六种尺寸（108 项，约 7 分钟；要先导入，同上） | **是**（前端 :3100 + 后端 :5004） |
| `web/beginner_layout.py` | 网页浏览器回归 | 一、二级排得对不对：例句按小句断行（三、四级也查）、连词成句答完看得见排好的几行、小结里同一个词合成一行、释义的补充另起一行、写字题揭晓时句子不跳、灰影均匀、只剩字形的部件不画、词页的图（52 项，约 2 分钟；要先导入，同上） | **是**（前端 :3100 + 后端 :5004） |
| `mobile/run_all.sh` | 手机兼容性测试 | iOS 模拟器 Safari（小屏、大屏）+ 安卓 Chrome 同时用真实触摸走一遍学新词，发布前必做；用法见 `docs/core/测试文档.md`「手机兼容性测试」 | **是**（前端 :3100 + 后端 :5004 + 模拟器） |

---

## 🚀 运行测试

### Python 测试（推荐日常使用，无需启动任何服务）

```bash
# 全部
npm test            # 等价于 python3 -m pytest tests -q

# 单独跑某个套件
python3 -m pytest tests/test_adaptive_engine.py -v
python3 -m pytest tests/test_api.py -v
```

测试通过 `WORDS_DB_PATH` 环境变量把数据库指向临时文件，**不会碰真实的
`words_extended.db`**。首次运行需要安装 pytest：`pip3 install pytest --user`。

### E2E 冒烟测试（改动 UI 后运行）

```bash
# 1. 启动后端
python3 app_phase.py

# 2. 构建并启动前端（另一个终端）
npm run build && npm start

# 3. 运行 E2E（第三个终端）
npm run test:e2e
```

环境变量：
- `BASE_URL` — 前端地址，默认 `http://localhost:3000`
- `CHROME_PATH` — Chrome 路径，默认 macOS 系统 Chrome

E2E 测试会捕获每个页面的 JS 异常、console 错误和失败请求，任何一项
非预期错误都会导致退出码非 0。

### 网页浏览器回归（改学习位置的保存、读取、身份切换后运行）

用 Python 的 playwright 驱动系统 Chrome（无头），在浏览器里拦截、扣住、改写请求，造出慢到、失败、401、
另一台设备先写、另一个标签页换身份、页面切到后台这些情况。需要 `pip3 install playwright --user`（用系统 Chrome，不用下载浏览器）。

```bash
# 1. 后端：用数据库副本；关掉注册登录限流（一次要注册好几个账号）。不要连生产库，不要设 ALLOW_USER_ID_PARAM
sqlite3 words_extended.db ".backup /tmp/webtests.db"
WORDS_DB_PATH=/tmp/webtests.db DISABLE_AUTH_RATE_LIMIT=1 \
  python3 -c "import app_phase; app_phase.app.run(host='127.0.0.1', port=5004, use_reloader=False)"

# 2. 前端：一定要 build 完再 start（另一个终端）
# 联系邮箱还是占位时要加 PLACEHOLDER_CONTACT_OK=1，不然不让构建（见 scripts/check_contact.js）
PLACEHOLDER_CONTACT_OK=1 npm run build && npx next start -H 127.0.0.1 -p 3100

# 3. 运行（第三个终端）
python3 tests/web/learning_position.py              # 全部场景，最后一行应为 78/78 passed，退出码 0
python3 tests/web/learning_position.py --list       # 列出场景
python3 tests/web/learning_position.py signup 401   # 只跑名字里含 signup 或 401 的场景
python3 tests/web/learning_flow.py                  # 学习流程，最后一行应为 98/98 passed
python3 tests/web/learning_flow.py T2b T5b          # 只跑这几项（编号见文件开头）
python3 tests/web/identity.py                       # 登录与身份，最后一行应为 33/33 passed
python3 tests/web/delete_data.py                    # 删掉学习数据、删账号，最后一行应为 16/16 passed
python3 tests/web/pages.py                          # 各页面，最后一行应为 137/137 passed（--list 列出场景，可只跑名字里含某个词的）
python3 tests/web/desktop.py                        # 电脑和各种尺寸，最后一行应为 148/148 passed（同样可只跑一部分）
python3 tests/web/beginner.py                       # 一、二级词，最后一行应为 314/314 passed（先导入素材；--list 列出场景，可只跑一部分）
python3 tests/web/beginner_practice.py              # 一、二级的练习和复习，最后一行应为 166/166 passed（先导入素材；同样可只跑一部分，SHOTS=<目录> 时每一步截图）
python3 tests/web/practice_edges.py                 # 练习和复习里的意外情况，最后一行应为 62/62 passed（先导入素材；同样可只跑一部分）
python3 tests/web/beginner_writing.py               # 写字题、连词成句给初学者的帮助，最后一行应为 108/108 passed（同上）
python3 tests/web/beginner_layout.py                # 一、二级的排版，最后一行应为 52/52 passed（同上）
python3 tests/web/review_round.py                   # 混合复习，最后一行应为 136/136 passed（同样可只跑一部分）
python3 tests/web/upper.py                          # 五级，最后一行应为 70/70 passed（先导入五级素材；同样可只跑一部分）
```

- `WEB_BASE` — 前端地址，默认 `http://127.0.0.1:3100`
- `learning_flow.py`、`pages.py`、`review_round.py`、`beginner.py`、`beginner_practice.py`、`practice_edges.py`、`beginner_writing.py`、`beginner_layout.py`、`upper.py` 还要直接读后端的数据库副本核对会话、作答和事件：`WEB_DB` 默认 `/tmp/webtests.db`（同上面启动后端的 `WORDS_DB_PATH`），后端地址 `WEB_API` 默认 `http://127.0.0.1:5004`
- 场景之间互不影响，可以分几组同时跑（例如 `learning_flow.py T1 T2` 和 `learning_flow.py T7 T8` 开两个终端），全套不用等那么久
- 每组场景用新的浏览器环境（新访客或新注册的账号），互不影响；一组出错会记一项失败，接着跑下一组
- 没说过自己会多少中文的新访客默认学一级。`guest_page`、`skip_intro` 会先在开头说明里答四级（多数场景用三、四级的词），要别的传 `level=1`，要「不答直接跳过」传 `level=None`
- 主次按钮不收半秒内的连点：点完一个按钮、同一处换上新按钮（或换了页）后接着点，脚本要先等 0.6 秒
- 公用函数（造访客、写本机位置、模拟另一台设备保存、记下保存请求）在 `web/helpers.py`，写别的浏览器回归可以直接用

---

## 📝 编写新测试

- 后端逻辑 → 加到 `test_adaptive_engine.py`（纯算法）或 `test_api.py`（API 行为）
- 新页面 → 把路由加进 `e2e/smoke.test.js` 顶部的 `ROUTES` 数组
- 学习旅程 → `e2e/journey.test.js`：第一次来（四级、三级各一遍，从首页走到看板）、练完带出易混淆词（练习、辨析、小测、看板），每步核对页面和词
- 新的页面跳转 → 加进 `CHAIN_PAGES`

API 测试使用 Flask test client，模板：

```python
def test_your_feature(client):
    data = client.get('/api/your-endpoint').get_json()
    assert data['success'] is True
```

注意：Flask test client 会在同一个 client 实例内保留登录 cookie。
断言"未登录应 401"的场景请使用 `anon_client` fixture。

---

## 🐛 曾由测试发现的真实 Bug（回归防线）

- `determine_review_module` 在题型统计字段为 NULL 时 TypeError（到期复习 API 500）
- 易混淆词 API 处理函数缺少 `**kwargs`，认证装饰器注入参数时 500
- 老用户带 localStorage 回访 `word-learning-entrance` 时的 React 水合错误

---

**最后更新**: 2026年12月26日
