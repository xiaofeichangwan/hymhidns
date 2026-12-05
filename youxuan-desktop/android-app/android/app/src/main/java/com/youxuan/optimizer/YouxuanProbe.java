package com.youxuan.optimizer;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import androidx.core.content.FileProvider;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSession;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * YouxuanProbe — 原生探测插件（全部原创代码）。
 *
 * 功能想法借鉴 CFST-GUI / MIKASA-OPTIMIZER（见 ~/workspace/youxuan-desktop/SYNC-RULES.md），
 * 代码一行也没有复制，全部是为本项目新写的。
 *
 * 职责：浏览器 WebView 做不到的真实网络测量 ——
 *   真实 TCP 建连耗时、真实 TLS 握手耗时、/cdn-cgi/trace 的 colo/loc、
 *   按 IP 的 HTTP Range 分片下载测速、系统 DNS 解析。
 * 另外提供 Cloudflare DNS 读写、Telegram 通知、本地设置存储（与桌面版 preload 同构）。
 * 更新检查（checkUpdate / downloadUpdate）：拉我们自己托管的更新清单，
 * 比版本，下载 APK 后先验 SHA256，对不上就删掉、绝不安装；校验通过才调
 * 系统安装器，由用户在系统界面确认安装，绝不静默安装。
 * 清单与下载都走默认证书校验的 HttpsURLConnection，不走 trust-all 测速通道。
 *
 * 安全说明（请读完）：
 *   probe/download 为了“按指定 IP 测速”，必须直连该 IP 再用 SNI
 *   speed.cloudflare.com 做 TLS 握手。直连 IP 时系统 CA 无法按 IP 校验
 *   证书主机名，因此这里用了 trust-all 的 TrustManager —— 这只是
 *   测速用的“裸测量通道”，上面只跑 /cdn-cgi/trace 和公开测速文件，
 *   不传任何 token / 密码 / 个人数据。DNS、Telegram 等带凭证的请求
 *   全部走默认校验的 HttpsURLConnection，不经过这条通道。
 *   不要把这段 trust-all 代码复用到任何需要保密的请求上。
 */
@CapacitorPlugin(name = "YouxuanProbe")
public class YouxuanProbe extends Plugin {

    private static final String TAG = "YouxuanProbe";
    private static final String PREFS_NAME = "youxuan_settings";
    private static final String PREFS_KEY_SETTINGS = "settings_json";
    private static final String TRACE_HOST = "speed.cloudflare.com";
    private static final String DOWN_PATH = "/__down";
    private static final String CF_API = "https://api.cloudflare.com/client/v4";
    private static final String TG_API_DEFAULT = "https://api.telegram.org";

    private final ExecutorService workers = Executors.newCachedThreadPool();

    // ------------------------------------------------------------------ util

    private void runAsync(Runnable r) {
        workers.execute(r);
    }

    private static JSObject err(String message) {
        JSObject o = new JSObject();
        o.put("ok", false);
        o.put("error", message == null ? "unknown error" : message);
        return o;
    }

    private static double msSince(long t0nano) {
        return (System.nanoTime() - t0nano) / 1_000_000.0;
    }

    private static double round1(double v) {
        return Math.round(v * 10.0) / 10.0;
    }

