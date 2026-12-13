# 在线优选桌面版 / Android 版

Cloudflare IP 优选的桌面版（Electron / Windows）与 Android 版（Capacitor），
与网页版（https://hym.hidns.vip/youxuan/）共用同一套界面。

网页版卡在浏览器里，只能用 fetch 计时，测不到真实 TCP 延迟、逐 IP 下载速度
和真实丢包率。桌面版与 Android 版用本机原生代码探测，这些都能测。

功能想法借鉴 CFST-GUI（GPL-3.0）与 MIKASA（CC BY-NC-ND 4.0），
**代码全部原创，一行都没有复制**。同步规则见 [SYNC-RULES.md](SYNC-RULES.md)。

## 目录结构

```
youxuan-desktop/
  main.js / preload.js / probe.js / dns.js / notify.js   Electron 主进程（Windows）
  renderer/                                               渲染器（与 Android 共用）
    index.html        优选页面（网页版 v28 同步：原生探测分支 + 桌面版功能，见 hidden_files/2026-12-04-xingchen-review-log.md 末尾「桌面版 1.3.0 落地」）
    desktop.js        桥接与桌面版功能（下载段、保留过滤、定时、DNS、Telegram、去程路由面板）
    tracehunt.js      去程路由的并发池 / 狩猎记录表 / P0 测试集（纯 JS，node 可直接测）
    youxuan-native-android.js   Android 桥接（Electron 下不生效）
    assets/           地球背景图 + 国旗
  android-app/        Android 版（Capacitor 7，见 android-app/BUILD-ANDROID.md）
  test/               主进程模块测试（node:test，本机回环服务器）
  adapt-renderer.py   把网页版源码适配成桌面版渲染器的脚本（可重复跑）
  SYNC-RULES.md       上游同步规则（CFST-GUI / MIKASA / 以后新借鉴的项目）
  README.md           本文件
  BUILD-WINDOWS.md    Windows 打包与运行指南
```

## 桌面版 v1 功能（相对网页版新增的）

- **真实 TCP 延迟**：每 IP 直接 TCP 建连计时；另有 TLS 握手耗时、/cdn-cgi/trace 追踪（colo/loc）
- **真实丢包率**：TCP 尝试失败次数 / 总尝试次数（不再是浏览器 fetch 的相对比较）
- **逐 IP 下载速度**：四段式测速的第四段，Range 分片 GET，不支持 Range 时回退完整流式 GET
- **四段式测速**：IP 池 → TCP 延迟 → 追踪探测 → 文件下载；关掉下载段就是极速模式（前三段）
- **保留过滤**：丢包率上限（默认 15%）、最低下载速度阈值、地区屏蔽名单
- **任务控制**：暂停/继续（正在跑的探针跑完后停下），终止沿用原来的停止按钮
- **结果**：可排序、可按运营商筛选（13 个三网 ASN）、Top-N 复制、CSV 导出（多 tcp_ms / tls_ms 两列）
- **历史**：保留 30 天、最多 100 次（网页版是最近 8 次）
- **定时任务**：到点自动跑一次优选（应用开着才跑）
- **DNS 推送**：Cloudflare / DNSPod / 阿里云；先读取、再预览变更、最后手动推送；定时自动推送只在手动推过一次后才生效
- **Telegram 通知**：跑完发摘要，可配自定义 API 地址
- **配置导入/导出**：JSON 文件（网页版设置 + 桌面版设置）

v1.1.0 新增：在线自更新——应用内检查更新（桌面版「桌面版」页的应用更新区；
每天最多自动查一次，只查不下载；发现新版由用户确认再下载；下载完校验
SHA256，对不上就丢弃、绝不安装；桌面版新 exe 下载到当前 exe 旁边，由用户
自己关闭旧版、双击新版启动；Android 版校验通过后调系统安装器，用户在系统
界面确认安装）。清单默认地址 https://hym.hidns.vip/youxuan-desktop/updates.json，
见 SYNC-RULES.md。v1.1.0 仍不做的：WebDAV 备份。（1.3.17 起已补，范围收小到「设置 + 最优 IP 列表」，见下。）

v1.3.18 新增（2026-12-13，竞品五件套、离线归属与 BGP 起源、隔离池与来源注册表）：

- **竞品五件套（全端适用子集）**：初测 / 精测双数并列（共享带宽初测仅供参考、独占带宽精测为准）；
  注册地 vs 实际出口并列（Anycast 下 colo ≠ 注册地）；运营商标注 + 延迟方差 σ；复测失败项独立清单 +
  一键完整复测（只测失败 IP、不改候选池）；条目级来源溯源（来源 + 本轮时间）。
- **来源注册表五分类**：`config/source-registry.json` + `registry.js`（官方段 / AS209242 / 已知上游 /
  待验 / 隔离，每条带来源时间戳）；上游准入门挂同一张表；`ci/purity-check.mjs` 输出逐条 PASS/FAIL 清单。
- **离线归属（桌面）**：`attrib.js` 一个模块、三层证据分开——ispip 国内跳归属 / BGP 起源 ASN 预筛 /
  ispip 自检当前运营商（自检不覆盖归属）；BGP 只出起源 ASN、不做逐跳归因；24h / 7 天回退、
  schema 版本号、SHA-256 绑定。
- **traceroute 增强（桌面）**：结果带 `targetHit` / `entryAsn` / `pathAsns`，`routeTargetHit` 终点命中优先排序；
  全端证据分级把入口 ASN / 路径 / 标签分开存与展示（起源 ASN ≠ 路径 ASN）。
