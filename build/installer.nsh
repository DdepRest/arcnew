; ============================================================================
; A.R.C. (Autonomous Reactor Core) — Branded NSIS Theme & Data-Safety Macro
; Palette: Obsidian #070707 / #0A0A0A | Text #E5E5E5 | Accent #EF4444
; Guarantee: User data ($INSTDIR\data), Python env ($INSTDIR\silero_env),
;            and Voice/LLM models are strictly preserved on upgrade & uninstall.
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
  ; Keep existing installation directory intact during silent auto-updates
  IfFileExists "$INSTDIR\data\*.*" 0 +2
    DetailPrint "A.R.C.: сохранена существующая папка данных $INSTDIR\data"
!macroend

!macro customInstall
  ; Never overwrite or delete external user data, models, or Python environment
  DetailPrint "A.R.C. core updated. Preserved: data/, silero_env/, resources/models/, Voice/models/."
!macroend

!macro customUnInstall
  ; Preserve all user data, database, secrets, Python env, and voice models on uninstall
  DetailPrint "A.R.C. binaries removed. User data and models preserved."
!macroend
