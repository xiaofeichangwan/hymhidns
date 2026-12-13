# 上游同步契约：cfnb（1.3.18）

> 复核条件第 4 条要求：cfnb 3 个新提交先评估、后同步，结论分三档写死（同步 / 部分同步（附理由）/ 不跟（附理由）），
> 基线前移留 commit 清单与三档契约记录；若同步带宽参数，三端同批改或写明不同步理由。

## 一、基线前移

- 旧基线：`e4674e1b`（2026-11-29，SYNC-RULES.md 原记录，440 commits）
- 新基线：**`93686242`**（2026-12-08 01:11 +0800，HEAD）
- 覆盖提交（`e4674e1b..93686242`，共 3 个）：

| commit | 时间（+0800） | 改动 | 内容 |
|---|---|---|---|
| `c592bdee` | 2026-12-07 19:20 | README.md | 只改文档（93+/92−） |
| `d34824b6` | 2026-12-07 19:35 | config.json、main.py | 评分权重与带宽参数大改；删 `exit_ips_map` |
| `9368624` | 2026-12-08 01:11 | main.py | 路径基准 `BASE_DIR`；`fail()` 统一非 0 退出码 |

`d34824b6` 的具体参数变化（实拉 diff 核实）：

| 参数 | 旧 | 新 |
|---|---|---|
| `TCP_LATENCY_WEIGHT` | 0.0 | 8.0 |
| `HTTP_LATENCY_ENABLED` | false | true |
| `JITTER_WEIGHT` | 3.0 | 10.0 |
| `BANDWIDTH_WORKERS` | 3 | 1 |
| `BANDWIDTH_NODE_INTERVAL` | — | 0（新增） |
| 出口 IP 风险查询 | `availability` 的 `ips_seen` | 改用节点 IP（`exit_ips_map` 删除） |

## 二、三档结论：**部分同步**

### 2.1 同步（1 项）

- **`BANDWIDTH_NODE_INTERVAL` → `config download.nodeIntervalMs`（默认 0 = 关）**
  - 桌面下载段逐 IP 之间按该值等待（3 条并发 lane 各自在开测前等待），避免连续打满触发 429；
  - 参数进 `config/app.json` 的 `download` 块，env `YOUXUAN_DOWNLOAD_NODE_INTERVAL_MS` 可覆盖；
  - 三端口径：网页版没有逐 IP 下载段（浏览器测不了），**不适用**而非「不同步」；安卓桥接的下载段
    走同一份 `desktop.js`，随 config 生效。

### 2.2 不同步（4 项，附理由）

| 项 | 不同步理由 |
|---|---|
| `TCP_LATENCY_WEIGHT` 0→8、`HTTP_LATENCY_ENABLED` false→true、`JITTER_WEIGHT` 3→10 | 这是 cfnb 自己评分模型的量纲（延迟/抖动按 0–10 权重混进综合分）。我们的评分口径是 `jit 0.5 / loss 8 / dlCap 80`（1.3.16 起），单位是 ms 惩罚项，量纲不同；直接搬会改变 1.3.17 已冻结的证据口径（ducky 条件 5：不破坏既有证据口径）。要调权重必须单独做敏感性分析（P2-8 仍冻结）。 |
| `BANDWIDTH_WORKERS` 3→1 | 我们的下载段是 3 条 lane + 4 分片 Range GET，和 cfnb 的单 IP 流式下载是两套并发模型；把 lane 降到 1 会把下载段耗时拉长 3 倍，收益不明。节流需求已由 `nodeIntervalMs` 覆盖。 |
| 出口 IP 风险查询改用节点 IP / 删 `exit_ips_map` | 我们没有「DNS 推送前按出口 IP 风险过滤」这条链路（DNS 推送只做 A/AAAA 与分运营商），没有可同步的对象。 |
| `BASE_DIR` / `fail()` 退出码 | 我们是 Electron 应用 + `config/` 路径层（1.3.17 P0-1），路径基准已等价实现；退出码语义只对 CLI 有意义。 |

## 三、同步表规模抽查（回应条件 5）

cfnb 只同步过来「想法」，没有把它的表或配置整份搬进仓库：
- `config/app.json` 的 `download` 块 6 个字段，本批只新增 1 个（`nodeIntervalMs`）；
- 没有新增任何 IP 数据表、没有引用 cfnb 的 `config.json`；
- 上游表规模的变化不影响我们的真 CF 判定（判定只用官方 ips-v4 / AS209242，见 `registry.js`）。

## 四、下次同步时要看的

- cfnb 无 releases/tags，看提交记录；重点看 `config.json` 新增参数与 `main.py` 的过滤链路变化。
- 若它把权重改成「可关闭 / 可选」而不是硬编码默认值，可以再评估是否借这个形态（仍不搬数值）。
