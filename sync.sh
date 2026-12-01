#!/usr/bin/env bash
# ==============================================================================
#  把当前 Linux 机器的配置同步回本仓库（日常备份）
#
#  用法:
#    ./sync.sh              # 同步并提交
#    ./sync.sh --push       # 同步、提交并推送
#    ./sync.sh -m "message" # 自定义提交信息
# ==============================================================================
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
STAMP="$(date +%Y%m%d-%H%M%S)"

PUSH=0
MSG=""

while [ $# -gt 0 ]; do
    case "$1" in
        --push) PUSH=1 ;;
        -m)     MSG="$2"; shift ;;
        -h|--help) cat <<'EOF'

 把当前 Linux 机器的配置同步回 dotfiles 仓库

 用法:
   ./sync.sh                # 同步并提交
   ./sync.sh --push         # 同步、提交并推送
   ./sync.sh -m "message"   # 自定义提交信息
EOF
                   exit 0 ;;
        *) echo "未知参数: $1" >&2; exit 1 ;;
    esac
    shift
done

if [ -t 1 ]; then
    C_RESET=$'\033[0m'; C_CYAN=$'\033[36m'; C_GREEN=$'\033[32m'; C_YELLOW=$'\033[33m'; C_GRAY=$'\033[90m'
else
    C_RESET=''; C_CYAN=''; C_GREEN=''; C_YELLOW=''; C_GRAY=''
fi

title() { printf '\n%s==> %s%s\n' "$C_CYAN" "$*" "$C_RESET"; }
ok()    { printf '    %s[OK]%s   %s\n' "$C_GREEN" "$C_RESET" "$*"; }
warn()  { printf '    %s[!!]%s   %s\n' "$C_YELLOW" "$C_RESET" "$*"; }

PI="${HOME}/.pi/agent"
NU="${HOME}/.config/nushell"
CFG="${HOME}/.config"

copy_file() {
    local src="$1" dst_dir="$2"
    [ -f "$src" ] || { warn "跳过（不存在）: $src"; return 0; }
    mkdir -p "$dst_dir"
    cp -f "$src" "$dst_dir/"
    ok "$src"
}

copy_tree() {
    local src="$1" dst="$2"
    [ -d "$src" ] || { warn "跳过（不存在）: $src"; return 0; }
    mkdir -p "$dst"
    if command -v rsync >/dev/null 2>&1; then
        rsync -a \
            --exclude 'node_modules' --exclude '.venv' --exclude '__pycache__' \
            --exclude '*.pyc' --exclude 'sessions' --exclude 'web-search-cache' \
            --exclude 'mcp-cache.json' --exclude 'models-store.json' \
            --exclude 'auth.json' --exclude 'mcp-auth.json' \
            --exclude 'bin' --exclude 'npm' --exclude 'git' --exclude 'pi-web-access' \
            "${src}/" "${dst}/"
    else
        cp -a "${src}/." "$dst/"
        find "$dst" -type d \( -name node_modules -o -name .venv -o -name __pycache__ \
            -o -name sessions -o -name web-search-cache -o -name bin -o -name npm -o -name git \) \
            -prune -exec rm -rf {} + 2>/dev/null || true
        rm -f "${dst}/auth.json" "${dst}/mcp-auth.json" \
              "${dst}/mcp-cache.json" "${dst}/models-store.json" 2>/dev/null || true
    fi
    ok "$src"
}

title "同步配置到 $REPO_ROOT"

copy_file "${PI}/AGENTS.md"        "${REPO_ROOT}/shared/pi"
copy_file "${PI}/settings.json"    "${REPO_ROOT}/shared/pi"
copy_file "${PI}/mcp.json"         "${REPO_ROOT}/shared/pi"
copy_file "${PI}/mcp-adapter.json" "${REPO_ROOT}/shared/pi"
copy_tree "${PI}/agents"           "${REPO_ROOT}/shared/pi/agents"
copy_tree "${PI}/extensions"       "${REPO_ROOT}/shared/pi/extensions"
copy_tree "${PI}/skills"           "${REPO_ROOT}/shared/pi/skills"

copy_file "${NU}/config.nu" "${REPO_ROOT}/linux/nushell"
copy_file "${NU}/env.nu"    "${REPO_ROOT}/linux/nushell"

copy_file "${CFG}/starship.toml"          "${REPO_ROOT}/shared"
copy_file "${CFG}/fastfetch/config.jsonc" "${REPO_ROOT}/shared/fastfetch"

# 终端配置（只同步已存在的，避免覆盖仓库里的模板）
[ -f "${CFG}/kitty/kitty.conf" ]        && copy_file "${CFG}/kitty/kitty.conf"        "${REPO_ROOT}/linux/terminal"
[ -f "${CFG}/wezterm/wezterm.lua" ]     && copy_file "${CFG}/wezterm/wezterm.lua"     "${REPO_ROOT}/linux/terminal"
[ -f "${CFG}/alacritty/alacritty.toml" ] && copy_file "${CFG}/alacritty/alacritty.toml" "${REPO_ROOT}/linux/terminal"
[ -f "${CFG}/foot/foot.ini" ]           && copy_file "${CFG}/foot/foot.ini"           "${REPO_ROOT}/linux/terminal"
true

title '提交'
cd "$REPO_ROOT"

# 安全网：绝不提交凭据
git rm -r -q --cached --ignore-unmatch 'shared/pi/auth.json' 'shared/pi/mcp-auth.json' 2>/dev/null || true

git add -A

if git diff --cached --quiet; then
    echo '    没有变化，无需提交'
else
    [ -n "$MSG" ] || MSG="chore: sync linux dotfiles ${STAMP}"
    git commit -q -m "$MSG"
    ok "已提交: $MSG"
fi

if [ "$PUSH" = 1 ]; then
    git push
    ok '已推送到 origin'
else
    echo '    提示: 运行 ./sync.sh --push 推送到 GitHub'
fi
