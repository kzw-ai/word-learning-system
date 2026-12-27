# 汉语词汇学习 App（React Native）

[自适应对外汉语中级词汇学习系统](https://github.com/kzw-ai/word-learning-system)的手机 App。iOS 和 Android 共用一套代码，学习流程、复习排期和账号都和[网页版](https://learnchinese.kzwbelieve.top)一致，登录同一个账号时学习记录互通。还没有上架应用商店。

- 框架：Expo 58、React Native 0.88、Expo Router（页面在 `src/app/`，一个文件一个页面）、TypeScript。
- 在本机编译（`npx expo run:ios`、`npx expo run:android`），不用 EAS 云构建。`ios/`、`android/` 由 Expo 生成，不进仓库，原生设置写在 `app.json` 和 `plugins/` 里。
- 设计和取舍见 [docs/mobile-rn/方案.md](../docs/mobile-rn/方案.md)。

## 和网页版的关系

- **后端共用**：App 调用网页版的 Flask 接口。**后端代码以 `main` 分支为准**。这个分支是在 #68 时从 `main` 分出来的，里面的后端是旧版本，App 需要的接口（删除账号、身份请求头等，#69）在 `main` 上。
- 一部分代码从网页版移植过来，文件开头注明了对应的网页版源文件。
- 登录凭证和访客 ID 存在系统钥匙串（`expo-secure-store`）里。
- **手写**：笔顺动画和手写判分是自己实现的。笔画数据打包了学习资料里用到的字（`scripts/build_hanzi_subset.js` 从网页版的 `public/hanzi-data/` 生成），其余的字从网站下载后缓存。
- **发音**：播放网页版的录音（`expo-audio`），取不到时用系统朗读（`expo-speech`）。

## 本地运行

需要 Node.js 22；iOS 要装 Xcode 和模拟器，Android 要装 Android SDK 和模拟器。

```bash
cd mobile
npm install   # 装完自动应用 patches/ 里的补丁
```

**后端**：开发包默认连 `http://127.0.0.1:5014`。另开一个终端，在 `main` 分支的仓库根目录（依赖和学习素材按根目录 README 准备好）启动后端：

```bash
python3 -c "import app_phase; app_phase.app.run(host='127.0.0.1', port=5014, threaded=True, use_reloader=False)"
```

**iOS 模拟器**：

```bash
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8   # 不设的话 pod install 会报编码错误退出
npx expo run:ios
```

**Android 模拟器**：

```bash
adb reverse tcp:5014 tcp:5014   # 让模拟器里的 127.0.0.1:5014 连到电脑上的后端
npx expo run:android
```

**真机**：启动前设 `EXPO_PUBLIC_API_BASE_URL=http://<电脑的局域网地址>:5014`，后端改成监听 `0.0.0.0`。

**正式包**（Release）默认连线上网站，不连本地后端。别在模拟器上用正式包做测试，作答会写进线上数据。

## 打安卓安装包

```bash
npx expo prebuild --no-install -p android   # 第一次，或者改了 app.json、plugins/ 以后；会清空 android/ 重新生成
scripts/build_android_release.sh            # 编完核对签名，放进 dist/
```

- 要有正式签名：一个文件夹，里面是密钥和 `keystore.properties`（`storeFile`、`keyAlias`、`storePassword`、`keyPassword`），默认找 `~/Documents/wordlearning-android-signing`，放在别处时设 `WORD_LEARNING_SIGNING`。**它不进仓库，丢了就没法再给已经装了 App 的人发更新。**
- 发新版本前把 `app.json` 的 `version` 和 `android.versionCode`（现在没写，等于 1）加大。
- 直接跑 `./gradlew :app:assembleRelease` 编出来的是公开的调试签名，只能自己测试用。

## 检查

```bash
npm test            # Jest 单元测试
npm run typecheck   # TypeScript
npm run lint        # ESLint
```

## 目录

```text
src/app/              页面（Expo Router）。(tabs)/ 里是带底部标签栏的四页，其余是全屏任务
src/components/       界面组件。文字一律用 Text.tsx（管英文字体和夹在里面的汉字），颜色、字号、圆角在 src/theme.ts
src/context/          学习状态、身份
src/hooks/            学习时长统计、步骤切换、取词数据等
src/lib/              接口调用、身份与存储、手写判分、笔画数据等
assets/fonts/         WordSans（英文、拼音，四个字重，授权见 OFL-WordSans.txt）和楷体，启动画面期间加载
assets/hanzi-data/    打包进 App 的笔画数据
scripts/              生成笔画数据子集、打安卓安装包
plugins/              Expo config plugin（安卓 Gradle 设置、正式签名、安卓 15 的文字宽度算法等）
patches/              第三方库补丁（安卓端 expo-secure-store 改在 IO 线程读写，钥匙串卡住时不连带卡住网络请求）
```
