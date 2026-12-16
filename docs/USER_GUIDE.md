# QuickRec User Guide

QuickRec records screen and camera video with microphone and optional system audio. Recordings are saved on your Windows PC. Whisper Small can create local transcripts and subtitle files.

![QuickRec running on Windows](screenshots/hauptfenster.png)

> Meeting Mode and NVIDIA Nemotron support are experimental. Check the [implementation report](IMPLEMENTATION_REPORT.md) for what has and has not been verified.

## Requirements and installation

- Windows 10 (version 2004 or later) or Windows 11
- Microsoft Edge WebView2
- Install QuickRec using the per-user Windows installer. Administrator access is not normally required.

## Make a recording

1. Under **Szene**, select **Bildschirm + Kamera**, **Nur Bildschirm**, or **Nur Kamera**. The viewfinder above previews the scene and the camera shape.
2. Under **Quellen**, choose the microphone, camera, and system audio.
3. Select the round **Aufnahme starten** button.
4. In the Windows sharing dialog, select a screen or window. Enable system audio there if you need it.
5. While recording, the viewfinder shows `REC` and the running time. Stop or pause directly in the main window (**Stoppen & speichern**, **Pause**) or use the floating control bar, which can also discard the recording.

The saved video appears in the recording library. Rename it or open its location from the main window.

## Your workspace

- **Aufnehmen** shows the viewfinder and the deck: scene, sources, and the start button. **Feinschliff** expands camera shape, countdown, and format options. After a take, the video, transcript, and analysis replace the viewfinder; **Neue Aufnahme** (or the **Aufnehmen** tab) returns to it.
- The preflight message distinguishes selected sources from verified device access; permissions are requested when capture starts. Screen sharing and system audio still use the real Windows chooser.
- **Mediathek** opens your full collection. Search by title, filter videos/transcript-only entries/items with transcripts, and sort by date or title. Large libraries load in groups of 24, with video previews loaded only near the viewport.
- Open an item to play it or read its transcript; the library then shows a compact list beside the selected item. Edit its title and press Enter to rename it. The folder action shows its location; the delete action confirms before sending the file and sidecars to the Windows Recycle Bin.
- The sun/moon button at the top right (or **Darstellung & Kürzel → Farbschema**) switches between the light and dark theme; dark is the default. The floating camera bubble and toolbar stay dark.
- Settings under **Darstellung & Kürzel** provide reduced animation and higher contrast. Windows' reduced-motion preference is always honored. Appearance preferences synchronize across all windows.

![Searchable library](screenshots/mediathek.png)

## Transcripts

QuickRec supports local transcription with Whisper Small, Whisper Large V3, and Whisper Large V3 Turbo:

- Automatic transcription can run after a recording.
- You can create a transcript later from the recording view.
- TXT and SRT sidecar files are created beside the video.
- Install models from **Einstellungen → KI-Modelle → Nach der Aufnahme**. Large V3 and Large V3 Turbo use Q5_0 quantized downloads (about 1.1 GB and 575 MB); downloads are SHA-256 verified.

The first setup requires an Internet connection; transcription then runs locally. Meeting Mode can also use NVIDIA Nemotron 3.5 ASR Streaming after installing NeMo-Speech.cpp. Install the runtime and Nemotron model separately; QuickRec checks the local model cache before offering a download. Mic-only streaming has been tested with synthetic speech on this machine; system-audio diarization and other hardware configurations still need end-to-end validation.

Open the settings icon at the top right to use the separate settings window. Choose **Aufnahme & Geräte**, **Speicherort**, **Transkription**, **KI-Modelle**, or **Darstellung & Kürzel** in its category navigation. Switch between **After recording** and **Live meeting** to see only models relevant to that workflow. Choose a model from the dropdown to inspect its details; unavailable models remain selectable so their installation action can be shown. The language setting supports German, English, French, Spanish, Italian, and **Automatic / multiple languages**. For a conversation that switches languages, choose the automatic option: QuickRec transcribes the original spoken words and does not translate them into a single target language.

**Parakeet TDT 0.6B V3** (via sherpa-onnx) is a second engine for saved recordings and files. Install it under **KI-Modelle → Nach der Aufnahme** (about 705 MB, SHA-256 verified) and select it as default. It runs on the CPU, detects the language itself, and is not offered for live meetings.

## Transcribe any file on your PC

Use **Datei transkribieren** (below the record button and above the library) to pick a local audio or video file, for example a WhatsApp voice message (`.ogg`, `.opus`), `.m4a`, `.mp3`, `.wav`, or `.mp4`. The result is saved as its own transcript entry (TXT and SRT) in your recording folder. The source file is not changed and existing entries are never overwritten. Formats that WebView2 cannot decode (such as `.amr`) are rejected with a message.

## Edit a transcript