- **自定义 SNI / Host / path + CF-Ray 404（桌面）**：只作附加证据（`evidence:"additional"`），
  任何输出路径都不单独产出「真 CF」标签；真 CF 仍只认官方 ips-v4 或 AS209242（+ WS 探针）。
- **CFST-GUI v2.2.8 HTML 源提取 + URL 去重**：HTML 页面自动剥标签后走现有解析器；同一链接成功导入过不再重拉。
- **cfnb 部分同步**：只跟 `BANDWIDTH_NODE_INTERVAL`（`config download.nodeIntervalMs`，默认 0），
  权重与带宽参数不跟（理由见 `docs/upstream-cfnb-contract.md`），基线 `e4674e1b` → `93686242`。
- **隔离池**：linux0922 + luckyops/add.txt + mystvbox+vipmc838 只进隔离观察池，与正式池永不混池。对正式池全量去重后
  定版待测批次 **136 条 = 114 v4（linux0922 11 + luckyops 22 + mystvbox 81）+ 22 v6**；已在正式池的条目标
  `in-formal-pool`（不让 Lei 重测），验纯失败的 4 条 `104.29.*` 标 `blocked` / `purity-failed` 且上游同步不得拉回 pending。
  验纯 155 条 = 通过 151 + 失败 4；去重工具 `ci/isolated-dedupe.mjs`，准入与同步规则 `registry.admissionOf` / `syncStatusOf`。
- **版本**：桌面 1.3.17 → 1.3.18、网页版 v38 → v39、安卓 1.3.5 → 1.3.6（versionCode 10）；
  `updates.json` 保持已发版版本不变，本版不打标签、不发 Release。

v1.3.17 新增（2026-12-08，配置外置、边缘池分离、429 轮换、按线建池、WebDAV 备份与安卓正式签名）：

- **配置外置（P0-1）**：仓库/Web/构建产物路径与运行阈值集中到 `config/`（`config/index.js` + `config/app.json`），
  env 可覆盖、仓库只留安全默认值；新增自定义 eslint 规则 `youxuan/no-hardcoded-paths` 禁绝对路径字面量与
  `WEB_PATH` / `GH_WORKFLOW` / `REPO_ROOTS` 这类本机适配，`ci/test.sh` 跑 `eslint . && npm test`，另有 grep 兜底测试。
- **边缘池分离（P0-2）**：边缘池不再塞进主力候选（粘 15 条就是 15 条候选），池内 IP 单独重测 5 次，
  晋升/淘汰只进结果页「边缘区」，不进 Top N / 导出 / traceTop。
- **429 下载轮换（P1-4，借鉴 CFST-GUI v2.2.8 想法、代码原创）**：下载源返回 HTTP 429 时自动轮换到下一个源
  并重测当前 IP，单源限流不中断整批；轮换日志进本轮日志。拉取 IP 源同样遇 429 直接换源。
- **按线建池（P2-7，联通先行）**：联通榜（162.159.160.235，四轮 +31.0%/+29.4%/+32.5%/+30.6%）、
  电信榜（172.64.229.87，单轮 65ms/+21.7%，待第二轮确认）、移动榜「待补」；每条带实测轮次与优势值，
  联通 / 电信分开展示，结果行带对应榜标签。
- **WebDAV 备份（范围收小）**：只备份设置 + 最优 IP 列表，不备全量历史；地址/账号进配置模板与本机 DS，
  支持手动「立即备份」与跑完按间隔自动备份；设置里的 Token/密码默认脱敏。
- **失败行重跑**：测速结束失败行 > 5 时只对失败行自动重跑一次（最多 1 次，防死循环）；阈值与自动巡检阈值
  同在 `config/app.json` 的 `runtime` 块。
- **安卓 1.3.5（versionCode 9）正式签名**：`ci/android-release-apk.sh` 用 `ANDROID_KEYSTORE_BASE64` /
  `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD` 四个 Secrets 签 Release APK，
  缺密钥直接失败，不再用 debug 签名发版；仓库不存任何 keystore / 密码。
- **版本**：桌面 1.3.16 → 1.3.17、网页版 v37 → v38、安卓 1.3.4 → 1.3.5（versionCode 9）；
  `updates.json` 保持已发版版本不变，本版不打标签、不发 Release。

v1.3.16 新增（2026-12-06，TXT 导出 IPv6 方括号、复制带端口开关、CSV 端口写法、替换式刷新与 DNS 半成功）：

- **TXT 导出 IPv6 统一方括号（P3，Lei 定）**：TXT 里 IPv6 条目从 `2606:4700::1:443#…` 改成
  `[2606:4700::1]:443#…`，与结果行单条复制（`copyAddrOf`）同一口径；五份文件（两份桌面 index.html、
  网页版、安卓 www / assets）的 `exportText` 一起改，CSV 的 `ip` 列仍是裸地址（端口单列）。
- **复制带端口开关（借鉴 CFST-GUI v2.2.7 的「复制带端口」开关 + 剪贴板回退，代码原创）**：导出页新增
  「结果行复制 → 复制带端口（IP:端口）」复选框，默认勾选、跟导出设置一起存本地；取消后结果行复制裸地址
  （IPv6 不带方括号）。剪贴板回退（同步 textarea + execCommand，再兜 Clipboard API）v25 就有，本版不重做；
  上游的「防重复拼接」我们没有对应场景（条目 IP 从不带端口，端口统一来自导出页/条目 port 字段）。
