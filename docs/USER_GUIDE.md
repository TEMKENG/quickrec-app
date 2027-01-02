# QuickRec User Guide

QuickRec records your screen and camera with microphone and system audio, turns speech into text, and answers questions about it. Recordings, transcripts and AI processing stay on your Windows PC.

The app interface is German. This guide quotes the German labels in **bold** and explains them in English.

![Main window](screenshots/main-window.png)

> Meeting Mode is experimental. Live transcription from a microphone has been tested with synthetic speech. Speaker separation for system audio has not been tested end to end.

## Install

- Windows 10 (version 2004 or later) or Windows 11 with Microsoft Edge WebView2, which Windows 11 normally includes.
- Run the QuickRec setup. It installs for the current user and normally needs no administrator rights. Windows may show a warning because the installer is not signed.

### Updates

At startup QuickRec asks GitHub for the latest release. If there is a newer version, a note appears at the bottom right. **Jetzt aktualisieren** downloads the setup, checks it against the SHA-256 that GitHub publishes, installs it and restarts QuickRec; settings, models and recordings stay. **Später** hides the note until the next start. Nothing is installed while a recording, transcription, meeting or link download is running.

To turn the search off, clear **Beim Start nach neuen Versionen suchen** under **Einstellungen → Darstellung & Kürzel**.

## Make a recording

1. Under **Szene** choose **Bildschirm + Kamera** (screen and camera), **Nur Bildschirm** (screen only) or **Nur Kamera** (camera only). The viewfinder previews the scene.
2. Under **Quellen** choose microphone and camera, and turn on **Systemton mitschneiden** to include system audio.
3. Select **Aufnahme starten**.
4. In the Windows sharing dialog, pick a screen or window. For system audio, also enable it in this dialog.
5. Stop with **Stoppen & speichern** or pause with **Pause**, in the main window or on the floating toolbar. The toolbar can also discard the recording.

![Recording in progress](screenshots/recording.png)

**Feinschliff** holds camera shape, countdown and file format.

With **Bildschirm + Kamera**, the camera bubble is part of the video only if you share the entire screen. If you share a single window, the bubble is not recorded.

### Camera bubble and toolbar

Drag the bubble to move it. Its controls change the shape (circle, rounded square, 4:3, 16:9) and size, or hide it.

![Camera shapes](screenshots/camera-shapes.png)

The toolbar shows the recording state, the elapsed time and which audio sources are actually being captured.

![Recording toolbar](screenshots/toolbar.png)

### Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Alt` + `Shift` + `R` | Start or stop a recording |
| `Alt` + `Shift` + `P` | Pause or resume |

## Library

**Mediathek** lists all recordings, meetings and imported transcripts. Search by title, filter by type, and sort by date or title. Opening an entry shows it beside the list.

- Rename an entry by editing its title and pressing `Enter`.
- The folder icon shows the file in Explorer.
- The trash icon asks first, then moves the video and its transcripts to the Windows Recycle Bin.

![Library](screenshots/library.png)

### Download a video from a link

Select **Aus Link laden** in the **Mediathek** to save a video from a web link to your recording folder. QuickRec accepts direct links to video files and web pages that yt-dlp can read. Playlists and live streams are not supported.

1. Select **Aus Link laden** and paste the link. QuickRec recognizes well-known video sites at once. For YouTube the title follows within about a second, and the available resolutions after a few more seconds.
2. If the link contains no file name, QuickRec asks for a title. For web pages it suggests the title of the video.
3. For web pages, choose the resolution under **Qualität**, for example 1080p, 720p or 360p. Once the page has been read, the list shows the size of each one. A lower resolution is the most effective way to a faster download. QuickRec remembers your choice.
4. Turn on **Ich habe die Rechte an diesem Inhalt oder darf ihn herunterladen.**
5. Select **Herunterladen**. The download starts only after step 4. On well-known video sites you need not wait for the list of resolutions: QuickRec then takes the highest available one up to your choice.

Progress shows the size in MB, the percentage, the speed and the remaining time. Closing the dialog does not stop a download. Running and waiting downloads stay listed, each with **Abbrechen**.

