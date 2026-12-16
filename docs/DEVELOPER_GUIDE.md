# QuickRec Developer Guide (L3 Reference)

Agent entry: [../AGENTS.md](../AGENTS.md) → [../agent.md](../agent.md) → [CONTEXT.md](CONTEXT.md).

## 1. Architecture, Windows, and IPC Contracts

- **Stack:** Tauri v2, Rust 2021 MSVC (`src-tauri/src/`), WebView2, bundler-free HTML/CSS/JS (`ui/`). All Tauri commands must remain `async` so WebView2 never stalls.
- **Windows:** `main` (`ui/index.html`, min 640×540), `settings` (`ui/index.html?settings`, min 680×560, reuses real controls with exclusive categories), `bubble` (`ui/bubble.html`), `bar` (`ui/toolbar.html`). Script load order in `index.html`: **`icons.js` → `app.js` → `studio.js`**.
- **Recording Pipeline:** WebView2 captures screen/camera/mic + `getDisplayMedia` system audio (no native WASAPI loopback), mixes audio via Web Audio, and streams `MediaRecorder` binary chunks (`rec_begin` → ordered `writeQueue` `rec_chunk` → `rec_end` atomic rename / `rec_abort`). Shutdown waits for pending stop/save completion. File stems use local start time `YYYYMMDD_HHMM_Aufnahme` (`free_name` handles collisions across video, TXT, and SRT).
- **Settings Compatibility:** `%APPDATA%\app.quickrec.desktop\settings.json` must deserialize legacy files containing only `dir` (`#[serde(default)]` on every added field). Presentation preferences use `localStorage.quickrecAppearance`; legacy `localStorage.quickrec` remains intact. Changing/removing models never deletes user recordings or transcripts.

## 2. ASR and Meeting Mode (`src-tauri/src/transcribe.rs`)

- **Batch & Chunked Whisper:** Supports Whisper Small (default), Large V3 Q5_0, and Large V3 Turbo Q5_0 (pinned Hugging Face artifacts, SHA-256 verified before move). WebView2 decodes audio to **16-kHz mono PCM16** and sends a **raw binary IPC body** to `transcribe` (`x-path`, `x-lang`, `x-model` headers) or `transcribe_live_chunk` (`x-lang` header) — never combine raw binary IPC payloads with extra Tauri command arguments.
- **Parakeet via sherpa-onnx** (`transcribe/sherpa.rs`, model id `sherpa-parakeet-v3`): pinned runtime (v2.0.4, unpacked with Windows `tar.exe`), int8 model files from a pinned Hugging Face revision, and `silero_vad.onnx`, all in `%LOCALAPPDATA%\app.quickrec.desktop\sherpa`. `sherpa-onnx-vad-with-offline-asr` segments long audio and prints `start -- end: text` lines, which become TXT and SRT. All CLI arguments are relative paths (non-ASCII user names). It reuses `whisper_model_status`/`whisper_model_install`.
- **File import:** `transcribe_import` (raw PCM16 body; `x-name`, `x-lang`, `x-model` headers) writes `Quelle: <name>` + text and SRT as a new standalone entry in the recording folder via `free_name`. It never writes next to the source file. The window reads the file through `<input type="file">`, so no asset scope is widened.
- **Nemotron 3.5 Realtime Streaming:** Managed via local `NeMo-Speech.cpp` bound to `127.0.0.1` (`/v1/audio/transcriptions/realtime` WebSocket; up to 3-min startup wait, diagnostics logged in app-local data dir, child stopped on exit). Model artifacts resolve from `%LOCALAPPDATA%\NeMoSpeech\models` (`NEMO_SPEECH_MODEL_DIR` / `NEMO_SPEECH_MODEL_INDEX`) and install via `nemo-speech pull`. Mic (`Ich`, no diarization) and system audio (`--diar-model nemotron-3-diarization`, word timestamps + stable speaker IDs) stream separately and merge chronologically.
- **Boundaries:** `auto` language never translates. **Parakeet TDT 0.6B V3** (CC BY 4.0) is batch-only — never advertise it as live streaming. Nemotron 3.5 uses OpenMDW-1.1. Meeting audio persistence and crash recovery are not implemented.

### Third-party components and models

QuickRec is MIT-licensed; Tauri, whisper.cpp, sherpa-onnx (Apache-2.0), Silero VAD (MIT), llama.cpp, and speech models carry separate licenses (`Parakeet TDT 0.6B V3`: CC BY 4.0; `Nemotron 3.5 ASR Streaming 0.6B`: OpenMDW-1.1). Verify model cards, redistribution rights, platform support, and published SHA-256 checksums before adding downloads or bundling artifacts.

## 3. Local Transcript AI (`src-tauri/src/transcript_ai.rs`)

