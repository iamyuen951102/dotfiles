# dotfiles

跨平台开发环境配置备份 —— **pi coding agent** · **Nushell** · **Windows Terminal / Linux 终端** · **Catppuccin Mocha 主题**

支持 Windows 10/11 与主流 Linux 发行版（Debian/Ubuntu · Fedora/RHEL · Arch · openSUSE · Alpine）。

---

## 目录结构

```
dotfiles/
├── shared/                        # 跨平台共享
│   ├── pi/                        # pi agent 配置
│   │   ├── AGENTS.md              # 全局指令（agent 行为规范）
│   │   ├── settings.json          # 模型、工具、扩展、观测记忆、guard
│   │   ├── mcp.json               # MCP 服务器定义
│   │   ├── mcp-adapter.json       # MCP 适配器设置
│   │   ├── agents/                # 子代理定义（6 个）
│   │   ├── extensions/            # 扩展源码（已排除 node_modules）
│   │   ├── patches/               # 第三方扩展的本地修复补丁（含说明）
│   │   └── skills/                # 技能（已排除 .venv / __pycache__）
│   ├── starship.toml              # Starship 提示符（含配色）
│   └── fastfetch/config.jsonc
│
├── windows/                       # Windows 专属
│   ├── nushell/config.nu, env.nu
│   ├── windows-terminal/settings.json
│   ├── psmux/.psmux.conf          # tmux for Windows（Catppuccin + extended-keys）
│   └── catppuccin-windows/         # 系统级 Catppuccin 脚本
│
├── linux/                         # Linux 专属
│   ├── nushell/config.nu, env.nu  # 适配 $HOME / XDG
│   ├── terminal/
│   │   ├── kitty.conf
│   │   ├── wezterm.lua
│   │   ├── alacritty.toml
│   │   ├── foot.ini
│   │   ├── konsole-catppuccin-mocha.colorscheme
│   │   └── gnome-terminal-catppuccin.sh
│   └── desktop/
│       ├── install-fonts.sh       # JetBrainsMono Nerd Font
│       └── catppuccin-gtk.sh      # Catppuccin GTK 主题
│
├── install.ps1    bootstrap.ps1   sync.ps1   apply.ps1    # Windows
└── install.sh     bootstrap.sh    sync.sh                   # Linux
```

---

## Windows

### 一键部署

```powershell
git clone https://github.com/iamyuen951102/dotfiles.git "$env:USERPROFILE\dotfiles"; & "$env:USERPROFILE\dotfiles\bootstrap.ps1"
```

首次克隆会弹出 Git Credential Manager 窗口，用你的 GitHub 账号登录授权即可。

> 如果提示「禁止运行脚本」，改用：
> `powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\dotfiles\bootstrap.ps1"`

连 Git 都没有的全新机器：

```powershell
winget install -e --id Git.Git --accept-package-agreements --accept-source-agreements
# 重新打开 PowerShell 让 git 进入 PATH，然后执行上面的克隆命令
```

### install.ps1 做了什么

1. **环境检查** —— Windows / PowerShell 版本、仓库完整性、是否管理员
2. **winget 安装工具** —— `git` `nu` `starship` `zoxide` `fzf` `bat` `rg` `carapace` `fastfetch` `psmux` `node`(LTS) `python`(3.13) `Windows Terminal`
3. **安装 pi agent** —— `npm i -g @earendil-works/pi-coding-agent`
4. **部署配置** —— 覆盖前备份到 `%USERPROFILE%\.dotfiles-backup\<时间戳>`
5. **扩展依赖** —— `shared/pi/extensions/*` 中带 `package.json` 的目录执行 `npm install`
6. **技能环境** —— 为 `pdf-reader` 创建 `.venv` 并安装 `PyMuPDF`
7. **自检** —— 逐项检查命令与配置文件

| 参数 | 说明 |
|---|---|
| `-SkipDeps` | 只部署配置，不装工具/依赖 |
| `-SkipSkills` | 跳过 Python 虚拟环境 |
| `-DryRun` | 只打印操作，不改动文件 |
| `-NoBackup` | 覆盖配置时不备份 |

