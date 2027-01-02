; ============================================================================
; A.R.C. (Autonomous Reactor Core) — Branded NSIS Theme & ARC-162 Safety Macros
; Palette: Obsidian #070707 / #0A0A0A | Text #E5E5E5 | Accent #EF4444
; Architecture:
;   - Exclusive Gate + Lease protocol (CreateFileW CREATE_NEW, DELETE access,
;     FILE_FLAG_DELETE_ON_CLOSE, compatible FILE_SHARE_READ | FILE_SHARE_DELETE).
;   - Read-only CIM/PowerShell shutdown detection with GetTickCount64 budgets.
;   - First-migration fail-closed guard (ArcSafeUninstall + InstallLocation).
;   - Three-phase manifest allowlist cleanup with SHA-256 & reparse-point check.
;   - Explicit handling of NSIS-generated uninstaller across all launch modes.
;   - Balanced stack discipline: helpers return status in $ArcRet and auxiliary
;     outputs in $ArcOut* globals, preserving caller registers verbatim.
; ============================================================================

!ifndef ARC_STATE_VARS_DEFINED
  !define ARC_STATE_VARS_DEFINED
  Var /GLOBAL ArcGateHandle
  Var /GLOBAL ArcGateState
  Var /GLOBAL ArcGatePath
  Var /GLOBAL ArcMaintDir
  Var /GLOBAL ArcHash16
  Var /GLOBAL ArcNormInstDir
  Var /GLOBAL ArcSelfPid
  Var /GLOBAL ArcSelfFileTime
  Var /GLOBAL ArcNonce
  Var /GLOBAL ArcRet
  Var /GLOBAL ArcOutHash16
  Var /GLOBAL ArcOutNormPath
  Var /GLOBAL ArcOutSha256
!endif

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
  StrCpy $ArcGateHandle 0
  StrCpy $ArcGateState "uninitialized"
  IfFileExists "$INSTDIR\data\*.*" 0 +2
    DetailPrint "A.R.C.: preserving existing $INSTDIR\data"
  IfFileExists "$INSTDIR\silero_env\*.*" 0 +2
    DetailPrint "A.R.C.: preserving existing $INSTDIR\silero_env"
!macroend

!macro customUnInstall
  IfFileExists "$INSTDIR\data\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\data"
  IfFileExists "$INSTDIR\silero_env\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\silero_env"
  IfFileExists "$INSTDIR\python-embed\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\python-embed"
  IfFileExists "$INSTDIR\Voice\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\Voice"
  IfFileExists "$INSTDIR\models\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\models"
  IfFileExists "$INSTDIR\user_data\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\user_data"
  IfFileExists "$INSTDIR\logs\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\logs"
  IfFileExists "$INSTDIR\backups\*.*" 0 +2
    DetailPrint "A.R.C.: preserving $INSTDIR\backups"
!macroend

; ============================================================================
; Shared helpers (compiled into both Setup and Uninstaller contexts)
; ============================================================================
!macro ARC_DEFINE_SHARED_HELPERS _PREFIX
; Sets env var via SetEnvironmentVariableW; sets $ArcRet = "0" (ok) or "1" (fail).
; Args on stack: Push name; Push value; Call fn
Function ${_PREFIX}arcSetEnvChecked
  Exch $R1 ; value
  Exch
  Exch $R0 ; name
  Push $R2
  System::Call 'kernel32::SetEnvironmentVariableW(w "$R0", w "$R1") i .rR2'
  IntCmp $R2 0 +3 +3 0
    StrCpy $ArcRet "0"
    Goto +2
    StrCpy $ArcRet "1"
  Pop $R2
  Pop $R0
  Pop $R1
FunctionEnd

; Closes held gate handle idempotently.
Function ${_PREFIX}arcCloseGateHandle
  Push $R0
  StrCmp $ArcGateHandle "" arc_cg_done_${_PREFIX}
  StrCmp $ArcGateHandle "0" arc_cg_done_${_PREFIX}
  StrCmp $ArcGateHandle "-1" arc_cg_done_${_PREFIX}
  System::Call 'kernel32::CloseHandle(p $ArcGateHandle) i .rR0'
  StrCpy $ArcGateHandle 0
arc_cg_done_${_PREFIX}:
  Pop $R0
FunctionEnd

; Populates $ArcSelfPid and $ArcSelfFileTime (64-bit decimal UTC FILETIME).
; Sets $ArcRet = "0" (ok) or "1" (fail).
Function ${_PREFIX}arcReadSelfIdentity
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7

  System::Call 'kernel32::GetCurrentProcess() p .rR0'
  System::Call 'kernel32::GetCurrentProcessId() i .rR1'
  IntCmp $R1 0 arc_id_fail_${_PREFIX} arc_id_fail_${_PREFIX} 0

  System::Call '*(i 0, i 0) p .rR2'
  System::Call '*(i 0, i 0) p .rR3'
  System::Call '*(i 0, i 0) p .rR4'
  System::Call '*(i 0, i 0) p .rR5'
  System::Call 'kernel32::GetProcessTimes(p R0, p R2, p R3, p R4, p R5) i .rR6'
  StrCpy $R7 ""
  IntCmp $R6 0 arc_id_free_${_PREFIX} arc_id_free_${_PREFIX} 0
  System::Call '*$R2(l .rR7)'
arc_id_free_${_PREFIX}:
  System::Free $R2
  System::Free $R3
  System::Free $R4
  System::Free $R5

  StrCmp $R7 "" arc_id_fail_${_PREFIX}
  StrCmp $R7 "0" arc_id_fail_${_PREFIX}
  StrCpy $ArcSelfPid $R1
  StrCpy $ArcSelfFileTime $R7
  StrCpy $ArcRet "0"
  Goto arc_id_done_${_PREFIX}

arc_id_fail_${_PREFIX}:
  StrCpy $ArcRet "1"

arc_id_done_${_PREFIX}:
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Computes canonical normalized Windows path + SHA-256 hash16 via PowerShell.
; Arg on stack: raw path. Outputs: $ArcRet ("0"|"1"), $ArcOutHash16, $ArcOutNormPath.
Function ${_PREFIX}arcComputeHash16
  Exch $R0 ; raw path
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6

  StrCpy $ArcOutHash16 ""
  StrCpy $ArcOutNormPath ""

  Push "ARC_RAW_PATH"
  Push "$R0"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_h_fail_${_PREFIX}

  StrCpy $R4 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToStack /TIMEOUT=8000 `"$R4" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop';$$ProgressPreference='SilentlyContinue';$$p=$$env:ARC_RAW_PATH;if([string]::IsNullOrWhiteSpace($$p)){exit 1};$$f=[IO.Path]::GetFullPath($$p.Trim().Replace('/','\'));if($$f -match '^[A-Za-z]:\\+$$'){$$f=$$f.Substring(0,2)+'\'}else{$$f=$$f.TrimEnd('\')};$$n=$$f.ToLowerInvariant();$$b=[Text.UTF8Encoding]::new($$false).GetBytes($$n);$$s=[Security.Cryptography.SHA256]::Create();$$h=([BitConverter]::ToString($$s.ComputeHash($$b))).Replace('-','').ToLowerInvariant().Substring(0,16);[Console]::Write($$h+'|'+$$n);exit 0"`
  Pop $R5 ; exit code / timeout / error
  Pop $R6 ; stdout: "<hash16>|<normPath>"

  StrCmp $R5 "0" 0 arc_h_fail_${_PREFIX}
  StrLen $R1 $R6
  IntCmp $R1 19 arc_h_fail_${_PREFIX} arc_h_fail_${_PREFIX} 0
  StrCpy $R2 $R6 16
  StrCpy $R3 $R6 1 16
  StrCmp $R3 "|" 0 arc_h_fail_${_PREFIX}
  StrCpy $R3 $R6 "" 17
  StrCmp $R3 "" arc_h_fail_${_PREFIX}

  StrCpy $ArcOutHash16 $R2
  StrCpy $ArcOutNormPath $R3
  StrCpy $ArcRet "0"
  Goto arc_h_done_${_PREFIX}

