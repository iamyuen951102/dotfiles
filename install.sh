#!/usr/bin/env bash
# ==============================================================================
#  dotfiles 一键部署 —— Linux
#
#  pi agent / Nushell / Starship / Carapace / 终端配色（Catppuccin Mocha）
#
#  支持的发行版：Debian/Ubuntu(apt) · Fedora/RHEL(dnf) · Arch(pacman)
#                openSUSE(zypper) · Alpine(apk)
#
#  用法:
#    ./install.sh                 # 完整部署
#    ./install.sh --dry-run       # 只打印将执行的操作
#    ./install.sh --skip-deps     # 只部署配置，不装依赖
#    ./install.sh --with-desktop  # 额外安装 Nerd Font 与 Catppuccin GTK 主题
#    ./install.sh --help
# ==============================================================================
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_ROOT="${HOME}/.dotfiles-backup/${STAMP}"

PI_DIR="${HOME}/.pi/agent"
NU_DIR="${HOME}/.config/nushell"
CFG_DIR="${HOME}/.config"

SKIP_DEPS=0
SKIP_SKILLS=0
WITH_DESKTOP=0
DRY_RUN=0
NO_BACKUP=0
TERMINAL="auto"

FAILURES=()
MANUAL=()

# ------------------------------------------------------------------------------
# 输出
# ------------------------------------------------------------------------------
if [ -t 1 ]; then
    C_RESET=$'\033[0m'; C_CYAN=$'\033[36m'; C_GREEN=$'\033[32m'
    C_YELLOW=$'\033[33m'; C_RED=$'\033[31m'; C_GRAY=$'\033[90m'; C_MAG=$'\033[35m'
else
    C_RESET=''; C_CYAN=''; C_GREEN=''; C_YELLOW=''; C_RED=''; C_GRAY=''; C_MAG=''
fi

title() { printf '\n%s==> %s%s\n' "$C_CYAN" "$*" "$C_RESET"; }
ok()    { printf '    %s[OK]%s   %s\n'   "$C_GREEN"  "$C_RESET" "$*"; }
skip()  { printf '    %s[--]%s   %s\n'   "$C_GRAY"   "$C_RESET" "$*"; }
note()  { printf '    %s[..]%s   %s\n'   "$C_GRAY"   "$C_RESET" "$*"; }
warn()  { printf '    %s[!!]%s   %s\n'   "$C_YELLOW" "$C_RESET" "$*"; }
err()   { printf '    %s[ERR]%s  %s\n'   "$C_RED"    "$C_RESET" "$*"; }
dry()   { printf '    %s[dry]%s  %s\n'   "$C_MAG"    "$C_RESET" "$*"; }

fail_add() { FAILURES+=("$1"); }
manual_add() { MANUAL+=("$1"); }

usage() {
    cat <<'EOF'

 dotfiles 一键部署 —— Linux

 pi agent / Nushell / Starship / Carapace / 终端配色（Catppuccin Mocha）

 支持的发行版：Debian/Ubuntu(apt) · Fedora/RHEL(dnf) · Arch(pacman)
               openSUSE(zypper) · Alpine(apk)

 用法:
   ./install.sh                    # 完整部署
   ./install.sh --dry-run          # 只打印将执行的操作
   ./install.sh --skip-deps        # 只部署配置，不装依赖
   ./install.sh --skip-skills      # 跳过 Python 虚拟环境
   ./install.sh --no-backup        # 覆盖配置时不备份
   ./install.sh --terminal=kitty   # 只部署指定终端的配色
                                   # (kitty|wezterm|alacritty|foot|konsole|gnome-terminal|none)
   ./install.sh --with-desktop     # 额外安装 Nerd Font 与 Catppuccin GTK 主题
   ./install.sh --help

 退出码: 0 成功 · 2 有项目失败 · 1 中断
EOF
    exit 0
}

# ------------------------------------------------------------------------------
# 参数
# ------------------------------------------------------------------------------
while [ $# -gt 0 ]; do
    case "$1" in
        --skip-deps)    SKIP_DEPS=1 ;;
        --skip-skills)  SKIP_SKILLS=1 ;;
        --with-desktop) WITH_DESKTOP=1 ;;
        --dry-run)      DRY_RUN=1 ;;
        --no-backup)    NO_BACKUP=1 ;;
        --terminal=*)   TERMINAL="${1#*=}" ;;
        -h|--help)      usage ;;
        *) err "未知参数: $1"; echo "使用 --help 查看用法"; exit 1 ;;
    esac
    shift
