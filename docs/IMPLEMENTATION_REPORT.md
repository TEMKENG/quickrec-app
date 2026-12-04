# QuickRec Erweiterungsbericht

## Repository-Analyse

QuickRec basiert auf Tauri v2, Rust, plain HTML/JavaScript und WebView2. Die bestehende Whisper-Implementierung speichert das Binary und das Small-Modell lokal, dekodiert Audio im Frontend und erzeugt TXT/SRT.

## Implementiert

- Zentrale ASR-Modellübersicht mit Anbieter, Lizenz, Hardware, Status und normalen/Streaming-Anwendungsfällen.
- Persistente ASR-Einstellungen in der bestehenden `settings.json`.
- Whisper Small bleibt der kompatible Standard für bestehende Installationen.
- Installierbare Whisper Large V3 und Large V3 Turbo Modelle in Q5_0-Quantisierung, jeweils mit fest gepinntem SHA-256.
- Eigenständiger Meeting-Modus mit Mikrofon-, Systemaudio- oder Mischquelle.
- Abschnittsweise Whisper-Live-Transkription mit Pause/Fortsetzen und deutlicher Kennzeichnung.
- Native Nemotron-Live-Transkription über die lokale NeMo-Speech.cpp-Realtime-WebSocket-API; Parakeet bleibt als Batch-Modell gekennzeichnet.
- Getrennte Mikrofon-/Systemaudio-Streams für Nemotron, Systemaudio-Diarisierung mit Nemotron 3 Diarization, stabile Meeting-Sprecherlabels und bearbeitbare Namen.
- Modellbasierte Wort-Zeitstempel in Millisekunden sowie sprechergruppierte Live-Blöcke und TXT/SRT-Ausgabe.
- Eigenständiges Einstellungsfenster mit Synchronisierung von Browser-Einstellungen, ASR-Einstellungen und Modellstatus.
- Aufnahme-Einstellungsüberschrift und Zahnrad öffnen dasselbe separate Einstellungsfenster; Modellauswahl zeigt Details nur für das gewählte Modell.
- Nicht installierte Meeting-Modelle bleiben auswählbar und zeigen die passende Runtime-/Modellinstallation direkt im Meeting-Fenster; Diarisierung ist separat vom ASR-Modell auswählbar.
- Live-Transkriptvorschau zeigt sofort eine ungefähre lokale Zeitmarke; finale Wörter werden mit kanalbezogenen Audio-Uhren chronologisch zwischen Mikrofon und Systemaudio einsortiert.
- Segment-Rendering mit TXT/SRT-Speicherung.
- Lokale Aktionspunkt-Erkennung als ausgewählte futuristische Funktion.
- Lokale Qwen2.5-0.5B-Transkriptanalyse mit Token-Streaming für Video- und Meetingtranskripte, Schnellaktionen und Folgefragen.
- SHA-256-geprüfter On-Demand-Download von Modell und llama.cpp-CPU-Runtime; optionales NVIDIA-CUDA-Paket mit CPU-Fallback und automatischem Entladen nach fünf Minuten Inaktivität.
- Gespeicherte Meeting-TXT/SRT-Dateien nutzen den Startzeit-Dateinamen und bleiben in der Bibliothek zum erneuten Öffnen verfügbar.

## Verifizierte Laufzeit

Rust-Tests und -Typprüfung, JavaScript-Syntaxprüfung, Tauri-Konfigurationsparsing sowie die UI-Selbsttests für strukturierte Sprechersegmente, Modell-Preflight und das Einstellungsfenster liefen erfolgreich. Der `meetingnemo`-Selbsttest mit synthetischer Sprache lief gegen die installierte NeMo-Speech.cpp-Runtime und Nemotron-ASR und lieferte drei zeitgestempelte Transkriptsegmente; Meeting-Stopp und Serverbereinigung waren erfolgreich. Die installierte CLI bestätigt `--diar-model`; ihr Modellindex enthält das Diarisierungsartefakt samt Dateigröße und SHA-256. Das Diarisierungsmodell selbst ist auf diesem Rechner nicht installiert, deshalb wurde die tatsächliche Systemaudio-Sprechertrennung nicht Ende-zu-Ende getestet. Die neuen UI-Selbsttests prüfen außerdem die Live-Zeitmarke, chronologische Zusammenführung zweier Audiokanäle und weiterhin auswählbare Modelle im nicht installierten Zustand.

- Whisper Small: vorhandene Download-/SHA-256-Implementierung erhalten.
- Whisper Large V3/Large V3 Turbo: Downloads verwenden die offiziellen quantisierten Artefakte und veröffentlichte SHA-256-Prüfsummen; lokaler Modellstatus wird anhand der erwarteten Dateigröße ermittelt.
- Parakeet: in NeMo-Speech.cpp laut offizieller Dokumentation unterstützt; keine Binaries und Hashes erfunden.
- Nemotron 3.5: QuickRec startet NeMo-Speech.cpp lokal, wartet bis zu drei Minuten auf die Runtime und streamt PCM16-Audio über die Realtime-API. Der Mikrofon-Livepfad mit Wortzeiten wurde mit synthetischer Sprache erfolgreich geprüft; der Windows-Runtime-Installer läuft im Binary-only-Modus.
- Nemotron 3 Diarization: Runtime-Index und lokaler Installationsstatus werden geprüft; Realtime-Konfiguration und getrennte Audiowege sind implementiert. Die Modellgewichte waren für einen Systemaudio-Diarisierungstest nicht lokal vorhanden.
- Lokale Transkript-KI: Modell- und Runtime-Downloads, Streaming-Events und UI-Integration sind implementiert. Die eigentliche Qwen-Generierung wurde mangels lokal geladenem 491-MB-Modell noch nicht Ende-zu-Ende ausgeführt.

## Repository

Das Projekt wird derzeit lokal gepflegt und hat keinen konfigurierten Remote. Der Bericht referenziert bewusst keine kurzlebigen Branches oder Commit-IDs.

## Bekannte Einschränkungen

- Die Systemaudio-Sprechertrennung benötigt zusätzlich Nemotron 3 Diarization; deren End-to-End-Test mit installierten Modellgewichten steht noch aus. Andere Hardware-/Runtimekombinationen sind ebenfalls nicht getestet.
- Der Whisper-Meeting-Fallback arbeitet abschnittsweise und ist kein natives Streaming.
- Es liegen noch keine realen WER/CER-, RAM-/GPU- oder Latenzmessungen vor.
- Die Windows-Runtime nutzt NVIDIA CUDA, wenn `nvidia-smi` eine NVIDIA-GPU erkennt; andernfalls läuft llama.cpp auf der CPU. Offizielle Windows-Vulkan-Artefakte waren für die gepinnte Runtime nicht verfügbar, daher sind AMD/Vulkan und Apple/Metal nicht unterstützt.
- Die lokale KI benötigt beim ersten Einsatz Internet für etwa 491 MB Modellgewichte; auf NVIDIA-Systemen kommen etwa 376 MB CUDA-Runtime hinzu.
- Parakeet ist nicht als Live-Meeting-Engine verfügbar, da es kein natives Streaming-Modell ist.
