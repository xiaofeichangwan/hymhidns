#!/usr/bin/env bash
# 编安卓 Debug APK：同步渲染器 → npx cap sync → gradle assembleDebug → 收集 APK 到 out/。
# 前提（由 CI 的 android job 或本机负责）：JDK 21、Android SDK（platforms;android-35、
# build-tools;35.0.0）、gradle 8.11.1 在 PATH、node 22。
# 用法：bash ci/android-debug-apk.sh
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app_dir="$repo_root/youxuan-desktop/android-app"

cd "$app_dir"
npm ci --no-audit --no-fund

# 渲染器与桌面版共用一份：先同步到 www/，再由 cap sync 复制进 android/app/src/main/assets/public/
cp ../renderer/index.html ../renderer/desktop.js ../renderer/youxuan-native-android.js www/
if [ -d ../renderer/assets ]; then
  rm -rf www/assets
  cp -r ../renderer/assets www/assets
else
  # 目前仓库里没有 renderer/assets（只有装饰用的地球背景图 + 国旗 PNG 兜底）；
  # 页面自身有 onerror 兜底和 data URI 国旗，缺了不影响功能与构建。
  echo "renderer/assets 不存在，跳过（仅装饰用）"
fi

npx cap sync android

cd android
# android/gradle/wrapper/ 只有 properties、没有 gradle-wrapper.jar，
# 所以不用 ./gradlew，直接用环境里的 gradle（CI 里由 setup-gradle 提供 8.11.1）
gradle assembleDebug --no-daemon --stacktrace

version="$(node -p "require('$app_dir/package.json').version")"
out_dir="$repo_root/out"
mkdir -p "$out_dir"
cp app/build/outputs/apk/debug/app-debug.apk "$out_dir/youxuan-android-${version}-debug.apk"
ls -l "$out_dir"
