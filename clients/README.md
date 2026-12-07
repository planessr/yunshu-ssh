# 客户端说明

两个客户端共用 `shared/ui` 里的界面，只替换底层 SSH 实现。

## 目录

```
clients/
├─ shared/ui/          # 共用界面：index.html / app.js / app.css / xterm.js
├─ desktop/            # Windows Electron 工程
│   ├─ main.js         # 窗口、IPC、SFTP、同步请求、备份导入导出
│   ├─ ssh.js          # ssh2 会话（终端、tmux、连接测试）
│   ├─ sftp.js         # SFTP 连接池（列目录/读写/分块上传/下载）
│   ├─ preload.js      # 注入 window.yunshu
│   └─ scripts/prepare-ui.js
└─ android/            # 安卓工程
    ├─ app/src/main/java/com/yunshu/ssh/MainActivity.java
    ├─ app/src/main/java/com/yunshu/ssh/SshBridge.java   # JSch 原生实现
    └─ app/src/main/assets ← 复用 ../../shared
```

## 桥接口（window.yunshu）

两端实现同一套接口，`shared/ui/app.js` 不区分平台：

```ts
platform: 'desktop' | 'android'
connect({ host, cols, rows }): Promise<{ sid }>
write(sid, data): void
resize(sid, cols, rows): void
close(sid): void
onEvent(cb: (ev) => void): () => void      // data / status / exit
testConnection(host): Promise<{ latency, banner }>

sftp.list(host, dir): Promise<{ path, entries }>
sftp.readText(host, remote, max): Promise<string | null>
sftp.writeText(host, remote, text): Promise<{ size }>
sftp.mkdir / rename / remove
sftp.writeChunk(host, remote, base64, offset, done): Promise<void>
sftp.download(host, remote, name): Promise<{ path, size }>

syncRequest({ url, method, path, token, body }): Promise<{ status, data }>
exportBackup(json) / importBackup()
```

- Windows：`preload.js` 通过 `contextBridge` 暴露，实际逻辑在 Electron 主进程（ssh2）。
- 安卓：`bridge-android.js` 把调用转成 `AndroidSsh.call(action, json)`，Java 侧在新线程执行并用 `evaluateJavascript` 回传；终端数据以 `{type:"data", sid, data}` 推送。

## 本地存储

主机、凭据、历史、传输记录都存在渲染层的 `localStorage`（键 `yunshu.client.v1`），属于应用私有目录。同步是可选能力：登录后把整包快照推给自建服务，按每条记录的 `updatedAt` 合并。

## Windows 打包

```bash
npm ci
npm run pack:win
```

`prepare-ui.js` 会把 `../shared/ui` 复制到 `desktop/renderer/ui`，再打进 asar，避免安装包里缺少界面资源。

## 说明

- 桌面端 `persistent` 选项会执行 `tmux new-session -A -s yunshu-<hostId>`；服务器没有 tmux 时自动退回登录 shell。
- SFTP 按主机复用连接，空闲 5 分钟回收；上传按 512KB 分块，避免一次性把大文件读进内存。
