# Restore the Windows accent color / personalization to its original state.
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path

reg import (Join-Path $dir 'revert-catppuccin.reg')
if (Test-Path (Join-Path $dir 'backup-Custom.theme')) {
    Copy-Item (Join-Path $dir 'backup-Custom.theme') "$env:LOCALAPPDATA\Microsoft\Windows\Themes\Custom.theme" -Force
    Write-Host "restored Custom.theme"
}
Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3
Start-Process explorer.exe
Write-Host "accent color reverted; explorer restarted"
