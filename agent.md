# QuickRec — task and impact map (L1)

Rules and skills: [AGENTS.md](AGENTS.md) · Docs catalog: [docs/CONTEXT.md](docs/CONTEXT.md) · Details: [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md).
Local Windows recording studio (Tauri v2, Rust 2021 MSVC, WebView2, bundler-free HTML/CSS/JS in `ui/`). Open only the matching row and its direct sources.
`src/app/*.js` is the JS source (index: `src/INDEX.md`); `ui/app.js` is generated.

## Task routing and impact

| Task | Primary sources | Contracts and checks |
|---|---|---|
| Studio UI, library, settings view, overlays ([design](docs/UI_UX_DESIGN.md)) | `ui/index.html`, `ui/design-system.css`, `ui/app.css`, `ui/icons.js`, `ui/studio.js`, `ui/bubble.html`, `ui/toolbar.html` | Script order strictly **`icons.js` → `app.js` → `studio.js`** (shared globals). `settings` reuses the same real controls (`index.html?settings`). Views depend on `body[data-view\|data-phase\|data-scene\|data-shape]` + `.has-result`. Test: `node tools/check-ui.mjs` |
| Recording engine, media mix, window IPC, shutdown | `src/app/*.js`, `src-tauri/src/main.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json` | Tauri commands **always `async`** (never block the UI thread); `rec_begin` → binary `rec_chunk` (`writeQueue`) → `rec_end`/`rec_abort`; shutdown waits for pending saves; `settings.json` stays backward compatible (`serde(default)`). Every helper process goes through `hidden_command` (no console windows). Test: `cargo check --manifest-path src-tauri/Cargo.toml` |
| Batch ASR (Whisper, Parakeet/sherpa-onnx, Cohere/transcribe.cpp), file import, re-transcription, meeting streaming (Nemotron) | `src-tauri/src/transcribe.rs`, `src-tauri/src/transcribe/nemo.rs`, `src-tauri/src/transcribe/sherpa.rs`, `src-tauri/src/transcribe/cohere.rs`, `src-tauri/src/transcribe/whisper_gpu.rs`, `src-tauri/src/asr_worker.rs`, `src/app/*.js` | WebView2 sends 16-kHz mono PCM16 as a **raw binary body** to `transcribe` / `transcribe_import` (parameters only via headers `x-path`/`x-name`, `x-lang`, `x-model`, never separate arguments). Import writes only to the recording folder, never beside the source; playable videos are copied there via `rec_*`. Word times (`<name>.words`, `transcribe/words.rs`) are model-independent. Each transcript stores its model in a `<name>.model` sidecar. NeMo process is loopback-only and stops on exit; Parakeet is **batch only**; live meetings run Whisper Small or a Cohere model in sections (Cohere on the CPU, own helper process per section, no `Job`). Afterwards `72-meeting-final.js` recognizes the whole meeting audio (kept in memory only) again via `transcribe_meeting` with the after-recording model, then `meeting_words`; Nemotron meetings are left as they are. `transcribe.dll` loads only in the helper process (`--asr-worker`), never in the app. Whisper on the GPU needs the tested runtime pair and falls back to the CPU |
| Local transcript AI (llama.cpp) | `src-tauri/src/transcript_ai.rs`, `src-tauri/src/prompts/*.txt`, `src/app/*.js` | SHA-256-pinned artifacts; default model is `MODELS[0]`; server only on `127.0.0.1`, stops after 5 idle minutes; model choice `transcript_ai_model` only via `set_transcript_ai_model`; `cleanup_transcript` never overwrites the original; CUDA 12.4 (runtime **and** cudart libraries) with CPU fallback; GPU use only after `gpu()` confirms a CUDA device (`--list-devices`, before download the driver version), no Vulkan/Metal. Compare prompts and models with `tools/bench-transcript-ai.mjs` ([results](docs/performance/TRANSCRIPT_AI_BENCHMARK.md)) |
| Transcript editing and playback sync | `src-tauri/src/transcribe.rs`, `src-tauri/src/main.rs`, `src/app/55-edit.js`, `src/app/57-sync.js`, `src/app/58-captions.js` | User edits only via `save_transcript` (first `.orig` is kept); sidecar list in `rename`/`trash_file`; time marks via `transcript_timeline` (same entry grouping as `save_transcript`); subtitles are a native text track |
| Self-tests, WebView2 review, screenshots, installer | `selftest.ps1`, `tools/check-ui.mjs`, `tools/validate-ui.ps1`, `tools/ui-review.ps1`, `tools/ui-review.mjs`, `tools/screenshots.ps1` | Close any `--keep-open` demo before E2E (global hotkeys); always isolate with `QR_DIR`; never open the debug port in production. `validate-ui.ps1` and `ui-review.*` write results to `%TEMP%`, never to `docs/` |
| Release and versioning | `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `package-lock.json`, `src-tauri/Cargo.lock`, `tools/build-installer.ps1`, [CHANGELOG.md](CHANGELOG.md) | Keep all version locations in sync; icons in `src-tauri/icons/` incl. `quickrec-installer-sidebar.bmp` |
| Video download from links (**Aus Link laden**, yt-dlp, direct files) | `src-tauri/src/link_download.rs`, `src-tauri/src/link_download/tools.rs`, `src/app/52-links.js`, `ui/index.html` | Rights confirmation required in `link_start`; complete files only, temporary folder `.quickrec-link-*`; helper programs are searched first and installed only on request, versions and SHA-256 pinned in `tools.rs`; max. 3 downloads, recordings first. Details: [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md#link-downloads). Test: `cargo test --manifest-path src-tauri/Cargo.toml` |
| User guide | [USER_GUIDE.md](docs/USER_GUIDE.md), `docs/screenshots/` | English, German UI labels quoted. Never present experimental or untested paths as generally available |

## System boundaries

- **Four Tauri windows:** `main` (`index.html`, min 640×540), `settings` (`index.html?settings`, min 680×560), `bubble` (`bubble.html`), `bar` (`toolbar.html`); the last two are transparent always-on-top overlays.
- **File names and persistence:** Recordings/meetings start with `YYYYMMDD_HHMM_Aufnahme` (collisions handled by Rust `free_name`; rename/delete sidecars together). Settings: `%APPDATA%\app.quickrec.desktop\settings.json` + `localStorage` (`quickrec`, `quickrecAppearance`).
- **Deliberately NOT implemented (never claim it exists):** native WASAPI loopback capture (system audio uses `getDisplayMedia`), standalone meeting audio persistence (audio survives only in the optional meeting video), crash recovery, Parakeet live streaming, Apple Metal acceleration, AMD acceleration for Whisper, Parakeet or the transcript AI. The large Cohere model has only been tried on synthetic speech.

## Build and checks

`npm run build` generates bundle and index; `npm run build:check` verifies both. `npm run test:affected` prints a runnable check command and selects Rust tests by module; shared configuration triggers the full Rust suite. Enable the hook: `git config core.hooksPath .githooks`. Search large Rust files and read excerpts only.

```powershell
node tools/check-ui.mjs
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
python scripts/check_docs.py
npm run secret-scan
# Isolated native E2E suite, Windows with a current build only ($env:CARGO_TARGET_DIR = "$env:TEMP\qrtarget"):
# powershell -ExecutionPolicy Bypass -File tools/validate-ui.ps1
```

Published docs: `zensical.toml` and `docs/index.md` drive GitHub Pages; pushes to main and develop publish. Locally: `python -m pip install -r requirements-docs.txt`, then `python -m zensical build --strict --clean`.