    /** trust-all：仅用于测速通道（见类注释）。 */
    private static SSLSocketFactory trustAllFactory() throws Exception {
        TrustManager[] trustAll = new TrustManager[]{
            new X509TrustManager() {
                @Override public void checkClientTrusted(X509Certificate[] c, String a) { }
                @Override public void checkServerTrusted(X509Certificate[] c, String a) { }
                @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            }
        };
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, trustAll, new SecureRandom());
        return ctx.getSocketFactory();
    }

    /** 端口合法化（1.3.6 逐端口探测）：非法/未传按 443。 */
    private static int clampPort(int p) {
        return (p >= 1 && p <= 65535) ? p : 443;
    }

    /** 直连 ip:port，SNI=TRACE_HOST，返回已握手完成的 SSLSocket。 */
    private static SSLSocket openTlsSocket(String ip, int port, int timeoutMs) throws Exception {
        Socket plain = new Socket();
        plain.connect(new InetSocketAddress(ip, port), timeoutMs);
        plain.setSoTimeout(timeoutMs);
        SSLSocket ssl = (SSLSocket) trustAllFactory().createSocket(plain, ip, port, true);
        SSLParameters params = ssl.getSSLParameters();
        params.setServerNames(java.util.Collections.singletonList(
                new javax.net.ssl.SNIHostName(TRACE_HOST)));
        // trust-all 测量通道：不做主机名校验（见类注释）。
        params.setEndpointIdentificationAlgorithm(null);
        ssl.setSSLParameters(params);
        ssl.startHandshake();
        return ssl;
    }

    /** 读到响应头结束，返回 {statusLine, headers, bodyStartOffset} 的原始字节。 */
    private static class HttpResponse {
        int status;
        final java.util.Map<String, String> headers = new java.util.HashMap<>();
        byte[] body;
    }

    private static HttpResponse readHttpResponse(InputStream in, long maxBodyBytes) throws IOException {
        // 先逐字节读头（头很小），再按 Content-Length / 直到 EOF 读体。
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int b, prev = -1, prev2 = -1, prev3 = -1;
        while ((b = in.read()) != -1) {
            head.write(b);
            if (prev3 == '\r' && prev2 == '\n' && prev == '\r' && b == '\n') break;
            prev3 = prev2; prev2 = prev; prev = b;
            if (head.size() > 65536) throw new IOException("response headers too large");
        }
        String headText = head.toString(StandardCharsets.US_ASCII.name());
        String[] lines = headText.split("\r\n");
        HttpResponse resp = new HttpResponse();
        if (lines.length == 0 || !lines[0].startsWith("HTTP/")) {
            throw new IOException("bad HTTP response: " + (lines.length > 0 ? lines[0] : "(empty)"));
        }
        try {
            resp.status = Integer.parseInt(lines[0].split(" ")[1]);
        } catch (Exception e) {
            throw new IOException("bad HTTP status line: " + lines[0]);
        }
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon > 0) {
                resp.headers.put(lines[i].substring(0, colon).trim().toLowerCase(Locale.US),
                        lines[i].substring(colon + 1).trim());
            }
        }
        long contentLength = -1;
        if (resp.headers.containsKey("content-length")) {
            try { contentLength = Long.parseLong(resp.headers.get("content-length")); } catch (Exception ignored) { }
        }
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        long remaining = contentLength >= 0 ? Math.min(contentLength, maxBodyBytes) : maxBodyBytes;
        int n;
        boolean chunked = "chunked".equalsIgnoreCase(resp.headers.get("transfer-encoding"));
        if (chunked) {
            // trace/测速端点不返回 chunked；这里只做兜底：读到 EOF 或上限。
            while (remaining > 0 && (n = in.read(buf, 0, (int) Math.min(buf.length, remaining))) != -1) {
                body.write(buf, 0, n);
                remaining -= n;
            }
        } else if (contentLength >= 0) {
            while (remaining > 0 && (n = in.read(buf, 0, (int) Math.min(buf.length, remaining))) != -1) {
                body.write(buf, 0, n);
                remaining -= n;
            }
        } else {
            while (remaining > 0 && (n = in.read(buf, 0, (int) Math.min(buf.length, remaining))) != -1) {
                body.write(buf, 0, n);
                remaining -= n;
            }
        }
        resp.body = body.toByteArray();
        return resp;
    }

    private static void closeQuietly(Socket s) {
        if (s != null) {
            try { s.close(); } catch (Exception ignored) { }
        }
    }

    private static String readAll(InputStream in) throws IOException {
        BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line;
        while ((line = r.readLine()) != null) sb.append(line).append('\n');
        return sb.toString();
    }

    // ------------------------------------------------------------- settings

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    /** 整个设置对象以一段 JSON 存在 SharedPreferences 里（app 私有存储，明文——与桌面版 userData JSON 同等强度；不要在这里面之外的任何地方再存一份 token）。 */
    private JSONObject loadSettingsJson() {
        String raw = prefs().getString(PREFS_KEY_SETTINGS, "{}");
        try {
            return new JSONObject(raw);
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    private String settingStr(String key, String def) {
        return loadSettingsJson().optString(key, def);
    }

    @PluginMethod
    public void getDesktopSettings(PluginCall call) {
        runAsync(() -> {
            try {
                JSONObject s = loadSettingsJson();
                JSObject out = new JSObject(s.toString());
                call.resolve(out);
            } catch (Exception e) {
                call.resolve(err("read settings failed: " + e.getMessage()));
            }
        });
    }

    @PluginMethod
    public void setDesktopSettings(PluginCall call) {
        runAsync(() -> {
            try {
                JSONObject cur = loadSettingsJson();
                JSObject patch = call.getData();
                Iterator<String> keys = patch.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    Object v = patch.get(k);
                    if (v == null || v == JSONObject.NULL) {
                        cur.remove(k);
                    } else {
                        cur.put(k, v);
                    }
                }
                prefs().edit().putString(PREFS_KEY_SETTINGS, cur.toString()).apply();
                call.resolve(new JSObject(cur.toString()));
            } catch (Exception e) {
                call.resolve(err("save settings failed: " + e.getMessage()));
            }
        });
    }

    // ---------------------------------------------------------------- probe

    /**
     * 单次探测：TCP 建连计时 + TLS 握手计时 + GET /cdn-cgi/trace 解析 colo/loc。
     * 参数：{ ip, timeoutMs?（默认 3000）, port?（默认 443；1.3.6 逐端口探测） }
     */
    @PluginMethod
    public void probe(PluginCall call) {
        runAsync(() -> {
            String ip = call.getString("ip");
            int timeoutMs = call.getInt("timeoutMs", 3000);
            int port = clampPort(call.getInt("port", 443));
            if (ip == null || ip.isEmpty()) {
                call.resolve(err("missing ip"));
                return;
            }
            long t0 = System.nanoTime();
            Socket plain = null;
            SSLSocket ssl = null;
            try {
                plain = new Socket();
                plain.connect(new InetSocketAddress(ip, port), timeoutMs);
                double tcpMs = msSince(t0);
                plain.setSoTimeout(timeoutMs);

                ssl = (SSLSocket) trustAllFactory().createSocket(plain, ip, port, true);
                SSLParameters params = ssl.getSSLParameters();
                params.setServerNames(java.util.Collections.singletonList(
                        new javax.net.ssl.SNIHostName(TRACE_HOST)));
                params.setEndpointIdentificationAlgorithm(null);
                ssl.setSSLParameters(params);
                ssl.startHandshake();
                double tlsMs = msSince(t0);

                OutputStream out = ssl.getOutputStream();
                String req = "GET /cdn-cgi/trace HTTP/1.1\r\n"
                        + "Host: " + TRACE_HOST + "\r\n"
                        + "Connection: close\r\n\r\n";
                out.write(req.getBytes(StandardCharsets.US_ASCII));
                out.flush();

                HttpResponse resp = readHttpResponse(ssl.getInputStream(), 65536);
                if (resp.status < 200 || resp.status >= 400) {
                    call.resolve(err("trace HTTP " + resp.status));
                    return;
                }
                String body = new String(resp.body, StandardCharsets.UTF_8);
                String colo = null, loc = null;
                for (String line : body.split("\n")) {
                    line = line.trim();
                    if (line.startsWith("colo=")) colo = line.substring(5);
                    else if (line.startsWith("loc=")) loc = line.substring(4);
                }
                JSObject r = new JSObject();
                r.put("ok", true);
                r.put("ms", round1(msSince(t0)));
                r.put("tcpMs", round1(tcpMs));
                r.put("tlsMs", round1(tlsMs));
                r.put("colo", colo == null ? "" : colo);
                r.put("loc", loc == null ? "" : loc);
                call.resolve(r);
            } catch (Exception e) {
                Log.w(TAG, "probe " + ip + " failed", e);
                call.resolve(err(e.getClass().getSimpleName() + ": " + e.getMessage()));
            } finally {
                closeQuietly(ssl);
                closeQuietly(plain);
            }
        });
    }

    // ------------------------------------------------------------- download

    /**
     * 按 IP 下载测速：HTTP Range 分片并行 GET，不支持 Range 时回退单流 GET。
     * 参数：{ ip, bytes? (默认 10MB), shards? (默认 4), timeoutMs? (默认 15000), port? (默认 443) }
     * 测速地址：https://speed.cloudflare.com/__down?bytes=<总数>
     */
    @PluginMethod
    public void download(PluginCall call) {
        runAsync(() -> {
            String ip = call.getString("ip");
            long totalBytes = call.getInt("bytes", 10 * 1024 * 1024);
            int shards = call.getInt("shards", 4);
            int timeoutMs = call.getInt("timeoutMs", 15000);
            int port = clampPort(call.getInt("port", 443));
            if (ip == null || ip.isEmpty()) {
                call.resolve(err("missing ip"));
                return;
            }
            if (totalBytes <= 0) totalBytes = 10 * 1024 * 1024;
            if (shards < 1) shards = 1;
            if (shards > 8) shards = 8;

            long t0 = System.nanoTime();
            try {
                long got = downloadSharded(ip, port, totalBytes, shards, timeoutMs);
                if (got <= 0) throw new IOException("downloaded 0 bytes");
                double secs = (System.nanoTime() - t0) / 1_000_000_000.0;
                JSObject r = new JSObject();
                r.put("ok", true);
                r.put("mbps", round1(got * 8.0 / secs / 1_000_000.0));
                r.put("bytes", got);
                r.put("secs", round1(secs));
                call.resolve(r);
            } catch (Exception e) {
                Log.w(TAG, "download " + ip + " failed", e);
                call.resolve(err(e.getClass().getSimpleName() + ": " + e.getMessage()));
            }
        });
    }

    /** 单分片：Range GET，返回实际读到的字节数；服务器不回 206 时抛错，由调用方回退。 */
    private long downloadShard(String ip, int port, long totalBytes, long start, long end, int timeoutMs) throws Exception {
        SSLSocket ssl = null;
        try {
            ssl = openTlsSocket(ip, port, timeoutMs);
            OutputStream out = ssl.getOutputStream();
            String req = "GET " + DOWN_PATH + "?bytes=" + totalBytes + " HTTP/1.1\r\n"
                    + "Host: " + TRACE_HOST + "\r\n"
                    + "Range: bytes=" + start + "-" + end + "\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(req.getBytes(StandardCharsets.US_ASCII));
            out.flush();
            HttpResponse resp = readHttpResponse(ssl.getInputStream(), end - start + 1 + 1024);
            if (resp.status != 206) throw new IOException("range not supported, HTTP " + resp.status);
            return resp.body.length;
        } finally {
            closeQuietly(ssl);
        }
    }

    /** 单流回退：完整流式 GET，不用 Range。 */
    private long downloadFull(String ip, int port, long totalBytes, int timeoutMs) throws Exception {
        SSLSocket ssl = null;
        try {
            ssl = openTlsSocket(ip, port, timeoutMs);
            OutputStream out = ssl.getOutputStream();
            String req = "GET " + DOWN_PATH + "?bytes=" + totalBytes + " HTTP/1.1\r\n"
                    + "Host: " + TRACE_HOST + "\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(req.getBytes(StandardCharsets.US_ASCII));
            out.flush();
            HttpResponse resp = readHttpResponse(ssl.getInputStream(), totalBytes + 1024);
            if (resp.status != 200) throw new IOException("download HTTP " + resp.status);
            return resp.body.length;
        } finally {
            closeQuietly(ssl);
        }
    }

    private long downloadSharded(String ip, int port, long totalBytes, int shards, int timeoutMs) throws Exception {
        // 先用 1 个分片探路：确认服务器支持 Range（206），不支持直接走单流回退。
        long probeLen;
        try {
            probeLen = downloadShard(ip, port, totalBytes, 0, Math.min(totalBytes, 1024 * 1024) - 1, timeoutMs);
            if (probeLen <= 0) throw new IOException("empty range response");
        } catch (Exception rangeErr) {
            Log.i(TAG, "range unsupported for " + ip + ", falling back to streaming GET");
            return downloadFull(ip, port, totalBytes, timeoutMs);
        }
        if (shards == 1) return downloadFull(ip, port, totalBytes, timeoutMs);

        long shardSize = totalBytes / shards;
        ExecutorService pool = Executors.newFixedThreadPool(shards);
        CountDownLatch latch = new CountDownLatch(shards - 1); // 第 0 片已探过路，单独重跑
        AtomicLong total = new AtomicLong(0);
        AtomicInteger failures = new AtomicInteger(0);
        List<String> errors = java.util.Collections.synchronizedList(new ArrayList<>());
        for (int i = 0; i < shards; i++) {
            final long start = i * shardSize;
            final long end = (i == shards - 1) ? totalBytes - 1 : (start + shardSize - 1);
            pool.execute(() -> {
                try {
                    total.addAndGet(downloadShard(ip, port, totalBytes, start, end, timeoutMs));
                } catch (Exception e) {
                    failures.incrementAndGet();
                    errors.add(e.getMessage());
                } finally {
                    latch.countDown();
                }
            });
        }
        boolean done = latch.await(timeoutMs + 5000L, TimeUnit.MILLISECONDS);
        pool.shutdownNow();
        if (!done || failures.get() > 0) {
            throw new IOException("sharded download failed (" + failures.get() + "/" + shards
                    + " shards): " + (errors.isEmpty() ? "timeout" : errors.get(0)));
        }
        return total.get();
    }

    // -------------------------------------------------------------- resolve

    @PluginMethod
    public void resolve(PluginCall call) {
        runAsync(() -> {
            String host = call.getString("host");
            if (host == null || host.isEmpty()) {
                call.resolve(err("missing host"));
                return;
            }
            try {
                InetAddress[] addrs = InetAddress.getAllByName(host);
                JSArray arr = new JSArray();
                for (InetAddress a : addrs) arr.put(a.getHostAddress());
                JSObject r = new JSObject();
                r.put("ok", true);
                r.put("addresses", arr);
                call.resolve(r);
            } catch (Exception e) {
                call.resolve(err(e.getClass().getSimpleName() + ": " + e.getMessage()));
            }
        });
    }

    // --------------------------------------------------- Cloudflare DNS API
    // 凭证走默认校验的 HttpsURLConnection（不走 trust-all 测速通道）。

    private String cfToken() {
        return settingStr("cfToken", "");
    }

    private String cfZoneId() {
        return settingStr("cfZoneId", "");
    }

    private HttpURLConnection cfConnection(String path, String method) throws IOException {
        URL url = new URL(CF_API + path);
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(15000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Authorization", "Bearer " + cfToken());
        c.setRequestProperty("Content-Type", "application/json");
        return c;
    }

    private JSONObject cfCall(String path, String method, JSONObject body) throws Exception {
        HttpURLConnection c = cfConnection(path, method);
        if (body != null) {
            c.setDoOutput(true);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
        }
        int status = c.getResponseCode();
        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
        String text = in == null ? "" : readAll(in);
        c.disconnect();
        JSONObject json = text.isEmpty() ? new JSONObject() : new JSONObject(text);
        if (status >= 400 || !json.optBoolean("success", false)) {
            String msg = "Cloudflare API HTTP " + status;
            JSONArray errs = json.optJSONArray("errors");
            if (errs != null && errs.length() > 0) {
                msg += ": " + errs.optJSONObject(0).optString("message", "");
            }
            throw new IOException(msg);
        }
        return json;
    }

    /** 列出 Zone 里的 A/AAAA 记录。设置：cfToken、cfZoneId。 */
    @PluginMethod
    public void dnsListRecords(PluginCall call) {
        runAsync(() -> {
            if (cfToken().isEmpty() || cfZoneId().isEmpty()) {
                call.resolve(err("请先在设置里填写 Cloudflare Token 与 Zone ID"));
                return;
            }
            try {
                JSONObject json = cfCall("/zones/" + cfZoneId()
                        + "/dns_records?per_page=100&type=A&type=AAAA", "GET", null);
                JSONArray in = json.optJSONArray("result");
                JSArray records = new JSArray();
                if (in != null) {
                    for (int i = 0; i < in.length(); i++) {
                        JSONObject r = in.getJSONObject(i);
                        JSObject o = new JSObject();
                        o.put("id", r.optString("id"));
                        o.put("name", r.optString("name"));
                        o.put("type", r.optString("type"));
                        o.put("content", r.optString("content"));
                        o.put("proxied", r.optBoolean("proxied", false));
                        records.put(o);
                    }
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("records", records);
                call.resolve(out);
            } catch (Exception e) {
                call.resolve(err(e.getMessage()));
            }
        });
    }

    /**
     * 预览 DNS 推送计划：只算、不写。
     * 参数：{ topIps: ["1.2.3.4", "2606:...", ...] 或 [{ip:"..."}] }
     * 规则：按设置里的 dnsRecordName（例如 "yx" 或 "@" 表示根域名）定位记录；
     * 现有记录 → update；不存在 → create；内容已是最优 IP → noop。
     * IPv4 → A，IPv6 → AAAA。
     */
    @PluginMethod
    public void dnsPreview(PluginCall call) {
        runAsync(() -> {
            if (cfToken().isEmpty() || cfZoneId().isEmpty()) {
                call.resolve(err("请先在设置里填写 Cloudflare Token 与 Zone ID"));
                return;
            }
            String recordName = settingStr("dnsRecordName", "").trim();
            if (recordName.isEmpty()) {
                call.resolve(err("请先在设置里填写 DNS 记录名（dnsRecordName，例如 yx，@ 表示根域名）"));
                return;
            }
            try {
                List<String> topIps = parseIpList(call.getArray("topIps"));
                String bestV4 = null, bestV6 = null;
                for (String ip : topIps) {
                    if (ip.contains(":") && bestV6 == null) bestV6 = ip;
                    else if (!ip.contains(":") && bestV4 == null) bestV4 = ip;
                }
                if (bestV4 == null && bestV6 == null) {
                    call.resolve(err("topIps 为空"));
                    return;
                }
                String zoneName = zoneName();
                String fullName = "@".equals(recordName) ? zoneName : recordName + "." + zoneName;

                JSONObject json = cfCall("/zones/" + cfZoneId()
                        + "/dns_records?per_page=100&type=A&type=AAAA&name=" + fullName, "GET", null);
                JSONArray existing = json.optJSONArray("result");

                JSArray plan = new JSArray();
                addPlanItem(plan, existing, fullName, "A", bestV4);
                addPlanItem(plan, existing, fullName, "AAAA", bestV6);

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("plan", plan);
                call.resolve(out);
            } catch (Exception e) {
                call.resolve(err(e.getMessage()));
            }
        });
    }

    private String zoneName() throws Exception {
        JSONObject json = cfCall("/zones/" + cfZoneId(), "GET", null);
        return json.optJSONObject("result").optString("name", "");
    }

    private void addPlanItem(JSArray plan, JSONArray existing, String fullName,
                             String type, String bestIp) throws JSONException {
        if (bestIp == null) return;
        JSONObject found = null;
        if (existing != null) {
            for (int i = 0; i < existing.length(); i++) {
                JSONObject r = existing.getJSONObject(i);
                if (type.equals(r.optString("type")) && fullName.equals(r.optString("name"))) {
                    found = r;
                    break;
                }
            }
        }
        JSObject item = new JSObject();
        item.put("name", fullName);
        item.put("type", type);
        item.put("newContent", bestIp);
        if (found == null) {
            item.put("action", "create");
            item.put("recordId", JSONObject.NULL);
            item.put("oldContent", "");
        } else if (bestIp.equals(found.optString("content"))) {
            item.put("action", "noop");
            item.put("recordId", found.optString("id"));
            item.put("oldContent", found.optString("content"));
        } else {
            item.put("action", "update");
            item.put("recordId", found.optString("id"));
            item.put("oldContent", found.optString("content"));
        }
        plan.put(item);
    }

    private static List<String> parseIpList(JSArray arr) {
        List<String> out = new ArrayList<>();
        if (arr == null) return out;
        for (int i = 0; i < arr.length(); i++) {
            try {
                Object v = arr.get(i);
                if (v instanceof JSONObject) out.add(((JSONObject) v).optString("ip", ""));
                else if (v != null) out.add(String.valueOf(v));
            } catch (Exception ignored) { }
        }
        out.removeIf(s -> s == null || s.isEmpty());
        return out;
    }

    /**
     * 执行 dnsPreview 返回的 plan：update → PUT，create → POST，noop 跳过。
     * 参数：{ plan: [...] }（直接传 dnsPreview 返回的 plan 数组）。
     */
    @PluginMethod
    public void dnsPush(PluginCall call) {
        runAsync(() -> {
            if (cfToken().isEmpty() || cfZoneId().isEmpty()) {
                call.resolve(err("请先在设置里填写 Cloudflare Token 与 Zone ID"));
                return;
            }
            try {
                JSArray plan = call.getArray("plan");
                int applied = 0;
                if (plan != null) {
                    for (int i = 0; i < plan.length(); i++) {
                        JSONObject item = plan.getJSONObject(i);
                        String action = item.optString("action", "");
                        if ("noop".equals(action)) continue;
                        JSONObject body = new JSONObject();
                        body.put("type", item.optString("type"));
                        body.put("name", item.optString("name"));
                        body.put("content", item.optString("newContent"));
                        body.put("proxied", false);
                        if ("update".equals(action)) {
                            cfCall("/zones/" + cfZoneId() + "/dns_records/"
                                    + item.optString("recordId"), "PUT", body);
                        } else if ("create".equals(action)) {
                            cfCall("/zones/" + cfZoneId() + "/dns_records", "POST", body);
                        } else {
                            continue;
                        }
                        applied++;
                    }
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("applied", applied);
                call.resolve(out);
            } catch (Exception e) {
                call.resolve(err(e.getMessage()));
            }
        });
    }

    // ------------------------------------------------------------- telegram

    /**
     * Telegram Bot 通知。设置：telegramBotToken、telegramChatId，
     * 可选 telegramApiBaseUrl（默认 https://api.telegram.org，支持自建反代）。
     */
    @PluginMethod
    public void notifyTelegram(PluginCall call) {
        runAsync(() -> {
            String text = call.getString("text", "");
            String token = settingStr("telegramBotToken", "");
            String chatId = settingStr("telegramChatId", "");
            String base = settingStr("telegramApiBaseUrl", TG_API_DEFAULT);
            if (token.isEmpty() || chatId.isEmpty()) {
                call.resolve(err("请先在设置里填写 Telegram Bot Token 与 Chat ID"));
                return;
            }
            try {
                while (base.endsWith("/")) base = base.substring(0, base.length() - 1);
                URL url = new URL(base + "/bot" + token + "/sendMessage");
                HttpsURLConnection c = (HttpsURLConnection) url.openConnection();
                c.setRequestMethod("POST");
                c.setConnectTimeout(15000);
                c.setReadTimeout(15000);
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                JSONObject body = new JSONObject();
                body.put("chat_id", chatId);
                body.put("text", text);
                try (OutputStream os = c.getOutputStream()) {
                    os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }
                int status = c.getResponseCode();
                String respText = readAll(status >= 400 ? c.getErrorStream() : c.getInputStream());
                c.disconnect();
                if (status != 200 || !new JSONObject(respText).optBoolean("ok", false)) {
                    call.resolve(err("Telegram HTTP " + status + ": " + respText));
                    return;
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                call.resolve(out);
            } catch (Exception e) {
                call.resolve(err(e.getMessage()));
            }
        });
    }

    // ---------------------------------------------------------- openExternal

    @PluginMethod
    public void openExternal(PluginCall call) {
        String url = call.getString("url", "");
        if (url.isEmpty()) {
            call.resolve(err("missing url"));
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve(new JSObject());
        } catch (Exception e) {
            call.resolve(err(e.getMessage()));
        }
    }

    // ---------------------------------------------------------- app update
    // 清单格式与桌面版 updater.js 一致，见 ~/workspace/youxuan-desktop/updater.js。
    // 默认清单地址：https://hym.hidns.vip/youxuan-desktop/updates.json
    // （清单本身要先部署到这个地址才会生效。）

    private static final String DEFAULT_MANIFEST_URL = "https://hym.hidns.vip/youxuan-desktop/updates.json";
    private static final int MANIFEST_TIMEOUT_MS = 15000;
    private static final int DOWNLOAD_TIMEOUT_MS = 180000;
    private static final long MAX_MANIFEST_BYTES = 64 * 1024;
    private static final long MAX_DOWNLOAD_BYTES = 512L * 1024 * 1024;

    /** 只接受 https（本机回环 http 例外，只为开发自测）。 */
    private static boolean isAllowedUpdateUrl(String u) {
        if (u == null) return false;
        try {
            URL url = new URL(u);
            String proto = url.getProtocol();
            if ("https".equals(proto)) return true;
            if ("http".equals(proto)) {
                String host = url.getHost();
                return "127.0.0.1".equals(host) || "localhost".equals(host) || "::1".equals(host);
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    /** 拉一段文本（清单用）：默认证书校验，不走 trust-all 测速通道；限大小、限时。 */
    private static String fetchText(String urlStr, int timeoutMs, long maxBytes) throws Exception {
        URL url = new URL(urlStr);
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setConnectTimeout(timeoutMs);
        c.setReadTimeout(timeoutMs);
        c.setRequestMethod("GET");
        c.setInstanceFollowRedirects(true);
        int status = c.getResponseCode();
        if (status != 200) {
            c.disconnect();
            throw new IOException("http-" + status);
        }
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        try (InputStream in = c.getInputStream()) {
            byte[] b = new byte[8192];
            int n;
            long total = 0;
            while ((n = in.read(b)) != -1) {
                total += n;
                if (total > maxBytes) throw new IOException("too-large");
                buf.write(b, 0, n);
            }
        } finally {
            c.disconnect();
        }
        return buf.toString(StandardCharsets.UTF_8.name());
    }

    /**
     * 检查更新：拉清单、比版本，只查不下载。
     * 参数：{ manifestUrl? }（缺省用默认清单地址）。
     * 返回：{ ok, updateAvailable, currentVersion, latestVersion,
     *         downloadUrl?, sha256?, releaseNotes?, minVersion? } 或 { ok:false, error }。
     */
    @PluginMethod
    public void checkUpdate(PluginCall call) {
        runAsync(() -> {
            String manifestUrl = call.getString("manifestUrl", DEFAULT_MANIFEST_URL);
            if (manifestUrl == null || manifestUrl.isEmpty()) manifestUrl = DEFAULT_MANIFEST_URL;
            if (!isAllowedUpdateUrl(manifestUrl)) {
                call.resolve(err("manifest-url-not-allowed"));
                return;
            }
            try {
                String text = fetchText(manifestUrl, MANIFEST_TIMEOUT_MS, MAX_MANIFEST_BYTES);
                JSONObject manifest = new JSONObject(text);
                JSONObject entry = manifest.optJSONObject("android");
                if (entry == null) {
                    call.resolve(err("manifest-no-android"));
                    return;
                }
                String latest = entry.optString("version", "");
                String downloadUrl = entry.optString("downloadUrl", "");
                String sha256 = entry.optString("sha256", "");
                String releaseNotes = entry.optString("releaseNotes", "");
                String minVersion = entry.optString("minVersion", "");
                if (UpdateUtil.compareVersions(latest, "0") == null
                        || !isAllowedUpdateUrl(downloadUrl)
                        || !UpdateUtil.isSha256Hex(sha256)) {
                    call.resolve(err("manifest-bad-entry"));
                    return;
                }
                if (!minVersion.isEmpty() && UpdateUtil.compareVersions(minVersion, "0") == null) {
                    call.resolve(err("manifest-bad-min-version"));
                    return;
                }
                String current = BuildConfig.VERSION_NAME;
                Integer cmp = UpdateUtil.compareVersions(latest, current);
                if (cmp == null) {
                    call.resolve(err("manifest-bad-version"));
                    return;
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("currentVersion", current);
                out.put("latestVersion", latest);
                if (cmp <= 0) {
                    out.put("updateAvailable", false);
                    call.resolve(out);
                    return;
                }
                if (!minVersion.isEmpty()) {
                    Integer minCmp = UpdateUtil.compareVersions(current, minVersion);
                    if (minCmp != null && minCmp < 0) {
                        call.resolve(err("update-requires-min-version:" + minVersion));
                        return;
                    }
                }
                out.put("updateAvailable", true);
                out.put("downloadUrl", downloadUrl);
                out.put("sha256", sha256.toLowerCase(Locale.US));
                out.put("releaseNotes", releaseNotes);
                out.put("minVersion", minVersion);
                call.resolve(out);
            } catch (Exception e) {
                call.resolve(err("manifest-fetch-failed:" + e.getMessage()));
            }
        });
    }

    /**
     * 下载更新：下载 APK 到应用私有目录，算 SHA256，对不上就删掉、绝不安装；
     * 对上才调系统安装器，由用户在系统界面确认安装，绝不静默安装。
     * 参数：{ downloadUrl, sha256, fileName? }。
     */
    @PluginMethod
    public void downloadUpdate(PluginCall call) {
        runAsync(() -> {
            String downloadUrl = call.getString("downloadUrl", "");
            String sha256 = call.getString("sha256", "");
            String fileName = call.getString("fileName", "");
            if (!isAllowedUpdateUrl(downloadUrl) || !UpdateUtil.isSha256Hex(sha256)) {
                call.resolve(err("bad-args"));
                return;
            }
            if (fileName == null || fileName.isEmpty()) {
                try {
                    String p = new URL(downloadUrl).getPath();
                    fileName = p.substring(p.lastIndexOf('/') + 1);
                } catch (Exception e) {
                    fileName = "";
                }
            }
            if (fileName == null || fileName.isEmpty() || fileName.contains("/") || fileName.contains("\\")
                    || ".".equals(fileName) || "..".equals(fileName)) {
                call.resolve(err("bad-file-name"));
                return;
            }
            File dir = getContext().getExternalFilesDir(null);
            if (dir == null) dir = getContext().getCacheDir();
            File dest = new File(dir, fileName);
            File tmp = new File(dir, fileName + ".part");
            try {
                if (tmp.exists()) tmp.delete();
                URL url = new URL(downloadUrl);
                HttpURLConnection c = (HttpURLConnection) url.openConnection();
                c.setConnectTimeout(DOWNLOAD_TIMEOUT_MS);
                c.setReadTimeout(DOWNLOAD_TIMEOUT_MS);
                c.setRequestMethod("GET");
                c.setInstanceFollowRedirects(true);
                int status = c.getResponseCode();
                if (status != 200) {
                    c.disconnect();
                    call.resolve(err("download-failed:http-" + status));
                    return;
                }
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                long received = 0;
                try (InputStream in = c.getInputStream();
                     FileOutputStream out = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        received += n;
                        if (received > MAX_DOWNLOAD_BYTES) throw new IOException("too-large");
                        md.update(buf, 0, n);
                        out.write(buf, 0, n);
                    }
                } finally {
                    c.disconnect();
                }
                StringBuilder hex = new StringBuilder();
                for (byte b : md.digest()) hex.append(String.format("%02x", b & 0xff));
                if (!hex.toString().equals(sha256.toLowerCase(Locale.US))) {
                    tmp.delete();
                    call.resolve(err("sha256-mismatch"));
                    return;
                }
                if (dest.exists()) dest.delete();
                if (!tmp.renameTo(dest)) {
                    tmp.delete();
                    call.resolve(err("rename-failed"));
                    return;
                }
                // 校验通过才调安装器：用户在系统界面确认安装
                Uri uri = FileProvider.getUriForFile(getContext(),
                        getContext().getPackageName() + ".fileprovider", dest);
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getContext().startActivity(intent);
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("path", dest.getAbsolutePath());
                out.put("bytes", received);
                out.put("sha256", hex.toString());
                call.resolve(out);
            } catch (Exception e) {
                Log.w(TAG, "downloadUpdate failed", e);
                if (tmp.exists()) tmp.delete();
                call.resolve(err("download-failed:" + e.getMessage()));
            }
        });
    }
}