- **CSV 端口写法（借鉴 v2.2.7 的 `export.port_policy`，代码原创）**：导出页「CSV 端口写法」可选
  「独立端口列（默认，保持旧文件格式）」或「与 IP 同列（`IP:端口` / `[v6]:端口`）」；同列时 `port` 列留空、
  表头不变，下游按表头解析不受影响。
- **替换式刷新（借鉴 MIKASA v1.1.1「来源全量刷新改为替换式写入」，默认关）**：优质源卡片新增「刷新方式」。
  选「替换上一轮优质源候选」时，成功刷新后先清掉「上一轮由优质源写入、本轮没再出现」的旧条目再写入，
  避免候选池跨天无限增长；**手动粘贴（paste）、反代榜单（proxy）、狩猎（hunt-p0）来源一律保留**——
  上游是直接覆盖整池，我们刻意不覆盖手动池，所以做成显式可选、默认仍合并。
- **DNS 推送半成功（借鉴 v2.2.7 的 `half_success`，代码原创）**：Cloudflare / DNSPod / 阿里云的推送计划里
  一条失败不再中断后面的目标（分流模式 ct/cm/cu 或 A+AAAA 时能落一部分）；有写入也有失败返回 `half:true`，
  桌面版日志与提示显示「🟡 DNS 半成功：成功 N 条、失败 M 条」，且**不解锁定时自动推送**（避免拿残缺记录自动跑）。
  顺序执行本身就是同目标串行，不需要上游那套并发上限与同目标锁。
- **稳定性说明补齐（P2）**：桌面版页「稳定性复测轮数」的说明注明「黄色档位（60–89%）需设 ≥3 轮才可达，
  默认 1 轮只会出现 0% 或 100%」；默认轮数仍是 1，不改行为。
- **死代码清理（P4）**：两份桌面 `index.html` 里零调用的 `stabilityRoundsVal()` 包装已删（实际轮数由
  `desktop.js` 的 `window.__yxStabilityRounds()` 直读并按 0–5 夹紧）；网页版 `stability*` 纯函数保留，
  供单元测试锁同一套口径，未发现其它多余死代码。
- **评审遗留（F3 / #131）**：README / SYNC-RULES 的 1.3.14 / 1.3.13 历史章节只在行尾补一句指向 1.3.15
  （18 源、`shared-v6-set` 作废），不改历史正文；`test/v1315-review.test.js` ⑦ 的 `.github` 副本不变量
  改用 `updates.json` 的上一发版版本作下界（同时要求「低于当前版本时必须正好等于上一发版版本」），并比较
  去掉头部口径注释后的工作流正文与正本一致——不依赖本机时钟，也不锁死某一版。
- **上游复查（2026-12-06 23:40 CST）**：CFST-GUI v2.2.7 正式版（构建提交 `1566c17`，含 `4137008` /
  `ebe93d4`）；MIKASA 仍是 v1.1.1（稳定性 1.3.15 已同步，替换式写入本版做成可选）；cfnb 自 `e4674e1b`
  （2026-11-29）无新提交；IPDB 原始数据文件无结构变化。未同步的上游项与理由见 SYNC-RULES 1.3.16 章节。
- **版本**：桌面 1.3.15 → 1.3.16、网页版 v36 → v37、安卓 1.3.3 → 1.3.4（versionCode 8）；
  `updates.json` 的 windows（1.3.15）与 android（1.3.3）条目保持已发版版本不变，本版不打标签、不发 Release。

v1.3.15 新增（2026-12-06，删 joname1 v6、上游归组、稳定性复测与停止保留结果）：

- **删 joname1 v6（优质库实时源 19 → 18，Lei 定）**：它与 LeilaoMi v6 完全重叠（1.3.14 实拉 39 vs 39、
  交集 39），只留 LeilaoMi 一个入口；`QUALITY_SOURCES`、`fetchQualitySource` 分支、`JONAME_V6_URL`
  常量与面板文案（桌面 / 网页版 v36 / 安卓 1.3.3）一起清掉，`README.md` / `SYNC-RULES.md` 同步改口径。
- **上游归组**：`QUALITY_UPSTREAM_GROUPS` 只留两组——`leilaomi` 与 `cml090227` 同一个上游组（`leilaomi-cml`），
  `lzj` 单独一组；1.3.14 的过渡键 `shared-v6-set` 随 joname1 v6 移除一并作废。
  只影响 `/24` 精简的「多源交叉」打分，各源拉取与源健康照常独立。
- **wetest 解析严格度对齐**：桌面与网页版统一为 `ip && op`——必须同时拿到 IP 与已识别的运营商才收，
  只有 IP 的行跳过（它进不了三网分线）。
- **cfyes 防御性 toUpperCase**：上游 `line` 字段大小写会波动（出现过小写 `cm` / `cu` / `ct`），
  解析时统一 `toUpperCase`，不让格式波动变成漏匹配。
- **cfhub national v4 的 published 硬跳过保留**：`published !== true` 与 `isp === "national" && family === 4`
  两道跳过一行未动（本版只加测试锁住）。
- **稳定性复测（借鉴 MIKASA v1.1.1 的想法，代码原创）**：下载测速通过的候选再短期延迟复测
  `stabilityRounds` 轮（默认 1，0 = 关，最多 5），行内显示「稳定 x%」= 成功轮数 / 总轮数；
  只作展示与参考，**不改**保留名单、排序与导出判定。桌面版页可调轮数；网页版没有下载段，候选恒为空、整段跳过。
