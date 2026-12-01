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
├── sync.ps1                  # 从本机抓取最新配置到本仓库
├── install.ps1               # 一键部署（装依赖 + 部署配置 + 自检）
└── bootstrap.ps1             # 新机器引导（确保 Git → 克隆仓库 → 调 install.ps1）
```

## 在其他 Windows 机器上一键部署

**前提**：Windows 10/11，能访问 GitHub，且你是本私有仓库的所有者。

### 方式 A：一行命令（已有 Git）

```powershell
git clone https://github.com/iamyuen951102/dotfiles.git "$env:USERPROFILE\dotfiles"; & "$env:USERPROFILE\dotfiles\bootstrap.ps1"
```

首次克隆会弹出 Git Credential Manager 窗口，用你的 GitHub 账号登录授权即可。

> 如果提示「禁止运行脚本」，改用：
> `powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\dotfiles\bootstrap.ps1"`

### 方式 B：连 Git 都没有的全新机器

```powershell
winget install -e --id Git.Git --accept-package-agreements --accept-source-agreements
# 重新打开 PowerShell 让 git 进入 PATH，然后执行方式 A
```

或者从仓库网页保存 `bootstrap.ps1` 后运行（脚本会自动用 winget 安装 Git）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1
```

### 脚本会做什么

`install.ps1` 按顺序执行：

1. **环境检查** —— Windows / PowerShell 版本、仓库完整性、是否管理员
2. **安装命令行工具**（winget，缺什么装什么）
   `git` · `nu` · `starship` · `zoxide` · `fzf` · `bat` · `rg` · `carapace` · `fastfetch` · `node`(LTS) · `python`(3.13) · Windows Terminal
3. **安装 pi agent** —— `npm i -g @earendil-works/pi-coding-agent`
4. **部署配置** —— 覆盖前先备份到 `%USERPROFILE%\.dotfiles-backup\<时间戳>`
5. **扩展依赖** —— 对 `pi/extensions/*` 中带 `package.json` 的目录执行 `npm install`
6. **技能环境** —— 为 `pdf-reader` 创建 `.venv` 并安装 `PyMuPDF`
7. **自检** —— 逐项检查 12 个命令与关键配置文件，打印需手动完成的步骤

### 参数

| 参数 | 说明 |
|---|---|
| `-SkipDeps` | 只部署配置，不装任何工具/依赖 |
| `-SkipSkills` | 跳过 Python 虚拟环境创建 |
| `-DryRun` | 只打印将执行的操作，不改动任何文件 |
| `-NoBackup` | 覆盖配置时不备份 |

示例：

```powershell
.\install.ps1 -DryRun          # 先看会做什么
.\install.ps1                  # 正式部署（建议以管理员身份运行）
.\install.ps1 -SkipDeps        # 仅同步配置到已配好的机器
```

脚本可重复执行（幂等）；退出码 `0` 成功、`2` 有项目失败、`1` 中断。

### 部署后必须手动完成

1. 登录 pi 的模型供应商（`auth.json` 不会被备份）：
   ```powershell
   pi auth login openai-codex
   pi auth login deepseek
   ```
2. 首次启动 `pi` 会自动安装 `settings.json` 里声明的 packages
3. `chrome-devtools` MCP 需要本机有 Chrome
4. 重开终端让 PATH 生效；如需将 Windows Terminal 设为默认终端，在 WT 设置 → 启动 中开启
5. 系统级 Catppuccin 配色（可选，会改注册表）：
   ```powershell
   reg import "$env:USERPROFILE\catppuccin-windows\apply-catppuccin.reg"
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

## 日常备份与还原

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
