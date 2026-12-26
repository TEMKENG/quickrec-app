---
name: quickrec-aenderung
description: QuickRec-Funktionen und Fehlerkorrekturen an Frontend oder Rust-Backend umsetzen und gezielt prüfen.
---

# Änderung umsetzen

1. Mit `git status -sb` fremde Änderungen erkennen. Arbeitsbranch aus `develop` verwenden. In `agent.md` die Zeile für den betroffenen Funktionsbereich wählen.

2. Frontend-Symbole mit `rg -n <Symbol> src/INDEX.md` finden. Den passenden Teil unter `src/app/` ändern und mit `npm run build` Bündel und Index zusammen erzeugen. Bei Rust-Änderungen den zugehörigen IPC-Vertrag im Entwicklerhandbuch prüfen.

3. `npm run build:check` ausführen. `npm run test:affected` gibt einen Befehl aus. Diesen ausführen und bei Fehlern nur den betroffenen Test untersuchen.

4. Bei nutzersichtbaren Änderungen den Skill `changelog-pflege` aus `~/.agents/skills/changelog-pflege/SKILL.md` anwenden. Bei geänderten Verträgen den Aufgaben-Router nachführen. Im PR ausgeführte und ausgelassene Prüfungen nennen.
