# QuickRec Developer Guide

## Stack and structure

- Tauri v2 desktop application
- Rust backend under `src-tauri/src`
- Plain HTML, CSS, and JavaScript under `ui` (no frontend bundler)
- Windows WebView2 for recording, media decode, and the UI
- `src-tauri/src/main.rs`: application state, settings, recording-file operations, windows, commands
- `src-tauri/src/transcribe.rs`: Whisper download/setup, PCM/WAV conversion, whisper.cpp execution, transcript sidecars, NeMo-Speech.cpp process lifecycle, and ASR commands
- `selftest.ps1`: interactive end-to-end testing against the real application

The browser UI captures screen/camera/microphone sources and mixes audio using Web APIs. MediaRecorder emits chunks to Rust, which appends them to a temporary file before renaming it on completion. Audio is decoded to 16-kHz mono PCM in WebView2 before transcription because Chromium MediaRecorder MP4 output is not reliably demuxed by the Rust MP4 path. Meeting Mode keeps microphone and system audio as separate streams for Nemotron; Whisper's chunked fallback continues to mix its selected sources.

Tauri commands should remain asynchronous: synchronous commands can block the WebView2 UI thread.

## Requirements and commands

- Windows 10/11 and WebView2
- Rust stable MSVC toolchain
- Visual Studio Build Tools with Desktop development with C++
- Node.js

```powershell
npm install
npx tauri dev
npx tauri build
npm run build:installer
```

`npm run build:installer` creates the NSIS installer and copies the versioned setup executable to the repository's `installer` directory.

Rust validation:

```powershell
Set-Location src-tauri
cargo check
cargo test
```

`cargo test` includes a focused regression test for meeting-language header parsing. Use the application self-tests for IPC/UI integration coverage:

```powershell
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode screencam
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode recclose
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode transcribe
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode dir
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode meetingipc
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode meetingblocked
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode meetingsegments
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode settingswindow
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode meetingnemo
```

The transcription test may download Whisper Small on first run. It uses a temporary test directory.

## Settings compatibility

The settings file is `%APPDATA%\app.quickrec.desktop\settings.json`. Keep deserialization backward-compatible: the original settings only contained `dir`. New fields must be optional/defaulted. Never remove recordings or transcripts when a model is changed or removed.

## ASR and Meeting Mode status

Normal-recording transcription supports Whisper Small, Whisper Large V3 Q5_0, and Whisper Large V3 Turbo Q5_0. Model IDs map to pinned Hugging Face artifacts, and downloads are SHA-256 verified before replacing their destination. The selected ID is passed to the transcribe command in the Tauri `x-model` header. Meeting Mode supports Whisper Small's chunked fallback and Nemotron 3.5 native streaming via NeMo-Speech.cpp's local `/v1/audio/transcriptions/realtime` WebSocket API. Rust starts the runtime bound to loopback, waits up to three minutes for its listener, records startup diagnostics under the app-local data directory, and owns/stops the child process. The browser sends mono PCM16 at 16 kHz and the language in the Tauri `x-lang` request header for Whisper; raw IPC payloads must not be paired with separate command arguments. For automatic multilingual recognition, Whisper receives `auto` per chunk and Nemotron omits its session language prompt; neither path translates to a target language. Parakeet TDT V3 is batch-only and must not be advertised as native live transcription.

Nemotron model files are managed by NeMo-Speech.cpp. Status detection reads the installed model index and resolves the pinned ASR or diarization artifact beneath `%LOCALAPPDATA%\\NeMoSpeech\\models` or `NEMO_SPEECH_MODEL_DIR`; `NEMO_SPEECH_MODEL_INDEX` can override the runtime index path. Downloads run through `nemo-speech pull` and are verified by the runtime. System-audio sessions start NeMo with `--diar-model nemotron-3-diarization` and request word timestamps/speaker IDs in the realtime session; the microphone session does not run diarization and is labeled `Ich`. Word segments are merged by timestamp and stable session speaker ID. Settings use a dedicated Tauri window and synchronize browser preferences through `localStorage` events, ASR settings through a Tauri event, and model-installation state through a separate Tauri event. The `meetingnemo` self-test exercises the mic-only realtime path with synthetic speech; the diarization model must be installed to test system-audio speaker separation end to end. The runtime install script uses its binary-only mode and published archive checksum.

