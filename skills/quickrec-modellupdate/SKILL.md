---
name: quickrec-modellupdate
description: Sprachmodelle und lokale KI-Runtimes in QuickRec aktualisieren und Artefakte, Modellkatalog und unterstützte Betriebsarten abgleichen.
---

# Modell oder Runtime aktualisieren

1. Modell-ID und Anbieter mit `rg -n` im Backend suchen. Whisper-Artefakte und ASR-Katalog liegen in `src-tauri/src/transcribe.rs`, die NeMo-Installation in `src-tauri/src/transcribe/nemo.rs`, Qwen und llama.cpp in `src-tauri/src/transcript_ai.rs`.
2. Revision, Lizenz und benötigte Hardware anhand der offiziellen Veröffentlichung prüfen. Bei direkt heruntergeladenen Artefakten URL, Dateiname, Größe und SHA-256 mit den Angaben für genau diese Datei abgleichen. Fehlt ein belastbarer Digest, die Prüfsumme vor der Änderung klären. Bei NeMo die vom Runtime-Installer unterstützte Modell-ID prüfen.
3. Bei ASR-Änderungen `model_catalog`, Installationsstatus und Auswahl in den Frontend-Quellteilen unter `src/app/` abgleichen. Bestehende gespeicherte IDs weiter auflösen. Batch, abschnittsweise Whisper-Erkennung, natives Nemotron-Streaming und optionale Sprechertrennung jeweils nur dort anbieten, wo der Ausführungspfad sie unterstützt.
4. Bei geänderten JS-Teilen `npm run build` ausführen. Mit `npm run build:check`, `npm run test:smoke` und `cargo test --locked --manifest-path src-tauri/Cargo.toml` prüfen. Für IPC und fehlende Modelle die passenden Modi im [Selbsttest](../quickrec-selbsttest/SKILL.md) verwenden.
5. Geänderte Voraussetzungen und Betriebsarten in der Entwicklerreferenz und bei Bedarf im Handbuch nachführen. Im Bericht angeben, ob Inferenz mit installiertem Modell geprüft wurde. Große Modell- und Runtime-Downloads benötigen einen ausdrücklichen Auftrag.
