# Transcription model comparison

Research and measurements from 2026-12-29. Goal: a faster and better German transcription than today, with word times for the video transcript. Limits: at most 2 GB per model, slow internet connection.

## Published German accuracy

All rows come from the model pages of [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) 0.6.0: FLEURS test split, Q8_0. Lower is better. These values were not reproduced here.

| Model | German WER | Word times | Download |
|---|---|---|---|
| Cohere Transcribe 2 | 3.31 % | 10 ms resolution | 1.84 GB (Q6_K), 1.40 GB (Q4_K_M) |
| Cohere Transcribe 2 Nano | 4.40 % | 10 ms resolution | 528 MB (Q8_0), 335 MB (Q4_K_M) |
| Whisper Large V3 Turbo | 4.54 % | estimated from tokens | already in QuickRec |
| Parakeet Ultra | 4.58 % | per token | 672 MB (sherpa-onnx int8) |
| Parakeet TDT 0.6B V3 | 5.24 % | per token | already in QuickRec |
| Whisper Small (default) | 9.86 % | estimated from tokens | already in QuickRec |

- Nano, Turbo, and Parakeet Ultra are practically equal in German. Only the large Cohere model is clearly better.
- Cohere Transcribe 2 and Nano: Apache-2.0, 14 languages including German, English, and French.
- The authors recommend Q8_0 or better when word times matter. The large model exceeds 2 GB in Q8_0 (2.35 GB); Q6_K has 1.84 GB.
- Both need the transcribe.cpp runtime: 17 MB for Windows with CPU and Vulkan, 248 MB with CUDA. QuickRec loads the library in a helper process. The large model has not been run yet.
- Parakeet Ultra uses the same file names and the same engine as the installed Parakeet V3.
- Word times for Parakeet need `sherpa-onnx-offline`, which prints token times as JSON. It is a separate program from the one QuickRec keeps. The other sherpa-onnx path outputs only sections. `parakeet-cli` from whisper.cpp offers no word times and needs a different model file.

## Measured on the target PC

Ryzen 7 7435HS, 16 GB RAM, RTX 4060 Laptop (8 GB). Audio: 89.9 s of German speech from three Windows voices, 178 words, plus a version with noise and echo. Other builds kept the CPU at 60 to 70 % load, so the times vary strongly and are only a rough guide. Times include loading the model.

| Model and path | Time for 89.9 s | Word errors clean / noisy | Word start error, clean (median / 95 %) |
|---|---|---|---|
| Parakeet V3, CPU (today) | 14 to 16 s | 0 / 1 | not output by the current program |
| Whisper Small, CPU (today) | 41 s | not scored | not scored |
| Whisper Small, GPU | 10 to 59 s | 0 / 0 | 0.14 s / 0.87 s |
| Whisper Turbo, CPU (today) | 133 s (noisy file, one run) | same sentence skipped | not scored |
| Whisper Turbo, GPU | 7 to 41 s | 0 / 8 (one sentence skipped) | 0.42 s / 1.01 s |

- Loading the model is a large part of the GPU times: 18 s in the 41 s run, 2.4 s in a 7.7 s run. The rest of the spread is unexplained. A speedup is clear for Turbo, but not proven for Small.
- Whisper's `-dtw` word times were tried for Small on the GPU and returned no values.
- Turbo skips the same sentence on the noisy file with CPU and GPU, so this comes from the model, not from the GPU path. In a 26 s excerpt it recognized that sentence.
- Synthetic speech is too easy to rank accuracy. Use the published table for that.

### Cohere Transcribe 2 Nano against the installed models

Same audio, three alternating runs per model, CPU load about 20 %. Times include loading the model.

| Model and path | Time for 89.9 s, clean / noisy | Word errors clean / noisy | Word start error, clean (median / 95 %) |
|---|---|---|---|
| Cohere Nano, GPU (Vulkan) | 3.3 to 3.5 s / 3.1 to 3.3 s | 0 / 0 | 0.01 s / 0.03 s |
| Cohere Nano, CPU | 10.4 s / 10.1 s (one run each) | 0 / 0 | 0.01 s / 0.03 s |
| Whisper Turbo, GPU | 5.6 to 7.6 s / 5.2 to 5.4 s | 0 / 8 (one sentence skipped) | 0.42 s / 1.01 s |
| Parakeet V3, CPU | 12.1 to 14.0 s / 13.0 to 13.2 s | 0 / 1 | not output |

