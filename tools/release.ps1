# Builds a release of Asena Relight for asenatools.com: the desktop app installer and the After Effects bundle,
# plus the update feeds both check. Output mirrors the website, so upload the folder as-is:
#   dist\release\relight\  ->  https://asenatools.com/relight/
#
#   powershell -ExecutionPolicy Bypass -File tools\release.ps1 -Version 0.2.0 -Notes "Faster lights, new looks"
#
# Website download links (stable names, always the newest):
#   https://asenatools.com/relight/AsenaRelight-Setup.exe    (desktop app)
#   https://asenatools.com/relight/AsenaRelight-AE-Setup.exe (After Effects effect + panel installer)
param([Parameter(Mandatory)][string]$Version, [string]$Notes = '', [string]$Out = '')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Version must look like 1.2.3' }
if (-not $Out) { $Out = Join-Path $root 'dist\release' }
$site = Join-Path $Out 'relight'
if (Test-Path $site) { Remove-Item $site -Recurse -Force }
New-Item -ItemType Directory -Force (Join-Path $site 'app'), (Join-Path $site 'ae') | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)

# 1. one version everywhere: panel manifest + app package
$mf = Join-Path $root 'CSXS\manifest.xml'
$x = [IO.File]::ReadAllText($mf) -replace 'ExtensionBundleVersion="[^"]+"', "ExtensionBundleVersion=`"$Version`"" -replace '(<Extension Id="com\.asena\.relight\.panel" Version=")[^"]+"', "`${1}$Version`""
[IO.File]::WriteAllText($mf, $x, $utf8)
$pj = Join-Path $root 'app\package.json'
$p = [IO.File]::ReadAllText($pj) -replace '"version":\s*"[^"]+"', "`"version`": `"$Version`""
[IO.File]::WriteAllText($pj, $p, $utf8)
Write-Host "Version $Version"

# 2. After Effects: one double-click installer (effect + signed panel), with its update feed
& powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "build-ae.ps1")
if ($LASTEXITCODE) { throw "AE build failed" }
$dist = Join-Path $root "dist"
$aeExe = Join-Path $site "ae/AsenaRelight-AE-Setup-$Version.exe"
Copy-Item (Join-Path $dist "AsenaRelight-AE-Setup-$Version.exe") $aeExe
$feed = [ordered]@{ version = $Version; date = (Get-Date).ToString("yyyy-MM-dd"); notes = $Notes; url = "AsenaRelight-AE-Setup-$Version.exe";
  sha256 = (Get-FileHash $aeExe -Algorithm SHA256).Hash.ToLower(); size = (Get-Item $aeExe).Length }
[IO.File]::WriteAllText((Join-Path $site "ae/latest.json"), ($feed | ConvertTo-Json), $utf8)
Copy-Item $aeExe (Join-Path $site "AsenaRelight-AE-Setup.exe")

# 2b. Blender add-on: just the package source (no __pycache__), installable via Preferences > Add-ons > Install
$bl = Join-Path $env:TEMP 'asena-blender'
if (Test-Path $bl) { Remove-Item $bl -Recurse -Force }
New-Item -ItemType Directory (Join-Path $bl 'asena_relight') | Out-Null
Copy-Item (Join-Path $root 'blender\asena_relight\__init__.py') (Join-Path $bl 'asena_relight')
$blZip = Join-Path $site 'asena_relight_blender.zip'
& (Join-Path $env:SystemRoot 'System32\tar.exe') -a -c -f $blZip -C $bl asena_relight
if ($LASTEXITCODE) { throw 'blender zip failed' }
Copy-Item $blZip (Join-Path $dist 'asena_relight_blender.zip') -Force

# 3. desktop app: installer + electron-updater feed (latest.yml)
Push-Location (Join-Path $root 'app')
& npx electron-builder --win nsis --publish never
$code = $LASTEXITCODE; Pop-Location
if ($code) { throw 'app build failed' }
$appOut = Join-Path $dist 'app'
Copy-Item (Join-Path $appOut "AsenaRelight-Setup-$Version.exe"), (Join-Path $appOut "AsenaRelight-Setup-$Version.exe.blockmap"), (Join-Path $appOut 'latest.yml') (Join-Path $site 'app')
Copy-Item (Join-Path $appOut "AsenaRelight-Setup-$Version.exe") (Join-Path $site 'AsenaRelight-Setup.exe')

Write-Host ''
Write-Host "Release $Version ready in $site"
Get-ChildItem $site -Recurse -File | ForEach-Object { '  {0,-48} {1,8:N1} MB' -f $_.FullName.Substring($site.Length + 1), ($_.Length / 1MB) }
Write-Host ''
Write-Host 'Upload the contents of that folder to https://asenatools.com/relight/ (keep the app/ and ae/ subfolders).'
Write-Host 'Installed copies find the update by themselves: the app on its next launch, the AE panel when it opens.'
