# 云枢 SSH

跨平台 SSH 客户端：**Windows / macOS 桌面端 + 安卓手机端**，本地直连服务器，自建同步服务负责多端同步主机、密钥、命令历史和传输记录。

> 不是网页。网页版只保留为同步/管理后端，客户端是独立的桌面程序和安卓 App。

![Windows 客户端](clients/docs-client.png)

## 组成

| 目录 | 说明 |
| --- | --- |
| `clients/desktop` | Windows / macOS 客户端（Electron + ssh2），共用同一套桌面界面，本地直连 SSH / SFTP |
| `clients/android` | 安卓 App（原生 WebView 外壳 + JSch 原生 SSH 桥），可打包成 APK |
| `clients/shared/ui` | 两个客户端共用的一套界面（xterm.js 终端 + 主机/文件/历史面板） |
| `server` | 同步与账号管理后端（Node + Express + SQLite）；网页只给管理员用，不提供终端/SFTP |

## 功能

- **终端**：xterm.js 全功能终端，支持 256 色、复制粘贴、窗口自适应；桌面端与安卓端均为**设备本地直连**，不经过中继服务器。
- **主机管理**：分组、搜索、密码/私钥认证、连接测试、一键复制配置。
- **SFTP**：列目录、在线编辑、新建目录、重命名、删除、分块上传、下载（Windows / macOS 存到“下载”目录，安卓存到系统“下载”）。
- **持久会话**：勾选 tmux 后，断线或换设备可接管同一会话画面（服务器需安装 tmux，没有则自动退回普通 shell）。
- **命令与传输记录**：自动记录执行过的命令和每次上传/下载，可一键回放命令。
- **快捷指令包**：侧栏按「主机 / 快捷指令」分类，把常用命令按场景打包；连上 SSH 后点一条指令，直接在终端里执行并回车。
- **多用户 / 商业化**：邀请码注册，管理员后台管理用户、设备与套餐；套餐和兑换码可在后台动态配置，客户端用兑换码开通或续期。
- **多端同步**：登录自建同步账号后，主机、凭据、命令历史、传输记录在 Windows / macOS 与安卓之间双向同步（冲突按修改时间取新）。
- **数据自主**：不依赖任何第三方云；同步服务可以跑在自己的 NAS、云主机或树莓派上。

## 快速开始

### Windows

1. 解压 `yunshu-ssh-windows-1.0.0.zip`。
2. 双击目录里的 `YunshuSSH.exe`，无需安装。
3. 右上角 `＋` 新建主机，填地址、用户名、密码或私钥，保存后点击主机即可连接。

### macOS

1. 打开 `yunshu-ssh-1.1.0-mac-universal.dmg`，把“云枢 SSH”拖进“应用程序”。
2. 首次打开若提示“无法验证开发者”，在“应用程序”里右键“云枢 SSH”→选择“打开”，再确认一次即可。
3. 若提示“应用已损坏”，执行 `xattr -cr "/Applications/云枢 SSH.app"` 后再打开。
4. 界面、终端、SFTP、同步、快捷指令与 Windows 版一致；终端复制粘贴使用 `⌘C / ⌘V`。

### 安卓

1. 安装 `yunshu-ssh-1.0.0.apk`（Android 8.0 及以上，允许“安装未知来源应用”）。
2. 打开后点左上角 `☰` 打开主机列表，`＋` 新建主机。
3. 终端底部有 `Esc / Tab / Ctrl+C / 方向键` 快捷键栏，方便手机输入。

### 同步服务（可选）

不同步也能正常用，只是每台设备各自保存主机。要同步时：

```bash
cd server
npm ci
npm start           # 默认 8022 端口，首次打开后台创建管理员
```

把服务部署到有 HTTPS 的地址（Nginx / Caddy 反代即可），然后在客户端「设置 → 登录同步账号」里填地址和账号。服务端只同步整包快照，不代理 SSH；快照用 AES-256-GCM 加密存储，客户端只保存一个可撤销的登录令牌。管理员后台只能看到主机元数据，看不到密码和私钥。

## 自己编译

### Windows 客户端