- Up to three downloads run at the same time. Further downloads wait their turn.
- While you record or transcribe, running downloads slow down to one connection and about 1.5 MB/s. New downloads wait until that work has finished. A live meeting without video is not detected, so downloads keep their full speed then.
- A finished video appears in the **Mediathek** and is selected. It appears only when it is complete and has the expected size.
- **Abbrechen** stops a download and deletes its temporary files.
- After a network error, **Fortsetzen** continues the download where the server allows it. This works only while QuickRec stays open.
- **Geladenen Teil abspielen** saves what has arrived so far as a separate, shorter video named “… (Teil)” in the **Mediathek** and plays it. It works while a download is running and after a network error, also without an internet connection. The download is kept, so you can still select **Fortsetzen**. Select it before you close QuickRec, because closing deletes unfinished downloads; the saved part stays. Delete it yourself when you no longer need it. Some videos store their index at the end of the file; they cannot be played before they are complete.
- **Entfernen** removes a finished or failed entry from the list, together with leftover files.
- Closing QuickRec cancels running downloads and deletes their temporary files.
- There is no size limit. QuickRec checks the free space on the drive before it starts and keeps 500 MB free. Downloads from web pages need about twice the video's size for a short time, because video and audio are merged.

#### Helper programs

Web pages need the programs yt-dlp, Deno and ffmpeg. They are not part of the installer, and QuickRec never downloads them without asking. Under **Programme für Videoseiten** the dialog shows what it found:

| Display | Meaning |
|---|---|
| **Installiert** | QuickRec's own, verified copy is used. |
| **Auf dem PC gefunden** | A suitable version is already installed on your PC and is used. |
| **Auf dem PC zu alt**, **Beschädigt oder veraltet**, **Nicht installiert** | The program is missing. The size of its download is shown. |

Select **Fehlendes installieren** to download only what is missing (about 179 MB for all three). QuickRec checks the SHA-256 checksum of each download and then checks your link again by itself. Direct links to video files work without these programs.

> Only download content that you own or that you are allowed to download. QuickRec does not check who owns the content, and your confirmation does not replace that check. The terms of use of YouTube apply to YouTube links. QuickRec does not bypass sign-in, age checks or copy protection. When a site requires them, the download fails with a message.

## Transcripts

### Set up a model

Open **Einstellungen → KI-Modelle → Nach der Aufnahme**, choose a model and install it. This needs an internet connection once. Downloads are checked against a fixed SHA-256 checksum.

| Model | Download | Notes |
|---|---|---|
| Whisper Small | about 490 MB | Default until Cohere Transcribe 2 Nano is installed |
| Whisper Large V3 Turbo | about 575 MB | Larger Whisper model |
| Whisper Large V3 | about 1.1 GB | Largest Whisper model |
| Parakeet TDT 0.6B V3 | about 705 MB | Runs on the CPU and detects the language itself; the language setting is ignored |
| TinyASR | about 70 MB | Fastest and smallest; runs on the CPU. German, English, French, Spanish, Italian and Portuguese only. With **Automatisch** it detects one of these languages for the whole recording |
| Cohere Transcribe 2 Nano | about 546 MB | Recommended. Becomes the default for new recordings once it is installed; you can choose another model afterwards. 14 languages, exact word times; tested on an NVIDIA RTX 4060 and on the CPU. The first run on a graphics card can take up to a minute |
| Cohere Transcribe 2 | about 1.9 GB | 14 languages, best published German accuracy; experimental, tried only with synthetic speech in meeting sections |

If a download is interrupted, start the installation again: it continues where it stopped.

With an NVIDIA graphics card and the installed NVIDIA package of the local transcript AI, Whisper runs on the graphics card for recordings and files. Otherwise, and after any error, it uses the CPU. There is nothing to set.

Without a usable NVIDIA graphics card, the model list marks Cohere Transcribe 2 Nano as **für diesen PC empfohlen**: on the CPU it is the fastest of the models measured. It covers 14 languages.

![AI model settings](screenshots/settings-models.png)

Under **Transkription** choose the spoken language and whether new recordings are transcribed automatically. For conversations that switch languages, choose **Automatisch / mehrere Sprachen**. QuickRec writes down what was said and does not translate it.

### Create a transcript

- **For a recording:** open it and select **Transkript erstellen**.
- **For any other file:** select **Datei transkribieren** and pick an audio or video file, such as a WhatsApp voice message (`.ogg`, `.opus`), `.m4a`, `.mp3`, `.wav` or `.mp4`. The result becomes its own library entry. A video (`.mp4`, `.mov`, `.m4v`, `.mkv`, `.webm`) is copied into the recording folder, so you can play it with subtitles later; this needs as much disk space as the video itself. If the player cannot show a video, only its text is saved. The source file is not changed. Formats that Windows cannot decode, such as `.amr`, are rejected with a message, and very large files can run out of memory.

