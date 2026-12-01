#!/usr/bin/env bash
# ==============================================================================
#  dotfiles 引导安装 —— Linux
#
#  确保 Git 可用 → 克隆/更新私有仓库 → 调用 install.sh
#
#  用法:
#    ./bootstrap.sh                       # 完整部署
#    ./bootstrap.sh --dry-run             # 只看流程
#    ./bootstrap.sh --skip-deps           # 只部署配置
#    REPO_URL=https://<token>@github.com/iamyuen951102/dotfiles.git ./bootstrap.sh
# ==============================================================================
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/iamyuen951102/dotfiles.git}"
INSTALL_DIR="${INSTALL_DIR:-${HOME}/dotfiles}"

PASS_ARGS=()

while [ $# -gt 0 ]; do
    case "$1" in
        --repo)        REPO_URL="$2"; shift ;;
        --dir)         INSTALL_DIR="$2"; shift ;;
        -h|--help)     cat <<'EOF'

 dotfiles 引导安装 —— Linux

 确保 Git 可用，克隆/更新私有仓库，然后运行 install.sh。

 用法:
   ./bootstrap.sh                      # 完整部署
   ./bootstrap.sh --dry-run            # 只看流程
   ./bootstrap.sh --skip-deps          # 只部署配置
   ./bootstrap.sh --repo <url>         # 自定义仓库地址
   ./bootstrap.sh --dir <path>         # 自定义克隆目录（默认 ~/dotfiles）

 私有仓库认证（二选一）:
   gh auth login
   REPO_URL=https://<user>:<token>@github.com/iamyuen951102/dotfiles.git ./bootstrap.sh
EOF
                       exit 0 ;;
        *)             PASS_ARGS+=("$1") ;;
    esac
    shift
done

if [ -t 1 ]; then
    C_RESET=$'\033[0m'; C_CYAN=$'\033[36m'; C_GREEN=$'\033[32m'
    C_YELLOW=$'\033[33m'; C_RED=$'\033[31m'; C_GRAY=$'\033[90m'
else
    C_RESET=''; C_CYAN=''; C_GREEN=''; C_YELLOW=''; C_RED=''; C_GRAY=''
fi

title() { printf '\n%s==> %s%s\n' "$C_CYAN" "$*" "$C_RESET"; }
ok()    { printf '    %s[OK]%s   %s\n' "$C_GREEN" "$C_RESET" "$*"; }
note()  { printf '    %s[..]%s   %s\n' "$C_GRAY" "$C_RESET" "$*"; }
warn()  { printf '    %s[!!]%s   %s\n' "$C_YELLOW" "$C_RESET" "$*"; }
err()   { printf '    %s[ERR]%s  %s\n' "$C_RED" "$C_RESET" "$*"; }

need() { command -v "$1" >/dev/null 2>&1; }

printf '\n %sdotfiles 引导安装（Linux）%s\n' "$C_CYAN" "$C_RESET"
printf '%s\n' "$(printf -- '-%.0s' {1..68})"
printf '  仓库: %s\n' "$REPO_URL"
printf '  目录: %s\n' "$INSTALL_DIR"

# ------------------------------------------------------------------------------
# 1. 确保 Git
# ------------------------------------------------------------------------------
title '检查 Git'

SUDO=""
if [ "$(id -u)" -ne 0 ] && need sudo; then SUDO="sudo"; fi

detect_pm() {
    if need apt-get; then echo apt
    elif need dnf; then echo dnf
    elif need pacman; then echo pacman
    elif need zypper; then echo zypper
    elif need apk; then echo apk
    else echo none; fi
}

if ! need git; then
    warn '未找到 Git，尝试安装 ...'
    case "$(detect_pm)" in
        apt)    $SUDO apt-get update -qq && $SUDO apt-get install -y git ;;
        dnf)    $SUDO dnf install -y git ;;
        pacman) $SUDO pacman -Sy --needed --noconfirm git ;;
        zypper) $SUDO zypper --non-interactive install git ;;
        apk)    $SUDO apk add --no-cache git ;;
        *)      err '无法自动安装 Git，请手动安装后重试'; exit 1 ;;
    esac
fi

if ! need git; then
    err 'Git 仍不可用，请手动安装后重试'
    exit 1
fi
ok "$(git --version)"

# ------------------------------------------------------------------------------
# 2. 克隆或更新仓库
# ------------------------------------------------------------------------------
title '获取 dotfiles 仓库'

if [ -d "${INSTALL_DIR}/.git" ]; then
    note '仓库已存在，尝试更新 ...'
    if git -C "$INSTALL_DIR" pull --ff-only; then
        ok '仓库已更新'
    else
        warn '更新失败（可能有本地改动），继续使用现有副本'
    fi
elif [ -e "$INSTALL_DIR" ]; then
    backup="${INSTALL_DIR}.old-$(date +%Y%m%d-%H%M%S)"
    warn "${INSTALL_DIR} 已存在且不是 git 仓库，重命名为 ${backup}"
    mv "$INSTALL_DIR" "$backup"
    note '克隆中（私有仓库：请输入 GitHub 用户名 + Personal Access Token）...'
    git clone "$REPO_URL" "$INSTALL_DIR"
    ok '仓库已克隆'
else
    note '克隆中（私有仓库：请输入 GitHub 用户名 + Personal Access Token）...'
    if ! git clone "$REPO_URL" "$INSTALL_DIR"; then
        err '克隆失败。常见原因：'
        printf '      - 未认证：私有仓库需要 Personal Access Token\n'
        printf '          GitHub → Settings → Developer settings → Personal access tokens\n'
        printf '          或用 gh auth login 后重试\n'
        printf '      - 也可以直接带 token 克隆：\n'
        printf '          REPO_URL=https://<user>:<token>@github.com/iamyuen951102/dotfiles.git ./bootstrap.sh\n'
        exit 1
    fi
    ok '仓库已克隆'
fi

# ------------------------------------------------------------------------------
# 3. 交给 install.sh
# ------------------------------------------------------------------------------
INSTALLER="${INSTALL_DIR}/install.sh"
if [ ! -f "$INSTALLER" ]; then
    err "未找到 $INSTALLER"
    exit 1
fi

chmod +x "$INSTALLER" 2>/dev/null || true

title '开始部署'
if [ ${#PASS_ARGS[@]} -gt 0 ]; then
    exec bash "$INSTALLER" "${PASS_ARGS[@]}"
else
    exec bash "$INSTALLER"
fi
