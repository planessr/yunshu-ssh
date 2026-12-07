# 云枢 SSH 同步服务

> 本目录是同步/管理后端，不是客户端。Windows 与安卓客户端见 `../clients`。

自托管的 SSH 客户端，一个网址打通手机、平板、电脑。主机配置、命令历史、文件传输记录全部存在你自己的服务器上，任何设备登录同一账号看到的都是同一份；终端默认跑在 tmux 里，笔记本上跑到一半，换手机打开同一台机器可以接着敲。

![预览](docs/preview.png)

## 它解决什么问题

- **多端同步**：主机、分组、凭据、命令历史、传输记录都是服务端数据，不是本地配置文件，换设备不用再导一遍。
- **会话不中断**：连接时自动接入 `tmux` 会话，断网、关浏览器、换设备后重新连上还是原来那个终端。
- **文件顺手传**：右侧 SFTP 面板支持浏览、上传（可拖拽）、下载、在线编辑小文件、新建/重命名/删除，传输记录同步到所有设备。
- **手机上也能用**：移动端布局 + 快捷键栏（Ctrl / Alt / Esc / Tab / 方向键 / ^C / ^D / 粘贴），可添加到主屏幕当 App 用。

## 3 分钟部署

### 方式零：一键脚本（Debian / Ubuntu，root）

```bash
# 方式 A：单独下载安装脚本（脚本会自动拉取服务端代码）
curl -fsSL https://github.com/planessr/yunshu-ssh/releases/latest/download/install.sh -o install.sh
sudo bash install.sh

# 方式 B：已经下载了服务端压缩包，在包内执行
sudo bash scripts/install.sh
```

运行后进入中文菜单：

```
1) 安装 / 重装
2) 更新到最新版
3) 卸载
4) 重启服务
5) 查看状态
0) 退出
```

也可以直接指定动作：

```bash
sudo bash scripts/install.sh install    # 安装
sudo bash scripts/install.sh update     # 拉取 GitHub 最新代码并保留 data
sudo bash scripts/install.sh restart
sudo bash scripts/install.sh status
sudo bash scripts/install.sh uninstall  # 卸载前自动备份 data
```

自动装 Node 22、tmux，创建系统用户，装进 `/opt/yunshu-ssh` 并用 systemd 托管，结束时打印访问地址。改端口：`sudo PORT=8080 bash scripts/install.sh install`。更新和卸载都会先备份数据库到 `/var/backups/`。

### 方式一：Docker（推荐）

```bash
cd server
docker compose up -d
```

打开 `http://服务器IP:8022`，首次访问会让你创建管理员账号。

数据在 `./data` 下：`webssh.db`（主机、历史、传输记录）和 `master.key`（凭据加密主密钥）。**这两个文件要一起备份**，只拷数据库没有主密钥解不开凭据。备份可以直接跑 `bash scripts/backup.sh`。

### 方式二：直接用 Node 跑

需要 Node.js ≥ 22.5（用到内置 `node:sqlite`）。

```bash
cd server
npm ci --omit=dev
PORT=8022 node src/server.js
```

生产环境建议用 systemd 托管，示例单元文件见 `deploy/webssh.service`。

```bash
sudo cp deploy/webssh.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now webssh
```

## 多用户与套餐

服务端按 `user_id` 隔离主机、凭据、历史、传输记录、设备和同步快照，可以直接给多个用户使用。

- **注册方式**：只开邀请码注册。管理员登录网页端，点侧栏「成员」生成邀请码，把码发给朋友；对方在登录页点「有邀请码？注册新账号」自助开通。设置 `ALLOW_REGISTER=0` 可整体关闭注册。
- **套餐额度**：免费版 5 台主机 / 2 台设备；Pro 版 50 台主机 / 5 台设备。额度在服务端强制校验，超限会直接拒绝新建主机或新设备登录。
- **成员管理**：管理员可在「成员」面板升级/降级套餐、停用/恢复账号、查看每人主机与设备用量、生成/复制/作废邀请码。停用账号会立即踢掉该用户所有会话。
- **收费**：当前用邀请码/激活码控制开通，不接在线支付；确认收款后发码即可。续费可在成员面板改套餐或设置到期时间。

相关接口：`POST /api/register`（邀请码注册并返回令牌）、`GET/POST /api/invites`、`DELETE /api/invites/:code`、`PATCH /api/users/:id`、`POST /api/users/:id/password`，均需管理员权限（注册除外）。

> 对外公开运营前请自行完成 ICP 备案、隐私政策/服务条款和支付合规；仅给朋友小范围使用时可以先用邀请码内测。

### 一定要配 HTTPS

浏览器只在安全上下文里开放剪贴板、PWA 安装等能力，公网使用也必须加密。Caddy 最省事：

```caddyfile
ssh.example.com {
    reverse_proxy 127.0.0.1:8022
}
```

Nginx：

```nginx
server {
    listen 443 ssl;
    server_name ssh.example.com;
    ssl_certificate     /etc/letsencrypt/live/ssh.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/ssh.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8022;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
    }
}
```

WebSocket 必须透传，否则实时同步和终端都用不了。

## 使用

1. 首次打开 → 创建管理员账号（用户名 2–32 位，密码至少 8 位）。
2. 左下角 ＋ 新建主机：填地址、端口、用户名，选密码 / 私钥 / 服务端 ssh-agent 三种认证之一。
3. 或点「导入 ssh config」，把 `~/.ssh/config` 内容粘进去，自动解析 Host / HostName / User / Port。
4. 点主机名开终端；顶部 `SFTP` 开文件面板；底部四个入口分别是命令历史、传输记录、登录设备、设置。
5. 手机浏览器菜单里选「添加到主屏幕」，就是全屏 App。

