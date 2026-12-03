!macro customHeader
  !ifndef BUILD_UNINSTALLER
    ; Keep the scope picker in the assisted installer while requiring UAC at launch.
    RequestExecutionLevel admin
  !endif
!macroend

!macro customCheckAppRunning
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${If} $R0 == 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "请从系统托盘选择「退出RoyTools」，再运行安装或卸载程序。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    ReadRegStr $R1 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "RoyToolsProxy"
    ${If} $R1 == '$\"$INSTDIR\RoyTools.exe$\" --proxy-at-login'
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "RoyToolsProxy"
    ${EndIf}
  ${EndIf}
!macroend
