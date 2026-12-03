//! Lokale Transkription mit whisper.cpp (läuft komplett offline).
//!
//! Ablauf: (einmalig) whisper.cpp + Sprachmodell herunterladen und per SHA-256 prüfen →
//! Tonspur aus der MP4 lesen (symphonia) → 16 kHz Mono-WAV → whisper-cli → .txt + .srt neben dem Video.

use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

// Fest angepinnte, offizielle Downloads inkl. Prüfsummen (aus den GitHub-/Hugging-Face-Metadaten)
const WHISPER_URL: &str = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip";
const WHISPER_SHA256: &str = "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b";
const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin";
const MODEL_SHA256: &str = "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b";
const MODEL_FILE: &str = "ggml-small.bin";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// PID des laufenden whisper-Prozesses (zum Abbrechen)
#[derive(Default)]
pub struct Job(pub Mutex<Option<u32>>);

fn whisper_dir(app: &AppHandle) -> PathBuf {
    app.path().app_local_data_dir().expect("AppData").join("whisper")
}
fn cli_path(app: &AppHandle) -> PathBuf { whisper_dir(app).join("bin").join("whisper-cli.exe") }
fn model_path(app: &AppHandle) -> PathBuf { whisper_dir(app).join(MODEL_FILE) }

#[derive(Serialize)]
pub struct Status { installed: bool, dir: String }

#[derive(Serialize)]
pub struct ModelInfo {
    id: &'static str,
    name: &'static str,
    provider: &'static str,
    description: &'static str,
    languages: &'static str,
    normal: bool,
    streaming: bool,
    execution: &'static str,
    license: &'static str,
    hardware: &'static str,
    status: String,
    selected_normal: bool,
    selected_meeting: bool,
}

#[tauri::command]
pub async fn model_catalog(app: AppHandle) -> Result<Vec<ModelInfo>, String> {
    let small = whisper_status(app.clone()).await?.installed;
    let settings_path = app.path().app_config_dir().expect("config").join("settings.json");
    let settings: serde_json::Value = fs::read_to_string(settings_path)
        .ok().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_else(|| serde_json::json!({}));
    let normal = settings["default_transcription_model"].as_str().unwrap_or("whisper-small");
    let meeting = settings["default_meeting_model"].as_str().unwrap_or("whisper-small");
    Ok(vec![
        ModelInfo { id:"whisper-small", name:"Whisper Small", provider:"OpenAI / whisper.cpp", description:"Bewährtes, schnelles Offline-Modell für normale Aufnahmen.", languages:"Mehrsprachig; DE/EN geprüft", normal:true, streaming:false, execution:"Lokal", license:"MIT / Modellabhängig", hardware:"CPU; optional GPU via unterstützte Runtime", status: if small {"installiert".into()} else {"nicht installiert".into()}, selected_normal:normal=="whisper-small", selected_meeting:meeting=="whisper-small" },
        ModelInfo { id:"whisper-large-v3", name:"Whisper Large V3", provider:"OpenAI / whisper.cpp", description:"Höhere Transkriptionsqualität für längere Aufnahmen.", languages:"Mehrsprachig", normal:true, streaming:false, execution:"Lokal", license:"Whisper-Modelllizenz prüfen", hardware:"Mehr RAM/VRAM empfohlen", status:"nicht verifiziert installiert".into(), selected_normal:normal=="whisper-large-v3", selected_meeting:false },
        ModelInfo { id:"whisper-large-v3-turbo", name:"Whisper Large V3 Turbo", provider:"OpenAI / whisper.cpp", description:"Größerer Whisper-V3-Qualitätsanspruch mit Turbo-Fokus.", languages:"Mehrsprachig", normal:true, streaming:false, execution:"Lokal", license:"Whisper-Modelllizenz prüfen", hardware:"Mehr RAM/VRAM empfohlen", status:"nicht verifiziert installiert".into(), selected_normal:normal=="whisper-large-v3-turbo", selected_meeting:false },
        ModelInfo { id:"parakeet-tdt-v3", name:"Parakeet TDT 0.6B V3", provider:"NVIDIA / NeMo-Speech.cpp", description:"Schnelle mehrsprachige Batch-Transkription; kein natives Live-Modell in dieser Integration.", languages:"25 europäische Sprachen", normal:true, streaming:false, execution:"Lokal", license:"CC BY 4.0", hardware:"0.6B-Parameter; CPU oder unterstützter Accelerator", status:"Runtime nicht geprüft".into(), selected_normal:normal=="parakeet-tdt-v3", selected_meeting:false },
        ModelInfo { id:"nemotron-3.5", name:"Nemotron 3.5 ASR Streaming 0.6B", provider:"NVIDIA / NeMo-Speech.cpp", description:"Native Streaming-ASR mit 160-ms-Audiochunks und niedriger Latency.", languages:"40 Sprachlokale", normal:true, streaming:true, execution:"Lokal", license:"OpenMDW-1.1", hardware:"CPU oder CUDA/Vulkan je Runtime-Build", status:"Runtime nicht geprüft".into(), selected_normal:normal=="nemotron-3.5", selected_meeting:meeting=="nemotron-3.5" },
    ])
}

