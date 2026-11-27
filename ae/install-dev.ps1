# Installs the Asena Relight panel for After Effects 2021+ (unsigned dev install).
# Run in PowerShell:  powershell -ExecutionPolicy Bypass -File ae\install-dev.ps1
# Then in AE: Window > Extensions > Asena Relight
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

# Unsigned panels need PlayerDebugMode for each CEP version AE might use.
foreach ($v in 10..12) {
  $key = "HKCU:\Software\Adobe\CSXS.$v"
  if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
  Set-ItemProperty -Path $key -Name PlayerDebugMode -Value '1'
}

$ext = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
New-Item -ItemType Directory -Force $ext | Out-Null
$target = Join-Path $ext 'com.asena.relight'
if (Test-Path $target) { (Get-Item $target).Delete() }  # removes the old link only, never the project
New-Item -ItemType Junction -Path $target -Target $root | Out-Null

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Warning 'Node.js not found on PATH. Install it, or put node.exe in the bin folder next to this repo.'
}
Write-Host "Installed: $target -> $root"
Write-Host 'Restart After Effects, then open Window > Extensions > Asena Relight.'