- **手动提前终止保留结果（借鉴 CFST-GUI v2.2.7-preview.1 的想法）**：筛选 / 精测 / 下载 / 稳定性 / WS 任一段
  手动停止后，已测完的结果照常定版（排序、统计、保留名单、导出都按已测数据算），结果页顶部提示
  「已手动停止……可直接复制 / 导出」；本轮仍**不写历史、不发通知、不自动推 DNS**（v25 定下的口径不变）。
- **结果复制默认带端口**：结果行的复制按钮复制 `IP:端口`（条目自带端口优先，没自带用导出页默认端口，
  IPv6 按 `[v6]:端口` 包方括号）；TXT 导出原本就带端口。
- **版本**：桌面 1.3.14 → 1.3.15、网页版 v35 → v36、安卓 1.3.2 → 1.3.3（versionCode 7）；
  `updates.json`（windows 1.3.14 / android 1.3.2）与 `.github/workflows/ci-and-build.yml` 都不动，
  本版不打标签、不发 Release。
- **未同步的上游新功能**：MIKASA v1.1.1 的「来源全量刷新改为替换式写入」本版没做——它会覆盖用户
  手动粘贴的候选池，语义要单独拍板，留待下一版评估。

v1.3.14 新增（2026-12-06，清理 COMMUNITY_SOURCES + 双端对齐 + 实拉核实）：

- **社区聚合移除两个源（Lei 2026-12-06 03:10 定）**：`svip-s/cloudflare_ip` 实测 0/382 真 CF（全是反代），
  `joname1/BestCFip` 的 `ipv4.txt` 是 LeilaoMi top200 的真子集——两者从桌面端与网页版的
  `COMMUNITY_SOURCES` 同步移除，卡片副标题从「七个社区公开源聚合」改为「五个」。
- **`8.6.112.47` 不放宽、不加白名单**：它属 AS13335（`8.6.112.0/24`，RIPEstat 2026-12-06 核实）
  但不在已发布的 `ips-v4` 列表里，`isTrueCfIp` 维持段过滤拦截，代码注释与 SYNC-RULES 都记一笔。
- **网页版与桌面端对齐**：`fetchQualitySource` 的 `cfyes` / `vps789` 分支在 0 条时不再抛错（记「获得 0 个」），
  `wetest` 的 0 行报错文案两侧统一；两种 `isTrueCfIp` 输入形态（字符串 CIDR 与 `{cidr}` 对象）都接；
  优质库日志统一 `优质 IP 库 <源名>…` 前缀、单源失败统一 `warn`、段过滤数字统一「获得 N 个，段过滤掉 M 个」（N 为过滤前条数）。
- **joname1 v6 与 LeilaoMi v6 完全重叠**：2026-12-06 实拉 39 行 vs 39 行、交集 39（前者是后者真子集）；
  源保留作冗余，但 `/24` 精简的「多源交叉」打分按同一个上游组算（中性键 `upstream:"shared-v6-set"`），不重复记分。（1.3.16 补记：1.3.15 起 joname1 v6 已整条移除，实时源 19 → 18，`shared-v6-set` 随之作废；本段是 1.3.14 当时的历史口径。）
- **CleanIP「全网」不是四列并集**（实拉核实）：118 张卡与四列的 66 个地址交集为 0，其中 34 个不在
  官方 `ips-v4` 内；继续严格跳过。
- **版本**：桌面 1.3.13 → 1.3.14、网页版 v34 → v35、安卓 1.3.1 → 1.3.2（versionCode 6）；
  `updates.json` 的 windows（1.3.13）与 android（1.3.1）条目保持已发版版本不变，本版不打标签、不发 Release。

v1.3.13 新增（2026-12-06，接入 v6 池 11 项新源 + IP 库精简去重）：

- **11 项新源（优质 IP 库实时源 7 → 19）**：LancelotRar top400、LeilaoMi top200 + carrier 三列表
  （CT/CU/CM）、麒麟 uouin、vvHan v4+v6、辣子鸡 lzj（三者只走 `bestcf.pages.dev` 镜像）、
  yuanxiawan 两个文件、IPDB 官方优选 API、CMLiussss `addressesapi.090227.xyz` 三端点
  （走与内置 cf.090227.xyz 同款 `normalizeCf090227` 归一化）、joname1 v6（只接 v6）、
  CleanIP 分列精选、cfhub 分线路池 API、NiREvil v4 JSON。
- **CleanIP 解析器**：按实际 HTML 结构（`node-card` + `badge-isp` 分组）只取电信 / 联通 / 移动 / IPv6
  四个分列精选子集，**严格跳过「全网」聚合分组**（混着 29 条云厂商非 CF IP），再统一过 `isTrueCfIp`。
- **cfhub**：只取 `published === true` 的池（跳过 `other` 与 `national` v4），标签拼
  `IP#cfhub-<isp>-v<family>`；`median_ms` 是多探针 ECH 握手中位值，**只作跨线参考，不当本线延迟**。
- **NiREvil v4**：取 `ip` + `colo` 拼 `IP#NiREvil-<colo>`，段外地址（如 8.6.112.47）由段过滤拦下。
- **`.0` 网段地址清洗**：解析与入池两道拦住 IPv4 末段 `.0`（如 172.64.229.0），单独计 `netZero`，不进池。
- **`invalid` 统计去噪**：速度 / 延迟 token（`4.82mb/s`、`158.08ms`）、域名（`bestcf.pages.dev`）、
  更新标记（`Upd20261205_13:32`）、版本号不再计入 `invalid`，只留真无效 IP。
