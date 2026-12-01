#Requires -Version 5.1
<#
.SYNOPSIS
    Copy current machine configs into this dotfiles repo, then commit (and optionally push).
.EXAMPLE
    .\sync.ps1
    .\sync.ps1 -Push -Message "update nushell theme"
#>
param(
    [switch]$Push,
    [string]$Message
)

$ErrorActionPreference = 'Stop'

$repo = $PSScriptRoot
$pi   = Join-Path $env:USERPROFILE '.pi\agent'
$nu   = Join-Path $env:APPDATA 'nushell'
$wt   = Join-Path $env:LOCALAPPDATA 'Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState'
$cfg  = Join-Path $env:USERPROFILE '.config'
$cat  = Join-Path $env:USERPROFILE 'catppuccin-windows'

function Sync-File {
    param([string]$Src, [string]$DstDir)
    if (-not (Test-Path $Src)) { Write-Warning "missing: $Src"; return }
    New-Item -ItemType Directory -Force -Path $DstDir | Out-Null
    Copy-Item $Src $DstDir -Force
    Write-Host ("  file  {0}" -f $Src)
}

function Sync-Tree {
    param([string]$Src, [string]$Dst, [string[]]$ExcludeDirs = @(), [string[]]$ExcludeFiles = @())
    if (-not (Test-Path $Src)) { Write-Warning "missing: $Src"; return }
    New-Item -ItemType Directory -Force -Path $Dst | Out-Null
    $rcArgs = @($Src, $Dst, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP')
    if ($ExcludeDirs)  { $rcArgs += '/XD'; $rcArgs += $ExcludeDirs }
    if ($ExcludeFiles) { $rcArgs += '/XF'; $rcArgs += $ExcludeFiles }
    & robocopy @rcArgs | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed with code $LASTEXITCODE for $Src" }
    Write-Host ("  tree  {0}" -f $Src)
}

Write-Host "==> mirroring configs into $repo"

# pi agent
Sync-File (Join-Path $pi 'AGENTS.md')         (Join-Path $repo 'shared\pi')
Sync-File (Join-Path $pi 'settings.json')     (Join-Path $repo 'shared\pi')
Sync-File (Join-Path $pi 'mcp.json')          (Join-Path $repo 'shared\pi')
Sync-File (Join-Path $pi 'mcp-adapter.json')  (Join-Path $repo 'shared\pi')
Sync-Tree (Join-Path $pi 'agents')            (Join-Path $repo 'shared\pi\agents')
Sync-Tree (Join-Path $pi 'extensions')        (Join-Path $repo 'shared\pi\extensions') @('node_modules') @('*.log')
Sync-Tree (Join-Path $pi 'skills')            (Join-Path $repo 'shared\pi\skills') @('.venv', '__pycache__', 'node_modules', '.git') @('*.pyc')

# nushell
Sync-File (Join-Path $nu 'config.nu') (Join-Path $repo 'windows\nushell')
Sync-File (Join-Path $nu 'env.nu')    (Join-Path $repo 'windows\nushell')

# Windows Terminal
Sync-File (Join-Path $wt 'settings.json') (Join-Path $repo 'windows\windows-terminal')

# themes
Sync-File (Join-Path $cfg 'starship.toml')          (Join-Path $repo 'shared')
Sync-File (Join-Path $cfg 'fastfetch\config.jsonc') (Join-Path $repo 'shared\fastfetch')
Sync-Tree $cat (Join-Path $repo 'windows\catppuccin-windows') @() @('backup-*')

# psmux (tmux for Windows)
Sync-File (Join-Path $env:USERPROFILE '.psmux.conf') (Join-Path $repo 'windows\psmux')

# safety net: never stage credentials even if something slipped through
Write-Host '==> guarding secrets'
Push-Location $repo
try {
    git reset -q
    git rm -r -q --cached --ignore-unmatch 'shared/pi/auth.json' 'shared/pi/mcp-auth.json' 2>$null
} finally { Pop-Location }

Write-Host '==> staging'
git -C $repo add -A

$status = git -C $repo status --porcelain
if (-not $status) {
    Write-Host 'Nothing to commit - configs already up to date.'
    if ($Push) { git -C $repo push }
    return
}

if (-not $Message) {
    $Message = 'chore: sync dotfiles {0}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm')
}

git -C $repo commit -q -m $Message
Write-Host ("Committed: {0}" -f $Message)

if ($Push) {
    git -C $repo push
    Write-Host 'Pushed to origin.'
} else {
    Write-Host 'Run ".\sync.ps1 -Push" to push to GitHub.'
}
