#!/usr/bin/env bash
# 【仅本地开发用】编安卓 Debug APK：补 Android SDK 组件 → 同步渲染器 → npx cap sync →
# gradle assembleDebug → 收集 APK 到 out/。
# 1.3.17 起发版改用 ci/android-release-apk.sh（正式签名）；本脚本产物只能自己装，不能发 Release。
# 前提（本机自己负责）：JDK 21、gradle 8.11.1、node 22、Android SDK（含 cmdline-tools）。
# GitHub 的 ubuntu-latest 自带 /usr/local/lib/android/sdk，缺的组件这里用 sdkmanager 补。
# 用法：bash ci/android-debug-apk.sh
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app_dir="$repo_root/youxuan-desktop/android-app"

# ---------- 1. Android SDK 组件 ----------
sdk_root="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-/usr/local/lib/android/sdk}}"
if [ ! -d "$sdk_root" ]; then
  echo "找不到 Android SDK：$sdk_root（请设 ANDROID_HOME 或 ANDROID_SDK_ROOT）" >&2
  exit 1
fi
sdkmanager_bin="$(find "$sdk_root/cmdline-tools" -maxdepth 3 -type f -name sdkmanager -print -quit 2>/dev/null || true)"
if [ -z "$sdkmanager_bin" ]; then
  echo "找不到 sdkmanager（$sdk_root/cmdline-tools/*/bin/sdkmanager）" >&2
  exit 1
fi
echo "Android SDK: $sdk_root"
echo "sdkmanager: $sdkmanager_bin"
# 许可证先全接受；已经接受过时 yes 会因为管道提前关闭返回非零，忽略即可
yes | "$sdkmanager_bin" --sdk_root="$sdk_root" --licenses >/dev/null 2>&1 || true

need=()
[ -d "$sdk_root/platforms/android-35" ] || need+=("platforms;android-35")
[ -d "$sdk_root/build-tools/35.0.0" ] || need+=("build-tools;35.0.0")
[ -d "$sdk_root/platform-tools" ] || need+=("platform-tools")
if [ "${#need[@]}" -gt 0 ]; then
  echo "安装 SDK 组件：${need[*]}"
  "$sdkmanager_bin" --sdk_root="$sdk_root" "${need[@]}"
else
  echo "SDK 组件齐全（platforms;android-35 / build-tools;35.0.0 / platform-tools）"
fi
export ANDROID_HOME="$sdk_root"
export ANDROID_SDK_ROOT="$sdk_root"

# ---------- 2. Capacitor 依赖 ----------
cd "$app_dir"
npm ci --no-audit --no-fund

# ---------- 3. 同步渲染器（与桌面版共用一份） ----------
# 1.3.6 起不直接 cp：ci/sync-android-www.py 会删掉桌面专属的「去程路由」块再写入
# www/ 与 android/app/src/main/assets/public/（锚点变了会报错，不会静默留半截）。
python3 "$repo_root/ci/sync-android-www.py"
if [ -d ../renderer/assets ]; then
  rm -rf www/assets
  cp -r ../renderer/assets www/assets
else
  # 仓库里没有 renderer/assets（只有装饰用的地球背景图 + 国旗 PNG 兜底）；
  # 页面自身有 onerror 兜底和 data URI 国旗，缺了不影响功能与构建。
  echo "renderer/assets 不存在，跳过（仅装饰用）"
fi
npx cap sync android

# ---------- 4. 编 Debug APK ----------
cd android
# android/gradle/wrapper/ 只有 properties、没有 gradle-wrapper.jar，
# 所以不用 ./gradlew，直接用环境里的 gradle（CI 里由 setup-gradle 提供 8.11.1）
gradle assembleDebug --no-daemon --stacktrace

# ---------- 5. 收集产物 ----------
version="$(node -p "require('$app_dir/package.json').version")"
out_dir="$repo_root/out"
mkdir -p "$out_dir"
cp app/build/outputs/apk/debug/app-debug.apk "$out_dir/youxuan-android-${version}-debug.apk"
ls -l "$out_dir"
# 发版要用的 SHA256：打在日志里（updates.json 的 android.sha256 必须与 Release 上的
# 这个文件逐字节一致；每次重新构建都可能变，以这次打印的值为准）。
if command -v sha256sum >/dev/null 2>&1; then
  sum="$(sha256sum "$out_dir/youxuan-android-${version}-debug.apk" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  sum="$(shasum -a 256 "$out_dir/youxuan-android-${version}-debug.apk" | awk '{print $1}')"
else
  sum="(没有 sha256sum/shasum，请手动计算)"
fi
echo "SHA256 $sum  youxuan-android-${version}-debug.apk"
echo "UPDATES-JSON android.sha256 = $sum"
