#!/usr/bin/env bash
# 单元测试（node --test）：CI 的 test job 和本地都跑这一个脚本。
# 用法：bash ci/test.sh
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# 工作流正本（ci/workflow-ci-and-build.yml）与仓库里生效的那份是否一致。
# 仓库连接的 GitHub App 没有 workflows 权限，改不了 .github/workflows/，
# 正本改了就得人手动复制过去；不一致就在这里提醒一句，不让它静默过期。
if [ -f "$repo_root/ci/workflow-ci-and-build.yml" ] && [ -f "$repo_root/.github/workflows/ci-and-build.yml" ]; then
  if ! cmp -s "$repo_root/ci/workflow-ci-and-build.yml" "$repo_root/.github/workflows/ci-and-build.yml"; then
    echo "::warning title=工作流正本未同步::ci/workflow-ci-and-build.yml 与 .github/workflows/ci-and-build.yml 不一致，请把正本内容覆盖到后者"
    echo "警告：ci/workflow-ci-and-build.yml 与 .github/workflows/ci-and-build.yml 不一致" >&2
  fi
fi

# 历史测试以前写死作者本机的绝对路径；2026-12-05 起路径统一从 youxuan-desktop/config/index.js 取，
# 不再需要软链，CI 与任意机器都直接跑。
# 要验别的部署产物时：YOUXUAN_WEB_PATH=/path/to/index.html bash ci/test.sh（变量只在 config/ 里读）

cd "$repo_root/youxuan-desktop"
npm ci --no-audit --no-fund
# 1.3.17（P0-1）：自定义 eslint 规则禁硬编码路径，再跑单元测试
npm run lint
npm test