arc_h_fail_${_PREFIX}:
  StrCpy $ArcRet "1"

arc_h_done_${_PREFIX}:
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Ensures %LOCALAPPDATA%\A.R.C.\maintenance exists and is not a reparse point.
; Sets $ArcRet = "0" (ok) or "1" (fail).
Function ${_PREFIX}arcEnsureMaintDir
  Push $R0
  Push $R1
  StrCmp "$LOCALAPPDATA" "" arc_md_fail_${_PREFIX}
  StrCpy $ArcMaintDir "$LOCALAPPDATA\A.R.C.\maintenance"
  CreateDirectory "$LOCALAPPDATA\A.R.C."
  CreateDirectory "$ArcMaintDir"
  System::Call 'kernel32::GetFileAttributesW(w "$ArcMaintDir") i .rR0'
  IntCmp $R0 -1 arc_md_fail_${_PREFIX} arc_md_fail_${_PREFIX} 0
  IntOp $R1 $R0 & 0x0010 ; FILE_ATTRIBUTE_DIRECTORY
  IntCmp $R1 0 arc_md_fail_${_PREFIX} arc_md_fail_${_PREFIX} 0
  IntOp $R1 $R0 & 0x0400 ; FILE_ATTRIBUTE_REPARSE_POINT
  IntCmp $R1 0 0 arc_md_fail_${_PREFIX} arc_md_fail_${_PREFIX}
  StrCpy $ArcRet "0"
  Goto arc_md_done_${_PREFIX}
arc_md_fail_${_PREFIX}:
  StrCpy $ArcRet "1"
arc_md_done_${_PREFIX}:
  Pop $R1
  Pop $R0
FunctionEnd

; Generates 32-char lowercase hex nonce (128-bit) into $ArcNonce. Sets $ArcRet = "0"|"1".
Function ${_PREFIX}arcGenerateNonce
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $R1 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToStack /TIMEOUT=8000 `"$R1" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop';$$ProgressPreference='SilentlyContinue';$$b=New-Object byte[] 16;[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($$b);[Console]::Write(([BitConverter]::ToString($$b)).Replace('-','').ToLowerInvariant());exit 0"`
  Pop $R2
  Pop $R3
  StrCmp $R2 "0" 0 arc_n_fail_${_PREFIX}
  StrLen $R0 $R3
  IntCmp $R0 32 arc_n_ok_${_PREFIX} arc_n_fail_${_PREFIX} arc_n_fail_${_PREFIX}
arc_n_ok_${_PREFIX}:
  StrCpy $ArcNonce $R3
  StrCpy $ArcRet "0"
  Goto arc_n_done_${_PREFIX}
arc_n_fail_${_PREFIX}:
  StrCpy $ArcRet "1"
arc_n_done_${_PREFIX}:
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Writes strict UTF-8 (no BOM) gate JSON to $ArcGateHandle using WriteFile + FlushFileBuffers.
; All metadata fields are passed via env vars. Arg on stack: role. Sets $ArcRet = "0"|"1".
Function ${_PREFIX}arcWriteGateMetadata
  Exch $R0 ; role
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7

  Push "ARC_JSON_ROLE"
  Push "$R0"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_wg_fail_${_PREFIX}

  Push "ARC_JSON_PID"
  Push "$ArcSelfPid"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_wg_fail_${_PREFIX}

  Push "ARC_JSON_FT"
  Push "$ArcSelfFileTime"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_wg_fail_${_PREFIX}

  Push "ARC_JSON_DIR"
  Push "$ArcNormInstDir"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_wg_fail_${_PREFIX}

  Push "ARC_JSON_NONCE"
  Push "$ArcNonce"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_wg_fail_${_PREFIX}

  StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToStack /TIMEOUT=8000 `"$R2" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop';$$ProgressPreference='SilentlyContinue';$$o=[ordered]@{version=1;role=$$env:ARC_JSON_ROLE;pid=[int]$$env:ARC_JSON_PID;fileTimeUtc=$$env:ARC_JSON_FT;installDir=$$env:ARC_JSON_DIR;nonce=$$env:ARC_JSON_NONCE};[Console]::Write((ConvertTo-Json -Compress -InputObject $$o));exit 0"`
  Pop $R3
  Pop $R4 ; JSON string
  StrCmp $R3 "0" 0 arc_wg_fail_${_PREFIX}
  StrCmp $R4 "" arc_wg_fail_${_PREFIX}

  ; Encode UTF-8 without BOM and verify exact bytesWritten + FlushFileBuffers.
  System::Call 'kernel32::WideCharToMultiByte(i 65001, i 0, w "$R4", i -1, p 0, i 0, p 0, p 0) i .rR5'
  IntCmp $R5 2 arc_wg_fail_${_PREFIX} arc_wg_fail_${_PREFIX} 0
  IntOp $R5 $R5 - 1

  System::Alloc $R5
  Pop $R6
  IntCmp $R6 0 arc_wg_fail_${_PREFIX} arc_wg_fail_${_PREFIX} 0
  System::Call 'kernel32::WideCharToMultiByte(i 65001, i 0, w "$R4", i -1, p R6, i R5, p 0, p 0) i .rR7'
  IntOp $R7 $R7 - 1
  IntCmp $R7 $R5 0 arc_wg_free_fail_${_PREFIX} arc_wg_free_fail_${_PREFIX}

  System::Call '*(i 0) p .rR3'
  System::Call 'kernel32::WriteFile(p $ArcGateHandle, p R6, i R5, p R3, p 0) i .rR1'
  System::Call '*$R3(i .rR7)'
  System::Free $R3
  System::Free $R6

  IntCmp $R1 0 arc_wg_fail_${_PREFIX} arc_wg_fail_${_PREFIX} 0
  IntCmp $R7 $R5 0 arc_wg_fail_${_PREFIX} arc_wg_fail_${_PREFIX}

  System::Call 'kernel32::FlushFileBuffers(p $ArcGateHandle) i .rR1'
  IntCmp $R1 0 arc_wg_fail_${_PREFIX} arc_wg_fail_${_PREFIX} 0

  StrCpy $ArcRet "0"
  Goto arc_wg_done_${_PREFIX}

