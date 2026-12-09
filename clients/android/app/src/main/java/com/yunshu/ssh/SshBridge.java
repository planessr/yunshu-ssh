package com.yunshu.ssh;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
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
import com.jcraft.jsch.HostKey;
import com.jcraft.jsch.HostKeyRepository;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.SftpATTRS;
import com.jcraft.jsch.UserInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Vector;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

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
    private final Map<String, Boolean> shellOnly = new ConcurrentHashMap<>();
    private final Map<String, PendingHostKey> pendingHostKeys = new ConcurrentHashMap<>();
    private static final String KNOWN_HOSTS_PREFS = "yunshu_known_hosts";

    private static class Conn {
        String hostId;
        Session session;
        Channel channel;
        InputStream in;
        volatile boolean closed = false;
    }

    private static class SftpConn {
        Session session;
        ChannelSftp sftp;
        long lastUse;
        boolean ownedSession;
    }

    private static class PendingHostKey {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile boolean accepted = false;
    }

    private static class ShellResult {
        byte[] out = new byte[0];
        String err = "";
        int code = 0;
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
                    case "hostkey.answer": doHostKeyAnswer(req); break;
                    case "hostkeys.list": doHostKeysList(req); break;
                    case "hostkeys.delete": doHostKeyDelete(req); break;
                    case "hostkeys.clear": doHostKeyClear(req); break;
                    case "sftp.list": doList(req); break;
                    case "sftp.readText": doReadText(req); break;
                    case "sftp.writeText": doWriteText(req); break;
                    case "sftp.mkdir": doMkdir(req); break;
                    case "sftp.rename": doRename(req); break;
                    case "sftp.remove": doRemove(req); break;
                    case "sftp.writeChunk": doWriteChunk(req); break;
                    case "sftp.download": doDownload(req); break;
                    case "sync": doSync(req); break;
                    case "update.check": ok(reqId, new AppUpdater(context, this::emit).check()); break;
                    case "update.install": ok(reqId, new AppUpdater(context, this::emit).install()); break;
                    case "backup.export": ok(reqId, new JSONObject().put("canceled", true)); break;
                    case "backup.import": ok(reqId, JSONObject.NULL); break;
                    case "clipboard.write": doClipboardWrite(reqId, req); break;
                    case "clipboard.read": doClipboardRead(reqId); break;
                    default: fail(reqId, "未知操作：" + action);
                }
            } catch (Exception e) {
                fail(reqId, friendly(e));
            }
        });
    }

    /* ----------------------------- 剪贴板 ----------------------------- */

    private void doClipboardWrite(String reqId, JSONObject req) {
        final String text = req.optString("text", "");
        web.post(() -> {
            try {
                ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm == null) throw new IllegalStateException("系统剪贴板不可用");
                cm.setPrimaryClip(ClipData.newPlainText("云枢 SSH", text));
                ok(reqId, true);
            } catch (Exception e) {
                fail(reqId, "写入剪贴板失败：" + e.getMessage());
            }
        });
    }

    private void doClipboardRead(String reqId) {
        web.post(() -> {
            try {
                ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm == null) throw new IllegalStateException("系统剪贴板不可用");
                ClipData clip = cm.getPrimaryClip();
                String text = "";
                if (clip != null && clip.getItemCount() > 0) {
                    CharSequence cs = clip.getItemAt(0).coerceToText(context);
                    text = cs == null ? "" : cs.toString();
                }
                ok(reqId, text);
            } catch (Exception e) {
                fail(reqId, "读取剪贴板失败：" + e.getMessage());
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
        c.hostId = h.optString("id");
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
        String targetHost = h.optString("host");
        int targetPort = h.optInt("port", 22);
        jsch.setHostKeyRepository(new TofuRepository(context, targetHost, targetPort));
        Session session = jsch.getSession(h.optString("username"), targetHost, targetPort);
        if (!useKey) session.setPassword(h.optString("password"));
        session.setConfig("StrictHostKeyChecking", "yes");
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

    private static String sftpKey(JSONObject h) {
        return h.optString("id") + "|" + h.optString("host") + "|" + h.optInt("port", 22);
    }

    private Session sessionForHost(JSONObject h) {
        String id = h.optString("id");
        if (id.isEmpty()) return null;
        for (Conn c : conns.values()) {
            if (c.session != null && c.session.isConnected() && id.equals(c.hostId)) return c.session;
        }
        return null;
    }

    private ChannelSftp sftpFor(JSONObject h) throws Exception {
        String key = sftpKey(h);
        SftpConn cur = sftpPool.get(key);
        if (cur != null) {
            if (cur.sftp.isConnected() && cur.session.isConnected()) {
                cur.lastUse = System.currentTimeMillis();
                return cur.sftp;
            }
            sftpPool.remove(key);
            if (cur.ownedSession) {
                try { cur.session.disconnect(); } catch (Exception ignored) {}
            }
        }

        // 优先复用已经连上的终端会话，避免路由器只允许一条 SSH 会话时 SFTP 被顶掉。
        Session session = sessionForHost(h);
        boolean owned = false;
        if (session == null) {
            session = openSession(h);
            owned = true;
        }
        try {
            ChannelSftp channel = (ChannelSftp) session.openChannel("sftp");
            channel.connect(15000);
            SftpConn sc = new SftpConn();
            sc.session = session;
            sc.sftp = channel;
            sc.lastUse = System.currentTimeMillis();
            sc.ownedSession = owned;
            sftpPool.put(key, sc);
            return channel;
        } catch (Exception e) {
            if (owned) {
                try { session.disconnect(); } catch (Exception ignored) {}
            }
            throw e;
        }
    }

    private static String shellQuote(String value) {
        return "'" + (value == null ? "" : value).replace("'", "'\\''") + "'";
    }

    private static String cdCommand(String dir) {
        if (dir == null || dir.isEmpty() || ".".equals(dir) || "~".equals(dir)) return "cd ~";
        if (dir.startsWith("~/")) return "cd \"$HOME\"/" + shellQuote(dir.substring(2));
        return "cd " + shellQuote(dir);
    }

    /**
     * 路由器（OpenWrt/QWRT）常常只带 Dropbear，没有 SFTP 子系统。
     * 这种情况下改用普通 exec 通道 + BusyBox 命令完成文件读写，终端和文件面板共用同一条 SSH 会话。
     */
    private ShellResult runShell(JSONObject h, String command, byte[] input, long maxOut, OutputStream sink) throws Exception {
        Session session = sessionForHost(h);
        boolean owned = false;
        if (session == null) {
            session = openSession(h);
            owned = true;
        }
        ChannelExec ch = null;
        ShellResult r = new ShellResult();
        try {
            ch = (ChannelExec) session.openChannel("exec");
            ch.setCommand("export LC_ALL=C; " + command);
            InputStream in = ch.getInputStream();
            InputStream err = ch.getErrStream();
            ch.connect(15000);

            if (input != null) {
                OutputStream os = ch.getOutputStream();
                os.write(input);
                os.flush();
                os.close();
            }

            byte[] buf = new byte[8192];
            int n;
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            while ((n = in.read(buf)) >= 0) {
                if (n == 0) continue;
                if (sink != null) {
                    sink.write(buf, 0, n);
                } else {
                    if (maxOut > 0 && bos.size() + n > maxOut) throw new IOException("文件内容过大，无法在当前模式读取");
                    bos.write(buf, 0, n);
                }
            }
            while ((n = err.read(buf)) >= 0) {
                if (n > 0) r.err += new String(buf, 0, n, StandardCharsets.UTF_8);
            }
            r.out = bos.toByteArray();

            long deadline = System.currentTimeMillis() + 20000;
            while (System.currentTimeMillis() < deadline) {
                r.code = ch.getExitStatus();
                if (r.code != -1 || ch.isClosed()) break;
                Thread.sleep(20);
            }
            if (r.code == -1) r.code = ch.isClosed() ? 0 : -1;
        } finally {
            if (ch != null) try { ch.disconnect(); } catch (Exception ignored) {}
            if (owned && session != null) try { session.disconnect(); } catch (Exception ignored) {}
        }
        if (r.code != 0) {
            String msg = r.err == null ? "" : r.err.trim();
            throw new IOException(msg.isEmpty() ? ("远程命令执行失败（" + r.code + "）") : msg);
        }
        return r;
    }

    private void doList(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        String key = sftpKey(h);
        if (shellOnly.containsKey(key)) { doListShell(req, h); return; }
        try {
            ChannelSftp sftp = sftpFor(h);
            String target = req.optString("dir", "");
            if (target.isEmpty() || ".".equals(target) || "~".equals(target)) target = sftp.realpath(".");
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
            out.put("mode", "sftp");
            out.put("entries", arr);
            ok(req.optString("reqId", ""), out);
        } catch (Exception e) {
            shellOnly.put(key, true);
            doListShell(req, h);
        }
    }

    private void doListShell(JSONObject req, JSONObject h) throws Exception {
        String dir = req.optString("dir", "");
        ShellResult r = runShell(h, cdCommand(dir) + " && pwd && echo __YUNSHU_LS__ && ls -lan", null, 8 * 1024 * 1024, null);
        String text = new String(r.out, StandardCharsets.UTF_8).replace("\r", "");
        String[] lines = text.split("\n", -1);
        if (lines.length == 0) throw new IOException("目录读取失败");
        String path = lines[0].trim();
        int start = -1;
        for (int i = 1; i < lines.length; i++) {
            if ("__YUNSHU_LS__".equals(lines[i].trim())) { start = i + 1; break; }
        }
        if (start < 0) throw new IOException("目录读取失败");
        JSONArray arr = new JSONArray();
        for (int i = start; i < lines.length; i++) {
            String line = lines[i].trim();
            if (line.isEmpty() || line.startsWith("total ")) continue;
            String[] cols = line.split("\\s+", 9);
            if (cols.length < 9 || cols[0].isEmpty()) continue;
            String name = cols[8];
            if (".".equals(name) || "..".equals(name)) continue;
            if (name.contains(" -> ")) name = name.substring(0, name.indexOf(" -> "));
            boolean isDir = cols[0].charAt(0) == 'd';
            long size = 0;
            try { size = Long.parseLong(cols[4]); } catch (Exception ignored) {}
            JSONObject o = new JSONObject();
            o.put("name", name);
            o.put("dir", isDir);
            o.put("size", size);
            o.put("mtime", 0);
            arr.put(o);
        }
        JSONObject out = new JSONObject();
        out.put("path", path);
        out.put("mode", "shell");
        out.put("entries", arr);
        ok(req.optString("reqId", ""), out);
    }

    private void doReadText(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        String key = sftpKey(h);
        if (shellOnly.containsKey(key)) { doReadTextShell(req, h); return; }
        try {
            ChannelSftp sftp = sftpFor(h);
            String remote = req.getString("remote");
            long max = req.optLong("max", 2 * 1024 * 1024);
            SftpATTRS st = sftp.stat(remote);
            if (st.getSize() > max) {
                ok(req.optString("reqId", ""), JSONObject.NULL);
                return;
            }
            byte[] bytes = readAll(sftp.get(remote));
            if (isBinary(bytes)) { ok(req.optString("reqId", ""), JSONObject.NULL); return; }
            ok(req.optString("reqId", ""), new String(bytes, StandardCharsets.UTF_8));
        } catch (Exception e) {
            shellOnly.put(key, true);
            doReadTextShell(req, h);
        }
    }

    private void doReadTextShell(JSONObject req, JSONObject h) throws Exception {
        String remote = req.getString("remote");
        long max = req.optLong("max", 2 * 1024 * 1024);
        String sizeText = new String(runShell(h, "test -f " + shellQuote(remote) + " && wc -c < " + shellQuote(remote), null, 4096, null).out, StandardCharsets.UTF_8).trim();
        long size = 0;
        try { size = Long.parseLong(sizeText); } catch (Exception ignored) {}
        if (size > max) { ok(req.optString("reqId", ""), JSONObject.NULL); return; }
        byte[] bytes = runShell(h, "cat " + shellQuote(remote), null, max + 1024, null).out;
        if (isBinary(bytes)) { ok(req.optString("reqId", ""), JSONObject.NULL); return; }
        ok(req.optString("reqId", ""), new String(bytes, StandardCharsets.UTF_8));
    }

    private static boolean isBinary(byte[] bytes) {
        for (byte b : bytes) if (b == 0) return true;
        return false;
    }

    private void doWriteText(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        String key = sftpKey(h);
        String remote = req.getString("remote");
        byte[] bytes = req.optString("text").getBytes(StandardCharsets.UTF_8);
        if (shellOnly.containsKey(key)) { doWriteTextShell(h, remote, bytes); ok(req.optString("reqId", ""), new JSONObject().put("size", bytes.length)); return; }
        try {
            ChannelSftp sftp = sftpFor(h);
            sftp.put(new ByteArrayInputStream(bytes), remote, ChannelSftp.OVERWRITE);
            ok(req.optString("reqId", ""), new JSONObject().put("size", bytes.length));
        } catch (Exception e) {
            shellOnly.put(key, true);
            doWriteTextShell(h, remote, bytes);
            ok(req.optString("reqId", ""), new JSONObject().put("size", bytes.length));
        }
    }

    private void doWriteTextShell(JSONObject h, String remote, byte[] bytes) throws Exception {
        runShell(h, "cat > " + shellQuote(remote), bytes, 0, null);
    }

    private void doMkdir(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        String key = sftpKey(h);
        String remote = req.getString("remote");
        if (!shellOnly.containsKey(key)) {
            try {
                sftpFor(h).mkdir(remote);
                ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
                return;
            } catch (Exception e) {
                shellOnly.put(key, true);
            }
        }
        runShell(h, "mkdir -p " + shellQuote(remote), null, 4096, null);
        ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
    }

    private void doRename(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        String key = sftpKey(h);
        String from = req.getString("from");
        String to = req.getString("to");
        if (!shellOnly.containsKey(key)) {
            try {
                sftpFor(h).rename(from, to);
                ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
                return;
            } catch (Exception e) {
                shellOnly.put(key, true);
            }
        }
        runShell(h, "mv " + shellQuote(from) + " " + shellQuote(to), null, 4096, null);
        ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
    }

    private void doRemove(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        String key = sftpKey(h);
        String remote = req.getString("remote");
        boolean isDir = req.optBoolean("isDir");
        if (!shellOnly.containsKey(key)) {
            try {
                ChannelSftp sftp = sftpFor(h);
                if (isDir) sftp.rmdir(remote); else sftp.rm(remote);
                ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
                return;
            } catch (Exception e) {
                shellOnly.put(key, true);
            }
        }
        runShell(h, "rm -rf " + shellQuote(remote), null, 4096, null);
        ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
    }

    private void doWriteChunk(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        String key = sftpKey(h);
        String remote = req.getString("remote");
        byte[] bytes = Base64.decode(req.optString("base64"), Base64.DEFAULT);
        int offset = req.optInt("offset", 0);
        if (!shellOnly.containsKey(key)) {
            try {
                ChannelSftp sftp = sftpFor(h);
                int mode = offset == 0 ? ChannelSftp.OVERWRITE : ChannelSftp.APPEND;
                sftp.put(new ByteArrayInputStream(bytes), remote, mode);
                ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
                return;
            } catch (Exception e) {
                shellOnly.put(key, true);
            }
        }
        runShell(h, "cat " + (offset == 0 ? ">" : ">>") + " " + shellQuote(remote), bytes, 0, null);
        ok(req.optString("reqId", ""), new JSONObject().put("ok", true));
    }

    private void doDownload(JSONObject req) throws Exception {
        JSONObject h = req.getJSONObject("host");
        String key = sftpKey(h);
        String remote = req.getString("remote");
        String name = req.optString("name");
        if (name.isEmpty()) name = new File(remote).getName();
        if (!shellOnly.containsKey(key)) {
            try {
                ChannelSftp sftp = sftpFor(h);
                SftpATTRS st = sftp.stat(remote);
                byte[] bytes = readAll(sftp.get(remote));
                JSONObject out = saveDownload(name, bytes);
                out.put("size", st.getSize());
                ok(req.optString("reqId", ""), out);
                return;
            } catch (Exception e) {
                shellOnly.put(key, true);
            }
        }
        byte[] bytes = runShell(h, "cat " + shellQuote(remote), null, 128L * 1024 * 1024, null).out;
        JSONObject out = saveDownload(name, bytes);
        out.put("size", (long) bytes.length);
        ok(req.optString("reqId", ""), out);
    }

    private JSONObject saveDownload(String name, byte[] bytes) throws Exception {
        String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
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
            try (OutputStream os = resolver.openOutputStream(uri)) {
                if (os == null) throw new Exception("无法写入下载文件");
                os.write(bytes);
            }
            cv.clear();
            cv.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(uri, cv, null, null);
            out.put("path", "下载/" + safe);
        } else {
            File dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) dir = context.getFilesDir();
            File f = new File(dir, safe);
            try (FileOutputStream os = new FileOutputStream(f)) {
                os.write(bytes);
            }
            out.put("path", f.getAbsolutePath());
        }
        return out;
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
        Object body = req.has("body") && !req.isNull("body") ? req.get("body") : null;
        String token = req.optString("token", "");
        JSONObject out = TransportCrypto.request(base, path, method, body, token);
        ok(req.optString("reqId", ""), out);
    }

    /* -------------------------- 主机密钥校验 -------------------------- */

    private void doHostKeyAnswer(JSONObject req) throws Exception {
        String id = req.optString("id", "");
        PendingHostKey p = pendingHostKeys.remove(id);
        if (p != null) {
            p.accepted = req.optBoolean("accept", false);
            p.latch.countDown();
        }
        JSONObject out = new JSONObject();
        out.put("ok", p != null);
        ok(req.optString("reqId", ""), out);
    }

    private void doHostKeysList(JSONObject req) throws Exception {
        SharedPreferences sp = context.getSharedPreferences(KNOWN_HOSTS_PREFS, Context.MODE_PRIVATE);
        JSONArray list = new JSONArray();
        for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
            String key = e.getKey();
            if (!key.startsWith("fp:") || e.getValue() == null) continue;
            String id = key.substring(3);
            int split = id.lastIndexOf('|');
            String host = split > 0 ? id.substring(0, split) : id;
            int port = 22;
            if (split > 0) {
                try { port = Integer.parseInt(id.substring(split + 1)); } catch (Exception ignored) {}
            }
            JSONObject item = new JSONObject();
            item.put("id", id);
            item.put("host", host);
            item.put("port", port);
            item.put("fingerprint", String.valueOf(e.getValue()));
            item.put("keyType", sp.getString("type:" + id, ""));
            item.put("firstSeen", sp.getString("first:" + id, ""));
            item.put("lastSeen", sp.getString("last:" + id, ""));
            list.put(item);
        }
        ok(req.optString("reqId", ""), list);
    }

    private void doHostKeyDelete(JSONObject req) throws Exception {
        String id = req.optString("id", "");
        SharedPreferences sp = context.getSharedPreferences(KNOWN_HOSTS_PREFS, Context.MODE_PRIVATE);
        boolean removed = sp.contains("fp:" + id);
        sp.edit().remove("fp:" + id).remove("type:" + id).remove("first:" + id).remove("last:" + id).apply();
        JSONObject out = new JSONObject();
        out.put("ok", removed);
        ok(req.optString("reqId", ""), out);
    }

    private void doHostKeyClear(JSONObject req) throws Exception {
        SharedPreferences sp = context.getSharedPreferences(KNOWN_HOSTS_PREFS, Context.MODE_PRIVATE);
        sp.edit().clear().apply();
        JSONObject out = new JSONObject();
        out.put("ok", true);
        ok(req.optString("reqId", ""), out);
    }

    private static String hostKeyNow() {
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US);
        f.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
        return f.format(new java.util.Date());
    }

    private class TofuRepository implements HostKeyRepository {
        private final Context ctx;
        private final String host;
        private final int port;

        TofuRepository(Context ctx, String host, int port) {
            this.ctx = ctx;
            this.host = host == null ? "" : host;
            this.port = port;
        }

        private String id() {
            return host.toLowerCase() + "|" + port;
        }

        private SharedPreferences prefs() {
            return ctx.getSharedPreferences(KNOWN_HOSTS_PREFS, Context.MODE_PRIVATE);
        }

        @Override
        public int check(String h, byte[] key) {
            try {
                String fp = fingerprint(key);
                String type = "ssh-host-key";
                try {
                    HostKey hk = new HostKey(host, port, key);
                    type = hk.getType();
                } catch (Exception ignored) {
                }
                SharedPreferences sp = prefs();
                String oldFp = sp.getString("fp:" + id(), "");
                String oldType = sp.getString("type:" + id(), "");
                if (!oldFp.isEmpty() && oldFp.equals(fp)) return OK;

                PendingHostKey p = new PendingHostKey();
                String challenge = "hk_" + System.nanoTime();
                pendingHostKeys.put(challenge, p);
                JSONObject ev = new JSONObject();
                ev.put("type", "hostkey");
                ev.put("challengeId", challenge);
                ev.put("host", host);
                ev.put("port", port);
                ev.put("status", oldFp.isEmpty() ? "unknown" : "changed");
                ev.put("fingerprint", fp);
                ev.put("keyType", type);
                ev.put("oldFingerprint", oldFp);
                ev.put("oldKeyType", oldType);
                emit(ev);

                boolean accepted = p.latch.await(60, TimeUnit.SECONDS);
                pendingHostKeys.remove(challenge);
                if (!accepted) return oldFp.isEmpty() ? NOT_INCLUDED : CHANGED;
                String now = hostKeyNow();
                SharedPreferences.Editor ed = sp.edit()
                        .putString("fp:" + id(), fp)
                        .putString("type:" + id(), type)
                        .putString("last:" + id(), now);
                if (sp.getString("first:" + id(), "").isEmpty()) ed.putString("first:" + id(), now);
                ed.apply();
                return OK;
            } catch (Exception e) {
                return NOT_INCLUDED;
            }
        }

        @Override
        public void add(HostKey hostkey, UserInfo ui) {
            try {
                SharedPreferences sp = prefs();
                byte[] key = Base64.decode(hostkey.getKey(), Base64.DEFAULT);
                String now = hostKeyNow();
                SharedPreferences.Editor ed = sp.edit()
                        .putString("fp:" + id(), fingerprint(key))
                        .putString("type:" + id(), hostkey.getType())
                        .putString("last:" + id(), now);
                if (sp.getString("first:" + id(), "").isEmpty()) ed.putString("first:" + id(), now);
                ed.apply();
            } catch (Exception ignored) {
            }
        }

        @Override
        public void remove(String host, String type) {
            try {
                String key = (host == null ? "" : host.toLowerCase()) + "|" + port;
                SharedPreferences sp = prefs();
                sp.edit().remove("fp:" + key).remove("type:" + key).remove("first:" + key).remove("last:" + key).apply();
            } catch (Exception ignored) {
            }
        }

        @Override
        public void remove(String host, String type, byte[] key) {
            remove(host, type);
        }

        @Override
        public String getKnownHostsRepositoryID() {
            return "yunshu";
        }

        @Override
        public HostKey[] getHostKey() {
            return new HostKey[0];
        }

        @Override
        public HostKey[] getHostKey(String host, String type) {
            return new HostKey[0];
        }
    }

    private static String fingerprint(byte[] key) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(key == null ? new byte[0] : key);
        return "SHA256:" + Base64.encodeToString(digest, Base64.NO_WRAP).replaceAll("=+$", "");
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
