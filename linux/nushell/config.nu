# ==========================================
# Nushell - Linux
# 配套: Catppuccin Mocha + Starship + Carapace
# 安装方式: ./install.sh  （会自动复制到 ~/.config/nushell/）
# ==========================================

# ==========================================
# 常规设置
# ==========================================

$env.config.show_banner = false
$env.config.edit_mode = "emacs"
$env.config.buffer_editor = ($env.EDITOR? | default "nano")

# ==========================================
# 历史记录
# ==========================================

$env.config.history.file_format = "sqlite"
$env.config.history.max_size = 100000
$env.config.history.sync_on_enter = true
$env.config.history.isolation = false

# ==========================================
# 补全
# ==========================================

$env.config.completions.case_sensitive = false
$env.config.completions.algorithm = "fuzzy"
$env.config.completions.quick = true
$env.config.completions.partial = true
$env.config.completions.external.enable = true
$env.config.completions.external.max_results = 100

# ==========================================
# Carapace（仅在已安装时启用）
# ==========================================

$env.CARAPACE_BRIDGES = "zsh,fish,bash,inshellisense"

if (which carapace | is-not-empty) {
    $env.config.completions.external.completer = {|place|
        carapace $place.command.0 nushell ...$place.command | from json
    }
}

# ==========================================
# 表格与光标
# ==========================================

$env.config.table.mode = "rounded"
$env.config.table.index_mode = "always"

$env.config.cursor_shape.emacs = "line"
$env.config.cursor_shape.vi_insert = "line"
$env.config.cursor_shape.vi_normal = "block"

# ==========================================
# 别名
# ==========================================
# 说明: install.sh 会在 Debian/Ubuntu 上把 batcat 链接为 bat，保证下面的 cat 可用

alias ll = ls -l
alias la = ls -a
alias lla = ls -la
alias cls = clear
alias .. = cd ..
alias ... = cd ../..
alias cat = bat
alias grep = rg
alias ff = fastfetch
alias g = git
alias gs = git status
alias ga = git add
alias gc = git commit
alias gp = git push
alias gl = git pull
def cconfig [] { ^$env.EDITOR $nu.config-path }
def cenv [] { ^$env.EDITOR $nu.env-path }
def cs [] { ^$env.EDITOR ($env.HOME | path join ".config" "starship.toml") }

# Linux 常用
alias ports = ss -tulpn
alias meminfo = free -h
alias diskinfo = df -h
alias myip = curl -s ifconfig.me

# ==========================================
# FZF
# ==========================================

$env.FZF_DEFAULT_OPTS = "--height=60% --layout=reverse --border=rounded --info=inline --color=bg+:#313244,bg:#1e1e2e,spinner:#f5e0dc,hl:#f38ba8,fg:#cdd6f4,header:#f38ba8,info:#cba6f7,pointer:#f5e0dc,marker:#f5e0dc,fg+:#cdd6f4,prompt:#cba6f7,hl+:#f38ba8"

if (which fd | is-not-empty) {
    $env.FZF_DEFAULT_COMMAND = "fd --type f --hidden --follow --exclude .git"
} else if (which fdfind | is-not-empty) {
    $env.FZF_DEFAULT_COMMAND = "fdfind --type f --hidden --follow --exclude .git"
}

def --env fcd [] {
    let selected = (
        ls | where type == dir | get name | str join "\n"
        | ^fzf --prompt "Directory > "
        | complete
    )

    if $selected.exit_code == 0 {
        cd ($selected.stdout | str trim)
    }
}

# ==========================================
# BAT
# ==========================================

$env.BAT_THEME = "Catppuccin Mocha"
$env.BAT_STYLE = "numbers,changes,header"
$env.BAT_PAGER = "never"

# ==========================================
# Starship 提示符
# ==========================================
# init 脚本包含 starship 的绝对路径，无法跨机器复用，
# 由 install.sh 生成到 ~/.config/nushell/init-starship.nu

source ~/.config/nushell/init-starship.nu

# ==========================================
# Zoxide
# ==========================================

source ~/.config/nushell/init-zoxide.nu
