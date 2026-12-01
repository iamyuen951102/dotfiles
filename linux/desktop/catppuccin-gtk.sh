#!/usr/bin/env bash
# ==========================================
# 安装 Catppuccin Mocha GTK 主题（可选）
#
# 从 catppuccin/gtk 最新 release 下载标准版主题，安装到
# ~/.local/share/themes，并在 GNOME 下切换 gtk-theme。
# ==========================================
set -euo pipefail

FLAVOR="${1:-mocha}"
ACCENT="${2:-mauve}"
THEME_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/themes"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "==> 查询 catppuccin/gtk 最新 release ..."
API="https://api.github.com/repos/catppuccin/gtk/releases/latest"

if ! command -v curl >/dev/null 2>&1; then
    echo "错误: 需要 curl" >&2
    exit 1
fi

ASSET_URL="$(curl -fsSL "$API" \
    | grep -o '"browser_download_url": *"[^"]*"' \
    | sed 's/.*"\(https[^"]*\)"/\1/' \
    | grep -i "catppuccin-${FLAVOR}-${ACCENT}-standard+default\.zip$" \
    | head -1)"

if [ -z "$ASSET_URL" ]; then
    echo "错误: 未能自动确定下载地址（release 资产命名可能已变化）。" >&2
    echo "      请手动下载: https://github.com/catppuccin/gtk/releases" >&2
    echo "      解压后把 themes/ 下的目录复制到 $THEME_DIR" >&2
    exit 1
fi

echo "==> 下载: $ASSET_URL"
curl -fL --retry 3 -o "$TMP_DIR/theme.zip" "$ASSET_URL"

echo "==> 解压 ..."
if command -v unzip >/dev/null 2>&1; then
    unzip -o -q "$TMP_DIR/theme.zip" -d "$TMP_DIR/extracted"
elif command -v bsdtar >/dev/null 2>&1; then
    mkdir -p "$TMP_DIR/extracted"
    bsdtar -xf "$TMP_DIR/theme.zip" -C "$TMP_DIR/extracted"
else
    echo "错误: 需要 unzip 或 bsdtar" >&2
    exit 1
fi

mkdir -p "$THEME_DIR"
if [ -d "$TMP_DIR/extracted/themes" ]; then
    cp -a "$TMP_DIR/extracted/themes/." "$THEME_DIR/"
elif [ -d "$TMP_DIR/extracted" ]; then
    cp -a "$TMP_DIR/extracted/." "$THEME_DIR/"
fi

# 找出真正的主题目录名（例如 Catppuccin-Mocha-Standard-Mauve-Dark）
THEME_NAME="$(find "$THEME_DIR" -maxdepth 1 -type d -name "Catppuccin-*" -printf '%f\n' 2>/dev/null | head -1)"
[ -z "$THEME_NAME" ] && THEME_NAME="$(ls -1 "$THEME_DIR" | grep -i '^Catppuccin' | head -1)"

echo "==> 主题已安装到 $THEME_DIR"
if [ -n "${THEME_NAME:-}" ]; then
    echo "    主题目录: $THEME_NAME"
    if command -v gsettings >/dev/null 2>&1; then
        gsettings set org.gnome.desktop.interface gtk-theme "$THEME_NAME" 2>/dev/null \
            && echo "==> 已切换 GNOME gtk-theme -> $THEME_NAME" \
            || echo "警告: 无法设置 gtk-theme（非 GNOME 桌面？）"
    fi
else
    echo "警告: 未能识别主题目录名，请手动在系统设置中选择主题" >&2
fi

echo "==> 提示: GTK4 应用可能还需复制主题到 ~/.config/gtk-4.0"
