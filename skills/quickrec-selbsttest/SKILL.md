---
name: quickrec-selbsttest
description: Check native Windows regressions in QuickRec with isolated data and select the matching WebView2 test mode.
---

# Run a native self-test

1. Identify the affected feature and create the current debug build with `cargo build --locked --manifest-path src-tauri/Cargo.toml`. An open demo can occupy global hotkeys.
2. For a test without real recording or model download, choose one of these modes:

   | Mode | Expected in result.json |
   |---|---|
   | meetingipc | rawPcmIpcAccepted confirms the binary audio call. |
   | meetingblocked | missingNemoRuntimeVisible, nemoSetupOffered, and setupOffered confirm the hints for missing components. |
   | meetingsegments | valid confirms speaker changes, timestamps, and saving synthetic segments. |
   | settingswindow | gearOpened, settingsButtonOpened, and closed confirm both ways to open the window and closing it. |

3. Start from the repository root in PowerShell. Use a new ID for every run because the script empties its previous output folder.

   ```powershell
   $runId = [guid]::NewGuid().ToString('N')
   $exe = 'src-tauri/target/debug/quickrec.exe'
   powershell -NoProfile -File selftest.ps1 -Exe $exe -Mode meetingsegments -RunId $runId
   $result = Get-Content -Raw "$env:TEMP/qrtest-out-$runId/result.json" | ConvertFrom-Json
   if (-not $result.valid) { throw 'Segment check failed' }
   ```

4. Adjust the EXE path for a different Cargo target directory. Change mode and result fields together. `selftest.ps1` sets `QR_DIR` to the temporary recording folder for these modes. Check for missing results, FEHLER, and leftover processes.
5. The default selection of `tools/validate-ui.ps1` includes recording tests. Run real screen/audio recordings and large downloads only within an explicitly requested scope. State mode and result in the report.