- The very first GPU run took 43.9 s, probably because the graphics driver prepares its programs once.
- A 270 s file had 0 errors in 534 words. German followed by English with automatic language detection was correct, as was speech lowered by 30 dB.
- In 20 s of digital silence the model invented a repeating sentence. QuickRec now drops words timed inside silence.
- The Windows voices are clean and synthetic. Real meetings with several speakers, dialect or background voices have not been measured.

### Live meeting sections (29 December 2026)

Synthetic German speech (33.5 s, 71 words) cut into 4 s sections, one new process per section as in the app. AMD Ryzen 7 7435HS (16 threads), RTX 4060. Times include loading the model.

| Model and path | Median / worst per section | Word errors |
|---|---|---|
| Cohere Nano, CPU | 1.0 to 1.1 s / 4.5 s (first run) | 3 |
| Cohere Nano, GPU (Vulkan) | 2.3 to 3.0 s / 6.9 s | 3 |
| Cohere Transcribe 2, CPU | 2.6 s / 2.7 s | 2 |
| Cohere Transcribe 2, GPU (Vulkan) | 7.6 s / 9.5 s | 2 |
| Whisper Small, CPU, 4 threads | 7.3 to 12.2 s / 12.6 s | 5 |

Neither Cohere model returned text for speech-free sections (digital silence, a click, synthetic white and hum noise from -55 to -30 dB). Whisper Small invented text for silence and white noise. Whisper Small needed longer than the section lasts, so its live text falls behind during a long meeting. Real meetings with several speakers, keyboard noise or background voices have not been measured, and nor has a live meeting clicked through in the app.

### Overlapped live sections and recognition after the meeting (29 December 2026)

Whole app with a simulated microphone: 5 minutes of synthetic German speech with room noise (646 words), Cohere Nano live and after the meeting.

| Version | Word errors | Spurious / missed sentence breaks |
|---|---|---|
| 0.4.0, live text | 25 | 32 / 3 |
| 0.5.0, live text (2 s overlap, last second revised) | 4 | 0 / 3 |
| 0.5.0, after the meeting | 3 | 0 / 2 |

The final text was there 12 s after stopping. Nano on a one-hour file took 62 s on the GPU and 379 s on the CPU (0.3 % word errors). Real microphones, several speakers and dialect have not been measured.

## Whisper on the GPU without a download

QuickRec installs the CPU build of whisper.cpp b5907. In a scratch copy, that `whisper-cli.exe` ran on the RTX 4060 after its `ggml*` files were replaced with those of the installed llama.cpp CUDA runtime (build 12973). Adding only `ggml-cuda.dll` did not work. This mixes files from two projects, so QuickRec accepts only this tested pair and otherwise uses the CPU. With hard-linked files, Whisper Small took 11.8 s and 8.7 s for the same 89.9 s of clean speech. The official CUDA package of whisper.cpp is 701 MB.

## English screen recordings (2027-01-01)

Measured on a second PC: Intel i5-7200U (4 threads), 7.9 GB RAM, NVIDIA GeForce 940MX. Two English YouTube videos ([586 s](https://youtu.be/KJm2D0oAau8), [877 s](https://youtu.be/G48hTbrtYTQ)), one run each, outside the app. The reference is YouTube's **automatic** captions, so the figures show disagreement with another recognizer, not a true error rate.

| Model | Disagreement, 586 s / 877 s | Time, 586 s / 877 s |
|---|---|---|
| Cohere Transcribe 2 Nano | 3.3 % / 1.4 % | 112 s / 170 s |
| Parakeet TDT 0.6B V3 | 4.4 % / 3.0 % | 97 s / 197 s |
| TinyASR `en-es-it-pt` | 7.4 % / 2.9 % | 21 s / 31 s |
| Whisper Large V3 Turbo, CPU, without VAD | 16.5 % / 15.4 % | 1261 s / 1831 s |

Cohere used the graphics card in the 877 s run and the CPU in the 586 s run; all others ran on the CPU. Whisper Turbo repeated passages in both runs with these settings; it was not tried with VAD. German was not measured on these videos.
