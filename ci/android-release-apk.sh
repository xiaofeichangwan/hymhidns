#!/usr/bin/env bash
# 编安卓 Release APK（1.3.17 起正式签名发版）：补 Android SDK 组件 → 同步渲染器 →
# npx cap sync → gradle assembleRelease（用环境变量里的 keystore）→ 校验签名 → 收 APK 到 out/。
#
# 必需环境变量（CI 来自 GitHub Actions Secrets）：
#   ANDROID_KEYSTORE_BASE64   keystore 文件的 base64（整份文件，不含换行也行）
#   ANDROID_KEYSTORE_PASSWORD keystore 密码
#   ANDROID_KEY_ALIAS         key alias
#   ANDROID_KEY_PASSWORD      key 密码
# 缺任何一个都直接失败——不再用 debug 签到发版。
#
# 用法：bash ci/android-release-apk.sh
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app_dir="$repo_root/youxuan-desktop/android-app"

# ---------- 0. 签名环境变量 ----------
missing=()
for name in ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD; do
  if [ -z "${!name:-}" ]; then missing+=("$name"); fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "::error title=缺少 Android 签名配置::Release APK 需要这些环境变量：${missing[*]}（配置到 GitHub Actions Secrets，不要写进仓库）" >&2
  echo "缺少签名环境变量：${missing[*]}" >&2
  exit 1
fi

keystore_tmp="$(mktemp -d)"
trap 'rm -rf "$keystore_tmp"' EXIT
keystore_file="$keystore_tmp/release.keystore"
# base64 -d 在 GNU/BSD 上写法不同，这里优先 GNU，macOS 用 -D
if printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 -d >"$keystore_file" 2>/dev/null; then
  :
elif printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 -D >"$keystore_file" 2>/dev/null; then
  :
else
  echo "ANDROID_KEYSTORE_BASE64 不是合法 base64" >&2
  exit 1
fi
export ANDROID_KEYSTORE_FILE="$keystore_file"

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
python3 "$repo_root/ci/sync-android-www.py"
if [ -d ../renderer/assets ]; then
  rm -rf www/assets
  cp -r ../renderer/assets www/assets
else
  echo "renderer/assets 不存在，跳过（仅装饰用）"
fi
npx cap sync android

# ---------- 4. 编 Release APK ----------
cd android
gradle assembleRelease --no-daemon --stacktrace

# ---------- 5. 校验签名 ----------
apk_src="app/build/outputs/apk/release/app-release.apk"
if [ ! -f "$apk_src" ]; then
  echo "没有找到 release APK：$apk_src" >&2
  exit 1
fi
apksigner_bin="$sdk_root/build-tools/35.0.0/apksigner"
if [ ! -x "$apksigner_bin" ]; then
  apksigner_bin="$(find "$sdk_root/build-tools" -maxdepth 2 -type f -name apksigner -print -quit 2>/dev/null || true)"
fi
if [ -z "$apksigner_bin" ] || [ ! -x "$apksigner_bin" ]; then
  echo "::error title=缺少 apksigner::找不到 apksigner，无法校验 Release APK 签名" >&2
  exit 1
fi
certs="$("$apksigner_bin" verify --print-certs "$apk_src" 2>&1 || true)"
if printf '%s' "$certs" | grep -qi "Android Debug"; then
  echo "::error title=签名错误::APK 仍是 debug 签名，拒绝发布" >&2
  printf '%s\n' "$certs" >&2
  exit 1
fi
if ! printf '%s' "$certs" | grep -q "Signer #1 certificate DN"; then
  echo "::error title=签名校验失败::apksigner 没有读到签名证书" >&2
  printf '%s\n' "$certs" >&2
  exit 1
fi
echo "Release 签名校验通过"
printf '%s\n' "$certs" | grep -E "Signer #1 certificate (DN|SHA-256)" || true

# ---------- 6. 收集产物 ----------
version="$(node -p "require('$app_dir/package.json').version")"
out_dir="$repo_root/out"
mkdir -p "$out_dir"
apk_name="youxuan-android-${version}-release.apk"
cp "$apk_src" "$out_dir/$apk_name"
ls -l "$out_dir"
if command -v sha256sum >/dev/null 2>&1; then
  sum="$(sha256sum "$out_dir/$apk_name" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  sum="$(shasum -a 256 "$out_dir/$apk_name" | awk '{print $1}')"
else
  sum="(没有 sha256sum/shasum，请手动计算)"
fi
echo "SHA256 $sum  $apk_name"
echo "UPDATES-JSON android.sha256 = $sum"
