#!/usr/bin/env bash
# 云枢 SSH 一键安装（Debian / Ubuntu，需 root）
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/yunshu-ssh}"
PORT="${PORT:-8022}"
SERVICE="yunshu-ssh"

msg() { printf "\033[32m==>\033[0m %s\n" "$*"; }
warn() { printf "\033[33m[!]\033[0m %s\n" "$*"; }
die() { printf "\033[31m[x]\033[0m %s\n" "$*"; exit 1; }

[[ $EUID -eq 0 ]] || die "请用 root 运行：sudo bash scripts/install.sh"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ -f "$SRC_DIR/src/server.js" ]] || die "找不到源码，请在 webssh 目录内执行"

msg "检查 Node.js"
NEED_NODE=22.5.0
have_node() {
  command -v node >/dev/null 2>&1 || return 1
  node -e "const v=process.versions.node.split('.').map(Number);process.exit((v[0]<22||(v[0]==22&&(v[1]<5)))?1:0)" 2>/dev/null
}
if have_node; then
  msg "已安装 Node $(node -v)"
else
  warn "未检测到 Node 22.5+，开始安装 NodeSource 22.x"
  apt-get update -y
  apt-get install -y curl ca-certificates
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
  have_node || die "Node 安装失败，请手动装 Node 22.5+ 后重试"
fi

if ! command -v tmux >/dev/null 2>&1; then
  msg "安装 tmux（用于会话持久化）"
  apt-get install -y tmux || warn "tmux 安装失败，可稍后手动安装"
fi

msg "创建系统用户"
id -u yunshu >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin yunshu

msg "部署到 $APP_DIR"
mkdir -p "$APP_DIR"
if [[ "$SRC_DIR" != "$APP_DIR" ]]; then
  command -v rsync >/dev/null 2>&1 || apt-get install -y rsync
  rsync -a --delete --exclude node_modules --exclude data --exclude .git "$SRC_DIR"/ "$APP_DIR"/
fi
cd "$APP_DIR"
if [[ ! -f package-lock.json ]]; then npm install --omit=dev; else npm ci --omit=dev; fi
mkdir -p "$APP_DIR/data"
chown -R yunshu:yunshu "$APP_DIR"

msg "写入 systemd 服务"
cat > "/etc/systemd/system/${SERVICE}.service" <<UNIT
[Unit]
Description=Yunshu SSH - multi-device web terminal
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=yunshu
Group=yunshu
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=PORT=${PORT}
Environment=WEBSSH_DATA=${APP_DIR}/data
ExecStart=$(command -v node) ${APP_DIR}/src/server.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${APP_DIR}/data

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now "$SERVICE" >/dev/null
sleep 1

IP=$(hostname -I 2>/dev/null | awk '{print $1}')
msg "部署完成"
echo "  地址： http://${IP:-服务器IP}:${PORT}"
echo "  数据： ${APP_DIR}/data （webssh.db + master.key，记得一起备份）"
echo "  日志： journalctl -u ${SERVICE} -f"
echo ""
warn "公网使用请务必配置 HTTPS 反向代理（Caddy: reverse_proxy 127.0.0.1:${PORT}）"
