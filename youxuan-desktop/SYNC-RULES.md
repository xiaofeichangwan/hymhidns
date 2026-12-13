# 同步规则（SYNC-RULES）

> 立规矩的人：Lei，2026-12-03（2026-12-03 晚扩展：覆盖所有借鉴项目，不只 CFST-GUI 与 MIKASA）。
> **规则：我们借鉴功能想法的任何项目（CFST-GUI、MIKASA，以及以后新借鉴的任何项目）发布新版本时，把适用的新功能同步进我们的合并应用（桌面版 / Android 版优先，网页版能用的也同步），一个都不要漏。**
> 新借鉴一个项目时，先把它登记到下面“借鉴项目登记”一节，再按同样规则跟进。

## 上游项目

| 项目 | 仓库 | 许可证 | 用途 |
|---|---|---|---|
| CFST-GUI | https://github.com/axuitomo/CFST-GUI | GPL-3.0 | 桌面测速工具（Wails + Vue + Go），我们桌面版的功能来源 |
| MIKASA-OPTIMIZER | https://github.com/guyue1337/MIKASA-OPTIMIZER | CC BY-NC-ND 4.0 | 桌面优选工具，网页版的功能来源 |
| IPDB | https://github.com/ymyuuu/IPDB | MIT | Cloudflare IP 库（优选反代 IP / 优选官方 IP 原始列表），我们的数据源 |
| cfnb | https://github.com/xinyitang3/cfnb | MIT | 全自动 Cloudflare 优选工具（Python），功能想法来源 |
| sinspired/CloudflareBestIP | https://github.com/sinspired/CloudflareBestIP | GPL-3.0 | 第 5 个「思路源」（2026-12-13 Lei 批准）：起源 ASN 预筛、traceroute ASN 排序、证据分级、SNI 探测、来源注册表结构 |

## 版权红线（不可违反）

- **只借鉴功能想法，绝不复制代码。** CFST-GUI 是 GPL-3.0，MIKASA 是 CC BY-NC-ND 4.0（禁止演绎/再分发），
  两个都不允许把它们代码抄进我们的项目。所有代码都必须是我们自己写的原创代码。
- IPDB 与 cfnb 均为 MIT 协议，同样只借鉴想法、不搬代码；IPDB 只用它的公开原始数据文件（bestproxy.txt / bestcf.txt），不用它的 API 服务。
- 看它们的 README / releases / 界面截图来理解功能怎么做，功能描述可以写，代码一行都不能搬。
- 我们项目里不要出现它们仓库的源码文件。
- **sinspired/CloudflareBestIP（GPL-3.0）的数据表一条都不能用，尤其是它的官方 CIDR 表——已确认被 ipinfo 数据污染：
  27,443 条 / 530 万地址 vs Cloudflare 官方 152 万，膨胀 3 倍以上。真 CF 永远只认 Cloudflare 官方
  `ips-v4` / `ips-v6` 实拉结果与 AS209242，**绝不采纳 sinspired 的「官方段」判定**，也不把它表里的条目当验纯依据。**

## 借鉴项目登记

新借鉴一个项目时，先登记在这里（项目名、仓库、许可证、借了哪些功能想法），再按同样规则跟进。
只借鉴想法，绝不复制代码。

| # | 项目 | 仓库 | 许可证 | 借鉴的功能想法 | 首次登记 |
|---|---|---|---|---|---|
| 1 | CFST-GUI | https://github.com/axuitomo/CFST-GUI | GPL-3.0 | 四段式测速、丢包上限、地区允许/屏蔽、下载阈值、定时跑、DNS 推送、Telegram 通知、手动提前终止保留结果、复制带端口（1.3.16 起可开关）、CSV 端口写法、DNS 半成功通知等（见下“上次同步基线”） | 2026-12-03 |
| 2 | MIKASA-OPTIMIZER | https://github.com/guyue1337/MIKASA-OPTIMIZER | CC BY-NC-ND 4.0 | 下载测速数量、按下载速度 Top-N 导出、1024 精测池、四种排序、阶段统计、下载测速候选的稳定性复测、来源全量刷新改替换式写入（v1.1.1；我们做成可选、默认关） | 2026-11-26（网页版）；2026-12-03（桌面版继承） |
| 3 | IPDB | https://github.com/ymyuuu/IPDB | MIT | 数据源：bestproxy.txt（优选反代 IP）与 bestcf.txt（优选官方 IP）作为 IP 来源页新数据源；只拉公开原始文件，不用其 API | 2026-12-03 |
| 4 | cfnb | https://github.com/xinyitang3/cfnb | MIT | 万能解析器（中文国名、emoji 国旗、JSON）、评分权重可调、落地协议标签 + DNS 推送过滤、端口前置过滤、源拉取重试 | 2026-12-03 |
| 5 | sinspired/CloudflareBestIP | https://github.com/sinspired/CloudflareBestIP | GPL-3.0 | 本地 BGP 起源 ASN 预筛（24h/7天缓存 + SHA-256 绑定）、traceroute 逐跳 ASN 与 routeTargetHit 排序、证据分级文案（入口/路径/标签分开）、自定义 SNI/Host/path + CF-Ray 404、来源注册表五分类结构（只借结构不借数据）；ProxyIP 暂缓专题、Mihomo 只借概念、解锁检测不采纳 | 2026-12-13 |

## 怎么做同步

1. 做相关工作（改优选、加功能、修 bug）之前，先打开登记表里每个项目的 releases 页，看有没有新版本：
   - https://github.com/axuitomo/CFST-GUI/releases
   - https://github.com/guyue1337/MIKASA-OPTIMIZER/releases
   - https://github.com/ymyuuu/IPDB/releases（IPDB 无 releases、无 tags，改为看提交记录 / 原始数据文件是否更新）
   - https://github.com/xinyitang3/cfnb/releases（cfnb 同样无 releases，改为看提交记录）
   - https://github.com/sinspired/CloudflareBestIP/releases（第 5 个思路源，2026-12-13 登记）
   - 以后新登记的项目同理。
2. 对新版本的每个新功能逐条过一遍，判断：
   - 桌面版能不能用 → 能用就加进桌面版；
   - 网页版能不能用（浏览器做得到）→ 能用也同步进网页版（走正常的网页版部署流程）；
   - 两边都做不到 → 记下来为什么做不到，不要默默跳过。
3. 改完后更新下面“上次同步基线”一节：新版本号、同步日期、同步了哪些、哪些没同步及原因。

## 上次同步基线

### CFST-GUI：v2.2.6（2026-12-03 查到，构建提交 39c76869ae230dfa57b06c5fa93b529f8daf79fb）

v1 桌面版融合的功能（以 v2.2.6 当时 README 的功能清单为准，想法借鉴、代码原创）：

1. 四段式测速：IP 池 → TCP 延迟 → 追踪探测（/cdn-cgi/trace，解析 colo/loc）→ 文件下载速度；极速模式跑前三段，完整模式加下载段。
2. 丢包率上限过滤（默认 15%，最高 100%）、地区码允许/屏蔽名单、下载速度阈值过滤。
3. 结果可排序、可分页、可按 IPv4/IPv6 与国家/地区筛选；本地历史保留 30 天（按 IP 去重，最新为准）；Top-N 复制 IP。
4. 任务控制：终止运行中/暂停中的任务；暂停支持。
5. 输入源：远程 URL、本地文件、手动输入；逐行清洗，跳过空行与 `#` 注释；解析 IP/CIDR 与域名（域名用系统 DNS 解析）；候选抽样（遍历 + MICS 风格抽样）；候选池上限。
6. 探测设置：并发、超时、有效状态码、地区允许/屏蔽、测速时长、速度依据；0 = 不限制；冲突值要提示。
7. 导出：CSV 导出（result.csv）；文件下载用 HTTP Range 分片 GET，不支持 Range 时回退完整流式 GET；默认下载地址 https://speed.cloudflare.com/__down。
8. DNS：只读读取 Cloudflare DNS 记录（官方 API，按 Zone / 记录名 / 子域名，筛 A/AAAA）；推送最快 IP 到 DNS（Cloudflare API Token + Zone ID + 按运营商分流规则；IPv4 → A，IPv6 → AAAA）；DNSPod 与阿里云 DNS 推送为可选。
9. 定时自动跑 + 跑完自动推送（定时器，可配间隔）。
10. 跑完 Telegram Bot 通知（bot token + chat id，默认关闭）。
11. 配置导入/导出（JSON 文件）；设置只存本地。

v1 明确不做的（以后同步时再评估）：WebDAV 备份。

### CFST-GUI：v2.2.6 → v1.1.0 补齐（2026-12-04）

- **在线自更新已实现（v1.1.0）**：原来 v1 明确不做的一项，现按 Lei 2026-12-03
  的要求补上。做法是自己的更新清单（manifest JSON），不是 GitHub Releases：
  清单默认地址 https://hym.hidns.vip/youxuan-desktop/updates.json（可配），
  每平台一条 { version, downloadUrl, sha256, releaseNotes, minVersion }。
  桌面版：updater.js（纯函数：版本比较、清单校验、下载 + SHA256 校验）+
  main.js 的 native:checkUpdate / native:downloadUpdate IPC + 渲染器桌面版页
  的「应用更新」区（检查更新按钮 + 每天最多一次自动检查，只查不下载；
  下载完先验 SHA256，对不上就删掉、绝不安装；portable exe 的新版下载到
  当前 exe 旁边，由用户自己关闭旧版、双击新版启动）。
  Android 版：UpdateUtil.java（纯 JDK 版本比较 + SHA256，可用普通 javac 单测）
  + YouxuanProbe.checkUpdate / downloadUpdate（清单与下载走默认证书校验，
  不走 trust-all 测速通道；校验通过才调系统安装器，REQUEST_INSTALL_PACKAGES，
  用户在系统界面确认安装，绝不静默安装）。
  清单文件在项目根目录 updates.json，**还要部署到上面那个地址才会生效**。
  验证：test/updater.test.js（10 用例）+ test/UpdateUtilTest.java（版本比较
  与 SHA256）+ Electron YX_SMOKE=1 自测（回环清单服务器：查到新版、下载验
  证通过、错哈希拒绝且不留文件）。
- WebDAV 备份仍未做。（1.3.17 起已补，范围收小到「设置 + 最优 IP 列表」，见 1.3.17 章节。）

### MIKASA：v1.1.0（2026-12-02，网页版 v21 已同步）

- 网页版 v21 已同步的功能：下载测速数量（每地区 20/30/50/100/全部）、按下载速度分地区 Top-N 导出、精测池上限 1024（每地区保 10 个基础配额）、排序规则显示、四段统计日志、地区覆盖数与图表数字放大。
- 桌面版通过共用渲染器继承以上功能；MIKASA 的丢包排序（综合评分/延迟/速度/丢包四种排序）已在网页版 v22 补齐。
- 网页版不适用的（不同步）：Android 应用、GitHub 上传追加/覆盖、浅色主题修复、HiDPI 缩放。

### IPDB：基线 commit 66ecd12f（2026-12-03 查到，161,896 commits，无 releases/tags）

- 登记时状态：网页版 v26 融合进行中（bestproxy.txt / bestcf.txt 作为 IP 来源页新数据源，只拉公开原始文件，不用其 API 服务）；桌面版与 Android 版待下一轮同步跟进。
- 以后同步时看：原始数据文件内容是否变化（新列表、新地区文件）、BestProxy/BestCF 等目录结构是否变化。

### cfnb：基线 commit e4674e1b（2026-12-03 查到，440 commits，无 releases/tags）

- 登记时状态：2026-12-03 评估完，融合排在网页版 v26 后面做（v27）；**已于 2026-12-04 00:00 融完上线（网页版 v27，提交 6415b53e）**：万能解析器（中文国名、emoji 国旗、JSON）、评分权重可调、落地协议标签（网页版只标候选 IP 自身地址族，真正的落地栈实测属于桌面版）、端口前置过滤、源拉取重试；微信通知（WxPusher）不做，Lei 用 Telegram。桌面版与安卓版待下一轮同步跟进。
- 以后同步时看：config.json 新增参数、README 功能清单变化。

### sinspired/CloudflareBestIP：v2.0.0（基线 commit `773025ca`，2026-12-13 登记为第 5 个思路源）

- 许可证 GPL-3.0：只借思路，不搬代码、不搬数据表（尤其不搬它的官方 CIDR 表，已污染，见「版权红线」）。
- 登记时已借的思路（1.3.18 落地）：本地 BGP 起源 ASN 预筛（24h / 7 天回退 / SHA-256 绑定，只出起源 ASN、不做逐跳归因）、
  traceroute 逐跳 ASN 标记与 `routeTargetHit` 终点优先排序、证据分级文案（入口 ASN / 路径 / 标分开，明写「起源 ASN ≠ 路径 ASN」）、
  自定义 SNI / Host / path 探测 + CF-Ray 404 只当附加证据、来源注册表五分类结构（官方段 / AS209242 / 已知上游 / 待验 / 隔离）。
