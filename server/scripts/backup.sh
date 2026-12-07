#!/usr/bin/env bash
# 备份云枢 SSH 数据（SQLite 数据库 + 凭据主密钥）
set -euo pipefail
DATA_DIR="${1:-${WEBSSH_DATA:-/opt/yunshu-ssh/data}}"
OUT="${2:-./yunshu-ssh-backup-$(date +%Y%m%d-%H%M%S).tar.gz}"

[[ -f "$DATA_DIR/webssh.db" ]] || { echo "找不到 $DATA_DIR/webssh.db"; exit 1; }

# 有 sqlite3 就先 checkpoint，确保 WAL 内容合并进主库
if command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$DATA_DIR/webssh.db" "PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null || true
fi

FILES=(webssh.db)
[[ -f "$DATA_DIR/master.key" ]] && FILES+=(master.key)

tar czf "$OUT" -C "$DATA_DIR" "${FILES[@]}"
chmod 600 "$OUT"
echo "已备份到 $OUT"
echo "恢复：停服务 → 解压覆盖 data 目录 → 启动服务"
