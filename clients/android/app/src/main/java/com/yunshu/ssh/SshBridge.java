package com.yunshu.ssh;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.jcraft.jsch.Channel;
import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.ChannelSftp;
import com.jcraft.jsch.ChannelShell;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.SftpATTRS;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Vector;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 原生 SSH/SFTP 能力。JS 侧通过 AndroidSsh.call(action, json) 调用，
 * 结果以 {type:"res", reqId, ok, data} 回传，终端数据以 {type:"data", sid, data} 推送。
 */
public class SshBridge {

    private final Context context;
    private final WebView web;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Map<String, Conn> conns = new ConcurrentHashMap<>();
    private final Map<String, SftpConn> sftpPool = new ConcurrentHashMap<>();

    private static class Conn {
        Session session;
        Channel channel;
        InputStream in;
        volatile boolean closed = false;
    }

    private static class SftpConn {
        Session session;
        ChannelSftp sftp;
        long lastUse;
    }

    public SshBridge(Context context, WebView web) {
        this.context = context;
        this.web = web;
    }

    @JavascriptInterface
    public void call(String action, String payload) {
        pool.execute(() -> {
            JSONObject req;
            String reqId = "";
            try {
                req = new JSONObject(payload == null || payload.isEmpty() ? "{}" : payload);
                reqId = req.optString("reqId", "");
                switch (action) {
                    case "connect": doConnect(req); break;
                    case "write": doWrite(req); break;
                    case "resize": doResize(req); break;
                    case "close": doClose(req); break;
                    case "test": doTest(req); break;
                    case "sftp.list": doList(req); break;
                    case "sftp.readText": doReadText(req); break;
                    case "sftp.writeText": doWriteText(req); break;
                    case "sftp.mkdir": doMkdir(req); break;
                    case "sftp.rename": doRename(req); break;
                    case "sftp.remove": doRemove(req); break;
                    case "sftp.writeChunk": doWriteChunk(req); break;
                    case "sftp.download": doDownload(req); break;
                    case "sync": doSync(req); break;
                    case "backup.export": ok(reqId, new JSONObject().put("canceled", true)); break;
                    case "backup.import": ok(reqId, JSONObject.NULL); break;
                    default: fail(reqId, "未知操作：" + action);
                }
            } catch (Exception e) {
                fail(reqId, friendly(e));
            }
        });
    }

    /* ----------------------------- 终端 ----------------------------- */

    private void doConnect(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        String sid = h.optString("sid", req.optString("sid"));
        int cols = Math.max(20, req.optInt("cols", 100));
        int rows = Math.max(2, req.optInt("rows", 30));
        long started = System.currentTimeMillis();

        Session session = openSession(h);
        Channel channel;
        if (h.optBoolean("persistent")) {
            String name = "yunshu-" + h.optString("id", "host").replaceAll("[^a-zA-Z0-9_-]", "");
            ChannelExec exec = (ChannelExec) session.openChannel("exec");
            exec.setPty(true);
            exec.setPtyType("xterm-256color", cols, rows, 0, 0);
            exec.setCommand("sh -lc 'command -v tmux >/dev/null 2>&1 && exec tmux new-session -A -s "
                    + name + " || exec \"$SHELL\" -l'");
            channel = exec;
        } else {
            ChannelShell shell = (ChannelShell) session.openChannel("shell");
            shell.setPtyType("xterm-256color", cols, rows, 0, 0);
            channel = shell;
        }

        Conn c = new Conn();
        c.session = session;
        c.channel = channel;
        c.in = channel.getInputStream();
        conns.put(sid, c);

        channel.connect(15000);
        emitStatus(sid, "connected", null, System.currentTimeMillis() - started);
        ok(req.optString("reqId", ""), new JSONObject().put("sid", sid));

        pool.execute(() -> readLoop(sid, c));
        detectOsAsync(sid, session);
    }