---

## Linux

### 一键部署

```bash
# 1. 确保有 git（没有则先装）
sudo apt install -y git        # Debian/Ubuntu
# sudo dnf install -y git      # Fedora
# sudo pacman -S git           # Arch

# 2. 克隆并部署
git clone https://github.com/iamyuen951102/dotfiles.git ~/dotfiles
cd ~/dotfiles && ./bootstrap.sh
```

私有仓库需要认证，二选一：

```bash
gh auth login                       # 用 GitHub CLI
# 或者带 token 克隆
REPO_URL=https://<user>:<token>@github.com/iamyuen951102/dotfiles.git ./bootstrap.sh
```

### install.sh 做了什么

1. **环境检查** —— 发行版 / 包管理器 / 权限 / 仓库完整性
2. **安装基础包**（按 apt/dnf/pacman/zypper/apk 自动分派）
   `git` `curl` `unzip` `tar` `fzf` `bat` `fd` `ripgrep` `python3`(+venv) `neovim`
3. **安装版本敏感工具**
   - `starship` / `zoxide` / `carapace` —— 官方脚本装到 `~/.local/bin`
   - `nushell` —— 从 GitHub release 下载对应架构的 musl 静态包
   - `fastfetch` —— 优先包管理器，回退 GitHub release
   - `node` —— 检测版本，低于 **22.19.0** 时通过 NodeSource 安装 22.x（pi 的硬性要求）
4. **修正 Debian 命令名** —— `batcat → bat`、`fdfind → fd` 符号链接
5. **安装 pi agent** —— `npm i -g`，无写权限时自动回退 `--prefix ~/.local`
6. **部署配置** —— 备份到 `~/.dotfiles-backup/<时间戳>`
7. **终端配色** —— 自动检测 kitty/wezterm/alacritty/foot/konsole/GNOME Terminal 并写入对应路径
8. **扩展依赖 + 技能环境** —— 同 Windows
9. **生成 shell 集成** —— `init-starship.nu` / `init-zoxide.nu`（含本机路径，不跨机器复用）
10. **自检 + 汇总**

| 参数 | 说明 |
|---|---|
| `--skip-deps` | 只部署配置，不装依赖 |
| `--skip-skills` | 跳过 Python 虚拟环境 |
| `--dry-run` | 只打印操作，不做修改 |
| `--no-backup` | 覆盖配置时不备份 |
| `--terminal=kitty` | 只部署指定终端（kitty/wezterm/alacritty/foot/konsole/gnome-terminal/none） |
| `--with-desktop` | 额外安装 Nerd Font + Catppuccin GTK 主题 |

退出码：`0` 成功 · `2` 有项目失败 · `1` 中断。脚本可重复执行。

### 部署后必须手动完成

首次启动 Pi 前，请手动恢复以下项目。现有同步与安装脚本未覆盖它们，后续备份时也需要单独复制。

| 仓库路径 | 恢复位置 |
|---|---|
| `shared/pi-packages/pi-adaptive-harness/` | `~/.pi/packages/pi-adaptive-harness/` |
| `shared/pi/adaptive-harness/config.json` | `~/.pi/agent/adaptive-harness/config.json` |
| `shared/pi/keybindings.json` | `~/.pi/agent/keybindings.json` |

`settings.json` 中的本地包路径使用 Windows 分隔符。Linux 上请改为 `../packages/pi-adaptive-harness`。含有密钥的 `models.json` 不在备份中，如需自定义模型服务，请在本机重新配置。

```bash
# 1. 登录 pi 的模型供应商（凭据不会被备份）
pi auth login openai-codex
pi auth login deepseek

# 2. 把 nushell 设为默认 shell（可选）
chsh -s "$(command -v nu)"

# 3. 首次启动 pi 会自动安装 settings.json 中声明的 packages
pi
```