```bash
cd clients/desktop
npm ci
npm start                 # 本机调试
npm run pack:win          # 产出免安装版 dist/YunshuSSH-win32-x64
npm run dist:win          # 产出双击安装版 release/yunshu-ssh-setup-*.exe（NSIS）
```

在 Linux/macOS 上交叉打包 Windows 版不需要 Wine；如需自定义图标与 exe 版本信息，请在 Windows 上执行打包。

### macOS 客户端

必须在 macOS 上打包（`dmg` 需要 Apple 工具，不能在 Linux 交叉生成）。当前为通用包，Intel 与 Apple 芯片都能运行：

```bash
cd clients/desktop
npm ci --omit=optional
rm -rf node_modules/ssh2/lib/protocol/crypto/build node_modules/cpu-features
npm run dist:mac          # 产出 release/yunshu-ssh-*-mac-universal.dmg 和 .zip
```

未配置 Developer ID 证书时使用 ad-hoc 签名，首次打开需要右键“打开”或在系统设置里放行。正式分发建议配置 Apple Developer ID 并做公证。

### 安卓 App

需要 JDK 17 + Android SDK 34（minSdk 26，即 Android 8.0+）：

```bash
cd clients/android
./gradlew assembleDebug        # 产出 app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleRelease      # 未签名发布包
```

发布包签名（密钥不入库）：

```bash
$ANDROID_HOME/build-tools/34.0.0/zipalign -p -f 4 app-release-unsigned.apk aligned.apk
$ANDROID_HOME/build-tools/34.0.0/apksigner sign --ks keys/yunshu-release.jks --out yunshu-ssh.apk aligned.apk
```

## 架构

```
Windows / macOS / Android 客户端
  ├─ 界面层（shared/ui，纯前端 + xterm.js）
  ├─ SSH 适配层
  │    ├─ Windows / macOS：Electron 主进程里的 ssh2（真实 TCP 直连）
  │    └─ Android：Java + JSch（WebView 通过 addJavascriptInterface 调用）
  └─ 本地存储（主机/凭据/历史，localStorage，仅本机可见）
            │
            │ 可选：HTTPS + Bearer Token（整包快照，按修改时间合并）
            ▼
       server（Node + SQLite，AES-256-GCM 加密落库）
```

两端共用同一份 `index.html / app.js / app.css`，通过统一的 `window.yunshu` 桥接口切换实现，所以界面、快捷键、交互完全一致。

## 安全说明

- SSH 连接由设备直接发起，同步服务不接触你的 SSH 流量，也不保存登录密码（只保存可撤销令牌）。
- 服务端的主机凭据加密存储（密钥文件 `server/data/master.key`，权限 0600）；客户端凭据只存在本机应用存储中。
- 同步服务务必启用 HTTPS，否则令牌和主机配置会在链路上暴露。
- 当前版本**未做 SSH 主机指纹校验（known_hosts）**，首次连接不比对服务器指纹。对安全要求高的环境请在后续版本启用（路线图已列出）。

## 已知限制 / 路线图

- [ ] SSH 主机指纹固定与变更告警（known_hosts）
- [ ] 端口转发（本地/远程/动态）
- [ ] SFTP 断点续传与目录递归上传
- [ ] 生物识别解锁本地凭据（Windows Hello / 安卓指纹）
- [ ] 安卓端平板/横屏布局优化
- [ ] 自动更新

## 许可证

MIT


## 安卓签名（固定证书，支持覆盖安装）

GitHub Actions 使用仓库 Secrets 里的发布密钥签名 release APK，所有构建产物证书一致，后续版本可直接覆盖安装，不需要卸载。

需要的 Secrets：

- `YUNSHU_KEYSTORE_BASE64`：`clients/android/keys/yunshu-release.jks` 的 Base64
- `YUNSHU_KEYSTORE_PASSWORD`：keystore 密码
- `YUNSHU_KEY_PASSWORD`：key 密码

有仓库管理员权限的 `gh` 登录后执行：

```bash
bash scripts/set-android-secrets.sh
```

证书 SHA-256：`ea35f2edd6c3eb6733d0d58ec2c7df9cefff17997fae3a323d2452cd20019cb6`
