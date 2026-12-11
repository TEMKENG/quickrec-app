# Hinweise für alle Coding-Agenten

Gilt für dieses gesamte Repository (`QuickRec`).

1. **ICM-Lesepfad strikt einhalten (< 8 000 Tokens pro Schritt):** Zuerst [`AGENTS.md`](AGENTS.md) (L0) → [`agent.md`](agent.md) (L1-Landkarte) → nur das dort verlinkte Bereichsdokument ([`docs/CONTEXT.md`](docs/CONTEXT.md), [`docs/DEVELOPER_GUIDE.md`](docs/DEVELOPER_GUIDE.md)) und direkt betroffene Quellen lesen. Niemals `docs/`, Screenshots, Build-/Target-Ordner oder Binärmodelle pauschal einlesen.
2. **Code vor Doku:** Vor jeder Arbeit `git status --short` prüfen; bei Widersprüchen gilt der aktuelle Code im Arbeitsbaum (Doku korrigieren). Historische Redesign-, Audit- und Implementierungsberichte (L4) sind keine aktuelle Testabnahme.
3. **Pflegepflicht im selben Änderungssatz:** Nur bei Struktur-, Zuständigkeits-, Vertrags- oder Prüfbefehlsänderungen [`agent.md`](agent.md) inhaltlich nachführen. Keine Sitzungsprotokolle und keine vergänglichen Arbeitsbranch-Namen in Dokumenten hinterlassen.
4. **Git- und Arbeitsdisziplin:** Bestehende lokale Änderungen schützen; kein Commit, Push, Merge, Installer-Build oder Release ohne ausdrücklichen Auftrag. Ausgeführte und ausgelassene Prüfungen ehrlich berichten.

**Projektspezifisch (`QuickRec`):** Keine ungefragten echten Bildschirm-/Kameraaufnahmen, großen Modell-/Runtime-Downloads oder Änderungen an Benutzeraufnahmen (`Videos/QuickRec`). Native Tauri-IPC-, Shutdown- und `settings.json`-Abwärtskompatibilität erhalten; Tests über `QR_DIR` isolieren.

**Build:** `src/app/*.js` bearbeiten, `npm run build` erzeugt `ui/app.js` und `src/INDEX.md`. `npm run build:check` und `npm run test:affected` ausführen. Hook: `git config core.hooksPath .githooks`. Bei generierten Konflikten Teile lösen und neu bauen.

Passenden Skill befolgen: [Änderung](skills/quickrec-aenderung/SKILL.md), [Dokumentation](skills/quickrec-doku/SKILL.md), [Selbsttest](skills/quickrec-selbsttest/SKILL.md), [Modellupdate](skills/quickrec-modellupdate/SKILL.md), [Release](skills/quickrec-release/SKILL.md). Conventional Commits; Git-Identität der Nutzerin/des Nutzers, keine KI-Trailer. Neue Aufgabe = neue Sitzung.

Arbeitsbranch aus `develop` erstellen. Vor dem PR auf Konflikte mit dem Zielbranch prüfen. Große Quellen per `rg -n` und Zeilenfenster lesen. Modellgröße der Aufgabe anpassen, nur benötigte Konnektoren aktivieren und Testausgaben kurz halten.