New recording names are generated from the local recording-start time as `YYYYMMDD_HHMM_Aufnahme`; collision suffixes are assigned by the Rust `free_name` helper.

## Local transcript AI

`src-tauri/src/transcript_ai.rs` owns the app-managed Qwen2.5-0.5B-Instruct GGUF download, local llama.cpp server lifecycle, and Tauri token events. The model is pinned to Hugging Face revision `9217f5db79a29953eb74d5343926648285ec7e67` and SHA-256 `74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db`. The Windows x64 CPU runtime is pinned to llama.cpp `b12973` (SHA-256 `617e10f8d9ad0029660fa2507c330e2141f98fb29c8712af6f4e4af7a2b3785f`). When `nvidia-smi -L` detects an NVIDIA GPU, installation also attempts the official CUDA 12.4 runtime (SHA-256 `a66111df88e53aef4cfb17309be34b5f368b8a072168efbf8764b49a7dff7aa2`); a failed CUDA setup is surfaced and falls back to CPU. The current published Windows assets include no Vulkan runtime, so AMD/Vulkan and Apple/Metal acceleration are not supported by this Windows target.

The local server binds only to `127.0.0.1`, exposes the OpenAI-compatible streaming endpoint to Rust, and is terminated after five idle minutes or app shutdown. `ask_transcript_ai` and `cleanup_transcript` stream request-ID-correlated token events; cleanup splits long transcripts at text boundaries and streams a separate result rather than overwriting the original. Video sidecars and standalone meeting TXT transcripts share the same analysis UI. `save_meeting` validates a local-time `YYYYMMDD_HHMM_Aufnahme` stem and assigns a collision suffix across both TXT and SRT files.

The system-audio path uses browser `getDisplayMedia` capture and requires the Windows sharing chooser. Native WASAPI loopback capture is not currently implemented. Meeting audio persistence and crash recovery are not implemented.

## Versioning and releases

Use Semantic Versioning (`MAJOR.MINOR.PATCH`):

- **MAJOR**: incompatible user-facing behavior or data/configuration changes.
- **MINOR**: backward-compatible user-facing functionality.
- **PATCH**: backward-compatible fixes and maintenance.

The canonical app version is repeated in `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.lock`. Keep these values aligned on a release. Do not bump the version for every commit; update it when preparing a release, and document the release in [CHANGELOG.md](../CHANGELOG.md). Use the `Unreleased` section for unreleased changes.

The repository currently has no Git remote. Keep documentation links stable: describe changes by behavior and release version rather than linking to short-lived branches or commits that may later be deleted or squashed.

## Third-party components and models

The app is MIT-licensed. Tauri and whisper.cpp have their own licenses. Speech model licenses are not interchangeable: Parakeet TDT 0.6B V3 is published under CC BY 4.0, while Nemotron 3.5 ASR Streaming 0.6B uses OpenMDW-1.1. Verify model cards, runtime versions, redistribution permissions, platform support, and published SHA-256 values before offering a download or bundling artifacts. Do not invent hashes or claim hardware benchmarks without measurements.

## App icons, installer, and documentation screenshots

The application icon assets are in `src-tauri/icons`. `bundle.icon` provides the executable icon used by Windows shortcuts. The NSIS installer and uninstaller icons are configured explicitly, and `quickrec-installer-sidebar.bmp` supplies the logo panel on the installer welcome/finish pages. Verify the generated installer after changing any icon asset.

Capture documentation images from the real app with:

```powershell
powershell -ExecutionPolicy Bypass -File tools\screenshots.ps1 -Exe "$env:TEMP\qrtarget\debug\quickrec.exe"
```

The script uses fake media devices, a temporary demo folder, and checks that only QuickRec windows are visible in each captured area. Review generated images before publishing them.

## Documentation update rules

- User-facing English instructions go in `docs/USER_GUIDE.md`.
- Detailed German operation instructions go in `docs/ANWENDERHANDBUCH.md`.
- Architecture and contributor procedures go here.
- Update `CHANGELOG.md` when behavior changes.
- Mark experimental/unverified behavior as such in both manuals and the implementation report.
