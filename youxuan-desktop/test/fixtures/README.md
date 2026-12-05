# test/fixtures

1.3.7 起这里不再放任何静态证书或私钥。

以前有一对自签的 `cert.pem` + `key.pem`（给 127.0.0.1 的测试 TLS 服务器用）。
虽然只是测试用途、且 2026-12-05 已过期，但 `key.pem` 里确实是
`-----BEGIN PRIVATE KEY-----` 开头的一把真私钥，放在公开仓库里会被密钥扫描告警，
也容易让人误会本项目在发钥匙。

现在改成：跑测试时由 `test/fixtures/tls.js` 的 `selfSignedPair()` 用 openssl
临时生成一对（进程内缓存，临时目录用完即删）。用到它的测试：

- `test/probe.test.js`（真实 TCP/TLS 探测器）
- `test/v26v27-sync.test.js`（下载分片校验）
- `test/ws-probe.test.js`（WS 握手探测）

依赖系统里有 `openssl`（CI 的 ubuntu-latest、macOS、Git for Windows 都自带）。
证书内容不影响测试：客户端是 `rejectUnauthorized:false`（裸 IP 测速通道）。