#[tauri::command]
pub async fn whisper_status(app: AppHandle) -> Result<Status, String> {
    Ok(Status { installed: cli_path(&app).exists() && model_path(&app).exists(), dir: whisper_dir(&app).to_string_lossy().into() })
}

#[derive(Serialize, Clone)]
struct SetupProgress { step: &'static str, done: u64, total: u64 }

/// Datei herunterladen, dabei SHA-256 prüfen und Fortschritt melden
async fn download(app: &AppHandle, url: &str, sha: &str, dest: &Path, step: &'static str) -> Result<(), String> {
    let part = dest.with_extension("part");
    let client = reqwest::Client::builder().user_agent("QuickRec").build().map_err(|e| e.to_string())?;
    let resp = client.get(url).send().await.map_err(|e| format!("Download fehlgeschlagen: {e}"))?;
    if !resp.status().is_success() { return Err(format!("Download fehlgeschlagen: HTTP {}", resp.status())); }
    let total = resp.content_length().unwrap_or(0);
    let mut f = File::create(&part).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let (mut done, mut last) = (0u64, 0u64);
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Download abgebrochen: {e}"))?;
        f.write_all(&chunk).map_err(|e| e.to_string())?;
        hasher.update(&chunk);
        done += chunk.len() as u64;
        if done - last > 1_000_000 || done == total { last = done; let _ = app.emit("whisper-setup", SetupProgress { step, done, total }); }
    }
    drop(f);
    let got: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if got != sha {
        let _ = fs::remove_file(&part);
        return Err(format!("Prüfsumme stimmt nicht ({step}). Download verworfen."));
    }
    fs::rename(&part, dest).map_err(|e| e.to_string())
}