done

# 让 ~/.local/bin 始终优先（官方安装脚本都装在这里）
export PATH="${HOME}/.local/bin:${PATH}"

need() { command -v "$1" >/dev/null 2>&1; }

run() {
    if [ "$DRY_RUN" = 1 ]; then
        dry "$*"
        return 0
    fi
    "$@"
}

run_shell_pipe() {
    # $1 = url, 其余 = 要执行的命令（自动过滤空参数）
    local url="$1"; shift
    local -a cmd=()
    local a
    for a in "$@"; do
        [ -n "$a" ] && cmd+=("$a")
    done
    [ ${#cmd[@]} -eq 0 ] && cmd=(bash)

    if [ "$DRY_RUN" = 1 ]; then
        dry "curl -fsSL $url | ${cmd[*]}"
        return 0
    fi
    curl -fsSL "$url" | "${cmd[@]}"
}

version_ge() {
    [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -1)" = "$2" ]
}

# ------------------------------------------------------------------------------
# 0. 环境
# ------------------------------------------------------------------------------
SUDO=""
PM="none"

detect_environment() {
    title '环境检查'

    if [ "$(uname -s)" != "Linux" ]; then
        err "本脚本仅支持 Linux"
        exit 1
    fi
    ok "系统: $(uname -srm)"

    if [ -f /etc/os-release ]; then
        # shellcheck disable=SC1091
        . /etc/os-release
        ok "发行版: ${PRETTY_NAME:-unknown}"
    fi

    if [ "$(id -u)" -eq 0 ]; then
        SUDO=""
        ok "以 root 运行"
    elif need sudo; then
        SUDO="sudo"
        ok "将使用 sudo 安装系统包"
    else
        SUDO=""
        warn "非 root 且没有 sudo：系统包安装可能失败"
    fi

    if need apt-get; then PM="apt"
    elif need dnf; then PM="dnf"
    elif need pacman; then PM="pacman"
    elif need zypper; then PM="zypper"
    elif need apk; then PM="apk"
    else PM="none"; fi

    if [ "$PM" = "none" ]; then
        warn "未识别的包管理器：跳过系统依赖自动安装"
    else
        ok "包管理器: $PM"
    fi

    if [ ! -f "${REPO_ROOT}/shared/pi/settings.json" ]; then
        err "未找到仓库内容（${REPO_ROOT}/shared/pi/settings.json）"
        err "请在 dotfiles 仓库根目录运行本脚本"
        exit 1
    fi
    ok "配置仓库: $REPO_ROOT"

    if [ "$DRY_RUN" = 1 ]; then
        warn '当前为 DryRun 模式：只打印操作，不做任何修改'
    fi
}

# ------------------------------------------------------------------------------
# 1. 依赖
# ------------------------------------------------------------------------------
pkg_install() {
    case "$PM" in
        apt)    $SUDO apt-get install -y "$@" ;;
        dnf)    $SUDO dnf install -y "$@" ;;
        pacman) $SUDO pacman -S --needed --noconfirm "$@" ;;
        zypper) $SUDO zypper --non-interactive install "$@" ;;
        apk)    $SUDO apk add --no-cache "$@" ;;
        *)      return 1 ;;
    esac
}

# apt 上一个包失败不应中断整体流程
pkg_install_lenient() {
    local failed=()
    for p in "$@"; do
        if run pkg_install "$p" >/dev/null 2>&1; then
            :
        else
            failed+=("$p")
        fi
    done
    if [ ${#failed[@]} -gt 0 ]; then
        warn "以下包安装失败（可能包名不同或源不可用）: ${failed[*]}"
    fi
}

install_base_packages() {
    case "$PM" in
        apt)
            run $SUDO apt-get update -qq || warn 'apt-get update 失败，继续尝试'
            pkg_install_lenient git curl ca-certificates unzip tar xz-utils \
                fzf bat fd-find ripgrep python3 python3-venv python3-pip neovim
            ;;
        dnf)
            pkg_install_lenient git curl ca-certificates unzip tar xz \
                fzf bat fd-find ripgrep python3 python3-pip neovim
            ;;
        pacman)
            run $SUDO pacman -Sy --needed --noconfirm git curl ca-certificates \
                unzip tar xz fzf bat fd ripgrep python python-pip neovim
            ;;
        zypper)
            pkg_install_lenient git curl ca-certificates unzip tar xz \
                fzf bat fd ripgrep python3 python3-pip neovim
            ;;
        apk)
            run $SUDO apk add --no-cache git curl ca-certificates unzip tar xz \
                fzf bat fd ripgrep python3 py3-pip neovim
            ;;
        *)
            warn '未知包管理器，跳过基础包安装'
            ;;
    esac
}

