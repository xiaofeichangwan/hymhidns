/**
 * test/UpdateUtilTest.java — UpdateUtil 的独立测试（普通 javac + java 就能跑，
 * 不依赖 Android SDK；用例与 test/updater.test.js 里的版本比较用例一一对应，
 * 两边实现改了要同步改这里）。
 *
 * 跑法：
 *   javac -d /tmp/yx-ut ~/workspace/youxuan-desktop/android-app/android/app/src/main/java/com/youxuan/optimizer/UpdateUtil.java test/UpdateUtilTest.java
 *   java -cp /tmp/yx-ut UpdateUtilTest
 */
import com.youxuan.optimizer.UpdateUtil;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

public class UpdateUtilTest {
    private static int failures = 0;

    private static void check(String name, Object actual, Object expected) {
        boolean ok = (actual == null && expected == null)
                || (actual != null && actual.equals(expected));
        if (ok) {
            System.out.println("ok - " + name);
        } else {
            failures++;
            System.out.println("FAIL - " + name + ": actual=" + actual + " expected=" + expected);
        }
    }

    public static void main(String[] args) throws Exception {
        // 基本大小（与 updater.test.js 一致）
        check("1.0.0 == 1.0.0", UpdateUtil.compareVersions("1.0.0", "1.0.0"), 0);
        check("1.0.1 > 1.0.0", UpdateUtil.compareVersions("1.0.1", "1.0.0"), 1);
        check("1.0.0 < 1.0.1", UpdateUtil.compareVersions("1.0.0", "1.0.1"), -1);
        check("1.10.0 > 1.9.0", UpdateUtil.compareVersions("1.10.0", "1.9.0"), 1);
        check("2.0 > 1.9.9", UpdateUtil.compareVersions("2.0", "1.9.9"), 1);
        check("1.0 == 1.0.0", UpdateUtil.compareVersions("1.0", "1.0.0"), 0);
        check("v1.2.3 == 1.2.3", UpdateUtil.compareVersions("v1.2.3", "1.2.3"), 0);
        // 预发布
        check("1.0.0-alpha < 1.0.0", UpdateUtil.compareVersions("1.0.0-alpha", "1.0.0"), -1);
        check("1.0.0 > 1.0.0-alpha", UpdateUtil.compareVersions("1.0.0", "1.0.0-alpha"), 1);
        check("alpha < beta", UpdateUtil.compareVersions("1.0.0-alpha", "1.0.0-beta"), -1);
        check("beta < rc.1", UpdateUtil.compareVersions("1.0.0-beta", "1.0.0-rc.1"), -1);
        check("alpha.1 < alpha.2", UpdateUtil.compareVersions("1.0.0-alpha.1", "1.0.0-alpha.2"), -1);
        check("alpha.2 < alpha.10", UpdateUtil.compareVersions("1.0.0-alpha.2", "1.0.0-alpha.10"), -1);
        check("alpha < alpha.1", UpdateUtil.compareVersions("1.0.0-alpha", "1.0.0-alpha.1"), -1);
        check("rc.1 < 1.0.0", UpdateUtil.compareVersions("1.0.0-rc.1", "1.0.0"), -1);
        check("build metadata ignored", UpdateUtil.compareVersions("1.0.0+build.5", "1.0.0"), 0);
        // 非法输入
        check("empty -> null", UpdateUtil.compareVersions("", "1.0.0"), null);
        check("abc -> null", UpdateUtil.compareVersions("abc", "1.0.0"), null);
        check("1.x.0 -> null", UpdateUtil.compareVersions("1.x.0", "1.0.0"), null);
        check("null -> null", UpdateUtil.compareVersions(null, "1.0.0"), null);
        // SHA256
        check("isSha256Hex ok", UpdateUtil.isSha256Hex("a".repeat(64)), true);
        check("isSha256Hex short", UpdateUtil.isSha256Hex("a".repeat(63)), false);
        check("isSha256Hex bad char", UpdateUtil.isSha256Hex("z".repeat(64)), false);
        byte[] data = "fake-new-version-binary-content".getBytes(StandardCharsets.UTF_8);
        String expect = bytesToHex(MessageDigest.getInstance("SHA-256").digest(data));
        check("sha256Hex matches JDK", UpdateUtil.sha256Hex(data), expect);

        if (failures > 0) {
            System.out.println("FAILURES: " + failures);
            System.exit(1);
        }
        System.out.println("all UpdateUtil tests passed");
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }
}
