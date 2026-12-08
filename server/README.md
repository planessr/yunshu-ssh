# 云枢 SSH 同步服务

> 本目录只是同步与账号管理后端，**不提供网页终端、SSH 中转或 SFTP**。Windows / 安卓客户端见 `../clients`，SSH 连接由设备直接发起。

服务端负责两件事：

1. 给客户端同步主机、快捷指令、设置等整包快照；
2. 给管理员提供网页后台，管理用户、设备、套餐和兑换码。

普通用户不登录网页后台，只在自己的客户端里使用同步账号。

## 3 分钟部署

### 一键脚本（Debian / Ubuntu，root）

```bash
curl -fsSL https://github.com/planessr/yunshu-ssh/releases/latest/download/install.sh -o install.sh
sudo bash install.sh
```

脚本会安装 Node 22、创建系统用户，把服务装进 `/opt/yunshu-ssh` 并用 systemd 托管，结束后打印后台地址。

也可以直接指定动作：

```bash
sudo bash scripts/install.sh install
sudo bash scripts/install.sh update     # 拉取最新代码，保留 data
sudo bash scripts/install.sh restart
sudo bash scripts/install.sh status
sudo bash scripts/install.sh uninstall  # 卸载前自动备份 data
```

改端口：`sudo PORT=8080 bash scripts/install.sh install`。

### Docker

```bash
cd server
docker compose up -d
```

### 直接运行 Node

需要 Node.js ≥ 22.5（使用内置 `node:sqlite`）。

```bash
cd server
npm ci --omit=dev
PORT=8022 node src/server.js
```

打开 `http://服务器IP:8022`，首次访问会要求创建管理员账号。数据在 `data/` 下：

- `webssh.db`：账号、套餐、兑换码、设备、同步快照；
- `master.key`：同步快照的加密主密钥（0600）。

**两个文件必须一起备份**，只拷数据库没有主密钥解不开同步内容。

生产环境建议用 systemd 托管，示例见 `deploy/webssh.service`。

## 管理员后台

管理员打开根地址即可登录，侧栏分四块：

- **概览**：用户数、付费用户、可用兑换码、近 7 天到期用户；
- **用户**：搜索、新建、停用/启用、重置密码、调整套餐、踢掉设备；
- **套餐**：新建/编辑套餐（名称、天数、主机额度、设备额度、价格展示、排序、上下架）；
- **兑换码**：按套餐批量生成，设置天数、可用次数、有效期和备注；可搜索、复制、作废。

用户详情分五个页签：

- 概览：账号、套餐、到期时间、用量、注册时间；
- 设备：设备名、平台、IP、最后在线，可单个踢下线；
- 主机：只展示名称、地址、端口、用户名、认证方式等元数据，**不展示密码和私钥**；
- 快捷指令：只读展示指令包和命令；
- 兑换记录：该用户的历史兑换。

主机和快捷指令来自用户客户端上传的同步快照，后台只读，不能编辑。

## 账号、套餐与兑换码

### 注册

默认只开邀请码注册。管理员在后台生成邀请码，用户在客户端登录弹窗里填邀请码注册。

`ALLOW_REGISTER=0` 可关闭邀请码注册。管理员也可以在后台直接新建账号。

### 套餐规则

内置两个套餐：

| 套餐 | 主机 | 设备 | 默认天数 |
| --- | --- | --- | --- |
| Free 免费版 | 5 | 2 | 长期 |
| Pro 专业版 | 50 | 5 | 30 |

管理员可以在后台新增套餐（例如 Team），并给套餐设置价格展示。**当前只支持兑换码开通，不接在线支付、订单和退款。**

兑换规则：

- 同套餐续期、升级：在原到期时间上累加天数；已过期则从当前时间算；
- 降级：暂不允许，接口会拒绝额度更低的套餐；
- 套餐到期后自动回 Free 额度，但账号不锁定、仍可登录；
- 主机额度在同步接口校验：存量超限允许继续同步或减少，但不能继续增长；
- 设备额度在登录换令牌时校验，超限会拒绝新设备。

### 兑换码

兑换码与注册邀请码是两套独立数据：

- 注册邀请码：只在注册时使用；
- 套餐兑换码：登录后在客户端「我的 → 套餐商城 → 使用兑换码」兑换。

