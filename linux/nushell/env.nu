# ==========================================
# Nushell 环境变量 - Linux
# 在 config.nu 之前加载
# ==========================================

# ==========================================
# PATH
# ==========================================
# nushell 0.101+ 中 PATH 是 list<string>，旧版本是 string，两种都兼容

let extra_paths = [
    ($env.HOME | path join ".local" "bin")
    ($env.HOME | path join ".cargo" "bin")
    ($env.HOME | path join "bin")
]

if (($env.PATH | describe) == "list<string>") {
    $env.PATH = ($env.PATH | prepend $extra_paths | uniq)
} else {
    $env.PATH = (($extra_paths | str join (char esep)) + (char esep) + $env.PATH)
}

# ==========================================
# 编辑器
# ==========================================

$env.EDITOR = (if (which nvim | is-not-empty) {
    "nvim"
} else if (which vim | is-not-empty) {
    "vim"
} else if (which nano | is-not-empty) {
    "nano"
} else {
    "vi"
})

$env.VISUAL = $env.EDITOR

# ==========================================
# 分页器
# ==========================================

$env.PAGER = "less -R"
$env.LESS = "-R -F -X"

# ==========================================
# Starship
# ==========================================

$env.STARSHIP_CONFIG = ($env.HOME | path join ".config" "starship.toml")
$env.STARSHIP_CACHE = ($env.HOME | path join ".cache" "starship")

# ==========================================
# Zoxide
# ==========================================

$env._ZO_ECHO = "1"
$env._ZO_RESOLVE_SYMLINKS = "1"

# ==========================================
# 隐私
# ==========================================

$env.DO_NOT_TRACK = "1"