install_starship() {
    if need starship; then skip 'starship 已安装'; return 0; fi
    note '安装 starship（官方脚本 -> ~/.local/bin）'
    if [ "$DRY_RUN" = 1 ]; then
        dry "curl -sS https://starship.rs/install.sh | sh -s -- -y -b $HOME/.local/bin"
        return 0
    fi
    curl -sS https://starship.rs/install.sh | sh -s -- -y -b "${HOME}/.local/bin" >/dev/null
    need starship && ok 'starship 已安装' || { err 'starship 安装失败'; fail_add 'starship'; }
}

install_zoxide() {
    if need zoxide; then skip 'zoxide 已安装'; return 0; fi
    note '安装 zoxide（官方脚本 -> ~/.local/bin）'
    if [ "$DRY_RUN" = 1 ]; then
        dry "curl -sSfL https://raw.githubusercontent.com/ajeetdsouza/zoxide/main/install.sh | sh"
        return 0
    fi
    curl -sSfL https://raw.githubusercontent.com/ajeetdsouza/zoxide/main/install.sh | sh >/dev/null
    need zoxide && ok 'zoxide 已安装' || { err 'zoxide 安装失败'; fail_add 'zoxide'; }
}

install_carapace() {
    if need carapace; then skip 'carapace 已安装'; return 0; fi
    note '安装 carapace（官方脚本 -> ~/.local/bin）'
    if [ "$DRY_RUN" = 1 ]; then
        dry "curl -sSfL https://raw.githubusercontent.com/carapace-sh/carapace-bin/master/install.sh | bash"
        return 0
    fi
    curl -sSfL https://raw.githubusercontent.com/carapace-sh/carapace-bin/master/install.sh | bash >/dev/null
    need carapace && ok 'carapace 已安装' || { warn 'carapace 安装失败（补全功能将降级）'; }
}

install_nushell() {
    if need nu; then skip 'nushell 已安装'; return 0; fi

    local arch
    case "$(uname -m)" in
        x86_64|amd64)  arch="x86_64" ;;
        aarch64|arm64) arch="aarch64" ;;
        *) err "不支持的架构: $(uname -m)"; fail_add 'nushell'; return 1 ;;
    esac

    note "获取 nushell 最新 release（${arch}）..."
    local url=""
    local api="https://api.github.com/repos/nushell/nushell/releases/latest"
    if [ "$DRY_RUN" = 1 ]; then
        dry "从 $api 获取 nu-*-${arch}-unknown-linux-musl.tar.gz 并安装到 ~/.local/bin"
        return 0
    fi

    url="$(curl -fsSL "$api" \
        | grep -o "\"browser_download_url\": *\"[^\"]*nu-[0-9][^\"]*${arch}-unknown-linux-musl\.tar\.gz\"" \
        | sed 's/.*"\(https[^"]*\)"/\1/' | head -1)"
    if [ -z "$url" ]; then
        url="$(curl -fsSL "$api" \
            | grep -o "\"browser_download_url\": *\"[^\"]*nu-[0-9][^\"]*${arch}-unknown-linux-gnu\.tar\.gz\"" \
            | sed 's/.*"\(https[^"]*\)"/\1/' | head -1)"
    fi
    if [ -z "$url" ]; then
        err '无法从 GitHub 获取 nushell 下载地址'
        fail_add 'nushell'
        return 1
    fi

    local tmp; tmp="$(mktemp -d)"
    if curl -fL --retry 3 -o "$tmp/nu.tar.gz" "$url" >/dev/null 2>&1 && tar -xzf "$tmp/nu.tar.gz" -C "$tmp"; then
        mkdir -p "${HOME}/.local/bin"
        install -m 0755 "$(find "$tmp" -type f -name nu | head -1)" "${HOME}/.local/bin/nu"
        ok "nushell 已安装 ($(${HOME}/.local/bin/nu --version 2>/dev/null || echo '?'))"
    else
        err 'nushell 下载或解压失败'
        fail_add 'nushell'
    fi
    rm -rf "$tmp"
}

