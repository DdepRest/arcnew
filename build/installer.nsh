; ============================================================================
; A.R.C. (Autonomous Reactor Core) — Branded NSIS Theme & Data-Safety Macros
; Palette: Obsidian #070707 / #0A0A0A | Text #E5E5E5 | Accent #EF4444
; Guarantee: User data ($INSTDIR\data), Python env ($INSTDIR\silero_env),
;            portable Python ($INSTDIR\python-embed), Voice/LLM models, logs,
;            backups, and .env are strictly preserved on upgrade & uninstall.
; ============================================================================

!macro customHeader
  !ifndef MUI_BGCOLOR
    !define MUI_BGCOLOR 0A0A0A
  !endif
  !ifndef MUI_TEXTCOLOR
    !define MUI_TEXTCOLOR E5E5E5
  !endif
  !ifndef MUI_HEADER_TRANSPARENT_TEXT
    !define MUI_HEADER_TRANSPARENT_TEXT
  !endif
  !ifndef MUI_INSTFILESPAGE_COLORS
    !define MUI_INSTFILESPAGE_COLORS "E5E5E5 070707"
  !endif
  !ifndef MUI_BRANDINGTEXT
    !define MUI_BRANDINGTEXT "A.R.C. // Autonomous Reactor Core"
  !endif
  BrandingText "A.R.C. // Autonomous Reactor Core"
!macroend

!macro customInit
  IfFileExists "$INSTDIR\data\*.*" 0 +2
    DetailPrint "A.R.C.: сохранена существующая папка данных $INSTDIR\data"
  IfFileExists "$INSTDIR\silero_env\*.*" 0 +2
    DetailPrint "A.R.C.: сохранено окружение Python $INSTDIR\silero_env"
!macroend

!macro customInstall
  DetailPrint "A.R.C. core updated. Preserved: data/, silero_env/, python-embed/, Voice/, models/, logs/, backups/, .env."
!macroend

!macro customUnInstall
  IfFileExists "$INSTDIR\data\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\data"
  IfFileExists "$INSTDIR\silero_env\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\silero_env"
  IfFileExists "$INSTDIR\Voice\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\Voice"
  IfFileExists "$INSTDIR\models\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\models"
  IfFileExists "$INSTDIR\resources\models\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\resources\models"
  IfFileExists "$INSTDIR\logs\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\logs"
!macroend

!ifdef BUILD_UNINSTALLER
; Removes only A.R.C. core binaries inside $INSTDIR\resources\resources while
; preserving user models, Python runtimes, voice data, and local DB folders.
Function un.arcCleanNestedResourcesDir
  Push $R0
  Push $R1
  Push $R2

  StrCpy $R0 "$INSTDIR\resources\resources"
  IfFileExists "$R0\*.*" 0 arc_nested_done

  FindFirst $R1 $R2 "$R0\*.*"
arc_nested_loop:
  StrCmp $R2 "" arc_nested_close
  StrCmp $R2 "." arc_nested_next
  StrCmp $R2 ".." arc_nested_next
  StrCmp $R2 "models" arc_nested_preserve
  StrCmp $R2 "silero_env" arc_nested_preserve
  StrCmp $R2 "python-embed" arc_nested_preserve
  StrCmp $R2 "Voice" arc_nested_preserve
  StrCmp $R2 "data" arc_nested_preserve
  StrCmp $R2 "logs" arc_nested_preserve
  StrCmp $R2 "backups" arc_nested_preserve
  StrCmp $R2 ".env" arc_nested_preserve

  IfFileExists "$R0\$R2\*.*" arc_nested_rmdir arc_nested_delfile
arc_nested_rmdir:
  RMDir /r "$R0\$R2"
  Goto arc_nested_next
arc_nested_delfile:
  ClearErrors
  Delete "$R0\$R2"
  Goto arc_nested_next
arc_nested_preserve:
  DetailPrint "A.R.C.: preserved $R0\$R2"
arc_nested_next:
  FindNext $R1 $R2
  Goto arc_nested_loop
arc_nested_close:
  FindClose $R1
arc_nested_done:
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Removes only A.R.C. core files inside $INSTDIR\resources while keeping
; user-installed models, Python environments, Voice data, logs, and nested resources.
Function un.arcCleanResourcesDir
  Push $R0
  Push $R1
  Push $R2

  StrCpy $R0 "$INSTDIR\resources"
  IfFileExists "$R0\*.*" 0 arc_res_done

  FindFirst $R1 $R2 "$R0\*.*"
arc_res_loop:
  StrCmp $R2 "" arc_res_close
  StrCmp $R2 "." arc_res_next
  StrCmp $R2 ".." arc_res_next
  StrCmp $R2 "models" arc_res_preserve
  StrCmp $R2 "silero_env" arc_res_preserve
  StrCmp $R2 "python-embed" arc_res_preserve
  StrCmp $R2 "Voice" arc_res_preserve
  StrCmp $R2 "data" arc_res_preserve
  StrCmp $R2 "logs" arc_res_preserve
  StrCmp $R2 "backups" arc_res_preserve
  StrCmp $R2 ".env" arc_res_preserve
  StrCmp $R2 "resources" arc_res_nested

  IfFileExists "$R0\$R2\*.*" arc_res_rmdir arc_res_delfile
