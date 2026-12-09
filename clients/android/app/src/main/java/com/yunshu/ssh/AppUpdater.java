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
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** 自动更新：读取固定 Release 里的 update.json，下载并校验 APK 后交给系统安装器。 */
public class AppUpdater {
    private static final String RELEASE_API =
            "https://api.github.com/repos/planessr/yunshu-ssh/releases/tags/v1.1.0";
    /**
     * GitHub 在国内经常连不上，检查更新按顺序走加速线路，最后再回退直连。
     * 加速站的用法就是在原始 GitHub 地址前面拼一段代理域名。
     */
    private static final String[] UPDATE_SOURCES = {
            "https://gh-proxy.org/",
            "https://gh-proxy.com/",
            ""
    };
    private static final String USER_AGENT = "YunshuSSH-Android/1.1.0";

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
        download(withSource(found.source, url), apk, total, sha);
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
        Exception last = null;
        for (String source : UPDATE_SOURCES) {
            try {
                JSONObject release = new JSONObject(getText(withSource(source, RELEASE_API),
                        "application/vnd.github+json"));
                JSONArray assets = release.optJSONArray("assets");
                String url = "";
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject asset = assets.optJSONObject(i);
                        if (asset != null && "update.json".equals(asset.optString("name"))) {
                            url = asset.optString("browser_download_url", "");
                            String stamp = asset.optString("updated_at", "");
                            if (!stamp.isEmpty()) url += "?t=" + URLEncoder.encode(stamp, "UTF-8");
                            break;
                        }
                    }
                }
                if (url.isEmpty()) throw new Exception("Release 里没有 update.json，暂时无法检查更新");
                JSONObject manifest = new JSONObject(getText(withSource(source, url), "application/json"));
                if (!manifest.has("android") && !manifest.has("windows")) {
                    throw new Exception("更新清单格式不正确");
                }
                return new Manifest(manifest, source);
            } catch (Exception e) {
                last = e;
            }
        }
        String reason = last == null ? "" : last.getMessage();
        if (last != null && reason != null && reason.contains("update.json")) throw last;
        throw new Exception("连不上更新服务器，已自动尝试加速线路，请检查网络后重试");
    }

    private static String withSource(String source, String url) {
        if (source == null || source.isEmpty()) return url;
        if (url.startsWith(source)) return url;
        return source + url;
    }

    private String getText(String url, String accept) throws Exception {
        HttpURLConnection conn = open(url);
        conn.setRequestProperty("Accept", accept);
        try {
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String location = conn.getHeaderField("Location");
                if (location == null || location.isEmpty()) throw new Exception("更新地址跳转失败");
                conn.disconnect();
                return getText(location, accept);
            }
            if (code != 200) throw new Exception("检查更新失败 HTTP " + code);
            return new String(readAll(conn.getInputStream()), StandardCharsets.UTF_8);
        } finally {
            conn.disconnect();
        }
    }

    private void download(String url, File target, long total, String expectedSha) throws Exception {
        HttpURLConnection conn = open(url);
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

    private HttpURLConnection open(String url) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setConnectTimeout(7000);
        conn.setReadTimeout(45000);
        conn.setRequestProperty("User-Agent", USER_AGENT);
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
