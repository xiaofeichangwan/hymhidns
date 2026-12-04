# Windows 打包与运行指南

## 直接运行（不用打包）

1. 把整个 `youxuan-desktop/` 文件夹拷到 Windows 电脑上。
2. 装 Node.js（https://nodejs.org，选 LTS，20 以上）。
3. 在文件夹里打开 PowerShell，跑：
   ```powershell
   npm install
   npm start
   ```
4. 窗口打开就是优选页面，和网页版一样用；左下多一个「桌面版」入口。

## 打包成便携版 exe

在上面第 3 步之后跑：

```powershell
npm run dist
```

产物在 `dist/` 里：`在线优选桌面版 1.0.0.exe`（便携版，双击就跑，不写注册表）。
第一次打包要下载 Electron（约 100 MB），耐心等一次。

如果 `npm run dist` 报错，先看报错信息里缺什么；常见的是：

- 没有网络 / 下载被拦：换个网络重试，或手动从
  https://github.com/electron/electron/releases 下对应版本后放到缓存目录。
- 提示缺 wine / 7z：便携版（portable）目标不需要 wine；如果仍报错，
  改跑 `npm run dist:dir`，产物是 `dist/win-unpacked/` 文件夹，
  里面 `在线优选桌面版.exe` 双击就能跑。

## 在 Lei 的电脑上第一次用

1. 双击打开，点左下「桌面版」。
2. 先跑一次优选：总览页点「开始优选」，行内会出现 TCP / TLS / 落地节点标签，
   保留名单前 10 个还会多一段逐 IP 下载测速。
3. 想推 DNS：桌面版里填 Cloudflare API Token（需要 Zone:DNS:Edit 权限）、
   Zone ID、记录名，先点「读取现有记录」，再点「预览变更」，看清改什么，
   最后点「立即推送」。定时自动推送要手动推过一次后才解锁。
4. 想收 Telegram 通知：桌面版里填 Bot Token 与 Chat ID，打开开关，
   点「发送测试通知」确认能收到。

## 常见问题

- 打开是空白：按 F12 看控制台报错；多半是 `renderer/` 下文件没拷全
  （index.html、desktop.js、youxuan-native-android.js、assets/ 缺一不可）。
- 测出来全是超时：检查代理/VPN 是否关了；桌面版走的是本机直连，
  开着代理测的是代理线路。
- 打包后的 exe 被杀毒软件拦：Electron 应用常见误报，点“仍要运行”即可；
  也可以改用 `npm run dist:dir` 的解压版。
- 设置存在哪：`%APPDATA%\在线优选桌面版\desktop-settings.json`
  （Token 都在里面，别发给别人）。