- **Pinned Artifacts (SHA-256 verified):**
  - Model: `Qwen2.5-0.5B-Instruct` GGUF, HF revision `9217f5db79a29953eb74d5343926648285ec7e67`, SHA-256 `74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db`.
  - CPU runtime (Windows x64): `llama.cpp` `b12973`, SHA-256 `617e10f8d9ad0029660fa2507c330e2141f98fb29c8712af6f4e4af7a2b3785f`.
  - Optional GPU runtime (attempted when `nvidia-smi -L` succeeds, falls back visibly to CPU): CUDA 12.4, SHA-256 `a66111df88e53aef4cfb17309be34b5f368b8a072168efbf8764b49a7dff7aa2`. AMD/Vulkan and Apple/Metal are unsupported on this target.
- **Lifecycle & Safety:** `llama-server` binds only to `127.0.0.1` and stops after 5 idle minutes or shutdown. `ask_transcript_ai` and `cleanup_transcript` emit request-ID-correlated token events; cleanup chunks at text boundaries and outputs a **separate** result without overwriting original transcripts.

### Model choice, transcript editing and meeting video

- **AI model:** pinned catalog `MODELS` in `transcript_ai.rs`; the choice is `Settings.transcript_ai_model` (optional, written only by `set_transcript_ai_model`, so `set_asr_settings` cannot drop it). The running server is restarted when the selected model differs.
- **Editing:** `save_transcript(path, text)` writes only inside the recording folder, keeps the first `.txt.orig`/`.srt.orig`, and rewrites SRT cue texts only when the non-header TXT lines match the cue count. `rename` and `trash_file` carry all sidecars.
- **Meeting video:** `src/app/65-meeting-video.js` uses its own `MediaRecorder` over `rec_begin`/`rec_chunk`/`rec_end`; `save_meeting(..., video_path)` writes TXT/SRT as sidecars of that video, or a new entry if the existing sidecar was edited. Video saving starts at the stop click; on quit the already recognized text is stored first.
- **Playback sync:** `transcript_timeline(path, text)` returns SRT cue times and, when entry and cue counts match, the TXT line range per cue (`entries()`, shared with `retext_srt`). `src/app/57-sync.js` renders it; the editor uses a mirror layer behind the textarea.
- **Screen + camera:** composed on a canvas, driven by a worker timer so a minimized window keeps recording at full rate.
- **Selftests:** `edit` and `meetingvideo` (the latter replaces `getDisplayMedia` with a canvas, so no screen is captured). `edit` writes the AI model choice to the real `settings.json` and restores the previous selection.

## 4. “Sucher” Frontend (`ui/`)

- Design concept and responsive rules: [UI_UX_DESIGN.md](UI_UX_DESIGN.md).
- `ui/design-system.css` (ink/bone/tally tokens, 4 px spacing, focus, reduced-motion, forced-colors, high-contrast), `ui/app.css` (viewfinder + deck, review, library grid and list/detail, settings window, meeting room), `ui/icons.js` (local SVG line icons, also used by `bubble.html`/`toolbar.html`), `ui/app.js` (generated: media/IPC/ASR/AI/self-tests), `ui/studio.js` (views, viewfinder HUD, deck transport calling `stop()`/`togglePause()`, settings navigation, `inert` meeting modal).
- `studio.js` mirrors app state onto `<body>`: `data-view` (`studio`/`library`), `data-phase` (`idle`/`preparing`/`recording`/`paused`/`saving` from `quickrec:phase`), `data-scene` and `data-shape`. CSS selects views from these plus `.has-result`; do not use `data-mode` on ancestors because `[data-mode=…]` selectors target the scene buttons.
- Library caches `list` results, filters/sorts locally, paginates 24 items/page, disconnects its `IntersectionObserver` before rerender, and assigns video preview URLs lazily near the viewport. Confirm/rename dialogs build DOM via `textContent`.

## 5. Build, Validation, and Versioning

Prerequisites: Windows 10/11 + WebView2, Node.js, Rust stable MSVC + VS C++ Build Tools.

```powershell
# Static & Rust checks (fast, no media capture):
node tools/check-ui.mjs
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml

# Isolated E2E self-tests & genuine WebView2 CDP review (close any --keep-open demo first!):
$env:CARGO_TARGET_DIR = "$env:TEMP\qrtarget"
cargo build --manifest-path src-tauri/Cargo.toml
powershell -ExecutionPolicy Bypass -File tools/validate-ui.ps1
# Individual modes: selftest.ps1 -Mode <screencam|cam|screen|recclose|dir|transcribe|import|meetingipc|meetingblocked|meetingsegments|settingswindow|meetingnemo>
powershell -ExecutionPolicy Bypass -File tools/ui-review.ps1
node tools/ui-review.mjs 9338 docs/screenshots

# Real window screenshots (fake devices, foreground privacy check) & NSIS installer:
powershell -ExecutionPolicy Bypass -File tools\screenshots.ps1 -Exe "$env:TEMP\qrtarget\debug\quickrec.exe"
npm run build:installer
```

- **SemVer & Docs:** Align `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.lock` on release (plus `src-tauri/icons/` and `quickrec-installer-sidebar.bmp` when icons change). Log behavior changes in [../CHANGELOG.md](../CHANGELOG.md) (`Unreleased`), [USER_GUIDE.md](USER_GUIDE.md), and [ANWENDERHANDBUCH.md](ANWENDERHANDBUCH.md) without referencing ephemeral branches or commits.
