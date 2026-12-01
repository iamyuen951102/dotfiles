# dotfiles

Windows 开发环境配置备份 —— pi agent、Nushell、Windows Terminal、颜色主题。

## 目录结构

```
dotfiles/
├── pi/                       # pi coding agent 配置
│   ├── AGENTS.md             # 全局指令（agent 行为规范）
│   ├── settings.json         # 主设置：模型、工具、扩展、观测记忆、guard
│   ├── mcp.json              # MCP 服务器定义
│   ├── mcp-adapter.json      # MCP 适配器设置
│   ├── agents/               # 子代理定义（scout/planner/worker/tester/reviewer/researcher）
│   ├── extensions/           # 扩展源码（已排除 node_modules）
│   └── skills/               # 技能（已排除 .venv / __pycache__）
├── nushell/
│   ├── config.nu             # Nushell 主配置
│   └── env.nu                # 环境变量（EDITOR、starship、zoxide）
├── windows-terminal/
│   └── settings.json         # Windows Terminal 配置 + 自定义配色方案
├── themes/                   # 颜色主题
│   ├── starship.toml         # Starship 提示符（含配色）
│   ├── fastfetch/config.jsonc
│   └── catppuccin-windows/   # Catppuccin 系统级主题脚本
├── apply.ps1                 # 从本仓库还原配置到本机
└── sync.ps1                  # 从本机抓取最新配置到本仓库
```

## 目标路径

| 仓库路径 | 本机路径 |
|---|---|
| `pi/*` | `%USERPROFILE%\.pi\agent\` |
| `nushell/config.nu`, `env.nu` | `%APPDATA%\nushell\` |
| `windows-terminal/settings.json` | `%LOCALAPPDATA%\Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState\` |
| `themes/starship.toml` | `%USERPROFILE%\.config\` |
| `themes/fastfetch/config.jsonc` | `%USERPROFILE%\.config\fastfetch\` |
| `themes/catppuccin-windows/*` | `%USERPROFILE%\catppuccin-windows\` |

## 用法

### 备份（本机 → 仓库 → GitHub）

```powershell
cd $env:USERPROFILE\dotfiles
.\sync.ps1              # 复制最新配置并提交
.\sync.ps1 -Push        # 复制、提交并推送
```

### 还原（仓库 → 本机）

```powershell
cd $env:USERPROFILE\dotfiles
.\apply.ps1             # 先自动备份现有文件到 .backup-<时间戳>，再覆盖
```

## 未纳入版本控制的内容

以下内容属于本机状态或敏感信息，**有意不备份**：

- `pi/auth.json`、`pi/mcp-auth.json` —— API 凭据，请用 `pi` 重新登录或手动配置
- `pi/sessions/` —— 会话历史
- `pi/models-store.json` —— 模型/用量缓存
- `pi/mcp-cache.json`、`pi/web-search-cache/` —— 缓存
- `pi/bin/`、`pi/npm/`、`pi/git/` —— 二进制与依赖
- `node_modules/`、`.venv/`、`__pycache__/` —— 依赖，按需重装

> 技能若依赖 Python 包，参考 `pi/skills/pdf-reader/requirements.txt` 重建虚拟环境。
> pi 扩展若依赖 npm 包，进入对应目录执行 `npm install`。

## 主题

- Windows Terminal：默认 `Catppuccin Mocha`（scheme + tab 主题内嵌在 settings.json），另有 `Tokyo Night` 备选
- 终端字体/外观：padding 12、opacity 95%、acrylic、grayscale 抗锯齿、vintage 光标
- Nushell 提示符：Starship，配置文件由 `env.nu` 中的 `STARSHIP_CONFIG` 指向