arc_res_nested:
  Call un.arcCleanNestedResourcesDir
  Goto arc_res_next
arc_res_rmdir:
  RMDir /r "$R0\$R2"
  Goto arc_res_next
arc_res_delfile:
  ClearErrors
  Delete "$R0\$R2"
  Goto arc_res_next
arc_res_preserve:
  DetailPrint "A.R.C.: preserved $R0\$R2"
arc_res_next:
  FindNext $R1 $R2
  Goto arc_res_loop
arc_res_close:
  FindClose $R1
arc_res_done:
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Removes only A.R.C. application files from $INSTDIR. Never invokes RMDir /r on
; $INSTDIR or $INSTDIR\resources so data/, silero_env/, python-embed/, Voice/,
; models/, logs/, backups/, user_data/, and .env survive both upgrade and uninstall.
Function un.arcCleanRootDir
  Push $R1
  Push $R2

  StrCmp "$INSTDIR" "" arc_root_done

  FindFirst $R1 $R2 "$INSTDIR\*.*"
arc_root_loop:
  StrCmp $R2 "" arc_root_close
  StrCmp $R2 "." arc_root_next
  StrCmp $R2 ".." arc_root_next
  StrCmp $R2 "data" arc_root_preserve
  StrCmp $R2 "silero_env" arc_root_preserve
  StrCmp $R2 "python-embed" arc_root_preserve
  StrCmp $R2 "Voice" arc_root_preserve
  StrCmp $R2 "models" arc_root_preserve
  StrCmp $R2 "logs" arc_root_preserve
  StrCmp $R2 "backups" arc_root_preserve
  StrCmp $R2 "user_data" arc_root_preserve
  StrCmp $R2 ".env" arc_root_preserve
  StrCmp $R2 "resources" arc_root_resources

  IfFileExists "$INSTDIR\$R2\*.*" arc_root_rmdir arc_root_delfile
arc_root_resources:
  Call un.arcCleanResourcesDir
  Goto arc_root_next
arc_root_rmdir:
  RMDir /r "$INSTDIR\$R2"
  Goto arc_root_next
arc_root_delfile:
  ClearErrors
  Delete "$INSTDIR\$R2"
  Goto arc_root_next
arc_root_preserve:
  DetailPrint "A.R.C.: preserved $INSTDIR\$R2"
arc_root_next:
  FindNext $R1 $R2
  Goto arc_root_loop
arc_root_close:
  FindClose $R1
arc_root_done:
  Pop $R2
  Pop $R1
FunctionEnd
; Waits for A.R.C. to finish async before-quit shutdown by probing exclusive
; write-open access on the main executable and resources\app.asar without
; renaming, moving, or deleting any file. Pushes 0 if unlocked, 1 if still busy.
Function un.arcWaitAndVerifyUnlocked
  Push $R1
  Push $R2
  Push $R3

  StrCpy $R1 0

arc_lock_retry:
  ; Probe 1: main executable (fails with sharing violation while process is alive)
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 arc_probe_asar
  ClearErrors
  FileOpen $R2 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" a
  IfErrors arc_lock_busy
  FileClose $R2

arc_probe_asar:
  ; Probe 2: Electron app.asar (held open while Chromium/Node runtime is still exiting)
  IfFileExists "$INSTDIR\resources\app.asar" 0 arc_lock_ok
  ClearErrors
  FileOpen $R3 "$INSTDIR\resources\app.asar" a
  IfErrors arc_lock_busy
  FileClose $R3
  Goto arc_lock_ok

arc_lock_busy:
  IntOp $R1 $R1 + 1
  IntCmp $R1 15 arc_lock_timeout arc_lock_sleep arc_lock_timeout

arc_lock_sleep:
  DetailPrint "A.R.C.: waiting for app shutdown ($R1/15)..."
  Sleep 1000
  Goto arc_lock_retry

arc_lock_timeout:
  StrCpy $R0 1
  Goto arc_lock_done

arc_lock_ok:
  StrCpy $R0 0

arc_lock_done:
  Pop $R3
  Pop $R2
  Pop $R1
  Push $R0
FunctionEnd
!endif

; Overrides electron-builder's default uninstaller block (which unconditionally
; runs `RMDir /r $INSTDIR` on both upgrades and uninstalls).
!macro customRemoveFiles
  SetOutPath $TEMP
  StrCmp "$INSTDIR" "" arc_rm_done

  ; Phase 1 (non-destructive): wait for A.R.C. shutdown and verify core files
  ; are unlocked BEFORE touching a single file in $INSTDIR.
  Call un.arcWaitAndVerifyUnlocked
  Pop $R0
  StrCmp $R0 "0" arc_rm_unlocked
  Abort "A.R.C. files are still locked after 15s shutdown wait. Previous installation was left untouched."

arc_rm_unlocked:
  ; Phase 2 (selective cleanup): remove only core binaries, preserving user data.
  Call un.arcCleanRootDir

  ; Non-recursive RMDir removes directories ONLY when completely empty.
  RMDir "$INSTDIR\resources\resources"
  RMDir "$INSTDIR\resources"
  RMDir "$INSTDIR"
arc_rm_done:
!macroend