install_fastfetch() {
    if need fastfetch; then skip 'fastfetch 已安装'; return 0; fi

    if [ "$PM" != "none" ]; then
        note '尝试通过包管理器安装 fastfetch ...'
        if run pkg_install fastfetch >/dev/null 2>&1 && need fastfetch; then
            ok 'fastfetch 已安装'
            return 0
        fi
    fi

    local arch
    case "$(uname -m)" in
        x86_64|amd64)  arch="amd64" ;;
        aarch64|arm64) arch="aarch64" ;;
        *) warn "不支持的架构: $(uname -m)，跳过 fastfetch"; return 0 ;;
    esac

    if [ "$DRY_RUN" = 1 ]; then
        dry "从 GitHub release 安装 fastfetch-linux-${arch} 到 ~/.local/bin"
        return 0
    fi

    note "从 GitHub release 安装 fastfetch（${arch}）..."
    local url tmp
    url="$(curl -fsSL https://api.github.com/repos/fastfetch-cli/fastfetch/releases/latest \
        | grep -o "\"browser_download_url\": *\"[^\"]*fastfetch-linux-${arch}\.tar\.gz\"" \
        | sed 's/.*"\(https[^"]*\)"/\1/' | head -1)"
    if [ -z "$url" ]; then
        warn '未能获取 fastfetch 下载地址，跳过'
        return 0
    fi

    tmp="$(mktemp -d)"
    if curl -fL --retry 3 -o "$tmp/ff.tar.gz" "$url" >/dev/null 2>&1 && tar -xzf "$tmp/ff.tar.gz" -C "$tmp"; then
        local bin
        bin="$(find "$tmp" -type f -name fastfetch | head -1)"
        if [ -n "$bin" ]; then
            mkdir -p "${HOME}/.local/bin"
            install -m 0755 "$bin" "${HOME}/.local/bin/fastfetch"
            ok 'fastfetch 已安装'
        else
            warn 'fastfetch 解压后未找到可执行文件'
        fi
    else
        warn 'fastfetch 下载失败'
    fi
    rm -rf "$tmp"
}

install_node() {
    title 'Node.js'

    local cur=""
    if need node; then
        cur="$(node -v 2>/dev/null | sed 's/^v//')"
    fi

    if [ -n "$cur" ] && version_ge "$cur" "22.19.0"; then
        skip "Node.js ${cur} 满足要求 (>= 22.19.0)"
        return 0
    fi

    if [ -n "$cur" ]; then
        warn "Node.js ${cur} 版本过低，pi 需要 >= 22.19.0"
    else
        note '未找到 Node.js'
    fi

    case "$PM" in
        apt)
            note '通过 NodeSource 安装 Node.js 22.x'
            run_shell_pipe 'https://deb.nodesource.com/setup_22.x' "$SUDO" bash -
            run $SUDO apt-get install -y nodejs
            ;;
        dnf|zypper)
            note '通过 NodeSource 安装 Node.js 22.x'
            run_shell_pipe 'https://rpm.nodesource.com/setup_22.x' "$SUDO" bash -
            if [ "$PM" = "dnf" ]; then
                run $SUDO dnf install -y nodejs
            else
                run $SUDO zypper --non-interactive install nodejs
            fi
            ;;
        pacman)
            run $SUDO pacman -S --needed --noconfirm nodejs npm
            ;;
        apk)
            run $SUDO apk add --no-cache nodejs npm
            ;;
        *)
            err '无法自动安装 Node.js，请手动安装 >= 22.19.0'
            fail_add 'Node.js'
            return 1
            ;;
    esac

    if [ "$DRY_RUN" = 1 ]; then
        return 0
    fi

    if need node; then
        cur="$(node -v | sed 's/^v//')"
        if version_ge "$cur" "22.19.0"; then
            ok "Node.js ${cur}"
        else
            err "Node.js ${cur} 仍低于 22.19.0"
            fail_add 'Node.js 版本'
        fi
    else
        err 'Node.js 安装失败'
        fail_add 'Node.js'
    fi
}

fix_debian_command_names() {
    # Debian/Ubuntu 上 bat 提供 batcat、fd-find 提供 fdfind
    local bin="${HOME}/.local/bin"
    run mkdir -p "$bin"

    if need batcat && ! need bat; then
        run ln -sf "$(command -v batcat)" "${bin}/bat"
        note '已创建 bat -> batcat 的符号链接'
    fi
    if need fdfind && ! need fd; then
        run ln -sf "$(command -v fdfind)" "${bin}/fd"
        note '已创建 fd -> fdfind 的符号链接'
    fi
}

invoke_dependencies() {
    title '安装命令行工具'

    if [ "$SKIP_DEPS" = 1 ]; then
        skip '已指定 --skip-deps，跳过'
        return 0
    fi

    install_base_packages
    install_starship
    install_zoxide
    install_carapace
    install_nushell
    install_fastfetch
    install_node
    fix_debian_command_names
}