- `chrome-devtools` MCP 需要本机安装 Chrome/Chromium
- 终端模拟器里把默认 shell 设为 `nu`
- 重开终端让 PATH 生效

### 终端配色一览（Catppuccin Mocha）

| 终端 | 配置路径 |
|---|---|
| kitty | `~/.config/kitty/kitty.conf` |
| WezTerm | `~/.config/wezterm/wezterm.lua` |
| Alacritty | `~/.config/alacritty/alacritty.toml` |
| foot | `~/.config/foot/foot.ini` |
| Konsole | `~/.local/share/konsole/konsole-catppuccin-mocha.colorscheme` |
| GNOME Terminal | 运行 `linux/terminal/gnome-terminal-catppuccin.sh` |

统一风格：JetBrainsMono Nerd Font 11pt · padding 12 · 透明度 0.95 · 块状光标。

---

## 目标路径对照

| 仓库路径 | Windows | Linux |
|---|---|---|
| `shared/pi/*` | `%USERPROFILE%\.pi\agent\` | `~/.pi/agent/` |
| `shared/starship.toml` | `%USERPROFILE%\.config\` | `~/.config/` |
| `shared/fastfetch/config.jsonc` | `%USERPROFILE%\.config\fastfetch\` | `~/.config/fastfetch/` |
| `windows/nushell/*` | `%APPDATA%\nushell\` | — |
| `windows/windows-terminal/settings.json` | `%LOCALAPPDATA%\Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState\` | — |
| `windows/psmux/.psmux.conf` | `%USERPROFILE%\.psmux.conf` | — |
| `windows/catppuccin-windows/*` | `%USERPROFILE%\catppuccin-windows\` | — |
| `linux/nushell/*` | — | `~/.config/nushell/` |
| `linux/terminal/*` | — | 见上表 |

---

## 日常同步

### 本机 → 仓库 → GitHub

```powershell
# Windows
cd $env:USERPROFILE\dotfiles
.\sync.ps1              # 复制最新配置并提交
.\sync.ps1 -Push        # 提交并推送
```

```bash
# Linux
cd ~/dotfiles
./sync.sh               # 同步并提交
./sync.sh --push        # 提交并推送
```

### 还原到本机

```powershell
.\apply.ps1             # Windows：自动备份到 .backup-<时间戳> 后覆盖
```

```bash
./install.sh --skip-deps    # Linux：等价还原
```

---

## 未纳入版本控制的内容

属于本机状态或敏感信息，**有意不备份**：

- `pi/auth.json`、`pi/mcp-auth.json` —— API 凭据，需重新登录
- `pi/sessions/` —— 会话历史
- `pi/models-store.json`、`mcp-cache.json`、`web-search-cache/` —— 缓存
- `pi/bin/`、`pi/npm/`、`pi/git/` —— 二进制与依赖
- `node_modules/`、`.venv/`、`__pycache__/` —— 按需重装

> 扩展依赖：进入 `shared/pi/extensions/<name>` 执行 `npm install`
> 技能依赖：`pi/skills/pdf-reader/requirements.txt`（PyMuPDF）

---

## 主题

- **Windows Terminal**：默认 `Catppuccin Mocha`（scheme + tab 主题内嵌在 settings.json），另有 `Tokyo Night` 备选
- **psmux**：`default-shell nu` + Catppuccin Mocha 状态栏 + `extended-keys on`（csi-u）
  > psmux 的 ConPTY 后端不支持关闭自动换行（DECAWM），因此 pi 使用 `tuiMode: regular`；
  > 在 psmux 里用 `pi --tui-mode fullscreen` 会重现重绘错位。
- **Linux 终端**：kitty / WezTerm / Alacritty / foot / Konsole / GNOME Terminal 全部 Catppuccin Mocha
- **Nushell 提示符**：Starship（`shared/starship.toml`，Windows 与 Linux 共用）
- **系统级配色**（可选，修改注册表）：`windows/catppuccin-windows/apply-catppuccin.reg`
- **GTK / 图标 / 字体**（可选）：`linux/desktop/`
