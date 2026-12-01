; Records the installer's own file name, e.g. "Restro OS Setup - BLR-IND [K7PQ-X9MA].exe".
; The app reads the outlet setup code from it on first launch, so the computer sets itself up for that outlet.
!macro customInstall
  FileOpen $0 "$INSTDIR\resources\install-source.txt" w
  FileWrite $0 "$EXEFILE"
  FileClose $0
!macroend
