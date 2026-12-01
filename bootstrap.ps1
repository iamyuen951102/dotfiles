#Requires -Version 5.1
<#
.SYNOPSIS
    新机器引导脚本：确保 Git 可用 → 克隆/更新 dotfiles 仓库 → 运行 install.ps1。

.DESCRIPTION
    在任意 Windows 10/11 机器上运行本脚本，即可自动完成部署。
    仓库为私有仓库，首次克隆时 Git Credential Manager 会弹出浏览器窗口
    要求登录 GitHub（用你自己的账号登录即可）。

    获取本脚本的方式（二选一）：
      A. 浏览器打开仓库网页 → bootstrap.ps1 → 复制内容，保存为 bootstrap.ps1
      B. 复制 README 中给出的单行命令直接运行（无需先下载）

.PARAMETER RepoUrl
    仓库地址，默认 https://github.com/iamyuen951102/dotfiles.git

.PARAMETER InstallDir
    克隆目标目录，默认 %USERPROFILE%\dotfiles

.PARAMETER SkipDeps
    传给 install.ps1：跳过依赖安装，只部署配置。

.PARAMETER SkipSkills
    传给 install.ps1：跳过 Python 虚拟环境创建。

.PARAMETER DryRun
    传给 install.ps1：只打印操作，不做修改。

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1

.EXAMPLE
    .\bootstrap.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$RepoUrl = 'https://github.com/iamyuen951102/dotfiles.git',
    [string]$InstallDir = (Join-Path $env:USERPROFILE 'dotfiles'),
    [switch]$SkipDeps,
    [switch]$SkipSkills,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

function Write-Title { param([string]$T) Write-Host ''; Write-Host "==> $T" -ForegroundColor Cyan }
function Write-Ok    { param([string]$T) Write-Host "    [OK]   $T" -ForegroundColor Green }
function Write-Note  { param([string]$T) Write-Host "    [..]   $T" -ForegroundColor Gray }
function Write-Warn2 { param([string]$T) Write-Host "    [!!]   $T" -ForegroundColor Yellow }
function Write-Err2  { param([string]$T) Write-Host "    [ERR]  $T" -ForegroundColor Red }

function Update-SessionPath {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user    = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts   = @($machine, $user) | Where-Object { $_ }
    $env:Path = ($parts -join ';')
    $gitCmd = Join-Path ${env:ProgramFiles} 'Git\cmd'
    if ((Test-Path $gitCmd) -and ($env:Path -notlike "*$gitCmd*")) {
        $env:Path = "$env:Path;$gitCmd"
    }
}

Write-Host ''
Write-Host '  dotfiles 引导安装' -ForegroundColor Cyan
Write-Host ('-' * 68) -ForegroundColor DarkGray
Write-Host "  仓库: $RepoUrl" -ForegroundColor DarkGray
Write-Host "  目录: $InstallDir" -ForegroundColor DarkGray

# --- 1. 确保 Git ---
Write-Title '检查 Git'
Update-SessionPath

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Warn2 '未找到 Git，尝试用 winget 安装 ...'
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        Write-Err2 'winget 不可用。请先安装「应用安装程序」与 Git for Windows：'
        Write-Host '         https://git-scm.com/download/win' -ForegroundColor Gray
        exit 1
    }
    if ($DryRun) {
        Write-Note '[dry] winget install --id Git.Git --exact --silent'
    } else {
        & winget install --id Git.Git --exact --source winget --silent `
            --accept-package-agreements --accept-source-agreements *> $null
        Update-SessionPath
    }
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Err2 'Git 安装后当前会话仍不可用，请重新打开 PowerShell 后再次运行本脚本。'
    exit 1
}
Write-Ok ((& git --version) -join '')

# --- 2. 克隆或更新仓库 ---
Write-Title '获取 dotfiles 仓库'

$gitDir = Join-Path $InstallDir '.git'
if (Test-Path $gitDir) {
    Write-Note '仓库已存在，尝试更新 ...'
    if ($DryRun) {
        Write-Note "[dry] git -C $InstallDir pull --ff-only"
    } else {
        & git -C $InstallDir pull --ff-only 2>&1 | ForEach-Object { Write-Host "      $_" -ForegroundColor DarkGray }
        if ($LASTEXITCODE -ne 0) {
            Write-Warn2 '更新失败（可能有本地改动），继续使用现有副本。'
        } else {
            Write-Ok '仓库已更新'
        }
    }
} else {
    if (Test-Path $InstallDir) {
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $bak = "$InstallDir.old-$stamp"
        Write-Warn2 "$InstallDir 已存在且不是 git 仓库，重命名为 $bak"
        if (-not $DryRun) { Rename-Item -Path $InstallDir -NewName (Split-Path $bak -Leaf) }
    }

    Write-Note '克隆中（私有仓库：如弹出 GitHub 登录窗口，请用你的账号登录并授权）...'
    if ($DryRun) {
        Write-Note "[dry] git clone $RepoUrl `"$InstallDir`""
    } else {
        & git clone $RepoUrl $InstallDir 2>&1 | ForEach-Object { Write-Host "      $_" -ForegroundColor DarkGray }
        if ($LASTEXITCODE -ne 0) {
            Write-Host ''
            Write-Err2 '克隆失败。常见原因：'
            Write-Host '      - 未登录 GitHub：在弹出的凭据窗口中登录，或先执行' -ForegroundColor Gray
            Write-Host '          git config --global credential.helper manager' -ForegroundColor Gray
            Write-Host '      - 没有该私有仓库权限：确认使用的是有访问权限的 GitHub 账号' -ForegroundColor Gray
            Write-Host '      - 网络问题：可尝试设置代理后重试' -ForegroundColor Gray
            exit 1
        }
        Write-Ok '仓库已克隆'
    }
}

# --- 3. 交给 install.ps1 ---
$installer = Join-Path $InstallDir 'install.ps1'
if (-not (Test-Path $installer)) {
    if ($DryRun) {
        Write-Note "[dry] 将运行 $installer"
        exit 0
    }
    Write-Err2 "未找到 $installer"
    exit 1
}

Write-Title '开始部署'
$fwd = @()
if ($SkipDeps)   { $fwd += '-SkipDeps' }
if ($SkipSkills) { $fwd += '-SkipSkills' }
if ($DryRun)     { $fwd += '-DryRun' }

if ($DryRun) {
    Write-Note ("[dry] & `"{0}`" {1}" -f $installer, ($fwd -join ' '))
} else {
    & $installer @fwd
}
exit $LASTEXITCODE
