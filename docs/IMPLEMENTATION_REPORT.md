# QuickRec Erweiterungsbericht

## Repository-Analyse

QuickRec basiert auf Tauri v2, Rust, plain HTML/JavaScript und WebView2. Die bestehende Whisper-Implementierung speichert das Binary und das Small-Modell lokal, dekodiert Audio im Frontend und erzeugt TXT/SRT.

## Implementiert

- Zentrale ASR-Modellübersicht mit Anbieter, Lizenz, Hardware, Status und normalen/Streaming-Anwendungsfällen.
- Persistente ASR-Einstellungen in der bestehenden `settings.json`.
- Whisper Small bleibt der kompatible Standard für bestehende Installationen.
- Transparente Kennzeichnung nicht verifizierter Whisper-Large- und NVIDIA-Runtime-Optionen.
- Eigenständiger Meeting-Modus mit Mikrofon-, Systemaudio- oder Mischquelle.
- Abschnittsweise Whisper-Live-Transkription mit Pause/Fortsetzen und deutlicher Kennzeichnung.
- Wiederholtes Segment-Rendering mit TXT/SRT-Speicherung.
- Lokale Aktionspunkt-Erkennung als ausgewählte futuristische Funktion.

## Verifizierte Laufzeit

Die Rust-Anwendung kompiliert. Die folgende Runtime-/Hardware-Matrix bleibt ein echter Testpunkt statt erfundener Aussage:

- Whisper Small: vorhandene Download-/SHA-256-Implementierung erhalten.
- Whisper Large V3/Large V3 Turbo: keine unbestätigten SHA-256-Downloads eingebaut.
- Parakeet: in NeMo-Speech.cpp laut offizieller Dokumentation unterstützt; keine Binaries und Hashes erfunden.
- Nemotron 3.5: native Streaming-Runtime in NeMo-Speech.cpp unterstützt; Windows-Installer kann über eine Nutzeraktion gestartet werden.

## Bekannte Einschränkungen

- Whisper Large Varianten sind noch nicht per Download aktiviert.
- NVIDIA-Modelle benötigen einen erfolgreich geprüften NeMo-Speech.cpp-Build und Modellcache.
- Der Whisper-Meeting-Fallback arbeitet abschnittsweise und ist kein natives Streaming.
- Es liegen noch keine realen WER/CER-, RAM-/GPU- oder Latenzmessungen vor.
- Das Projekt besitzt im aktuellen Arbeitsverzeichnis kein Git-Repository; daher konnte kein Feature-Branch erstellt werden.
