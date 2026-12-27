# 2026-12-27 周并复核：passerby7890/cfips（三网 v4 + v6）

> 来源：`📡 优质 CF IP 库持续搜寻` 2026-12-27 00:38 CST 巡检记入「本周待并入」；由 `📦 每周并入优质 CF IP 新源` 2026-12-27 21:30 周并任务复核并入。
> 只做数据并入（来源注册表 + 隔离池），**未改抓取代码、未进 `QUALITY_SOURCES`**，未动版本号 / `updates.json` / `.github/workflows`，不打标签、不发 Release。

## 源信息（2026-12-27 21:38 CST 实拉）

- 仓库：`passerby7890/cfips`（CF-Global-QuadNet-Feed v5.0.1，三网 v4 + v6 双栈）
  - 0 star、0 fork、无 license 字段、2026-10-20 创建的自跑源，默认分支 `main`
  - 活跃度：`best_ips.json` 的 `updated_at` = `2026-12-27T09:09:15Z`（17:09 CST），最近提交 `2026-12-27T09:12:43Z`；12-25 ~ 12-27 连续自动更新，约每 6h 一轮（README 自述每 30 分钟一轮），GitHub Actions 自动提交 `chore: auto update optimized IPs [skip ci]`
- URL（raw，main 分支）：
  - v4：`https://raw.githubusercontent.com/passerby7890/cfips/main/output/ct.txt`（42 行）、`output/cu.txt`（37 行）、`output/cm.txt`（42 行）
  - v6：`output/ct_v6.txt`（21 行）、`output/cm_v6.txt`（9 行）；`output/cu_v6.txt` 仍为 **404**（联通 v6 池为空）
  - 总表：`output/best_ips.json`（78,999 字节，`version` v5.0.1）
- 口径：三网独立输出（CT/CU/CM）+ 独立 IPv6 池；候选来自 DoH 锚点、HostMonit / WeTest / uouin 榜单与同 /24 邻居平移，之后经 TCP 快筛 → TLS + `/cdn-cgi/trace` → WebSocket `101` 去毒 → 2MB 吞吐测速 → 跨轮 EWMA 排序。
  - ⚠ `best_ips.json` 的 `colo` 列是境外验活点（本次见 `PDX`/`IAD` 等），**不能当机房依据**；机房以 `country` / `real_cn_country` 为准。
  - 行格式：`IP#SG` / `#HK` / `#JP`（地区标签；v4 标签分布 HK 79 / SG 39 / JP 3；v6 标签 SG 21 / HK 9）。

## 验纯（对照 Cloudflare 官方段）

- 2026-12-27 实拉 `https://www.cloudflare.com/ips-v4`（15 段）与 `ips-v6`（7 段），与注册表 `official` 快照一致（sha256 `5eb51ed95fcb…`）。
- 逐条复核：**151/151 = 100% 真 CF**
  - v4：121/121（ct 42/42、cu 37/37、cm 42/42，去重后 121 条，无跨文件重复）
  - v6：30/30（ct_v6 21/21、cm_v6 9/9）
- 无段外地址、无重复行；未产生 blocked 条目。

## 去重与净新增（对照仓库现有池）

去重基线（2026-12-27 实拉 / 注册表快照）：

| 池 | v4 | v6 |
|---|---:|---:|
| 注册表隔离池（既有 4 组，含 blocked） | 852 | 91 |
| 内置 `QUALITY_POOL_TEXT`（481 行，去 .0 后 479） | 479 | 0 |
| 17 个可拉实时源并集（18 源里 `cfyes` API 超时、`cml090227` 三端点 404） | 1,068 | 216 |
| **并集** | **2,309** | **303** |

命中（不重复登记）的 7 条 v4：

- `172.64.229.10` — 已在注册表隔离池（mystvbox 组 measured-pass）
- `162.159.153.2` — 在内置 479
- `172.64.145.202`、`172.64.152.241` — 在 cfhub
- `172.64.145.93` — 在 cfhub / yilovezy
- `172.64.229.161` — 在 yilovezy
- `172.66.130.100` — 在 cleanip / liaowan / uouin

**净新增 144 条 = 114 v4（ct 38 / cu 36 / cm 40）+ 30 v6（ct 21 / cm 9）**，v6 与现有池零重合。

说明：
- `cfyes`（HostMonit POST API）本次连接超时（40s），未纳入并集；`cml090227` 三端点仍 404（与 2026-12-27 00:38 巡检记录一致）。
- 与 ducky 的 14,033 条正式池快照（`formalPool`，2026-12-04）**未复核**（仓库不存池快照）；若后续拿到正式池导出，用 `ci/isolated-dedupe.mjs` 复验。

## 并入方式

- `youxuan-desktop/config/source-registry.json`：
  - `pending` 新增 `passerby7890-cfips` 条目（count 151 = 源文件总行数）
  - `isolated` 新增 `passerby7890-cfips` 组：114 条 `items`（v4）+ 30 条 `itemsV6`（v6），全部 `pending-line-test`，条目 `note` 记 `ct · SG` 这样的来源分线 + 地区标签
  - `batch` 余量更新为 821 v4 + 113 v6 = 934 条（`id` 仍为定版 `2026-12-13-136`）
- 五份页面（网页 `youxuan/index.html`、桌面两份 `youxuan-desktop/index.html` + `renderer/index.html`、安卓 `android-app/www/index.html` + `android/app/src/main/assets/public/index.html`）的 `__yxRegistrySummary` 快照同步，桌面两份与安卓两份分别保持逐字节一致。
- 测试同步：`test/v1318-attrib.test.js`（待验源 3 个、隔离池 v4 966、验纯 962 通过 / 4 失败）、`test/v1318-fix.test.js`（五组待测 821 + 113 = 934，新增 passerby7890 组逐条验纯 / 去重 / 未进 known 用例，去重 CLI 副本摘掉本组）。
- 这把源仍是**隔离观察池待 Lei 实线测**状态；要把它变成实时源（`QUALITY_SOURCES`）需要另改抓取代码（新 `fetchQualitySource` 分支 + 渲染器 + 测试），按周并任务口径本次不硬改。
