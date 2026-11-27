# Builds and signs the After Effects extension: dist\AsenaRelight-AE-<version>.zxp
#   powershell -ExecutionPolicy Bypass -File tools\build-ae.ps1            # build + sign
#   powershell -ExecutionPolicy Bypass -File tools\build-ae.ps1 -Install   # + install with Adobe's installer
param([switch]$Install)
$ErrorActionPreference = 'Stop'
$root  = Split-Path $PSScriptRoot -Parent
$dist  = Join-Path $root 'dist'
$stage = Join-Path $dist 'ae-stage'
$sign  = Join-Path $PSScriptRoot 'zxpsign'
$tool  = Join-Path $sign 'ZXPSignCmd.exe'
$version = ([xml](Get-Content (Join-Path $root 'CSXS\manifest.xml'))).ExtensionManifest.ExtensionBundleVersion

function Copy-Tree($from, $to, [string[]]$excludeDirs = @(), [string[]]$excludeFiles = @()) {
  $args = @($from, $to, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP')
  if ($excludeDirs) { $args += '/XD'; $args += $excludeDirs }
  if ($excludeFiles) { $args += '/XF'; $args += $excludeFiles }
  & robocopy @args | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "copy failed: $from" }   # robocopy: 0-7 = success
}

Write-Host "Staging Asena Relight $version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null
Copy-Tree (Join-Path $root 'CSXS') (Join-Path $stage 'CSXS')
Copy-Tree (Join-Path $root 'web')  (Join-Path $stage 'web') -excludeDirs @('test')
Copy-Tree (Join-Path $root 'ae')   (Join-Path $stage 'ae')  -excludeDirs @('test') -excludeFiles @('install-dev.ps1')
# engine: code, models and Windows-only runtime binaries
$eng = Join-Path $stage 'engine'
Copy-Tree (Join-Path $root 'engine') $eng -excludeDirs @('test', 'darwin', 'linux', '.bin') -excludeFiles @('*.md', '*.map', '*.d.ts')
# bundled Node, so the panel never depends on a system install
New-Item -ItemType Directory -Force (Join-Path $stage 'bin') | Out-Null
Copy-Item (Get-Command node).Source (Join-Path $stage 'bin\node.exe')
$mb = [math]::Round(((Get-ChildItem $stage -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)
Write-Host "Staged $mb MB"

# self-signed certificate, created once and kept next to the signing tool (never shipped)
$cert = Join-Path $sign 'asena-relight.p12'
$pwFile = Join-Path $sign 'cert-password.txt'
if (-not (Test-Path $cert)) {
  $pw = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
  Set-Content -Path $pwFile -Value $pw -NoNewline
  & $tool -selfSignedCert US NY Asena 'Asena Relight' $pw $cert | Out-Null
  if (-not (Test-Path $cert)) { throw 'certificate creation failed' }
  Write-Host 'Created signing certificate'
}
$pw = Get-Content $pwFile -Raw

$zxp = Join-Path $dist "AsenaRelight-AE-$version.zxp"
if (Test-Path $zxp) { Remove-Item $zxp -Force }
& $tool -sign $stage $zxp $cert $pw | Out-Host
if (-not (Test-Path $zxp)) { throw 'signing failed' }
& $tool -verify $zxp | Out-Host
Write-Host ("Built {0} ({1:N1} MB)" -f $zxp, ((Get-Item $zxp).Length / 1MB))

# native effect + installer next to the zxp
& (Join-Path $root 'native\ae\build.ps1')
Copy-Item (Join-Path $root 'native\ae\build\AsenaRelight.aex') $dist -Force
Copy-Item (Join-Path $PSScriptRoot 'install-ae.ps1') $dist -Force
Write-Host "Effect + installer in $dist"

# double-click installer: the signed extension (unpacked exactly as signed) + the effect
$unz = Join-Path $env:TEMP 'asena-ae-ext'
if (Test-Path $unz) { Remove-Item $unz -Recurse -Force }
New-Item -ItemType Directory $unz | Out-Null
& (Join-Path $env:SystemRoot 'System32\tar.exe') -x -f $zxp -C $unz
if ($LASTEXITCODE) { throw 'could not unpack the zxp' }
$nsis = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\nsis') -Recurse -Filter makensis.exe -ErrorAction SilentlyContinue | Where-Object { $_.Directory.Name -ne 'Bin' } | Select-Object -First 1
if (-not $nsis) { throw 'NSIS not found: build the desktop app once (npx electron-builder) so it is downloaded' }
$setup = Join-Path $dist "AsenaRelight-AE-Setup-$version.exe"
& $nsis.FullName /V2 "/DVERSION=$version" "/DSTAGE=$unz" "/DAEX=$(Join-Path $dist 'AsenaRelight.aex')" "/DOUTFILE=$setup" (Join-Path $root 'native\installer\ae-setup.nsi') | Out-Host
if ($LASTEXITCODE -or -not (Test-Path $setup)) { throw 'installer build failed' }
Write-Host ("Built {0} ({1:N1} MB)" -f $setup, ((Get-Item $setup).Length / 1MB))

if ($Install) {
  # the dev install is a link with the same extension id; remove it so only the signed build loads
  $dev = Join-Path $env:APPDATA 'Adobe\CEP\extensions\com.asena.relight'
  if (Test-Path $dev) { (Get-Item $dev).Delete(); Write-Host 'Removed dev link' }
  $upia = 'C:\Program Files\Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe'
  & $upia /install $zxp | Out-Host
  Write-Host 'Restart After Effects, then open Window > Extensions > Asena Relight.'
}
