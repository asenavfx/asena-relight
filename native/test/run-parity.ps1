# Builds the parity harness with MSVC and checks every preset against the app's reference renders (native/test/ref).
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot; $root = Split-Path (Split-Path $here)
$vc = 'E:\vs\VC\Auxiliary\Build\vcvars64.bat'
$exe = Join-Path $here 'parity.exe'
cmd /c "`"$vc`" >nul && cl /nologo /O2 /EHsc /std:c++17 `"$here\parity.cpp`" /Fe:`"$exe`" /Fo:`"$env:TEMP\\`"" | Out-Host
if (-not (Test-Path $exe)) { throw 'compile failed' }
$fail = 0
Get-ChildItem "$here\ref\p*.json" | ForEach-Object {
  $txt = Join-Path $env:TEMP ($_.BaseName + '.rig.txt')
  node "$here\rig2txt.js" $_.FullName | Set-Content -Encoding ascii $txt
  $r = & $exe "$root\test\kitsune_passes" $txt ($_.FullName -replace '\.json$', '.rgba') "$here\ref\$($_.BaseName)_cmp.png"
  Write-Host "$($_.BaseName): $r"
  if ($LASTEXITCODE -ne 0) { $fail++ }
}
if ($fail) { Write-Host "$fail preset(s) differ"; exit 1 } else { Write-Host 'all presets match' }
