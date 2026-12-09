package com.yunshu.ssh;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletionService;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/** 自动更新：读取固定 Release 里的 update.json，下载并校验 APK 后交给系统安装器。 */
public class AppUpdater {
    private static final String UPDATE_MANIFEST =
            "https://github.com/planessr/yunshu-ssh/releases/download/v1.1.0/update.json";
    /**
     * GitHub 在国内经常连不上。这里不再走 GitHub API（容易被限流），
     * 直接取固定 Release 的 update.json；多条加速线路同时赛跑，谁先成功用谁。
     */
    private static final String[] UPDATE_SOURCES = {
            "https://gh-proxy.org/",
            "https://ghfast.top/",
            "https://gh-proxy.com/",
            ""
    };
    private static final String USER_AGENT = "YunshuSSH-Android/1.1.0";
    private static final int MANIFEST_RACE_MS = 22000;
    private static volatile Manifest cachedManifest;
    private static volatile long cachedAt;

    public interface Progress { void on(JSONObject event); }

    private final Context context;
    private final Progress progress;

    public AppUpdater(Context context, Progress progress) {
        this.context = context;
        this.progress = progress;
    }

    private static final class Manifest {
        final JSONObject json;
        final String source;

        Manifest(JSONObject json, String source) {
            this.json = json;
            this.source = source;
        }
    }

    public JSONObject check() throws Exception {
        Manifest found = fetchManifest();
        JSONObject manifest = found.json;
        JSONObject android = manifest.optJSONObject("android");
        if (android == null || !android.has("versionCode")) throw new Exception("更新清单缺少安卓版本信息");
        long current = currentVersionCode();
        long remote = android.optLong("versionCode", 0);
        JSONObject out = new JSONObject();
        out.put("available", remote > current);
        out.put("currentVersionCode", current);
        out.put("versionCode", remote);
        out.put("version", manifest.optString("version", ""));
        out.put("build", manifest.optLong("build", 0));
        out.put("commit", manifest.optString("commit", ""));
        out.put("commitMessage", manifest.optString("commitMessage", ""));
        out.put("notes", manifest.optString("notes", ""));
        out.put("size", android.optLong("size", 0));
        out.put("publishedAt", manifest.optString("publishedAt", ""));
        JSONArray history = manifest.optJSONArray("history");
        if (history != null) out.put("history", history);
        return out;
    }

    public JSONObject install() throws Exception {
        Manifest found = fetchManifest();
        JSONObject manifest = found.json;
        JSONObject android = manifest.optJSONObject("android");
        if (android == null) throw new Exception("更新清单缺少安卓安装包");
        String url = android.optString("url", "");
        if (url.isEmpty()) throw new Exception("更新清单缺少下载地址");
        String sha = android.optString("sha256", "");
        long total = android.optLong("size", 0);
        File dir = new File(context.getCacheDir(), "updates");
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("无法创建更新缓存目录");
        File apk = new File(dir, "yunshu-ssh-update.apk");
        downloadWithFallback(url, apk, total, sha, found.source);
        launchInstaller(apk);
        JSONObject out = new JSONObject();
        out.put("installing", true);
        return out;
    }

    private long currentVersionCode() throws Exception {
        PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
        if (Build.VERSION.SDK_INT >= 28) return info.getLongVersionCode();
        return info.versionCode;
    }

    private Manifest fetchManifest() throws Exception {
        long now = System.currentTimeMillis();
        if (cachedManifest != null && now - cachedAt < 120000) return cachedManifest;

        ExecutorService pool = Executors.newFixedThreadPool(UPDATE_SOURCES.length, (r) -> {
            Thread t = new Thread(r, "update-check");
            t.setDaemon(true);
            return t;
        });
        CompletionService<Manifest> queue = new ExecutorCompletionService<>(pool);
        for (String source : UPDATE_SOURCES) {
            queue.submit(() -> fetchFrom(source));
        }
        Exception last = null;
        long deadline = now + MANIFEST_RACE_MS;
        try {
            for (int i = 0; i < UPDATE_SOURCES.length; i++) {
                long remain = deadline - System.currentTimeMillis();
                if (remain <= 0) break;
                Future<Manifest> done = queue.poll(remain, TimeUnit.MILLISECONDS);
                if (done == null) break;
                try {
                    Manifest found = done.get();
                    cachedManifest = found;
                    cachedAt = System.currentTimeMillis();
                    return found;
                } catch (ExecutionException e) {
                    Throwable cause = e.getCause();
                    if (cause instanceof Exception) last = (Exception) cause;
                    else last = new Exception(cause == null ? "更新线路失败" : cause.getMessage());
                }
            }
        } finally {
            pool.shutdownNow();
        }
        String reason = last == null ? "" : String.valueOf(last.getMessage());
        throw new Exception("连不上更新服务器，已同时尝试多条加速线路" +
                (reason.isEmpty() ? "，请检查网络后重试" : "（" + reason + "）"));
    }

