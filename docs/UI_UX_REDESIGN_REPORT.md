# QuickRec – Graphite Studio UI/UX Redesign (L4-Prüfbeleg)

> Historischer Redesign- und Prüfbeleg (L4). Aktive Architektur- und IPC-Verträge für Agenten: [../agent.md](../agent.md), [CONTEXT.md](CONTEXT.md) und [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md). Ausgangsbefunde: [UI_UX_AUDIT.md](UI_UX_AUDIT.md).

## 1. Kernänderungen (Graphite Studio)

- **Designsystem ohne Bundler:** `ui/design-system.css` (Tokens, Fokus, Reduced Motion, Forced Colors, Kontrast), `ui/app.css` (responsive Shell ab 640×540 bzw. Settings ab 680×560), `ui/icons.js` (lokale SVG-Linienicons), Trennung in `ui/app.js` (Medien/IPC/ASR/KI) und `ui/studio.js` (Navigation, Geräte-Preflight, `inert`-Fokusführung, `quickrecAppearance`).
- **Bereiche:**
  - *Studio:* Direkt erreichbare Modi (`aria-pressed`) und Alltagsquellen; seltene Parameter hinter *Aufnahme verfeinern*; Preflight unterscheidet Auswahl und echten Gerätezugriff.
  - *Mediathek:* Suche, Typ-/Transkriptfilter, Sortierung, 24er-Seiten, lazy Videovorschauen per sauber getrenntem `IntersectionObserver`, sichere HTML-Dialoge (`textContent`).
  - *Settings & Modelle:* Echtes separates Tauri-Fenster mit 5 Kategorien (Aufnahme & Geräte, Speicherort, Transkription, KI-Modelle, Darstellung & Kürzel) auf denselben produktiven Controls; klare Trennung Batch / abschnittsweise / natives Streaming.
  - *Overlays & Meeting/KI:* Ausgeschriebener Status in `toolbar.html` anhand realer Capture-Streams; fokussierbare Kamera-Controls in `bubble.html`; lesefokussiertes Meeting-Studio mit optionalem Auto-Scroll, Zwischenspeichern und strikt vom Original getrennter KI-Ausgabe.
- **Behobene Lifecycle-Fehler:** Mediathek wartet beim Umbenennen auf sichtbare Listenaktualisierung; Shutdown im Hauptfenster wartet auf ausstehende Recorder-Stop-/Speicherereignisse (`0` `.part`-Reste).

## 2. Verifizierte Prüfergebnisse (Windows / WebView2, isolierte `QR_DIR`)

- **Rust (`cargo build --offline` / `cargo test --offline`):** 4/4 Unit-Tests bestanden ([rust-tests.txt](testing/rust-tests.txt)). Statischer Check `node tools/check-ui.mjs` bestanden.
- **WebView2-CDP-Review (`tools/ui-review.ps1` + `.mjs`):** **34/34 Interaktionen bestanden, 0 JS-Laufzeitfehler** inkl. Aufnahme, Pause/Fortsetzen, Speichern, Verwerfen, Umbenennen, Filter, Settings-Sync, Kameraformwechsel, Meeting-TXT/SRT, Whisper und lokaler Qwen-Antwort ([ui-review-results.json](screenshots/ui-review-results.json)).
- **Native Selbsttests (`tools/validate-ui.ps1`):** **10/10 Modi bestanden, 0 `.part`-Reste** ([native-regression-results.json](testing/native-regression-results.json), [close-during-recording.txt](testing/close-during-recording.txt)); zusätzlich Nemotron-Mikrofon-Streaming mit synthetischer Sprache geprüft ([nemotron-microphone.txt](testing/nemotron-microphone.txt)).

## 3. Echte Vorher-/Nachher-Belege (simulierte Testgeräte)

- **Vergleich:** Hauptfenster [vorher](screenshots/before/hauptfenster.png) / [nachher](screenshots/hauptfenster.png) · Steuerleiste [vorher](screenshots/before/steuerleiste.png) / [nachher](screenshots/steuerleiste.png).
- **Studio & Aufnahme:** [Bildschirm+Kamera](screenshots/modus-screencam.png) · [Bildschirm](screenshots/modus-screen.png) · [Kamera](screenshots/modus-cam.png) · [Geräte](screenshots/geraete-auswahl.png) · [Pausiert](screenshots/aufnahme-pausiert.png) · [Ergebnis](screenshots/aufnahme-ergebnis.png) · [Während Aufnahme](screenshots/waehrend-der-aufnahme.png) · [Kameraformen](screenshots/kamera-formen.png).
- **Settings & Modelle:** [Aufnahme](screenshots/einstellungen-recording.png) · [Speicherort](screenshots/einstellungen-storage.png) · [Transkription](screenshots/einstellungen-transcription.png) · [KI-Modelle](screenshots/ki-modelle.png) · [Meeting-Modelle](screenshots/ki-modelle-meeting.png) · [Darstellung](screenshots/einstellungen-appearance.png).
- **Meeting, Mediathek & Skalierung:** [Meeting-Setup](screenshots/meeting-setup.png) · [Live](screenshots/meeting-live.png) · [Pause](screenshots/meeting-pausiert.png) · [Abgeschlossen](screenshots/meeting-abgeschlossen.png) · [Mediathek](screenshots/mediathek.png) · [Suche](screenshots/mediathek-suche.png) · [Keine Treffer](screenshots/mediathek-keine-treffer.png) · [Transkript-Analyse](screenshots/transkript-analyse.png) · [KI-Ergebnis](screenshots/transkript-ki-ergebnis.png) · [Papierkorb](screenshots/dialog-papierkorb.png) · [Toast](screenshots/benachrichtigung.png) · Layouts [720px](screenshots/layout-720-1.png) / [640px@1.25](screenshots/layout-640-1.25.png) / [1280px@1.5](screenshots/layout-1280-1.5.png).

## 4. Bewusst offene Grenzen

- Kein Neu-Download aller Großmodelle auf leerem System getestet; Systemaudio-Mehrsprecher-Diarisierung (`nemotron-3-diarization`-Gewichte), reale Windows-Multimonitor-DPI-Umschaltung, Screenreader-Vollzertifizierung, Langzeit-/WER-Benchmarks, Meeting-Audiopersistenz und Crash-Recovery bleiben offen.