/// Einmalige Einrichtung: whisper.cpp (~9 MB) + Modell „small" (~488 MB)
#[tauri::command]
pub async fn whisper_setup(app: AppHandle) -> Result<(), String> {
    let dir = whisper_dir(&app);
    fs::create_dir_all(dir.join("bin")).map_err(|e| e.to_string())?;
    if !cli_path(&app).exists() {
        let zip_path = dir.join("whisper-bin-x64.zip");
        download(&app, WHISPER_URL, WHISPER_SHA256, &zip_path, "programm").await?;
        // Nur .exe/.dll flach nach bin/ entpacken
        let mut z = zip::ZipArchive::new(File::open(&zip_path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        for i in 0..z.len() {
            let mut entry = z.by_index(i).map_err(|e| e.to_string())?;
            let name = entry.name().map_err(|e| e.to_string())?.replace('\\', "/");
            let file = name.rsplit('/').next().unwrap_or("").to_string();
            let lower = file.to_lowercase();
            if entry.is_dir() || !(lower.ends_with(".exe") || lower.ends_with(".dll")) { continue; }
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            fs::write(dir.join("bin").join(&file), buf).map_err(|e| e.to_string())?;
        }
        let _ = fs::remove_file(&zip_path);
        if !cli_path(&app).exists() { return Err("whisper-cli.exe nicht im Download gefunden".into()); }
    }
    if !model_path(&app).exists() {
        download(&app, MODEL_URL, MODEL_SHA256, &model_path(&app), "modell").await?;
    }
    Ok(())
}

/* ---------- 16 kHz Mono-PCM (vom Fenster dekodiert) → WAV ---------- */
// Hinweis: Den Ton dekodiert das Fenster (WebView2) – derselbe Baustein, der die Datei geschrieben hat.
// Rust-Demuxer (symphonia) lehnen die MP4 von Chromiums MediaRecorder ab („missing sl config descriptor“).
fn write_wav(dst: &Path, pcm: &[u8]) -> Result<(), String> {
    let mut f = File::create(dst).map_err(|e| e.to_string())?;
    let data_len = pcm.len() as u32;
    let mut h = Vec::with_capacity(44);
    h.extend_from_slice(b"RIFF"); h.extend_from_slice(&(36 + data_len).to_le_bytes()); h.extend_from_slice(b"WAVEfmt ");
    h.extend_from_slice(&16u32.to_le_bytes()); h.extend_from_slice(&1u16.to_le_bytes()); h.extend_from_slice(&1u16.to_le_bytes());
    h.extend_from_slice(&16_000u32.to_le_bytes()); h.extend_from_slice(&32_000u32.to_le_bytes());
    h.extend_from_slice(&2u16.to_le_bytes()); h.extend_from_slice(&16u16.to_le_bytes());
    h.extend_from_slice(b"data"); h.extend_from_slice(&data_len.to_le_bytes());
    f.write_all(&h).and_then(|_| f.write_all(pcm)).map_err(|e| e.to_string())
}

#[derive(Serialize, Clone)]
struct Progress { path: String, phase: &'static str, pct: u32 }

pub fn sidecar(video: &Path, ext: &str) -> PathBuf { video.with_extension(ext) }

/// Prozent-kodierte Header-Werte (encodeURIComponent) zurückwandeln
fn uri_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) { out.push(v); i += 3; continue; }
        }
        out.push(b[i]); i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Transkript für ein Video erstellen → schreibt <name>.txt und <name>.srt neben das Video, gibt den Text zurück.
/// Body: 16-kHz-Mono-PCM (i16 LE) vom Fenster · Header: x-path (Video, URI-kodiert), x-lang (de/en/auto …)
#[tauri::command]
pub async fn transcribe(app: AppHandle, job: State<'_, Job>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let (cli, model) = (cli_path(&app), model_path(&app));
    if !cli.exists() || !model.exists() { return Err("Transkription ist noch nicht eingerichtet.".into()); }
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(uri_decode).unwrap_or_default();
    let (path, lang) = (header("x-path"), header("x-lang"));
    let tauri::ipc::InvokeBody::Raw(pcm) = request.body() else { return Err("Tondaten fehlen".into()) };
    if pcm.len() < 16_000 { return Err("Die Aufnahme hat zu wenig Ton für ein Transkript.".into()); }
    let video = PathBuf::from(&path);
    if !video.exists() { return Err("Video nicht gefunden".into()); }
    let emit = |phase: &'static str, pct: u32| { let _ = app.emit("transcribe-progress", Progress { path: path.clone(), phase, pct }); };

    // ASCII-sichere Temp-Pfade (whisper-cli mag keine Sonderzeichen in Pfaden)
    let tmp = std::env::temp_dir().join(format!("quickrec-{}", std::process::id()));
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let wav = tmp.join("audio.wav");
    let base = tmp.join("transkript");
    write_wav(&wav, pcm)?;

    emit("text", 0);
    let threads = std::thread::available_parallelism().map(|n| n.get().min(8)).unwrap_or(4).to_string();
    let lang = if ["de", "en", "auto", "fr", "es", "it"].contains(&lang.as_str()) { lang } else { "auto".into() };
    let mut cmd = Command::new(&cli);
    cmd.args(["-m", &model.to_string_lossy(), "-f", &wav.to_string_lossy(), "-l", &lang, "-t", &threads,
              "-otxt", "-osrt", "-of", &base.to_string_lossy(), "-pp"])
        .current_dir(cli.parent().unwrap())
        .stdout(Stdio::null()).stderr(Stdio::piped());
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; cmd.creation_flags(CREATE_NO_WINDOW); }
    let mut child = cmd.spawn().map_err(|e| format!("whisper konnte nicht gestartet werden: {e}"))?;
    *job.0.lock().unwrap() = Some(child.id());
    let stderr = child.stderr.take().unwrap();
    let app2 = app.clone();
    let p2 = path.clone();
    let (status, log) = tauri::async_runtime::spawn_blocking(move || {
        let mut log = String::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if let Some(i) = line.find("progress =") {
                let pct: u32 = line[i + 10..].trim().trim_end_matches('%').trim().parse().unwrap_or(0);
                let _ = app2.emit("transcribe-progress", Progress { path: p2.clone(), phase: "text", pct });
            } else { log.push_str(&line); log.push('\n'); }
        }
        (child.wait(), log)
    }).await.map_err(|e| e.to_string())?;
    let cancelled = job.0.lock().unwrap().take().is_none();
    let _ = fs::remove_file(&wav);
    if cancelled { let _ = fs::remove_dir_all(&tmp); return Err("abgebrochen".into()); }
    let ok = status.map(|s| s.success()).unwrap_or(false);
    let txt_tmp = base.with_extension("txt");
    if !ok || !txt_tmp.exists() {
        let _ = fs::remove_dir_all(&tmp);
        let tail: String = log.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
        return Err(format!("whisper ist fehlgeschlagen: {tail}"));
    }
    let text = fs::read_to_string(&txt_tmp).unwrap_or_default().lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n");
    fs::write(sidecar(&video, "txt"), &text).map_err(|e| e.to_string())?;
    let _ = fs::copy(base.with_extension("srt"), sidecar(&video, "srt"));
    let _ = fs::remove_dir_all(&tmp);
    emit("fertig", 100);
    Ok(text)
}

