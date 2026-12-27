#!/bin/bash
# 打安卓正式安装包：正式签名，连线上网站，编完核对签名再放进 dist/。
# 签名文件夹默认在 ~/Documents/wordlearning-android-signing（里面有密钥和 keystore.properties，不进仓库），
# 放在别处时设 WORD_LEARNING_SIGNING=<目录>。发新版本前先把 app.json 的 version 和 android.versionCode 加大，再 prebuild。
set -euo pipefail
cd "$(dirname "$0")/.."
die() { echo "没有打包：$1" >&2; exit 1; }

SIGNING=${WORD_LEARNING_SIGNING:-$HOME/Documents/wordlearning-android-signing}
PROPS="$SIGNING/keystore.properties"
[ -f "$PROPS" ] || die "找不到 $PROPS"
prop() { sed -n "s/^$1=//p" "$PROPS"; }
STORE="$SIGNING/$(prop storeFile)"
[ -f "$STORE" ] || die "找不到密钥 $STORE"
[ -d android ] || die "还没有安卓工程，先运行 npx expo prebuild --no-install -p android"
grep -q wordLearningSigning android/app/build.gradle || die "安卓工程是旧的，不认正式签名，先重新 prebuild"

export ANDROID_HOME=${ANDROID_HOME:-$HOME/Library/Android/sdk} LANG=en_US.UTF-8
[ -n "${JAVA_HOME:-}" ] || export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
unset EXPO_PUBLIC_API_BASE_URL   # 正式包只连线上
export EXPO_NO_TELEMETRY=1
[ -z "$(git status --porcelain -- src assets app.json package.json package-lock.json plugins patches)" ] || echo "注意：有没提交的改动，会一起打进包里"

APK=android/app/build/outputs/apk/release/app-release.apk
rm -f "$APK"
# 手机都是 ARM 的；x86 只有电脑上的模拟器用，去掉以后安装包小一半
(cd android && ./gradlew :app:assembleRelease --no-daemon --max-workers=4 --console=plain -q \
  -PwordLearningSigning="$SIGNING" -PreactNativeArchitectures=armeabi-v7a,arm64-v8a)

TOOLS="$ANDROID_HOME/build-tools/$(ls "$ANDROID_HOME/build-tools" | sort -V | tail -1)"
want=$(WLP="$(prop storePassword)" "$JAVA_HOME/bin/keytool" -exportcert -keystore "$STORE" -storepass:env WLP -alias "$(prop keyAlias)" | shasum -a 256 | cut -d' ' -f1)
got=$("$TOOLS/apksigner" verify --print-certs "$APK" | sed -n 's/.*certificate SHA-256 digest: //p' | sort -u)
[ "$want" = "$got" ] || die "编出来的包签名不对（${got}）"
badging=$("$TOOLS/aapt2" dump badging "$APK")
version=$(echo "$badging" | sed -n "s/^package:.*versionName='\([^']*\)'.*/\1/p")
code=$(echo "$badging" | sed -n "s/^package:.*versionCode='\([^']*\)'.*/\1/p")
mkdir -p dist
OUT="dist/WordLearning-$version-$code.apk"
cp "$APK" "$OUT"
echo "打好了：mobile/${OUT}，$(du -h "$OUT" | cut -f1 | tr -d ' ')，$(git log -1 --format=%h)，签名 $got"