- **`/24` 抽样精简**：多源汇总入池前每个 IPv4 `/24` 最多保留 2 个代表 IP（可选 1 个 / 关闭全量），
  打分优先多源交叉出现 + 带分线标签，IPv6 全保留；日志打印精简前后数量。
- **网页版 v34**：同一批解析器与当时 19 个实时源同步进 `youxuan/index.html`（1.3.15 起 18 个：joname1 v6 已移除）；浏览器跨域受限的源
  （CleanIP / cfhub / bestcf.pages.dev / ipdb.api / addressesapi）走「直连 → allorigins 中转」兜底，
  仍失败就跳过该源并记在源健康里。
- **安卓 1.3.1（versionCode 5）**：`ci/sync-android-www.py` 生成 www。
- **版本**：桌面 1.3.12 → 1.3.13、网页版 v33 → v34、安卓 1.3.0 → 1.3.1；`updates.json` 的
  windows（1.3.11）与 android（1.2.0）条目保持已发版版本不变，本版不打标签、不发 Release。

v1.3.12 新增（2026-12-05，评审收尾 + 网页版 v33 + 安卓 1.3.0）：

- **嵌入式 IPv4 拦截（用户定口径）**：`parsePoolText` 对 `::ffff:1.2.3.4` 这类 IPv4-mapped /
  IPv4-compatible IPv6 写法（含 `[::ffff:1.2.3.4]:443`、带 `#标注`）直接拦截，计入
  `invalid` + `invalidV6`；不再落到后面的「IPv4 子串回退」把尾巴 `1.2.3.4` 抠进候选池。
  桌面渲染器与网页版 v33 同口径。
- **P2-1（TCP 生产路径断言）**：新增一条不注入 `hasNexttrace` 的用例，走真实探测（`nexttrace --version`
  全 ENOENT）确认选 TCP 且未装 nexttrace 时零追踪命令（无 `--json` / `--tcp` / `tracert` / `traceroute`），
  且不降级 ICMP。
- **P3-1（清理冗余字段）**：`tracehunt.js` 的 `recordRow` 删掉无人读取的 `reachedTarget`
  （是否到达终点只用 `lastMs` 判），两份副本同步。
- **P3（空源 200 按失败处理）**：`fetchQualitySource("yilovezy")` 四文件均 200 但有效条目为 0 时抛错，
  不再静默记「获得 0 个」当成功。
- **`CF_IPS6_CIDRS` 快照可见性**：`fetchQualityLive` 开头打印 IPv6 官方段快照日期与段数（2026-12-05 · 7 段）；
  某源 v6 候选被段过滤全部筛掉、或部分未命中已知段时各记一行提示日志。
- **网页版升 v33**：`youxuan/index.html` 同步 1.3.11 的 IPv6 解析器（含本次 `::ffff:` 拦截）、
  `CF_IPS6_CIDRS` 七段与 `ipv6InCidr`、浏览器探测的方括号 URL（与 vless/trojan 节点链接）、
  `liaowan001` 与 `yilovezy`（含 `ip_pool.csv`）两个实时源；补回缺失的 `normalizePort` / `resolveProbePort`
  （v32 已有调用但没定义，会让「开始优选」直接抛 ReferenceError）。
- **测试清理**：`test/v30-phase2.test.js` 的版本标题跟进；`test/v1311-sources.test.js` 的
  「缺组」样本、真实空行 CSV 样本、`/29` 下界 `2a06:98bf::1` 断言补齐。
- **工作流正本头部**：`ci/workflow-ci-and-build.yml` 头部改成「通用 + 当前版本」口径，
  发版前仍需人工整份覆盖到 `.github/workflows/ci-and-build.yml`。
- **安卓 1.3.0**：`android-app/android/app/build.gradle` 的 `versionName` 1.3.0 / `versionCode` 4，
  跑 `ci/sync-android-www.py` 同步 www。
- **版本**：桌面 1.3.11 → 1.3.12、网页版 v32 → v33、安卓 1.2.0 → 1.3.0；
  `updates.json` 的 windows 与 android 条目**保持已发版版本不变**（1.3.11 / 1.2.0），
  本版不打标签、不发 Release。

v1.3.11 新增（2026-12-05，IPv6 方括号解析 + v5 两个新数据源）：

- **IPv6 候选解析（解析器首次真正支持 v6）**：`parsePoolText` 认 `[2606:4700::1]:443#EDU-v6-HKG`、
  `[2606:4700::1]#标注`、`2606:4700::1#标注`、裸 IPv6 四种写法（方括号会剥掉，端口只在方括号后可带），
  按 RFC 5952 规范成压缩小写形式做去重与显示；`[104.18.39.241]:8443` 这种方括号 IPv4 也认。
  写坏的 v6（半截方括号、缺组、v6 CIDR）仍记 `invalidV6`，不再静默吞掉。浏览器 fetch 回退探测与
  vless/trojan 节点链接用 `urlHostOf` 给 v6 地址包方括号（`https://[2606:4700::1]:2053/...`），
  否则 URL 非法、探测必失败。资产、边缘池、手填 IP 读回也不再按 `isIPv4` 一刀切。
