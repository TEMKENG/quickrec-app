# Changelog

Notable changes to QuickRec are documented here. This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning 2.0.0](https://semver.org/).

## Versioning policy

QuickRec versions use `MAJOR.MINOR.PATCH`:

- `MAJOR`: incompatible changes to application behavior, configuration, or data.
- `MINOR`: backward-compatible user-facing features.
- `PATCH`: backward-compatible bug fixes and maintenance.

Release versions must stay aligned in `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.lock`. Do not assign a release version or date until the release is actually prepared. Keep unreleased work under `Unreleased`.

The changelog uses 0.0.1 as its baseline. Historical Git tags were not imported.

## [Unreleased]

## [0.1.0] - 2026-12-16

- Transkripte lassen sich direkt bearbeiten und speichern; Erkennungsergebnis und Untertitel bleiben als `.orig` erhalten.
- Fragen zum Gespräch erscheinen als Chat-Verlauf je Transkript; **Enter** sendet. Die KI sieht jetzt die letzten statt der ersten zwölf Nachrichten.
- Für die Transkript-KI ist zwischen Qwen 2.5 0.5B und 1.5B wählbar.
- Im Meeting lässt sich zusätzlich Video aufnehmen: Bildschirm, Kamera oder beides in einem Bild; eine Vorschau zeigt, was aufgezeichnet wird.
- Beim Abspielen ist der gerade gesprochene Beitrag im Transkript und im Editor markiert; ein Klick springt zur Stelle.
- Heller und dunkler Modus, umschaltbar oben rechts oder unter Darstellung.
- Beliebige Audio- und Videodateien vom PC lassen sich über **Datei transkribieren** in Text und Untertitel umwandeln; das Original bleibt unverändert.
- Neue lokale Transkriptions-Engine **Parakeet TDT 0.6B V3** über sherpa-onnx für Aufnahmen und Dateien.
- Fragen zum Transkript neu geordnet: Schnellaktionen, Verlauf und großes Eingabefeld; im Meeting steht der Bereich oben und wird nach dem Beenden freigeschaltet (auch wenn zuletzt kein neuer Text kam).
- Oberfläche grundlegend neu gestaltet („Sucher“): Kamera-Sucher mit Szenen-Vorschau und Live-Zeitcode, Deck „Szene → Quellen → Aufnahme“ mit Stopp/Pause im Hauptfenster, Mediathek mit Liste und Detailansicht, eigener Meeting-Raum, neue Einstellungen, Steuerleiste und Kamera-Blase.

## [0.0.2] - 2026-12-11

- Node 26 und automatisierte GitHub-Pages-Dokumentation einrichten.

- NeMo-Transkription aufteilen und betroffene Rust-Tests gezielt auswählen.

- Frontend-Quellteile, reproduzierbarer Build und gezielte Agentenprüfungen ergänzen.

### Added

- Graphite Studio design system shared by the main window, categorized settings, Meeting Studio, camera bubble, recording toolbar, dialogs, and transcript analysis.
- Direct recording mode/device setup, progressive advanced options, actual device preflight, and adaptive layouts down to a 640-pixel window.
- Search, type/transcript filters, sorting, lazy thumbnails, and 24-item paging in the local media library.
- Higher-contrast and reduced-motion preferences, keyboard focus management, semantic recording/audio states, and a consistent Recycle Bin confirmation dialog.
- Genuine WebView2 screenshot/interaction checks and a native regression-suite wrapper, without frontend dependencies.


- Added on-demand local Qwen2.5-0.5B transcript analysis for saved recording and meeting transcripts, including token-streamed questions, summaries, key points, tasks, and cleanup.
- Added SHA-256-pinned llama.cpp CPU inference with optional NVIDIA CUDA acceleration, CPU fallback, and five-minute idle unloading.
- Meeting transcript TXT/SRT files now use the local start-time `YYYYMMDD_HHMM_Aufnahme` stem and appear in the recording library for reopening.
- Grouped advanced recording options behind a disclosure while keeping everyday modes and sources visible.
- Added clear Meeting Mode start diagnostics, explicit unavailable-model handling, and a direct Whisper setup action when the model is missing.
- Added a version-aware installer build script that copies NSIS output into `installer/`.
- Added installable Whisper Large V3 and Large V3 Turbo Q5_0 models with pinned SHA-256 verification.
- Added local NVIDIA model-cache detection and a separate Nemotron model download action after runtime installation.
- New recordings use a local `YYYYMMDD_HHMM_Aufnahme` filename based on the recording start time.
- Separated documentation for English-speaking users, German-speaking app users, and developers.
- Added a documentation index, implementation report, feature-discovery record, and ASR benchmark methodology.
- Added experimental model-catalog and model-setting UI, plus an experimental Meeting Mode with chunked Whisper transcription and TXT/SRT export.
- Added native NVIDIA Nemotron live meetings through NeMo-Speech.cpp's local realtime WebSocket API; runtime and model setup are separate.
- Added live speaker diarization for system audio, direct **Ich** attribution for microphone audio, editable speaker labels, and word-level millisecond timestamps.
- Added a separate settings window, with preference synchronization between the main and settings views.
- Model installation status now refreshes across the main and settings windows.
- Added real-application screenshots to the user-facing documentation and a Meeting Mode screenshot capture step.
- Added QuickRec artwork to the NSIS installer welcome/finish pages and set the installer/uninstaller icon explicitly.

### Changed

- Organized the recording workflow into a direct studio setup, advanced recording disclosure, and separate categorized preferences.
- Meeting audio is captured as PCM through Web Audio instead of trying to decode isolated MediaRecorder fragments.
- Whisper live transcription now reads its language from the request headers, matching Tauri's raw binary IPC payload contract.
- NeMo-Speech.cpp starts on loopback with bounded startup diagnostics and is stopped with the meeting or app; the runtime installer uses checksum-verified binary releases.
- Routed normal recordings through the selected and installed Whisper model while keeping Whisper Small as the default.
- Added model-cache checks that distinguish the NVIDIA runtime from the downloaded Nemotron weights.
- Kept microphone and system audio separate in Nemotron meetings; Whisper's mixed-source fallback remains unchanged.
- Added a Semantic Versioning policy for future releases.

### Fixed

- Meeting start now reports missing Whisper setup, unavailable model adapters, permission denials, missing devices, and missing Windows system-audio sharing in the Meeting window.
- System-audio permission is requested before microphone permission when both sources are selected, preserving the browser's user-gesture requirement.

### Limitations

- Parakeet TDT remains catalogued but is not yet wired into QuickRec's batch transcription execution path.
- Mic-only Nemotron streaming was tested with synthetic speech on the current machine; system-audio diarization still needs an end-to-end run with the diarization model installed.
- Meeting audio persistence and crash recovery are not complete.
- No real cross-model hardware benchmark results are available yet.

## [0.0.1] - Baseline

Original release date and full baseline change notes are not present in the repository history.

### Existing capabilities

- Screen, camera, microphone, and optional system-audio recording on Windows.
- Local Whisper Small setup and transcription with TXT and SRT sidecar output.
- Recording library, configurable storage folder, keyboard shortcuts, and per-user Windows installation.
