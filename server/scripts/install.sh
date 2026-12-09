#!/usr/bin/env bash
# 云枢 SSH 服务端一键管理脚本（Debian / Ubuntu）
# 用法：sudo bash install.sh [install|update|uninstall|restart|status|menu]
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/yunshu-ssh}"
PORT="${PORT:-8022}"
SERVICE="yunshu-ssh"
REPO="planessr/yunshu-ssh"
BRANCH="main"
RELEASE_TAG="${RELEASE_TAG:-v1.1.0}"

msg()  { printf "\033[32m==>\033[0m %s\n" "$*" >&2; }
warn() { printf "\033[33m[!]\033[0m %s\n" "$*" >&2; }
die()  { printf "\033[31m[x]\033[0m %s\n" "$*" >&2; exit 1; }

# 非 root 自动提权
if [[ $EUID -ne 0 ]]; then
  if command -v sudo >/dev/null 2>&1 && [[ -t 0 ]]; then
    exec sudo -E bash "$0" "$@"
  fi
  die "请用 root 运行：sudo bash scripts/install.sh"
fi

need_cmd() { command -v "$1" >/dev/null 2>&1; }
have_node() {
  need_cmd node || return 1
  node -e "const v=process.versions.node.split('.').map(Number);process.exit((v[0]<22||(v[0]==22&&(v[1]<5)))?1:0)" 2>/dev/null
}

ensure_base() {
  export DEBIAN_FRONTEND=noninteractive
  need_cmd curl || { apt-get update -y; apt-get install -y curl ca-certificates; }
  if ! have_node; then
    warn "未检测到 Node 22.5+，开始安装 NodeSource 22.x"
    apt-get update -y
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
    have_node || die "Node 安装失败，请手动装 Node 22.5+ 后重试"
  fi
  if ! need_cmd rsync || ! need_cmd git; then
    apt-get update -y
    apt-get install -y rsync git
  fi
  id -u yunshu >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin yunshu
}

write_unit() {
  cat > "/etc/systemd/system/${SERVICE}.service" <<UNIT
[Unit]
Description=Yunshu SSH - multi-user sync server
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
  systemctl enable "$SERVICE" >/dev/null 2>&1 || true
}

install_deps() {
  cd "$APP_DIR"
  if [[ -f package-lock.json ]]; then npm ci --omit=dev; else npm install --omit=dev; fi
}

sync_files() {
  local src="$1"
  [[ -f "$src/src/server.js" ]] || die "找不到服务端源码：$src"
  mkdir -p "$APP_DIR"
  rsync -a --delete --exclude node_modules --exclude data --exclude .git "$src"/ "$APP_DIR"/
  mkdir -p "$APP_DIR/data"
  chown -R yunshu:yunshu "$APP_DIR"
}

stamp_version() {
  local src="$1" sha="" current=""
  if [[ -f "$APP_DIR/public/version.json" ]]; then
    current="$(sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{7\}\)".*/\1/p' "$APP_DIR/public/version.json" 2>/dev/null | head -1)"
  fi
  sha="$(curl -fsSL --max-time 8 "https://github.com/${REPO}/releases/download/${RELEASE_TAG}/update.json" 2>/dev/null \
    | grep -o '"commit"[[:space:]]*:[[:space:]]*"[0-9a-f]\{7\}"' | head -1 | grep -o '[0-9a-f]\{7\}' || true)"
  if [[ -z "$sha" && -n "$current" && "$current" != "dev" ]]; then
    sha="$current"
  fi
  if [[ -z "$sha" ]] && command -v git >/dev/null 2>&1 && git -C "$src" rev-parse --short=7 HEAD >/dev/null 2>&1; then
    sha="$(git -C "$src" rev-parse --short=7 HEAD 2>/dev/null || true)"
  fi
  if [[ -z "$sha" ]] && command -v git >/dev/null 2>&1; then
    sha="$(git ls-remote "https://github.com/${REPO}.git" "refs/heads/${BRANCH}" 2>/dev/null | awk '{print substr($1,1,7)}' | head -1)"
  fi
  if [[ -z "$sha" ]]; then
    sha="$(curl -fsSL --max-time 8 "https://api.github.com/repos/${REPO}/commits/${BRANCH}" 2>/dev/null \
      | sed -n 's/^[[:space:]]*"sha"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' | head -1 | cut -c1-7)"
  fi
  if [[ -n "$sha" ]]; then
    printf '{"commit":"%s"}\n' "$sha" > "$APP_DIR/public/version.json"
    chown yunshu:yunshu "$APP_DIR/public/version.json" 2>/dev/null || true
  fi
}

resolve_source() {
  local src
  src="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  if [[ -f "$src/src/server.js" && "$src" != "$APP_DIR" ]]; then
    echo "$src"
  else
    download_latest
  fi
}

