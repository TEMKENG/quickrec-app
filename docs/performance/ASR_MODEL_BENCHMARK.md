# ASR-Model-Benchmark

> Geplantes Messprotokoll ohne erhobene Hardwarewerte (L4). Aktiver Einstieg: [../../agent.md](../../agent.md) und [../CONTEXT.md](../CONTEXT.md).

## Status

Der reale Hardware-Benchmark ist noch nicht abgeschlossen. Diese Datei enthält keine erfundenen Messwerte.

## Zuerst zu messende Systeme

- Whisper Small / whisper.cpp
- Whisper Large V3
- Whisper Large V3 Turbo
- Parakeet TDT 0.6B V3
- Nemotron 3.5 ASR Streaming 0.6B

## Identisches Testset

- Kurze deutsche Aufnahme
- Lange deutsche Aufnahme
- Englische Aufnahme
- Schnelle und langsame Sprache
- Sprecherpausen
- Hintergrundgeräusche
- 160-ms-Live-Segmente für Meeting-Streaming

## Messwerte

| Messgröße | Ziel |
|---|---|
| Modell-Ladezeit | kalt und warm |
| Transkriptionsdauer | identische Dateien |
| Real-Time Factor | audio_duration / processing_duration |
| CPU-Auslastung | durchschnittlich und maximal |
| RAM-Verbrauch | Peak Working Set |
| GPU-Auslastung | modellabhängig |
| WER/CER | nur mit Referenztranskript |
| Zeit bis erster Live-Text | Meeting-Modus |
| Mittlere/p50/p95-Latenz | Live-Chunks |
| Doppelte/verlorene Segmente | Live-Sitzung |

## Bekannte Modellfähigkeiten

- Whisper Small ist lokal mit der bestehenden whisper.cpp-Implementierung verfügbar.
- Nemotron 3.5 ist natives 160-ms-Streaming über NeMo-Speech.cpp; die offizielle Windows-Runtime ist extern installierbar.
- Parakeet TDT 0.6B V3 ist ein 25-sprachiges Batch-Modell und wird nicht als natives Live-Modell beworben.
- Whisper-Familienmodelle sind abschnittsbasiert; Live-Fallback heißt abschnittsweise und nicht natives Streaming.
