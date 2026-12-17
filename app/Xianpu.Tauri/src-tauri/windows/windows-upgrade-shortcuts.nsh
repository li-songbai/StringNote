; Tauri's /UPDATE path skips shortcut creation and only migrates an old binary
; NAME at the install root; Velopack shortcuts instead used current\StringNote.exe.
; Do not set $OldMainBinaryName to that path: Tauri would delete the old binary.
!include LogicLib.nsh
!include "Win\COM.nsh"

; Input $R0: absolute filename. Output $R1: 1 for an ordinary file on a
; fixed drive, without reparse points in the file or its ancestors.
; Scratch $R2-$R4. Do not repair redirected/junction paths.
Function StringNote_IsLocalPlainFile
  StrCpy $R1 0
  StrCpy $R2 $R0 2 1
  StrCmp $R2 ":\" 0 done
  System::Call 'kernel32::GetFullPathNameW(w r10, i ${NSIS_MAX_STRLEN}, w .r12, p0)i.r13'
  StrCmp $R3 0 done
  StrCmp $R0 $R2 0 done
  StrCpy $R4 $R0 3
  System::Call 'kernel32::GetDriveTypeW(w r14)i.r13'
  StrCmp $R3 3 0 done

  ; Check in drive-to-file order so we never traverse a directory symlink.
  StrLen $R4 $R0
  StrCpy $R2 3
  parent:
    IntCmp $R2 $R4 file 0 done
    StrCpy $R3 $R0 1 $R2
    StrCmp $R3 "\" 0 advance
    StrCpy $R3 $R0 $R2
    System::Call 'kernel32::GetFileAttributesW(w r13)i.r13'
    StrCmp $R3 -1 done
    IntOp $R3 $R3 & 0x410 ; FILE_ATTRIBUTE_REPARSE_POINT | DIRECTORY
    IntCmp $R3 0x10 advance done done
  advance:
    IntOp $R2 $R2 + 1
    Goto parent

  file:
    System::Call 'kernel32::GetFileAttributesW(w r10)i.r13'
    StrCmp $R3 -1 done
    IntOp $R3 $R3 & 0x410
    StrCmp $R3 0 0 done
    StrCpy $R1 1
  done:
FunctionEnd

; Input $R0: the existing .lnk path. Edit the same COM object in place,
; without resolving/searching for moved targets or recreating a shortcut.
Function StringNote_RetargetLegacyShortcut
  Call StringNote_IsLocalPlainFile
  StrCmp $R1 1 0 done

  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("$R0",${STGM_READWRITE}).r2'
      StrCmp $2 0 0 release_file
      ; Read the raw path; never call Resolve (which can locate another copy).
      ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,4).r2'
      StrCmp $2 0 0 release_file
      StrCmp $3 "$INSTDIR\current\StringNote.exe" 0 release_file
      ${IShellLink::SetPath} $0 '("$INSTDIR\StringNote.exe").r2'
      StrCmp $2 0 0 failed

      ; Only move attributes that still name the same legacy executable/dir.
      ; Keep custom working directories, icons, arguments, etc. intact.
      ${IShellLink::GetWorkingDirectory} $0 '(.r3,${NSIS_MAX_STRLEN}).r2'
      StrCmp $2 0 0 icon
      StrCmp $3 "$INSTDIR\current" 0 icon
      ${IShellLink::SetWorkingDirectory} $0 '("$INSTDIR").r2'
      StrCmp $2 0 0 failed
      icon:
      ${IShellLink::GetIconLocation} $0 '(.r3,${NSIS_MAX_STRLEN},.r4).r2'
      StrCmp $2 0 0 save
      StrCmp $3 "$INSTDIR\current\StringNote.exe" 0 save
      ${IShellLink::SetIconLocation} $0 '("$INSTDIR\StringNote.exe",$4).r2'
      StrCmp $2 0 0 failed
      save:
      ${IPersistFile::Save} $1 '("$R0",1).r2'
      StrCmp $2 0 0 failed
      DetailPrint "Repaired legacy StringNote shortcut: $R0"
      Goto release_file

      failed:
      DetailPrint "Could not repair legacy StringNote shortcut: $R0"
      release_file:
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
  done:
FunctionEnd

; Testable with private fixture directories instead of the real shell folders.
!macro StringNote_RepairLegacyShortcuts defaultRoot desktop programs noShortcuts
  ${If} $INSTDIR == "${defaultRoot}"
  ${AndIf} "${noShortcuts}" != "1"
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $R0
    Push $R1
    Push $R2
    Push $R3
    Push $R4
    StrCpy $R0 "$INSTDIR\StringNote.exe"
    Call StringNote_IsLocalPlainFile
    ${If} $R1 = 1
      StrCpy $R0 "${desktop}\StringNote.lnk"
      Call StringNote_RetargetLegacyShortcut
      StrCpy $R0 "${programs}\StringNote.lnk"
      Call StringNote_RetargetLegacyShortcut
    ${EndIf}
    Pop $R4
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro StringNote_RepairLegacyShortcuts "$LOCALAPPDATA\StringNote" "$DESKTOP" "$SMPROGRAMS" "$NoShortcutMode"
!macroend