- **借鉴候选清单（尚未落地的，下次同步逐条评估做不做）**：
  - `community_asn_filter.go`：社区 ASN 过滤（按社区表剔除偷跑网段的 ASN）；
  - `line_trace.go`：线路追踪的线路类型判定（与我们 `netroute.js` 的 CN2 GIA / CN2 / CUII / CMIN2 / CTGNet 判定对悟）；
  - `proxycheck*.go`：ProxyIP 检测的四分类（暂缓专题，真 CF 标准不降级）；
  - `mihomocheck/`：Mihomo 内嵌真实代理与延迟检测（只借概念，GPL 分发合规复杂）；
  - 流媒体解锁检测（已评估：弱相关、端点脆弱，不采纳）。
- **同步时重点看的文件（变化就看，不直接抄）**：`community_asn_filter.go`、`line_trace.go`、`proxycheck*.go`、`mihomocheck/`。
- 同步方式：它没有 releases，直接看 `main` 分支提交记录与上述文件；一旦发现新思路，按「做 / 不做 + 理由」记到本文件。

### 网页版 v25 → 桌面版 v1.2.0（2026-12-04，见 v25-sync-worklog.md）

- 同步了 v25 全部 8 项：日志计数只对已启用地区计（lossDropped/dlDropped）；综合评分 scoreOf（延迟中位数 + 抖动×0.5 + 丢包×8ms/% − 下载加分封顶 80ms）与 jitter 样本不足返回 null；精测名单预过滤（cap×1.2）、跳过历史差 IP、精测提前收尾、全序比较器；v25 标记（桌面版标“桌面版 v1.2.0 · 基于网页版 v25”）。
- 桌面版适配（以桌面真测速逻辑为准）：scoreOf 的下载速度优先取原生实测 r.dl，其次榜单 pxSpeedOf，刻意不用 dlValueOf 的线路速度兜底（否则没测过下载的 IP 白拿加分）；passesDlKeep 沿用网页版规则（无数据放行），桌面版更严的 minDl（无数据不保留）由 __yxKeepFilter 第二道过滤执行，筛掉数单独记 keepDropped、日志另起一行。
- v24 缺项补齐：地区白名单（DS.allowRegions + 桌面版页输入 + __yxKeepFilter + 渲染器 regionAllowed 桥接 __yxDesktopKeep）；历史 30 天剪裁进渲染器（pruneRuns，桌面版之前只按条数截）；其余 v24 项（丢包上限、最低下载、一键复制前 N、历史 30 天、Telegram 含自定义 API 地址）桌面版早已有，不重复加。
- 没同步的：网页版设置页的地区黑白名单 / Telegram 输入框（桌面版等价物在“桌面版”页的 DS 设置里）；网页版 tgNotify（桌面版走主进程 notify.js + __yxDesktopAfterRun）；历史快照膨胀的 IndexedDB 改造（网页版 v25 遗留，未做）。
- 自动更新（v1.1.0）原样保留，未动 updater.js / main.js IPC / preload / 桌面版“应用更新”面板；星辰审了关键 diff（R1 正文为空重发，R2 五点结论），采纳了下载段停止不写历史的修法；其余结论见工作记录。
- adapt-renderer.py 仍以 v23 为基线，v25 是手术式同步的——下次再从网页版全量适配时，先以 v25 同步后的渲染器为准重新对锚点，不要直接重跑旧脚本。

### 网页版 v26 + v27 + v28 → 桌面版 v1.3.0（2026-12-04，见 hidden_files/2026-12-04-xingchen-review-log.md 末尾「桌面版 1.3.0 落地」）

- v26 IPDB：三个 raw 列表 + fetchIpdb（逐文件、部分失败记 partial）+ ipdblib 卡片；旧社区 API 源（ipdb.api.030101.xyz）已换掉；srcOfIp 键是 `ipdblib`，不是旧 `ipdb`。
- v27：解析器整体替换（parsePoolText + jsonPoolItems / lineRegionHint / flagEmojiToCode / REGION_ALIASES / REGION_CN_KEYS / NAME2REGION，仍只 IPv4）；可调评分权重 SCORE_W_DEFAULT={jit:0.5, loss:8, dlCap:80} + 桌面版页接线（桥接优先于 DOM 输入）；stack 标签（dual_stack 留空）；端口前置过滤 portFilterVal（默认 443，预过滤而已）；fetchWithRetry（2 次、800ms）；DNS 推送 stack 过滤（= B3）。
- v28 renderer 移植（13 处改动中属于共享代码的）：CIDR 带 tag、mergeEntries "empty" + 卡片「无新增」、CSV dlValueOf + download_src 列、composedRemark "(线路)" 后缀、fetchChain 60s 总时限、writeState 失败 toast + collectState 空值保护、pxLocal 裁剪、批量存资产 note 留空、scoreParts + 排名行分项、buildNodeLinks 返回 {links}/{error}。tgNotify 错误体日志不移植——桌面版走主进程 notify.js（detail 里已有描述）。
- 桌面版评审 B1–B10 全修：namesMatch 改标签前缀比对（修复 ct.yx.example.com 误配 yx.example.com 的教训——后缀比对不能用）；B2 minDl 只认 r.dl → pxSpeedOf；B3 按地址族选 A/AAAA；B4 fetch 超时 20s；B5 预览失败按 lastPlan 恢复按钮；B6 比 ttl + duplicates 预警；B7 阿里云分页；B8 下载回退重计时 + 206 短分片校验字节数；B9 下载段先过保留过滤、done 计失败；B10 检查失败不写 lastUpdateCheckAt。
- 没做的（等 Lei 拍板）：原生逐端口探测（网页版和桌面版都只是预过滤，探测仍走 443）；安卓 APK 未重建（android 仍 1.1.0，见下条）。
- 桌面版适配（以桌面真测速逻辑为准）：scoreParts 的下载速度优先取原生实测 r.dl，其次榜单 pxSpeedOf，刻意不用 lineInfo.down；权重与端口过滤的优先级是 DS 桥接 > DOM 输入 > webWeights/webPortFilter > 默认值。
- 自动更新原样保留，未动 updater.js / main.js IPC / preload / 桌面版“应用更新”面板。

### 网页版 v28 总览面板 → 桌面版 v1.3.1（2026-12-04，见 hidden_files/2026-12-04-v131-overview-log.md）

- 只补总览「优选参数」面板缺的 6 个输入（lossCapSel / minDlKeep / portFilterSel / wJit / wLoss / wDlCap），
  整段 HTML 与网页版 v28 逐字一致，默认值 15% / 空 / 仅 443 / 0.5 / 8 / 80；探测、过滤、评分逻辑一字未动。
- 接线：总览 ↔ DS ↔ 设置页 ↔ 桌面版页三处互为镜像。新增渲染器 `syncOverviewParams()`（挂为
  `window.__yxSyncOverviewParams`）与 desktop.js 的 `__yxDesktopSetLossCap` / `__yxDesktopSetMinDl`
  桥接；`collectState` 补记 lossCap/minDlKeep，`loadState` / `resetDefaults` 回填 6 个 DOM 输入，
  `setScoreWeights` / `setPortFilter` 的纯浏览器回退分支也回填总览 DOM；`syncSettingsInputs` 与
  `syncDesktopInputs` 末尾都调回填。`main.js` 烟雾测试加一段面板验证（存在、默认值、改值镜像、测完恢复默认）。
- 已知边界：portFilterSel 只有网页版的 9 个选项，DS 里若是桌面版页才有的值（如 8080），总览下拉显示
  最近的选项，但 portFilterVal 仍以 DS 为准，实际过滤不变。
- 版本号 1.3.0 → 1.3.1（package.json、package-lock 顶层、徽标、测试断言；lockfile 顶层版本此前一直
  滞留在 1.0.0，这次一并纠到 1.3.1）。安卓版仍 1.1.0（未重建）。

### 网页版 v29 → 桌面版 v1.3.2（2026-12-04，见 hidden_files/2026-12-04-v132-quality-log.md）

- 优质 IP 库接进优选：内置 481 IP 快照（QUALITY_POOL_TEXT，源文件 hidden_files/quality-pool-embedded.txt，
  2026-12-04 静态快照）+ 新卡片 quality（IP 来源页）；5 个分运营商实时源（DustinWin/BestCF、
  微测网 wetest.vip、CloudFlareYes POST API、VPS789 API、cf.090227.xyz 三网端点），顺序拉取、任一
  失败记 partial 不中断其余。解析、去重、地区识别都走现有逻辑，没另起一套。
- 真 CF 段过滤：isTrueCfIp 接受官方 ips-v4 前缀或 AS209242 Spectrum 段
  （CF_SPECTRUM_CIDRS=["188.164.248.0/24"]）；ensureCfPrefixes 拉不到官方段时不过滤并在状态注明。
  cf.090227 的 #CF 标签先归一化（否则解析器误读成中非）；运营商标签（CTCC/CUCC/CMCC）进池先归
  未知地区——来源方自测分组，不是实测结论。
- 网页版与桌面版实现细节差异（行为一致）：网页版用单个 fetchQualitySource(key) 分发器；
  桌面版用同名分发器 + 具名归一化函数（normalizeCf090227 / parseWettestHtml / cfyesEntries /
  vps789Entries）。两边 QUALITY_POOL_TEXT 逐字一致（8609 字符）；两边都接齐 5 个实时源（网页版
  wetest 走 allorigins 回退；桌面版 file:// 下 vps789 与 hostmonit 的 null Origin 放行未验证，
  失败只记 partial）。
- 网页版 v29：提交 9ce450cc，1,187,239 字节，SHA256 0563ddab…，线上已验证（标题“在线优选静态版
  v29”）。桌面版 1.3.2：exe 94,489,460 字节，SHA256 8668128aba…，R2 链接 + 清单推送提交
  52b6ae8b，线上清单已验证 windows 1.3.2。测试 114/114（新增 test/v29-quality.test.js 16 个）。
  安卓版仍 1.1.0（未重建）。
- 没做的（红线）：不重建 APK，不做导出前复测，不加其他功能。

### 网页版 v30 → 桌面版 v1.3.3（2026-12-04，见 hidden_files/2026-12-04-v133-phase2-log.md）

- v30 三项机械移植（以部署文件为准，桌面版原生适配保留）：
  ① 超时语义：渲染器 probeOnce 的浏览器 fetch 回退分支失败一律返回 null，不再把失败耗时当延迟样本（原生分支 __yxNativeProbeOnce 失败本来就返回 null，未动）；
  ② 边缘池：edgePool 状态（collectState 存、上限 200、loadState 读回只留合法 IPv4 且删超 30 天的）；每轮开始强制把池内 IP 加进待测名单并绕过历史跳过；首轮失败但上轮是好 IP 或已在池中的进精测当边缘候选（上限 100）；池内 IP 精测测 4 次（本轮共 5 次样本）；精测后边缘判定：3 次失败 1 次的入池、重测 5 次失败 ≤1 次的晋升（标 edgePromoted，保留时不受丢包上限限制）、失败 ≥2 次的淘汰；三种情况各记一行日志（为 0 不记）。lossCap 豁免只给 edgePromoted：渲染器 passesLossCap 与 desktop.js __yxKeepFilter 两道过滤都豁免（只豁免丢包上限，最低下载照常筛）；
  ③ 两级标签：isVerifiedCf（官方段前缀 或 colo 或 pxColoOf）/ qualLevel / qualTagsHtml + .qualtag 样式；结果行在丢包标签后显示「推荐」（绿）/「可用」（浅绿）/「未验证真 CF」（灰虚线）/「WS 未通过」（红）/「边缘·待重测」（琥珀）；推荐按同组可用 IP 延迟中位数在 renderRanking 里按组判定；rankingSub 末尾追加 v30 标签说明（桌面版措辞：WS 握手是桌面版专属、下载段之后对保留名单前 30 个做）。
- qualLevel 的桌面版口径（v30 网页版是弱校验，桌面版优先认 r.wsOk）：wsOk===false → wsfail（排在未验证之前）；wsOk===true + 通过真 CF 校验 + 0 失败 → 可用（强资格，不再要求 att>=3）；wsOk===true 但未验证 → 未验证真 CF；wsOk===true 但有失败（边缘晋升 5 次里 1 次失败）→ 不标可用；wsOk===null（隧道问题 502/521）不扣分、走弱规则；wsOk 缺失走网页弱规则 att>=3 且 fail==0。
- WS 握手探测接进 runTest（阶段一已做的 __yxWsProbeStage 不动）：下载段之后、最终定稿之前，对保留名单 Top 30 做 WS 握手探测（stage 内切片，无原生桥接时跳过）；中止语义与下载段一致（WS 段里停止不写 runs、不发通知、不自动推送）；结果只写回 r.wsOk/r.wsCode/r.wsMs/r.wsSni 供标签用，不改保留名单与排名。
- 桌面版适配说明：晋升的 IP 按网页版 v30 原样仍留在边缘池里（下轮会再强制重测一次）；「可用」标签的 title 与 rankingSub 说明按桌面版改写（网页版原文里的“网页版为弱校验”不适用于桌面版）。
- 版本号 1.3.2 → 1.3.3（package.json、package-lock 顶层、徽标、测试断言；updates.json windows 1.3.3）。测试 166/166（新增 test/v30-phase2.test.js 25 个）。安卓版仍 1.1.0（未重建）。

