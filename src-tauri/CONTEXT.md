# src-tauri — Desktop-Backend
## Inputs
Aufgaben-Router in agent.md; betroffene Rust-Quelle und Tauri-Konfiguration.
## Process
Transkription: transcribe.rs und transcribe/nemo.rs teilen einen Modul-Scope. IPC-Verträge und Einstellungen erhalten.
## Outputs
Rust-Quellen und bei Vertragsänderungen agent.md.
## Check
npm run test:affected; cargo test --manifest-path src-tauri/Cargo.toml --quiet.
