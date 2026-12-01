#!/usr/bin/env bash
# ==========================================
# Catppuccin Mocha for GNOME Terminal
#
# 把默认 profile（或指定 profile）的配色改为 Catppuccin Mocha。
# 用法:
#   ./gnome-terminal-catppuccin.sh              # 修改默认 profile
#   ./gnome-terminal-catppuccin.sh <profile-uuid>
#   ./gnome-terminal-catppuccin.sh --list       # 列出所有 profile
# ==========================================
set -euo pipefail

if ! command -v gsettings >/dev/null 2>&1; then
    echo "错误: 未找到 gsettings（这不是 GNOME 桌面？）" >&2
    exit 1
fi

SCHEMA="org.gnome.Terminal.Legacy.Profile"
BASE="/org/gnome/terminal/legacy/profiles:/"

list_profiles() {
    local ids
    ids=$(gsettings get org.gnome.Terminal.ProfilesList list | tr -d "[]' " | tr ',' '\n')
    for id in $ids; do
        [ -z "$id" ] && continue
        local name
        name=$(gsettings get "${SCHEMA}:${BASE}${id}/" visible-name 2>/dev/null || echo "?")
        echo "  $id  ->  $name"
    done
}

if [ "${1:-}" = "--list" ]; then
    echo "可用的 GNOME Terminal profiles:"
    list_profiles
    exit 0
fi

if [ -n "${1:-}" ]; then
    UUID="$1"
else
    UUID=$(gsettings get org.gnome.Terminal.ProfilesList default | tr -d "'")
fi

if [ -z "$UUID" ]; then
    echo "错误: 无法确定 profile UUID，请先打开一次 GNOME Terminal" >&2
    exit 1
fi

SCHEMA_PATH="${SCHEMA}:${BASE}${UUID}/"
echo "==> 正在修改 profile: $UUID"

PALETTE="['#45475a', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#bac2de', '#585b70', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#a6adc8']"

gsettings set "$SCHEMA_PATH" use-theme-colors false
gsettings set "$SCHEMA_PATH" use-transparent-background true
gsettings set "$SCHEMA_PATH" background-transparency-percent 5
gsettings set "$SCHEMA_PATH" background-color "'#1e1e2e'"
gsettings set "$SCHEMA_PATH" foreground-color "'#cdd6f4'"
gsettings set "$SCHEMA_PATH" bold-color-same-as-fg true
gsettings set "$SCHEMA_PATH" cursor-colors-set true
gsettings set "$SCHEMA_PATH" cursor-background-color "'#f5e0dc'"
gsettings set "$SCHEMA_PATH" cursor-foreground-color "'#1e1e2e'"
gsettings set "$SCHEMA_PATH" highlight-colors-set true
gsettings set "$SCHEMA_PATH" highlight-background-color "'#585b70'"
gsettings set "$SCHEMA_PATH" highlight-foreground-color "'#cdd6f4'"
gsettings set "$SCHEMA_PATH" palette "$PALETTE"

echo "==> 完成。已打开的新标签页将使用 Catppuccin Mocha 配色。"