### 桌面版 1.3.4（2026-12-04，代理识别指示，见 hidden_files/2026-12-04-v134-proxy-indicator-log.md；设计见 hidden_files/2026-12-04-proxy-indicator-design.md）

- 新功能（不是网页版同步，是桌面版原创）：左下角代理识别指示 + 开始优选前提醒。检测在主进程 proxycheck.js（新文件，纯函数 + deps 注入，与 probe.js 同款模式）：信号 A 用 session.resolveProxy（PAC 风格分号分隔；TUN 下返回 DIRECT，靠信号 B 抓）；信号 B 用主进程 net.fetch 拉 trace 的出口 IP 比对直连基线，/meta 只做可选 ASN 补充、失败静默回退 trace-only；信号 C（os.networkInterfaces 找疑似 TUN 网卡）只放详情页提示，不参与判定。判定六态：本地在线 / 代理在线 / 出口未识别 / 未确认直连 IP / 正在检测… / 代理状态未知，偏向“代理在线”一侧；首次运行基线为空绝不默认本地在线，首次实测 IP 绝不自动进基线。
- 基线存在 DS.proxyBaseline（{ips, knownProxyIps}，精确 IP、上限各 20 条、淘汰最旧；label 默认按 ASN 建议联通/电信/移动，只做展示、不自动放行），经 native:setSettings 合并写回；确认入口三处：桌面版页“代理识别”区（带 label 输入框、“这是我的直连 IP”/“这是代理出口”按钮、基线列表带删除）、左下角指示器点击、跑前确认弹窗（B 版点前者记入基线再开跑）。
- 跑前提醒用主进程 dialog.showMessageBox（A/B/C 三版文案，无永久“不再提醒”）；定时自动跑绝不弹窗，非本地在线直接跳过并记日志。刷新时机：启动全量检测（forceReloadProxyConfig）、60 秒轻量轮询（不调 forceReloadProxyConfig）、窗口焦点全量检测、每次开始优选前全量检测并 await。
- 改动：新增 proxycheck.js、test/proxycheck.test.js（24 个）；main.js 加 native:getProxyStatus / native:confirmProxyRun 两组 IPC（updater.js 相关 IPC 不动）；preload.js 加两个桥接；renderer/index.html 加 .proxybadge 与六个状态 class、#yxProxyBadge + #yxProxySub、btnRun 接线改经 window.__yxGateRunTest 门禁（无桥接时直通 runTest，运行中点按=停止不走门禁）；desktop.js 加 DS 默认值、“代理识别”区、门禁/轮询/焦点监听/指示器渲染/定时器跳过；根目录 index.html 与 renderer/index.html、desktop.js 与 renderer/desktop.js 两对副本保持逐字节一致。
- 版本号 1.3.3 → 1.3.4（package.json、package-lock 顶层、徽标、测试断言；安卓版仍 1.1.0，未重建）。测试 190/190（新增 24 个）；Electron smoke YX_SMOKE=1 通过（桥接形状 getProxyStatus/confirmProxyRun 均为 function、#yxProxyBadge 存在，总览/探测/更新检查均正常）。网页版 v31 不做（设计 §七评估结论已够用）。**已发版 2026-12-04 13:10**：构建时发现 package.json 的 build.files 未含 proxycheck.js（main.js 已 require 它），补上后才打包，否则打包后的 exe 启动即崩；exe 94,499,954 字节，SHA256 3a90a735…，已上传 R2（公开链接下载后 SHA256 一致），打包后 asar 已验证含 proxycheck.js 与新代码；清单已推送（提交 670f8bcb），线上清单已验证 windows 1.3.4。更新器实测待 Lei 从 1.3.3 应用内升 1.3.4 时验证（1.3.3 的更新器已是修复版，这次正是验证它的时候）。
- 已知边界（设计 §八，诚实写）：浏览器插件代理不可见；用户误把代理出口 IP 确认成直连时靠弹窗 ASN/归属地辅助识别、基线列表可删；公司 VPN 出口确认后进直连名单；双栈另一地址族首次出现要再确认一次；代理开但节点已死仍判代理在线（不做端口连通性探测）。实机验证清单见实现日志末尾，待 Lei 在 Windows 上逐项打勾（v2rayN 系统代理 / Clash TUN 的 resolveProxy 真实返回值、net.fetch 调 /meta 能否拿到 ASN、家里联通/公司电信两条基线、PPPoE 重拨、三版弹窗、定时跳过）。

### 桌面版 1.3.5 / 网页版 v31（2026-12-04，BUG 复盘 N1–N9 + 代理徽章卡死修复，见 hidden_files/2026-12-04-v135-n1-n9-log.md）

- N1：WS 429/503/504 直接改判 ok:null（429 → rate-limited，503/504 → tunnel-error，与 502/521 同族），不加“连续出现”条件；wsCode 只展示、不参与“可用”判定；排名行显示 wsCode 标签（`.wstag`）；rankingSub 追加说明。星辰曾建议不要直接改判，已驳回（推理自相矛盾，任务默认直接改判）。
- N2：待测数量标签改文案（“待测序号范围”，placeholder“空 = 全部；填 100 只测第 100 个”），报错报池子实际总数；语义不动（填 100 不等于前 100 个）。
- N3：edgePromoted 写进持久化（collectState/loadState 的 edgePool 映射，旧记录缺字段读回 false）。
- N4：历史快照补 wsOk/wsCode/colo（collectState/loadState 的 runs 映射）；体积 +8,600 字节/轮（200 条，约 43 B/条），最坏 100 轮 ≈ +860 KB，配额失败时已降级到 3 轮。
- N5：源健康面板。先修“失败也重写 updated”：失败不刷新 updated，但记 lastError/lastErrorAt；lastOkAt 只在成功/部分成功时写；quality 的 5 个实时源逐源记健康（markSrcSub）。新鲜度阈值按我方实测拉取节奏：IPDB 6h、DustinWin 72h、wetest 12h、CloudFlareYes 7d（量拉取新鲜度，不是上游数据年龄）、VPS789/cf090227 与聚合/手动源不判断；stale 只告警、不摘除。星辰的 30 分钟一刀切表不用；cfyes 7d→3–4d 的建议未采纳（无证据表明 tier 刷新更快）。
- N6（网页版专属）：网页版“保留最低下载”去掉线路速度兜底（dlValueOf 只认 pxSpeedOf，与桌面 __yxKeepFilter 同口径）；评分不受影响。桌面 dlValueOf 仍有 lineInfo 兜底（桌面保留已由 __yxKeepFilter 第二道把关），留待以后统一。
- N7：IPv6 行计入无效并提示“无效 N 个（含 IPv6 行 M 个，暂不支持 IPv6 解析）”，不再静默丢；完整 IPv6 解析 + 探测是另一项，不做。
- N8：“恢复默认设置”分三按钮：恢复浏览器默认（先经桥接把总览默认值写回 DS，修 B6 根因——syncSettingsInputs 不再用陈旧 DS 覆盖刚重置的默认值）/ 恢复桌面默认 / 全部恢复默认；后两者要显式 confirm 写明会清掉 Token/DNS/Telegram/定时/WS 探测/代理基线；`__yxDesktopResetAll` 恢复整个 DS（含 token 与 proxyBaseline），默认永不调用。
- N9：历史 run diff + 时间范围切换（共用轮次选择器），只读、不持久化 diff 结果；“本次结果”= at 最大的轮；快照存 snapTotal 作截断根治；“消失”与“新增”在对方快照被截断时都标低置信度。
- 追加修复（1.3.4 线上实测，Lei 在 Windows 上遇到）：代理徽章卡死在“正在检测…”。根因是 refreshProxyStatus 的 proxyChecking 守卫在 IPC 永不结算时永不复位，且 checkStatus 里 forceReloadProxyConfig / resolveProxy / traceRes.text() 三处无超时 await。修法两层：proxycheck.js 整段 10s 硬超时（Promise.race，超时返回 state:"error"）+ 逐调用 5s 超时；desktop.js 加 10s 看门狗，超时复位守卫、徽章画成“代理状态未知”、可点重试。测试新增 8 个。
- 版本号 1.3.4 → 1.3.5（package.json、package-lock 顶层、徽标、测试断言；**updates.json 未动，仍为 1.3.4**，等发版时改；网页版 v31 只改了本地文件，未部署）。测试 232/232（新增 test/v135-n1-n9.test.js 34 个；proxycheck 32 个；ws-probe 24 个）。Electron smoke YX_SMOKE=1 通过。build.files 核对通过（1.3.5 无新增源文件）。安卓版仍 1.1.0（未重建）。
- 需 Lei 在 Windows 上实测的项见实现日志末尾（WS 429/503/504 真实标签、源健康面板、IPv6 提示、三按钮重置、历史 diff、徽章挂住后 10 秒自愈、1.3.4→1.3.5 应用内更新）。

### 伙伴 v31 合并（2026-12-04，见 hidden_files/2026-12-04-v135-partner-merge-log.md）

- 来源：伙伴（Guava）v31 文件（v30 增量，不含 N1–N9）；借鉴想法、关键逻辑按我方风格重写，不整段粘贴。9 项全部合入，N1–N9 不动，版本号不动（网页 v31 / 桌面 1.3.5），`proxycheck.js`/`updater.js`/`desktop.js`/`probe.js` 未动。
- ① 三网筛选认来源分线：`parsePoolText` 对 `#CTCC/#CUCC/#CMCC` 及中文运营商名打 `carrier` 字段（`addToPool`/`renderPoolText`/`expandCidrList`/JSON·JSONL 全链路）；新增 `CARRIER_TAG_INFO`/`CARRIER_TAG_TO_FILTER`/`carrierTagOf`/`carrierTagKey`/`carrierMatchResult`（ASN 或分线命中任一即可）；`lineTagsHtml` 追加紫色「来源分线 · 电信/联通/移动」标签；排名/导出/计数/持久化全改用 `carrierMatchResult`。
- ② 一键三网分线直出：总览顶部 `threeWayPanel` 三栏（HostMonit / VPS789 / 微测网），单网复制、单网导入并本地复测，单源失败不影响其余两栏、失败原因写状态行，面板注明是来源方分线结果、不是本地实测；hero `btnThreeWay` 与面板 `btnTwFetch` 调同一份 `threeWayFetch`，不做两套逻辑。
- ③ raw 源 jsDelivr 镜像 fallback：新增 `ghMirror`（raw → `cdn.jsdelivr.net/gh/<owner>/<repo>@<branch>/<path>`，含 `refs/heads/` 形态，非 raw 返回 null）；`fetchChain` 重写：镜像先试，单跳 10 秒、重试 1 次（600ms）、整链 45 秒（伙伴参数为准，原桌面 15s/2 次/60s）。
- ④ 归属地缓存：`ipwho.is`/`ipapi.co` 结果按 IP 缓存 localStorage 7 天、上限 3000 条（`GEO_LS="youxuan-geo-v1"`，按 `at` 取最新；命中缓存不再发请求，跑完保存）。
- ⑤ 空池自动拉源：`runTest` 空池时调 `autoLoadDefaultSources()` 后返回不开测；拉源期间禁用开始按钮，先三网实时源、仍空再拉社区 Top 源（上限 500），拉完重验池非空才开测，仍空则报错不开测。
- ⑥ 参数折叠：15 个输入 ID/默认值不动，首屏折叠外只留 `keepPer`，其余 14 项进 `<details class="advbox" id="advParams">`。
- ⑦ 反代双筛选：`pxPremOnly`（AS4809/9929/58807）与 `pxApacOnly`（HK/JP/SG，打开时排序切来源 TCP 升序），状态持久化、按钮状态与 `renderProxy` 同步。
- ⑧ FOFA：7 条查询模板一键填入 + 网页查询（`fofa.info/result?qbase64=…`，`b64EncodeUtf8`）+ API 查询合并（`fofaMergeResults` → `mergeEntries("fofa", …)`，按 IP 去重；新增数按合并前后池大小差算）；Key 只存本机 localStorage；API 跨域失败提示走网页查询。
- ⑨ 出口归属指示（伙伴的实现，Lei 已批准合入）：`paintOnline`/`probeOnline` 重写为 trace → speed trace → ipwho.is（每跳 4 秒，30 秒刷新），三态本地直连 (CN) / 代理网络（出口国家码）/ 网络离线；标题写明降级模式（只看出口国家码，看不到系统代理开关与 PAC/规则分流，完整判定见 1.3.4 代理识别）。只改 `.onlinebadge`，代理徽章 `#yxProxyBadge` 是独立元素，互不改写。
- 首屏精细化（Lei 追加）：hero 一键三网入口 + 首屏只留开始优选/地区选择/每地区保留。取舍：以 Lei 的最新措辞为准而非伙伴布局（伙伴留 keepPer + latCap + lossCapSel 在折叠外，Lei 只留三项，折叠外仅 `keepPer`）；与 N1–N9 冲突的以 N1–N9 为准（N2「待测序号范围」文案、N5 源健康面板、N8 三按钮原样保留）。“首页”指优选应用总览页，站点根 `index.html` 与 CNAME 未碰。
- 不采纳：伙伴 N6 式改动（桌面 `dlValueOf` 保留 `lineInfo` 兜底）；伙伴版本号写法；伙伴 FOFA 新增数 stale 算法。
- 红线：ip-Batch-Track 全仓文本 0 处（桌面代码 4 处 + Android 两份旧版副本各 4 处 + review 产物注释头 2 处，均已清；测试文件断言用拼接写法，不含字面量）。例外：已发版 APK 1.1.0 内嵌旧版 web 副本仍有 4 处（不重建改不了）、`dist/` 旧版 exe/asar、线上 v30 部署文件——均未碰。
- 合并中修掉的两个回归：① 两处 `.onlinebadge` 静态 HTML 还原成 1.3.4 原样（首轮 `paintOnline()` 即更新），否则 1.3.4 DOM 测试失败；② v26/v27/N7/v29 旧测试沙箱补 `carrierTagOf` 依赖（v26/v29 抽真实现，N7 用桩），否则全量 17 失败。
- 测试 259/259（基线 232 + 新增 `test/v31-partner.test.js` 27 个；`package.json` test 脚本已补）。Electron smoke YX_SMOKE=1 通过（root 下须加 `--no-sandbox`）。build.files 8 项齐全。两对副本 md5 一致（index.html `ef09f5a4852a2d3429c597cb47056000`）。
- 星辰复核（TeleAI，`--no-thinking`）：它报的 9 处风险逐条对代码核对——5 处错（抢 `.onlinebadge`、FOFA base64、FOFA 去重、geo 缓存 key、微测网 URL 形态），3 处按设计不改（整链预算、自动拉源竞态已有防护、carrier 导出不固化），1 处非回归（折叠不改语义），1 处已知小项（双筛选叠加排序以亚太为准）。详见合并日志“星辰复核”一节。
- 未做：未构建 exe、未上传 R2、未改 updates.json（仍 1.3.4）、未部署网页版、未重建 APK。需 Lei 实测项见合并日志末尾。