    private void detectOsAsync(String sid, Session session) {
        pool.execute(() -> {
            String raw = session.getServerVersion() == null ? "" : session.getServerVersion();
            try {
                ChannelExec exec = (ChannelExec) session.openChannel("exec");
                exec.setCommand("sh -lc '(cat /etc/os-release 2>/dev/null; cat /etc/openwrt_release 2>/dev/null; uname -s 2>/dev/null)'");
                InputStream in = exec.getInputStream();
                exec.connect(5000);
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] b = new byte[2048];
                int n;
                while ((n = in.read(b)) > 0) buf.write(b, 0, n);
                exec.disconnect();
                raw += "\n" + buf.toString("UTF-8");
            } catch (Exception ignored) {
            }
            String os = parseOs(raw);
            if (!os.isEmpty()) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("type", "os");
                    o.put("sid", sid);
                    o.put("os", os);
                    emit(o);
                } catch (Exception ignored) {
                }
            }
        });
    }

    private static String parseOs(String raw) {
        String s = raw == null ? "" : raw.toLowerCase();
        if (s.isEmpty()) return "";
        if (s.contains("ubuntu")) return "ubuntu";
        if (s.contains("debian") || s.contains("raspbian")) return "debian";
        if (s.contains("rocky")) return "rocky";
        if (s.contains("almalinux") || s.contains("alma")) return "almalinux";
        if (s.contains("centos")) return "centos";
        if (s.contains("fedora")) return "fedora";
        if (s.contains("alpine")) return "alpine";
        if (s.contains("arch") || s.contains("manjaro")) return "arch";
        if (s.contains("opensuse") || s.contains("suse")) return "opensuse";
        if (s.contains("openwrt") || s.contains("lede")) return "openwrt";
        if (s.contains("kali")) return "kali";
        if (s.contains("freebsd")) return "freebsd";
        if (s.contains("darwin")) return "macos";
        if (s.contains("windows")) return "windows";
        if (s.contains("linux")) return "linux";
        return "";
    }

    private Session openSession(JSONObject h) throws Exception {
        JSch jsch = new JSch();
        String sid = h.optString("id", "host");
        boolean useKey = "key".equals(h.optString("authType")) && !h.optString("privateKey").isEmpty();
        if (useKey) {
            byte[] key = h.optString("privateKey").getBytes(StandardCharsets.UTF_8);
            String pass = h.optString("passphrase", "");
            jsch.addIdentity("yunshu-" + sid + "-" + System.nanoTime(), key, null,
                    pass.isEmpty() ? null : pass.getBytes(StandardCharsets.UTF_8));
        }
        Session session = jsch.getSession(h.optString("username"), h.optString("host"), h.optInt("port", 22));
        if (!useKey) session.setPassword(h.optString("password"));
        session.setConfig("StrictHostKeyChecking", "no");
        session.setConfig("PreferredAuthentications", useKey ? "publickey" : "password,keyboard-interactive");
        session.setServerAliveInterval(15000);
        session.setServerAliveCountMax(4);
        session.connect(20000);
        return session;
    }

    private void readLoop(String sid, Conn c) {
        byte[] buf = new byte[8192];
        try {
            int n;
            while ((n = c.in.read(buf)) > 0) {
                String text = new String(buf, 0, n, StandardCharsets.UTF_8);
                emitData(sid, text);
            }
        } catch (Exception ignored) {
        } finally {
            if (!c.closed) {
                c.closed = true;
                conns.remove(sid);
                emitStatus(sid, "closed", null, null);
            }
            try { if (c.session != null) c.session.disconnect(); } catch (Exception ignored) {}
        }
    }

    private void doWrite(JSONObject req) throws Exception {
        Conn c = conns.get(req.optString("sid"));
        if (c == null || c.channel == null) return;
        OutputStream out = c.channel.getOutputStream();
        out.write(req.optString("data").getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    private void doResize(JSONObject req) {
        Conn c = conns.get(req.optString("sid"));
        if (c == null || c.channel == null) return;
        int cols = Math.max(20, req.optInt("cols", 100));
        int rows = Math.max(2, req.optInt("rows", 30));
        try {
            if (c.channel instanceof ChannelShell) {
                ((ChannelShell) c.channel).setPtySize(cols, rows, 0, 0);
            } else if (c.channel instanceof ChannelExec) {
                ((ChannelExec) c.channel).setPtySize(cols, rows, 0, 0);
            }
        } catch (Exception ignored) {
        }
    }

    private void doClose(JSONObject req) {
        String sid = req.optString("sid");
        Conn c = conns.remove(sid);
        if (c == null) return;
        c.closed = true;
        try { c.channel.disconnect(); } catch (Exception ignored) {}
        try { c.session.disconnect(); } catch (Exception ignored) {}
    }

    private void doTest(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        long started = System.currentTimeMillis();
        Session session = openSession(h);
        String banner = session.getServerVersion();
        session.disconnect();
        JSONObject out = new JSONObject();
        out.put("latency", System.currentTimeMillis() - started);
        out.put("banner", banner == null ? "" : banner);
        ok(req.optString("reqId", ""), out);
    }

    /* ----------------------------- SFTP ----------------------------- */

    private ChannelSftp sftpFor(JSONObject h) throws Exception {
        String key = h.optString("id") + "|" + h.optString("host") + "|" + h.optInt("port", 22)
                + "|" + h.optString("updatedAt");
        SftpConn cur = sftpPool.get(key);
        if (cur != null) {
            if (cur.sftp.isConnected() && cur.session.isConnected()) {
                cur.lastUse = System.currentTimeMillis();
                return cur.sftp;
            }
            sftpPool.remove(key);
        }
        Session session = openSession(h);
        ChannelSftp channel = (ChannelSftp) session.openChannel("sftp");
        channel.connect(15000);
        SftpConn sc = new SftpConn();
        sc.session = session;
        sc.sftp = channel;
        sc.lastUse = System.currentTimeMillis();
        sftpPool.put(key, sc);
        return channel;
    }

    private void doList(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        ChannelSftp sftp = sftpFor(h);
        String target = req.optString("dir", "");
        if (target.isEmpty() || ".".equals(target) || "~".equals(target)) {
            target = sftp.realpath(".");
        }
        Vector<ChannelSftp.LsEntry> raw = sftp.ls(target);
        List<ChannelSftp.LsEntry> items = new ArrayList<>();
        for (ChannelSftp.LsEntry e : raw) {
            String n = e.getFilename();
            if (".".equals(n) || "..".equals(n)) continue;
            items.add(e);
        }
        items.sort(Comparator.comparing((ChannelSftp.LsEntry e) -> !e.getAttrs().isDir())
                .thenComparing(e -> e.getFilename().toLowerCase()));
        JSONArray arr = new JSONArray();
        for (ChannelSftp.LsEntry e : items) {
            JSONObject o = new JSONObject();
            o.put("name", e.getFilename());
            o.put("dir", e.getAttrs().isDir());
            o.put("size", e.getAttrs().getSize());
            o.put("mtime", e.getAttrs().getMTime());
            arr.put(o);
        }
        JSONObject out = new JSONObject();
        out.put("path", target);
        out.put("entries", arr);
        ok(req.optString("reqId", ""), out);
    }

    private void doReadText(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        ChannelSftp sftp = sftpFor(h);
        String remote = req.getString("remote");
        long max = req.optLong("max", 2 * 1024 * 1024);
        SftpATTRS st = sftp.stat(remote);
        if (st.getSize() > max) {
            ok(req.optString("reqId", ""), JSONObject.NULL);
            return;
        }
        byte[] bytes = readAll(sftp.get(remote));
        for (byte b : bytes) {
            if (b == 0) {
                ok(req.optString("reqId", ""), JSONObject.NULL);
                return;
            }
        }
        ok(req.optString("reqId", ""), new String(bytes, StandardCharsets.UTF_8));
    }

    private void doWriteText(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        ChannelSftp sftp = sftpFor(h);
        String remote = req.getString("remote");
        byte[] bytes = req.optString("text").getBytes(StandardCharsets.UTF_8);
        sftp.put(new ByteArrayInputStream(bytes), remote, ChannelSftp.OVERWRITE);
        ok(req.optString("reqId", ""), new JSONObject().put("size", bytes.length));
    }

    private void doMkdir(JSONObject req) throws Exception {
        sftpFor(req.getJSONObject("host")).mkdir(req.getString("remote"));
        ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
    }

    private void doRename(JSONObject req) throws Exception {
        sftpFor(req.getJSONObject("host")).rename(req.getString("from"), req.getString("to"));
        ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
    }

    private void doRemove(JSONObject req) throws Exception {
        ChannelSftp sftp = sftpFor(req.getJSONObject("host"));
        String remote = req.getString("remote");
        if (req.optBoolean("isDir")) sftp.rmdir(remote);
        else sftp.rm(remote);
        ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
    }

    private void doWriteChunk(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        ChannelSftp sftp = sftpFor(h);
        String remote = req.getString("remote");
        byte[] bytes = Base64.decode(req.optString("base64"), Base64.DEFAULT);
        int mode = req.optInt("offset", 0) == 0 ? ChannelSftp.OVERWRITE : ChannelSftp.APPEND;
        sftp.put(new ByteArrayInputStream(bytes), remote, mode);
        ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
    }

    private void doDownload(JSONObject req) throws Exception {
        ChannelSftp sftp = sftpFor(req.getJSONObject("host"));
        String remote = req.getString("remote");
        String name = req.optString("name");
        if (name.isEmpty()) name = new File(remote).getName();
        String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        SftpATTRS st = sftp.stat(remote);
        InputStream in = sftp.get(remote);

        JSONObject out = new JSONObject();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = context.getContentResolver();
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.Downloads.DISPLAY_NAME, safe);
            cv.put(MediaStore.Downloads.MIME_TYPE, "application/octet-stream");
            cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            cv.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
            if (uri == null) throw new Exception("无法创建下载文件");
            OutputStream os = resolver.openOutputStream(uri);
            copy(in, os);
            cv.clear();
            cv.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(uri, cv, null, null);
            out.put("path", "下载/" + safe);
        } else {
            File dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) dir = context.getFilesDir();
            File f = new File(dir, safe);
            FileOutputStream os = new FileOutputStream(f);
            copy(in, os);
            out.put("path", f.getAbsolutePath());
        }
        out.put("size", st.getSize());
        ok(req.optString("reqId", ""), out);
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        in.close();
        return bos.toByteArray();
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        out.flush();
        out.close();
        in.close();
    }

    /* ----------------------------- 同步 ----------------------------- */

    private void doSync(JSONObject req) throws Exception {
        String base = req.getString("url").replaceAll("/+$", "");
        String path = req.optString("path", "");
        String method = req.optString("method", "GET");
        URL url = new URL(base + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(20000);
        conn.setRequestProperty("Content-Type", "application/json");
        String token = req.optString("token", "");
        if (!token.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + token);

        if (req.has("body") && !req.isNull("body")) {
            conn.setDoOutput(true);
            OutputStream os = conn.getOutputStream();
            os.write(req.get("body").toString().getBytes(StandardCharsets.UTF_8));
            os.flush();
            os.close();
        }

        int status = conn.getResponseCode();
        InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        byte[] bytes = is == null ? new byte[0] : readAll(is);
        String text = new String(bytes, StandardCharsets.UTF_8);

        JSONObject out = new JSONObject();
        out.put("status", status);
        if (text.isEmpty()) {
            out.put("data", JSONObject.NULL);
        } else {
            try {
                out.put("data", new JSONObject(text));
            } catch (Exception e) {
                out.put("data", text);
            }
        }
        ok(req.optString("reqId", ""), out);
    }

    /* ----------------------------- 回传 ----------------------------- */

    private void emit(JSONObject o) {
        final String code = "window.__yunshuEmit && window.__yunshuEmit(" + JSONObject.quote(o.toString()) + ")";
        web.post(() -> {
            try { web.evaluateJavascript(code, null); } catch (Exception ignored) {}
        });
    }

    private void emitData(String sid, String data) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "data");
            o.put("sid", sid);
            o.put("data", data);
            emit(o);
        } catch (Exception ignored) {
        }
    }

    private void emitStatus(String sid, String status, String message, Long latency) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "status");
            o.put("sid", sid);
            o.put("status", status);
            if (message != null) o.put("message", message);
            if (latency != null) o.put("latency", latency);
            emit(o);
        } catch (Exception ignored) {
        }
    }

    private void ok(String reqId, Object data) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "res");
            o.put("reqId", reqId);
            o.put("ok", true);
            o.put("data", data == null ? JSONObject.NULL : data);
            emit(o);
        } catch (Exception ignored) {
        }
    }

    private void fail(String reqId, String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "res");
            o.put("reqId", reqId);
            o.put("ok", false);
            o.put("error", message);
            emit(o);
        } catch (Exception ignored) {
        }
    }

    private static String friendly(Exception e) {
        String msg = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
        if (msg.contains("Auth fail") || msg.contains("auth fail")) return "认证失败：用户名、密码或私钥不正确";
        if (msg.contains("Connection refused")) return "连接被拒绝：端口未开放或被防火墙拦截";
        if (msg.contains("UnknownHost")) return "地址解析失败：检查主机地址或 DNS";
        if (msg.contains("timeout") || msg.contains("Timed out")) return "连接超时：检查网络或端口";
        if (msg.contains("invalid privatekey") || msg.contains("Invalid key")) return "私钥格式不正确";
        return msg;
    }
}
