# pi 扩展补丁

对第三方 pi 扩展的本地修复，以 `git apply` 补丁形式备份。
扩展本体不纳入本仓库（由 pi 通过 `git:` 包安装到 `~/.pi/agent/git/github.com/<owner>/<repo>`）。

## 补丁列表

| 补丁 | 目标 | 上游版本 | 作用 |
|---|---|---|---|
| `pi-interactive-subagents-crlf-frontmatter.patch` | `pi-extension/subagents/index.ts` | v3.7.2 | 兼容 CRLF 的 agent frontmatter 解析（Windows 上 `agents/*.md` 为 CRLF 时 frontmatter 匹配失败） |
| `pi-interactive-subagents-win32-psmux-nushell.patch` | `pi-extension/subagents/cmux.ts` | v3.7.2 | 让 subagent 能在 psmux（Nushell pane）下启动：绝对路径 bash + shell 感知调用前缀 + 脚本内补 MSYS PATH |

## 自动化（推荐）

补丁由脚本统一应用，幂等，可反复执行：

```powershell
# Windows (PowerShell 5.1+)
.\shared\pi\patches\apply-patches.ps1            # 应用
.\shared\pi\patches\apply-patches.ps1 -DryRun    # 只检查
```

```bash
# Linux / macOS / git-bash
./shared/pi/patches/apply-patches.sh              # 应用
./shared/pi/patches/apply-patches.sh --dry-run    # 只检查
```

行为与退出码：

| 状态 | 输出 | 动作 |
|---|---|---|
| 已应用 | `ok  already applied` | 跳过 |
| 可干净应用 | `applied` | `git apply` |
| 上游已变更 | `CONFLICT` | 不改动，退出码 1 |
| 扩展仓库未安装 | `missing repo` | 跳过（首次启动 pi 克隆扩展后再跑） |

自动调用点：`apply.ps1`（恢复配置后）、`install.ps1` / `install.sh`（部署配置后）。两处都会在扩展尚未安装时安全跳过。扩展升级后（pi 自动 `git pull`）重跑一次即可。

## 手动应用

补丁相对扩展仓库根目录（`-p1`）生成：

```bash
cd ~/.pi/agent/git/github.com/HazAT/pi-interactive-subagents
git apply ~/dotfiles/shared/pi/patches/<name>.patch
```

应用前先确认工作区干净或已知改动，应用后**重启 pi** 才会重新加载扩展。

## 校验

```bash
# 补丁与当前工作区一致（已应用状态）
git apply --check -R ~/dotfiles/shared/pi/patches/<name>.patch

# 补丁可干净应用（未应用状态）
git apply --check ~/dotfiles/shared/pi/patches/<name>.patch
```

## win32-psmux-nushell 补丁说明

### 现象

psmux 的 `default-shell` 为 `nu` 时，subagent 分屏启动即在 pane 里失败：

```
× Command `bash` not found
  help: Did you mean `hash`?
```

换成 `bash.exe` 后仍失败，因为 pane 继承的 PATH 缺 MSYS coreutils 目录：

```
pi: line 2: sed: command not found
Error: Cannot find module 'C:\Program Files\Git\node_modules\...'
```

### 修复内容

1. `resolveWin32Bash()`：按候选路径（`Git\{usr\bin,bin}\bash.exe` 及 x86 变体）与 `process.env.PATH` 扫描解析 bash 绝对路径。
2. `win32ShellPrefix()`：读取 `tmux show -g default-shell` 决定调用语法 —— Nushell 用 `^'C:/.../bash.exe'`（裸引号路径在 nu 中是 parser error），pwsh 用 `& '...'`，其余裸写。
3. `MSYS_PATH_PREAMBLE`：win32 生成的启动脚本开头去重前置 `/usr/bin:/usr/local/bin:/mingw64/bin`，让 npm 的 `pi` bash wrapper 能用到 `sed`/`dirname`/`uname`。

### 已知局限

- 前缀按 `default-shell` 推断；若手动把该 pane 换成其它 shell，会得到 parse 错误（不会静默错）。
- 补丁仅影响 `sendLongCommand` 的调用方式，非 win32 平台行为不变。

### 升级注意

扩展更新（> v3.7.2）后补丁可能冲突。冲突时以新版上方代码为基准重新应用，并跑一次真实 subagent 冒烟测试确认分屏内出现 `^'C:/.../bash.exe' '...sh'`。
