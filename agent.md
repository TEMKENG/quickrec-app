# QuickRec — Aufgaben- und Wirkungs-Landkarte (L1)

Regeln und projektspezifische Skills: [AGENTS.md](AGENTS.md) · Doku-Katalog: [docs/CONTEXT.md](docs/CONTEXT.md).
Lokales Windows-Desktop-Aufnahmestudio (Tauri v2, Rust 2021 MSVC, WebView2, bundlerfreies HTML/CSS/JS unter `ui/`). Nur die passende Zeile und direkte Zielquellen öffnen; keine Arbeitsbranch-Namen in Dokumenten hinterlassen.

## Aufgaben-Routing und Wirkungskette (Hits)

| Aufgabe | Kontrakt / Doku (L2/L3) | Primäre Quellen | Mitbeachten (Hits) & Prüfung |
|---|---|---|---|
| Studio-UI, Mediathek, Settings-Ansicht, Overlays | [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md), [UI_UX_DESIGN.md](docs/UI_UX_DESIGN.md) | `ui/index.html`, `ui/design-system.css`, `ui/app.css`, `ui/icons.js`, `ui/studio.js`, `ui/bubble.html`, `ui/toolbar.html` | Script-Reihenfolge in `index.html` strikt **`icons.js` → `app.js` → `studio.js`** (geteilte Globals). `settings` nutzt dieselben echten Controls (`index.html?settings`). Ansichten hängen an `body[data-view|data-phase|data-scene|data-shape]` + `.has-result`. Test: `node tools/check-ui.mjs` |
| Aufnahme-Engine, Medien-Mix, Fenster-IPC & Shutdown | [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md) | `src/app/*.js` (Index: `src/INDEX.md`; `ui/app.js` ist generiert), `src-tauri/src/main.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json` | Tauri-Commands **immer `async`** (kein UI-Thread-Block); `rec_begin` → binäre `rec_chunk` (`writeQueue`) → `rec_end`/`rec_abort`; Shutdown wartet auf offene Saves; `settings.json` rückwärtskompatibel (`serde(default)`). Test: `cargo check --manifest-path src-tauri/Cargo.toml` |
| Batch-ASR (Whisper, Parakeet/sherpa-onnx), Datei-Import & Meeting-Streaming (Nemotron) | [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md) | `src-tauri/src/transcribe.rs`, `src-tauri/src/transcribe/nemo.rs`, `src-tauri/src/transcribe/sherpa.rs`, `src/app/*.js` (Index: `src/INDEX.md`; `ui/app.js` ist generiert) | WebView2 liefert 16-kHz-Mono-PCM16 als **rohen Binärbody** an `transcribe` bzw. `transcribe_import` (Parameter nur über Header `x-path`/`x-name`, `x-lang`, `x-model` — nie separate Argumente!); Import schreibt nur in den Aufnahmeordner, nie neben die Quelle. NeMo-Prozess nur Loopback, Stopp beim Ende; Parakeet ist **nur Batch** |
| Lokale Transkript-KI (Qwen / llama.cpp) | [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md) | `src-tauri/src/transcript_ai.rs`, `src/app/*.js` (Index: `src/INDEX.md`; `ui/app.js` ist generiert) | Gepinnte SHA-256-Artefakte, Server nur `127.0.0.1` + 5-min-Idle-Stopp; `cleanup_transcript` überschreibt niemals das Originaltranskript; Modellwahl `transcript_ai_model` nur über `set_transcript_ai_model`; Wiedergabe-Zeitmarken über `transcript_timeline` (dieselbe Beitragsgruppierung wie `save_transcript`); Nutzer-Bearbeitungen nur über `save_transcript` (erstes `.orig` bleibt, Sidecar-Liste in `rename`/`trash_file`); CUDA-12.4 mit CPU-Fallback (kein Vulkan/Metal) |
| Selbsttests, WebView2-Review, Screenshots, Installer | [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md) | `selftest.ps1`, `tools/check-ui.mjs`, `tools/validate-ui.ps1`, `tools/ui-review.ps1`, `tools/ui-review.mjs`, `tools/screenshots.ps1` | Vor E2E keine offene `--keep-open`-Demo laufen lassen (globale Hotkeys); Tests immer mit isoliertem `QR_DIR`; Debugport nie in Produktion öffnen |
| Release & Versionierung | [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md), [CHANGELOG.md](CHANGELOG.md) | `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.lock`, `tools/build-installer.ps1` | Alle 4 Versionsstellen beim Release synchron halten; Icons in `src-tauri/icons/` inkl. `quickrec-installer-sidebar.bmp` |
| Anwenderhandbücher (EN / DE) | [USER_GUIDE.md](docs/USER_GUIDE.md), [ANWENDERHANDBUCH.md](docs/ANWENDERHANDBUCH.md) | `docs/screenshots/` | Keine experimentellen/ungeprüften Pfade als allgemein verfügbar bewerben |

## Systemgrenzen (Live vs. Nicht implementiert)

- **Vier Tauri-Fenster:** `main` (`index.html`, min. 640×540), `settings` (`index.html?settings`, min. 680×560), `bubble` (`bubble.html`), `bar` (`toolbar.html`); die letzten zwei sind transparente Always-on-top-Overlays.
- **Dateinamen & Persistenz:** Aufnahmen/Meetings starten mit `YYYYMMDD_HHMM_Aufnahme` (Kollisionsschutz über Rust `free_name`, TXT/SRT-Sidecars synchron umbenennen/löschen). Einstellungen: `%APPDATA%\app.quickrec.desktop\settings.json` + Browser-`localStorage` (`quickrec`, `quickrecAppearance`).
- **Bewusst NICHT implementiert (`ghost` – niemals als vorhanden ausgeben):** Native WASAPI-Loopback-Aufnahme (Systemton nutzt `getDisplayMedia`), reine Meeting-Audiopersistenz (Ton bleibt nur im optionalen Meeting-Video), Crash-Recovery, Parakeet-Live-Streaming, AMD-Vulkan-/Apple-Metal-GPU-Beschleunigung.

## Dokumentation veröffentlichen

`mkdocs.yml` und `docs/index.md` steuern die GitHub Pages; Pushes auf main und develop veröffentlichen die zuletzt gebaute Dokumentation. Lokal: `python -m pip install -r requirements-docs.txt` und `python -m mkdocs build --strict`.

## Build und gezielte Prüfung

`npm run build` erzeugt das Bündel und den Index; `npm run build:check` prüft beide. `npm run test:affected` gibt einen ausführbaren Prüfbefehl aus und wählt Rust-Tests nach Modul; gemeinsame Konfiguration löst die gesamte Rust-Suite aus. Hook aktivieren: `git config core.hooksPath .githooks`. Große Rust-Dateien nur gezielt durchsuchen und ausschnittweise lesen.

## Schnellprüfung

```powershell
node tools/check-ui.mjs
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
python scripts/check_docs.py
# Isolierte native E2E-Suite nur auf Windows mit aktuellem Build ($env:CARGO_TARGET_DIR = "$env:TEMP\qrtarget"):
# powershell -ExecutionPolicy Bypass -File tools/validate-ui.ps1
```