arc_wg_free_fail_${_PREFIX}:
  System::Free $R6
arc_wg_fail_${_PREFIX}:
  StrCpy $ArcRet "1"
arc_wg_done_${_PREFIX}:
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Attempts atomic CreateFileW(CREATE_NEW) gate acquisition with DELETE access and
; FILE_FLAG_DELETE_ON_CLOSE. Retries boundedly if an app-owned gate is transient/stale.
; Args on stack: Push role; Push budgetMs; Call fn. Sets $ArcRet = "0"|"1".
Function ${_PREFIX}arcAcquireGateWithBudget
  Exch $R0 ; budgetMs
  Exch
  Exch $R1 ; role
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7

  System::Call 'kernel32::GetTickCount64() l .rR2'
  IntOp $R3 $R2 + $R0

arc_ag_retry_${_PREFIX}:
  ; Desired access: GENERIC_READ | GENERIC_WRITE | DELETE (0xC0010000)
  ; Share mode:     FILE_SHARE_READ | FILE_SHARE_DELETE (0x00000005)
  ; Disposition:    CREATE_NEW (1)
  ; Flags:          FILE_ATTRIBUTE_NORMAL | FILE_FLAG_DELETE_ON_CLOSE (0x04000080)
  System::Call 'kernel32::CreateFileW(w "$ArcGatePath", i 0xC0010000, i 0x00000005, p 0, i 1, i 0x04000080, p 0) p .rR4 ?e'
  Pop $R5 ; GetLastError()
  IntCmp $R4 -1 arc_ag_busy_${_PREFIX}
  IntCmp $R4 0 arc_ag_busy_${_PREFIX}

  StrCpy $ArcGateHandle $R4
  Push "$R1"
  Call ${_PREFIX}arcWriteGateMetadata
  StrCmp $ArcRet "0" arc_ag_ok_${_PREFIX}
  Call ${_PREFIX}arcCloseGateHandle
  Goto arc_ag_fail_${_PREFIX}

arc_ag_busy_${_PREFIX}:
  ; Retryable: ERROR_FILE_EXISTS(80), ERROR_ALREADY_EXISTS(183), ERROR_ACCESS_DENIED(5 on DELETE_PENDING)
  IntCmp $R5 80 arc_ag_check_stale_${_PREFIX}
  IntCmp $R5 183 arc_ag_check_stale_${_PREFIX}
  IntCmp $R5 5 arc_ag_wait_${_PREFIX}
  Goto arc_ag_fail_${_PREFIX}

arc_ag_check_stale_${_PREFIX}:
  Push "ARC_GATE_PATH"
  Push "$ArcGatePath"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_ag_fail_${_PREFIX}

  StrCpy $R6 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ; Recover stale app-owned gate ONLY when PID is absent or creation FILETIME proves PID reuse.
  nsExec::ExecToStack /TIMEOUT=8000 `"$R6" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop';$$ProgressPreference='SilentlyContinue';$$p=$$env:ARC_GATE_PATH;if(-not (Test-Path -LiteralPath $$p)){exit 0};$$fs=[IO.File]::Open($$p,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]'ReadWrite,Delete');try{$$sr=New-Object IO.StreamReader($$fs,[Text.UTF8Encoding]::new($$false,$$true));$$txt=$$sr.ReadToEnd()}finally{$$fs.Dispose()};$$m=$$txt|ConvertFrom-Json;if($$m.version -ne 1 -or -not ($$m.pid -is [int]) -or $$m.pid -le 0){exit 12};if($$m.role -ne 'app'){exit 10};$$proc=Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId='+$$m.pid) -ErrorAction Stop;if(-not $$proc){[IO.File]::Delete($$p);exit 0};if(-not $$m.fileTimeUtc){exit 12};[Int64]$$ef=0;if(-not [Int64]::TryParse([string]$$m.fileTimeUtc,[ref]$$ef)){exit 12};$$af=([DateTime]$$proc.CreationDate).ToUniversalTime().ToFileTimeUtc();if([Math]::Abs($$af-$$ef) -gt 1000000){[IO.File]::Delete($$p);exit 0};exit 10"`
  Pop $R6
  Pop $R7
  StrCmp $R6 "0" arc_ag_retry_${_PREFIX}
  StrCmp $R6 "10" arc_ag_wait_${_PREFIX}
  Goto arc_ag_fail_${_PREFIX}

arc_ag_wait_${_PREFIX}:
  System::Call 'kernel32::GetTickCount64() l .rR2'
  IntCmp $R2 $R3 arc_ag_fail_${_PREFIX} 0 arc_ag_fail_${_PREFIX}
  DetailPrint "A.R.C.: waiting for maintenance gate..."
  Sleep 500
  Goto arc_ag_retry_${_PREFIX}

arc_ag_ok_${_PREFIX}:
  StrCpy $ArcRet "0"
  Goto arc_ag_done_${_PREFIX}

arc_ag_fail_${_PREFIX}:
  StrCpy $ArcRet "1"

arc_ag_done_${_PREFIX}:
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Read-only CIM/PowerShell check for active leases and known A.R.C./Python processes.
; Strictly excludes $ArcSelfPid, validated parent Setup PID, and probe $PID.
; Arg on stack: budgetMs. Sets $ArcRet = "0" (clean), "10" (busy/timeout), "11" (CIM err), "12" (ambiguous).
Function ${_PREFIX}arcWaitLeasesAndProcesses
  Exch $R0 ; budgetMs
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7

  Push "ARC_TARGET_INSTDIR"
  Push "$ArcNormInstDir"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_wp_fail12_${_PREFIX}

  Push "ARC_SELF_PID"
  Push "$ArcSelfPid"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_wp_fail12_${_PREFIX}

  Push "ARC_MAINT_DIR"
  Push "$ArcMaintDir"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_wp_fail12_${_PREFIX}

  Push "ARC_INSTALL_HASH16"
  Push "$ArcHash16"
  Call ${_PREFIX}arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_wp_fail12_${_PREFIX}

  System::Call 'kernel32::GetTickCount64() l .rR2'
  IntOp $R3 $R2 + $R0
  StrCpy $R4 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  StrCpy $R7 0

