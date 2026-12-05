/**
 * test/fixtures/tls.js — 测试用的自签 TLS 证书对（运行时生成，不落仓库）
 *
 * 为什么不再把 key.pem / cert.pem 放进仓库：那对文件里是真私钥（虽然是自签、
 * 只给 127.0.0.1 的测试服务器用、早过期了），但它仍然是一把 `BEGIN PRIVATE KEY`
 * 躺在公开仓库里，会被密钥扫描器告警，也会让人误会本项目在发私钥。1.3.7 起
 * 改成每次跑测试时用 openssl 现生成一对，进程内缓存，用完即删（虚拟目录）。
 *
 * 三个用到 TLS 服务器的测试（probe / v26v27-sync / ws-probe）都调
 * selfSignedPair()；证书内容本身无所谓——测试里的客户端是
 * rejectUnauthorized:false（裸 IP 测速通道，见 probe.js 文件头）。
 *
 * 依赖：系统有 openssl（CI 的 ubuntu-latest、macOS、Git Bash 都自带；
 * Git for Windows 安装时也带 openssl）。没有的话这些测试会直接报错，
 * 报错信息里写清楚缺什么——总比偷偷跳过、让 TLS 相关回归漏过去好。
 */
"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

let cached = null;

function selfSignedPair() {
  if (cached) return cached;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "youxuan-tls-"));
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  try {
    execFileSync(
      "openssl",
      [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", keyPath,
        "-out", certPath,
        "-days", "2",
        "-subj", "/CN=localhost",
      ],
      { stdio: "ignore" }
    );
    cached = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  } catch (e) {
    throw new Error(
      "生成测试用自签证书失败：需要系统里有 openssl 命令（1.3.7 起不再把私钥放进仓库）。原始错误：" +
        (e && e.message ? e.message : e)
    );
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  return cached;
}

module.exports = { selfSignedPair };
