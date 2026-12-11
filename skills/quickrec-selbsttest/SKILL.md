---
name: quickrec-selbsttest
description: Native Windows-Regressionen in QuickRec mit isolierten Daten prüfen und den passenden WebView2-Testmodus auswählen.
---

# Nativen Selbsttest ausführen

1. Betroffene Funktion zuordnen und den aktuellen Debug-Build mit `cargo build --locked --manifest-path src-tauri/Cargo.toml` erstellen. Eine offene Demo kann globale Hotkeys belegen.
2. Für einen Test ohne echte Aufnahme und Modelldownload einen dieser Modi wählen:

   | Modus | Erwartung in result.json |
   |---|---|
   | meetingipc | rawPcmIpcAccepted bestätigt den binären Audioaufruf. |
   | meetingblocked | missingNemoRuntimeVisible, nemoSetupOffered und setupOffered bestätigen die Hinweise bei fehlenden Komponenten. |
   | meetingsegments | valid bestätigt Sprecherwechsel, Zeitstempel und das Speichern synthetischer Segmente. |
   | settingswindow | gearOpened, settingsButtonOpened und closed bestätigen beide Öffnungswege und das Schließen. |

3. Aus dem Repository-Stamm in PowerShell starten. Für jeden Lauf eine neue Kennung verwenden, da das Skript seinen vorherigen Ausgabeordner leert.

   ```powershell
   $runId = [guid]::NewGuid().ToString('N')
   $exe = 'src-tauri/target/debug/quickrec.exe'
   powershell -NoProfile -File selftest.ps1 -Exe $exe -Mode meetingsegments -RunId $runId
   $result = Get-Content -Raw "$env:TEMP/qrtest-out-$runId/result.json" | ConvertFrom-Json
   if (-not $result.valid) { throw 'Segmentprüfung fehlgeschlagen' }
   ```

4. Bei abweichendem Cargo-Zielverzeichnis den EXE-Pfad anpassen. Modus und Ergebnisfelder gemeinsam wechseln. `selftest.ps1` setzt für diese Modi `QR_DIR` auf den temporären Aufnahmeordner. Auf fehlende Ergebnisse, FEHLER und verbliebene Prozesse prüfen.
5. Die Standardauswahl von `tools/validate-ui.ps1` enthält Aufnahmetests. Echte Bildschirm-/Tonaufnahmen und große Downloads nur im ausdrücklich beauftragten Umfang ausführen. Im Bericht Modus und Ergebnis nennen.
