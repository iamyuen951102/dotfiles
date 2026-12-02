#Requires -Version 5.1
<#
.SYNOPSIS
    一键部署 Windows 开发环境配置：pi agent + Nushell + Windows Terminal + 颜色主题。

.DESCRIPTION
    在任意一台 Windows 10/11 机器上运行本脚本即可：
      1. 用 winget 安装缺失的命令行工具（git / nu / starship / zoxide / fzf / bat / rg / carapace / fastfetch / psmux / node / python / Windows Terminal）
      2. 全局安装 pi coding agent (npm)
      3. 把本仓库的配置部署到用户目录（已存在的文件先备份）
      4. 安装 pi 扩展的 npm 依赖、创建 pdf-reader 技能的 Python 虚拟环境
      5. 运行自检并打印需要手动完成的步骤（登录 pi 等）

    建议以管理员身份运行，否则部分系统级工具（Node.js 等）可能安装失败。

.PARAMETER SkipDeps
    跳过 winget / npm / pip 依赖安装，只部署配置文件。

.PARAMETER SkipSkills
    跳过 Python 虚拟环境的创建（pdf-reader 技能）。

.PARAMETER DryRun
    只打印将要执行的操作，不做任何修改。

.PARAMETER NoBackup
    覆盖已存在的配置时不备份（不建议）。

.EXAMPLE
    .\install.ps1

.EXAMPLE
    .\install.ps1 -DryRun

.EXAMPLE
    .\install.ps1 -SkipDeps
