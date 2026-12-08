/**
 * eslint-rules/no-hardcoded-paths.js — 禁硬编码本机路径（1.3.17，P0-1）
 *
 * 为什么自己写规则：测试和脚本里反复出现「这台机器上」的绝对路径与本机环境变量
 * （/workspace/...、/home/...、C:\...、process.env.WEB_PATH / GH_WORKFLOW / REPO_ROOTS），
 * 同步到另一台机器就被覆盖或直接 ENOENT。路径只能从 config/ 拿。
 *
 * 规则做三件事：
 *   1. 字符串字面量 / 模板字符串里出现绝对文件系统路径 → 报错；
 *   2. process.env.<本机路径变量> → 报错（config/ 目录豁免，它才是读取环境变量的地方）；
 *   3. 给出中文提示，告诉改用什么。
 */
"use strict";

const ABS_PATH_PATTERNS = [
  /^\/(?:workspace|home|Users|root|mnt|opt|srv|private\/var)\//,
  /^[A-Za-z]:[\\/]/,
  /^~[\\/]/,
];

/* 历史踩过的本机适配变量；只列路径类，不动 USERPROFILE / PORTABLE_EXECUTABLE_DIR 这类
   运行时本来就该由 Electron/系统提供的环境变量。 */
const FORBIDDEN_ENV = new Set([
  "WEB_PATH",
  "GH_WORKFLOW",
  "REPO_ROOTS",
  "REPO_ROOT",
  "WORKFLOW_PATH",
  "DEPLOY_PATH",
  "HYMHIDNS_ROOT",
  "YOUXUAN_WEB_PATH",
  "YOUXUAN_REPO_ROOT",
]);

function isAbsoluteFsPath(s) {
  if (typeof s !== "string" || !s) return false;
  return ABS_PATH_PATTERNS.some((re) => re.test(s));
}

function isConfigFile(filename) {
  const f = String(filename || "").replace(/\\/g, "/");
  return f.includes("/config/") || f.endsWith("/config");
}

module.exports = {
  meta: {
    type: "problem",
    docs: { description: "禁止硬编码本机/仓库绝对路径与本机路径环境变量，统一走 config/" },
            schema: [],
    messages: {
      hardcodedPath: "不要写死本机/仓库绝对路径「{{value}}」：路径统一从 config/ 取（require(\"../config\") 的 paths），需要换目录用 YOUXUAN_* 环境变量在 config/index.js 覆盖。",
      hardcodedEnv: "不要直接读 process.env.{{name}}：本机路径环境变量只在 config/index.js 读，业务代码用 paths.*；要覆盖请用 YOUXUAN_* 前缀并在 config/ 里接。",
    },
  },
  create(context) {
    const filename = context.getFilename();
    if (isConfigFile(filename)) return {};
    return {
      Literal(node) {
        if (typeof node.value === "string" && isAbsoluteFsPath(node.value)) {
          context.report({ node: node, messageId: "hardcodedPath", data: { value: node.value } });
        }
      },
      TemplateElement(node) {
        const raw = node.value && node.value.cooked;
        if (typeof raw === "string" && isAbsoluteFsPath(raw)) {
          context.report({ node: node, messageId: "hardcodedPath", data: { value: raw } });
        }
      },
      MemberExpression(node) {
        if (!node.computed && node.object && node.object.type === "MemberExpression") {
          const o = node.object;
          if (o.object && o.object.type === "Identifier" && o.object.name === "process" &&
              o.property && o.property.name === "env" && node.property && FORBIDDEN_ENV.has(node.property.name)) {
            context.report({ node: node, messageId: "hardcodedEnv", data: { name: node.property.name } });
          }
        }
      },
    };
  },
};