QuickRec stores the text as TXT and the subtitles as SRT.

![Result with transcript](screenshots/result.png)

### Try another model

Above each transcript you can see which model created it. To compare models, pick another one under **Modell** and select **Neu transkribieren**. You do not need to choose the file again. The new transcript replaces the old one; if you edited the old one, QuickRec asks first. If the run fails, the old transcript stays.

Two limits apply:

- Transcripts from earlier versions show **Modell nicht gespeichert** because the model was not recorded then.
- QuickRec remembers the source of an imported audio file only until you close the app. After a restart, choose the file again with **Datei transkribieren**.

### Edit a transcript

Select **Bearbeiten**, change the text, and save with **Speichern** or `Ctrl` + `S`. **Verwerfen** returns to the saved text. Before the first change QuickRec keeps the original as `<name>.txt.orig` and `<name>.srt.orig`.

Subtitles follow your edits as long as the number of text lines stays the same. Otherwise they keep the old wording and QuickRec tells you so. An unsaved draft survives switching entries and is saved when you close the app.

### Follow along with the video

While a video plays, the current entry is highlighted and the word being spoken stands out. Click a word to jump to it.

**Untertitel** below the video shows or hides the text on the picture; the `C` key and the subtitle menu of the player do the same. QuickRec remembers your choice. In the subtitles, words that are still to come appear dimmed. Subtitles also work in full screen.

Word times are calculated from the pauses in the audio and can be off by a fraction of a second, more with loud music or several people talking at once. Transcripts from earlier versions and transcripts taken directly from a meeting highlight the whole entry only. Select **Neu transkribieren** to get word times.

### Delete a transcript

1. Open the entry and select **Transkript löschen**.
2. Confirm with **In den Papierkorb**.

The text, its subtitles and earlier versions move to the Windows Recycle Bin. The video stays, and you can create a new transcript at any time. An entry that is only a transcript, such as an imported voice message, disappears from the **Mediathek** completely. While a transcription is running, nothing can be deleted this way.

## Ask questions about a transcript

**Fragen zum Gespräch** offers four quick actions and a field for your own questions. `Enter` sends, `Shift` + `Enter` adds a line.

| Action | Result |
|---|---|
| **Zusammenfassung** | Summary |
| **Wichtige Punkte** | Key points |
| **Aufgaben** | Action items |
| **Text bereinigen** | Cleaned-up text, shown separately; the transcript is not changed |

![Questions and answers](screenshots/analysis.png)

Answers appear while they are generated, together with the model and whether it ran on the GPU or CPU. They are kept until you close the app. Local models make mistakes, so check important statements against the transcript.

### Models and speed

| Model | Download | Notes |
|---|---|---|
| **Qwen 2.5 1.5B** | about 1.1 GB | Default. Clearly more accurate; in our [measurement](performance/TRANSCRIPT_AI_BENCHMARK.md) about half a second per short answer on an RTX 4060 Laptop GPU, several seconds on the CPU |
| **Qwen 2.5 0.5B** | about 491 MB | For PCs with little memory. Often gets names, dates and tasks wrong |

Choose the model under **Modell**.

QuickRec downloads the chosen model and the llama.cpp runtime once. On PCs with an NVIDIA GPU, **NVIDIA-Beschleunigung laden** adds the GPU libraries. If the button is not shown, the libraries are already installed or no usable NVIDIA GPU was found. Without them, or if the GPU cannot start, QuickRec uses the CPU. If CUDA cannot use the card, for example with an NVIDIA driver older than 528.33, QuickRec does not download the libraries, shows **CPU** and suggests a newer driver. AMD and Intel GPUs are not supported.

The first answer takes longer because the model has to load; a progress bar shows this. After five minutes without questions QuickRec unloads the model. Very long transcripts are first condensed section by section, which also makes the first answer slower.

## Meetings

1. Open **Meeting**, enter a title, and choose the audio source and microphone.
2. Under **Transkription** choose Whisper Small, Cohere Transcribe 2 Nano or Cohere Transcribe 2 (each in sections of about 4 seconds), or NVIDIA Nemotron (live streaming). The Cohere models compute on the CPU here; the large one needs a fast processor to keep up. After a meeting with Whisper or Cohere, QuickRec recognizes the whole recording again with the model chosen for **Nach der Aufnahme**. The live text stays until the result is there; you can cancel with **Genaue Transkription abbrechen**. Meetings with NVIDIA Nemotron keep their live result and speakers. If a component is missing, QuickRec offers to install it under **Modelle und Sprechertrennung**.
3. Under **Aufzeichnung** choose transcript only, or also record the screen, the camera, or both.
4. Select **Meeting starten**. For system audio, share a screen in the Windows dialog and enable system audio there.
5. Select **Beenden** when finished, then **TXT & SRT speichern**.