arc_wp_loop_${_PREFIX}:
  nsExec::ExecToStack /TIMEOUT=8000 `"$R4" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop';$$ProgressPreference='SilentlyContinue';try{$$inst=$$env:ARC_TARGET_INSTDIR.TrimEnd('\').ToLowerInvariant();$$selfPid=[int]$$env:ARC_SELF_PID;if($$selfPid -le 0){exit 12};$$parentPid=0;$$parentFt=0L;if($$env:ARC_PARENT_SETUP_PID -and $$env:ARC_PARENT_SETUP_START){if(-not [int]::TryParse($$env:ARC_PARENT_SETUP_PID,[ref]$$parentPid) -or -not [Int64]::TryParse($$env:ARC_PARENT_SETUP_START,[ref]$$parentFt)){exit 12}};$$procs=@(Get-CimInstance -ClassName Win32_Process);$$ld=$$env:ARC_MAINT_DIR;$$lh=$$env:ARC_INSTALL_HASH16;foreach($$lf in @(Get-ChildItem -LiteralPath $$ld -Filter ($$lh+'.lease.*.json') -File -ErrorAction SilentlyContinue)){$$fs=[IO.File]::Open($$lf.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]'ReadWrite,Delete');try{$$sr=New-Object IO.StreamReader($$fs,[Text.UTF8Encoding]::new($$false,$$true));$$txt=$$sr.ReadToEnd()}finally{$$fs.Dispose()};$$lm=$$txt|ConvertFrom-Json;if($$lm.version -ne 1 -or $$lm.role -ne 'app' -or -not ($$lm.pid -is [int]) -or $$lm.pid -le 0){exit 12};$$lp=$$procs|Where-Object{$$_.ProcessId -eq $$lm.pid}|Select-Object -First 1;if(-not $$lp){[IO.File]::Delete($$lf.FullName);continue};if(-not $$lm.fileTimeUtc){exit 12};[Int64]$$eft=0;if(-not [Int64]::TryParse([string]$$lm.fileTimeUtc,[ref]$$eft)){exit 12};$$aft=([DateTime]$$lp.CreationDate).ToUniversalTime().ToFileTimeUtc();if([Math]::Abs($$aft-$$eft) -gt 1000000){[IO.File]::Delete($$lf.FullName);continue};exit 10};$$exeExact=$$inst+'\a.r.c..exe';$$pyExacts=@($$inst+'\resources\resources\python-embed\python.exe',$$inst+'\resources\python-embed\python.exe',$$inst+'\python-embed\python.exe',$$inst+'\resources\silero_env\scripts\python.exe',$$inst+'\silero_env\scripts\python.exe');$$scriptExacts=@($$inst+'\resources\silero_server.py',$$inst+'\silero_server.py');$$venvExacts=@($$inst+'\silero_env',$$inst+'\resources\silero_env');foreach($$p in $$procs){if($$p.ProcessId -eq $$selfPid -or $$p.ProcessId -eq $$PID){continue};if($$parentPid -gt 0 -and $$p.ProcessId -eq $$parentPid){$$pft=([DateTime]$$p.CreationDate).ToUniversalTime().ToFileTimeUtc();if([Math]::Abs($$pft-$$parentFt) -le 1000000){continue}};$$ep=if($$p.ExecutablePath){[IO.Path]::GetFullPath($$p.ExecutablePath).ToLowerInvariant()}else{''};if(-not $$ep){if($$p.Name -and $$p.Name.ToLowerInvariant() -eq 'a.r.c..exe'){exit 12};continue};if($$ep -eq $$exeExact -or $$pyExacts -contains $$ep){exit 10};if($$p.CommandLine){$$cl=$$p.CommandLine.ToLowerInvariant();foreach($$sc in $$scriptExacts){if($$cl -match ('(^|[\s\x22])'+[regex]::Escape($$sc)+'([\s\x22]|$$)')){exit 10}};if($$cl -match '(^|[\s\x22])-m\s+venv\s+'){foreach($$vd in $$venvExacts){if($$cl -match ('(^|[\s\x22])'+[regex]::Escape($$vd)+'([\s\x22\\]|$$)')){exit 10}}}}};exit 0}catch{exit 11}"`
  Pop $R5
  Pop $R6

  StrCmp $R5 "0" arc_wp_clean_${_PREFIX}
  StrCmp $R5 "error" arc_wp_fail11_${_PREFIX}
  StrCmp $R5 "10" arc_wp_sleep_${_PREFIX}
  StrCmp $R5 "timeout" arc_wp_sleep_${_PREFIX}
  StrCmp $R5 "11" arc_wp_cim_retry_${_PREFIX}
  StrCmp $R5 "12" arc_wp_fail12_${_PREFIX}
  Goto arc_wp_fail11_${_PREFIX}

arc_wp_cim_retry_${_PREFIX}:
  IntOp $R7 $R7 + 1
  IntCmp $R7 2 arc_wp_sleep_${_PREFIX} arc_wp_sleep_${_PREFIX} arc_wp_fail11_${_PREFIX}

arc_wp_sleep_${_PREFIX}:
  System::Call 'kernel32::GetTickCount64() l .rR2'
  IntCmp $R2 $R3 arc_wp_timeout_${_PREFIX} 0 arc_wp_timeout_${_PREFIX}
  DetailPrint "A.R.C.: waiting for graceful shutdown..."
  Sleep 1000
  Goto arc_wp_loop_${_PREFIX}

arc_wp_clean_${_PREFIX}:
  StrCpy $ArcRet "0"
  Goto arc_wp_done_${_PREFIX}
arc_wp_timeout_${_PREFIX}:
  StrCpy $ArcRet "10"
  Goto arc_wp_done_${_PREFIX}
arc_wp_fail11_${_PREFIX}:
  StrCpy $ArcRet "11"
  Goto arc_wp_done_${_PREFIX}
arc_wp_fail12_${_PREFIX}:
  StrCpy $ArcRet "12"
arc_wp_done_${_PREFIX}:
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Secondary non-destructive write-open check on main EXE and resources\app.asar.
; Strictly secondary to CIM/lease detection. Sets $ArcRet = "0" (unlocked) or "1" (busy).
Function ${_PREFIX}arcSecondaryFileProbe
  Push $R2
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 arc_fp_asar_${_PREFIX}
  ClearErrors
  FileOpen $R2 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" a
  IfErrors arc_fp_busy_${_PREFIX}
  FileClose $R2
arc_fp_asar_${_PREFIX}:
  IfFileExists "$INSTDIR\resources\app.asar" 0 arc_fp_ok_${_PREFIX}
  ClearErrors
  FileOpen $R2 "$INSTDIR\resources\app.asar" a
  IfErrors arc_fp_busy_${_PREFIX}
  FileClose $R2
arc_fp_ok_${_PREFIX}:
  StrCpy $ArcRet "0"
  Goto arc_fp_done_${_PREFIX}
arc_fp_busy_${_PREFIX}:
  StrCpy $ArcRet "1"
arc_fp_done_${_PREFIX}:
  Pop $R2
FunctionEnd
!macroend

!ifndef BUILD_UNINSTALLER
  !insertmacro ARC_DEFINE_SHARED_HELPERS ""
!else
  !insertmacro ARC_DEFINE_SHARED_HELPERS "un."
!endif

; ============================================================================
; Setup-only helpers (first migration check, dir policy, manifest seal)
; ============================================================================
!ifndef BUILD_UNINSTALLER
; Enforces first-migration fail-closed guard and same-directory update policy.
; Sets $ArcRet = "0" (OK), "1" (missing/invalid safe marker), "2" (dir mismatch).
Function arcCheckMigrationAndDirPolicy
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5

  ReadRegStr $R0 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  StrCmp $R0 "" arc_mig_ok ; Fresh install: user-selected directory is allowed.

  ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  StrCmp $R1 "" 0 arc_mig_have_old

  ; Fallback: strip optional quotes and derive parent dir of UninstallString EXE.
  StrCpy $R4 "$R0" 1
  StrCmp $R4 '"' 0 +2
    StrCpy $R0 "$R0" "" 1
  StrCpy $R1 ""
  StrLen $R2 "$R0"
  StrCpy $R3 0