### 桌面版 1.3.5 追加：原生去程路由 + 更新源切 GitHub Pages/Releases（2026-12-05）

- 去程路由（桌面版原创，代码在 netroute.js）：有 nexttrace 就调它（--json -m 18）解析每跳 ASN；
  没有就 Windows `tracert -d -w 800 -h 18`、macOS/Linux `traceroute -n -w 1 -q 1 -m 18`。
  三网精品判定三层：已知网段（59.43.*=CN2、210.51.* / 218.105.*=CUII、223.120.*=CMIN2（1.3.7 已冻结，见 1.3.7 节）、
  202.97.*=163、219.158.*=169）→ ASN（AS4809/9929/58807/10099…）→ 运营商名称关键词；
  在线查询 ipwho.is（备用 ipapi.co，HTTPS），内存缓存 + 单条 2.5s + 整轮 6s 预算。口径一律「去程」。
  （1.3.6 起备用源改成 HTTPS 的 ipapi.co，明文 HTTP 已删除；59.43 不再硬标 CN2 GIA，AS9808 标 CMNET，见下条。）
  IPC：native:routeTrace → probe.traceRoute；preload routeTrace；界面在地区排名页。
  **nexttrace 是 GPL-3.0：只调命令行、解析输出，不复制它的源码**（本文件第一章红线）。
- 更新源：清单仍 https://hym.hidns.vip/youxuan-desktop/updates.json（GitHub Pages，仓库
  youxuan-desktop/updates.json 自动发布）；安装包改 GitHub Releases，资产名
  `youxuan-desktop-{版本}-portable.exe` / `youxuan-android-{版本}-debug.apk`
  （由 ci/workflow-ci-and-build.yml 的 release job 产出）。CF R2 的 pub-*.r2.dev 不再使用。
- 两个自定义入口（换域名不用重新编包）：桌面版页「更新清单地址」与「下载镜像 / 加速前缀」
  （updater.applyMirrorPrefix：含 {url} 占位替换，否则前缀拼接；镜像地址同样要求 https，
  SHA256 照验）。
- **发版清单**（推 v* 标签前后各看一眼）：
  1. 改 package.json 版本号 → 推 main，跑一次 workflow_dispatch 确认三个 job 全绿；
  2. 推 `v<版本>` 标签 → CI 打 APK 与 exe、建 Release、并把**这次真实构建的**资产名与
     SHA256 写回 youxuan-desktop/updates.json（release job 里 ci/update-manifest.py，提交带
     [skip ci]）——electron-builder 每次打包字节都可能不同（2026-12-05 实测 94,295,009 vs
     94,295,008 字节），所以哈希不能写死；
  3. 若 `.github/workflows/ci-and-build.yml` 还没同步成本文件的正本（GitHub App 没有
     workflows 权限，只能人工复制），那第 2 步的自动清单不会跑：改为看构建日志里
     `UPDATES-JSON windows.sha256 = …` 那行，手工改 updates.json 再推 main；
  4. 验证：`curl -s https://hym.hidns.vip/youxuan-desktop/updates.json` 与仓库文件一致，
     exe/APK 下载后 `sha256sum` 与清单相同。

## 下次同步时要看的已知新功能（v2.2.6 之前版本里已有、v1 未做的）

这些是查 releases 时看到的、还没评估过的，同步时逐条决定做不做，不要漏掉：

- 三级金丝雀运维（v2.2.5）：1 级轻量边缘巡检（403/1034 连续失败防抖剔除）、2 级线上 IP 完整测速淘汰（含最低下载速度条件）、3 级全量补货；推送与巡检统一按阶段测试过滤与 Top N 执行。
- Telegram 自定义 API 地址（v2.2.0）：支持自建反代或 Bot API 网关。
- 上传通知漏斗与阶段淘汰原因汇总（v2.2.0）：通知正文带“扫描 → 候选 → 通过 → 达标”漏斗与总耗时；任务看板展示每阶段输入/通过/淘汰条数与淘汰原因。
- 邮件通知（v2.2.0 提到的上传通知渠道之一）。
- 结果历史时间范围切换（v2.2.0）：本次结果 / 近 1 天 / 近 7 天 / 近 15 天 / 近 30 天 / 全部。
- 地区码快捷预置芯片、隐藏 DNS 页面开关（v2.2.5）。
- 输入源名称规则与去重（v2.1.9）：同一链接只保留一个输入源、空草稿不报错、软删除 + 撤销缓冲。
- 下载分片并发默认值调整（v2.2.1：单 IP GET 分片并发默认 1）、追踪超时默认 1200ms、最低下载速度字段单位 MB/s。
- 出站端点校验（v2.2.1）：阻断云元数据与链路本地地址。

## 同步检查清单（每次同步时照着打勾）

- [ ] 查了登记表里每个项目的 releases 最新版本（CFST-GUI、MIKASA、IPDB、cfnb、sinspired，以及以后新登记的；IPDB、cfnb、sinspired 无 releases，改为看提交记录）
- [ ] 新功能逐条列出，标了桌面版做 / 网页版做 / 不做及原因
- [ ] 桌面版改了并通过 `node --check` 与逻辑测试
- [ ] 网页版改了（如适用）并重新部署、验证了线上哈希
- [ ] 更新了本文件的“上次同步基线”

## 更新包托管（2026-12-04 00:06 实测结论）

- 云电脑（Simular Box）只能打包，不能替 Lei 传 GitHub Release：GitHub 连接器规则（snapshot-push.md）明文禁止另起 `gh auth login` / device 授权 / PAT / 聊天里给 token；MCP 连接器本身只推文本、传不了二进制。
- 盒子也不能当 24 小时下载站：休眠就下不了；醒着 100 积分/小时，余额 4652 撑不到两天；没有 https，更新器只认 https。
- 能让 Lei 以后不用传的路是 Cloudflare R2：桶建好 + 公开访问 + 配好密钥后，构建完直接传 R2、改清单即可。实测：OLD 与 NEW 两个 CF token 调 `/r2/buckets` 都返回 403（无 R2 权限），所以 R2 需要 Lei 进一次 CF 面板建桶、开公开访问、建 R2 API token。
- 2026-12-04 00:06 查 GitHub API：hymhidns 仓库 releases 仍为空，1.2.0 尚未 Publish。
- 2026-12-04 00:17 Lei 发了 Release youxuan-desktop-1.2.0（exe 附件名被截成 _1.2.0.exe，APK 正常）；清单已改指 Release 附件地址并推到仓库 youxuan-desktop/updates.json（提交 3c380404），三处地址实测全通：清单 HTTP 200，exe/APK 下载后 SHA256 与清单一致。桌面版 1.1.0 点检查更新可升 1.2.0；APK 1.1.0 已是最新，不会提示。
- 2026-12-04 00:58 R2 接管完成：桶 youxuan-desktop（OLD 账号，r2.dev https://pub-1a1a588ca6824734bf8faef17ee15a7e.r2.dev）已上传 exe 1.2.0（94,478,395 字节，sha256 bb62c274…）与 APK 1.1.0（5,163,876 字节，sha256 de3afc46…），公开链接下载后 SHA256 与清单一致；清单已改指 R2 地址并推送（提交 a0443d6e），线上清单 HTTP 200 验证通过。以后发新版：构建 → r2.py put → 改清单版本号/SHA/URL → 推清单，全程不用 Lei 传文件。注意：API token 必须是账号级 Workers R2 Storage Edit（桶限定 + Bucket Item Write 会 403，实测三次才定位到）；S3 那对密钥（Object Read & Write）没用上，留在面板即可。helper 在 ~/workspace/custom-connectors/custom.cloudflare-r2/bin/r2.py（wrangler 4.170.0），连接器 custom.cloudflare-r2。
- 2026-12-05 起改用 GitHub Pages（清单）+ GitHub Releases（安装包），R2 不再参与发版（上面 2026-12-04 00:58 那条的 R2 流程作废，桶里的旧对象留着无害）；发版步骤见上面「桌面版 1.3.5 追加」一节的发版清单。因为 GitHub 连接器规则不允许另起 gh auth / PAT / 在聊天里给 token，推 tag 与复制 workflow 正本这两步要 Lei 本人点/复制，其余（构建、Release、写清单）都由 CI 完成。


### 桌面版 1.3.6 / 安卓追平（2026-12-05，见 handoff「推进 1.3.6 升级、逐端口探测、超越项与安卓 v31 追平」）

- **netroute 评审三处硬伤（方案 A）**：AS9808 → CMNET（国内骨干；AS58453/AS56040 仍是国际出口 CMI、AS58807 是 CMIN2），
  221.183/221.176/211.136 网段同步改 CMNET；删除 `http://ip-api.com` 明文备援，ASN 查询只走 HTTPS
  （ipwho.is 主 + ipapi.co 备，`defaultHttpGetText` 直接拒绝非 https）；去掉 59.43.18x/19x 硬标 CN2 GIA，
  59.43.* 统一保守标 CN2，与界面「仅凭 AS4809/网段不硬拆 GT/GIA」一致。test/netroute.test.js 同步改断言，
  新增 AS9808 标签、HTTPS 双源、无明文 http 的用例。
- **桌面版原生逐端口探测（三分支）**：渲染器新增 `normalizePort` / `resolveProbePort`：
  ① 候选自带 `port` → 探该端口；② 否则 `portFilterVal()>0` → 探该端口；③ 都没有 → 443。
  `portFilter` 从「预过滤掉别的候选」改成「没写端口时的默认探测端口」（0 = 按 443），总览/桌面版页文案同步。
  `probeOnce(ip,timeoutMs,signal,port)` → `__yxNativeProbeOnce(...,port)` → preload `probe(ip,timeoutMs,opts)`
  → main `native:probe` → `probe.probeOnce({port})`；浏览器分支把非 443 端口写进 URL。下载段也带 `r.port`
  （probe.downloadOnce 早就支持 opts.port）。结果行加 `portTagHtml`：非 443 失败只标「端口 X 直连失败」，
  不否决该 IP 的 443。安卓桥接与 YouxuanProbe.java（probe/download）同步收 `port`，默认 443。
