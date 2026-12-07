#!/usr/bin/env bash
# 把安卓发布签名写入 GitHub Actions Secrets（需要管理员权限的 gh 登录）
set -euo pipefail
REPO="${1:-planessr/yunshu-ssh}"
KS="clients/android/keys/yunshu-release.jks"
PROPS="clients/android/keys/signing.properties"

[ -f "$KS" ] || { echo "找不到 $KS"; exit 1; }
[ -f "$PROPS" ] || { echo "找不到 $PROPS"; exit 1; }

store_pass=$(grep '^storePassword=' "$PROPS" | cut -d= -f2-)
key_pass=$(grep '^keyPassword=' "$PROPS" | cut -d= -f2-)

gh secret set YUNSHU_KEYSTORE_BASE64 -R "$REPO" --body "$(base64 -w0 "$KS")"
gh secret set YUNSHU_KEYSTORE_PASSWORD -R "$REPO" --body "$store_pass"
gh secret set YUNSHU_KEY_PASSWORD -R "$REPO" --body "$key_pass"
echo "已写入 $REPO 的三个签名 Secret"