兑换码支持设置可用次数、有效期，可单独作废；每次兑换都会写入兑换记录。

## 客户端同步接口

客户端用长期令牌访问，不依赖浏览器 Cookie。

```http
POST /api/token
{"username":"user","password":"***","deviceId":"win-01","deviceName":"desktop"}
→ {"ok":true,"token":"...","user":{...}}

GET /api/sync
Authorization: Bearer <token>
→ {"updatedAt":"2026-...","blob":"{\"v\":1,\"hosts\":[...],...}"}

PUT /api/sync
Authorization: Bearer <token>
{"blob":"...","baseUpdatedAt":"2026-..."}
→ {"ok":true,"updatedAt":"..."}
→ 409 表示其他设备先写入，响应里带服务端最新 blob
```

同步快照包含主机与凭据、快捷指令、设置等。服务端用 AES-256-GCM 加密后落库，仅在认证通过后原样返回。

其他客户端接口：

- `GET /api/me`：当前账号、套餐、额度；
- `GET /api/plans`：可兑换套餐列表；
- `POST /api/redeem`：兑换套餐；
- `GET /api/redeem/logs`：我的兑换记录；
- `GET /api/account/devices`、`DELETE /api/account/devices/:id`：设备管理；
- `POST /api/password`：修改密码；
- `GET/PUT /api/prefs`：客户端偏好同步；
- `POST /api/account/delete`：注销账号。

## 安全设计

| 项目 | 做法 |
| --- | --- |
| 登录 | scrypt 加盐哈希，HttpOnly + SameSite=Lax Cookie（后台）或 Bearer 令牌（客户端） |
| 凭据 | 同步快照整体 AES-256-GCM 加密，主密钥独立文件（0600） |
| 后台可见性 | 主机只返回地址、端口、用户名、认证方式等元数据，不返回密码/私钥 |
| CSRF | 写操作校验 Origin，跨站请求拒绝 |
| SSH 流量 | 不经过服务端；服务端不建立任何 SSH 连接 |

公网使用务必配 HTTPS，否则令牌和同步内容会在链路上暴露。

Caddy 示例：

```caddyfile
ssh.example.com {
    reverse_proxy 127.0.0.1:8022
}
```

Nginx 示例：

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

需要透传 WebSocket：客户端靠它接收设备在线状态和套餐变更事件。

## 目录结构

```
server/
├── src/
│   ├── server.js       HTTP 路由、同步、套餐/兑换、管理接口、WebSocket 事件
│   ├── db.js           SQLite 表结构与迁移
│   └── crypto.js       主密钥、AES-256-GCM、scrypt
├── public/
│   ├── admin.html      管理员后台
│   ├── admin.css
│   ├── admin.js
│   ├── sw.js           旧版 PWA 缓存清理
│   └── manifest.json
├── data/               运行时生成：webssh.db、master.key
├── scripts/            install.sh 一键部署、backup.sh 备份
├── deploy/             systemd 单元文件
├── Dockerfile
└── docker-compose.yml
```

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8022` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址，只给本机反代用可设 `127.0.0.1` |
| `WEBSSH_DATA` | `./data` | 数据目录 |
| `WEBSSH_MASTER_KEY` | 自动生成 | 64 位十六进制主密钥；固定它便于迁移 |
| `ALLOW_REGISTER` | `1` | 是否开放邀请码注册，设为 `0` 关闭 |

## 常见问题

**客户端提示「当前套餐最多保存 X 台主机」**
套餐额度到了。删掉旧主机、让管理员调高额度，或兑换更高套餐。降级套餐时已有存量不会被删，只是不能再增加。

**管理员看不到用户密码/私钥**
这是有意设计：后台只展示主机元数据。需要排查连接问题，请让用户在客户端里查看。

**忘记管理员密码**
目前没有网页找回入口。停服务后直接改库风险较高，建议先备份 `data/`，再用管理员重置接口或数据库工具处理。

**备份/迁移**
停服务后拷走整个 `data/` 目录即可，`webssh.db` 和 `master.key` 必须成对保留。

## 已知边界

- 只支持单机 SQLite，适合个人和小团队；上百人建议换 PostgreSQL。
- 不提供网页终端、SSH 跳板、端口转发和文件中转。
- 套餐只走兑换码，不接支付渠道。
- 主机/快捷指令后台只读，修改请回客户端。

## License

MIT