#[tauri::command]
pub async fn transcribe_cancel(job: State<'_, Job>) -> Result<(), String> {
    if let Some(pid) = job.0.lock().unwrap().take() {
        let mut c = Command::new("taskkill");
        c.args(["/PID", &pid.to_string(), "/F"]);
        #[cfg(windows)]
        { use std::os::windows::process::CommandExt; c.creation_flags(CREATE_NO_WINDOW); }
        let _ = c.status();
    }
    Ok(())
}

#[derive(Serialize)]
pub struct NemoStatus { installed: bool, path: Option<String>, detail: String }

#[tauri::command]
pub async fn nemo_status() -> Result<NemoStatus, String> {
    let output = tauri::async_runtime::spawn_blocking(|| {
        Command::new("nemo-speech").arg("--version").stdout(Stdio::piped()).stderr(Stdio::piped()).output()
    }).await.map_err(|e| e.to_string())?;
    match output {
        Ok(result) => {
            let detail = String::from_utf8_lossy(if result.status.success() { &result.stdout } else { &result.stderr }).trim().to_string();
            Ok(NemoStatus { installed: result.status.success(), path: None, detail })
        }
        Err(e) => Ok(NemoStatus { installed:false, path:None, detail:e.to_string() }),
    }
}

#[tauri::command]
pub async fn nemo_install() -> Result<(), String> {
    #[cfg(windows)]
    {
        let script = "Set-ExecutionPolicy -Scope Process Bypass -Force; irm https://raw.githubusercontent.com/NVIDIA/NeMo-Speech.cpp/main/scripts/install.ps1 | iex";
        let status = tauri::async_runtime::spawn_blocking(move || {
            let mut cmd = Command::new("powershell");
            cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script]);
            #[cfg(windows)]
            { use std::os::windows::process::CommandExt; cmd.creation_flags(CREATE_NO_WINDOW); }
            cmd.status()
        }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
        if status.success() { Ok(()) } else { Err("NeMo-Speech.cpp konnte nicht installiert werden.".into()) }
    }
    #[cfg(not(windows))]
    { Err("Der NVIDIA-Runtime-Installer ist derzeit nur für Windows verfügbar.".into()) }
}

/// Kurzes Live-Segment mit dem aktuell bestehenden Whisper-Small-Modell transkribieren.
/// Diese Methode ist abschnittsbasiert und wird bewusst nicht als natives Streaming beworben.
#[tauri::command]
pub async fn transcribe_live_chunk(app: AppHandle, lang: String, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let (cli, model) = (cli_path(&app), model_path(&app));
    if !cli.exists() || !model.exists() { return Err("Whisper Small ist nicht eingerichtet.".into()); }
    let tauri::ipc::InvokeBody::Raw(pcm) = request.body() else { return Err("Tonsegment fehlt".into()) };
    if pcm.len() < 32_000 { return Ok(String::new()); }
    let tmp = std::env::temp_dir().join(format!("quickrec-live-{}", std::process::id()));
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let wav = tmp.join("chunk.wav");
    let base = tmp.join("chunk");
    write_wav(&wav, pcm)?;
    let lang = if ["de","en","auto","fr","es","it"].contains(&lang.as_str()) { lang } else { "auto".into() };
    let threads = std::thread::available_parallelism().map(|n| n.get().min(4).to_string()).unwrap_or_else(|_| "2".into());
    let mut cmd = Command::new(&cli);
    cmd.args(["-m", &model.to_string_lossy(), "-f", &wav.to_string_lossy(), "-l", &lang, "-t", &threads, "-otxt", "-of", &base.to_string_lossy(), "-np"])
        .current_dir(cli.parent().unwrap()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; cmd.creation_flags(CREATE_NO_WINDOW); }
    let output = tauri::async_runtime::spawn_blocking(move || cmd.output()).await.map_err(|e| e.to_string())?
        .map_err(|e| format!("Live-Transkription konnte nicht gestartet werden: {e}"))?;
    let _ = fs::remove_file(&wav);
    if !output.status.success() { let _ = fs::remove_dir_all(&tmp); return Err("Live-Segment konnte nicht erkannt werden.".into()); }
    let txt = base.with_extension("txt");
    let text = if txt.exists() { fs::read_to_string(&txt).unwrap_or_default().lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n") } else { String::new() };
    let _ = fs::remove_dir_all(&tmp);
    Ok(text)
}

#[tauri::command]
pub async fn read_transcript(path: String) -> Result<Option<String>, String> {
    let p = sidecar(Path::new(&path), "txt");
    Ok(if p.exists() { Some(fs::read_to_string(p).map_err(|e| e.to_string())?) } else { None })
}

#[tauri::command]
pub async fn open_transcript(path: String) -> Result<(), String> {
    let p = sidecar(Path::new(&path), "txt");
    let mut c = Command::new("cmd");
    c.args(["/C", "start", "", &p.to_string_lossy()]);
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; c.creation_flags(CREATE_NO_WINDOW); }
    c.spawn().map(|_| ()).map_err(|e| e.to_string())
}
