# Builds ASENA Relight.aex (x64) with MSVC + the After Effects SDK. Output: native/ae/build/AsenaRelight.aex
$ErrorActionPreference = 'Continue'
$here = $PSScriptRoot
$S = Join-Path (Split-Path (Split-Path $here)) 'sdk\AfterEffectsSDK_26.5_win\Examples'
$vc = 'E:\vs\VC\Auxiliary\Build\vcvars64.bat'
$b = Join-Path $here 'build'; New-Item -ItemType Directory -Force $b | Out-Null
$inc = "/I `"$S\Headers`" /I `"$S\Headers\SP`" /I `"$S\Util`" /I `"$S\Resources`""
$cmds = @(
  # PiPL: preprocess, PiPLTool, preprocess again, compile to .res (same steps as the SDK's sample projects)
  "cl /nologo /I `"$S\Headers`" /EP `"$here\AsenaRelightPiPL.r`" > `"$b\pipl.rr`"",
  "`"$S\Resources\PiPLTool.exe`" pipl.rr pipl.rrc",  # PiPLTool cannot take paths with spaces; commands run inside build/
  "cl /nologo /D MSWindows /EP `"$b\pipl.rrc`" > `"$b\pipl.rc`"",
  "rc /nologo /fo `"$b\pipl.res`" `"$b\pipl.rc`"",
  "cl /nologo /O2 /EHsc /MT /std:c++17 /W3 /DMSWindows /DWIN32 /D_WINDOWS /DNDEBUG /D_CRT_SECURE_NO_WARNINGS $inc /LD `"$here\AsenaRelight.cpp`" `"$b\pipl.res`" /Fo:`"$b\\`" /Fe:`"$b\AsenaRelight.aex`" /link /NOLOGO user32.lib"
)
foreach ($c in $cmds) {
  cmd /c "`"$vc`" >nul 2>nul && cd /d `"$b`" && $c" 2>&1 | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "step failed: $c" }
}
Write-Host "built $b\AsenaRelight.aex"
