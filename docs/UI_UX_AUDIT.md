# UI/UX-Audit – Ausgangspunkt des Premium-Redesigns

> Historisches Design-Audit (L4). Aktiver Einstieg für Agenten: [../agent.md](../agent.md) und [CONTEXT.md](CONTEXT.md).

## Umfang
Alle drei HTML-Fenster, sämtliche eingebetteten CSS-/JS-Regeln, Rust-Fenster-/IPC-Konfiguration, ASR-Katalog, lokale KI, beide Handbücher, Entwicklerdokumentation, Selbsttests und Screenshotwerkzeug geprüft. Ausgangsbilder unter `screenshots/before/` sichern den **vorgefundenen Arbeitsstand**, nicht nur HEAD. Bereits vorhandene Änderungen bleiben erhalten.

## Befunde
- Der Startknopf ist sichtbar, aber Modus und Quellen sind in den Einstellungen versteckt. Der Alltagspfad benötigt einen Fensterwechsel.
- 340-px-Spalte, Mindestbreite 940 px, keine echte adaptive Hauptansicht. Meetings können bei kleinen Fenstern überlaufen.
- Emoji-basierte Icons, viele gleichgewichtige Flächen, kleine Typografie und kaum Orientierung zwischen Aufnahme, Mediathek und Einstellungen.
- Leere schwarze Videofläche erklärt den Workflow nur mit Kleingedrucktem; Mediathek ohne Suche, Filter oder Sortierung. Alle Videos werden sofort geladen.
- Einstellungen sind eine lange ungruppierte Liste. Die vorhandene Modellauswahl trennt Batch und Streaming korrekt; diese Semantik muss erhalten bleiben.
- Aufnahmeleiste zeigt keine tatsächlichen Audioquellen und keinen ausgeschriebenen Pause-/Aufnahmestatus. Kameraaktionen nur bei Hover sichtbar.
- Fokuszustände, reduzierte Bewegung, Dialogfokus und zugängliche Namen sind unvollständig. Browser-`confirm` unterbricht das visuelle System.
- Meetingtext besitzt bereits echte Sprecher, Wortzeiten und Umbenennung. Diese Fähigkeiten dürfen nicht durch ein Mockup ersetzt werden. Native Systemaudio-Diarisierung und lokale Qwen-Auswertung sind im vorgefundenen Bericht nur teilweise verifiziert.

## Richtung
**Graphite Studio**: ruhige Graphitflächen, warmes Korallrot für Aufnahme, Iris für lokale Intelligenz, Mint für lokale Bereitschaft. Schmale Desktopnavigation statt Dashboard-Kacheln. Konsistente Linienicons, tabellarische Zeitangaben und klar lesbare Segoe-UI-Typografie.

1. Quellen und drei illustrierte Moduskarten direkt neben dem Ergebnis; seltene Aufnahmeparameter in einer echten Disclosure.
2. Mediathek als navigierbarer Workspace mit Suche, Typfilter, Sortierung und seitenweise/lazy geladenen Vorschauen.
3. Einstellungsfenster mit fünf Aufgabenbereichen; keine erfundenen Backendoptionen.
4. Lesefokussiertes Meeting-Studio, lokale KI-Ergebnisse vom Original getrennt, kohärente echte Dialoge.
5. Gemeinsame Tokens für alle Fenster; kurze Zustandsübergänge und reduzierte Bewegung.
6. Native Windows-Laufzeit mit vorhandenen Selbsttests und echten Screenshots prüfen; nicht verifizierbare Hardware-/Modellpfade ausdrücklich dokumentieren.
