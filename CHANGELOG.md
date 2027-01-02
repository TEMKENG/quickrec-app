# Changelog

Notable changes to QuickRec are documented here. This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning 2.0.0](https://semver.org/).

## Versioning policy

QuickRec versions use `MAJOR.MINOR.PATCH`:

- `MAJOR`: incompatible changes to application behavior, configuration, or data.
- `MINOR`: backward-compatible user-facing features.
- `PATCH`: backward-compatible bug fixes and maintenance.

Release versions must stay aligned in `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `package-lock.json`, and `src-tauri/Cargo.lock`. Do not assign a release version or date until the release is actually prepared. Keep unreleased work under `Unreleased`.

The changelog uses 0.0.1 as its baseline. Historical Git tags were not imported.

## [Unreleased]

## [0.6.0] - 2027-01-02

- QuickRec reports a new version at startup and, after you click **Jetzt aktualisieren**, loads the setup, checks its SHA-256 and installs it. The search can be turned off under **Darstellung & Kürzel**.
- New local speech model **TinyASR** for recordings and files: about 70 MB to download, runs on the CPU, for German, English, French, Spanish, Italian and Portuguese.
- Download a video from a web link with **Aus Link laden** in the **Mediathek**. Direct video files and pages that yt-dlp supports are saved to the recording folder once complete, after you confirm that you may download the content.
- Choose the resolution of a link download under **Qualität**, for example 1080p, 720p or 360p, with the size of each.
- QuickRec shows which programs for video pages are already installed, uses suitable ones on your PC and installs missing ones only on request.
- Link downloads run in the background, up to three at a time, and wait while you record or transcribe. YouTube links are recognized at once and can be started without waiting for the page check.
- After a lost connection, or while a link download is still running, **Geladenen Teil abspielen** saves the part loaded so far as a playable video. The download can still be continued.
- Delete only the transcript of a video with **Transkript löschen**. It goes to the Recycle Bin and the video stays.
- Fixed: a transcription started right after a settings change could use Whisper Small instead of the selected model.

## [0.5.0] - 2026-12-29

- After a meeting with Whisper or Cohere, QuickRec recognizes the whole recording again with the after-recording model. The live text stays until the result is there, and can be kept by cancelling.
- The live preview with Cohere Transcribe 2 Nano overlaps its sections and corrects words and periods at section borders.

## [0.4.0] - 2026-12-29

- Live meetings can use **Cohere Transcribe 2 Nano** or **Cohere Transcribe 2**, once installed. They work in sections and compute on the CPU. The default stays unchanged.
- The settings window shows the installed version and the day it was installed.

## [0.3.0] - 2026-12-29

- Import a video with **Datei transkribieren** and play it in the library, with its transcript beside it. MP4, MOV, M4V, MKV and WebM are supported.
- The word being spoken is highlighted during playback; a click on a word jumps to it.
- Show or hide subtitles on the video with **Untertitel** or the `C` key, also in full screen.
- Whisper uses an NVIDIA graphics card for recordings and files when the NVIDIA package of the local transcript AI is installed. It falls back to the CPU.
- Interrupted speech model downloads continue instead of starting again.
- New speech models **Cohere Transcribe 2 Nano** and **Cohere Transcribe 2**. Nano has been tested with the real model and becomes the default for new recordings once installed; you can still choose another model. The large model is experimental.
- Cohere does not invent text where the recording is silent, such as with a muted microphone.
- Without a usable NVIDIA graphics card, the model list recommends Cohere Transcribe 2 Nano.
- Fixed: a PC whose NVIDIA card cannot be used by CUDA no longer reports **NVIDIA-GPU** while it computes on the CPU. QuickRec shows **CPU** with a driver hint and skips the GPU download for old drivers.

## [0.2.1] - 2026-12-27

- Fixed an occasional failure at startup: the window could ask for the settings before they were loaded, which left the app stuck or closed it. Settings are now loaded before any window opens.
- Fixed a crash when QuickRec was reopened while the previous session was still shutting down, mostly on a busy PC. It now waits up to 10 seconds for that session to finish.
- Updated the `windows` library to 0.101.0.

## [0.2.0] - 2026-12-26

- Transcribe the same file again with another model, without choosing it again; each transcript shows the model that created it.
- Switching models no longer opens flashing console windows; a progress bar shows what is happening.
- Transcript questions can really use the NVIDIA GPU: QuickRec now installs the CUDA libraries that were missing, and one button adds them to existing installations.
- New prompts for summaries, key points, tasks, questions and cleanup; long transcripts are condensed section by section first.
- Qwen 2.5 1.5B is now the default for transcript questions because it answered clearly more accurately than 0.5B; a model you chose yourself stays selected.
- Each answer names its model and whether it ran on the GPU or CPU.
- The documentation is now English only, shorter, and has new screenshots.

## [0.1.0] - 2026-12-16

- Edit and save transcripts directly; the original text and subtitles are kept as `.orig`.
- Questions about a transcript appear as a chat per entry, and **Enter** sends. The AI now sees the last twelve messages instead of the first twelve.
- Choose between Qwen 2.5 0.5B and 1.5B for transcript questions.
- Record video in a meeting as well: screen, camera, or both in one picture, with a preview.
- The entry being spoken is highlighted during playback; a click jumps to it.
- Light and dark theme.
- Turn any audio or video file on the PC into text and subtitles with **Datei transkribieren**; the original is not changed.
- New local speech engine **Parakeet TDT 0.6B V3** for recordings and files.
- Reordered question area with quick actions, history and a large input field; in meetings it unlocks after the meeting ends.
- Redesigned interface with a camera viewfinder, a deck for scene, sources and recording, a library with list and detail, and a separate meeting room.

## [0.0.2] - 2026-12-11

- Set up Node 26 and automated GitHub Pages documentation.
- Split the NeMo transcription code and select the affected Rust tests.
- Added frontend source parts, a reproducible build and targeted agent checks.

### Added

- Graphite Studio design system shared by the main window, categorized settings, Meeting Studio, camera bubble, recording toolbar, dialogs, and transcript analysis.
- Direct recording mode/device setup, progressive advanced options, actual device preflight, and adaptive layouts down to a 640-pixel window.
- Search, type/transcript filters, sorting, lazy thumbnails, and 24-item paging in the local media library.
- Higher-contrast and reduced-motion preferences, keyboard focus management, semantic recording/audio states, and a consistent Recycle Bin confirmation dialog.
- Genuine WebView2 screenshot/interaction checks and a native regression-suite wrapper, without frontend dependencies.


- Added on-demand local Qwen2.5-0.5B transcript analysis for saved recording and meeting transcripts, including token-streamed questions, summaries, key points, tasks, and cleanup.
- Added SHA-256-pinned llama.cpp CPU inference with optional NVIDIA CUDA acceleration, CPU fallback, and five-minute idle unloading.
- Meeting transcript TXT/SRT files now use the local start-time `YYYYMMDD_HHMM_Aufnahme` stem and appear in the recording library for reopening.
- Grouped advanced recording options behind a disclosure while keeping everyday modes and sources visible.
- Added clear Meeting Mode start diagnostics, explicit unavailable-model handling, and a direct Whisper setup action when the model is missing.
- Added a version-aware installer build script that copies NSIS output into `installer/`.
- Added installable Whisper Large V3 and Large V3 Turbo Q5_0 models with pinned SHA-256 verification.
- Added local NVIDIA model-cache detection and a separate Nemotron model download action after runtime installation.
- New recordings use a local `YYYYMMDD_HHMM_Aufnahme` filename based on the recording start time.
- Separated documentation for English-speaking users, German-speaking app users, and developers.
- Added a documentation index, implementation report, feature-discovery record, and ASR benchmark methodology.
- Added experimental model-catalog and model-setting UI, plus an experimental Meeting Mode with chunked Whisper transcription and TXT/SRT export.
- Added native NVIDIA Nemotron live meetings through NeMo-Speech.cpp's local realtime WebSocket API; runtime and model setup are separate.
- Added live speaker diarization for system audio, direct **Ich** attribution for microphone audio, editable speaker labels, and word-level millisecond timestamps.
- Added a separate settings window, with preference synchronization between the main and settings views.
- Model installation status now refreshes across the main and settings windows.
- Added real-application screenshots to the user-facing documentation and a Meeting Mode screenshot capture step.
- Added QuickRec artwork to the NSIS installer welcome/finish pages and set the installer/uninstaller icon explicitly.

### Changed

- Organized the recording workflow into a direct studio setup, advanced recording disclosure, and separate categorized preferences.
- Meeting audio is captured as PCM through Web Audio instead of trying to decode isolated MediaRecorder fragments.
- Whisper live transcription now reads its language from the request headers, matching Tauri's raw binary IPC payload contract.
- NeMo-Speech.cpp starts on loopback with bounded startup diagnostics and is stopped with the meeting or app; the runtime installer uses checksum-verified binary releases.
- Routed normal recordings through the selected and installed Whisper model while keeping Whisper Small as the default.
- Added model-cache checks that distinguish the NVIDIA runtime from the downloaded Nemotron weights.
- Kept microphone and system audio separate in Nemotron meetings; Whisper's mixed-source fallback remains unchanged.
- Added a Semantic Versioning policy for future releases.

### Fixed

- Meeting start now reports missing Whisper setup, unavailable model adapters, permission denials, missing devices, and missing Windows system-audio sharing in the Meeting window.
- System-audio permission is requested before microphone permission when both sources are selected, preserving the browser's user-gesture requirement.

### Limitations

- Parakeet TDT remains catalogued but is not yet wired into QuickRec's batch transcription execution path.
- Mic-only Nemotron streaming was tested with synthetic speech on the current machine; system-audio diarization still needs an end-to-end run with the diarization model installed.
- Meeting audio persistence and crash recovery are not complete.
- No real cross-model hardware benchmark results are available yet.

## [0.0.1] - Baseline

Original release date and full baseline change notes are not present in the repository history.

### Existing capabilities

- Screen, camera, microphone, and optional system-audio recording on Windows.
- Local Whisper Small setup and transcription with TXT and SRT sidecar output.
- Recording library, configurable storage folder, keyboard shortcuts, and per-user Windows installation.
