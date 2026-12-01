# env.nu
#
# Installed by:
# version = "0.117.0"
#
# Previously, environment variables were typically configured in `env.nu`.
# In general, most configuration can and should be performed in `config.nu`
# or one of the autoload directories.
#
# This file is generated for backwards compatibility for now.
# It is loaded before config.nu and login.nu
#
# See https://www.nushell.sh/book/configuration.html
#
# Also see `help config env` for more options.
#
# You can remove these comments if you want or leave
# them for future reference.
# ==========================================
# Environment Variables
# ==========================================

# ==========================================
# Environment Variables
# ==========================================

$env.EDITOR = "notepad"
$env.VISUAL = "notepad"

# ==========================================
# Starship
# ==========================================

$env.STARSHIP_CONFIG = (
    $env.USERPROFILE | path join ".config" "starship.toml"
)

$env.STARSHIP_CACHE = (
    $env.USERPROFILE | path join ".cache" "starship"
)

# ==========================================
# Zoxide
# ==========================================

$env._ZO_ECHO = "1"
$env._ZO_RESOLVE_SYMLINKS = "1"

# ==========================================
# Privacy
# ==========================================

$env.DO_NOT_TRACK = "1"