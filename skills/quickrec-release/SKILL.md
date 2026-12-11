---
name: quickrec-release
description: Eine QuickRec-Version für Windows vorbereiten, Versionsstände abgleichen und den angeforderten Installer prüfen.
---

# Release vorbereiten

1. Von einem sauberen, abgestimmten Stand ausgehen. Versionssprung anhand der Versioning policy in `CHANGELOG.md` bestimmen und die Einträge unter Unreleased der Version zuordnen.

2. Version in `package.json`, `src-tauri/Cargo.toml` und `src-tauri/tauri.conf.json` abgleichen. Die eigenen Paketversionen in beiden Lockdateien synchronisieren und den Diff auf unbeabsichtigte Dependency-Updates prüfen.

3. `npm ci`, `npm run build:check`, `npm run test:smoke` und `cargo test --locked --manifest-path src-tauri/Cargo.toml` ausführen. Native Tests mit isoliertem Aufnahmeordner gemäß AGENTS.md auswählen.

4. Vor der Veröffentlichung den Release-Commit und den lokalen Arbeitsstand mit Gitleaks 8 prüfen. Aus dem Repository-Stamm in einem vollständigen Checkout mit aktuellen Branches und Tags ausführen:

   ```powershell
   gitleaks version
   gitleaks git --log-opts="--all" --redact=100 .
   if ($LASTEXITCODE -ne 0) { throw 'Historienprüfung klären' }
   gitleaks dir --redact=100 .
   if ($LASTEXITCODE -ne 0) { throw 'Arbeitsverzeichnis prüfen' }
   ```

   Ein Treffer oder Scannerfehler hält die Veröffentlichung an. Nur Regel, Pfad und gegebenenfalls Commit dokumentieren. Betroffene Zugangsdaten bei bestätigtem Fund sperren oder rotieren lassen und nach der Bereinigung erneut prüfen. Version, geprüften Commit, Umfang und Ergebnis festhalten.

5. Bei beauftragtem Installer unter Windows `npm run build:installer` ausführen und die erzeugte Setup-Datei in `installer/` prüfen. Bei beauftragter Veröffentlichung Tag, Version, Changelog und Asset abgleichen.
