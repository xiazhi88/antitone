; Run makensis on a verified bundle: app\AntitoneCollector.exe, app\runtime, app\host, app\collector, app\legal, app\zones.
Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 16
CRCCheck force
ManifestDPIAware true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
!define YUSHANG_EXE "AntitoneCollector.exe"
!define YUSHANG_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AntitoneCollector"
!define YUSHANG_ROOT "$LOCALAPPDATA\Programs\Antitone Collector"
!define YUSHANG_LAUNCH "Software\Microsoft\Windows\CurrentVersion\Run"
!define YUSHANG_NAME "Antitone Collector"
!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
Name "${YUSHANG_NAME}"
OutFile "Antitone-Collector-1.0.0-Windows-x64.exe"
InstallDir "${YUSHANG_ROOT}"
VIProductVersion "1.0.0.0"
VIAddVersionKey /LANG=2052 "ProductName" "${YUSHANG_NAME}"
VIAddVersionKey /LANG=2052 "FileDescription" "Antitone Collector 独立采集端安装程序"
VIAddVersionKey /LANG=2052 "CompanyName" "xiazhi88"
VIAddVersionKey /LANG=2052 "FileVersion" "1.0.0"
VIAddVersionKey /LANG=2052 "ProductVersion" "1.0.0"
VIAddVersionKey /LANG=2052 "LegalCopyright" "Copyright © 2026 xiazhi88"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "安装 Antitone Collector"
!define MUI_WELCOMEPAGE_TEXT "采集端独立运行，包含必要的 Python 环境。不需要先安装桌面端。$\r$\n$\r$\n默认只允许本机访问。安装后，从开始菜单打开 Antitone Collector；右下角托盘可以进入管理后台。$\r$\n$\r$\n这是内部验收版本。已有数据请先备份，安装前请退出旧采集程序。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "License.txt"
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${YUSHANG_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "打开 Antitone Collector"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Var YushangVerify
Function .onInit
  SetShellVarContext current
  SetRegView 64
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "需要 64 位 Windows 10 或 11。" /SD IDOK
    Abort
  ${EndIf}
  ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" "Release"
  ${If} $0 < 528040
    MessageBox MB_ICONSTOP "需要 .NET Framework 4.8 或以上版本。" /SD IDOK
    Abort
  ${EndIf}
  StrCpy $YushangVerify 0
  ${GetParameters} $0
  ${If} $0 == "/S /VERIFYCOLLECTOR"
    ; Extract to a new adjacent directory only. Never create shortcuts, run the app or touch HKCU here.
    StrCpy $YushangVerify 1
    StrCpy $INSTDIR "$EXEDIR\collector-check"
  ${Else}
    IfSilent 0 +3
      SetErrorLevel 3
      Abort
    StrCpy $INSTDIR "${YUSHANG_ROOT}"
  ${EndIf}
  IfFileExists "$INSTDIR\." 0 yushang_empty
    MessageBox MB_ICONSTOP "安装目录已存在。请先退出并卸载旧版采集应用。卸载不会删除采集数据。" /SD IDOK
    Abort
  yushang_empty:
FunctionEnd
Section "Antitone Collector"
  SetOverwrite off
  ClearErrors
  SetOutPath "$INSTDIR"
  !include "files.nsh"
  IfErrors yushang_failed 0
  ${If} $YushangVerify == 1
    SetErrorLevel 0
    Quit
  ${EndIf}
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Antitone Collector.lnk" "$INSTDIR\${YUSHANG_EXE}" "" "$INSTDIR\${YUSHANG_EXE}" 0
  WriteRegStr HKCU "${YUSHANG_KEY}" "DisplayName" "Antitone Collector"
  WriteRegStr HKCU "${YUSHANG_KEY}" "DisplayVersion" "1.0.0"
  WriteRegStr HKCU "${YUSHANG_KEY}" "DisplayIcon" "$INSTDIR\${YUSHANG_EXE}"
  WriteRegStr HKCU "${YUSHANG_KEY}" "Publisher" "xiazhi88"
  WriteRegStr HKCU "${YUSHANG_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${YUSHANG_KEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${YUSHANG_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${YUSHANG_KEY}" "NoRepair" 1
  IfErrors yushang_failed 0
  Goto yushang_done
  yushang_failed:
    SetErrorLevel 2
    MessageBox MB_ICONSTOP "未完成安装。请检查可用空间和文件权限。" /SD IDOK
    Abort
  yushang_done:
SectionEnd
Function un.onInit
  SetShellVarContext current
  SetRegView 64
  StrCmp $INSTDIR "${YUSHANG_ROOT}" 0 yushang_deny
  ReadRegStr $0 HKCU "${YUSHANG_KEY}" "InstallLocation"
  StrCmp $0 $INSTDIR yushang_ok yushang_deny
  yushang_deny:
    Abort
  yushang_ok:
FunctionEnd
Section "Uninstall"
  ClearErrors
  Delete "$INSTDIR\${YUSHANG_EXE}"
  IfErrors 0 yushang_closed
    MessageBox MB_ICONSTOP "请先从托盘安全退出 Antitone Collector，再卸载。" /SD IDOK
    Abort
  yushang_closed:
  ReadRegStr $0 HKCU "${YUSHANG_LAUNCH}" "${YUSHANG_NAME}"
  StrCmp $0 '$\"$INSTDIR\${YUSHANG_EXE}$\" --login' 0 +2
    DeleteRegValue HKCU "${YUSHANG_LAUNCH}" "${YUSHANG_NAME}"
  !include "remove.nsh"
  Delete "$SMPROGRAMS\Antitone Collector.lnk"
  DeleteRegKey HKCU "${YUSHANG_KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
