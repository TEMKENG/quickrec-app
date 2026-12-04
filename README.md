# QuickRec

QuickRec is a Windows desktop app for recording your screen, camera, microphone, and system audio. Recordings and transcripts are stored locally.

## Documentation

- [Documentation index](docs/README.md)
- [User documentation (English)](docs/USER_GUIDE.md)
- [Anwenderhandbuch (Deutsch)](docs/ANWENDERHANDBUCH.md)
- [Developer guide](docs/DEVELOPER_GUIDE.md)
- [Changelog and versioning](CHANGELOG.md)
- [Implementation report](docs/IMPLEMENTATION_REPORT.md)
- [ASR benchmark status](docs/performance/ASR_MODEL_BENCHMARK.md)

## Project status

The current configured app version is **1.2.0**. Meeting Mode supports Whisper Small and experimental NVIDIA Nemotron streaming, including separate microphone/system-audio tracks and live speaker labels. Mic-only Nemotron streaming has been exercised with synthetic speech; system-audio diarization still needs an end-to-end run with the diarization model installed. See the [changelog](CHANGELOG.md) and [implementation report](docs/IMPLEMENTATION_REPORT.md) for precise status and limitations.

## Build

QuickRec uses Tauri v2, Rust, HTML/JavaScript, and WebView2. Build prerequisites and commands are documented in the [developer guide](docs/DEVELOPER_GUIDE.md).

To build the Windows setup executable and copy it to `installer/`, run `npm run build:installer`.

## License

QuickRec is licensed under the [MIT License](LICENSE). Third-party runtimes and speech models have separate licenses; see the [developer guide](docs/DEVELOPER_GUIDE.md#third-party-components-and-models).
