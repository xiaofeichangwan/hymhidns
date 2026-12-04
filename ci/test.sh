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

# 历史测试文件（test/v131-overview.test.js、test/v135-n1-n9.test.js）原本写死作者本机的
# 绝对路径 /home/hatch/workspace/hymhidns-deploy/youxuan/index.html，靠这里建软链才跑得通。
# 2026-12-05 起测试自己用 WEB_PATH 环境变量覆盖、默认取本仓 youxuan/index.html，
# 不再需要软链（那段 hack 已删，CI 与任意机器都直接跑）。
# 要验别的部署产物时：WEB_PATH=/path/to/index.html bash ci/test.sh

cd "$repo_root/youxuan-desktop"
npm ci --no-audit --no-fund
npm test