    private Manifest fetchFrom(String source) throws Exception {
        String url = withSource(source, UPDATE_MANIFEST);
        url += (url.contains("?") ? "&" : "?") + "t=" + System.currentTimeMillis();
        JSONObject manifest = new JSONObject(getText(url, "application/json", 6000, 12000));
        if (!manifest.has("android") && !manifest.has("windows")) {
            throw new Exception("更新清单格式不正确");
        }
        return new Manifest(manifest, source);
    }

    private static String withSource(String source, String url) {
        if (source == null || source.isEmpty()) return url;
        if (url.startsWith(source)) return url;
        return source + url;
    }

    private void downloadWithFallback(String url, File target, long total, String sha, String preferred) throws Exception {
        List<String> order = new ArrayList<>();
        if (preferred != null) order.add(preferred);
        for (String source : UPDATE_SOURCES) {
            if (!order.contains(source)) order.add(source);
        }
        Exception last = null;
        for (String source : order) {
            try {
                download(withSource(source, url), target, total, sha);
                return;
            } catch (Exception e) {
                last = e;
                File part = new File(target.getPath() + ".part");
                if (part.exists()) part.delete();
            }
        }
        throw new Exception("安装包下载失败，已尝试多条线路" +
                (last == null || last.getMessage() == null ? "" : "（" + last.getMessage() + "）"));
    }

    private String getText(String url, String accept, int connectMs, int readMs) throws Exception {
        HttpURLConnection conn = open(url, connectMs, readMs);
        conn.setRequestProperty("Accept", accept);
        try {
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String location = conn.getHeaderField("Location");
                if (location == null || location.isEmpty()) throw new Exception("更新地址跳转失败");
                conn.disconnect();
                return getText(location, accept, connectMs, readMs);
            }
            if (code != 200) throw new Exception("检查更新失败 HTTP " + code);
            return new String(readAll(conn.getInputStream()), StandardCharsets.UTF_8);
        } finally {
            conn.disconnect();
        }
    }

    private void download(String url, File target, long total, String expectedSha) throws Exception {
        HttpURLConnection conn = open(url, 6000, 30000);
        File temp = new File(target.getPath() + ".part");
        try {
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String location = conn.getHeaderField("Location");
                if (location == null || location.isEmpty()) throw new Exception("安装包跳转失败");
                conn.disconnect();
                download(location, target, total, expectedSha);
                return;
            }
            if (code != 200) throw new Exception("下载安装包失败 HTTP " + code);
            long length = conn.getContentLengthLong();
            if (length > 0) total = length;
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(temp)) {
                byte[] buf = new byte[8192];
                long done = 0;
                int lastPct = -1;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    digest.update(buf, 0, n);
                    done += n;
                    int pct = total > 0 ? (int) (done * 100 / total) : 0;
                    if (pct != lastPct) {
                        lastPct = pct;
                        emitProgress(pct, done, total);
                    }
                }
            }
            String actual = hex(digest.digest());
            if (expectedSha != null && !expectedSha.isEmpty() && !expectedSha.equalsIgnoreCase(actual)) {
                temp.delete();
                throw new Exception("安装包校验失败，已停止安装");
            }
            if (target.exists() && !target.delete()) throw new Exception("无法覆盖旧安装包");
            if (!temp.renameTo(target)) throw new Exception("安装包保存失败");
        } finally {
            conn.disconnect();
        }
    }

    private void launchInstaller(File apk) throws Exception {
        if (Build.VERSION.SDK_INT >= 26 && !context.getPackageManager().canRequestPackageInstalls()) {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName()));
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(settings);
            throw new Exception("请先允许“安装未知应用”，再回到云枢点一次更新");
        }
        Uri uri = ApkProvider.uriFor(context, apk);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
    }

    private HttpURLConnection open(String url, int connectMs, int readMs) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setConnectTimeout(connectMs);
        conn.setReadTimeout(readMs);
        conn.setRequestProperty("User-Agent", USER_AGENT);
        conn.setRequestProperty("Cache-Control", "no-cache");
        return conn;
    }

    private void emitProgress(int percent, long done, long total) {
        if (progress == null) return;
        try {
            JSONObject o = new JSONObject();
            o.put("type", "update");
            o.put("phase", "download");
            o.put("percent", percent);
            o.put("done", done);
            o.put("total", total);
            progress.on(o);
        } catch (Exception ignored) {
        }
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format("%02x", b));
        return sb.toString();
    }
}
