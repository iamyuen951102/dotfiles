#Requires -Version 5.1
<#
.SYNOPSIS
    Apply the local patches in this folder to installed pi git extensions.
.DESCRIPTION
    Idempotent - safe to re-run after every pi upgrade:
      already applied -> skipped (reverse dry-run succeeds)
      applies cleanly -> applied
      conflict        -> warned, nothing modified, exit code 1

    Extension repos live under ~/.pi/agent/git/<host>/<owner>/<repo>.
    Patch file names are matched by repo prefix, e.g.
    pi-interactive-subagents-<topic>.patch -> github.com\HazAT\pi-interactive-subagents
.EXAMPLE
    .\apply-patches.ps1
    .\apply-patches.ps1 -DryRun
#>
param(
    [switch]$DryRun,
    [string]$GitRoot = (Join-Path $env:USERPROFILE '.pi\agent\git')
)

$ErrorActionPreference = 'Stop'
$patchDir = $PSScriptRoot

# patch file name prefix -> extension repo path below $GitRoot
$targets = @{
    'pi-interactive-subagents' = 'github.com\HazAT\pi-interactive-subagents'
}

function Resolve-TargetRepo {
    param([string]$PatchBaseName)

    $best = ''
    foreach ($key in $targets.Keys) {
        if (-not $PatchBaseName.StartsWith("$key-")) { continue }
        if ($key.Length -gt $best.Length) { $best = $key }
    }
    if (-not $best) { return $null }

    return [pscustomobject]@{
        Key  = $best
        Path = (Join-Path $GitRoot $targets[$best])
    }
}

function Invoke-GitQuiet {
    param([string]$Repo, [string[]]$GitArgs)
    & git -C $Repo @GitArgs 2>&1 | Out-Null
    return $LASTEXITCODE
}

Write-Host "==> pi extension patches ($patchDir)"

if (-not (Test-Path $patchDir)) {
    Write-Warning "patch dir missing: $patchDir"
    exit 0
}

$patches = @(Get-ChildItem -Path $patchDir -Filter *.patch -File | Sort-Object Name)
if ($patches.Count -eq 0) {
    Write-Host '  no patches found'
    exit 0
}

$failed = 0
foreach ($patch in $patches) {
    $target = Resolve-TargetRepo $patch.BaseName
    if (-not $target) {
        Write-Warning ("  no mapping  {0}" -f $patch.Name)
        continue
    }

    if (-not (Test-Path (Join-Path $target.Path '.git'))) {
        Write-Warning ("  missing repo {0}" -f $target.Path)
        Write-Host ("               {0} skipped - run pi once so it clones the extension, then re-run" -f $patch.Name)
        continue
    }

    if ((Invoke-GitQuiet -Repo $target.Path -GitArgs @('apply', '--check', '-R', $patch.FullName)) -eq 0) {
        Write-Host ("  ok        already applied  {0}" -f $patch.Name)
        continue
    }

    if ((Invoke-GitQuiet -Repo $target.Path -GitArgs @('apply', '--check', $patch.FullName)) -ne 0) {
        Write-Warning ("  CONFLICT  {0} (upstream changed; re-apply by hand)" -f $patch.Name)
        $failed++
        continue
    }

    if ($DryRun) {
        Write-Host ("  dry-run   would apply      {0}" -f $patch.Name)
        continue
    }

    & git -C $target.Path apply $patch.FullName
    if ($LASTEXITCODE -ne 0) {
        Write-Warning ("  FAILED    {0}" -f $patch.Name)
        $failed++
    } else {
        Write-Host ("  applied   {0}" -f $patch.Name)
    }
}

if ($failed -gt 0) {
    Write-Host '  restart pi to load the patched extension.'
    exit 1
}

Write-Host '  done - restart pi if anything was applied.'
exit 0
