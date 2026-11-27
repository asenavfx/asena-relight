; ASENA Relight for After Effects: one installer for the native effect (.aex) and the panel (CEP extension).
; Built by tools/build-ae.ps1:  makensis /DVERSION=x.y.z /DSTAGE=<unpacked signed zxp> /DAEX=<AsenaRelight.aex> /DOUTFILE=<exe>
; /WAITAE (used by the panel's updater): waits silently until After Effects is closed, then shows the installer.
Unicode true
; test builds (/DTESTROOT=<dir>) install into a fake tree without admin rights
!ifdef TESTROOT
  !define PF "${TESTROOT}\pf"
  !define EXTROOT "${TESTROOT}\commonfiles\Adobe\CEP\extensions"
  !define OLDEXT "${TESTROOT}\appdata\Adobe\CEP\extensions"
  !define REGROOT HKCU
!else
  !define PF "$PROGRAMFILES64"
  ; all users: AE loads it for whoever signs in, even when Windows elevated the installer with another admin account
  !define EXTROOT "$COMMONFILES32\Adobe\CEP\extensions"
  !define OLDEXT "$APPDATA\Adobe\CEP\extensions" ; where versions up to 0.1.1 put it (per user)
  !define REGROOT HKLM
!endif
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

Name "ASENA Relight for After Effects"
OutFile "${OUTFILE}"
!ifdef TESTROOT
  RequestExecutionLevel user
!else
  RequestExecutionLevel admin
!endif
InstallDir "${PF}\ASENA\Relight AE"
BrandingText "ASENA Relight ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "ASENA Relight for After Effects"
VIAddVersionKey "FileDescription" "ASENA Relight for After Effects installer"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "ASENA"

!define EXT_ID "com.asena.relight"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ASENA Relight AE"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "ASENA Relight ${VERSION} for After Effects"
!define MUI_WELCOMEPAGE_TEXT "Installs the ASENA Relight effect and panel into every After Effects 2022 or newer on this computer.$\r$\n$\r$\nClose After Effects before continuing."
!define MUI_FINISHPAGE_TITLE "ASENA Relight is installed"
!define MUI_FINISHPAGE_TEXT "Open After Effects.$\r$\n$\r$\nPanel: Window > Extensions > Asena Relight$\r$\nEffect: Effect > ASENA > ASENA Relight"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var Count

; remove an extension folder; a developer link is removed itself, never what it points to
!macro RemoveExt dir
  ${If} ${FileExists} "${dir}\*.*"
    ${GetFileAttributes} "${dir}" "REPARSE_POINT" $R4
    ${If} $R4 == 1
      RMDir "${dir}"
    ${Else}
      RMDir /r "${dir}"
    ${EndIf}
  ${EndIf}
!macroend
; test builds write a trace to TESTROOT\trace.txt
!macro T msg
  !ifdef TESTROOT
    FileOpen $8 "${TESTROOT}\trace.txt" a
    FileSeek $8 0 END
    FileWrite $8 "${msg}$\r$\n"
    FileClose $8
  !endif
!macroend

; $0 = 1 while After Effects runs
!macro AERunning
  nsExec::ExecToStack 'tasklist /FI "IMAGENAME eq AfterFX.exe" /NH'
  Pop $1
  Pop $2
  StrCpy $0 0
  ${If} $2 != ""
    Push $2
    Push "AfterFX.exe"
    Call StrContains
    Pop $0
  ${EndIf}
!macroend

Function StrContains ; (haystack needle) -> 1 / 0
  Exch $R1
  Exch
  Exch $R0
  Push $R2
  Push $R3
  StrLen $R3 $R1
  StrCpy $R2 0
  loop:
    StrCpy $9 $R0 $R3 $R2
    StrCmp $9 "" none
    StrCmp $9 $R1 found
    IntOp $R2 $R2 + 1
    Goto loop
  found:
    StrCpy $R0 1
    Goto done
  none:
    StrCpy $R0 0
  done:
  Pop $R3
  Pop $R2
  Pop $R1
  Exch $R0
FunctionEnd

Function .onInit
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/WAITAE" $R1
  ${IfNot} ${Errors}
    wait:
      !insertmacro AERunning
      ${If} $0 == 1
        Sleep 2000
        Goto wait
      ${EndIf}
  ${EndIf}
FunctionEnd

Section "Install"
  ; the effect file is locked while After Effects runs
  !ifndef TESTROOT ; tests run while the developer has After Effects open
  check:
    !insertmacro AERunning
    !insertmacro T "aerunning=$0 out=$2"
    ${If} $0 == 1
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "After Effects is open. Close it, then click Retry." /SD IDCANCEL IDRETRY check
      Abort "After Effects is still open."
    ${EndIf}
  !endif

  ; effect: into every After Effects 2022+
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "${AEX}"
  StrCpy $Count 0
  FindFirst $R0 $R1 "${PF}\Adobe\Adobe After Effects 20*"
  ${DoWhile} $R1 != ""
    StrCpy $R2 $R1 4 -4
    !insertmacro T "found=$R1 year=$R2"
    ${If} $R2 >= 2022
    ${AndIf} ${FileExists} "${PF}\Adobe\$R1\Support Files\Plug-ins\*.*"
      CreateDirectory "${PF}\Adobe\$R1\Support Files\Plug-ins\ASENA"
      CopyFiles /SILENT "$PLUGINSDIR\AsenaRelight.aex" "${PF}\Adobe\$R1\Support Files\Plug-ins\ASENA"
      DetailPrint "Effect installed in $R1"
      IntOp $Count $Count + 1
    ${EndIf}
    FindNext $R0 $R1
  ${Loop}
  FindClose $R0
  ${If} $Count == 0
    MessageBox MB_ICONSTOP "No After Effects 2022 or newer was found in ${PF}\Adobe." /SD IDOK
    Abort "No After Effects found."
  ${EndIf}

  ; panel: the signed extension, for all users; an older per-user copy would shadow it, so it goes
  SetShellVarContext current
  !insertmacro RemoveExt "${OLDEXT}\${EXT_ID}"
  !insertmacro RemoveExt "${EXTROOT}\${EXT_ID}"
  StrCpy $R3 "${EXTROOT}\${EXT_ID}"
  SetOutPath "$R3"
  File /r "${STAGE}\*.*"
  DetailPrint "Panel installed"

  ; uninstaller, listed in Windows Settings > Apps
  SetShellVarContext all
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr ${REGROOT} "${UNINST_KEY}" "DisplayName" "ASENA Relight for After Effects"
  WriteRegStr ${REGROOT} "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr ${REGROOT} "${UNINST_KEY}" "Publisher" "ASENA"
  WriteRegStr ${REGROOT} "${UNINST_KEY}" "URLInfoAbout" "https://asenatools.com"
  WriteRegStr ${REGROOT} "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD ${REGROOT} "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD ${REGROOT} "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !insertmacro T "un start"
  FindFirst $R0 $R1 "${PF}\Adobe\Adobe After Effects 20*"
  ${DoWhile} $R1 != ""
    !insertmacro T "un found=$R1"
    Delete "${PF}\Adobe\$R1\Support Files\Plug-ins\ASENA\AsenaRelight.aex"
    RMDir "${PF}\Adobe\$R1\Support Files\Plug-ins\ASENA"
    FindNext $R0 $R1
  ${Loop}
  FindClose $R0
  SetShellVarContext current
  !insertmacro RemoveExt "${EXTROOT}\${EXT_ID}"
  !insertmacro RemoveExt "${OLDEXT}\${EXT_ID}"
  DeleteRegKey ${REGROOT} "${UNINST_KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  RMDir "${PF}\ASENA"
SectionEnd