arc_mig_scan:
  IntCmp $R3 $R2 arc_mig_scan_done 0 arc_mig_scan_done
  StrCpy $R4 "$R0" 1 $R3
  StrCmp $R4 '"' arc_mig_scan_done
  StrCpy $R1 "$R1$R4"
  IntOp $R3 $R3 + 1
  Goto arc_mig_scan
arc_mig_scan_done:
  StrLen $R2 "$R1"
arc_mig_parent:
  IntOp $R2 $R2 - 1
  IntCmp $R2 0 arc_mig_bad_marker arc_mig_bad_marker 0
  StrCpy $R4 "$R1" 1 $R2
  StrCmp $R4 "\" 0 arc_mig_parent
  StrCpy $R1 "$R1" $R2

arc_mig_have_old:
  Push "$R1"
  Call arcComputeHash16
  StrCmp $ArcRet "0" 0 arc_mig_bad_marker
  StrCpy $R4 "$ArcOutNormPath"

  ; Require norm(oldInstDir) == norm($INSTDIR): prohibit move during update.
  StrCmp $R4 "$ArcNormInstDir" 0 arc_mig_dir_mismatch

  ClearErrors
  ReadRegDWORD $R5 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcSafeUninstall"
  IfErrors arc_mig_bad_marker
  IntCmp $R5 1 0 arc_mig_bad_marker arc_mig_bad_marker

  ReadRegStr $R5 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcSafeUninstallPath"
  StrCmp $R5 "" arc_mig_bad_marker
  Push "$R5"
  Call arcComputeHash16
  StrCmp $ArcRet "0" 0 arc_mig_bad_marker
  StrCmp $ArcOutNormPath "$R4" arc_mig_ok arc_mig_bad_marker

arc_mig_ok:
  StrCpy $ArcRet "0"
  Goto arc_mig_done
arc_mig_bad_marker:
  StrCpy $ArcRet "1"
  Goto arc_mig_done
arc_mig_dir_mismatch:
  StrCpy $ArcRet "2"
arc_mig_done:
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Validates installed manifest structure and writes its SHA-256 hex digest to $ArcOutSha256.
; Sets $ArcRet = "0"|"1".
Function arcVerifyAndHashInstalledManifest
  Push $R1
  Push $R2
  Push $R3
  Push $R4

  StrCpy $ArcOutSha256 ""
  StrCpy $R1 "$INSTDIR\resources\arc-core-manifest.txt"
  IfFileExists "$R1" 0 arc_mh_fail

  Push "ARC_MANIFEST_PATH"
  Push "$R1"
  Call arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_mh_fail

  StrCpy $R2 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToStack /TIMEOUT=10000 `"$R2" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop';$$ProgressPreference='SilentlyContinue';$$p=$$env:ARC_MANIFEST_PATH;$$raw=[IO.File]::ReadAllBytes($$p);if($$raw.Length -ge 3 -and $$raw[0] -eq 0xEF -and $$raw[1] -eq 0xBB -and $$raw[2] -eq 0xBF){exit 1};$$txt=[Text.UTF8Encoding]::new($$false,$$true).GetString($$raw);$$lines=$$txt.Replace([string][char]13,'').TrimEnd([char]10).Split([char]10);if($$lines.Length -lt 3){exit 1};if($$lines[0] -ne 'ARC-CORE-MANIFEST-V1' -or $$lines[-1] -ne 'ARC-CORE-MANIFEST-END'){exit 1};if($$lines[1] -notmatch '^ENTRIES=(\d+)$$'){exit 1};$$exp=[int]$$Matches[1];if(($$lines.Length - 3) -ne $$exp){exit 1};$$sha=([BitConverter]::ToString(([Security.Cryptography.SHA256]::Create()).ComputeHash($$raw))).Replace('-','').ToLowerInvariant();[Console]::Write($$sha);exit 0"`
  Pop $R3
  Pop $R4
  StrCmp $R3 "0" 0 arc_mh_fail
  StrLen $R2 $R4
  IntCmp $R2 64 arc_mh_ok arc_mh_fail arc_mh_fail

arc_mh_ok:
  StrCpy $ArcOutSha256 $R4
  StrCpy $ArcRet "0"
  Goto arc_mh_done
arc_mh_fail:
  StrCpy $ArcRet "1"
arc_mh_done:
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
FunctionEnd
!endif

; ============================================================================
; Uninstaller-only helpers (handoff validation, 3-phase manifest allowlist,
; and explicit NSIS-generated uninstaller handling)
; ============================================================================
!ifdef BUILD_UNINSTALLER
; Validates Setup-to-Uninstaller gate handoff using env vars + read-only CreateFileW
; + PowerShell ConvertFrom-Json + parent PID/FILETIME match (<=100 ms).
; Sets $ArcRet = "0" (valid handoff), "1" (no handoff env), "2" (invalid/failed handoff).
Function un.arcValidateSetupHandoff
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7

  ReadEnvStr $R1 "ARC_PARENT_SETUP_PID"
  ReadEnvStr $R2 "ARC_PARENT_SETUP_START"
  ReadEnvStr $R3 "ARC_MAINTENANCE_NONCE"
  ReadEnvStr $R4 "ARC_PARENT_INSTALL_DIR"

  StrCmp "$R1$R2$R3$R4" "" arc_ho_none
  StrCmp $R1 "" arc_ho_invalid
  StrCmp $R2 "" arc_ho_invalid
  StrCmp $R3 "" arc_ho_invalid
  StrCmp $R4 "" arc_ho_invalid
  StrCmp $R4 "$ArcNormInstDir" 0 arc_ho_invalid

  ; Open existing Setup-owned gate strictly read-only with compatible share flags.
  ; Access: GENERIC_READ (0x80000000)
  ; Share:  FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE (0x00000007)
  ; Disp:   OPEN_EXISTING (3)
  ; Flags:  FILE_ATTRIBUTE_NORMAL (0x00000080)
  StrCmp $ArcGateHandle "0" 0 arc_ho_have_handle
  System::Call 'kernel32::CreateFileW(w "$ArcGatePath", i 0x80000000, i 0x00000007, p 0, i 3, i 0x00000080, p 0) p .rR5'
  IntCmp $R5 -1 arc_ho_invalid
  IntCmp $R5 0 arc_ho_invalid
  StrCpy $ArcGateHandle $R5