# ------------------------------------------------------------------------------
# 2. pi agent
# ------------------------------------------------------------------------------
npm_global_install() {
    local pkg="$1"
    local prefix
    prefix="$(npm config get prefix 2>/dev/null || echo /usr/local)"

    if [ -w "${prefix}/lib" ] || [ -w "$prefix" ]; then
        run npm install -g "$pkg"
    elif [ -n "$SUDO" ]; then
        run $SUDO npm install -g "$pkg"
    else
        run npm install -g --prefix "${HOME}/.local" "$pkg"
    fi
}

invoke_pi_install() {
    title '安装 pi coding agent'

    if [ "$SKIP_DEPS" = 1 ]; then
        skip '已指定 --skip-deps，跳过'
        return 0
    fi

    if ! need node; then
        err '未找到 node，跳过 pi 安装'
        fail_add 'pi coding agent（缺少 Node.js）'
        return 0
    fi
    ok "node $(node -v)"

    if need pi; then
        skip "pi 已安装 ($(pi --version 2>/dev/null || echo '?'))"
        note '升级: npm install -g @earendil-works/pi-coding-agent@latest'
        return 0
    fi

    npm_global_install '@earendil-works/pi-coding-agent' || true

    if need pi; then
        ok "pi 已安装 ($(pi --version 2>/dev/null || echo '?'))"
    elif [ "$DRY_RUN" = 1 ]; then
        ok 'pi（DryRun 未实际安装）'
    else
        err 'pi 安装失败'
        fail_add 'pi coding agent'
    fi
}

# ------------------------------------------------------------------------------
# 3. 部署配置
# ------------------------------------------------------------------------------
backup_path() {
    local target="$1"
    [ "$NO_BACKUP" = 1 ] && return 0
    { [ -e "$target" ] || [ -L "$target" ]; } || return 0

    local rel="${target#/}"
    local dest="${BACKUP_ROOT}/${rel}"
    run mkdir -p "$(dirname "$dest")"
    run cp -a "$target" "$dest"
    note "已备份 $target"
}

deploy_file() {
    local src="$1" dst_dir="$2"
    if [ ! -f "$src" ]; then
        warn "仓库中缺少 $src"
        return 0
    fi
    local dst="${dst_dir}/$(basename "$src")"
    if [ "$DRY_RUN" = 1 ]; then
        dry "复制 $src -> $dst"
        return 0
    fi
    backup_path "$dst"
    mkdir -p "$dst_dir"
    cp -f "$src" "$dst"
    ok "$dst"
}

deploy_tree() {
    local src="$1" dst="$2"
    if [ ! -d "$src" ]; then
        warn "仓库中缺少 $src"
        return 0
    fi
    if [ "$DRY_RUN" = 1 ]; then
        dry "同步目录 $src -> $dst"
        return 0
    fi
    backup_path "$dst"
    mkdir -p "$dst"
    if need rsync; then
        rsync -a \
            --exclude 'node_modules' --exclude '.venv' --exclude '__pycache__' \
            --exclude '*.pyc' \
            "${src}/" "${dst}/"
    else
        cp -a "${src}/." "$dst/"
        find "$dst" -type d \( -name node_modules -o -name .venv -o -name __pycache__ \) \
            -prune -exec rm -rf {} + 2>/dev/null || true
    fi
    ok "$dst"
}

terminal_installed() {
    case "$1" in
        kitty)          need kitty ;;
        wezterm)        need wezterm ;;
        alacritty)      need alacritty ;;
        foot)           need foot ;;
        konsole)        need konsole ;;
        gnome-terminal) need gnome-terminal ;;
        *)              return 1 ;;
    esac
}

