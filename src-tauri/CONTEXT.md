# src-tauri — desktop backend
## Inputs
Task router in agent.md; affected Rust source and Tauri configuration.
## Process
Transcription: transcribe.rs and transcribe/nemo.rs share one module scope; Parakeet is in transcribe/sherpa.rs, Cohere in transcribe/cohere.rs with its helper process in asr_worker.rs, Whisper on the GPU in transcribe/whisper_gpu.rs. Start helper processes via hidden_command. Preserve IPC contracts and settings.
## Outputs
Rust sources, plus agent.md when contracts change.
## Check
npm run test:affected; cargo test --manifest-path src-tauri/Cargo.toml --quiet.
