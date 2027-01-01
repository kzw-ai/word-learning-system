# Zici 字词：学汉语词汇

[![English](https://img.shields.io/badge/README-English-blue)](./README.md)
[![CI](https://github.com/kzw-ai/zici-learn-chinese/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/kzw-ai/zici-learn-chinese/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

Zici（字词）是给外国学习者用的汉语词汇网站，收了 HSK 一到六级（2025 年版大纲）的 5,373 个词。一次学一个词：字怎么构成、词是什么意思、常和哪些词搭配、在句子里怎么用；然后做练习、动手写，快要忘的时候再复习。

**[打开就能学：learnchinese.kzwbelieve.top](https://learnchinese.kzwbelieve.top)**。免费（五、六级是抢先体验，目前也免费），手机、电脑都能用，不用注册。界面是英文的。

<a href="https://learnchinese.kzwbelieve.top"><img src="docs/screenshots/hero.png?v=8" alt="四个页面：「咖啡」两个字的部件讲解，「咖啡」的词页和配图，「顺利」的搭配题，写对了的手写题"></a>

- **一个词分五小步**：字、词、搭配、例句、练习。先自评认识到什么程度，从需要的那一步学起。
- **手写**：按笔画判分，手机上用手指写，电脑上可以用鼠标写。
- **因人而异**：先自评认识到什么程度，决定从哪一步学起；答得对不对、用了多久、改选了几次，决定这个词什么时候再出现。见[它怎样适应每个学习者](#它怎样适应每个学习者)。
- **容易弄混的词放在一起比**：例如「适合」和「合适」，讲清楚为什么会弄混。
- **都能听发音**：词、字、搭配、例句都有录音。

系统源自**北京大学**硕士论文《自适应对外汉语中级词汇学习系统研究与设计》，复习规则、选材办法和学习步骤都照论文来，见[研究基础](#研究基础)。

另有 iOS 和安卓的 App（React Native），在 [`feat/react-native`](https://github.com/kzw-ai/zici-learn-chinese/tree/feat/react-native/mobile) 分支的 `mobile/` 目录，还没有上架应用商店。

<details>
<summary><b>更多截图（12 张）</b></summary>

<table>
  <tr>
    <td align="center"><b>首页</b></td>
    <td align="center"><b>自评</b></td>
    <td align="center"><b>字</b></td>
    <td align="center"><b>词</b></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/01-homepage.png?v=9" width="200" alt="首页"></td>
    <td><img src="docs/screenshots/02-vks-entrance.png?v=8" width="200" alt="自评"></td>
    <td><img src="docs/screenshots/03-character-learning.png?v=8" width="200" alt="字"></td>
    <td><img src="docs/screenshots/04-word-learning.png?v=8" width="200" alt="词"></td>
  </tr>
  <tr>
    <td align="center"><b>搭配</b></td>
    <td align="center"><b>例句</b></td>
    <td align="center"><b>练习</b></td>
    <td align="center"><b>手写</b></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/04b-collocation-learning.png?v=8" width="200" alt="搭配"></td>
    <td><img src="docs/screenshots/04c-sentence-learning.png?v=8" width="200" alt="例句"></td>
    <td><img src="docs/screenshots/07-exercise.png?v=8" width="200" alt="练习"></td>
    <td><img src="docs/screenshots/09-handwriting.png?v=8" width="200" alt="手写"></td>
  </tr>
  <tr>
    <td align="center"><b>易混淆词辨析</b></td>
    <td align="center"><b>今日复习</b></td>
    <td align="center"><b>复习小结</b></td>
    <td align="center"><b>学习看板</b></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/08-confusable.png?v=8" width="200" alt="易混淆词辨析"></td>
    <td><img src="docs/screenshots/06-today-review.png?v=8" width="200" alt="今日复习"></td>
    <td><img src="docs/screenshots/10-review-summary.png?v=8" width="200" alt="复习小结"></td>
    <td><img src="docs/screenshots/05-dashboard.png?v=8" width="200" alt="学习看板"></td>
  </tr>
</table>

</details>

## 学什么

- 2025 年版大纲（HSK 3.0）一到六级的全部词：**一级 300 个**、**二级 197 个**、**三级 498 个**、**四级 994 个**、**五级 1,594 个**、**六级 1,790 个**。在首页选学哪一级，随时可以换。
- 一、二级的词还讲每个字由哪几部分组成、各起什么作用，列出它带出的别的词；其中 165 个配了图。
- 每个词配有字的讲解、搭配、例句和练习题。容易弄混的词成对收录（296 对，如「适合」和「合适」），单独做辨析练习。
- 词、字、搭配、例句都能听发音。发音是预先合成的普通话录音，取不到录音时用浏览器朗读。
- 词表、搭配、例句和练习题的干扰项按论文 5.3 节的流程批量制作。三、四级原有的词（2012 年版大纲）由作者逐批审核后上线；一、二、五、六级和按 2025 年版大纲补的三、四级词由大模型编写，再由另外的大模型交叉审核。流程见 [学习资料制作](./学习资料制作/README.md)。

## 怎么学

1. **VKS 自评**：学一个新词前，学习者按词汇知识量表（VKS）的五档自评，档位决定从哪一步学起，也决定之后复习几次：
   | 档位 | 自评 | 从这一步学起 |
   |---|---|---|
   | A | 没见过这个词 | 字 |
   | B | 不知道意思 | 词 |
   | C | 知道意思，不知道和哪些词搭配 | 搭配 |
   | D | 知道搭配，还不会用在句子里 | 例句 |
   | E | 会用在句子里 | 直接练习 |
2. **五步学习**：字 → 词 → 搭配 → 例句 → 练习。三、四级的单字词，还有字都已经学过的五、六级词，跳过「字」这一步；没有搭配的词跳过「搭配」这一步；左右滑动或点进度条可以切换步骤。
3. **练习**：释义题、搭配题、填词题三种。填词题在手机上默认手写，按笔画判分；电脑上默认打字，也可以改成用鼠标写。一、二级的词先做一道听音选词；有些字不手写，改成选出缺的部件；没有搭配的词改做连词成句。四、五、六级的词复习时，还要给没见过的句子选词；五、六级有不少词要自己打出来。
4. **易混淆词辨析**：目标词和它的易混淆词先分开学，两个词都学到一定程度，才开放辨析题。四级词要学完学习期；一至三级的易混淆词学过、复习过一次就算。五、六级词的易混淆词如果级别更低，不要求先学过。
5. **混合复习**：到期的词最多 4 个一轮，题目混在一起做。上次答错的词先看学习材料，这一轮答错的最后再考一次。每天前 12 个词各多一道不计入排期的题：听音选词，或者看词选意思（一、二级还有补部件、连词成句）。随时可以退出，下次接着做。
6. **今日复习和学习看板**：到期的词列在今日复习里；看板显示学习进度和推荐的下一步。推荐的顺序是先复习到期的词，再学新词，新词在高、中、低频之间均衡安排。

## 它怎样适应每个学习者

每道题都记下答得对不对、用了多久、改选了几次。这些作答记录加上自评，决定接下来学什么、什么时候复习：

| 网站知道学习者的什么 | 用来决定什么 |
|---|---|
| 学新词之前的自评（五档） | 从哪一步学起，要复习几次 |
| 第一次练习各题型答得对不对 | 这种题型要复习几次 |
| 上次答错的是哪种题 | 复习前先看哪部分学习材料 |
| 每题用时 | 巩固期下次隔多久：答得快就拉长，答得慢就缩短 |
| 改选次数 | 这个词升到更长的间隔，还是在原档位多停一次 |
| 近期正确率、连续答错、逾期天数 | 到期的词先复习哪个 |
| 已经学过哪些词 | 下一个新词学什么（三、四级在高、中、低频之间均衡），一对易混淆词什么时候开放辨析 |
| 在别的词里学过哪些字 | 哪些字还要讲（一、二、五、六级） |

打字、手写天然比选择题慢，用时先折算再比较。每一步的总时长和有效学习时长也有记录，不影响复习排期。点击、停顿和播放录音等操作不逐条记录。

## 复习怎么排

- **学习期**（论文表 4.2）：释义题、搭配题、填词题分别计次。
  - 搭配题、填词题第一次练习就答对的，按 VKS 档位再复习：A、B 档 5 次，C 档 4 次，D 档 3 次，E 档 2 次。第一次答错的，不论档位都复习 6 次。
  - 释义题第一次答错复习 6 次，答对不再复习。
  - 复习间隔依次是 1、2、2、3、3、3 天。
  - 学习期里复习时再答错，要复习的次数不变。
- **巩固期**：学习期复习完以后，按改进的 SM-2 算法拉长间隔，第一个间隔约 9 到 14 天，每通过一节升一档。
  - 4 道题错 1 道也算通过，但留在原档位，要全对才升档；错得更多就是没通过。
  - 没通过的排到第二天；下一次通过先进入「重学」，隔 3 天再复习一次，再通过才从巩固期第一档重新拉长。
  - 反复改选的通过，在原档位多停留一次再升。平均每题不到 3 秒的，下次间隔拉长约 15% 到 25%；超过 10 秒的，缩短约 20%。
- **日程完全由作答历史推出**：作答补传、乱序到达、在几台设备上交替学，算出的日程都一样。

## 账号与多设备

- **不注册也能学**：每台设备第一次访问时生成一个随机访客 ID，学习记录记在它名下。
- **注册后**，这台设备上的访客记录并入新账号。登录后，几台设备共享学习进度，换一台设备能接着上次学到的位置。
- 网页和 App 里都可以删除账号。

## 研究基础

- **基于语料库选词**：在 BCC 语料库（数十亿字）和自建的对外汉语教材语料库（13 本中级教材，16.5 万字）上统计词频，用 Pandas 和 SQL 处理。
- **词频与难度**：依据 Stewart 的发现，语料库词频的对数与词的难度高度相关（r = 0.8），据此自动分级。
- **搭配**：来自用依存句法分析和互信息筛选建成的搭配知识库，按搭配强度排序。
- **例句**：把句中各词的难度归一化后相加作为句子复杂度，从教材语料中选复杂度最低的例句。
- **易混淆词**：按 HSK 动态作文语料库中学习者的误用频次提取；目标词和易混淆词先分开学，避免语义聚类的干扰。
- **「相对字本位」教学**：依据白乐桑的理论，中级阶段以词带字，讲字音、字形和高频义项。
- **认知负荷均衡**：高、中、低频词和易混淆词均匀分到各次学习中。
- **教学实验**：17 名 HSK 四级学习者参加的两个月教学实验（共 51 名用户），在词汇习得、搭配学习和词汇熟练度上有统计显著的提升。

制作学习资料的 NLP 流程（jieba 分词、语料库词频、按互信息挑搭配、句子复杂度）和论文附录代码在 [学习资料制作](./学习资料制作/README.md) 里。论文研究中用过的机器学习分类模型（以多项式朴素贝叶斯、高斯朴素贝叶斯为基学习器的 AdaBoost、XGBoost、投票集成）不在本仓库里。网站本身运行的是规则推荐引擎和 SM-2 复习排期。

---

# 开发者看这里

## 技术栈

| 部分 | 技术 |
|---|---|
| 网页前端 | Next.js 15（Pages Router）、React 18、TypeScript、Tailwind CSS，界面组件自己写；可以添加到手机主屏幕（PWA） |
| 后端 | Flask 2、Flask-SQLAlchemy、SQLite；numpy（推荐引擎和复习排期） |
| 手机 App | Expo 58、React Native 0.88（`feat/react-native` 分支） |
| 部署 | Nginx、PM2、gunicorn、HTTPS |

## 本地运行

需要 Python 3.11 或 3.12、Node.js 22（CI 用的就是这几个版本）。

```bash
git clone https://github.com/kzw-ai/zici-learn-chinese.git
cd zici-learn-chinese

python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt   # 后端依赖，外加测试用的 pytest
npm install
node scripts/copy_hanzi_data.js       # 手写要用的笔画数据；没有的话手写题会改成打字
```

### 准备学习素材

```bash
python3 scripts/import_sample_materials.py   # 建好数据库 words_extended.db，装上 100 个词的样例
```

样例（`data/sample_materials/`）有一到四级的 100 个词和 13 对易混淆词，文字内容和线上网站一样，学习、练习、复习、辨析在本地都能试。

[线上网站](https://learnchinese.kzwbelieve.top)有 5,373 个词。完整素材（包括五、六级的全部内容）和发音录音没有放进仓库。本地没有录音，点喇叭时用浏览器自带的语音朗读，也不出听音题。

### 启动

```bash
./start_system.sh   # 后端（5004）和前端开发服务器（3000）一起启动
```

或者分开启动：

```bash
ALLOW_USER_ID_PARAM=1 python3 app_phase.py   # 后端，端口 5004
npm run dev                                  # 前端，端口 3000，/api 请求自动转给 5004
```

然后打开 <http://localhost:3000>，选一个级别就能开始学。

`ALLOW_USER_ID_PARAM=1` 让右下角的测试用户切换器（只在开发模式显示）可以换用户。**只用于本地，线上绝不能设置**：设了以后，任何人在请求里填上别人的 `user_id`，就能读写对方的数据。

### 测试

```bash
npm test           # 后端 pytest，用临时数据库，不用启动服务
npx tsc --noEmit   # 前端类型检查
```

端到端测试和浏览器回归测试，见 [tests/README.md](./tests/README.md)。

## 参考

<details>
<summary><b>页面</b></summary>

| 页面 | 路径 | 说明 |
|---|---|---|
| 首页 | `/` | 第一次来先选学哪一级，之后从这里继续学 |
| VKS 自评 | `/word-learning-entrance` | 学新词前自评，决定从哪一步学起 |
| 字 | `/character-learning` | 词里每个字的读音和意思 |
| 词 | `/word-learning` | 释义和用法 |
| 搭配 | `/collocation-learning` | 常见搭配 |
| 例句 | `/sentence-learning` | 例句 |
| 练习 | `/exercise` | 释义题、搭配题、填词题 |
| 易混淆词辨析 | `/confusable-words` | 从练习页或复习小结进入 |
| 今日复习 | `/today-review` | 到期要复习的词 |
| 混合复习 | `/review` | 最多 4 个到期的词混着做一轮，最后的小结写着每个词下次什么时候复习 |
| 学习看板 | `/learning-dashboard` | 学习进度和推荐的下一步 |
| 设置 | `/settings` | 等级、自动发音、账号（登录、注册、退出、删除）、隐私政策 |
| 登录、注册 | `/login`、`/register` | |
| 隐私政策 | `/privacy` | |

开发和演示用的页面：`/system-status`（服务状态）、`/learning-stats`（全站数据概览）、`/phase-demo`（推荐引擎演示）。

</details>

<details>
<summary><b>接口</b></summary>

身份只认两种凭证：登录后的 session token（请求头 `X-Session-Token` 或 cookie），或者访客 ID（cookie `guest_id` 或请求头 `X-Guest-Id`）。路径里的 `{user_id}` 必须是当前身份自己的，否则返回 403。

```text
GET  /api/stats                                   # 词数、用户数，推荐引擎和复习算法是否启用
POST /api/auth/register  /api/auth/login  /api/auth/logout
GET  /api/auth/me
POST /api/auth/account/delete                     # 删除账号

GET  /api/adaptive/recommendation/{user_id}       # 下一步学什么
GET  /api/review/user/{user_id}/due               # 到期复习
GET  /api/review/user/{user_id}/round             # 混合复习的一轮题（最多 4 个词，含听音选词、看词选意思）
GET  /api/review/user/{user_id}/round/status      # 没做完的一轮还能不能接着做
GET  /api/analytics/user/{user_id}/dashboard      # 看板数据
GET  /api/users/{user_id}/learning-state          # 学习位置（多设备）
PUT  /api/users/{user_id}/learning-state

POST /api/learning/session/start                  # 学习会话
POST /api/learning/session/initial-level          # 补写会话开始后才收到的自评档位
POST /api/learning/session/end
POST /api/learning/exercise/record                # 练习作答
GET  /api/confusable/pair/{pair_id}               # 易混淆词对
```

`/api/users`（列出全部用户）只在设置了 `ALLOW_USER_ID_PARAM` 时可用，线上返回 404。

</details>

<details>
<summary><b>项目结构</b></summary>

```text
pages/                 网页页面（Next.js Pages Router）
components/            界面组件：app（公用）、learning、exercise；ui（shadcn/ui）只有演示页在用
src/                   学习状态、页面导航、接口调用、手写判分等
app_phase.py           后端入口（Flask）
adaptive_engine.py     推荐引擎和改进的 SM-2 算法
confusable_api.py      易混淆词接口
auth.py                注册、登录、session
models_extended.py     数据表
gunicorn.conf.py       线上 gunicorn 配置
scripts/               素材导入、后端切换脚本等
data/                  样例素材、三到六级词词频分档、一二级的部件和图片出处、复习题素材
学习资料制作/           批量制作学习资料的流程和工具
tests/                 pytest、端到端测试、浏览器回归
docs/                  开发文档、测试文档、截图
```

</details>

## 部署

线上跑在一台 VPS 上：Nginx 做反向代理，PM2 管理前端（`next start`）和后端（gunicorn）。后端只能有一个工作进程，靠线程处理并发，因为登录限流和几处缓存放在进程内存里。部署步骤和注意事项见 [CLAUDE.md](./CLAUDE.md)。

部署以后确认 `/api/stats` 返回的 `adaptiveEngine`、`spacedRepetition`、`learningSessionSchema` 都是 `true`。

## 文档

- [开发文档](./docs/core/开发文档.md)
- [测试文档](./docs/core/测试文档.md)、[测试说明](./tests/README.md)
- [界面设计规范和检查记录](./docs/core/界面检查记录.md)
- [学习资料制作](./学习资料制作/README.md)
- [全部文档](./docs/README.md)

## 参与

欢迎提 issue 和 pull request，见 [CONTRIBUTING.md](./CONTRIBUTING.md)。如果你在学汉语或教汉语，发现哪个词的内容不对，请开一个 issue，写上是哪个词、看到了什么。

## 许可证

[MIT](./LICENSE)。手写判分用的汉字笔画数据来自 [hanzi-writer-data](https://github.com/chanind/hanzi-writer-data)，按 Arphic Public License 分发。`public/fonts/` 里的字体按 SIL Open Font License 分发。字词的英文释义参考了 [CC-CEDICT](https://www.mdbg.net/chinese/dictionary?page=cc-cedict) 词典（CC BY-SA 4.0）。一、二级词页上的图是 CC0 或公共领域的真实照片，另有十来张由 AI（Gemini）生成；每张照片的来源和作者、哪些是 AI 生成的，都记在 `data/word_photos.json`。

---

*基于北京大学硕士论文《自适应对外汉语中级词汇学习系统研究与设计》*