deploy_terminal_configs() {
    local targets=()

    if [ "$TERMINAL" = "auto" ]; then
        for t in kitty wezterm alacritty foot konsole gnome-terminal; do
            terminal_installed "$t" && targets+=("$t")
        done
        if [ ${#targets[@]} -eq 0 ]; then
            note '未检测到已知终端模拟器，仍部署 kitty / alacritty / wezterm 配置供后续安装使用'
            targets=(kitty alacritty wezterm)
        fi
    else
        targets=("$TERMINAL")
    fi

    for t in "${targets[@]}"; do
        case "$t" in
            kitty)
                deploy_file "${REPO_ROOT}/linux/terminal/kitty.conf" "${HOME}/.config/kitty"
                ;;
            wezterm)
                deploy_file "${REPO_ROOT}/linux/terminal/wezterm.lua" "${HOME}/.config/wezterm"
                ;;
            alacritty)
                deploy_file "${REPO_ROOT}/linux/terminal/alacritty.toml" "${HOME}/.config/alacritty"
                ;;
            foot)
                deploy_file "${REPO_ROOT}/linux/terminal/foot.ini" "${HOME}/.config/foot"
                ;;
            konsole)
                deploy_file "${REPO_ROOT}/linux/terminal/konsole-catppuccin-mocha.colorscheme" \
                    "${HOME}/.local/share/konsole"
                ;;
            gnome-terminal)
                if [ "$DRY_RUN" = 1 ]; then
                    dry "运行 gnome-terminal-catppuccin.sh 设置 GNOME Terminal 配色"
                elif need gsettings; then
                    bash "${REPO_ROOT}/linux/terminal/gnome-terminal-catppuccin.sh" >/dev/null 2>&1 \
                        && ok 'GNOME Terminal 配色已设置' \
                        || warn 'GNOME Terminal 配色设置失败（可手动运行 linux/terminal/gnome-terminal-catppuccin.sh）'
                else
                    skip '非 GNOME 桌面，跳过 GNOME Terminal 配色'
                fi
                ;;
            none)
                skip '不部署终端配置'
                ;;
            *)
                warn "未知终端: $t"
                ;;
        esac
    done
}

invoke_deploy_configs() {
    title '部署配置文件'

    if [ "$DRY_RUN" != 1 ] && [ "$NO_BACKUP" != 1 ]; then
        note "原有配置将备份到 $BACKUP_ROOT"
    fi

    # --- pi agent（跨平台共享）---
    deploy_file "${REPO_ROOT}/shared/pi/AGENTS.md"        "$PI_DIR"
    deploy_file "${REPO_ROOT}/shared/pi/settings.json"    "$PI_DIR"
    deploy_file "${REPO_ROOT}/shared/pi/mcp.json"         "$PI_DIR"
    deploy_file "${REPO_ROOT}/shared/pi/mcp-adapter.json" "$PI_DIR"
    deploy_tree "${REPO_ROOT}/shared/pi/agents"           "${PI_DIR}/agents"
    deploy_tree "${REPO_ROOT}/shared/pi/extensions"       "${PI_DIR}/extensions"
    deploy_tree "${REPO_ROOT}/shared/pi/skills"           "${PI_DIR}/skills"

    # --- Nushell ---
    deploy_file "${REPO_ROOT}/linux/nushell/config.nu" "$NU_DIR"
    deploy_file "${REPO_ROOT}/linux/nushell/env.nu"    "$NU_DIR"

    # --- 共享主题 ---
    deploy_file "${REPO_ROOT}/shared/starship.toml"          "$CFG_DIR"
    deploy_file "${REPO_ROOT}/shared/fastfetch/config.jsonc" "${CFG_DIR}/fastfetch"

    # --- 终端配色 ---
    deploy_terminal_configs
}

