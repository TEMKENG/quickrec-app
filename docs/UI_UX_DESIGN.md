# QuickRec UI/UX-Design „Sucher“

Diese Seite beschreibt das aktuelle Gestaltungskonzept der Oberfläche. Sie löst das frühere Graphite-Studio-Konzept ab; dessen Bericht bleibt als historischer Beleg in [UI_UX_REDESIGN_REPORT.md](UI_UX_REDESIGN_REPORT.md).

## Leitidee

QuickRec ist eine Kamera. Das Hauptfenster zeigt deshalb keinen Dashboard-Raster, sondern einen **Sucher**: eine Vorschau der gewählten Szene mit Sucherecken, Drittel-Linien und einer HUD-Zeile für Zustand, Laufzeit, Format und Quellen. Darunter liegt das **Deck** mit drei Zonen, die von links nach rechts gelesen werden: **Szene → Quellen → Aufnahme**.

- Eine einzige Farbe trägt Bedeutung: **Tally-Rot** steht ausschließlich für „Aufnahme / Start“.
- Auswahl wird **invertiert** dargestellt (helles Feld, dunkle Schrift) statt mit einer zweiten Akzentfarbe.
- Warmes Tintenschwarz, knochenweiße Schrift und eine Monospace-HUD-Typografie (Cascadia) geben der App ihre eigene Identität.
- Zustandsfarben: Grün für bereit/lokal, Bernstein für Pause/Warnung, ein kühles Blau ausschließlich für den Tastaturfokus.

## Nutzerführung

| Ansicht | Aufbau | Hauptaktion |
|---|---|---|
| **Aufnehmen** | Sucher zeigt die gewählte Szene (Bildschirm + Kamera, nur Bildschirm, nur Kamera) und die gewählte Kameraform. Darunter Deck und „Zuletzt aufgenommen“. | Runder Tally-Knopf **Aufnahme starten** |
| **Während der Aufnahme** | HUD zeigt `REC` und den Zeitcode, die Sucherecken werden rot. Der Startknopf wird zu **Stoppen & speichern** und **Pause/Fortsetzen**; die schwebende Leiste bleibt zusätzlich verfügbar. | Stoppen & speichern |
| **Nach der Aufnahme** | Das fertige Video ersetzt den Sucher, darunter Titel (umbenennbar), Transkript und lokale Auswertung nebeneinander. | **Neue Aufnahme** führt zurück zum Sucher |
| **Mediathek** | Raster mit Suche, Filter und Sortierung. Ein geöffneter Eintrag wird zu **Liste + Detail** (links kompakte Liste, rechts Video, Transkript, Auswertung). | Öffnen |
| **Meeting** | Eigener Raum über dem Fenster: Kopfzeile mit Titel und Zeitcode, Quellen-/Modellwahl, Transport, Live-Transkript mit farbigen Sprechern; rechts Notizen, Sicherung und eine flache Auswertung (KI-Aktionen als kompakte Chips, Status auf zwei Zeilen gekürzt). | Meeting starten / Beenden |
| **Einstellungen** | Eigenes Fenster mit Kategorieleiste und ruhigem Formularlayout. Nutzt dieselben echten Bedienelemente wie das Hauptfenster. | Fertig |

**Chat:** Eigene Fragen rechts (`--ink-4`), Antworten links (`--ink-1`), Uhrzeit je Blase, Absender nur für Screenreader. Bearbeiten ersetzt die Transkriptanzeige durch ein Textfeld; keine zweite Ansicht daneben.

**Farbschema:** Dunkel ist Standard; `:root[data-theme=light]` in `design-system.css` überschreibt nur die Tokens (`--bone` ist dort dunkel). Keine festen Farbwerte für Text und Flächen verwenden. Blase und Steuerleiste bleiben dunkel.

**Fragen zum Gespräch** (Ergebnis und Meeting): Schnellaktionen in zwei Spalten, Verlauf, großes mitwachsendes Fragefeld mit Button darunter. Ohne Transkript oder während eines Meetings erscheint nur ein Hinweissatz statt deaktivierter Bedienelemente. **Datei transkribieren** steht unter dem Aufnahmeknopf und im Kopf der Mediathek.

Selten benötigte Optionen (Kameraform, Countdown, Format) liegen im aufklappbaren **Feinschliff**; Modelle und Sprechertrennung des Meetings ebenso in einem eigenen Aufklappbereich.

## Komponenten

- `ui/design-system.css`: Tokens (`--ink-*`, `--bone`, `--tally`, Zustandsfarben, 4-px-Abstände, Radien, Bewegung), Schalter, Knöpfe (`.btn`, `.accent`, `.primary`, `.ghost`, `.icon-btn`), Felder, Status, Toast, Dialoge, Hochkontrast, reduzierte Bewegung, Forced Colors.
- `ui/app.css`: Topbar mit Segmentnavigation, Sucher, Deck, Ergebnis, Mediathek (Raster und Liste/Detail), Einstellungsfenster, Meeting-Raum, Umbrüche.
- `ui/studio.js`: Ansichten, HUD-Text, Aufnahmephasen (`body[data-phase]`), Szene/Kameraform (`body[data-scene]`, `body[data-shape]`), Transport im Deck, Meeting-Modal mit `inert`.
- `ui/toolbar.html`, `ui/bubble.html`: schwebende Leiste als Tally-Pille, Kamera-Blase mit Symbolsteuerung.

Alle bestehenden DOM-IDs, IPC-Aufrufe, Tauri-Events und `localStorage`-Schlüssel sind unverändert.

## Anpassung an Fenstergrößen

- ab 1081 px: Deck in drei Zonen nebeneinander;
- 761–1080 px: Szene oben, Quellen und Aufnahme nebeneinander;
- bis 760 px: alles einspaltig, der Startknopf bleibt unten im Fenster angeheftet;
- Mediathek mit geöffnetem Eintrag: ab 901 px Liste + Detail, darunter gestapelt;
- Sucherhöhe folgt der Fensterhöhe (`clamp`), Transkript und Auswertung ordnen sich per Container-Query neben- oder untereinander an.

Geprüft werden 720 × 620 @ 1,0, 640 × 540 @ 1,25 und 1280 × 860 @ 1,5 ohne horizontalen Überlauf.

## Barrierefreiheit

Sichtbarer Fokus mit eigener Fokusfarbe, beschriftete Symbolknöpfe, `aria-pressed` für Szene und Form, Statusmeldungen über `role=status`, Meeting als Tastaturmodal mit Fokusfalle und Escape, echte `<dialog>`-Elemente. Reduzierte Bewegung (Windows-Vorgabe und eigener Schalter) und höherer Kontrast wirken in allen vier Fenstern.

## Prüfung

Die Gestaltung wurde in der laufenden Windows-App (WebView2) mit `tools/ui-review.ps1` und `tools/ui-review.mjs` geprüft und die Screenshots unter `docs/screenshots/` daraus erzeugt; die Ergebnisse liegen in `docs/screenshots/ui-review-results.json`.

![Aufnehmen](screenshots/hauptfenster.png)

![Während der Aufnahme](screenshots/waehrend-der-aufnahme.png)

![Meeting](screenshots/meeting-modus.png)
