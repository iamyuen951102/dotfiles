# config.nu
#
# Installed by:
# version = "0.117.0"
#
# This file is used to override default Nushell settings, define
# (or import) custom commands, or run any other startup tasks.
# See https://www.nushell.sh/book/configuration.html
#
# Nushell sets "sensible defaults" for most configuration settings, 
# so your `config.nu` only needs to override these defaults if desired.
#
# You can open this file in your default editor using:
#     config nu
#
# You can also pretty-print and page through the documentation for configuration
# options using:
#     config nu --doc | nu-highlight | less -R
# ==========================================
# Nushell - General Settings
# ==========================================

$env.config.show_banner = false
$env.config.edit_mode = "emacs"
$env.config.buffer_editor = "notepad"

# ==========================================
# History
# ==========================================

$env.config.history.file_format = "sqlite"
$env.config.history.max_size = 100000
$env.config.history.sync_on_enter = true
$env.config.history.isolation = false

# ==========================================
# Completions
# ==========================================

$env.config.completions.case_sensitive = false
$env.config.completions.algorithm = "fuzzy"
$env.config.completions.quick = true
$env.config.completions.partial = true
$env.config.completions.external.enable = true
$env.config.completions.external.max_results = 100

# ==========================================
# Carapace
# ==========================================

$env.CARAPACE_BRIDGES = "zsh,fish,bash,inshellisense"

$env.config.completions.external.completer = {|place|
    carapace $place.command.0 nushell ...$place.command | from json
}

# ==========================================
# Table Settings
# ==========================================

$env.config.table.mode = "rounded"
$env.config.table.index_mode = "always"

# ==========================================
# Cursor
# ==========================================

$env.config.cursor_shape.emacs = "line"
$env.config.cursor_shape.vi_insert = "line"
$env.config.cursor_shape.vi_normal = "block"

# ==========================================
# Aliases
# ==========================================

alias ll = ls -l
alias la = ls -a
alias lla = ls -la
alias cls = clear
alias .. = cd ..
alias ... = cd ../....
alias cat = bat
alias grep = rg
alias ff = fastfetch
alias g = git
alias gs = git status
alias ga = git add
alias gc = git commit
alias gp = git push
alias gl = git pull
alias cconfig = notepad $nu.config-path
alias cenv = notepad $nu.env-path
alias cs = notepad ~/.config/starship.toml

# ==========================================
# FZF
# ==========================================

$env.FZF_DEFAULT_OPTS = "--height=60% --layout=reverse --border=rounded --info=inline --color=bg+:#292e42,bg:#1a1b26,spinner:#bb9af7,hl:#7aa2f7,fg:#c0caf5,header:#7aa2f7,info:#7dcfff,pointer:#bb9af7,marker:#9ece6a,fg+:#c0caf5,prompt:#7aa2f7,hl+:#7dcfff"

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

$env.BAT_THEME = "TwoDark"
$env.BAT_STYLE = "numbers,changes,header"
$env.BAT_PAGER = "never"