#>
[CmdletBinding()]
param(
    [switch]$SkipDeps,
    [switch]$SkipSkills,
    [switch]$DryRun,
    [switch]$NoBackup
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# 全局状态
# ---------------------------------------------------------------------------
$RepoRoot   = $PSScriptRoot
$PiAgentDir = Join-Path $env:USERPROFILE '.pi\agent'
$NuDir      = Join-Path $env:APPDATA 'nushell'
$ConfigDir  = Join-Path $env:USERPROFILE '.config'
$Catppuccin = Join-Path $env:USERPROFILE 'catppuccin-windows'
$Stamp      = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupRoot = Join-Path $env:USERPROFILE ".dotfiles-backup\$Stamp"

$script:Failures = New-Object System.Collections.ArrayList
$script:Manual   = New-Object System.Collections.ArrayList

# ---------------------------------------------------------------------------
# 输出辅助
# ---------------------------------------------------------------------------
function Write-Title {
    param([string]$Text)
    Write-Host ''
    Write-Host "==> $Text" -ForegroundColor Cyan
}
function Write-Ok    { param([string]$T) Write-Host "    [OK]   $T" -ForegroundColor Green }
function Write-Skip  { param([string]$T) Write-Host "    [--]   $T" -ForegroundColor DarkGray }
function Write-Note  { param([string]$T) Write-Host "    [..]   $T" -ForegroundColor Gray }
function Write-Warn2 { param([string]$T) Write-Host "    [!!]   $T" -ForegroundColor Yellow }
function Write-Err2  { param([string]$T) Write-Host "    [ERR]  $T" -ForegroundColor Red }
function Write-Dry   { param([string]$T) Write-Host "    [dry]  $T" -ForegroundColor Magenta }

function Add-Failure {
    param([string]$What)
    [void]$script:Failures.Add($What)
}
function Add-Manual {
    param([string]$What)
    [void]$script:Manual.Add($What)
}

# ---------------------------------------------------------------------------
# 通用工具
# ---------------------------------------------------------------------------
function Test-Command {
    param([string]$Name)
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Update-SessionPath {
    # winget 安装后可执行文件已在磁盘上，但当前进程的 PATH 还是旧的
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user    = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts   = @($machine, $user) | Where-Object { $_ }
    $env:Path = ($parts -join ';')
    # 常见的用户级安装位置兜底
    $extra = @(
        (Join-Path $env:APPDATA 'npm'),
        (Join-Path $env:LOCALAPPDATA 'Programs\nu\bin'),
        (Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps'),
        (Join-Path $env:USERPROFILE '.cargo\bin')
    )
    foreach ($p in $extra) {
        if ((Test-Path $p) -and ($env:Path -notlike "*$p*")) {
            $env:Path = "$env:Path;$p"
        }
    }
}

function Invoke-Native {
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [string[]]$Arguments = @(),
        [switch]$Quiet
    )
    if ($DryRun) {
        Write-Dry ("{0} {1}" -f $FilePath, ($Arguments -join ' '))
        return 0
    }
    if ($Quiet) {
        & $FilePath @Arguments *> $null
    } else {
        & $FilePath @Arguments 2>&1 | ForEach-Object { Write-Host "      $_" -ForegroundColor DarkGray }
    }
    return $LASTEXITCODE
}

function Install-WingetPackage {
    param([string]$Id, [string]$Label)

    if (-not (Test-Command 'winget')) {
        Add-Failure ($Label + ' (winget 不可用，请手动安装)')
        Write-Err2 "$Label：winget 不可用"
        return $false
    }

    if ($DryRun) {
        Write-Dry "winget install --id $Id --exact --silent"
        return $true
    }

    Write-Note "winget install $Id ..."
    $common = @(
        'install', '--id', $Id, '--exact', '--source', 'winget',
        '--accept-package-agreements', '--accept-source-agreements'
    )
    & winget @common '--silent' *> $null
    if ($LASTEXITCODE -ne 0) {
        # 部分安装包不支持 --silent，退回交互式
        & winget @common *> $null
    }
    $code = $LASTEXITCODE
    Update-SessionPath

    if ($code -eq 0) {
        Write-Ok "$Label 已安装"
        return $true
    }
    Write-Err2 "$Label 安装失败 (winget exit $code)"
    Add-Failure "$Label (winget id: $Id)"
    return $false
}

# ---------------------------------------------------------------------------
# 0. 环境检查
# ---------------------------------------------------------------------------
function Invoke-Preflight {
    Write-Title '环境检查'

    if ($env:OS -ne 'Windows_NT') {
        throw '本脚本仅支持 Windows。'
    }
    Write-Ok "Windows: $([Environment]::OSVersion.VersionString)"

    $psVer = $PSVersionTable.PSVersion
    if ($psVer -lt [version]'5.1') {
        throw "需要 PowerShell 5.1 或更高版本，当前 $psVer"
    }
    Write-Ok "PowerShell: $psVer"

    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
    $script:IsAdmin = $isAdmin
    if ($isAdmin) {
        Write-Ok '已以管理员身份运行'
    } else {
        Write-Warn2 '未以管理员身份运行 —— Node.js / Python 等系统级安装可能失败'
    }

    if (-not (Test-Path (Join-Path $RepoRoot 'shared\pi\settings.json'))) {
        throw "未找到仓库内容（$RepoRoot\shared\pi\settings.json）。请在 dotfiles 仓库根目录运行本脚本。"
    }
    Write-Ok "配置仓库: $RepoRoot"

    if ($DryRun) {
        Write-Warn2 '当前为 DryRun 模式：只打印操作，不做任何修改'
    }
}

# ---------------------------------------------------------------------------
# 1. 安装命令行工具
# ---------------------------------------------------------------------------
function Invoke-Dependencies {
    Write-Title '安装命令行工具 (winget)'

    if ($SkipDeps) {
        Write-Skip '已指定 -SkipDeps，跳过'
        return
    }

    # command = 用于检测的命令；id = winget 包标识
    $tools = @(
        @{ Cmd = 'git';       Id = 'Git.Git';                   Label = 'Git' }
        @{ Cmd = 'nu';        Id = 'Nushell.Nushell';           Label = 'Nushell' }
        @{ Cmd = 'starship';  Id = 'Starship.Starship';         Label = 'Starship' }
        @{ Cmd = 'zoxide';    Id = 'ajeetdsouza.zoxide';        Label = 'zoxide' }
        @{ Cmd = 'fzf';       Id = 'junegunn.fzf';              Label = 'fzf' }
        @{ Cmd = 'bat';       Id = 'sharkdp.bat';               Label = 'bat' }
        @{ Cmd = 'rg';        Id = 'BurntSushi.ripgrep.MSVC';   Label = 'ripgrep' }
        @{ Cmd = 'carapace';  Id = 'rsteube.Carapace';          Label = 'Carapace' }
        @{ Cmd = 'fastfetch'; Id = 'Fastfetch-cli.Fastfetch';   Label = 'fastfetch' }
        @{ Cmd = 'psmux';     Id = 'marlocarlo.psmux';          Label = 'psmux (tmux for Windows)' }
        @{ Cmd = 'node';      Id = 'OpenJS.NodeJS.LTS';         Label = 'Node.js LTS' }
        @{ Cmd = 'python';    Id = 'Python.Python.3.13';        Label = 'Python 3.13' }
    )

    foreach ($t in $tools) {
        Update-SessionPath
        if (Test-Command $t.Cmd) {
            Write-Skip ("{0} 已安装" -f $t.Label)
            continue
        }
        [void](Install-WingetPackage -Id $t.Id -Label $t.Label)
    }

    # Windows Terminal：用包目录是否存在来判断，而不是命令
    $wtCandidates = @(
        (Join-Path $env:LOCALAPPDATA 'Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState'),
        (Join-Path $env:LOCALAPPDATA 'Microsoft\Windows Terminal')
    )
    if ($wtCandidates | Where-Object { Test-Path $_ }) {
        Write-Skip 'Windows Terminal 已安装'
    } else {
        [void](Install-WingetPackage -Id 'Microsoft.WindowsTerminal' -Label 'Windows Terminal')
    }

    # 刷新后可能新增了 python / node，告知用户
    Update-SessionPath
}

# ---------------------------------------------------------------------------
# 2. 安装 pi agent
# ---------------------------------------------------------------------------
function Invoke-PiInstall {
    Write-Title '安装 pi coding agent'

    if ($SkipDeps) {
        Write-Skip '已指定 -SkipDeps，跳过'
        return
    }

    if (-not (Test-Command 'node')) {
        Write-Err2 '未找到 node，跳过 pi 安装'
        Add-Failure 'pi coding agent (缺少 Node.js)'
        return
    }
    Write-Ok ("node {0}" -f (& node --version))

    if (Test-Command 'pi') {
        Write-Skip ("pi 已安装 ({0})" -f (& pi --version 2>$null))
        Write-Note '如需升级：npm install -g @earendil-works/pi-coding-agent@latest'
        return
    }

    $code = Invoke-Native -FilePath 'npm' -Arguments @('install', '-g', '@earendil-works/pi-coding-agent') -Quiet
    Update-SessionPath
    if ($code -eq 0 -and (Test-Command 'pi')) {
        Write-Ok ("pi 已安装 ({0})" -f (& pi --version 2>$null))
    } elseif ($code -eq 0 -and $DryRun) {
        Write-Ok 'pi（DryRun 未实际安装）'
    } else {
        Write-Err2 "pi 安装失败 (exit $code)"
        Add-Failure 'pi coding agent (npm install -g @earendil-works/pi-coding-agent)'
    }
}

# ---------------------------------------------------------------------------
# 3. 部署配置文件
# ---------------------------------------------------------------------------
function Backup-Existing {
    param([string]$Target)
    if ($NoBackup) { return }
    if (-not (Test-Path $Target)) { return }

    $rel  = $Target -replace '^[A-Za-z]:\\', ''
    $dest = Join-Path $BackupRoot $rel
    $parent = Split-Path $dest -Parent
    if (-not (Test-Path $parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    Copy-Item $Target $dest -Recurse -Force
    Write-Note ("已备份 {0}" -f $Target)
}

function Deploy-File {
    param([string]$Source, [string]$TargetDir)
    if (-not (Test-Path $Source)) {
        Write-Warn2 "仓库中缺少 $Source"
        return
    }
    $target = Join-Path $TargetDir (Split-Path $Source -Leaf)
    if ($DryRun) {
        Write-Dry "复制 $Source -> $target"
        return
    }
    Backup-Existing $target
    if (-not (Test-Path $TargetDir)) {
        New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
    }
    Copy-Item $Source $target -Force
    Write-Ok $target
}

function Deploy-Tree {
    param([string]$Source, [string]$Target)
    if (-not (Test-Path $Source)) {
        Write-Warn2 "仓库中缺少 $Source"
        return
    }
    if ($DryRun) {
        Write-Dry "同步目录 $Source -> $Target"
        return
    }
    Backup-Existing $Target
    if (-not (Test-Path $Target)) {
        New-Item -ItemType Directory -Force -Path $Target | Out-Null
    }
    & robocopy $Source $Target /E /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) {
        Write-Err2 "robocopy 失败 (code $LASTEXITCODE): $Source"
        Add-Failure "部署 $Target"
        return
    }
    Write-Ok $Target
}

function Resolve-WindowsTerminalDir {
    $store = Join-Path $env:LOCALAPPDATA 'Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState'
    $prev  = Join-Path $env:LOCALAPPDATA 'Packages\Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe\LocalState'
    $loose = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows Terminal'

    foreach ($p in @($store, $prev, $loose)) {
        if (Test-Path $p) { return $p }
    }
    # 都没找到：按 Store 版路径创建，WT 首次启动会读取它
    return $store
}

function Invoke-DeployConfigs {
    Write-Title '部署配置文件'

    if (-not $DryRun -and -not $NoBackup) {
        Write-Note "原有配置将备份到 $BackupRoot"
    }

    # --- pi agent ---
    Deploy-File (Join-Path $RepoRoot 'shared\pi\AGENTS.md')        $PiAgentDir
    Deploy-File (Join-Path $RepoRoot 'shared\pi\settings.json')    $PiAgentDir
    Deploy-File (Join-Path $RepoRoot 'shared\pi\mcp.json')         $PiAgentDir
    Deploy-File (Join-Path $RepoRoot 'shared\pi\mcp-adapter.json') $PiAgentDir
    Deploy-Tree (Join-Path $RepoRoot 'shared\pi\agents')           (Join-Path $PiAgentDir 'agents')
    Deploy-Tree (Join-Path $RepoRoot 'shared\pi\extensions')       (Join-Path $PiAgentDir 'extensions')
    Deploy-Tree (Join-Path $RepoRoot 'shared\pi\skills')           (Join-Path $PiAgentDir 'skills')

    # --- Nushell ---
    Deploy-File (Join-Path $RepoRoot 'windows\nushell\config.nu') $NuDir
    Deploy-File (Join-Path $RepoRoot 'windows\nushell\env.nu')    $NuDir

    # --- Windows Terminal ---
    $wtDir = Resolve-WindowsTerminalDir
    Deploy-File (Join-Path $RepoRoot 'windows\windows-terminal\settings.json') $wtDir

    # --- 主题 ---
    Deploy-File (Join-Path $RepoRoot 'shared\starship.toml')          $ConfigDir
    Deploy-File (Join-Path $RepoRoot 'shared\fastfetch\config.jsonc') (Join-Path $ConfigDir 'fastfetch')
    Deploy-Tree (Join-Path $RepoRoot 'windows\catppuccin-windows')    $Catppuccin

    # --- psmux (tmux for Windows) ---
    Deploy-File (Join-Path $RepoRoot 'windows\psmux\.psmux.conf') $env:USERPROFILE
}

# ---------------------------------------------------------------------------
# 4. 扩展依赖 / 技能环境
# ---------------------------------------------------------------------------
function Invoke-ExtensionDeps {
    Write-Title '安装 pi 扩展依赖 (npm)'

    if ($SkipDeps) {
        Write-Skip '已指定 -SkipDeps，跳过'
        return
    }
    if (-not (Test-Command 'npm')) {
        Write-Err2 '未找到 npm，跳过扩展依赖安装'
        Add-Failure 'pi 扩展 npm 依赖'
        return
    }

    $extDir = Join-Path $PiAgentDir 'extensions'
    if (-not (Test-Path $extDir)) {
        Write-Warn2 '未找到扩展目录，跳过'
        return
    }

    foreach ($ext in (Get-ChildItem $extDir -Directory)) {
        $pkg = Join-Path $ext.FullName 'package.json'
        if (-not (Test-Path $pkg)) { continue }

        if (Test-Path (Join-Path $ext.FullName 'node_modules')) {
            Write-Skip ("{0} 依赖已存在" -f $ext.Name)
            continue
        }
        if ($DryRun) {
            Write-Dry ("npm install  (在 {0})" -f $ext.FullName)
            continue
        }

        Write-Note ("npm install  {0}" -f $ext.Name)
        Push-Location $ext.FullName
        try {
            & npm install --no-audit --no-fund *> $null
            $code = $LASTEXITCODE
        } finally {
            Pop-Location
        }
        if ($code -eq 0) {
            Write-Ok ("{0} 依赖安装完成" -f $ext.Name)
        } else {
            Write-Err2 ("{0} 依赖安装失败 (npm exit {0})" -f $ext.Name)
            Add-Failure ("扩展依赖: " + $ext.Name)
        }
    }
}

function Invoke-PatchExtensions {
    Write-Title '应用 pi 扩展补丁'

    $patchScript = Join-Path $RepoRoot 'shared\pi\patches\apply-patches.ps1'
    if (-not (Test-Path $patchScript)) {
        Write-Skip '未找到补丁脚本，跳过'
        return
    }

    if ($DryRun) { & $patchScript -DryRun } else { & $patchScript }
    if ($LASTEXITCODE -eq 0) {
        Write-Ok '扩展补丁已就绪'
    } else {
        Write-Warn2 '存在冲突补丁，需手动处理'
        Add-Failure 'pi 扩展补丁'
    }
}

function Invoke-SkillEnvs {
    Write-Title '创建技能 Python 环境'

    if ($SkipDeps -or $SkipSkills) {
        Write-Skip '已跳过'
        return
    }
    if (-not (Test-Command 'python')) {
        Write-Warn2 '未找到 python，跳过（安装后可手动重建：见 README）'
        Add-Manual 'pdf-reader 技能虚拟环境（需 Python）'
        return
    }

    $skill = Join-Path $PiAgentDir 'skills\pdf-reader'
    $req   = Join-Path $skill 'requirements.txt'
    if (-not (Test-Path $req)) {
        Write-Skip 'pdf-reader 技能不存在，跳过'
        return
    }

    $venv = Join-Path $skill '.venv'
    if (Test-Path (Join-Path $venv 'Scripts\python.exe')) {
        Write-Skip 'pdf-reader .venv 已存在'
        return
    }
    if ($DryRun) {
        Write-Dry "python -m venv $venv; pip install -r requirements.txt"
        return
    }

    Write-Note '创建虚拟环境 ...'
    & python -m venv $venv *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Err2 'venv 创建失败'
        Add-Failure 'pdf-reader 虚拟环境'
        return
    }

    $vpy = Join-Path $venv 'Scripts\python.exe'
    Write-Note '安装 PyMuPDF ...'
    & $vpy -m pip install --quiet --upgrade pip *> $null
    & $vpy -m pip install --quiet -r $req *> $null
    if ($LASTEXITCODE -eq 0) {
        Write-Ok 'pdf-reader 环境就绪'
    } else {
        Write-Err2 'pip 安装失败'
        Add-Failure 'pdf-reader 依赖 (PyMuPDF)'
    }
}

# ---------------------------------------------------------------------------
# 5. 自检与收尾
# ---------------------------------------------------------------------------
function Invoke-Verify {
    Write-Title '环境自检'
    Update-SessionPath

    $checks = @(
        @{ Cmd = 'git';       Label = 'Git' }
        @{ Cmd = 'nu';        Label = 'Nushell' }
        @{ Cmd = 'starship';  Label = 'Starship' }
        @{ Cmd = 'zoxide';    Label = 'zoxide' }
        @{ Cmd = 'fzf';       Label = 'fzf' }
        @{ Cmd = 'bat';       Label = 'bat' }
        @{ Cmd = 'rg';        Label = 'ripgrep' }
        @{ Cmd = 'carapace';  Label = 'Carapace' }
        @{ Cmd = 'fastfetch'; Label = 'fastfetch' }
        @{ Cmd = 'node';      Label = 'Node.js' }
        @{ Cmd = 'python';    Label = 'Python' }
        @{ Cmd = 'pi';        Label = 'pi agent' }
    )

    foreach ($c in $checks) {
        if (Test-Command $c.Cmd) {
            Write-Ok $c.Label
        } else {
            Write-Warn2 ("{0} 未就绪（可能需要重新打开终端）" -f $c.Label)
        }
    }

    $wtDir = Resolve-WindowsTerminalDir
    if (Test-Path (Join-Path $wtDir 'settings.json')) {
        Write-Ok 'Windows Terminal 配置'
    } else {
        Write-Warn2 'Windows Terminal 配置未写入（安装后重新运行本脚本）'
    }

    if (Test-Path (Join-Path $PiAgentDir 'settings.json')) {
        Write-Ok 'pi 配置'
    }

    if (Test-Path (Join-Path $env:USERPROFILE '.psmux.conf')) {
        Write-Ok 'psmux 配置'
    }
}

function Show-Summary {
    Write-Host ''
    Write-Host ('=' * 68) -ForegroundColor Cyan
    Write-Host ' 部署结果' -ForegroundColor Cyan
    Write-Host ('=' * 68) -ForegroundColor Cyan

    if ($script:Failures.Count -eq 0) {
        Write-Host '  所有自动步骤均已成功。' -ForegroundColor Green
    } else {
        Write-Host '  以下项目需要处理：' -ForegroundColor Yellow
        foreach ($f in $script:Failures) { Write-Host "   - $f" -ForegroundColor Yellow }
        if (-not $script:IsAdmin) {
            Write-Host '   提示：以管理员身份重新运行本脚本可解决多数安装失败。' -ForegroundColor DarkYellow
        }
    }

    if (-not $NoBackup -and -not $DryRun -and (Test-Path $BackupRoot)) {
        Write-Host ''
        Write-Host "  原有配置已备份到：$BackupRoot" -ForegroundColor DarkGray
    }

    Write-Host ''
    Write-Host ' 还需要手动完成（本脚本不会代替你做）：' -ForegroundColor Cyan
    Write-Host '  1. 登录 pi 的模型供应商（凭据不会被备份）：' -ForegroundColor White
    Write-Host '       pi auth login openai-codex     # ChatGPT 订阅' -ForegroundColor Gray
    Write-Host '       pi auth login deepseek         # 如使用 DeepSeek' -ForegroundColor Gray
    Write-Host '  2. 首次启动 pi 会自动安装 settings.json 中声明的 packages' -ForegroundColor White
    Write-Host '       （npm:context-mode / pi-web-access / pi-mcp-adapter / plannotator' -ForegroundColor Gray
    Write-Host '        / pi-observational-memory / pi-interactive-subagents）' -ForegroundColor Gray
    Write-Host '  3. chrome-devtools MCP 需要本机安装 Chrome（npx 会按需拉取）' -ForegroundColor White
    Write-Host '  4. 关闭并重新打开终端，让 PATH 与新配置生效；' -ForegroundColor White
    Write-Host '     如需把 Windows Terminal 设为默认终端，在 WT 设置 → 启动 中修改' -ForegroundColor Gray
    Write-Host '  5. 系统级 Catppuccin 配色（可选，改注册表）：' -ForegroundColor White
    Write-Host "       reg import `"$Catppuccin\apply-catppuccin.reg`"" -ForegroundColor Gray

    if ($script:Manual.Count -gt 0) {
        Write-Host ''
        Write-Host ' 额外待办：' -ForegroundColor Cyan
        foreach ($m in $script:Manual) { Write-Host "   - $m" -ForegroundColor Yellow }
    }

    Write-Host ''
}

# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
Write-Host ''
Write-Host '  dotfiles 一键部署（pi agent / Nushell / Windows Terminal / 主题）' -ForegroundColor Cyan
Write-Host ('-' * 68) -ForegroundColor DarkGray

try {
    Invoke-Preflight
    Update-SessionPath
    Invoke-Dependencies
    Invoke-PiInstall
    Invoke-DeployConfigs
    Invoke-ExtensionDeps
    Invoke-PatchExtensions
    Invoke-SkillEnvs
    Invoke-Verify
    Show-Summary
} catch {
    Write-Host ''
    Write-Err2 $_.Exception.Message
    Write-Host ''
    Write-Host ' 部署中断。请修正上述问题后重新运行（脚本可重复执行）。' -ForegroundColor Yellow
    exit 1
}

if ($script:Failures.Count -gt 0) { exit 2 }
exit 0