- **轻量超越项**（全部前端/桌面端，无后端）：
  - 出站端点安全校验 `outboundUrlError`：网页版 + 桌面版渲染器共用的 `fetchWithTimeout` 入口拦截回环
    （127/8、::1）、内网（10/8、172.16/12、192.168/16）、链路本地/云元数据（169.254/16、metadata.google.internal）、
    CGNAT（100.64/10）、组播/保留地址与非 http(s)；手填来源链接时提前给中文提示。
  - 阶段漏斗 `#yxFunnel`：扫描（开始时池子条目）→ 候选（本轮进入探测）→ 通过（有响应）→ 达标（保留），
    加总耗时（进行中 / done / stopped 冻结）。三份渲染器都有。
  - 更新下载进度：`updater.downloadAndVerify` 的 `onProgress` → main `native:updateProgress` →
    preload `onUpdateProgress` → 桌面版页进度条（已下载 MB / 总量 / 百分比），解决 94MB exe 黑盒等待。
  - 轻量金丝雀巡检：桌面版页「定时任务」加开关与每轮数量（默认 30）；到点若开且边缘池非空，只对边缘池
    IP 各复测 3 次（失败 2 次淘汰、否则刷新样本），池子 <3 个时 `autoLoadDefaultSources()` 补货；池空则跑一次
    全量补池。不弹窗、不写历史、不发通知、不自动推 DNS。
- **安卓追平**：`android-app/www` 原本已是 v31/1.3.5 口径（徽标可证），本轮把 1.3.6 的端口/漏斗/出站校验同步进去。
  新增 `ci/sync-android-www.py`：从 renderer 生成 www 并删掉桌面专属「去程路由」块（CSS/面板/按钮/绑定/ICONS.route
  / desktop.js 整段），锚点不匹配即失败；`ci/android-debug-apk.sh` 改调它，不再盲 `cp`。WS 探测/代理识别/下载段
  在 desktop.js 内有 `!NATIVE.xxx` 兜底，安卓不删也不报错（WS 段 1.3.6 补了 `!NATIVE.wsProbeBatch` 直接跳过）。
- **版本与工作流**：package.json / package-lock 顶层 / 徽标升 1.3.6；`updates.json` 的 windows 条目**故意仍留 1.3.5**
  （发版推 v1.3.6 标签时 release job 自动写真实 version/URL/SHA；提前写 1.3.6 会让线上 1.3.5 用户被提示下 404）。
  `ci/workflow-ci-and-build.yml`：release `needs: [test, android, windows]`；test job 加「工作流正本一致性」步骤，
  push 不一致只 warning，`refs/tags/v*` 不一致直接 exit 1（P0-2）。
- **未来同步清单更新**：CFST-GUI 的「出站端点校验（v2.2.1）」「上传通知漏斗与阶段淘汰原因汇总（v2.2.0）」两项
  已按想法自行实现（漏斗做了结果面板版，通知正文暂未加）；「三级金丝雀运维（v2.2.5）」的 1 级轻量巡检已在
  1.3.6 落地（边缘池复测淘汰 + 补货），2/3 级（线上完整测速淘汰、全量补货）仍由常规全量流程承担。

### 桌面版 1.3.7 / 网页版 v32（2026-12-05，见 handoff「开发 1.3.7（路由并发、狩猎 Rule C、安卓更新桥接与收尾）」）

- **全部原创**：本版没有同步任何上游新代码（四个上游项目 2026-12-05 10:08 健康检查后均无结构变化：
  CFST-GUI 0 提交仍 v2.2.6、MIKASA 0 提交、cfnb 0 提交、IPDB 只有每小时数据刷新）。nexttrace 仍只调
  命令行、解析输出，没有复制它的 GPL 源码；「三网精品狩猎方案」是内部讨论纪要，不是外部代码仓库。
- **路由追踪并发（P0-1）**：新增 `tracehunt.js`（纯 JS、可 require、同时给渲染器用），提供 `runPool`
  可配置并发任务池（默认 4 路，1–5 可调，取消后不再开新任务、在飞的跑完、结果按输入顺序返回）。
  `desktop.js` 的 `traceTop` 从串行递归改为 `runPool`，展示顺序在开跑前固定成保留名单顺序（并发完成
  先后不影响面板顺序）；「停止」按钮把未开跑的条目标「未验（已停止）」，已验完的结果保留。Top N 上限
  30 → 100（第 1 轮 46 个 P0 IP 一轮跑完）。没有 `tracehunt.js` 时退回串行，不会因为少文件不能验。
- **rule C（P0-2）**：判定在 `netroute.js` 的 `evaluateRuleC`（纯函数，`traceRoute` 返回里带 `ruleC`）。
  出境跳 = 从第 1 跳起跳过本机私网 + 国内普通接入/骨干（163/169/CMNET/CTC/CTG/CMI）后的第一个公网跳，
  所以 202.97 之后紧跟的 59.43 本身算「出境跳那一跳」。出境跳后出现 CN2/CUII/CMIN2 → 命中；连续 ≥2 跳
  → high；单跳/不连续 → transit_single_hop；未判定跳 >40% → low_confidence（没命中时也标）；
  `* * *` 不算命中；59.43.* 仍靠前缀兜底判 CN2。
- **实验记录表 + P0 预设**：`tracehunt.js` 负责把结果压成九列（IP/前缀 · 线路 · 时段 · 跳数 · 出境跳 ·
  优质ASN(含 59.43 前缀标注) · 置信度 · 终点延迟 · 备注），CSV 带 BOM、Markdown 转义管道符；面板加了
  线路/时段下拉（存 DS：`huntLine` / `huntPeriod`）与「导出 CSV」「复制 Markdown」。P0 预设 = 6 个两档
  重叠 IP（162.159.128.34/.41/.90/.113、162.159.160.235、104.18.46.111）+ 172.64.229.0/24 末段四段
  各抽 10 个（排除 .0/.255，段内等间距；meishero 的 12 个 NRT 已硬编码优先纳入
  （`P0_PRIORITY_NRT`，1.3.7 评审补丁），池里已有的同段 IP 再优先占位）。一键导入进候选池
  （来源键 `hunt-p0`）后直接开验这 46 条，不依赖先跑优选、也不走 Top N。
- **223.120.* 冻结（P1）**：删掉 `SEGMENT_RULES` 里 `223.120.* → CMIN2` 的前缀映射（该 /16 是 CMI
  AS58453 与 CMIN2 AS58807 共用，只凭前缀分不出来），只认实查 ASN：AS58807 → CMIN2、AS58453 → CMI。
- **安卓应用内更新（P0-3）**：1.3.6 只把 `checkUpdate/downloadUpdate` 写进了 `android-app/src/` 的桥接
  副本，而构建读的是 `renderer/youxuan-native-android.js`，所以 APK 里一直没有更新入口（死代码）。
  本版把方法补进 renderer 桥接、删掉 `android-app/src/` 那份重复文件（BUILD-ANDROID.md 的复制命令同步改），
  `file_paths.xml` 补 `external-files-path`（APK 下在 getExternalFilesDir，缺这条 getUriForFile 会抛异常，
  表现为「校验通过但打不开安装器」）。Java 侧 1.3.6 已实现，本轮核对：只走 HTTPS、SHA256 对不上就删文件、
  校验通过才 `Intent.ACTION_VIEW` 调系统安装器，不静默安装。安卓版本 1.1.0/versionCode 2 → 1.2.0/3
  （build.gradle + package.json + package-lock）。`updates.json` 的 android.releaseNotes 去掉「1.1.0 能应用内
  检查更新」的错误说法，资产仍指 1.1.0（1.2.0 还没发，写了就是 404）。
- **私钥清理（P1）**：删 `test/fixtures/key.pem` / `cert.pem`（公开仓库里的真私钥），新增
  `test/fixtures/tls.js`：跑测试时用 openssl 现生成自签证书对（进程内缓存、临时目录即删）。probe /
  v26v27-sync / ws-probe 三个测试改用它；main.js 的 YX_SMOKE 自测也改用它（test/ 不进安装包，拿不到就
  跳过 443 成功路径）。
- **版本与发版链路**：桌面 1.3.6 → 1.3.7、网页版 v31 → v32（标题 + 徽标），7 个旧测试的徽标/版本断言同步改；
  `ci/windows-portable-exe.ps1` 不再 `Select-Object -First 1`，按 `"<productName> <version>.exe"`
  精确取（dist 根目录与 win-unpacked 下各有一个 exe，以前取第一个是碰运气）；`ci/workflow-ci-and-build.yml`
  的 setup-java v4 → v6（v4 跑在已弃用的 Node 20 上）。**正本与 .github/workflows/ 暂时不一致**（GitHub App
  没有 workflows 权限），发 v1.3.7 标签前要人手动把正本覆盖过去，否则一致性检查会拦下发版。
- **测试**：`test/v137-hunt.test.js` 34 个（并发上限/顺序/取消/错误隔离、rule C 八种情形、223.120 冻结、
  P0 预设 46 条、记录表 CSV/MD、接线、安卓桥接与版本、发版脚本、无私钥）。全量 356 个（354 通过 + 2 跳过）。

### 桌面版 1.3.9 / 网页版仍 v32（2026-12-05，见 handoff「开发 1.3.9：抖动三元组与滚动窗口、命中次数 by_slot 及测试补齐」）

- **依据**：《1.3.8 评审终审日志》的条件项——「抖动列分组键必须改成（IP、线路、时段）+ 最近 10 次
  滚动窗口（P1），命中次数补结构化 by_slot（P2），修好之前抖动列不可用于稳定性判定」。
- **抖动（P1）**：`tracehunt.js` 的 `huntKey(ip, line, period)` 改成三元组（另加 `huntLineKey`
  给命中汇总）；`aggregateSamples` 返回 `{ keys, triples, lines, hitSummary() }`，每个三元组只保留
  `HUNT_JITTER_WINDOW = 10` 个最近有效延迟（`lastMs` 为数字的；失败样本不进窗口也不占名额），
  样本标准差（分母 n−1）仍是 `sampleStdDev`，窗口内 < 2 个显示「—」。1.3.8 按 (ip, line) 混算
  的值（评审实算 141.4 / 70.7 / 55.5）不再出现。
- **命中次数（P2）**：每个 (ip, line) 出 `{ total, by_slot, last_hit_slot }`（`total` = 命中次数，
  不是测量次数），行上带 `hitSummary` / `crossSlotHit` / `hitPeriodCount`；备注累计句改为
  「累计 N 次测量（P 个时段），命中 H 次（分时段：…；跨时段命中）」——碰撞对子 A（晚高峰 2 命中
  + 深夜 1 未命中）与 B（晚高峰 1 命中 1 未命中 + 深夜 1 命中）备注不同、`by_slot` 不同
  （`{晚高峰:2}` vs `{晚高峰:1,深夜:1}`）、`crossSlotHit` 不同（false vs true）。
  **`RECORD_COLUMNS` 仍是 11 列**，by_slot 走「备注」列（面板、CSV、Markdown 三处一致）。
- **收尾对齐抽函数**：`desktop.js::traceList` 原来的收尾 forEach 搬进 `tracehunt.finishRouteRun`
  （纯函数，`{ results, samples }`），行为不变：停止时没轮到的行标「未验（已停止）」不留旧值、
  `{__error}` 标「追踪失败：trace-exception:…」并回一条样本。`desktop.js` 只负责把
  `fin.samples` 交给 `recordHuntSample`。
- **测试**：新增 `test/v139-hunt.test.js`（14 个用例：三元组不混算、10 次窗口与失败不占名额、
  n<2、`total` 语义、A/B 碰撞对比含 CSV/Markdown、`__error` 行为级两例、正常/停止/串行退路、
  版本与发版纪律）；`test/v138-hunt.test.js` 里把旧混算写成期望的三个用例按新口径改写，
  `updates.json` 那条从「仍指 1.3.7」改成「已发版 1.3.8、不提前写 1.3.9」。
- **版本**：桌面 1.3.8 → 1.3.9（package.json、package-lock 顶层、两份 index.html 徽标）；
  网页版 v32、安卓 1.2.0 不动；`updates.json` 仍指 1.3.8（不打标签、不发 Release）。

### 桌面版 1.3.8 / 网页版仍 v32（2026-12-05，见 handoff「开发 1.3.8：狩猎记录表抖动/命中列、CTG映射与更新器走系统代理」）

- **全部原创**：本版没有同步任何上游新代码。四个上游项目（CFST-GUI、MIKASA、cfnb、IPDB）
  2026-12-05 健康检查后无结构变化；nexttrace 仍只调命令行、解析输出，没有复制它的 GPL 源码。
- **狩猎记录表 11 列（1.3.8）**：对齐《三网精品狩猎方案》§3.4，新增「抖动」「命中次数」：
  - 每次追踪都写一条测量明细到 `DS.huntSamples`（最多 1000 条，最旧先丢），不再只有当前面板结果；
    「新一轮」只换 `DS.huntSessionAt` 会话标记（历史样本保留），「清空记录」确认后清空明细。
  - 抖动 = 同一 (ip, line) 下所有成功终点延迟的**样本标准差**（分母 n−1；`sampleStdDev`，
    保留 1 位小数；样本 < 2 显示「—」）。命中次数 = 同一 (ip, line) 下 rule C 命中的累计次数，
    跨时段累加；多轮时每行备注补「累计 N 次测量（P 个时段），命中 H 次」。
  - 前端新增 11 列表格（最近 200 条）、聚合句统计；CSV / Markdown 导出含全部历史明细，
    列顺序 `IP/前缀, 线路, 时段, 跳数, 出境跳, 优质ASN, 置信度, 终点延迟ms, 抖动, 命中次数, 备注`。