arc_ho_have_handle:

  Push "ARC_GATE_PATH"
  Push "$ArcGatePath"
  Call un.arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_ho_invalid

  Push "ARC_EXPECTED_INSTDIR"
  Push "$ArcNormInstDir"
  Call un.arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_ho_invalid

  StrCpy $R5 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToStack /TIMEOUT=8000 `"$R5" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop';$$ProgressPreference='SilentlyContinue';$$p=$$env:ARC_GATE_PATH;$$fs=[IO.File]::Open($$p,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]'ReadWrite,Delete');try{$$sr=New-Object IO.StreamReader($$fs,[Text.UTF8Encoding]::new($$false,$$true));$$txt=$$sr.ReadToEnd()}finally{$$fs.Dispose()};$$m=$$txt|ConvertFrom-Json;if($$m.version -ne 1 -or $$m.role -ne 'setup'){exit 12};if($$m.pid -ne [int]$$env:ARC_PARENT_SETUP_PID){exit 12};if([string]$$m.nonce -ne $$env:ARC_MAINTENANCE_NONCE){exit 12};if([string]$$m.fileTimeUtc -ne $$env:ARC_PARENT_SETUP_START){exit 12};if(([string]$$m.installDir).ToLowerInvariant() -ne $$env:ARC_EXPECTED_INSTDIR.ToLowerInvariant()){exit 12};[Int64]$$ef=0;if(-not [Int64]::TryParse([string]$$m.fileTimeUtc,[ref]$$ef)){exit 12};$$proc=Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId='+$$m.pid) -ErrorAction Stop;if(-not $$proc){exit 12};$$af=([DateTime]$$proc.CreationDate).ToUniversalTime().ToFileTimeUtc();if([Math]::Abs($$af-$$ef) -gt 1000000){exit 12};exit 0"`
  Pop $R6
  Pop $R7
  StrCmp $R6 "0" arc_ho_ok arc_ho_invalid

arc_ho_none:
  StrCpy $ArcRet "1"
  Goto arc_ho_done
arc_ho_ok:
  StrCpy $ArcRet "0"
  Goto arc_ho_done
arc_ho_invalid:
  StrCpy $ArcRet "2"
arc_ho_done:
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
FunctionEnd

; Phases 1 + 2 (STRICTLY NON-MUTATING):
; Validates manifest integrity, SHA-256 against registry, every path segment
; (exact segment check for '..' so A.R.C..exe is valid), reparse points on every
; existing parent/target, and deletion-access preflight for all F| entries.
; Sets $ArcRet = "0" (ok) or "1" (fail).
Function un.arcValidateAndPreflightManifest
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5

  StrCpy $R1 "$INSTDIR\resources\arc-core-manifest.txt"
  IfFileExists "$R1" 0 arc_vm_fail

  ReadRegStr $R2 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcCoreManifestSha256"
  StrLen $R3 $R2
  IntCmp $R3 64 0 arc_vm_fail arc_vm_fail

  Push "ARC_MANIFEST_PATH"
  Push "$R1"
  Call un.arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_vm_fail

  Push "ARC_EXPECTED_SHA256"
  Push "$R2"
  Call un.arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_vm_fail

  Push "ARC_TARGET_INSTDIR"
  Push "$ArcNormInstDir"
  Call un.arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_vm_fail

  StrCpy $R3 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToStack /TIMEOUT=15000 `"$R3" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop';$$ProgressPreference='SilentlyContinue';$$p=$$env:ARC_MANIFEST_PATH;$$raw=[IO.File]::ReadAllBytes($$p);if($$raw.Length -ge 3 -and $$raw[0] -eq 0xEF -and $$raw[1] -eq 0xBB -and $$raw[2] -eq 0xBF){exit 1};$$sha=([BitConverter]::ToString(([Security.Cryptography.SHA256]::Create()).ComputeHash($$raw))).Replace('-','').ToLowerInvariant();if($$sha -ne $$env:ARC_EXPECTED_SHA256.ToLowerInvariant()){exit 2};$$txt=[Text.UTF8Encoding]::new($$false,$$true).GetString($$raw);$$lines=$$txt.Replace([string][char]13,'').TrimEnd([char]10).Split([char]10);if($$lines.Length -lt 3){exit 3};if($$lines[0] -ne 'ARC-CORE-MANIFEST-V1' -or $$lines[-1] -ne 'ARC-CORE-MANIFEST-END'){exit 3};if($$lines[1] -notmatch '^ENTRIES=(\d+)$$'){exit 3};$$exp=[int]$$Matches[1];if(($$lines.Length - 3) -ne $$exp){exit 3};$$root=[IO.Path]::GetFullPath($$env:ARC_TARGET_INSTDIR).TrimEnd('\');$$rootPfx=$$root.ToLowerInvariant()+'\';$$prot=@('data','silero_env','python-embed','voice','models','logs','backups','user_data','.env');$$seen=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase);$$code='using System;using System.Runtime.InteropServices;public static class ArcDel{ [DllImport(\"kernel32.dll\",CharSet=CharSet.Unicode,SetLastError=true)] public static extern IntPtr CreateFileW(string n,uint a,uint s,IntPtr sa,uint d,uint f,IntPtr t); [DllImport(\"kernel32.dll\")] public static extern bool CloseHandle(IntPtr h); }';Add-Type -TypeDefinition $$code -ErrorAction Stop;function CheckRp([string]$$dir){$$cur=$$root;if((Test-Path -LiteralPath $$cur) -and (([IO.File]::GetAttributes($$cur) -band [IO.FileAttributes]::ReparsePoint) -ne 0)){throw 'REPARSE'};foreach($$seg in $$dir.Split('\')){$$cur=Join-Path $$cur $$seg;if(Test-Path -LiteralPath $$cur){if(([IO.File]::GetAttributes($$cur) -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'REPARSE'}}}};for($$i=2;$$i -lt ($$lines.Length - 1);$$i++){$$ln=$$lines[$$i];if($$ln -notmatch '^([FD])\|(.+)$$'){exit 4};$$kind=$$Matches[1];$$rel=$$Matches[2];if($$rel.StartsWith('\') -or $$rel.Contains('/') -or $$rel.Contains(':') -or -not $$seen.Add($$rel)){exit 5};foreach($$seg in $$rel.Split('\')){if(-not $$seg -or $$seg -eq '.' -or $$seg -eq '..' -or $$prot -contains $$seg.ToLowerInvariant()){exit 6}};$$full=[IO.Path]::GetFullPath((Join-Path $$root $$rel));if(-not $$full.ToLowerInvariant().StartsWith($$rootPfx)){exit 7};CheckRp $$rel;if($$kind -eq 'F' -and (Test-Path -LiteralPath $$full -PathType Leaf)){$$h=[ArcDel]::CreateFileW($$full,0x00010000,7,[IntPtr]::Zero,3,0x00000080,[IntPtr]::Zero);if($$h -eq [IntPtr](-1)){exit 8};[void][ArcDel]::CloseHandle($$h)}};exit 0"`
  Pop $R4
  Pop $R5
  StrCmp $R4 "0" arc_vm_ok arc_vm_fail

arc_vm_ok:
  StrCpy $ArcRet "0"
  Goto arc_vm_done
arc_vm_fail:
  StrCpy $ArcRet "1"
arc_vm_done:
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
FunctionEnd

; Phase 3 (ALLOWLIST CLEANUP ONLY): deletes validated F| files and removes D| dirs
; non-recursively (manifest orders D| deepest-first). Sets $ArcRet = "0"|"1".
Function un.arcApplyManifestCleanup
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5

  ClearErrors
  FileOpen $R1 "$INSTDIR\resources\arc-core-manifest.txt" r
  IfErrors arc_am_fail