![Meeting](screenshots/meeting.png)

- With Nemotron, your microphone is labelled **Ich**. System audio can be split into speakers with the separate **Nemotron 3 Diarization** model. Click a speaker label to rename it.
- A `~` before a time means the time is approximate.
- **Zwischenstand speichern** saves the finished parts without interrupting the meeting.
- A meeting video is saved under the same name as its TXT and SRT files. Pauses are removed from video and subtitles. If you share the entire screen, the QuickRec window is visible in the video.
- If you close the app during a meeting, the video is saved, but the last seconds may be missing from the transcript.
- Without a video, meeting audio is not saved.

Get the consent of everyone involved before you record or transcribe a meeting.

## Settings

Open the settings with the gear icon at the top right.

| Section | Content |
|---|---|
| **Aufnahme & Geräte** | Scene, devices, countdown, format |
| **Speicherort** | Recording folder |
| **Transkription** | Language and automatic transcription |
| **KI-Modelle** | Speech models and the model for questions |
| **Darstellung & Kürzel** | Light or dark theme, reduced motion, higher contrast, shortcuts |

Recordings are stored in `Videos\QuickRec` unless you choose another folder. Changing the folder does not move existing recordings. Files are named after their local start time, for example `20260512_1435_Aufnahme.mp4`, with a counter if two start in the same minute.

All controls can be reached with `Tab`. The meeting view keeps the focus inside until you close it; `Esc` closes it once the meeting has ended.

## Troubleshooting

| Problem | Solution |
|---|---|
| The share button in the Windows dialog is disabled | Click a preview image first. |
| The camera bubble is missing from the video | Share the entire screen instead of a single window. |
| Camera or microphone is in use | Close other apps such as Teams or Zoom and try again. |
| No system audio in the video | Enable system audio in QuickRec and in the sharing dialog. |
| QuickRec finds no readable audio track | Record with a microphone or system audio. For imported files use a common format such as M4A, MP3, OGG, WAV or MP4. |
| Setting up a model fails | Check the internet connection and start again. A download with a wrong checksum is discarded. |
| Answers are slow | Check that the answer says NVIDIA-GPU, not CPU. Install the GPU libraries or choose a smaller model. |

Errors of a link download are shown in the dialog or in the download list, each with the next step:

| Message | Solution |
|---|---|
| **Das ist kein gültiger Link.** | Paste the complete address. It starts with `https://`. |
| **Diese Seite wird nicht unterstützt.** or **Hinter diesem Link steckt kein Video, das QuickRec abspielen kann.** | Use the link to a single video, or directly to an MP4, WebM, MOV, M4V or MKV file. |
| **Dieses Video ist nur nach einer Anmeldung zu sehen.** | QuickRec does not sign in anywhere. Use a video that is publicly available. |
| **Dieses Video hat eine Altersbeschränkung.** | QuickRec does not bypass age checks. Watch it on the site itself. |
| **Dieses Video ist kopiergeschützt.** | QuickRec does not bypass copy protection. |
| **Dieses Video ist nicht verfügbar.** | Open the link in your browser and check that the video still exists. |
| **Der Server verweigert den Zugriff.** | The link may have expired. Copy it again from the page. |
| **Der Speicherplatz reicht nicht: … nötig, … frei.** | Free up space or choose another recording folder in the settings. |
| **Die Verbindung zum Server ist abgebrochen.** | Check the internet connection, then select **Fortsetzen**. |
| **Vom bisher geladenen Teil lässt sich noch nichts abspielen.** | Continue the download and try again later. |
| **Die Datei wurde auf dem Server inzwischen geändert.** | Start the download again. |
| **Für Videoseiten fehlt noch: …** | Select **Fehlendes installieren** in the dialog. |
| **Die Zusatzprogramme für Videoseiten sind nicht bereit: …** | Check the internet connection and select **Fehlendes installieren** again. |

## Privacy

Recordings, transcripts and questions are processed and stored on your PC. QuickRec uses the internet only to download models and runtimes that you install, the helper programs for link downloads, and the videos from links that you enter, and at startup to ask GitHub for the latest release (which you can turn off, see [Updates](#updates)). Link downloads send no cookies and no sign-in data.