# ------------------------------------------------------------------------------
# 4. 扩展与技能
# ------------------------------------------------------------------------------
invoke_extension_deps() {
    title '安装 pi 扩展依赖 (npm)'

    if [ "$SKIP_DEPS" = 1 ]; then
        skip '已指定 --skip-deps，跳过'
        return 0
    fi
    if ! need npm; then
        err '未找到 npm，跳过'
        fail_add 'pi 扩展 npm 依赖'
        return 0
    fi

    local ext_dir="${PI_DIR}/extensions"
    [ -d "$ext_dir" ] || { warn '未找到扩展目录，跳过'; return 0; }

    local dir
    for dir in "$ext_dir"/*/; do
        [ -f "${dir}package.json" ] || continue
        local name; name="$(basename "$dir")"
        if [ -d "${dir}node_modules" ]; then
            skip "${name} 依赖已存在"
            continue
        fi
        if [ "$DRY_RUN" = 1 ]; then
            dry "npm install  (在 ${dir})"
            continue
        fi
        note "npm install  ${name}"
        if ( cd "$dir" && npm install --no-audit --no-fund >/dev/null 2>&1 ); then
            ok "${name} 依赖安装完成"
        else
            err "${name} 依赖安装失败"
            fail_add "扩展依赖: ${name}"
        fi
    done
}

invoke_extension_patches() {
    title '应用 pi 扩展补丁'

    local script="${REPO_ROOT}/shared/pi/patches/apply-patches.sh"
    if [ ! -f "$script" ]; then
        skip '未找到补丁脚本，跳过'
        return 0
    fi

    local args=()
    if [ "$DRY_RUN" = 1 ]; then
        args+=(--dry-run)
    fi

    if bash "$script" ${args[@]+"${args[@]}"}; then
        ok '扩展补丁已就绪'
    else
        warn '存在冲突补丁，需手动处理'
        fail_add 'pi 扩展补丁'
    fi
}

invoke_skill_envs() {
    title '创建技能 Python 环境'

    if [ "$SKIP_DEPS" = 1 ] || [ "$SKIP_SKILLS" = 1 ]; then
        skip '已跳过'
        return 0
    fi

    local py=""
    if need python3; then py="python3"
    elif need python; then py="python"
    else
        warn '未找到 python3，跳过'
        manual_add 'pdf-reader 技能虚拟环境（需 Python 3）'
        return 0
    fi

    local skill="${PI_DIR}/skills/pdf-reader"
    local req="${skill}/requirements.txt"
    if [ ! -f "$req" ]; then
        skip 'pdf-reader 技能不存在，跳过'
        return 0
    fi

    if [ -x "${skill}/.venv/bin/python" ]; then
        skip 'pdf-reader .venv 已存在'
        return 0
    fi

    if [ "$DRY_RUN" = 1 ]; then
        dry "$py -m venv ${skill}/.venv && pip install -r requirements.txt"
        return 0
    fi

    note '创建虚拟环境 ...'
    if ! "$py" -m venv "${skill}/.venv" >/dev/null 2>&1; then
        err 'venv 创建失败（可能缺少 python3-venv）'
        fail_add 'pdf-reader 虚拟环境'
        return 0
    fi

    note '安装 PyMuPDF ...'
    "${skill}/.venv/bin/python" -m pip install --quiet --upgrade pip >/dev/null 2>&1 || true
    if "${skill}/.venv/bin/python" -m pip install --quiet -r "$req" >/dev/null 2>&1; then
        ok 'pdf-reader 环境就绪'
    else
        err 'pip 安装失败'
        fail_add 'pdf-reader 依赖 (PyMuPDF)'
    fi
}

# ------------------------------------------------------------------------------
# 5. Shell 集成与桌面外观
# ------------------------------------------------------------------------------
invoke_shell_cache() {
    title '生成 shell 集成脚本'

    local nu_conf="${NU_DIR}"

    if [ "$DRY_RUN" = 1 ]; then
        dry "starship init nu        -> ${nu_conf}/init-starship.nu"
        dry "zoxide init nushell     -> ${nu_conf}/init-zoxide.nu"
        return 0
    fi

    mkdir -p "$nu_conf"

    # starship init 的输出包含本机绝对路径，因此必须在目标机器上生成；
    # 未安装时写占位文件，保证 config.nu 的 source 不会报错。
    if need starship; then
        if starship init nu > "${nu_conf}/init-starship.nu" 2>/dev/null; then
            ok "starship -> ${nu_conf}/init-starship.nu"
        else
            warn 'starship init 失败，写入占位文件'
            printf '# starship init failed\n' > "${nu_conf}/init-starship.nu"
        fi
    else
        printf '# starship not installed\n' > "${nu_conf}/init-starship.nu"
        skip 'starship 未安装（已写入占位文件）'
    fi

    if need zoxide; then
        if zoxide init nushell > "${nu_conf}/init-zoxide.nu" 2>/dev/null; then
            ok "zoxide -> ${nu_conf}/init-zoxide.nu"
        else
            warn 'zoxide init 失败，写入占位文件'
            printf '# zoxide init failed\n' > "${nu_conf}/init-zoxide.nu"
        fi
    else
        printf '# zoxide not installed\n' > "${nu_conf}/init-zoxide.nu"
        skip 'zoxide 未安装（已写入占位文件）'
    fi
}

invoke_desktop_appearance() {
    title '桌面外观（Nerd Font + Catppuccin GTK）'

    if [ "$WITH_DESKTOP" != 1 ]; then
        skip '未指定 --with-desktop，跳过'
        note '需要时单独运行: linux/desktop/install-fonts.sh'
        note '                 linux/desktop/catppuccin-gtk.sh'
        return 0
    fi

    if [ "$DRY_RUN" = 1 ]; then
        dry "运行 linux/desktop/install-fonts.sh"
        dry "运行 linux/desktop/catppuccin-gtk.sh"
        return 0
    fi

    if bash "${REPO_ROOT}/linux/desktop/install-fonts.sh"; then
        ok 'Nerd Font 安装完成'
    else
        warn 'Nerd Font 安装失败（可稍后手动运行）'
        manual_add 'Nerd Font（linux/desktop/install-fonts.sh）'
    fi

    if need gsettings; then
        if bash "${REPO_ROOT}/linux/desktop/catppuccin-gtk.sh"; then
            ok 'GTK 主题安装完成'
        else
            warn 'GTK 主题安装失败（可稍后手动运行）'
            manual_add 'Catppuccin GTK 主题（linux/desktop/catppuccin-gtk.sh）'
        fi
    else
        skip '非 GNOME 桌面，跳过 GTK 主题'
    fi
}

# ------------------------------------------------------------------------------
# 6. 自检
# ------------------------------------------------------------------------------
invoke_verify() {
    title '环境自检'
    export PATH="${HOME}/.local/bin:${PATH}"

    local tools=(git nu starship zoxide fzf bat rg carapace fastfetch node python3 pi)
    local t
    for t in "${tools[@]}"; do
        if need "$t"; then
            ok "$t"
        else
            warn "$t 未就绪（可能需要重新打开终端或手动安装）"
        fi
    done

    local checks=(
        "${PI_DIR}/settings.json:pi 配置"
        "${NU_DIR}/config.nu:nushell 配置"
        "${CFG_DIR}/starship.toml:starship 配置"
        "${CFG_DIR}/fastfetch/config.jsonc:fastfetch 配置"
    )
    local entry path label
    for entry in "${checks[@]}"; do
        path="${entry%%:*}"; label="${entry#*:}"
        if [ -f "$path" ]; then ok "$label"; else warn "$label 缺失"; fi
    done
}

invoke_summary() {
    printf '\n%s%s%s\n' "$C_CYAN" "$(printf '=%.0s' {1..68})" "$C_RESET"
    printf '%s 部署结果%s\n' "$C_CYAN" "$C_RESET"
    printf '%s%s%s\n' "$C_CYAN" "$(printf '=%.0s' {1..68})" "$C_RESET"

    if [ ${#FAILURES[@]} -eq 0 ]; then
        printf '  %s所有自动步骤均已成功。%s\n' "$C_GREEN" "$C_RESET"
    else
        printf '  %s以下项目需要处理：%s\n' "$C_YELLOW" "$C_RESET"
        local f
        for f in "${FAILURES[@]}"; do printf '   - %s\n' "$f"; done
    fi

    if [ "$NO_BACKUP" != 1 ] && [ "$DRY_RUN" != 1 ] && [ -d "$BACKUP_ROOT" ]; then
        printf '\n  原有配置已备份到：%s\n' "$BACKUP_ROOT"
    fi

    printf '\n%s 还需要手动完成：%s\n' "$C_CYAN" "$C_RESET"
    printf '  1. 登录 pi 的模型供应商（凭据不会被备份）：\n'
    printf '       pi auth login openai-codex\n'
    printf '       pi auth login deepseek\n'
    printf '  2. 首次启动 pi 会自动安装 settings.json 中声明的 packages\n'
    printf '  3. chrome-devtools MCP 需要本机安装 Chrome/Chromium\n'
    printf '  4. 把 nushell 设为默认 shell（可选）：\n'
    printf '       chsh -s "$(command -v nu)"\n'
    printf '     并把终端模拟器的默认 shell 设为 nu\n'
    printf '  5. 重新打开终端使 PATH 与新配置生效\n'

    if [ ${#MANUAL[@]} -gt 0 ]; then
        printf '\n%s 额外待办：%s\n' "$C_CYAN" "$C_RESET"
        local m
        for m in "${MANUAL[@]}"; do printf '   - %s\n' "$m"; done
    fi
    printf '\n'
}

# ------------------------------------------------------------------------------
# 主流程
# ------------------------------------------------------------------------------
main() {
    printf '\n %sdotfiles 一键部署（Linux）%s\n' "$C_CYAN" "$C_RESET"
    printf '%s\n' "$(printf -- '-%.0s' {1..68})"

    detect_environment
    invoke_dependencies
    invoke_pi_install
    invoke_deploy_configs
    invoke_extension_deps
    invoke_extension_patches
    invoke_skill_envs
    invoke_shell_cache
    invoke_desktop_appearance
    invoke_verify
    invoke_summary

    if [ ${#FAILURES[@]} -gt 0 ]; then
        exit 2
    fi
    exit 0
}

main "$@"