- **真 CF 校验补 IPv6**：`CF_IPS6_CIDRS` 内置 Cloudflare 官方 ips-v6 的 2026-12-05 快照
  （2400:cb00::/32、2606:4700::/32、2803:f800::/32、2405:b500::/32、2405:8100::/32、
  2a06:98c0::/29、2c0f:f248::/32），`isTrueCfIp` 加 v6 分支与按位比较的 `ipv6InCidr`；
  不加这层，v6 候选会被「真 CF 段过滤」整批筛掉。
- **v5 新源 ①（liaowan001/cf-best-ip）**：三网优选 `三网优选.txt`（`IP:443#CleanIP优选 | 电信 | 48ms`），
  进「优质 IP 库 → 实时源并合并」，行里的电信/联通/移动进来源分线标签。
- **v5 新源 ②（yilovezy/cf-best-ipv6）**：一次拉四个文件——`best_ips.txt`（v4 行文本）、
  `mobile_ips.txt` / `cernet_ips.txt`（v6 裸列表）、`ip_pool.csv`（带表头 CSV，v4+v6 混排）；
  新增 `parseIpPoolCsv`（BOM、引号字段、表头不当 IP、Colo→地区码、Network=mobile→CMCC），
  单文件失败只记日志、其余照常合并，四个都失败才报错。
- **不纳入**：countrymerge、BonXxe1 这类纯 CF 率过低的弱源。
- **版本**：桌面 1.3.10 → 1.3.11（package.json、package-lock 顶层、两份 index.html 徽标）；
  网页版仍 v32（同款解析器待 v33 同步）、安卓 www 跟着渲染器同步（未重建 APK）。
  `updates.json` 的 windows 条目**故意仍留 1.3.9**，等推 v1.3.11 标签时由 release job 回写；
  本版不打标签、不发 Release。

v1.3.10 新增（2026-12-05，终点延迟止血 + TCP 路由 + 第 12 列 by_slot + 1.3.9 P3 收尾）：

- **终点延迟严格校验（止血：手机流量线上数据污染）**：`tracehunt.js` 的 `lastHopMs(hops, targetIp)`
  不再「从最后一跳往前找第一个有数字的跳」，而是**只认目标 IP 自己那一跳**（存在
  `h.ip === targetIp` 且有有效 RTT）。目标被手机流量过滤、不回应 ICMP 时返回 `null`：面板与导出显示
  「—」，备注标「未达终点」，该样本**不写入 latencies**、不参与抖动计算。热点网关
  （192.168.43.1，2ms）或中途跳（约 35ms）再也不会被当成终点延迟。中间跳的路由分析照旧保留。
- **TCP 路由追踪模式（治本：绕过移动网络 ICMP 过滤）**：去程路由面板新增「探测」选择——
  ICMP（默认）/ TCP（需 nexttrace，绕过手机流量过滤），单 IP 验路由与批量验路由都生效。
  `protocol: "tcp"` 时调用 `nexttrace --json --tcp -p 443 -m <跳数> <目标>`；
  **没装 nexttrace 直接报 `tcp-needs-nexttrace`**（提示 `winget install nxtrace.nexttrace` 或切回
  ICMP），nexttrace 跑不出跳时报 `tcp-no-output`，**两种都不静默降级成 ICMP**。
- **CSV 第 12 列「分时段命中」（用户已拍板）**：前 11 列名称与顺序完全不变，末尾新增
  `{"晚高峰":2,"深夜":1}` 这样的 by_slot 紧凑 JSON（没有命中是 `{}`）。导出后不用解析中文备注，
  直接 JSON.parse 就能算各时段命中数与 `crossSlotHit`。面板表格同步加到 12 列。
- **1.3.9 终审 P3 收尾**：D2/D3——`finishRouteRun` 把 `__error` 判定移到「已验完的值原样保留」
  之前，并把 `cur.loading` 但 `jobRes` 里已有正常结果的情况写回面板；D4——`desktop.js` 无
  `tracehunt.js` 模块的兜底分支在取消时按 `completed` 序号清掉旧 loading / 旧值；D5——
  `ci/workflow-ci-and-build.yml` 头部注释改成 1.3.10 口径。
- **版本**：桌面 1.3.9 → 1.3.10（package.json、package-lock 顶层、两份 index.html 徽标）；
  网页版仍 v32、安卓仍 1.2.0。`updates.json` 的 windows 条目**故意仍留 1.3.9**，等推 v1.3.10
  标签时由 release job 回写真实 version/URL/SHA；本版不打标签、不发 Release。

v1.3.9 新增（2026-12-05，按《1.3.8 评审终审日志》的 P1/P2 条件项）：

- **抖动列改成三元组 + 滚动窗口（P1）**：分组键从 (ip, line) 改成 **(ip, line, period)**，
  跨时段绝不混算；每组只取**最近 10 次**有效成功样本（`lastMs` 是数字的，按追加/时间顺序
  取最后 10 条）算样本标准差（分母 n−1），窗口内样本 < 2 显示「—」。评审实算：晚高峰
  [290,300,310] 与深夜 [190,200,210] 各自 sd=10，六数混算 sd≈55.5（差 5.5 倍）；n=2 时
  跨时段 [300,200] 混算 70.7、同时段 [300,310] 只有 7.07——这就是以前抖动列会把正常
  IP 判成「不稳定」的原因。修好后抖动列才可以拿来判稳定。
