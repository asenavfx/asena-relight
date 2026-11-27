# Runs the native effect in a fresh After Effects 2026 and compares its renders to the app's (native/test/ref).
# Refuses to run while After Effects is open, so it never touches a project you are working on.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (Get-Process AfterFX -ErrorAction SilentlyContinue) { throw 'Close After Effects first: this test starts its own instance.' }
$out = Join-Path $root 'test\ae_fx'; New-Item -ItemType Directory -Force $out | Out-Null
Get-ChildItem $out -File | Remove-Item
node (Join-Path $root 'native\test\looks.js') (Join-Path $root 'native\test\ref') (Join-Path $out 'looks.json')
$ae = 'C:\Program Files\Adobe\Adobe After Effects 2026\Support Files\AfterFX.exe'
# AE 26.3 ignores "-r <file>" here; "-s <code>" works. Start AE first, then hand it the script.
$p = Start-Process $ae -PassThru
for ($t = 0; -not $p.MainWindowTitle -and $t -lt 120; $t += 2) { Start-Sleep 2; $p.Refresh() }
$js = ($root -replace '\\', '/') + '/ae/test/fx_test.jsx'
Start-Process $ae -ArgumentList @('-s', "`"`$.evalFile('$js')`"") | Out-Null
if (-not $p.WaitForExit(600000)) { $p.Kill(); throw 'After Effects did not finish within 10 minutes' }
Get-Content (Join-Path $out 'fx_test.log')
node (Join-Path $root 'native\test\compare-ae.js') (Join-Path $root 'native\test\ref') $out
