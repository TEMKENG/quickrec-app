# QuickRec Erweiterungsbericht (L4-Funktionsstand)

> Historischer Implementierungsbeleg (L4). Aktive Entwicklerreferenz: [../agent.md](../agent.md), [CONTEXT.md](CONTEXT.md) und [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md). UI-Redesign-Nachweise: [UI_UX_REDESIGN_REPORT.md](UI_UX_REDESIGN_REPORT.md).

## Umgesetzter Funktionsumfang

- **ASR-Katalog & Persistenz:** Abwärtskompatible `settings.json` (Standard: Whisper Small); SHA-256-gepinnte Downloads für Whisper Large V3 Q5_0 und Large V3 Turbo Q5_0; separates Einstellungsfenster mit Event-Synchronisierung.
- **Meeting-Modus:** Abschnittsweiser Whisper-Fallback sowie natives Nemotron-3.5-Streaming über lokales `NeMo-Speech.cpp` (`/v1/audio/transcriptions/realtime`); getrennte Mikrofon- (`Ich`) und Systemaudio-Kanäle mit chronologischer Wort-Zusammenführung, optionaler `nemotron-3-diarization`-Konfiguration, editierbaren Sprecherlabels, lokaler Stichwort-Aktionspunkterkennung und `YYYYMMDD_HHMM_Aufnahme`-TXT/SRT-Export. Parakeet TDT V3 bleibt als reines Batch-Modell ausgewiesen.
- **Lokale Transkript-KI:** SHA-256-gepinnter On-Demand-Download von `Qwen2.5-0.5B-Instruct` (GGUF) und `llama.cpp` (CPU + optionales NVIDIA-CUDA-12.4-Paket mit CPU-Fallback, 5-min-Idle-Entladung), Streaming-Antworten und nichtdestruktive Bereinigung für Video- und Meetingtranskripte.

## Verifizierte Pfade und offene Grenzen

- **Verifiziert:** Rust-Check/Unit-Tests, UI-Syntax/DOM, Einstellungs- und Sprechersegment-Selbsttests, `meetingnemo`-Mikrofon-Livestream mit synthetischer Sprache sowie lokale Qwen-Auswertung bei installierter Runtime.
- **Offen / eingeschränkt:** End-to-End-Test der Systemaudio-Diarisierung mit lokal installierten Diarisierungsgewichten, frischer Erstdownload der 491-MB-KI-/376-MB-CUDA-Pakete auf einem Leer-PC, reale WER/CER-/Latenz-Benchmarks ([performance/ASR_MODEL_BENCHMARK.md](performance/ASR_MODEL_BENCHMARK.md)), fehlende Windows-Vulkan-/Metal-Unterstützung sowie keine Meeting-Audiopersistenz.