- **命中次数补结构化 by_slot（P2）**：聚合结果给每个 (ip, line) 一份
  `{ total, by_slot, last_hit_slot }`（`total` 是命中次数、不是测量次数；`by_slot` 是
  `{ 晚高峰: 2, 深夜: 1 }` 这样的分时段命中表；`last_hit_slot` 是最近一次命中的时段）。
  行对象带 `hitSummary`、`crossSlotHit`（判定式：≥2 个时段各有命中且命中 ≥2 次）、
  `hitPeriodCount`；备注里的累计句改成带分时段分布，如
  「累计 3 次测量（2 个时段），命中 2 次（分时段：晚高峰 2）」与
  「…（分时段：晚高峰 1、深夜 1；跨时段命中）」——同一时段 2 命中与跨时段各 1 命中
  不再出现同一句话（评审的碰撞对子 A/B）。RECORD_COLUMNS 仍是 11 列，by_slot 走备注列，
  CSV / Markdown 与面板都能直接看出分布。
- **测试补齐**：新增 `test/v139-hunt.test.js`（三元组、10 次窗口、n<2、A/B 碰撞对比、
  `by_slot` 在 CSV/MD 的体现、`__error` 行为级）；`traceList` 的收尾对齐抽成
  `tracehunt.finishRouteRun()`，用真实 `runPool` 抛错跑行为级用例：产出
  `{ ok:false, error:"trace-exception:…" }`、回一条置信度「追踪失败」的样本、且不会被
  标成「未验（已停止）」。v138 那份测试里把旧混算口径固化成期望的三个用例已按新口径改写。
- **版本**：桌面 1.3.8 → 1.3.9（package.json、package-lock 顶层、两份 index.html 徽标）；
  网页版仍 v32、安卓仍 1.2.0（未重建）。`updates.json` 的 windows 条目**故意仍留 1.3.8**，
  等推 v1.3.9 标签时由 release job 回写真实 version/URL/SHA；本版不打标签、不发 Release。

v1.3.8 新增（2026-12-05，终审日志收尾 + 更新器吃系统代理）：

- **狩猎记录表补「抖动」「命中次数」两列（共 11 列）**：对齐《三网精品狩猎方案》§3.4 的
  `IP/前缀 · 线路 · 时段 · 跳数 · 出境跳 · 优质ASN · 置信度 · 终点延迟ms · 抖动 · 命中次数 · 备注`。
  每次追踪都留一条测量明细（不合并覆盖），持久化在本机设置 `DS.huntSamples`（上限 1000 条）；
  按 (IP, 线路) 聚合：抖动 = 全部成功终点延迟的**样本标准差**（分母 n−1，保留 1 位小数，
  样本 < 2 显示「—」），命中次数 = rule C 命中的累计次数（跨时段累加）。面板新增 11 列表格
  （显示最近 200 条，导出含全部）、「新一轮」「清空记录」按钮；CSV 保持 UTF-8 BOM + CRLF + 转义，
  Markdown 保持管道符转义。
- **AS23764 纠偏**：它是中国电信国际（CTGNet）的国际骨干 ASN，不再当国内普通段跳过，
  可以作为出境跳/境外段（tier=other，不算 CN2/CUII/CMIN2 命中）；只给 org 时也按
  `CTGNet / China Telecom Global` 认出，不会被「China Telecom」规则误判成 163。
- **应用内更新走系统代理**：`updater.js` 在 Electron 主进程优先用 `electron.net.request`
  （Chromium 网络栈，自动读 Windows 系统代理），非 Electron / 测试注入 `forceNode` 时回退
  Node `https/http`。两条路径规则一致：重定向 ≤ 5 次、只收 200、空闲超时、字节上限、
  下载后 SHA256 严格校验、失败删 `.part`。解决国内开代理仍直连 GitHub 被 `ECONNRESET` 的问题。
- **收尾**：`__error` 同步抛错不再被误标成「未验（已停止）」，改为「追踪失败」；
  私钥扫描测试改为递归全仓（跳过 node_modules/.git/dist 等）；工作流正本头部说明 1.3.8 状态；
  修正多处滞后测试描述。

v1.3.3 新增（网页版 v30 同步 + WS 握手探测接线，2026-12-04）：超时语义修正（探测失败只计丢包、不进延迟样本）；边缘池（3 次里失败 1 次的下轮强制重测，精测多测 2 次；重测 5 次失败 ≤1 次晋升、不受丢包上限限制，失败 ≥2 次淘汰）；两级标签（推荐/可用/未验证真 CF/WS 未通过/边缘·待重测，推荐按同组可用 IP 延迟中位数判定）；WS 握手探测接进优选流程（下载段之后、定稿之前，对保留名单前 30 个做，SNI=隧道域名、空 VLESS 头，502/521 记隧道问题不扣分）。安卓版仍 1.1.0（未重建）。

v1.3.2 新增（优质 IP 库，2026-12-04）：来源页新增「优质 IP 库」卡片：内置 481 个真 Cloudflare IP（2026-12-04 静态快照，一键合并）；5 个分运营商实时源（DustinWin/BestCF、微测网、CloudFlareYes、VPS789、cf.090227.xyz，顺序拉取、任一失败记 partial 不中断其余）；实时源进池前统一过真 CF 段过滤（官方 ips-v4 或 AS209242 Spectrum 段，含 188.164.248.0/24），拿不到官方段时不过滤、状态注明；cf.090227 的 #CF 标签先归一化（否则解析器误读成中非）；运营商标签（CTCC/CUCC/CMCC）是来源方自测分组，进池先归未知地区。解析器、探测、评分逻辑未动。安卓版仍 1.1.0（未重建）。

