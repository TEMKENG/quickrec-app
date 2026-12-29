---
name: quickrec-modellupdate
description: Update speech models and local AI runtimes in QuickRec and align artifacts, model catalog, and supported operating modes.
---

# Update a model or runtime

1. Search the backend for model ID and vendor with `rg -n`. Whisper artifacts and the ASR catalog are in `src-tauri/src/transcribe.rs`, Parakeet and sherpa-onnx in `src-tauri/src/transcribe/sherpa.rs`, Cohere and transcribe.cpp in `src-tauri/src/transcribe/cohere.rs` (interface in `src-tauri/src/asr_worker.rs`), the NeMo installation in `src-tauri/src/transcribe/nemo.rs`, transcript AI models and llama.cpp in `src-tauri/src/transcript_ai.rs`.
2. Check revision, license, and required hardware against the official release. For directly downloaded artifacts, compare URL, file name, size, and SHA-256 with the details for exactly that file. If there is no reliable digest, clarify the checksum before the change. For NeMo, check the model ID supported by the runtime installer.
3. For ASR changes, align `model_catalog`, installation status, and selection in the frontend parts under `src/app/`. Keep resolving existing stored IDs. Offer batch, chunked Whisper recognition, native Nemotron streaming, and optional speaker separation only where the execution path supports them.
4. For transcript AI models or prompts (`src-tauri/src/prompts/*.txt`), compare candidates with `tools/bench-transcript-ai.mjs` and record measured values only in `docs/performance/TRANSCRIPT_AI_BENCHMARK.md`.
5. Run `npm run build` when JS parts changed. Check with `npm run build:check`, `npm run test:smoke`, and `cargo test --locked --manifest-path src-tauri/Cargo.toml`. For IPC and missing models, use the matching modes in the [self-test](../quickrec-selbsttest/SKILL.md).
6. Update changed requirements and operating modes in the developer reference and, if needed, in the user guide. State in the report whether inference was checked with an installed model. Large model and runtime downloads require an explicit request. After updating whisper.cpp or the llama.cpp CUDA runtime, test both together and adjust the pair in `src-tauri/src/transcribe/whisper_gpu.rs`.