arc_am_loop:
  ClearErrors
  FileRead $R1 $R2
  IfErrors arc_am_eof
arc_am_trim:
  StrLen $R3 "$R2"
  IntCmp $R3 0 arc_am_loop arc_am_loop 0
  IntOp $R4 $R3 - 1
  StrCpy $R5 "$R2" 1 $R4
  StrCmp $R5 "$\r" arc_am_chop
  StrCmp $R5 "$\n" arc_am_chop
  Goto arc_am_parse
arc_am_chop:
  StrCpy $R2 "$R2" $R4
  Goto arc_am_trim

arc_am_parse:
  StrCpy $R3 "$R2" 2
  StrCmp $R3 "F|" arc_am_file
  StrCmp $R3 "D|" arc_am_dir
  Goto arc_am_loop

arc_am_file:
  StrCpy $R4 "$R2" "" 2
  IfFileExists "$INSTDIR\$R4" 0 arc_am_loop
  ClearErrors
  Delete "$INSTDIR\$R4"
  IfFileExists "$INSTDIR\$R4" arc_am_close_fail arc_am_loop

arc_am_dir:
  StrCpy $R4 "$R2" "" 2
  ; Non-recursive RMDir preserves non-empty directories containing unknown user files.
  RMDir "$INSTDIR\$R4"
  Goto arc_am_loop

arc_am_eof:
  FileClose $R1
  StrCpy $ArcRet "0"
  Goto arc_am_done

arc_am_close_fail:
  FileClose $R1
arc_am_fail:
  StrCpy $ArcRet "1"
arc_am_done:
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
FunctionEnd

; Explicitly handles NSIS-generated Uninstall A.R.C..exe, uninstallerIcon.ico,
; and arc-core-manifest.txt across PLUGINSDIR update, TryInPlace update, and standalone uninstall.
Function un.arcHandleNsisGeneratedFiles
  Push $R0
  Push $R1
  Push $R2
  Push $R3

  System::Call 'kernel32::GetModuleFileNameW(p 0, w .rR0, i ${NSIS_MAX_STRLEN}) i .rR1'
  StrCpy $R2 "$INSTDIR\${UNINSTALL_FILENAME}"

  IntCmp $R1 0 arc_ng_extras
  Push "$R0"
  Call un.arcComputeHash16
  StrCmp $ArcRet "0" 0 arc_ng_extras
  StrCpy $R3 "$ArcOutNormPath"

  Push "$R2"
  Call un.arcComputeHash16
  StrCmp $ArcRet "0" 0 arc_ng_extras

  StrCmp "$R3" "$ArcOutNormPath" arc_ng_inplace arc_ng_plugins

arc_ng_plugins:
  ; Running from $PLUGINSDIR copy: installed uninstaller can be deleted normally.
  IfFileExists "$R2" 0 arc_ng_extras
  Delete "$R2"
  Goto arc_ng_extras

arc_ng_inplace:
  ; TryInPlace: running directly from $INSTDIR.
  ; During update, leave running EXE without /REBOOTOK so Setup replaces it after ExecWait.
  IfFileExists "$INSTDIR\resources\arc-core-manifest.txt" 0 +2
    Delete "$INSTDIR\resources\arc-core-manifest.txt"
  IfFileExists "$INSTDIR\uninstallerIcon.ico" 0 +2
    Delete "$INSTDIR\uninstallerIcon.ico"
  StrCmp $ArcGateState "setup-handoff" arc_ng_done
  Delete /REBOOTOK "$R2"
  RMDir /REBOOTOK "$INSTDIR"
  Goto arc_ng_done

arc_ng_extras:
  IfFileExists "$INSTDIR\resources\arc-core-manifest.txt" 0 +2
    Delete "$INSTDIR\resources\arc-core-manifest.txt"
  IfFileExists "$INSTDIR\uninstallerIcon.ico" 0 +2
    Delete "$INSTDIR\uninstallerIcon.ico"
  RMDir "$INSTDIR\resources\resources"
  RMDir "$INSTDIR\resources"
  RMDir "$INSTDIR"

arc_ng_done:
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Standalone Uninstaller releases its gate only after cleanup and registry operations succeed.
Function un.onUninstSuccess
  StrCmp $ArcGateState "standalone-owned" 0 arc_us_done
  Call un.arcCloseGateHandle
  StrCpy $ArcGateState "released"
arc_us_done:
FunctionEnd
!endif

; ============================================================================
; Overrides electron-builder CHECK_APP_RUNNING (no forced termination)
; ============================================================================
!macro customCheckAppRunning
!ifndef BUILD_UNINSTALLER
  ; --- SETUP CONTEXT (idempotent gate acquisition + first-migration guard) ---
  StrCmp $ArcGateState "failed" arc_car_s_fail
  StrCmp $ArcGateState "standalone-owned" arc_car_s_recheck

  Call arcReadSelfIdentity
  StrCmp $ArcRet "0" 0 arc_car_s_fail

  Push "$INSTDIR"
  Call arcComputeHash16
  StrCmp $ArcRet "0" 0 arc_car_s_fail
  StrCpy $ArcHash16 "$ArcOutHash16"
  StrCpy $ArcNormInstDir "$ArcOutNormPath"

  Call arcCheckMigrationAndDirPolicy
  StrCmp $ArcRet "0" arc_car_s_mig_ok
  StrCmp $ArcRet "2" arc_car_s_dir_mismatch
  StrCpy $ArcGateState "failed"
  IfSilent +2 0
    MessageBox MB_OK|MB_ICONSTOP "A.R.C. previous installation lacks safe-update protection (ARC-162). Automatic upgrade aborted to protect your data. Please back up your data and upgrade manually."
  SetErrorLevel 2
  Abort "A.R.C. previous installation lacks ARC-162 safe-update marker. Automatic update aborted."

arc_car_s_dir_mismatch:
  StrCpy $ArcGateState "failed"
  IfSilent +2 0
    MessageBox MB_OK|MB_ICONSTOP "Changing A.R.C. installation directory during an update is not supported. Please uninstall the existing version first or install into the existing directory."
  SetErrorLevel 2
  Abort "Changing installation directory during update is prohibited."

arc_car_s_mig_ok:
  Call arcEnsureMaintDir
  StrCmp $ArcRet "0" 0 arc_car_s_fail
  StrCpy $ArcGatePath "$ArcMaintDir\$ArcHash16.gate.lock"

  Call arcGenerateNonce
  StrCmp $ArcRet "0" 0 arc_car_s_fail

  Push "setup"
  Push 10000
  Call arcAcquireGateWithBudget
  StrCmp $ArcRet "0" 0 arc_car_s_fail
  StrCpy $ArcGateState "standalone-owned"

  ; Export validated handoff metadata for child Uninstaller process.
  Push "ARC_PARENT_SETUP_PID"
  Push "$ArcSelfPid"
  Call arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_car_s_fail

  Push "ARC_PARENT_SETUP_START"
  Push "$ArcSelfFileTime"
  Call arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_car_s_fail

  Push "ARC_MAINTENANCE_NONCE"
  Push "$ArcNonce"
  Call arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_car_s_fail

  Push "ARC_PARENT_INSTALL_DIR"
  Push "$ArcNormInstDir"
  Call arcSetEnvChecked
  StrCmp $ArcRet "0" 0 arc_car_s_fail