### 关于 tmux

持久会话依赖**目标服务器**上装了 tmux：

```bash
# Debian / Ubuntu
sudo apt install tmux
```

没装也能连，会自动退回普通 shell，只是断了之后不能接管。主机编辑里可以关掉「持久会话」开关。

同一台主机的 tmux 会话名是 `wssh-<用户ID>-<主机ID>`，多个设备同时打开会共享同一个画面，尺寸跟随当前设备。

## 客户端同步接口

Windows / 安卓客户端不依赖浏览器 Cookie，用长期令牌访问。令牌可在网页后台“设备”面板里随时踢下线。

```http
POST /api/token
{"username":"admin","password":"***","deviceId":"win-01","deviceName":"desktop"}
→ {"ok":true,"token":"...","user":{"id":1,"username":"admin"}}

GET /api/sync
Authorization: Bearer <token>
→ {"updatedAt":"2026-...","blob":"{\"v\":1,\"hosts\":[...],...}"}

PUT /api/sync
Authorization: Bearer <token>
{"blob":"...","baseUpdatedAt":"2026-..."}
→ {"ok":true,"updatedAt":"..."}
→ 409 表示其他设备先写入，响应里带服务端最新 blob，客户端合并后再提交
```

`blob` 是客户端的一整包快照：主机与密钥、命令历史、常用命令、传输记录。服务端用 AES-256-GCM 加密后落库，只在认证通过后原样返回；合并冲突按每条记录的 `updatedAt` 取新，删除的主机会保留 90 天墓碑，避免旧设备把它同步回来。

客户端侧只需要在「设置 → 登录同步账号」里填服务地址、用户名、密码，之后改动会自动推送，启动时自动拉取。

## 安全设计

| 项目 | 做法 |
| --- | --- |
| 登录 | scrypt 加盐哈希，HttpOnly + SameSite=Lax Cookie，30 天有效 |
| 凭据 | 密码 / 私钥 / 口令用 AES-256-GCM 加密后入库，主密钥独立文件（0600） |
| 主机指纹 | 首次连接记录 SHA256 指纹（TOFU），之后不一致直接拒绝，可在主机设置里手动重置 |
| CSRF | 写操作校验 Origin，跨站请求一律 403 |
| 会话内容 | 只在内存与浏览器之间流转，不落盘；命令历史仅记录 Enter 提交的那一行 |
| 传输 | 文件流式转发，不经过临时文件；单文件上限默认 4GB |

注意：命令历史会把终端里按回车提交的整行记下来，如果在终端里直接输密码会被记录。建议用密钥登录，或在设置里定期清空历史。

公网暴露时建议再加一层：只允许自己的 IP、套 VPN、或加反向代理的 Basic Auth。

## 目录结构

```
webssh/
├── src/
│   ├── server.js       HTTP 路由 + WebSocket 终端 + 同步广播
│   ├── sshmanager.js   SSH 连接池、tmux 会话、主机指纹校验、错误汉化
│   ├── db.js           SQLite 表结构与访问封装
│   └── crypto.js       主密钥、AES-256-GCM、scrypt
├── public/
│   ├── index.html      单页界面
│   ├── app.js          前端逻辑（终端、SFTP、抽屉、同步）
│   ├── app.css
│   ├── manifest.json / sw.js / icon-*.png
│   └── vendor/         xterm.js 及插件（本地托管，不依赖 CDN）
├── data/              运行时生成：webssh.db、master.key
├── scripts/           install.sh 一键部署、backup.sh 备份
├── deploy/            systemd 单元文件
├── Dockerfile
└── docker-compose.yml
```

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8022` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址，只给本机反代用可设 `127.0.0.1` |
| `WEBSSH_DATA` | `./data` | 数据目录 |
| `WEBSSH_MASTER_KEY` | 自动生成 | 64 位十六进制主密钥；固定它便于多实例共享/迁移 |
| `MAX_UPLOAD` | `4294967296` | 单文件上传上限（字节） |
| `ALLOW_REGISTER` | `1` | 是否开放邀请码注册，设为 `0` 关闭 |

## 账号补充

除邀请码自助注册外，管理员仍可通过 `POST /api/users` 直接建号；两种方式创建的账号都按 `user_id` 隔离数据。

## 常见问题

**连不上，提示「主机密钥与已记录的指纹不一致」**
服务器重装或换过 host key。确认是本人的机器后，在主机编辑里点「重置指纹」再连。

**文件面板报「没有开启 SFTP 子系统」**
目标机 sshd 配置里缺 `Subsystem sftp /usr/lib/openssh/sftp-server`，改完 `systemctl reload sshd`。

**断线后终端要重新点一下**
WebSocket 断开会自动重连并重新接入 tmux；如果超过 15 秒没恢复，点终端里的「重新连接」。

**备份/迁移**
停服务后拷走整个 `data/` 目录即可。也可以在设置里导出主机 JSON（可选是否包含明文凭据）再导入新实例。

**忘记密码**
目前没有找回入口，直接改库：停服务，删除 `data/webssh.db` 里的 `users` 表记录会触发重新初始化（会一起清掉数据，请先备份）。

## 已知边界

- 不支持端口转发、SOCKS、跳板机链式连接。
- 不支持多人同时观看同一终端（tmux 共享是「同一画面同一个输入」，不是只读围观）。
- 凭据只保存在服务端，浏览器端不缓存密码/私钥。
- 单机 SQLite，适合个人和小团队；上百人规模建议换 PostgreSQL 并做会话隔离改造。

## License

MIT