- **AS23764 = CTGNet（中国电信国际）**：从国内普通段移出，`tier: "other"`、label「CTGNet（国际骨干）」，
  `DOMESTIC_BACKBONE_LABELS` 删掉 `CTG`；只有 ASN/org（CTGNet / China Telecom Global）能认，
  网段不猜。rule C 的出境跳因此不再越过它。
- **更新器走系统代理（用户 2026-12-05 定）**：`updater.js` 新增 `resolveNetModule`，
  Electron 主进程优先 `electron.net.request`（`redirect: "manual"` 自己数重定向，空闲超时、
  `followRedirect`、`abort`），非 Electron / `deps.forceNode` 回退 Node `https/http`；
  `deps.net` 可注入 mock。两条路径都保留重定向 ≤ 5、只收 200、字节上限、SHA256 严格校验、
  失败删 `.part`。新增 `test/updater-net.test.js` 12 个用例。
- **收尾**：`traceList` 里 worker 同步抛错（runPool 的 `{__error}`）不再被标「未验（已停止）」，
  改标「追踪失败：trace-exception:…」并记测量；私钥扫描测试递归全仓（跳过 node_modules/.git/dist 等）；
  `test/fixtures/README.md` 与 `tls.js` 注释里会触发 naive 扫描的字面标记已改写成描述；
  `ci/workflow-ci-and-build.yml` 头部改为 1.3.8 口径；修正 v29/v30/v135/v136/v137 里滞后的测试名称与版本断言。
- **版本**：桌面 1.3.7 → 1.3.8（package.json、package-lock 顶层、徽标）；网页版仍 v32、安卓仍 1.2.0（未重建）。
  `updates.json` 的 windows 条目**故意仍留 1.3.7**，等推 v1.3.8 标签时由 release job 回写真实 version/URL/SHA。
- **测试**：全量 385 个（383 通过 + 2 个环境跳过）、0 失败；新增 `test/v138-hunt.test.js` 12 个、
  `test/updater-net.test.js` 12 个，`test/netroute.test.js` 加 CTGNet 两个用例。
  本机缺 libnss3/libgtk-3/libasound 等系统库、也没有 apt/root，Electron 真实窗口 smoke 跑不起来，
  以 `node --check`、V8 解析、HTML 结构测试与静态接线断言替代；Windows 上请复验表格、导出与
  应用内更新（开系统代理下载 1.3.8）。

### 桌面版 1.3.10 / 网页版仍 v32（2026-12-05，见 handoff「开发 1.3.10：终点校验、TCP 路由、by_slot 列与 P3 收尾」）

- **全部原创**：本版没有同步任何上游新代码。四个上游项目（CFST-GUI、MIKASA、cfnb、IPDB）
  2026-12-05 健康检查后无结构变化；nexttrace 仍只调命令行、解析输出，没有复制它的 GPL 源码。
- **终点延迟严格校验（止血）**：`tracehunt.js` 的 `lastHopMs(hops, targetIp)` 只认目标 IP 自己
  那一跳（`h.ip === targetIp` 且有有效 RTT），目标不回应就返回 `null`，面板 / 导出显示「—」并
  在备注标「未达终点」；`sampleFromResult` 因此记 `lastMs: null`，该样本不进 `latencies`、
  不参与抖动与优势计算。热点网关 / 中途跳的 RTT 不会再冒充终点延迟。
- **TCP 路由追踪模式**：`netroute.js` 新增 `protocol: "icmp" | "tcp"`（`auto` 等同 icmp），
  `buildNexttraceArgs` 构造 `--json --tcp -p 443 -m N <ip>`；没装 nexttrace 报
  `tcp-needs-nexttrace`（不静默降级），TCP 模式解析不出跳报 `tcp-no-output`（不回退系统工具）。
  面板新增「探测」选择，`main.js` / `preload.js` 透传，单 IP 与批量验路由共用。
- **CSV 第 12 列「分时段命中」**：前 11 列不变，末尾加 `bySlotCell` 的紧凑 JSON
  （`{"晚高峰":2,"深夜":1}`，无命中为 `{}`）；面板表格同步 12 列。
- **1.3.9 终审 P3 收尾**：D2/D3 改 `finishRouteRun` 判定顺序并写回 `jobRes` 正常结果；
  D4 修 `desktop.js` 无 `tracehunt.js` 兜底分支取消时留旧 loading / 旧值；D5 改
  `ci/workflow-ci-and-build.yml` 头部注释为 1.3.10 口径（**发版前要人手动覆盖到
  `.github/workflows/ci-and-build.yml`**，推标签时一致性检查会拦）。
- **版本**：桌面 1.3.9 → 1.3.10（package.json、package-lock 顶层、两份 index.html 徽标）；
  网页版仍 v32、安卓仍 1.2.0（未重建）。`updates.json` 的 windows 条目故意仍留 1.3.9。
- **测试**：新增 `test/v1310-hunt.test.js`；旧的 11 列断言、版本断言与徽标断言同步改到 1.3.10。

### 桌面版 1.3.11 / 网页版仍 v32（2026-12-05，见 handoff「接入 v5 新源（liaowan001/yilovezy）与 IPv6 方括号解析兼容」）

- **全部原创**：本版没有同步任何上游新代码。两个新数据源是公开 GitHub raw 列表（只拉数据文件、不搬代码），
  liaowan001/cf-best-ip 与 yilovezy/cf-best-ipv6 未登记进「借鉴项目登记」（不是借鉴功能想法，只是数据源，
  与 IPDB 的数据文件同等对待）；若以后从这两个仓库借鉴功能，再按规矩登记。
- **IPv6 解析（N7 的后续，原「完整 IPv6 解析 + 探测是另一项，不做」现已落地）**：
  `parsePoolText` 认 `[v6]:端口#标注` / `[v6]#标注` / 裸 `v6#标注` / 裸 v6，方括号剥掉、端口只在
  方括号后可带，按 RFC 5952 规范化（压缩小写）后去重；`[v4]:端口` 也认。写坏的 v6 仍记 `invalidV6`，
  日志措辞从「暂不支持 IPv6 解析」改成「写法无法解析」。浏览器 fetch 回退探测与 vless/trojan 节点链接
  用 `urlHostOf` 包方括号（`https://[2606:4700::1]:2053/...`），Node 侧（probe.js / WS 探测 / 下载）
  本来就收裸字面量，不用改。资产、边缘池、手填 IP 读回改用 `normalizeIpAny`，不再只认 v4。
- **真 CF 校验补 v6**：`CF_IPS6_CIDRS` 内置官方 ips-v6 的 2026-12-05 快照（v4 仍走实时拉取的
  `cfState.cidrs`），新增 `ipv6InCidr` 按位比较；不加这层，优质库的段过滤会把 v6 候选整批筛掉。
- **新源接入（优质 IP 库 → 实时源）**：`QUALITY_SOURCES` 5 → 7。
  - `liaowan`：`liaowan001/cf-best-ip` 的 `三网优选.txt`（URL 里中文名做百分号编码），行格式
    `IP:443#CleanIP优选 | 电信 | 48ms`，电信/联通/移动进来源分线标签。
  - `yilovezy`：`yilovezy/cf-best-ipv6` 四个文件（`best_ips.txt` v4 行文本、`mobile_ips.txt` /
    `cernet_ips.txt` v6 裸列表、`ip_pool.csv` 带表头 CSV），单文件失败只记日志，四个全失败才抛错。
    新增 `parseIpPoolCsv`（BOM、引号字段、表头不当 IP、Colo→地区码、Network=mobile→CMCC）。
  - 不纳入 countrymerge、BonXxe1 这类纯 CF 率过低的弱源。
- **版本**：桌面 1.3.10 → 1.3.11（package.json、package-lock 顶层、两份 index.html 徽标）；
  安卓 www 由 `ci/sync-android-www.py` 跟着渲染器同步（本版未重建 APK，安卓仍 1.2.0）；
  `updates.json` 的 windows 条目故意仍留 1.3.9（不打标签、不发 Release）。
- **网页版（v32）没同步的部分与原因**：网页版 `youxuan/index.html` 里有同一套 `parsePoolText`
  与 5 个实时源，本轮按「桌面 + 安卓优先」只改共用渲染器；网页版要一起改的是同一批解析器与源列表，
  另加浏览器探测的方括号 URL。留待网页版 v33 一轮做，避免半套（源接进来却把 v6 当无效丢掉）。
- **测试**：新增 `test/v1311-sources.test.js`（22 个用例：四种 v6 写法、规范化去重、方括号 IPv4、
  写坏 v6 计数、CSV 表头/引号/Colo/Network、两个源的真样本解析、单文件失败、全失败、未知源、
  isTrueCfIp v6 与 /29 位比较、源列表与卡面文案、URL 占位、版本与 updates.json 不变量）。
  旧用例相应更新：N7 的「v6 记无效」改成「v6 进池」、v29 的源列表 5→7 与 mock 补两个新源、
  v135 的 parsePoolText 沙箱改用块首锚点、v31 的 parsePoolText 提取范围、各版本徽标断言。

### 桌面版 1.3.12 / 网页版 v33 / 安卓 1.3.0（2026-12-05，见 handoff「评审收尾 + IPv6 全同步」）

- **全部原创**：本版没有同步任何上游新代码；两个 v6 数据源仍只拉公开数据文件、不搬代码。
- **嵌入式 IPv4 拦截（用户定口径）**：`parsePoolText` 对 `::ffff:1.2.3.4` 这类 IPv4-mapped /
  IPv4-compatible 写法（`[::ffff:1.2.3.4]:443`、带 `#标注`、大写都算）直接拦截并计入
  `invalid` + `invalidV6`，不再落到后面的「IPv4 子串回退」把尾巴 `1.2.3.4` 抠进候选池；
  新增 `isIPv4MappedV6`，桌面渲染器与网页版 v33 同一套。
- **P2-1（TCP 生产路径断言）**：`test/v1310-hunt.test.js` 补一条不注入 `hasNexttrace` 的用例，
  走真实探测（`nexttrace --version` 全 ENOENT）确认选 TCP 且未装 nexttrace 时只跑过 `--version`，
  没有 `--json` / `--tcp` / `tracert` / `traceroute`，也不降级 ICMP。
- **P3-1（清理冗余字段）**：`tracehunt.js`（含 `renderer/` 副本）的 `recordRow` 删掉无人读取的
  `reachedTarget`；是否到达终点只用 `lastMs` 判。
- **P3（空源 200 按失败）**：`fetchQualitySource("yilovezy")` 四个文件均 200 但有效条目为 0 时抛错，
  不再静默记「获得 0 个」当成功；全 404 仍报「四个文件全部拉取失败」。
- **CF_IPS6_CIDRS 快照可见性**：新增 `CF_IPS6_SNAPSHOT_AT = "2026-12-05"`；`fetchQualityLive` 开头
  打印「IPv6 官方段快照 2026-12-05（7 段）」，某源 v6 候选全被段过滤、或部分未命中已知段时各记一行提示。
- **网页版 v33（`youxuan/index.html`）**：同步 1.3.11 的 IPv6 解析器整块（含本次 `::ffff:` 拦截）、
  `CF_IPS6_CIDRS` 七段与 `ipv6ToHex` / `ipv6InCidr` / `isTrueCfIp` 的 v6 分支、`urlHostOf` 包方括号的
  浏览器探测与 vless/trojan 节点链接、`liaowan001` 与 `yilovezy`（四文件 + `parseIpPoolCsv`）两个实时源、
  资产/边缘池/手填 IP/FOFA 改用 `normalizeIpAny`；**补回 v32 缺失的 `normalizePort` / `resolveProbePort`**
  （v32 已有调用却没定义，会让「开始优选」直接 ReferenceError）。标题与徽标 v33。
- **测试清理**：`test/v1311-sources.test.js` 补齐「缺组」样本（9 组 v6）、CSV 真实空行、`/29` 下界
  `2a06:98bf::1` 断言；`test/v30-phase2.test.js` 版本标题跟进（1.3.12 · v33）。
- **工作流正本头部**：`ci/workflow-ci-and-build.yml` 头部改成「通用 + 当前版本」口径（当前 1.3.12），
  发版前仍需人工整份覆盖到 `.github/workflows/ci-and-build.yml`。
- **安卓 1.3.0**：`android-app/android/app/build.gradle` 的 `versionName 1.3.0` / `versionCode 4`
  （`android-app/package.json` 同步 1.3.0），跑 `ci/sync-android-www.py` 生成 www 与 assets。
- **版本**：桌面 1.3.11 → 1.3.12（package.json、package-lock 顶层、两份 index.html 徽标、README）；
  网页版 v32 → v33、安卓 1.2.0 → 1.3.0。`updates.json` 的 windows（1.3.11）与 android（1.2.0）
  条目**保持已发版版本不变**，本版不打标签、不发 Release。
