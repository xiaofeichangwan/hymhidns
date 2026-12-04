package com.youxuan.optimizer;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.security.MessageDigest;

/**
 * UpdateUtil — 更新用的纯函数（原创代码）。
 *
 * 不依赖 Android / Capacitor，只用 JDK 标准库，所以能用普通 javac + java
 * 单独测（见 ~/workspace/youxuan-desktop/test/UpdateUtilTest.java）。
 *
 * 版本比较语义与桌面版 updater.js 的 compareVersions 完全一致（semver 风格）：
 * 允许前导 v 与空白、忽略构建元数据（+...）、先比数字段（1.10 > 1.9）、
 * 再比预发布段（无预发布 > 有预发布；alpha < beta < rc；数字段按数值比，
 * 字母段按字典比；前缀相同时段数少的更小）。
 *
 * SHA256 校验规则与桌面版一致：哈希对不上就拒绝，调用方负责删文件。
 */
public final class UpdateUtil {
    private UpdateUtil() {
    }

    private static final class Parsed {
        final long[] core;
        final String[] pre;

        Parsed(long[] core, String[] pre) {
            this.core = core;
            this.pre = pre;
        }
    }

    private static Parsed parseVersion(String v) {
        if (v == null) return null;
        String s = v.trim();
        if (s.startsWith("v") || s.startsWith("V")) s = s.substring(1);
        if (s.isEmpty()) return null;
        int plus = s.indexOf('+');
        if (plus >= 0) s = s.substring(0, plus); // 丢弃构建元数据
        String coreStr = s;
        String preStr = "";
        int dash = s.indexOf('-');
        if (dash >= 0) {
            coreStr = s.substring(0, dash);
            preStr = s.substring(dash + 1);
        }
        if (coreStr.isEmpty()) return null;
        String[] coreParts = coreStr.split("\\.", -1);
        long[] core = new long[coreParts.length];
        for (int i = 0; i < coreParts.length; i++) {
            if (!coreParts[i].matches("\\d+")) return null;
            try {
                core[i] = Long.parseLong(coreParts[i]);
            } catch (NumberFormatException e) {
                return null;
            }
        }
        String[] pre;
        if (preStr.isEmpty()) {
            pre = new String[0];
        } else {
            pre = preStr.split("\\.", -1);
            for (String p : pre) {
                if (p.isEmpty() || !p.matches("[0-9A-Za-z-]+")) return null;
            }
        }
        return new Parsed(core, pre);
    }

    private static boolean isNumeric(String s) {
        return s.matches("\\d+");
    }

    /**
     * 比较两个版本号。返回 -1（a < b）、0（相等）、1（a > b）；
     * 任一非法返回 null。
     */
    public static Integer compareVersions(String a, String b) {
        Parsed pa = parseVersion(a);
        Parsed pb = parseVersion(b);
        if (pa == null || pb == null) return null;
        int len = Math.max(pa.core.length, pb.core.length);
        for (int i = 0; i < len; i++) {
            long x = i < pa.core.length ? pa.core[i] : 0;
            long y = i < pb.core.length ? pb.core[i] : 0;
            if (x != y) return x < y ? -1 : 1;
        }
        if (pa.pre.length == 0 && pb.pre.length == 0) return 0;
        if (pa.pre.length == 0) return 1; // 1.0.0 > 1.0.0-alpha
        if (pb.pre.length == 0) return -1;
        int plen = Math.max(pa.pre.length, pb.pre.length);
        for (int i = 0; i < plen; i++) {
            if (i >= pa.pre.length) return -1; // 前缀相同，段数少的更小
            if (i >= pb.pre.length) return 1;
            String x = pa.pre[i];
            String y = pb.pre[i];
            if (x.equals(y)) continue;
            boolean xn = isNumeric(x);
            boolean yn = isNumeric(y);
            if (xn && yn) {
                long xv = Long.parseLong(x);
                long yv = Long.parseLong(y);
                return xv < yv ? -1 : 1;
            }
            if (xn) return -1; // 数字段 < 字母段
            if (yn) return 1;
            return x.compareTo(y) < 0 ? -1 : 1;
        }
        return 0;
    }

    public static boolean isSha256Hex(String s) {
        return s != null && s.matches("[0-9a-fA-F]{64}");
    }

    public static String sha256Hex(byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(data);
        return toHex(digest);
    }

    public static String sha256File(File file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) != -1) md.update(buf, 0, n);
        }
        return toHex(md.digest());
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }
}
