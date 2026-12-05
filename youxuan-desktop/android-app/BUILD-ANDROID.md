# 在线优选 Android 版 — 构建指南（Windows 电脑上操作）

> 注意：沙箱里已有 JDK 21 / Gradle 8.11.1 / Android SDK（platform-35、
> build-tools 35.0.0），但 **Gradle 构建在沙箱里跑不起来**：沙箱网关会
> 拦截 Java 进程的一切 TCP 连接（连本机回环 127.0.0.1 都不通，实测
> Java 客户端连不上本机 Python/Java 服务器），Gradle 客户端与 daemon
> 之间正是靠回环 TCP 通信，所以启动 daemon 后立刻报
> “Could not receive a message from the daemon”。**不要在沙箱里假装
> 构建出 APK。** 解法三选一：① Lei 在 Muse 设置 → Permissions →
> Direct network protocols 里把 other_tcp 从 Deny 改成 Ask（网关放行
> 后沙箱内即可构建）；② 按下面步骤在 Lei 的 Windows 电脑上用
> Android Studio 构建；③ 在 Simular Box 等沙箱外的真机上构建。
>
> ③ 已验证可行（2026-12-03，Simular Box 上打出 v1.1.0，5,163,876 字节，
> SHA256 `de3afc46…c5f6`）：盒子走本地代理出网，Java 直连会报
> `Network is unreachable`——须给 Java 配 HTTP 代理
> （`JAVA_TOOL_OPTIONS` 加 `-Dhttp(s).proxyHost=127.0.0.1 -Dhttp(s).proxyPort=3128`，
> 外加 `~/.gradle/gradle.properties` 里写 `systemProp.http(s).proxyHost/Port`，
> `nonProxyHosts=localhost|127.0.0.1`）；Gradle 发行版用 curl 下、不要走 wrapper
> 下载；JDK 用 21。构建约 100 积分/小时，完事记得休眠盒子。

## 一、版本基线（本项目已锁定）

| 项 | 版本 |
|---|---|
| Capacitor | 7.6.11（`@capacitor/core` / `android` / `cli`） |
| Android Gradle Plugin | 8.7.2（`android/build.gradle`） |
| Gradle | 8.11.1（`android/gradle/wrapper/` 自带 wrapper） |
| compileSdk / targetSdk | 35（Android 15） |
| minSdk | 23（Android 6.0 及以上） |
| appId / 应用名 | `com.youxuan.optimizer` / 在线优选 |
| 语言 | 插件 Java（非 Kotlin，构建最简单） |

## 二、准备工作（只做一次）

1. 安装 **Android Studio**（官网 developer.android.com/studio，选最新稳定版，
   如 Meerkat / Ladybug 系列均可；安装时勾选 Android SDK、Android SDK
   Platform、Android Virtual Device）。
   Android Studio 自带 JDK（17），**但 Capacitor 7.6 要求 JDK 21**
   （`capacitor-android` 库按 source release 21 编译，JDK 17 会报
   `error: invalid source release: 21`）：Gradle JDK 选 21，可用 Android
   Studio 自带的 JetBrains Runtime 21，或另装 Temurin 21。命令行构建同样
   要 JDK 21（2026-12-03 在 Simular Box 上实测：Temurin 17 失败，21 通过）。
2. 首次打开 Android Studio → SDK Manager → 确认已安装 **Android 15
   (API 35) 的 SDK Platform**；没有就勾选安装。