- **测试**：新增 `test/v1312-review.test.js`（嵌入式拦截两侧同口径、P2-1/P3/P3-1、快照日志、
  网页版 v33 同步与版本纪律 23 个用例）。

### 桌面版 1.3.13 / 网页版 v34 / 安卓 1.3.1（2026-12-06，接入 v6 池 11 项新源 + 精简去重）

- **全部原创**：本版没有同步任何上游新代码（四个上游项目仍无结构变化）；接的 11 项都是公开数据源
  （GitHub raw 列表 / 公开 API / 页面），只拉数据、不搬代码，因此**不登记进「借鉴项目登记」**。
  IPDB 只用它官方优选 API（`ipdb.api.030101.xyz/?type=bestcf&country=true`）返回的数据，不用它的
  功能、不登记；joname1 v4 不接（是 LeilaoMi top200 的真子集），NiREvil v6 不接（占位数据），
  FindPing 只当人看的参考页不建解析器；结论里 8 个实测排除源一律不接。
- **优质库实时源 7 → 19**：`QUALITY_SOURCES` 新增 lancelot / leilaomi / uouin / vvhan / lzj /
  yuanxiawan / ipdbapi / cml090227 / jonamev6 / cleanip / cfhub / nirevil；`fetchQualitySource`
  对应分支全部返回 `{entries, invalid, invalidV6, netZero}`，多文件源统一走新的 `fetchQualityFiles`
  （单个失败只记日志、全失败或 200 但 0 条有效才抛错）。（1.3.16 补记：1.3.15 起 joname1 v6 已移除，实时源为 18 个；本段保留 1.3.13 当时口径。）
- **页面 / JSON 型源**：`parseCleanIpHtml` 只取「电信 / 联通 / 移动 / IPv6」四个分列精选、严格跳过
  「全网」（29 条云厂商非 CF IP）；`parseCfhubPools` 只取 `published === true`（跳过 `other` 与
  `national` v4），标签 `cfhub-<isp>-v<family>`，`median_ms` 只作跨线参考；`parseNirevilV4` 取
  `ip + colo`，段外地址交给 `isTrueCfIp`。
- **清洗与精简**：解析与 `addToPool` 两道拦 IPv4 末段 `.0`（计 `netZero`，不污染 `invalid`）；
  `pushBad` 只把 4 组数字的点分残段计无效（速度 / 域名 / 更新标记 / 版本号不再污染统计）；
  `pruneEntriesBySlash24` 在多源汇总入池前按 `/24` 抽样（默认每段 2 个，可选 1 个 / 关闭全量），
  打分优先多源交叉 + 带分线标签，IPv6 全保留，日志打印精简前后数量。
- **网页版 v34**：`youxuan/index.html` 同步同一套解析器与 19 个源；浏览器跨域受限的源走
  「直连 → allorigins 中转」兜底（`corsRelayUrl` / `webFetchChain`），仍失败只跳过该源。
- **安卓 1.3.1（versionCode 5）**：跑 `ci/sync-android-www.py` 生成 www 与 assets。
- **版本**：桌面 1.3.12 → 1.3.13（package.json / package-lock / 两份 index.html 徽标 / README）、
  网页版 v33 → v34、安卓 1.3.0 → 1.3.1；`updates.json` 的 windows（1.3.11）与 android（1.2.0）
  条目**保持已发版版本不变**，本版不打标签、不发 Release、不动 `.github/workflows/`。
- **测试**：新增 `test/v1313-sources-prune.test.js`；旧用例的版本 / 徽标 / 源列表断言同步跟进。

### 桌面版 1.3.14 / 网页版 v35 / 安卓 1.3.2（2026-12-06，清理 COMMUNITY_SOURCES 与双端对齐）

- **全部原创**：本版没有同步任何上游新代码；四个上游项目（CFST-GUI、MIKASA、IPDB、cfnb）无结构变化。
- **社区聚合源 7 → 5（Lei 2026-12-06 03:10 定，A1）**：`COMMUNITY_SOURCES` 移除 `svip`（`svip-s/cloudflare_ip`，
  实测 0/382 真 CF，全是反代）与 `joname`（`joname1/BestCFip` 的 `ipv4.txt`，是 LeilaoMi top200 的真子集）。
  桌面端（两份 index.html）、网页版、安卓 www 同步移除；`SRC_META.community` 副标题改成「五个社区公开源聚合」。
  新增测试断言这两个地址与源键在全仓生产代码中不再出现（`test/v1314-sources.test.js`）。
- **`8.6.112.47` 不放宽、不加白名单（Lei 定，A2，无逻辑改动）**：RIPEstat 2026-12-06 查 `8.6.112.0/24` 为
  **AS13335 CLOUDFLARENET**，但该段不在 Cloudflare 已发布的 `ips-v4` 列表里，所以 `isTrueCfIp` 继续按段过滤拦截。
  理由记在两侧 `isTrueCfIp` 上方的注释：未列举的地址不适合当优选端点，自己加白名单只会把它当可用端点推上去。
- **网页版对齐桌面（B3–B5）**：
  - `fetchQualitySource` 的 `cfyes` / `vps789` 分支在 0 条时不再抛错，改与桌面一致返回空 entries（日志照常记
    「获得 0 个」）；`cfyesEntries` / `vps789Entries` 两个具名归一化函数补进网页版，两边同一套。
  - `wetest` 的 0 行报错两侧文案统一（「微测网：未解析到任何优选地址（表格解析到 0 行，页面结构可能已变）」）；
    复核时发现原评审说「桌面 wetest 不抛」与代码不符——桌面 `parseWettestHtml` 本来就抛，真正不一致的是
    cfyes / vps789 与报错文案。
  - 网页版 `isTrueCfIp` 接受 `{cidr:"…"}` 对象（以前只接字符串，传对象进来会静默全 false）。
  - 日志统一：前缀 `优质 IP 库 <源名>`（桌面原来是 `优质 <源名>`）、单源拉取失败统一 `warn`（整批失败仍 `err`）、
    段过滤数字统一「获得 N 个，段过滤掉 M 个」（N 为过滤前条数；网页版原来报的是过滤后条数、措辞「过滤非 CF 段」）。
- **C7：joname1 v6 与 LeilaoMi v6 完全重叠**：2026-12-06 实拉 `joname1/BestCFip/main/ipv6.txt` 39 条，
  `bestip.leilaomi.cc.cd/sub?top=200&family=v6` 39 条，**交集 39，前者是后者的真子集**（评审当时的「32 vs 32」
  是更早一份快照，行数会随上游更新）。处理：源保留（LeilaoMi 挂了还有冗余），但 `QUALITY_SOURCES` 给
  `jonamev6` 与 `leilaomi` 同标中性上游键 `upstream:"shared-v6-set"`（派生方向无法确定，不代表 LeilaoMi 派生；两源同组，去重计分），`pruneEntriesBySlash24` 的「多源交叉 ×10」按 `e.srcUpstream || e.src`
  数上游，同一个上游不会被两个源键撑成两分。IPv6 本来不参与 `/24` 精简，这条改动对当前保留数没有影响，
  是为以后 v6 也精简时不虚高。（1.3.16 补记：1.3.15 起 joname1 v6 整条移除、`shared-v6-set` 作废，改为 `QUALITY_UPSTREAM_GROUPS` 的 leilaomi-cml / lzj 两组；本段保留 1.3.14 当时口径。）
- **C8：CleanIP「全网」不是四列并集**（实拉核实 2026-12-06）：页面 189 张卡 = 全网 118 + 电信 21 + 联通 20 +
  移动 20 + IPv6 10；**全网与四列交集 0**，是另起一份的聚合榜。全网 118 个里 84 个在官方 `ips-v4` 内、
  34 个不在（含 `8.6.112.77/.234/.243` 这三个 AS13335 段外地址 + 约 30 个云厂商 VPS IP）；四列 66 个（71 张卡去重后）里只有
  联通列 2 个段外（2026-12-06 09:10 复拉：全网已变为 121 张卡、联通段外 3 个——上游页面会变，数字以实拉时为准）。继续严格跳过「全网」，代码注释与桌面面板 ⑨ 的说明改成这次实测口径（1.3.13 历史章节里的旧措辞按先例保留，不动）。
- **C9：辣子鸡「约 73.3%」出处确认**：`33/45 = 73.3%`，来自 `v6 池核验（第 1、2 份）`（2026-12-05 23:45 CST
  实拉，头行时间戳 `12-05 23:33`，HTTP 200、52 行 → 45 去重 v4 里 33 个真 CF + 6 行 v6 5 个 IP）。
  面板措辞不改；这是单次抽测，不是长期统计。
- **B6**：`test/v1312-review.test.js` 里「工作流正本头部：通用 + 当前 1.3.12 口径」的过期标题改成不带版本号的写法。
- **版本**：桌面 1.3.13 → 1.3.14（package.json / package-lock 顶层 / 两份 index.html 徽标 / README）、
  网页版 v34 → v35、安卓 1.3.1 → 1.3.2（versionCode 6）；`updates.json` 的 windows（1.3.13）与 android（1.3.1）
  条目**保持已发版版本不变**，本版不打标签、不发 Release。`ci/workflow-ci-and-build.yml` 与其
  `.github/workflows/` 副本本版**都不动**（两份当前逐字节一致，改头部反而会再次造成不一致）。
- **测试**：新增 `test/v1314-sources.test.js`；旧用例的版本 / 徽标 / 安卓版本断言同步跟进。

### 桌面版 1.3.15 / 网页版 v36 / 安卓 1.3.3（2026-12-06，删 joname1 v6、上游归组、稳定性复测与停止保留结果）

- **上游检查（2026-12-06 20:30 CST）**：MIKASA-OPTIMIZER 发 v1.1.1（06 Dec 11:25），同步了它的
  「下载测速候选的稳定性复测」（默认 1 轮、0–5 可调、只展示不参与导出判定）；同版另一项
  「来源全量刷新改为替换式写入」**本版未同步**——它会覆盖用户手动粘贴的候选池，语义要单独拍板。
  CFST-GUI 发 v2.2.7-preview.1（06 Dec 09:53，pre-release，release 页只有构建产物清单、没有功能正文），
  按交付 brief 只借鉴「手动提前终止保留结果」「结果复制默认带端口」两个想法；cfnb / IPDB 无结构变化。
  nexttrace 仍只调命令行、解析输出，没有复制它的 GPL 源码；本版没有搬任何上游代码。
- **删 joname1 v6（Lei 2026-12-06 定）**：`QUALITY_SOURCES` 19 → 18；`fetchQualitySource` 的
  `jonamev6` 分支与 `JONAME_V6_URL` 常量、面板文案（桌面两份 index.html、网页版、安卓 www/assets）
  一起清掉，`README.md` / 本文件口径同步改。理由：它与 LeilaoMi v6 完全重叠（1.3.14 实拉 39 vs 39、交集 39）。
- **上游归组（Lei 定）**：新增 `QUALITY_UPSTREAM_GROUPS = {leilaomi:"leilaomi-cml", cml090227:"leilaomi-cml", lzj:"lzj"}`
  与 `qualityUpstreamOf()`；`fetchQualityLive` 用它写 `e.srcUpstream`。1.3.14 的过渡键 `shared-v6-set` 作废。
  只影响 `/24` 精简的多源交叉打分，拉取与源健康仍按源独立。
- **wetest 严格度对齐**：桌面与网页版统一 `ip && op`（必须同时有 IP 与已识别运营商）；网页版原来会把
  认不出运营商的行收成裸 IP，现已改为跳过。
- **cfyes 防御性 toUpperCase**：`cfyesEntries` 的 `line` 匹配统一 `String(it.line).trim().toUpperCase()`，两侧同口径。
- **cfhub 硬约束保留**：`parseCfhubPools` 的 `published !== true` 与 `national` v4 两道硬跳过一行未动，新增测试锁住。
- **稳定性复测（桌面 / 安卓）**：`desktop.js` 新增 `__yxStabilityStage` + `__yxStabilityRounds`，
  `DS.stabilityRounds` 默认 1（0–5，0 = 关）；渲染器新增 `stabilityPctOf` / `stabilityCandidatesOf` /
  `stabTagHtml`，runTest 在下载段之后、WS 段之前调用。结果只写 `r.stab`，**不碰** `att` / `fail`、
  保留名单、排序与导出；网页版没有下载段，候选恒为空、整段跳过。
- **停止保留结果**：渲染器新增 `finishStoppedRun(stageLabel)`，筛选 / 精测 / 下载+稳定性 / WS 四处的停止分支
  都改成调它：结果照常定版、`runMeta` 按已测条数显示、结果页顶部显示「已手动停止……可复制 / 导出」提示；
  仍不写 runs、不发通知、不自动推 DNS。
- **复制默认带端口**：新增 `copyPortOf` / `copyAddrOf`，结果行复制按钮复制 `IP:端口`（自带端口优先，
  否则导出页默认端口，IPv6 用 `[v6]:端口`）。
