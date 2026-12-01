#!/usr/bin/env bash
# ==========================================
# 安装 JetBrainsMono Nerd Font
# Starship / eza / bat 的图标需要 Nerd Font 才能正常显示
# ==========================================
set -euo pipefail

FONT_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/fonts"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

URL="https://github.com/ryanoasis/nerd-fonts/releases/latest/download/JetBrainsMono.zip"

echo "==> 下载 JetBrainsMono Nerd Font ..."
if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 -o "$TMP_DIR/JetBrainsMono.zip" "$URL"
elif command -v wget >/dev/null 2>&1; then
    wget -O "$TMP_DIR/JetBrainsMono.zip" "$URL"
else
    echo "错误: 需要 curl 或 wget" >&2
    exit 1
fi

echo "==> 解压到 $FONT_DIR ..."
mkdir -p "$FONT_DIR"

if command -v unzip >/dev/null 2>&1; then
    unzip -o -q "$TMP_DIR/JetBrainsMono.zip" -d "$FONT_DIR"
elif command -v bsdtar >/dev/null 2>&1; then
    bsdtar -xf "$TMP_DIR/JetBrainsMono.zip" -C "$FONT_DIR"
else
    echo "错误: 需要 unzip 或 bsdtar" >&2
    exit 1
fi

if command -v fc-cache >/dev/null 2>&1; then
    echo "==> 刷新字体缓存 ..."
    fc-cache -f "$FONT_DIR" >/dev/null
    echo "==> 完成。可用字体: $(fc-list | grep -c 'JetBrainsMono Nerd Font') 个"
else
    echo "警告: 未找到 fc-cache，请手动刷新字体缓存" >&2
fi