server_ip() {
  local ip url
  for url in https://api.ipify.org https://ifconfig.me/ip https://ipinfo.io/ip; do
    ip="$(curl -fsS --max-time 3 "$url" 2>/dev/null | tr -d '[:space:]' || true)"
    if [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
      printf '%s' "$ip"; return
    fi
  done
  ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  printf '%s' "${ip:-服务器IP}"
}

do_install() {
  ensure_base
  local src
  src="$(resolve_source)"
  msg "部署到 $APP_DIR"
  sync_files "$src"
  stamp_version "$src"
  install_deps
  write_unit
  systemctl restart "$SERVICE"
  sleep 1
  if systemctl is-active --quiet "$SERVICE"; then
    msg "安装完成，服务运行中"
  else
    warn "安装完成，但服务未运行，请查看：journalctl -u ${SERVICE} -n 30"
  fi
  echo "  后台访问：http://$(server_ip):${PORT}"
  echo "  首次打开创建管理员账号"
}

download_latest() {
  local tmp
  tmp="$(mktemp -d)"
  msg "从 GitHub 下载最新代码（${REPO}@${BRANCH}）"
  curl -fsSL "https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz" -o "$tmp/src.tar.gz" || die "下载失败，请检查网络或仓库地址"
  tar -xzf "$tmp/src.tar.gz" -C "$tmp"
  local dir
  dir="$(find "$tmp" -maxdepth 1 -type d -name 'yunshu-ssh-*' | head -1)"
  [[ -n "$dir" && -f "$dir/server/src/server.js" ]] || die "压缩包结构异常"
  echo "$dir/server"
}

do_update() {
  ensure_base
  [[ -d "$APP_DIR" ]] || die "还没有安装，请先执行安装"
  local src
  src="$(resolve_source)"
  msg "更新源：$src"
  msg "停止服务，避免备份时数据库仍在写入"
  systemctl stop "$SERVICE" 2>/dev/null || true
  msg "备份数据库"
  mkdir -p /var/backups
  if [[ -f "$APP_DIR/data/webssh.db" ]]; then
    tar --warning=no-file-changed -czf "/var/backups/yunshu-ssh-data-$(date +%F-%H%M%S).tar.gz" -C "$APP_DIR" data
    msg "已备份到 /var/backups/"
  fi
  msg "更新文件（保留 data）"
  sync_files "$src"
  stamp_version "$src"
  install_deps
  write_unit
  systemctl restart "$SERVICE"
  sleep 1
  show_status
  msg "更新完成，数据未改动"
  echo "  后台访问：http://$(server_ip):${PORT}"
}

do_restart() {
  [[ -d "$APP_DIR" ]] || die "还没有安装"
  systemctl restart "$SERVICE"
  sleep 1
  show_status
}

show_status() {
  if systemctl is-active --quiet "$SERVICE"; then
    msg "服务运行中"
  else
    warn "服务未运行"
  fi
  systemctl status "$SERVICE" --no-pager -l 2>/dev/null | sed -n '1,8p' || true
  local health
  health="$(curl -fsS --max-time 3 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null || true)"
  [[ -n "$health" ]] && echo "  health: $health" || warn "健康检查未通过（可能还在启动）"
}

do_uninstall() {
  [[ -d "$APP_DIR" ]] || die "没有找到安装目录 $APP_DIR"
  local keep="y"
  if [[ -t 0 ]]; then
    read -r -p "卸载前把 data 备份到 /var/backups？[Y/n] " keep
  fi
  systemctl stop "$SERVICE" 2>/dev/null || true
  systemctl disable "$SERVICE" 2>/dev/null || true
  rm -f "/etc/systemd/system/${SERVICE}.service"
  systemctl daemon-reload
  if [[ "$keep" != "n" && "$keep" != "N" && -d "$APP_DIR/data" ]]; then
    mkdir -p /var/backups
    local f="/var/backups/yunshu-ssh-data-$(date +%F-%H%M%S).tar.gz"
    tar -czf "$f" -C "$APP_DIR" data
    msg "数据已备份：$f"
  fi
  rm -rf "$APP_DIR"
  msg "已卸载服务与程序目录（系统用户 yunshu 保留）"
}

menu() {
  while true; do
    cat <<TXT

云枢 SSH 服务端管理
  1) 安装 / 重装
  2) 更新到最新版
  3) 卸载
  4) 重启服务
  5) 查看状态
  0) 退出
TXT
    read -r -p "请选择: " choice
    case "$choice" in
      1) do_install ;;
      2) do_update ;;
      3) do_uninstall ;;
      4) do_restart ;;
      5) show_status ;;
      0) exit 0 ;;
      *) warn "无效选项" ;;
    esac
  done
}

case "${1:-menu}" in
  install) do_install ;;
  update) do_update ;;
  restart) do_restart ;;
  status) show_status ;;
  uninstall) do_uninstall ;;
  menu) menu ;;
  *) echo "用法：sudo bash install.sh [install|update|uninstall|restart|status|menu]"; exit 1 ;;
esac