Open an entry with a transcript and choose **Bearbeiten**. **Speichern** (`Ctrl` + `S`) rewrites the TXT file, **Verwerfen** returns to the saved text. An unsaved draft survives switching entries and is saved when the app closes. Before the first change QuickRec keeps the original as `<name>.txt.orig` (and `<name>.srt.orig`). Subtitles are updated as long as the number of text lines is unchanged; otherwise they keep the old wording and QuickRec says so. Re-transcribing asks before replacing an edit.

While a video with subtitles plays, the entry being spoken is highlighted in the transcript and in the editor; click an entry to jump there. Highlighting is per entry, not per word.

## Local transcript analysis

Open a completed transcript to use **Fragen zum Gespräch**. Four quick actions (summary, key points, action items, cleanup) sit above the conversation and a large question field (**Fragen** or `Enter`; `Shift` + `Enter` adds a line). In Meeting Mode the block is at the top of the side panel and becomes usable after you end the meeting. Questions and answers form a chat, kept per transcript until you quit. Pick **Qwen 2.5 0.5B** (about 491 MB, default) or **1.5B** (about 1.1 GB, slower, more memory) under **Modell**; the choice is saved and each model is downloaded once on request. Cleanup produces a separate result and does not overwrite the source transcript.

The first use downloads the Qwen2.5-0.5B-Instruct model (about 491 MB) and a local llama.cpp CPU runtime. If an NVIDIA GPU is detected, QuickRec also downloads its CUDA runtime (about 376 MB) and uses it automatically; if that runtime cannot start, the CPU runtime is used. An Internet connection is needed for setup, but transcript content and questions are processed locally. The model worker exits after five minutes without use. The current Windows build supports NVIDIA/CUDA acceleration; AMD/Vulkan and Apple/Metal are not supported.

## Meeting Mode

Open **Meeting** in the top navigation, give the meeting a title, select a microphone, then select Whisper Small or NVIDIA Nemotron, then choose microphone, system audio, or both. Uninstalled models remain in the meeting dropdown; selecting Nemotron reveals the missing runtime/model installation action in **Models and speaker separation**. The diarization model is a separate, selectable add-on (not an ASR engine): choose **Nemotron 3 Diarization** there for system-audio meetings, then install it from the same panel if needed. Nemotron streams live audio through NeMo-Speech.cpp's local realtime service. Microphone and system audio use separate realtime streams: the microphone is labeled **Ich**, while system audio is diarized into speakers. Parakeet TDT V3 is batch-only and is not offered for live meetings.

Whisper Small remains available as the established Meeting Mode alternative. Meeting audio is processed locally by the selected runtime, and the transcript can be saved as TXT/SRT. Live partial text displays an approximate local timestamp while speech is being recognized; finalized turns use word-level timestamps and are interleaved by time across microphone and system audio. Click a speaker badge to rename it for the current meeting. TXT uses local clock time and SRT uses elapsed meeting time. If the runtime omits word-level timing, QuickRec marks the fallback timestamp with `~`.

Meeting transcript files use the local start time in `YYYYMMDD_HHMM_Aufnahme` format. Saved meeting transcripts appear in the recording library and can be reopened for local analysis.

Under **Aufzeichnung** choose transcript only (default), **Bildschirm**, **Kamera** or **Bildschirm + Kamera** before starting; the last one places the camera at the bottom right of the same video. A live preview shows what is being recorded. Video, TXT and SRT are saved under one name and appear as one library entry; paused time is removed from video and subtitles. A full-screen capture also shows the QuickRec window. If you close the app while recording, the video is saved, but the last seconds of speech may be missing from the transcript.

## Privacy

QuickRec stores recordings, transcripts, and settings locally. Initial Whisper or Nemotron setup requires an Internet connection to download the runtime/model. Meeting participants should be informed and their required consent obtained before audio capture.

New recording filenames use the local start date and time in `YYYYMMDD_HHMM_Aufnahme` format (for example, `20260512_1435_Aufnahme.mp4`). Seconds are omitted; QuickRec adds a counter if two recordings start in the same minute.

## Help

For detailed instructions and troubleshooting in German, see the [Anwenderhandbuch](ANWENDERHANDBUCH.md). For current feature availability, see the [implementation report](IMPLEMENTATION_REPORT.md).

## Recording controls and keyboard access

The floating toolbar displays a text recording/paused status, elapsed time, and indicators for the audio streams actually captured. Use Pause, Stop (save), or Discard. Camera controls remain visible at rest and also reveal fully on keyboard focus; cycle among circle, rounded square, 4:3 and 16:9, resize, or hide directly on the bubble.

Use Tab/Shift+Tab to reach controls. Meeting Studio keeps focus inside its workspace while open; Escape closes it only after the meeting has ended. Speaker renaming and deletion use keyboard-accessible dialogs. During a live meeting, **Zwischenstand speichern** saves the finalized turns so far without interrupting capture. Stop the meeting before saving the complete final TXT/SRT transcript. Live draft text is visually distinct from finalized speaker turns. The timer displays session duration, including pauses, and stops when the meeting ends.

The app's current interface is German; English labels in this guide describe the corresponding German controls. This redesign does not introduce an interface language selector, online transcription, meeting audio persistence, or new model capabilities.
