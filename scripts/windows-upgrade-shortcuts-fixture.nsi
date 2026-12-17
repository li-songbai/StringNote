; No product installation: only test the same migration macro in private folders.
Target x86-unicode
Unicode true
Name "StringNote Shortcut Regression Fixture"
OutFile "${FIXTURE_OUT}"
InstallDir "$EXEDIR\LocalAppData\StringNote"
RequestExecutionLevel user
SilentInstall silent
Var NoShortcutMode

!include FileFunc.nsh
!include "${MIGRATION_HOOK}"

Section
  ${GetOptions} $CMDLINE "/NS" $0
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}
  !insertmacro StringNote_RepairLegacyShortcuts "$EXEDIR\LocalAppData\StringNote" "$EXEDIR\Desktop" "$EXEDIR\Programs" "$NoShortcutMode"
SectionEnd
