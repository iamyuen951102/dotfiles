#Requires -Version 5.1
<#
.SYNOPSIS
    Restore configs from this dotfiles repo onto the current machine.
.DESCRIPTION
    Existing files are first copied to .backup-<timestamp> next to the repo.
    Credentials (auth.json etc.) are NOT restored - re-login with the relevant tool.
.EXAMPLE
    .\apply.ps1
    .\apply.ps1 -WhatIfOnly
#>
param(
    [switch]$WhatIfOnly
)

$ErrorActionPreference = 'Stop'

$repo = $PSScriptRoot
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $repo ".backup-$stamp"

$pi  = Join-Path $env:USERPROFILE '.pi\agent'
$nu  = Join-Path $env:APPDATA 'nushell'
$wt  = Join-Path $env:LOCALAPPDATA 'Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState'
$cfg = Join-Path $env:USERPROFILE '.config'
$cat = Join-Path $env:USERPROFILE 'catppuccin-windows'

function Backup-Path {
    param([string]$Target)
    if (-not (Test-Path $Target)) { return }
    $rel = $Target -replace '^[A-Za-z]:\\', ''
    $dest = Join-Path $backupRoot $rel
    New-Item -ItemType Directory -Force -Path (Split-Path $dest -Parent) | Out-Null
    Copy-Item $Target $dest -Recurse -Force
    Write-Host ("  backup {0}" -f $Target)
}

function Restore-File {
    param([string]$Src, [string]$DstDir)
    if (-not (Test-Path $Src)) { Write-Warning "missing in repo: $Src"; return }
    $target = Join-Path $DstDir (Split-Path $Src -Leaf)
    Write-Host ("  -> {0}" -f $target)
    if ($WhatIfOnly) { return }
    Backup-Path $target
    New-Item -ItemType Directory -Force -Path $DstDir | Out-Null
    Copy-Item $Src $target -Force
}

function Restore-Tree {
    param([string]$Src, [string]$Dst)
    if (-not (Test-Path $Src)) { Write-Warning "missing in repo: $Src"; return }
    Write-Host ("  -> {0}\" -f $Dst)
    if ($WhatIfOnly) { return }
    if (Test-Path $Dst) { Backup-Path $Dst }
    New-Item -ItemType Directory -Force -Path $Dst | Out-Null
    & robocopy $Src $Dst /E /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed with code $LASTEXITCODE for $Src" }
}

Write-Host "==> restoring from $repo"
if (-not $WhatIfOnly) { Write-Host "backups go to $backupRoot" }

# pi agent
Restore-File (Join-Path $repo 'shared\pi\AGENTS.md')        $pi
Restore-File (Join-Path $repo 'shared\pi\settings.json')    $pi
Restore-File (Join-Path $repo 'shared\pi\mcp.json')         $pi
Restore-File (Join-Path $repo 'shared\pi\mcp-adapter.json') $pi
Restore-Tree (Join-Path $repo 'shared\pi\agents')           (Join-Path $pi 'agents')
Restore-Tree (Join-Path $repo 'shared\pi\extensions')       (Join-Path $pi 'extensions')
Restore-Tree (Join-Path $repo 'shared\pi\skills')           (Join-Path $pi 'skills')

# nushell
Restore-File (Join-Path $repo 'windows\nushell\config.nu') $nu
Restore-File (Join-Path $repo 'windows\nushell\env.nu')    $nu

# Windows Terminal
Restore-File (Join-Path $repo 'windows\windows-terminal\settings.json') $wt

# themes
Restore-File (Join-Path $repo 'shared\starship.toml')          $cfg
Restore-File (Join-Path $repo 'shared\fastfetch\config.jsonc') (Join-Path $cfg 'fastfetch')
Restore-Tree (Join-Path $repo 'windows\catppuccin-windows')    $cat

# psmux (tmux for Windows)
Restore-File (Join-Path $repo 'windows\psmux\.psmux.conf') $env:USERPROFILE

# third-party pi extension patches (idempotent; skips uninstalled extensions)
$patchScript = Join-Path $repo 'shared\pi\patches\apply-patches.ps1'
Write-Host ''
if (Test-Path $patchScript) {
    if ($WhatIfOnly) { & $patchScript -DryRun } else { & $patchScript }
} else {
    Write-Warning "missing: $patchScript"
}

Write-Host ''
Write-Host '==> next steps (not backed up by design)'
Write-Host '  1. pi: re-authenticate (auth.json) and run: cd $env:USERPROFILE\.pi\agent; pi'
Write-Host '  2. npm deps for extensions: cd .pi\agent\extensions\<name>; npm install'
Write-Host '  3. python venv for skills:  cd .pi\agent\skills\pdf-reader; python -m venv .venv; .\.venv\Scripts\pip install -r requirements.txt'
