-- ==========================================
-- Catppuccin Mocha - WezTerm
-- 安装位置: ~/.config/wezterm/wezterm.lua
-- ==========================================

local wezterm = require 'wezterm'
local config = wezterm.config_builder()

-- 配色（WezTerm 内置 Catppuccin Mocha）
config.color_scheme = 'Catppuccin Mocha'

-- 字体
config.font = wezterm.font('JetBrainsMono Nerd Font', { weight = 'Regular' })
config.font_size = 11.0
config.line_height = 1.05

-- 窗口
config.window_background_opacity = 0.95
config.macos_window_background_blur = 20
config.window_decorations = 'RESIZE'
config.window_padding = { left = 12, right = 12, top = 12, bottom = 12 }

-- 标签栏（单标签时隐藏）
config.hide_tab_bar_if_only_one_tab = true
config.use_fancy_tab_bar = false
config.tab_bar_at_bottom = true

-- 光标
config.default_cursor_style = 'BlinkingBlock'
config.cursor_blink_rate = 500

-- 滚动
config.scrollback_lines = 10000

-- 默认 shell: nushell
config.default_prog = { '/usr/bin/env', 'nu' }

-- 关闭响铃
config.audible_bell = 'Disabled'

return config