3. 把整个 `android-app/` 文件夹拷到 Windows 电脑上（例如 `D:\youxuan-android\`）。
   如果电脑上已有 Node.js，可先跑一次同步（可选）：
   ```bat
   cd D:\youxuan-android
   npm install
   npx cap sync android
   ```
   没装 Node 也可以跳过这步——`android/` 工程本身已完整，可直接打开。

## 三、打开并运行（每次构建）

1. 打开 Android Studio → **Open** → 选择 `android-app\android\` 文件夹
   （注意是内层的 `android/`，不是外层的 `android-app/`）。
2. 等待 Gradle Sync 自动完成（首次会下载 Gradle 8.11.1 与依赖，需要几分钟，
   保持联网）。顶部工具栏选一台设备：
   - 真机：手机开“开发者选项 → USB 调试”，用数据线连电脑，手机上点“允许 USB 调试”；
   - 模拟器：Device Manager → Create Device → 选 Pixel 机型 + API 35 镜像 → 启动。
3. 点工具栏绿色 ▶ **Run 'app'**（或 Shift+F10）。首次构建约 2–5 分钟。
4. 成功后 App（“在线优选”）自动安装到手机/模拟器并打开。
   首次打开显示的是占位页是正常的——正式界面要等渲染器同步（见第五节）。

## 四、Gradle Sync 失败怎么办

| 现象 | 处理 |
|---|---|
| `Could not resolve` / 下载超时 | 网络问题。重试一次；仍失败可开系统代理/VPN 后重试，或在 `android/gradle.properties` 追加国内镜像（见下）。仍不行就先不要折腾，记下报错原文再处理。 |
| `SDK location not found` | Android Studio → SDK Manager 确认 SDK 路径，或新建 `android/local.properties` 写一行 `sdk.dir=C\:\\Users\\<用户名>\\AppData\\Local\\Android\\Sdk`（按实际路径改）。 |
| `Unsupported Java version` / JDK 报错 | 不要自己换 JDK。Android Studio → Settings → Build Tools → Gradle → Gradle JDK 选 **21**（Capacitor 7.6 要求 JDK 21，见第二节），再 Sync。 |
| `invalid source release: 21` | JDK 太旧（17）。换 JDK 21 再构建。 |
| `cannot find symbol BuildConfig` | AGP 8 默认不生成 BuildConfig。本工程已在 `android/app/build.gradle` 加 `buildFeatures { buildConfig true }`（2026-12-03 补的，更新检查用 `BuildConfig.VERSION_NAME` 取当前版本）。 |
| `No matching variant of project :capacitor-android` | `node_modules` 没拷过来（`:capacitor-android` 指向 `node_modules/@capacitor/android/capacitor`）。整包拷 `android-app/`，不要只拷 `android/`；或在目标机上 `npm ci`。 |
| 依赖下载慢 | 可选：在 `android/gradle.properties` 末尾追加阿里云镜像（只影响构建下载，不影响 App 行为）：`systemProp.http.proxyHost` 不用；镜像写法是改 `android/build.gradle` 的 `repositories`，新手不建议自行改——先重试直连。 |

## 五、渲染器同步（正式界面，父构建步骤负责）

`www/` 目前只有占位页。正式界面与桌面版共用同一份渲染器，同步命令：

```bat
cd D:\youxuan-android
copy ..\renderer\index.html www\
copy ..\renderer\desktop.js www\
xcopy /E /I ..\renderer\assets www\assets
copy ..\renderer\youxuan-native-android.js www\
npx cap sync android
```

（1.3.7 起桥接脚本只有 `renderer/youxuan-native-android.js` 一份；原来的
`src\youxuan-native-android.js` 副本没参与构建、却漏了 checkUpdate/downloadUpdate，
已删掉。CI 用 `ci/sync-android-www.py` 自动同步，还会顺带删掉桌面专属的去程路由面板。）

同步后重新 Run，App 里就是正式优选界面；原生测速（TCP/TLS/下载）
通过 `window.youxuanNative` 生效，无需改渲染器代码。

## 六、打出 APK（给别人安装 / 备用）

1. Android Studio 菜单 **Build → Build App Bundle(s) / APK(s) → Build APK(s)**。
2. 完成后点通知里的 **locate**，取 `android\app\build\outputs\apk\debug\app-debug.apk`。
3. Debug APK 可直接装到自己手机上用；要公开发布再做签名 Release 包（另行处理）。

## 七、设置里要填的键（App 内“设置”页对应填写）

原生插件从 SharedPreferences 读整段设置 JSON，键名与桌面版一致：

| 键 | 用途 |
|---|---|
| `cfToken` | Cloudflare API Token（DNS 读写用） |
| `cfZoneId` | Cloudflare Zone ID |
| `dnsRecordName` | 要推送的 DNS 记录名，如 `yx`；`@` 表示根域名 |
| `telegramBotToken` / `telegramChatId` | Telegram 通知 |
| `telegramApiBaseUrl` | 可选，默认 `https://api.telegram.org`（支持自建反代） |

Token 只存在 App 私有存储（明文 SharedPreferences），与桌面版
userData JSON 同等强度；不要把 Token 发到聊天记录或截图里。

## 八、已知限制 / 暂不做的事

- **没有后台定时**：v1 不做 WorkManager 后台调度；定时跑是渲染器里的
  in-app 计时器（App 在前台时才跑）。以后如需锁屏后继续跑，再加 WorkManager。
- **没有 WebDAV 备份**：与桌面版口径一致，以后再评估。**在线自更新已在
  v1.1.0 实现**：应用内检查更新（清单地址可配，默认
  https://hym.hidns.vip/youxuan-desktop/updates.json，每天最多自动查
  一次，只查不下载）→ 发现新版由用户确认 → 下载 APK → SHA256 校验，
  对不上就删掉、绝不安装 → 校验通过才调系统安装器（REQUEST_INSTALL_PACKAGES，
  用户在系统界面确认安装，绝不静默安装）。
- **DNS 只做了 Cloudflare**：DNSPod / 阿里云 DNS 推送是可选功能，
  本版未实现（桌面版同样是可选），如需再加。
- **测速通道 trust-all**：`probe` / `download` 直连指定 IP 做 TLS 握手时
  用了 trust-all（见 `YouxuanProbe.java` 类注释），只跑公开的
  `/cdn-cgi/trace` 与测速文件，不传任何凭证；DNS、Telegram 走默认校验的
  HTTPS。这是测量必需的取舍，不是通用做法。

## 九、排错速查

- App 打开白屏：先确认已做第五节同步且 `npx cap sync android` 成功；
  再看 `android/app/src/main/assets/public/` 里是不是正式 `index.html`。
- 测速全部失败：检查手机联网（测速直连 443 端口，部分校园网/代理环境会拦）；
  换 Wi-Fi / 流量各试一次。
- DNS 推送报 403：Token 权限需含 Zone:DNS:Edit，且 Zone ID 与域名对应。
- 构建报错先看 Build 窗口第一行红字原文，不要只看最后一行。
