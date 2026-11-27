# Installs ASENA Relight for After Effects: the native effect (.aex) and the panel (.zxp).
# Run from the folder holding AsenaRelight.aex and AsenaRelight-AE-*.zxp. Asks for administrator rights once
# (After Effects only loads effects from its Program Files plug-in folder).
#   powershell -ExecutionPolicy Bypass -File install-ae.ps1
param([string]$UserAppData = $env:APPDATA, [switch]$WaitForAE) # -WaitForAE: used by the panel's updater
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  # elevate, passing this user's AppData so the panel lands in the right profile
  $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-UserAppData', "`"$UserAppData`"")
  if ($WaitForAE) { $a += '-WaitForAE' }
  $p = Start-Process powershell -Verb RunAs -Wait -PassThru -ArgumentList $a
  exit $p.ExitCode
}

try {
  if ($WaitForAE) { # the effect file is locked while After Effects runs
    if (Get-Process AfterFX -ErrorAction SilentlyContinue) { Write-Host "ASENA Relight update ready. Close After Effects to finish installing..." }
    while (Get-Process AfterFX -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 2 }
  }
  $aex = Join-Path $here 'AsenaRelight.aex'
  $zxp = Get-ChildItem $here -Filter 'AsenaRelight-AE-*.zxp' | Sort-Object LastWriteTime | Select-Object -Last 1
  if (-not (Test-Path $aex) -or -not $zxp) { throw "AsenaRelight.aex and AsenaRelight-AE-*.zxp must be next to this script." }

  $aes = Get-ChildItem 'C:\Program Files\Adobe' -Directory -Filter 'Adobe After Effects 20*' | Where-Object { [int]($_.Name -replace '\D', '') -ge 2022 }
  if (-not $aes) { throw 'No After Effects 2022 or newer found in C:\Program Files\Adobe.' }
  foreach ($ae in $aes) {
    $dir = Join-Path $ae.FullName 'Support Files\Plug-ins\ASENA'
    New-Item -ItemType Directory -Force $dir | Out-Null
    Copy-Item $aex $dir -Force
    Write-Host "Effect installed: $dir"
  }

  # panel: a signed ZXP is a zip; extract it into the user's CEP extensions folder
  $ext = Join-Path $UserAppData 'Adobe\CEP\extensions\com.asena.relight'
  if (Test-Path $ext) { if ((Get-Item $ext).Attributes -band [IO.FileAttributes]::ReparsePoint) { (Get-Item $ext).Delete() } else { Remove-Item $ext -Recurse -Force } } # a dev link is removed, not followed
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zxp.FullName, $ext)
  Write-Host "Panel installed: $ext"
  Write-Host ''
  Write-Host 'Done. Restart After Effects. Panel: Window > Extensions > Asena Relight. Effect: Effect > ASENA > ASENA Relight.'
} catch {
  Write-Host "Install failed: $($_.Exception.Message)" -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}
Read-Host 'Press Enter to close'