- **注释清理**：`test/v1312-review.test.js` 文件头不再写死 `1.3.12 / v33 / 1.3.0`，改成「1.3.12 起的评审收尾用例」。
- **版本**：桌面 1.3.14 → 1.3.15、网页版 v35 → v36、安卓 1.3.2 → 1.3.3（versionCode 7）；
  `updates.json` 的 windows（1.3.14）与 android（1.3.2）条目保持已发版版本不变；不打标签、不发 Release。
  `ci/workflow-ci-and-build.yml` 头部跟进 1.3.15（**发版前需人工整份覆盖到 `.github/workflows/ci-and-build.yml`**）。
- **测试**：新增 `test/v1315-review.test.js`；旧用例的版本 / 徽标 / 源列表 / 停止文案断言同步跟进。

### 桌面版 1.3.17 / 网页版 v38 / 安卓 1.3.5（2026-12-08，配置外置、边缘分离、429 轮换、按线建池、WebDAV 与安卓正式签名）

- **上游同步（CFST-GUI v2.2.8）**：只借鉴「多测速地址 429 自动轮换」的功能想法，代码原创（`source-rotate.js` +
  `probe.downloadOnce`）；未抄其 `probe.download_urls` / 轮换引擎代码。其余 v2.2.8 项（HTML 源提取、主题、
  输入组分享）不在本批，HTML 源提取等 P0-2 落地后的下一批。
- **配置外置（P0-1）**：路径与阈值集中到 `config/`，自定义 eslint 规则 + grep 兜底，CI 跑 `eslint . && npm test`。
- **边缘池打标分离（P0-2）**：traceTop 跳过边缘行；边缘池单独重测，只进「边缘区」，不混主力候选 / Top N。
- **按线建池（P2-7）**：联通榜 / 电信榜 / 移动榜分开，每条带实测轮次与优势值；数据见 `linepool.js`。
- **WebDAV 备份**：只备设置 + 最优 IP 列表；手动/自动触发，密钥默认脱敏。
- **失败行重跑**：> 5 行只重跑失败行一次；阈值与自动巡检同在 `config/app.json` 的 `runtime` 块。
- **安卓 1.3.5（versionCode 9）**：Release 正式签名，四个 Secrets，缺密钥失败；不再 debug 签名发版。
- **版本**：桌面 1.3.16 → 1.3.17、网页版 v37 → v38、安卓 1.3.4 → 1.3.5（versionCode 9）；
  `updates.json` 保持已发版版本不变；`ci/workflow-ci-and-build.yml` 头部跟进 1.3.17，
  `.github/workflows/ci-and-build.yml` 需人工覆盖正本（GitHub App 无 workflows 权限）。

### 桌面版 1.3.16 / 网页版 v37 / 安卓 1.3.4（2026-12-06，TXT 导出 IPv6 方括号、复制带端口开关、CSV 端口写法、替换式刷新与 DNS 半成功）

- **上游复查（2026-12-06 23:40 CST）**：CFST-GUI 发 v2.2.7 正式版（2026-12-06 12:45 UTC 发布，构建提交
  `1566c1785d87afe4d5522780d3bbea5c84427543`，功能提交 `4137008` / `ebe93d4`）；MIKASA 仍 v1.1.1
  （11:25 发布，稳定性 1.3.15 已同步）；cfnb 最新提交仍是 `e4674e1b`（2026-11-29），无新想法；
  IPDB 原始数据文件无结构变化。本版没有搬任何上游代码。
- **TXT 导出 IPv6 方括号（P3，Lei 定）**：`exportText` 的 TXT 分支改用 `urlHostOf(r.ip)`，IPv6 由
  `2606:4700::1:443#…` 变成 `[2606:4700::1]:443#…`，与单条复制 `copyAddrOf` 统一；五份文件同步，
  CSV 的 `ip` 列不变（端口本来就是单列）。
- **复制带端口开关（CFST-GUI v2.2.7）**：`copyWithPortOn()` + 导出页 `expCopyPort` 复选框（默认勾选，
  存 `exp.copyPort`）；关掉时 `copyAddrOf` 返回裸地址。上游的剪贴板回退我们在 v25 已有同思路实现；
  「防重复拼接」不适用（我们的条目 IP 不带端口）。
- **CSV 端口写法（CFST-GUI v2.2.7 的 `export.port_policy`）**：`csvPortSameCol()` + 导出页 `expCsvPort`
  （`separate` 默认 / `same`），同列时 `ip` 列写 `urlHostOf(ip):port`、`port` 列留空，表头不变。
- **替换式刷新（MIKASA v1.1.1）**：`refreshReplace`（默认关）+ 优质源卡片「刷新方式」+ 纯函数
  `qualityReplaceDrop(pool, srcOfIp, keepIps, "quality")`；只删「上一轮优质源写入、本轮未再出现」的条目，
  手动粘贴 / 反代 / 狩猎来源保留。上游是每个来源族都直接覆盖，我们的来源族（CM / FOFA / Censys / 网络链接）
  没有一一对应的独立池，先只在优质源上提供该模式，其余来源继续合并，等有需要再逐族评估。
- **DNS 半成功（CFST-GUI v2.2.7 的 `half_success`）**：`dns.js` 三个 provider 的 `applyPlan` 一条失败后
  继续下一条，统一用 `applySummary()` 返回 `{ok:false, half:true, applied, failed}`；桌面版手动推送、
  定时自动推送都按「🟡 半成功：成功 N 条，失败 M 条」记日志/提示，且不解锁定时自动推送。
- **稳定性说明（P2）**：桌面版页说明补「黄色档位（60–89%）需设 ≥3 轮才可达，默认 1 轮只会出现 0% 或 100%」。
- **死代码（P4）**：两份桌面 `index.html` 删掉零调用的 `stabilityRoundsVal()` 与 `STAB_ROUNDS_DEFAULT`；
  网页版同名纯函数保留（测试锁口径），全仓复查没有其它零调用 stability 辅助函数。
- **评审遗留（F3 / #131）**：README / 本文件 1.3.14、1.3.13 历史段落行尾各补一句指向 1.3.15 的说明；
  `test/v1315-review.test.js` ⑦ 的 `.github` 副本检查改为：口径版本 ≥ `updates.json` 上一发版版本、
  不等于当前版本时必须正好等于上一发版版本、正文（去掉 `#` 头部口径注释块）与 `ci/workflow-ci-and-build.yml`
  逐字节一致。全程不读本机时钟，发版前后都恒成立。
- **未同步的上游项与理由（CFST-GUI v2.2.7）**：输入组 `CFST1:` 分享口令——我们没有「命名输入组」概念
  （候选池只有一份 + 来源合并），做口令等于新造一套概念；金丝雀高峰期 3 级冷却——我们的金丝雀只有轮次开关，
  没有 1/2/3 级巡检模型；有界并发 DNS + 同目标锁——计划最多 6 条、顺序执行已天然串行；
  GitHub 自定义 API / 启动自动检查更新——我们用自有 `updates.json` 清单、不用 GitHub API 导出；
  阶段三提前截止后询问推送——1.3.15 已做「停止保留结果、可导出」，按 v25 口径不自动询问推送；
  CSV 追加对齐 / GitHub CSV 导出——我们没有追加写本地文件或 GitHub 导出功能。
- **版本**：桌面 1.3.15 → 1.3.16、网页版 v36 → v37、安卓 1.3.3 → 1.3.4（versionCode 8）；
  `updates.json` 保持已发版版本不变；`ci/workflow-ci-and-build.yml` 头部跟进 1.3.16
  （**发版前需人工整份覆盖到 `.github/workflows/ci-and-build.yml`**）。
- **测试**：新增 `test/v1316-review.test.js`；旧用例的版本 / 徽标 / 移动复制 / `.github` 不变量断言同步跟进。

### 桌面版 1.3.18 / 网页版 v39 / 安卓 1.3.6（2026-12-13，竞品五件套、离线归属与 BGP 起源、隔离池与来源注册表）

- **上游检查（2026-12-13）**：CFST-GUI 仍 v2.2.8（HTML 源提取本批落地）；MIKASA 仍 v1.1.1（稳定性复测数据本批关账）；
  IPDB 只有数据刷新；cfnb 基线 `e4674e1b` → `93686242`（3 个提交，结论「部分同步」，契约见
  `docs/upstream-cfnb-contract.md`）；新登记 sinspired/CloudflareBestIP 作第 5 个思路源（GPL-3.0，只借思路）。
- **竞品五件套（全端适用子集）**：初测/精测双数并列 + 口径标注（共享带宽初测仅供参考、独占带宽精测为准）；
  注册地 vs 实际出口并列（Anycast 下 colo ≠ 注册地）；运营商标注 + 延迟方差（σ）；复测失败项独立清单 +
  一键完整复测（只测失败 IP、不改候选池、绕过历史跳过）；条目级来源溯源（来源 + 本轮时间）。
- **来源注册表五分类（折入五件套第 5 条）**：`config/source-registry.json` + `registry.js`，官方段 / AS209242 /
  已知上游 / 待验 / 隔离，每条带来源时间戳；上游准入门 `admissionOf()` 挂同一张表；`ci/purity-check.mjs`
  输出逐条 PASS/FAIL 清单（ducky 条件 1/2/3/7）。
- **离线归属（桌面 only）**：`attrib.js` 把 ispip 国内跳归属与本地 BGP 起源 ASN 合成一个模块，三层证据分开
  （ispip 归属 / BGP 起源 / ispip 自检当前运营商；自检不覆盖归属）；BGP 只出起源 ASN、不做逐跳归因；
  缓存 24h / 7 天回退 / `SCHEMA_VERSION` / SHA-256 绑定，多源不同步先到先得、回退不混版本。
- **traceroute 增强（桌面 only）**：`netroute.js` 结果带 `targetHit` / `entryAsn` / `pathAsns`（逐跳 ASN 标记），
  `routeTargetHit` / `sortByTargetHit` 做终点命中优先排序（只改展示顺序）；全端证据分级文案把
  入口 ASN / 路径 / 标签分开存与展示，明确「起源 ASN ≠ 路径 ASN」。
- **自定义 SNI / Host / path + CF-Ray 404（桌面 only）**：`probe.sniProbe` 复用 WS 传输，返回
  `evidence:"additional"`；404+CF-Ray 只说明「到了带 CF-Ray 的边缘」，反代也可能带，任何输出路径都不单独产出
  真 CF 标签。真 CF 仍只认官方 ips-v4 或 AS209242（+ WS 探针）。
- **CFST-GUI v2.2.8 HTML 源提取 + URL 去重**：`looksLikeHtml` / `stripHtmlToText` / `parseHtmlIpList` +
  `normalizeUrlKey` / `importedUrlKeys`，手填链接导入时 HTML 自动转文本，同一链接成功导入过就不再重拉。
- **cfnb 部分同步**：只跟 `BANDWIDTH_NODE_INTERVAL`（`config download.nodeIntervalMs`，默认 0 = 关，桌面/安卓
  下载段生效，网页无下载段不适用）；权重（TCP 8 / HTTP true / JITTER 10）与 `BANDWIDTH_WORKERS 3→1` 不跟，
  理由见契约文档（量纲不同、会破坏既有证据口径）。
- **隔离池**：linux0922（15 条，其中 4 条 `104.29.*` 验纯失败封禁）、luckyops/add.txt（59 条，对正式池去重后 37 条已在池、真新增 22）、
  mystvbox+vipmc838 103 条（v4 81 + v6 22）只进隔离观察池（每条带状态与来源时间戳），与正式池永不混池；
  验纯 155 条 = 通过 151 + 失败 4（linux0922 的 4 个 `104.29.*` 不在官方段内，标 `blocked` / `purity-failed`，
  上游同步也不得拉回 `pending-line-test`，见 `registry.syncStatusOf` / `mergeSync`）。
  定版待测批次 **136 条 = 114 v4（11 + 22 + 81）+ 22 v6**，三组来源分开记；已在正式池的条目标 `in-formal-pool`，
  不让 Lei 重测已知 IP（去重工具 `ci/isolated-dedupe.mjs`，池快照不入仓）。
- **版本**：桌面 1.3.17 → 1.3.18、网页版 v38 → v39、安卓 1.3.5 → 1.3.6（versionCode 10）；
  `updates.json` 保持已发版版本不变；`ci/workflow-ci-and-build.yml` 头部跟进 1.3.18
  （**发版前需人工整份覆盖到 `.github/workflows/ci-and-build.yml`**）。
- **未做的上游项与理由**：sinspired 的 ProxyIP 四分类（暂缓专题，真 CF 标准不降级）、Mihomo 内嵌真实代理
  （只借概念，GPL 分发合规复杂）、流媒体解锁检测（弱相关、端点脆弱，不采纳）；其官方 CIDR 表已污染
  （530 万 vs 官方 152 万），不采纳其官方判定。
- **测试**：新增 `test/v1318-attrib.test.js`（离线归属 / 注册表 / SNI / routeTargetHit）与
  `test/v1318-review.test.js`（五件套渲染层、复测入口、HTML 提取、来源表、版本与发版纪律）。
