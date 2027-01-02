# QuickRec Developer Guide

This is the detailed reference. Coding agents start with the short [agent.md](https://github.com/TEMKENG/quickrec-app/blob/develop/agent.md) and open only the section they need here.

## 1. Overview

| Layer | Technology | Location |
|---|---|---|
| Backend | Tauri v2, Rust 2021, MSVC | `src-tauri/src/` |
| Frontend | HTML, CSS, JavaScript without a framework or bundler, in WebView2 | `src/app/` (source), `ui/` (served) |
| Tools | Node scripts, PowerShell, Python for the docs | `scripts/`, `tools/`, `selftest.ps1` |

`src/app/*.js` is concatenated in file-name order into `ui/app.js`. **Never edit `ui/app.js` or `src/INDEX.md`**; `npm run build` generates both. `ui/index.html` loads **`icons.js` → `app.js` → `studio.js`**, which share globals, so the order matters.

### Windows

| Label | Page | Notes |
|---|---|---|
| `main` | `ui/index.html` | Minimum 640 × 540 |
| `settings` | `ui/index.html?settings` | Minimum 680 × 560; same controls as the main window, one category at a time |
| `bubble` | `ui/bubble.html` | Transparent, always on top; camera preview |
| `bar` | `ui/toolbar.html` | Transparent, always on top; recording controls |

### Frontend parts

| File | Responsibility |
|---|---|
| `10-init.js` | Shared state, transcript AI panels and chat |
| `20-models.js`, `30-controls.js` | Modes, settings, model lists and installation, devices |
| `40-recording.js` | Recording, transcription, file import |
| `52-links.js` | Link downloads: dialog, progress and the list of running and waiting downloads |
| `50-library.js`, `55-edit.js`, `57-sync.js`, `58-captions.js` | Library, transcript editor, playback sync, subtitles on the video |
| `60-meeting.js`, `65-meeting-video.js`, `70-meeting-io.js` | Meeting transcript, video, streaming and saving |
| `80-selftest.js`, `90-docs.js` | Native self-tests, documentation screenshots |

`ui/studio.js` mirrors app state onto `<body>`: `data-view`, `data-phase` (from the `quickrec:phase` event), `data-scene` and `data-shape`. Do not put `data-mode` on ancestors, because `[data-mode=…]` selects the scene buttons. See [Interface design](UI_UX_DESIGN.md) for layout rules.

### Backend modules

| File | Responsibility |
|---|---|
| `main.rs` | Windows, recording files, library, settings, meeting storage, shutdown |
| `transcribe.rs` | Whisper, model catalogue, import, transcript files and editing |
| `transcribe/nemo.rs` | NeMo-Speech.cpp runtime, Nemotron models, live server |
| `transcribe/sherpa.rs` | Parakeet through sherpa-onnx, shared runner for helpers that print timed lines |
| `transcribe/tiny.rs`, `tiny_worker.rs` | TinyASR: download, helper process (`quickrec.exe --tiny-worker`) |
| `transcribe/whisper_gpu.rs` | Whisper with the CUDA libraries of llama.cpp |
| `transcribe/cohere.rs` | Cohere Transcribe 2: download, helper process, subtitles from word times |
| `asr_worker.rs` | Helper process that loads `transcribe.dll` (`quickrec.exe --asr-worker`) |
| `link_download.rs` | Link downloads: inspection, queue, direct and page downloads, events |
| `link_download/tools.rs` | yt-dlp, Deno and ffmpeg: pinned versions, download, SHA-256 check |
| `transcript_ai.rs`, `prompts/*.txt` | Local language model: download, server, prompts, answers |

`transcribe.rs` and its submodules share one module scope.

## 2. General contracts

- **Commands are `async`.** A synchronous Tauri command blocks the UI thread and freezes WebView2.
- **Helper processes start through `hidden_command`** in `main.rs`. It sets `CREATE_NO_WINDOW`; a plain `Command::new` makes a console window flash.
- **Raw binary IPC:** audio is sent as the raw request body, and all parameters go into headers. Never combine a raw body with extra Tauri arguments.
- **Local servers bind to `127.0.0.1`** and stop when idle or when the app closes.
- **Downloads are pinned** by URL, size and SHA-256. They go to a `.part` file, are verified, and only then renamed.
- **User data is preserved:** changing or removing models never deletes recordings or transcripts.

### Settings

`%APPDATA%\app.quickrec.desktop\settings.json` holds the recording folder, the default transcription and meeting models, language, compute backend, model folder and `transcript_ai_model`. Every added field needs `#[serde(default)]`, so that files from older versions, which may contain only `dir`, still load. `transcript_ai_model` is written only by `set_transcript_ai_model`; `set_asr_settings` must not drop it.

Interface preferences live in `localStorage` under `quickrec` and `quickrecAppearance`.

### Files of an entry

All files of an entry share one stem. New recordings and meetings use the local start time, `YYYYMMDD_HHMM_Aufnahme`; `free_name` avoids collisions across all types.

| File | Content |
|---|---|
| `.mp4` / `.webm` | Video; imports can also be `.mov`, `.m4v` or `.mkv` (`VIDEO_EXTENSIONS`) |
| `.txt`, `.srt` | Transcript and subtitles |
| `.model` | ID of the speech model that created the transcript |
| `.words` | JSON: for each cue a list of `[start ms, end ms, word]` |
| `.txt.orig`, `.srt.orig` | Version before the first manual edit |

`rename`, `trash_file` and `trash_transcript` handle the complete sidecar list. `trash_transcript(path)` moves only the sidecars of a video to the Recycle Bin and rejects entries that are transcripts themselves. Extend that list when you add a file type.

### Link downloads

`link_download.rs` inspects links, runs the queue and writes the files. `link_download/tools.rs` manages the helper programs. The dialog is `src/app/52-links.js`.

All commands are `async`. Errors reject with `{ code, message, hint }`; `message` is the German text from the backend and `hint` the next step. Do not duplicate these texts in docs or the frontend.

| Command | Argument | Result |
|---|---|---|
| `link_recognize` | `{ url }` | `{ site, youtube }` for a well-known video site, otherwise `null`. No network access. |
| `link_title` | `{ url }` | Title of a YouTube video from the public oEmbed interface, or `null` |
| `link_inspect` | `{ url }` | `{ kind: "direct" \| "page", site, name, size, ext, needs_title, resumable, duration, qualities: [{ height, size }] }` |
| `link_start` | `{ url, title, height, rightsConfirmed }` | Download id. `height` is the highest wanted resolution, `null` the best. Without `rightsConfirmed` the error code is `rights`. |
| `link_cancel`, `link_retry`, `link_dismiss` | `{ id }` | `null`. `retry` continues a failed download; `dismiss` removes a finished or failed entry with its leftovers. |
| `link_partial` | `{ id }` | `{ path, seconds }`: the part loaded so far as a separate video in the recording folder |
| `link_downloads` | none | Current `LinkDownload[]` |
| `link_tools_status` | none | `{ installed, busy, size, tools: [{ name, origin, version, size }] }`; `size` is the download size of everything missing |
| `link_tools_install` | none | `null`. Fetches only what is not usable. If an install is already running, the call waits for it. |

Events: `link-download` carries a `LinkDownload`, `link-tools` carries `{ done, total, busy }`.

`LinkDownload` = `{ id, title, site, kind, height, state, done, total, speed (bytes/s), eta (s), gentle, error, path }`. `gentle` is true while the download is throttled for a recording or transcription.

| State | Meaning |
|---|---|
| `preparing` | The page is still being read; the download was started before that finished |
| `waiting` | Queued behind the concurrency limit or an active recording or transcription |
| `running` | Transferring |
| `finishing` | Merging (page downloads) and checking the file |
| `done` | Moved into the recording folder |
| `failed` | `error` is set; `link_retry` or `link_dismiss` |
| `cancelled` | Sent once, then the entry is gone |

Error codes: `invalid` (unknown link), `unsupported` (page not supported by yt-dlp), `login`, `age`, `unavailable`, `drm`, `space` (including a reserve of 500 MB), `network`, `changed` (the file on the server is no longer the same), `cancelled`, `rights`, `title` (a title is needed), `early` (the loaded part cannot be played yet), `tools` (helper programs missing or setup failed), `other`. Login, age checks and DRM are reported, never bypassed. Cookies are not used.

**Direct downloads:** `name` comes from the URL path; if that fails, it is `null` and `needs_title` is true. `resumable` tells whether the server answers range requests. With range support, the file is split into parts (up to 4 connections). Each part is written at its fixed offset into one temporary file. A resumed part is requested with `Range`, and `If-Range` makes the server send the whole file if it has changed. Without range support, one stream is used.

**Recognizing pages:** the dialog calls `link_recognize` on every input, so a well-known site is shown without waiting. `link_title` and `link_inspect` run alongside. `link_start` accepts a page link before `link_inspect` is done: dialog and download then wait for the same evaluation (`Inspection`, a shared future), and yt-dlp runs once. Dropping the last waiter ends yt-dlp. An evaluation is reused for 10 minutes; errors are not kept.

For YouTube, `page.rs` first asks with `QUICK`: one player client and no streaming manifests, which needs no JavaScript challenge. If that gives an error that another client could avoid, or only a single resolution, a second run uses the defaults of yt-dlp. When YouTube changes and every check takes long, look at `QUICK` first.

**Resolutions:** yt-dlp sorts the formats with `-S res,fps,vcodec:h264,acodec:aac`; `parse_info` takes the last (best) one per resolution. A resolution means the short side, so upright videos are named correctly. Formats with DRM are left out. `Page::choose` picks the highest resolution up to the wish, otherwise the lowest.

**Page downloads:** if video and audio are plain files with a known size, `page::fast` loads them itself: both at the same time, each with up to 4 connections and in parts of at most 10 MiB, because YouTube slows down larger ranges. It uses the code of the direct downloads, so resuming works the same way, and it waits until the page releases the files (`available_at`). ffmpeg then merges them without re-encoding. In all other cases, and when the server refuses the files, yt-dlp downloads with 4 parallel fragments and `--load-info-json`; expired addresses make it read the page again. All helpers run in a Windows job object, so they cannot outlive QuickRec.

**Completion:** a file is moved from the temporary folder into the recording folder only when it is complete and matches the expected `size`, if known. For page downloads, ffmpeg also reads the whole video and its duration is compared with the one the page reported (tolerance 2 s or 2 %). A half-written file never appears in the library by itself. Resuming works only within the current session.

**Playing the loaded part:** `link_partial` takes the gapless start of each file (`Have::prefix`), which ffmpeg reads through its `subfile` protocol and copies into a new video "… (Teil)", ending where video or audio ends first. The parts on disk are only read, so the download continues or can be resumed. Calling it again without new data returns the same file. To keep the gaps small, files are split into 64 blocks of 1 to 10 MiB, handed out from front to back. If the index of an MP4 is at the end of the file, the error code is `early`.

**Refused addresses:** if the server answers with 403, 404 or 410, the page is read once more for new addresses; parts already loaded stay valid. Only then does yt-dlp take over.

**Temporary files:** a folder `.quickrec-link-*` in the recording folder. It is removed on success, cancel, dismiss and shutdown. Leftovers after a crash are removed at the next start.

**Concurrency:** at most 3 downloads run at once; others stay `waiting`. Each file uses up to 4 connections, and yt-dlp 4 fragments. While a recording or transcription is running, running downloads drop to 1 connection and about 1.5 MB/s (`gentle`; for a page download first the audio, then the video), and new downloads wait until that work has ended. Recordings and transcriptions have priority. yt-dlp cannot change its speed while it runs, so it is restarted with the new limit and continues its partial files. A live meeting without video is not detected.

**Shutdown:** the existing shutdown path cancels running downloads, stops yt-dlp and removes the temporary folders.

**Helper programs** (`link_download/tools.rs`): yt-dlp 2026.12.12, Deno 2.9.10 and ffmpeg 9.0. `Tools::find` looks for a verified copy in `%LOCALAPPDATA%\app.quickrec.desktop\link-tools` first, then for an installation in `PATH` that is at least as new as `oldest`. The result is `origin`:

| `origin` | Meaning |
|---|---|
| `quickrec` | Own copy, checksum correct |
| `system` | Suitable installation on the PC |
| `outdated` | Only an older installation on the PC |
| `damaged` | Own copy changed, or from an earlier QuickRec version |
| `missing` | Nothing found |

At app start QuickRec only looks; it downloads nothing. `link_tools_install` runs when the user asks for it. Each download has a pinned URL, size and SHA-256. A checksum is calculated again only when files have changed.

yt-dlp is installed as a folder (`yt-dlp_win.zip`), not as the single `yt-dlp.exe`: the single file unpacks itself at every start, which took about 2 seconds more per call. `unpacked_sha256` covers all files of the folder: the SHA-256 over `path\nsha256\n` of each file, sorted by path with `/`.

To add a new yt-dlp version:

1. Take the version, the URL of `yt-dlp_win.zip` and its file size from the release page. Take the SHA-256 from that release's `SHA2-256SUMS` file, and compare it with the downloaded file.
2. Update version, URL, `size`, `sha256`, `unpacked_sha256`, `unpacked_size` and `oldest` in `link_download/tools.rs`.
3. Run `cargo test --manifest-path src-tauri/Cargo.toml`.
4. Ship with a QuickRec update.

## 3. Recording

WebView2 captures screen, camera and microphone. System audio comes from `getDisplayMedia`; there is no native WASAPI loopback. Web Audio mixes the sources, and `MediaRecorder` delivers chunks:

`rec_begin` → ordered `rec_chunk` calls (through `writeQueue`) → `rec_end` (atomic rename) or `rec_abort`

Shutdown waits for a pending stop and save. Screen and camera in a meeting video are composed on a canvas that is driven by a worker timer, so a minimized window keeps recording at the full rate.

## 4. Speech recognition

| Model | Engine | Recordings and files | Live meeting |
|---|---|---|---|
| Whisper Small (default until Cohere Nano is installed), Large V3 Q5_0, Large V3 Turbo Q5_0 | whisper.cpp | Yes | In sections, Whisper Small |
| Parakeet TDT 0.6B V3 | sherpa-onnx | Yes | No |
| TinyASR `en-es-it-pt`, `fr-de` | vendored `tinyasr` crate | Yes | No |
| Cohere Transcribe 2 Nano Q8_0 | transcribe.cpp 0.6.0 | Yes | In sections |
| Cohere Transcribe 2 Q6_K | transcribe.cpp 0.6.0 | Yes, not yet run on a whole file in the app | In sections |
| Nemotron 3.5 ASR Streaming 0.6B | NeMo-Speech.cpp | No | Native streaming |

The language `auto` never translates.

### Recordings and files

The frontend decodes audio to **16 kHz mono PCM16** and sends it as a raw body:

| Command | Headers | Result |
|---|---|---|
| `transcribe` | `x-path`, `x-lang`, `x-model` | Sidecars of an entry in the recording folder |
| `transcribe_import` | `x-name`, `x-lang`, `x-model` | New entry whose text starts with `Quelle: <name>`; never writes next to the source |
| `transcribe_live_chunk` | `x-lang` | Text of one meeting section |

**Importing a video:** if the player can show the file, the frontend copies it with `rec_begin` / `rec_chunk` / `rec_end` and then calls `transcribe` like for a recording. `importReading` blocks a new recording meanwhile, because both use the same writer. Everything else goes through `transcribe_import`.

`write_result` writes TXT, SRT and `.model` together and removes an outdated SRT. `transcribe` accepts only entries in the recording folder. A text-only entry can be transcribed again only if it has the `Quelle:` heading, which is kept.

**Transcribing again:** for a recording, the frontend reads the video again. For an imported audio file, it keeps the selected `File` in `importSources` until the app closes. The model picker beside the button lists installed batch models. A failed run shows the previous transcript again.

**Parakeet** uses the pinned runtime v2.0.4, int8 model files and `silero_vad.onnx` in `%LOCALAPPDATA%\app.quickrec.desktop\sherpa`. `sherpa-onnx-vad-with-offline-asr` splits long audio and prints `start -- end: text` lines. Its arguments are relative paths because of user names with non-ASCII characters.

**TinyASR** is compiled from `src-tauri/vendor/tinyasr` (upstream commit `caecfc07`, sources unchanged) and built with `opt-level = 3`. It runs in a helper process and prints the same `start -- end: text` lines as sherpa-onnx. It recognizes exactly one language per run: with `auto`, tinylid picks one of the six offered languages from the speech in the first minute (from the whole recording if that minute has none), so a recording that switches languages is not covered. The two model packs, tinylid and `silero_vad.onnx` are pinned to the same upstream commit, checked by SHA-256, unpacked into `%LOCALAPPDATA%\app.quickrec.desktop\tinyasr`. Upstream has changed since that commit; measure again before you update ([results](performance/TRANSCRIPTION_MODELS.md)).

**Whisper on the GPU:** QuickRec downloads only the CPU build of whisper.cpp. `whisper_gpu.rs` hard-links `whisper-cli.exe` and `whisper.dll` together with the ggml and CUDA libraries from `transcript-ai\runtime-cuda` into `whisper\bin-gpu-b5907-b12973`. It does this only for the tested pair (whisper.cpp b5907, llama.cpp b12973), which it recognizes by file size on every run. Any other pair, a missing NVIDIA card or a failed run uses the CPU program in `whisper\bin`. After updating either runtime, test the new pair and change the constants. Live meeting sections stay on the CPU.

**Cohere Transcribe 2** runs through `transcribe.dll` in a separate process, so a graphics driver crash cannot close QuickRec and cancelling ends the process. The process checks the library version and struct sizes first, cuts the audio into pieces of 60 to 90 s at the quietest point and prints one JSON line per piece with text and word times. If the library reports an incomplete result, the piece is split and recognized again. QuickRec tries Vulkan first and then the CPU. Subtitles start and end at the word times; the `.words` file is still calculated from them and the audio (`transcribe/words.rs`), not taken from the model. Files are in `%LOCALAPPDATA%\app.quickrec.desktop\cohere`. When Nano is installed, `prefer_installed_cohere` (`main.rs`) makes it the default once, after installation or at startup, and sets `cohere_default_applied` in `settings.json`; later choices are kept. Words timed inside digital silence are dropped, because the model invents text there. The Nano model was tested in the app from import to subtitles on Vulkan and in the helper process on the CPU ([results](performance/TRANSCRIPTION_MODELS.md)); the large model has only been run on short sections ([results](performance/TRANSCRIPTION_MODELS.md)). In a live meeting, each section of about 4 s starts one helper process on the CPU, which was faster than loading the model on the graphics card every time.

**Downloads** in `transcribe.rs` keep an interrupted `.part` file and continue it with an HTTP range request. The SHA-256 check covers the whole file. Temporary server errors keep the partial file.

### Transcript editing and playback

- `save_transcript(path, text)` writes only inside the recording folder and keeps the first `.orig` files. It rewrites subtitle text only if the number of text lines matches the number of cues.
- `transcript_timeline(path, text)` returns cue times and, when the counts match, the text lines of each cue. It shares `entries()` with the subtitle update. `words` holds one time range per word of each cue; `measured` is false when there is no `.words` file and the ranges are only estimated from word length.
- `transcribe/words.rs` calculates word times from cue, text and PCM, independent of the speech model: words are distributed over the speech between audible pauses. Neighbouring cues whose border falls inside speech are aligned together. A new model only has to return text and SRT. Measured on generated German speech: on a text that was not used for tuning, word starts were 0.1 s off in the median and at most 0.3 s with both Whisper Small and Parakeet (114 matched words); on the tuning text, also with pink noise 20 dB below the voice, at most 0.5 s. Real recordings were not measured.
- After an edit, unchanged words at the start and end of a cue keep their times; the words between share the remaining time.
- Highlighting uses the CSS Custom Highlight API, so the transcript text stays untouched. Subtitles are a native text track, so they also show in full screen.

### Live meetings

NeMo-Speech.cpp runs as a local server with a WebSocket at `/v1/audio/transcriptions/realtime`. Startup may take up to three minutes; diagnostics go to the app data folder. Models are resolved from `%LOCALAPPDATA%\NeMoSpeech\models` (or `NEMO_SPEECH_MODEL_DIR` / `NEMO_SPEECH_MODEL_INDEX`) and installed with `nemo-speech pull`.

Microphone (`Ich`) and system audio are separate streams. System audio can use `--diar-model nemotron-3-diarization` for speaker IDs. Finished turns are merged by time. `nemo_status` caches the runtime version per path and modification time.

`save_meeting(…, video_path, model)` writes TXT and SRT beside the meeting video, or as a new entry if the existing transcript was edited.

## 5. Transcript AI

`transcript_ai.rs` runs `llama-server` (llama.cpp `b12973`) with a pinned GGUF model.

- **Models:** the `MODELS` array. `MODELS[0]` is the default, also for unknown stored IDs. A model file must not exceed 2 GB. The measurements behind the default are in the [benchmark](performance/TRANSCRIPT_AI_BENCHMARK.md).
- **Runtime:** a CPU build and an optional CUDA 12.4 build. The CUDA build also needs the separate `cudart` archive. **Without it, llama.cpp finds no GPU and silently computes on the CPU**, so `cuda_ready` checks for `cublas64_12.dll`. `transcript_ai_install_gpu` adds missing GPU parts. If the GPU server cannot start, the CPU server is used and a notice is shown.
- **Lifecycle:** `transcript_ai_prepare` starts the server early. It stops after five idle minutes, on a model change (unless an answer is running) and on exit.
- **Prompts:** `src-tauri/src/prompts/*.txt`. Rules and transcript form a constant system message, so that llama.cpp can reuse its prompt cache for the next question. Quick actions ignore the chat history.
- **Long transcripts:** above `DIRECT_LIMIT` (48,000 bytes) the text is split into chunks of about `NOTES_CHUNK` (12,000 bytes), each condensed to notes. The notes are cached per model and text.
- **Cleanup** works in chunks and returns a separate result. It never overwrites a transcript.

| Event | Payload |
|---|---|
| `transcript-ai-progress` | Download progress (`kind`, `done`, `total`) |
| `transcript-ai-phase` | Current step (`text`, `busy`) |
| `transcript-ai-token` | `request_id`, `token` |
| `transcript-ai-done` | `request_id`, `backend`, `model` |
| `transcript-ai-error`, `transcript-ai-notice` | Failure, or fallback to the CPU |
| `models-changed` | Installation or selection changed in any window |

To compare models or prompts:

```powershell
node tools/bench-transcript-ai.mjs --backend cuda --runtime <runtime-folder> --prompts new name=path\to\model.gguf
```

## 6. Build and test

Requirements: Windows 10 or 11 with WebView2, Node.js 26, stable Rust (MSVC) and the Visual Studio C++ Build Tools.

```powershell
npm ci
npm run build
npm run build:check
npm run test:smoke
npm run test:affected
cargo test --locked --manifest-path src-tauri/Cargo.toml
python scripts/check_docs.py
npm run secret-scan
```

`npm run test:affected` prints the commands that fit the current changes. `npm run secret-scan` looks for credentials in tracked and new files; `npm run secret-scan:history` checks every committed version and is required before a release. Enable the pre-commit hook with `git config core.hooksPath .githooks`.

### Native self-tests

Build a debug version, close any running QuickRec (global shortcuts), then run a mode. Tests use a temporary recording folder through `QR_DIR`.

```powershell
$env:CARGO_TARGET_DIR = "$env:TEMP\qrtarget"
cargo build --manifest-path src-tauri/Cargo.toml
powershell -ExecutionPolicy Bypass -File selftest.ps1 -Mode meetingipc -RunId check1
```

| Modes | What they use |
|---|---|
| `meetingipc`, `meetingblocked`, `meetingsegments`, `settingswindow` | No recording |
| `cam`, `edit`, `import`, `transcribe`, `dir`, `meetingnemo` | Simulated camera or microphone; some need installed models |
| `meetingvideo` | A canvas instead of the screen |
| `screen`, `screencam`, `recclose` | **Record the real screen and system audio** |

`tools/validate-ui.ps1` runs a set of modes; its default set includes real screen recording. `tools/ui-review.ps1` with `tools/ui-review.mjs` drives the real app through the WebView2 debug port. Both write their results to `%TEMP%`.

### Screenshots

```powershell
powershell -ExecutionPolicy Bypass -File tools\screenshots.ps1
```

This starts the debug build with a test-pattern camera, synthetic speech and a temporary folder, and replaces everything in `docs/screenshots/`. Each window renders itself (`PrintWindow`); the screen is never photographed, so other windows cannot appear in a picture.

### Documentation

`zensical.toml` defines the website. Pushes to `main` and `develop` publish it.

```powershell
python -m pip install -r requirements-docs.txt
python -m zensical build --strict --clean
```

## 7. Release

1. Choose the version by the policy in the [changelog](https://github.com/TEMKENG/quickrec-app/blob/develop/CHANGELOG.md) and move the entries from `Unreleased`.
2. Set it in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, and update both lockfiles.
3. Run the checks above.
4. Run `npm run build:installer`. The setup is copied to `installer/`.

When icons change, also update `src-tauri/icons/`, including `quickrec-installer-sidebar.bmp`.

**Updates:** the app reads the latest GitHub release (`update.rs`). It offers installation only if the release has an asset named `QuickRec_<version>_x64-setup.exe` with a `sha256:` digest, so attach the setup under exactly this name, and tag the release `v<version>`. Drafts and pre-releases are ignored. In debug builds, `QR_UPDATE_URL` points the check to a local test release; the setup address must then lie in the same folder.

## 8. Limits

These are not implemented: native system audio capture (WASAPI), saving meeting audio without a video, crash recovery, live transcription with Parakeet, GPU acceleration for Whisper, Parakeet and the transcript AI on AMD or Intel hardware, and any on Apple hardware. Speaker separation for system audio has not been tested end to end. Link downloads reject playlists and live streams, and they do not use cookies or sign-in.

## Third-party components and models

QuickRec is MIT-licensed. Tauri, whisper.cpp, sherpa-onnx (Apache-2.0), Silero VAD (MIT), transcribe.cpp (MIT), tinyasr and its models (Apache-2.0, trained mainly on YODAS v3, CC BY 3.0), llama.cpp and the models have their own licenses: Parakeet TDT 0.6B V3 uses CC BY 4.0, Cohere Transcribe 2 uses Apache-2.0, Nemotron 3.5 ASR Streaming uses OpenMDW-1.1, and the Qwen models in the catalogue use Apache-2.0. Check license, redistribution rights and the published checksum before you add a download.

The link helpers are not shipped with QuickRec; the app downloads them to the user's PC. yt-dlp is under the Unlicense (the Windows executable bundles further components under their own licenses), Deno under MIT, and the ffmpeg build under GPL v3.