v1.3.1 新增（总览面板补齐，2026-12-04）：总览「优选参数」面板补上网页版 v28 已有的 6 个输入——丢包率上限（默认 15%）、保留最低下载（空 = 不限）、测速端口过滤（默认仅 443）、抖动权重（默认 0.5）、丢包权重（默认 8）、下载加分封顶（默认 80），标签、默认值、选项与网页版一致；三处（总览面板 / 设置页 / 桌面版页）经桌面设置 DS 互为镜像，改一处另两处跟着变，默认值下过滤与评分行为与 1.3.0 一致。探测、过滤、评分逻辑未动。安卓版仍 1.1.0（未重建）。

v1.3.0 新增（网页版 v26 + v27 + v28 同步，2026-12-04）：IPDB 换成三个 raw 列表（bestproxy%26country / proxy / bestcf，逐文件拉取、部分失败记 partial，旧 ipdb.api.030101.xyz 社区源已下线）；万能解析器（JSON / JSONL / IP:端口#地区 / CIDR 带地区 tag / 中文名 / emoji 国旗，仍只 IPv4）；评分权重可调（抖动×0.5 / 丢包×8 / 下载封顶 80ms，桌面版页可改）；落地协议栈标签（IPv4 / IPv6 / 双栈，bare IP 不算双栈证据）；端口前置过滤（默认 443，0=不限）；源拉取重试（2 次、800ms 间隔）与总时限 60s；评分分项（scoreParts + 排名行分项文案）；节点链接生成失败给具体原因（5 种）；CSV 加 download_src 列、下载列走 dlValueOf；备注只有线路速度时标“(线路)”；空拉取记 empty 卡片“无新增”；写状态失败 toast、collectState 空值保护、榜单刷新裁剪 pxLocal、批量存资产 note 留空。另修桌面版评审 B1–B10：DNS 推送裸前缀归一化比对（update 路径恢复，重复建记录不再发生）、minDl 只认逐 IP 速度、DNS 推送按地址族选 A/AAAA（v4+v6 各推一个）、fetch 加 15–30s 超时、预览失败后推送按钮按 lastPlan 恢复、buildPlan 比 ttl 并预警重复记录、阿里云分页拉全量、下载回退重计时 + 206 短分片校验、下载段先过保留过滤且失败计 done、更新检查失败不写 lastUpdateCheckAt。自动更新原样保留（见下）。原生逐端口探测未做——等 Lei 拍板。

v1.2.0 新增（网页版 v25 同步，2026-12-04）：综合评分（延迟中位数 + 抖动×0.5 + 丢包×8ms/% − 下载加分封顶 80ms，下载速度优先取原生实测 r.dl）；抖动样本不足返回 null 不编造；精测名单先按延迟上限×1.2 预过滤；跳过历史连续差 IP；精测 Top-20 稳定两次提前收尾；全序比较器（平局按 IP 决胜）；日志计数只对已启用地区计；历史只留最近 30 天（pruneRuns）；地区白名单补齐（桌面版以前只有黑名单）；下载段里点停止不再把本轮写入历史。自动更新原样保留（见下）。

## 网页版功能（原样保留）

三网运营商筛选（13 个 ASN）、四种排序（综合质量/低延迟/高下载/低丢包）、
丢包测量、按地区 Top-N 导出、1024 精测池、localStorage 保存、250 国旗、深色界面。

## 快速开始

- Windows：见 [BUILD-WINDOWS.md](BUILD-WINDOWS.md)
- Android：见 [android-app/BUILD-ANDROID.md](android-app/BUILD-ANDROID.md)
- 开发运行：`npm install` 后 `npm start`（需要能跑 Electron 的电脑）
- 测试：`npm test`（92 个测试，本机回环服务器 + mock，不依赖外网；含 v25 同步定向测试 22 个、v26/v27/v28 同步定向测试 31 个 + updates.json 草稿校验 1 个）

## 安全与隐私

- 密钥（Cloudflare Token、DNSPod Token、阿里云 Key/Secret、Telegram Bot Token）
  只存在本机：Windows 是 userData 下的 `desktop-settings.json`，
  Android 是应用私有 SharedPreferences。不会上传，不会写进聊天记录。
- 探测用的 TLS 连接对裸 IP 用了 `rejectUnauthorized:false`（证书是按域名签的，
  裸 IP 握手必须关掉校验才能完成），只用来拉 `/cdn-cgi/trace` 与公开测速文件，
  不传输任何敏感数据。不要把这个做法用到登录、支付等场景。
- DNS 推送永远先预览再手动确认；自动推送只在手动推过一次后才生效，分流模式不自动推。

## 已知限制（实话）

- 沙箱里测不到真实探测数字：沙箱出口 TCP 会被代理拦截、TLS 会被中间人，
  所以 `npm test` 只测逻辑与本机回环，不测公网 IP。真实延迟/下载/丢包
  必须在 Lei 自己的网络上跑才有意义。
- 沙箱没有显示器，Electron 界面在这里跑不起来；Windows 打包需要
  在 Windows 或能跑 electron-builder 的机器上做（见 BUILD-WINDOWS.md）。
- Android 没有 APK：沙箱没有 JDK / Android SDK，只能在装了 Android Studio
  的电脑上编译（见 android-app/BUILD-ANDROID.md）。