arc_car_s_recheck:
  Push 30000
  Call arcWaitLeasesAndProcesses
  StrCmp $ArcRet "0" 0 arc_car_s_fail

  Call arcSecondaryFileProbe
  StrCmp $ArcRet "0" arc_car_s_done arc_car_s_fail

arc_car_s_fail:
  StrCpy $ArcGateState "failed"
  ; Keep gate handle open until Setup process exits on partial/failed state.
  SetErrorLevel 2
  Abort "A.R.C. could not safely confirm shutdown or acquire maintenance lock. No files were removed."

arc_car_s_done:

!else
  ; --- UNINSTALLER CONTEXT (idempotent handoff validation or standalone gate) ---
  StrCmp $ArcGateState "failed" arc_car_u_fail
  StrCmp $ArcGateState "setup-handoff" arc_car_u_recheck_handoff
  StrCmp $ArcGateState "standalone-owned" arc_car_u_recheck_proc

  Call un.arcReadSelfIdentity
  StrCmp $ArcRet "0" 0 arc_car_u_fail

  Push "$INSTDIR"
  Call un.arcComputeHash16
  StrCmp $ArcRet "0" 0 arc_car_u_fail
  StrCpy $ArcHash16 "$ArcOutHash16"
  StrCpy $ArcNormInstDir "$ArcOutNormPath"

  Call un.arcEnsureMaintDir
  StrCmp $ArcRet "0" 0 arc_car_u_fail
  StrCpy $ArcGatePath "$ArcMaintDir\$ArcHash16.gate.lock"

  Call un.arcValidateSetupHandoff
  StrCmp $ArcRet "0" arc_car_u_set_handoff
  StrCmp $ArcRet "2" arc_car_u_fail

  ; No handoff env -> standalone Uninstaller acquires its own gate once.
  Call un.arcGenerateNonce
  StrCmp $ArcRet "0" 0 arc_car_u_fail

  Push "uninstaller"
  Push 10000
  Call un.arcAcquireGateWithBudget
  StrCmp $ArcRet "0" 0 arc_car_u_fail
  StrCpy $ArcGateState "standalone-owned"
  Goto arc_car_u_recheck_proc

arc_car_u_set_handoff:
  StrCpy $ArcGateState "setup-handoff"
  Goto arc_car_u_recheck_proc

arc_car_u_recheck_handoff:
  Call un.arcValidateSetupHandoff
  StrCmp $ArcRet "0" arc_car_u_recheck_proc arc_car_u_fail

arc_car_u_recheck_proc:
  Push 15000
  Call un.arcWaitLeasesAndProcesses
  StrCmp $ArcRet "0" 0 arc_car_u_fail

  Call un.arcSecondaryFileProbe
  StrCmp $ArcRet "0" arc_car_u_done arc_car_u_fail

arc_car_u_fail:
  StrCpy $ArcGateState "failed"
  SetErrorLevel 2
  Abort "A.R.C. uninstaller could not confirm maintenance ownership or graceful shutdown."

arc_car_u_done:
!endif
!macroend

; ============================================================================
; Setup customInstall: verify manifest, write checksum & markers, THEN release
; the Setup gate BEFORE doStartApp (--force-run).
; ============================================================================
!macro customInstall
  Call arcVerifyAndHashInstalledManifest
  StrCmp $ArcRet "0" 0 arc_ci_fail

  ClearErrors
  WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcCoreManifestSha256" "$ArcOutSha256"
  IfErrors arc_ci_fail

  ClearErrors
  WriteRegDWORD SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcSafeUninstall" 1
  IfErrors arc_ci_fail

  ClearErrors
  WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcSafeUninstallPath" "$ArcNormInstDir"
  IfErrors arc_ci_fail

  ; Read back and verify all registry writes before releasing the Setup gate.
  ReadRegStr $R2 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcCoreManifestSha256"
  StrCmp $R2 "$ArcOutSha256" 0 arc_ci_fail
  ReadRegDWORD $R3 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcSafeUninstall"
  IntCmp $R3 1 0 arc_ci_fail arc_ci_fail
  ReadRegStr $R2 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcSafeUninstallPath"
  StrCmp $R2 "$ArcNormInstDir" 0 arc_ci_fail

  ; All markers verified: release gate so doStartApp (--force-run) succeeds.
  Call arcCloseGateHandle
  StrCpy $ArcGateState "released"
  DetailPrint "A.R.C. core updated and verified. Maintenance gate released."
  Goto arc_ci_done

arc_ci_fail:
  StrCpy $ArcGateState "failed"
  ; Leave Setup gate open until Setup terminates on failure/partial state.
  SetErrorLevel 2
  Abort "A.R.C. manifest or registry verification failed. Maintenance gate retained until exit."

arc_ci_done:
!macroend

; ============================================================================
; Uninstaller customRemoveFiles: verify ownership, final 15s wait, 3-phase
; manifest allowlist cleanup, explicit NSIS-generated uninstaller handling.
; ============================================================================
!macro customRemoveFiles
  SetOutPath $TEMP
  StrCmp "$INSTDIR" "" arc_rm_done

  ; Require valid ownership state acquired/validated in customCheckAppRunning.
  StrCmp $ArcGateState "setup-handoff" arc_rm_owned
  StrCmp $ArcGateState "standalone-owned" arc_rm_owned
  StrCpy $ArcGateState "failed"
  SetErrorLevel 2
  Abort "A.R.C. cleanup aborted: invalid maintenance gate state."

arc_rm_owned:
  ; Final bounded shutdown check (15s) before manifest validation.
  Push 15000
  Call un.arcWaitLeasesAndProcesses
  StrCmp $ArcRet "0" arc_rm_proc_ok
  StrCpy $ArcGateState "failed"
  SetErrorLevel 2
  Abort "A.R.C. files or child processes are still active. Previous installation left untouched."

arc_rm_proc_ok:
  ; Phases 1 & 2 (ZERO mutation): full manifest, SHA-256, reparse points, delete preflight.
  Call un.arcValidateAndPreflightManifest
  StrCmp $ArcRet "0" arc_rm_manifest_ok
  StrCpy $ArcGateState "failed"
  SetErrorLevel 2
  Abort "A.R.C. manifest validation or preflight failed. No files were deleted."

arc_rm_manifest_ok:
  ; Phase 3: strict allowlist deletion (F| files, then D| dirs non-recursively deepest-first).
  Call un.arcApplyManifestCleanup
  StrCmp $ArcRet "0" arc_rm_clean_ok
  StrCpy $ArcGateState "failed"
  SetErrorLevel 2
  Abort "A.R.C. allowlist cleanup encountered an unexpected file error."

arc_rm_clean_ok:
  Call un.arcHandleNsisGeneratedFiles
arc_rm_done:
!macroend
