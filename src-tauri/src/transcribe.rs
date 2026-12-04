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
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

// Fest angepinnte, offizielle Downloads inkl. Prüfsummen (aus den GitHub-/Hugging-Face-Metadaten)
const WHISPER_URL: &str = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip";
const WHISPER_SHA256: &str = "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b";
const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin";
const MODEL_SHA256: &str = "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b";
const MODEL_FILE: &str = "ggml-small.bin";
const LARGE_V3_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-q5_0.bin";
const LARGE_V3_SHA256: &str = "d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1";
const LARGE_V3_FILE: &str = "ggml-large-v3-q5_0.bin";
const LARGE_V3_SIZE: u64 = 1_081_140_203;
const LARGE_V3_TURBO_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin";
const LARGE_V3_TURBO_SHA256: &str = "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2";
const LARGE_V3_TURBO_FILE: &str = "ggml-large-v3-turbo-q5_0.bin";
const LARGE_V3_TURBO_SIZE: u64 = 574_041_195;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// PID des laufenden whisper-Prozesses (zum Abbrechen)
#[derive(Default)]
pub struct Job(pub Mutex<Option<u32>>);

fn whisper_dir(app: &AppHandle) -> PathBuf {
    app.path().app_local_data_dir().expect("AppData").join("whisper")
}
fn cli_path(app: &AppHandle) -> PathBuf { whisper_dir(app).join("bin").join("whisper-cli.exe") }

struct WhisperModelSpec { file: &'static str, url: &'static str, sha256: &'static str, size: u64 }

fn whisper_model_spec(id: &str) -> Option<WhisperModelSpec> {
    match id {
        "whisper-small" => Some(WhisperModelSpec { file: MODEL_FILE, url: MODEL_URL, sha256: MODEL_SHA256, size: 487_601_967 }),
        "whisper-large-v3" => Some(WhisperModelSpec { file: LARGE_V3_FILE, url: LARGE_V3_URL, sha256: LARGE_V3_SHA256, size: LARGE_V3_SIZE }),
        "whisper-large-v3-turbo" => Some(WhisperModelSpec { file: LARGE_V3_TURBO_FILE, url: LARGE_V3_TURBO_URL, sha256: LARGE_V3_TURBO_SHA256, size: LARGE_V3_TURBO_SIZE }),
        _ => None,
    }
}

fn whisper_model_file(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    whisper_model_spec(id).map(|spec| whisper_dir(app).join(spec.file))
        .ok_or_else(|| format!("Unbekanntes Whisper-Modell: {id}"))
}

fn whisper_model_is_installed(app: &AppHandle, id: &str) -> Result<bool, String> {
    let spec = whisper_model_spec(id).ok_or_else(|| format!("Unbekanntes Whisper-Modell: {id}"))?;
    let path = whisper_dir(app).join(spec.file);
    match fs::metadata(path) {
        Ok(metadata) => Ok(metadata.is_file() && metadata.len() == spec.size),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("Whisper-Modellstatus konnte nicht gelesen werden: {error}")),
    }
}

#[derive(Serialize)]
pub struct Status { installed: bool, dir: String }

#[derive(Serialize)]
pub struct WhisperModelStatus { model_id: String, installed: bool, cli_installed: bool, path: String }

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
    let small = whisper_model_is_installed(&app, "whisper-small")?;
    let large_v3 = whisper_model_is_installed(&app, "whisper-large-v3")?;
    let large_v3_turbo = whisper_model_is_installed(&app, "whisper-large-v3-turbo")?;
    let settings_path = app.path().app_config_dir().expect("config").join("settings.json");
    let settings: serde_json::Value = fs::read_to_string(settings_path)
        .ok().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_else(|| serde_json::json!({}));
    let normal = settings["default_transcription_model"].as_str().unwrap_or("whisper-small");
    let meeting = settings["default_meeting_model"].as_str().unwrap_or("whisper-small");
    Ok(vec![
        ModelInfo { id:"whisper-small", name:"Whisper Small", provider:"OpenAI / whisper.cpp", description:"Bewährtes, schnelles Offline-Modell für normale Aufnahmen.", languages:"Mehrsprachig; DE/EN geprüft", normal:true, streaming:false, execution:"Lokal", license:"MIT / Modellabhängig", hardware:"CPU; optional GPU via unterstützte Runtime", status: if small {"installiert".into()} else {"nicht installiert".into()}, selected_normal:normal=="whisper-small", selected_meeting:meeting=="whisper-small" },
        ModelInfo { id:"whisper-large-v3", name:"Whisper Large V3", provider:"OpenAI / whisper.cpp", description:"Höhere Transkriptionsqualität; Q5_0-Quantisierung (ca. 1,1 GB).", languages:"Mehrsprachig", normal:true, streaming:false, execution:"Lokal", license:"MIT", hardware:"Mehr RAM/VRAM empfohlen", status: if large_v3 {"installiert · Q5_0".into()} else {"nicht installiert · Q5_0".into()}, selected_normal:normal=="whisper-large-v3", selected_meeting:false },
        ModelInfo { id:"whisper-large-v3-turbo", name:"Whisper Large V3 Turbo", provider:"OpenAI / whisper.cpp", description:"Schnellere Large-V3-Variante; Q5_0-Quantisierung (ca. 575 MB).", languages:"Mehrsprachig", normal:true, streaming:false, execution:"Lokal", license:"MIT", hardware:"Mehr RAM/VRAM empfohlen", status: if large_v3_turbo {"installiert · Q5_0".into()} else {"nicht installiert · Q5_0".into()}, selected_normal:normal=="whisper-large-v3-turbo", selected_meeting:false },
        ModelInfo { id:"parakeet-tdt-v3", name:"Parakeet TDT 0.6B V3", provider:"NVIDIA / NeMo-Speech.cpp", description:"Schnelle mehrsprachige Batch-Transkription; kein natives Live-Modell in dieser Integration.", languages:"25 europäische Sprachen", normal:true, streaming:false, execution:"Lokal", license:"CC BY 4.0", hardware:"0.6B-Parameter; CPU oder unterstützter Accelerator", status:"Runtime nicht geprüft".into(), selected_normal:normal=="parakeet-tdt-v3", selected_meeting:false },
        ModelInfo { id:"nemotron-3.5", name:"Nemotron 3.5 ASR Streaming 0.6B", provider:"NVIDIA / NeMo-Speech.cpp", description:"Native Streaming-ASR mit 160-ms-Audiochunks und niedriger Latency.", languages:"40 Sprachlokale", normal:true, streaming:true, execution:"Lokal", license:"OpenMDW-1.1", hardware:"CPU oder CUDA/Vulkan je Runtime-Build", status:"Runtime nicht geprüft".into(), selected_normal:normal=="nemotron-3.5", selected_meeting:meeting=="nemotron-3.5" },
        ModelInfo { id:"nemotron-3-diarization", name:"Nemotron 3 Diarization", provider:"NVIDIA / NeMo-Speech.cpp", description:"Streaming-Sprechertrennung für bis zu acht Sprecher; benötigt das zusätzliche Diarisierungsmodell.", languages:"Mehrsprachig", normal:false, streaming:false, execution:"Lokal", license:"NVIDIA Open Model License (OpenMDW 1.1)", hardware:"Zusätzlicher Modellcache; GPU empfohlen", status:"Runtime nicht geprüft".into(), selected_normal:false, selected_meeting:false },
    ])
}

#[tauri::command]
pub async fn whisper_status(app: AppHandle) -> Result<Status, String> {
    Ok(Status { installed: cli_path(&app).is_file() && whisper_model_is_installed(&app, "whisper-small")?, dir: whisper_dir(&app).to_string_lossy().into() })
}

#[tauri::command]
pub async fn whisper_model_status(app: AppHandle, model: String) -> Result<WhisperModelStatus, String> {
    let path = whisper_model_file(&app, &model)?;
    Ok(WhisperModelStatus {
        installed: whisper_model_is_installed(&app, &model)?,
        cli_installed: cli_path(&app).is_file(),
        path: path.to_string_lossy().into(),
        model_id: model,
    })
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

async fn ensure_whisper_cli(app: &AppHandle) -> Result<(), String> {
    let dir = whisper_dir(&app);
    fs::create_dir_all(dir.join("bin")).map_err(|e| e.to_string())?;
    if !cli_path(&app).is_file() {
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
        if !cli_path(&app).is_file() { return Err("whisper-cli.exe nicht im Download gefunden".into()); }
    }
    Ok(())
}

async fn install_whisper_model(app: &AppHandle, model: &str) -> Result<(), String> {
    let spec = whisper_model_spec(model).ok_or_else(|| format!("Unbekanntes Whisper-Modell: {model}"))?;
    ensure_whisper_cli(app).await?;
    let dest = whisper_dir(app).join(spec.file);
    if !whisper_model_is_installed(app, model)? {
        if dest.exists() { fs::remove_file(&dest).map_err(|e| format!("Ungültige Modell-Datei konnte nicht ersetzt werden: {e}"))?; }
        download(app, spec.url, spec.sha256, &dest, "modell").await?;
    }
    Ok(())
}

/// Einmalige Einrichtung: whisper.cpp (~9 MB) + Modell „small" (~488 MB)
#[tauri::command]
pub async fn whisper_setup(app: AppHandle) -> Result<(), String> {
    install_whisper_model(&app, "whisper-small").await?;
    emit_models_changed(&app)
}

#[tauri::command]
pub async fn whisper_model_install(app: AppHandle, model: String) -> Result<(), String> {
    install_whisper_model(&app, &model).await?;
    emit_models_changed(&app)
}

fn emit_models_changed(app: &AppHandle) -> Result<(), String> {
    app.emit("models-changed", ()).map_err(|e| format!("Modelle wurden installiert, andere Fenster konnten aber nicht aktualisiert werden: {e}"))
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

fn live_language(header: Option<&str>) -> String {
    let lang = header.map(uri_decode).unwrap_or_default();
    if ["de", "en", "auto", "fr", "es", "it"].contains(&lang.as_str()) { lang } else { "auto".into() }
}

/// Transkript für ein Video erstellen → schreibt <name>.txt und <name>.srt neben das Video, gibt den Text zurück.
/// Body: 16-kHz-Mono-PCM (i16 LE) vom Fenster · Header: x-path (Video, URI-kodiert), x-lang (de/en/auto …)
#[tauri::command]
pub async fn transcribe(app: AppHandle, job: State<'_, Job>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(uri_decode).unwrap_or_default();
    let model_id = header("x-model");
    let model_id = if model_id.is_empty() { "whisper-small" } else { &model_id };
    let (cli, model) = (cli_path(&app), whisper_model_file(&app, model_id)?);
    if !cli.is_file() || !whisper_model_is_installed(&app, model_id)? {
        return Err(format!("{} ist nicht eingerichtet. Installiere das Modell unter Einstellungen → KI-Modelle.", model_id));
    }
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

#[derive(Serialize)]
pub struct NemoModelStatus { model_id: String, installed: bool, path: Option<String>, detail: String }

struct NemoProcess { child: Child, port: u16, diarization: bool }

#[derive(Default)]
pub struct NemoServer(Mutex<Option<NemoProcess>>);

fn nemo_cli_path() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "nemo-speech.exe" } else { "nemo-speech" };
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let installed = PathBuf::from(local).join("Programs").join("NeMoSpeech").join("bin").join(exe);
        if installed.is_file() { return Some(installed); }
    }
    std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .map(|dir| dir.join(exe))
        .find(|path| path.is_file())
}

fn nemo_model_path(model_id: &str) -> Result<Option<(PathBuf, u64)>, String> {
    let (alias, role) = match model_id {
        "nemotron-3.5" => ("nemotron-3.5", "asr"),
        "parakeet-tdt-v3" => ("parakeet-tdt", "asr"),
        "nemotron-3-diarization" => ("nemotron-3-diarization", "diarization"),
        _ => return Err(format!("Unbekanntes NVIDIA-Modell: {model_id}")),
    };
    let Some(cli) = nemo_cli_path() else { return Ok(None) };
    let index = std::env::var_os("NEMO_SPEECH_MODEL_INDEX").filter(|value| !value.is_empty()).map(PathBuf::from)
        .or_else(|| cli.parent().and_then(Path::parent).map(|p| p.join("share").join("nemo-speech").join("model-index.json")))
        .ok_or_else(|| "NeMo-Modellindex wurde im Installationsordner nicht gefunden.".to_string())?;
    let data = fs::read(&index).map_err(|e| format!("NeMo-Modellindex konnte nicht gelesen werden: {e}"))?;
    let index: serde_json::Value = serde_json::from_slice(&data).map_err(|e| format!("NeMo-Modellindex ist ungültig: {e}"))?;
    let models = index["models"].as_array().ok_or("NeMo-Modellindex enthält keine Modellliste")?;
    let model = models.iter().find(|item| {
        item["aliases"].as_array().is_some_and(|aliases| aliases.iter().any(|value| value.as_str() == Some(alias)))
            || item["repo"].as_str() == Some(alias)
    }).ok_or_else(|| format!("NeMo-Modell {alias} ist in dieser Runtime-Version nicht enthalten."))?;
    let repo = model["repo"].as_str().ok_or("NeMo-Modellindex enthält keine Repository-ID")?;
    let revision = model["revision"].as_str().ok_or("NeMo-Modellindex enthält keine Revision")?;
    let artifact = model["artifacts"].as_array().and_then(|artifacts| {
        artifacts.iter().find(|item| item["role"] == role && item["type"] == "file")
    }).ok_or_else(|| format!("NeMo-Modellindex enthält keine Datei für die Rolle {role}"))?;
    let filename = artifact["filename"].as_str().ok_or("NeMo-Modellindex enthält keinen Dateinamen")?;
    let artifact_revision = artifact["revision"].as_str().filter(|value| !value.is_empty()).unwrap_or(revision);
    let size = artifact["size"].as_u64().ok_or("NeMo-Modellindex enthält keine Dateigröße")?;
    let root = std::env::var_os("NEMO_SPEECH_MODEL_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("NeMoSpeech").join("models")))
        .ok_or("NeMo-Modellcache ist nicht konfiguriert")?;
    let (owner, name) = repo.split_once('/').ok_or("NeMo-Modellindex enthält eine ungültige Repository-ID")?;
    Ok(Some((root.join(owner).join(name).join(artifact_revision).join(filename), size)))
}

#[tauri::command]
pub async fn nemo_model_status(model: String) -> Result<NemoModelStatus, String> {
    let path = nemo_model_path(&model)?;
    let mut detail = "NeMo-Speech.cpp Runtime wurde nicht gefunden.".to_string();
    let installed = if let Some((file, expected_size)) = &path {
        match fs::metadata(file) {
            Ok(metadata) if metadata.is_file() && metadata.len() == *expected_size => {
                detail = "Modell im lokalen NeMo-Cache gefunden.".into();
                true
            }
            Ok(metadata) if metadata.is_file() => {
                detail = format!("Modell-Datei ist unvollständig ({} von {} Bytes).", metadata.len(), expected_size);
                false
            }
            Ok(_) => {
                detail = "Der Modellpfad existiert, ist aber keine Datei.".into();
                false
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                detail = "Modell ist noch nicht im lokalen NeMo-Cache.".into();
                false
            }
            Err(error) => return Err(format!("NeMo-Modellcache kann nicht gelesen werden: {error}")),
        }
    } else {
        false
    };
    Ok(NemoModelStatus {
        model_id: model,
        installed,
        detail,
        path: path.map(|(file, _)| file.to_string_lossy().into()),
    })
}

#[tauri::command]
pub async fn nemo_model_install(app: AppHandle, model: String) -> Result<(), String> {
    let alias = match model.as_str() {
        "nemotron-3.5" => "nemotron-3.5",
        "parakeet-tdt-v3" => "parakeet-tdt",
        "nemotron-3-diarization" => "nemotron-3-diarization",
        _ => return Err(format!("Unbekanntes NVIDIA-Modell: {model}")),
    };
    let cli = nemo_cli_path().ok_or_else(|| {
        "NeMo-Speech.cpp wurde nicht gefunden. Installiere zuerst die NVIDIA-Runtime.".to_string()
    })?;
    let alias = alias.to_string();
    let output = tauri::async_runtime::spawn_blocking(move || {
        let mut command = Command::new(cli);
        command.args(["pull", &alias]).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        { use std::os::windows::process::CommandExt; command.creation_flags(CREATE_NO_WINDOW); }
        command.output()
    }).await.map_err(|e| e.to_string())?.map_err(|e| format!("NVIDIA-Modell konnte nicht gestartet werden: {e}"))?;
    if !output.status.success() {
        let details = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        let tail = details.lines().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
        return Err(format!("NVIDIA-Modell konnte nicht installiert werden: {tail}"));
    }
    let status = nemo_model_status(model).await?;
    if !status.installed {
        return Err("Der Modelldownload wurde beendet, aber die geprüfte Modell-Datei fehlt im Cache.".into());
    }
    emit_models_changed(&app)
}

#[tauri::command]
pub async fn nemo_status() -> Result<NemoStatus, String> {
    let Some(path) = nemo_cli_path() else {
        return Ok(NemoStatus { installed:false, path:None, detail:"NeMo-Speech.cpp ist nicht installiert.".into() });
    };
    let command_path = path.clone();
    let output = tauri::async_runtime::spawn_blocking(move || {
        Command::new(command_path).arg("--version").stdout(Stdio::piped()).stderr(Stdio::piped()).output()
    }).await.map_err(|e| e.to_string())?;
    match output {
        Ok(result) => {
            let detail = String::from_utf8_lossy(if result.status.success() { &result.stdout } else { &result.stderr }).trim().to_string();
            Ok(NemoStatus { installed: result.status.success(), path: Some(path.to_string_lossy().into()), detail })
        }
        Err(e) => Ok(NemoStatus { installed:false, path:Some(path.to_string_lossy().into()), detail:e.to_string() }),
    }
}

#[tauri::command]
pub async fn nemo_live_start(app: AppHandle, server: State<'_, NemoServer>, diarization: bool) -> Result<String, String> {
    let cli = nemo_cli_path().ok_or_else(|| {
        "NeMo-Speech.cpp wurde nicht gefunden. Installiere zuerst die NVIDIA-Runtime unter Einstellungen.".to_string()
    })?;
    if diarization {
        let Some((model_path, expected_size)) = nemo_model_path("nemotron-3-diarization")? else {
            return Err("NeMo-Speech.cpp wurde nicht gefunden.".into());
        };
        let metadata = fs::metadata(&model_path).map_err(|_| {
            "Das Nemotron-Diarisierungsmodell fehlt. Installiere es zuerst in den Einstellungen.".to_string()
        })?;
        if !metadata.is_file() || metadata.len() != expected_size {
            return Err("Das Nemotron-Diarisierungsmodell ist unvollständig. Installiere es erneut.".into());
        }
    }
    {
        let mut active = server.0.lock().map_err(|_| "NeMo-Serverstatus ist nicht verfügbar.".to_string())?;
        if let Some(process) = active.as_mut() {
            let running = process.child.try_wait().map_err(|e| format!("NeMo-Serverstatus konnte nicht geprüft werden: {e}"))?.is_none();
            let has_diarizer = process.diarization;
            if running && (!diarization || has_diarizer) {
                return Ok(format!("ws://127.0.0.1:{}/v1/audio/transcriptions/realtime", process.port));
            }
            if running {
                let mut old = active.take().ok_or("Aktiver NeMo-Server fehlt")?;
                old.child.kill().map_err(|e| format!("NeMo-Server konnte nicht für die Sprechererkennung neu gestartet werden: {e}"))?;
                old.child.wait().map_err(|e| format!("NeMo-Server konnte nicht für die Sprechererkennung beendet werden: {e}"))?;
            } else {
                *active = None;
            }
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("Lokaler NeMo-Port konnte nicht geöffnet werden: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    drop(listener);
    let log_path = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("nemotron-server.log");
    if let Some(parent) = log_path.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    let log = File::create(&log_path).map_err(|e| format!("NeMo-Logdatei konnte nicht erstellt werden: {e}"))?;
    let stdout = log.try_clone().map_err(|e| e.to_string())?;
    let port_arg = port.to_string();
    let child = tauri::async_runtime::spawn_blocking(move || {
        let mut command = Command::new(&cli);
        command.args(["serve", "--asr-model", "nemotron-3.5"]);
        if diarization { command.args(["--diar-model", "nemotron-3-diarization"]); }
        command.args(["--host", "127.0.0.1", "--port", &port_arg, "--no-ui"])
            .current_dir(cli.parent().unwrap_or_else(|| Path::new(".")))
            .stdin(Stdio::null()).stdout(Stdio::from(stdout)).stderr(Stdio::from(log));
        #[cfg(windows)]
        { use std::os::windows::process::CommandExt; command.creation_flags(CREATE_NO_WINDOW); }
        let mut child = command.spawn().map_err(|e| format!("NeMo-Speech.cpp konnte nicht gestartet werden: {e}"))?;
        let address = format!("127.0.0.1:{port}").parse::<SocketAddr>().map_err(|e| e.to_string())?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(180);
        loop {
            if let Some(status) = child.try_wait().map_err(|e| format!("NeMo-Serverstatus konnte nicht geprüft werden: {e}"))? {
                let details = fs::read_to_string(&log_path).unwrap_or_default();
                let tail = details.chars().rev().take(2500).collect::<String>().chars().rev().collect::<String>();
                let reason = if tail.trim().is_empty() { "Keine Runtime-Details verfügbar.".into() } else { tail };
                return Err(format!("NeMo-Speech.cpp konnte den Nemotron-Server nicht starten ({status}). {reason}"));
            }
            if TcpStream::connect_timeout(&address, std::time::Duration::from_millis(300)).is_ok() {
                return Ok(child);
            }
            if std::time::Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                let details = fs::read_to_string(&log_path).unwrap_or_default();
                let tail = details.chars().rev().take(2500).collect::<String>().chars().rev().collect::<String>();
                return Err(format!("Nemotron wurde innerhalb von 3 Minuten nicht bereit. {}", tail.trim()));
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    }).await.map_err(|e| e.to_string())??;
    let mut active = server.0.lock().map_err(|_| "NeMo-Serverstatus ist nicht verfügbar.".to_string())?;
    *active = Some(NemoProcess { child, port, diarization });
    Ok(format!("ws://127.0.0.1:{port}/v1/audio/transcriptions/realtime"))
}

#[tauri::command]
pub async fn nemo_live_stop(server: State<'_, NemoServer>) -> Result<(), String> {
    stop_nemo_server(&server)
}

pub fn stop_nemo_server(server: &NemoServer) -> Result<(), String> {
    let Some(mut process) = server.0.lock().map_err(|_| "NeMo-Serverstatus ist nicht verfügbar.".to_string())?.take() else {
        return Ok(());
    };
    if process.child.try_wait().map_err(|e| format!("NeMo-Serverstatus konnte nicht geprüft werden: {e}"))?.is_none() {
        process.child.kill().map_err(|e| format!("NeMo-Server konnte nicht beendet werden: {e}"))?;
        process.child.wait().map_err(|e| format!("NeMo-Server konnte nicht beendet werden: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn nemo_install(app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        let script = r#"Set-ExecutionPolicy -Scope Process Bypass -Force; iex "& {$(irm https://raw.githubusercontent.com/NVIDIA/NeMo-Speech.cpp/main/scripts/install.ps1)} -BinaryOnly""#;
        let status = tauri::async_runtime::spawn_blocking(move || {
            let mut cmd = Command::new("powershell");
            cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script]);
            #[cfg(windows)]
            { use std::os::windows::process::CommandExt; cmd.creation_flags(CREATE_NO_WINDOW); }
            cmd.status()
        }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
        if !status.success() { return Err("NeMo-Speech.cpp konnte nicht installiert werden.".into()); }
        emit_models_changed(&app)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("Der NVIDIA-Runtime-Installer ist derzeit nur für Windows verfügbar.".into())
    }
}

/// Kurzes Live-Segment mit dem aktuell bestehenden Whisper-Small-Modell transkribieren.
/// Diese Methode ist abschnittsbasiert und wird bewusst nicht als natives Streaming beworben.
#[tauri::command]
pub async fn transcribe_live_chunk(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let (cli, model) = (cli_path(&app), whisper_model_file(&app, "whisper-small")?);
    if !cli.is_file() || !whisper_model_is_installed(&app, "whisper-small")? { return Err("Whisper Small ist nicht eingerichtet.".into()); }
    let lang = live_language(request.headers().get("x-lang").and_then(|v| v.to_str().ok()));
    let tauri::ipc::InvokeBody::Raw(pcm) = request.body() else { return Err("Tonsegment fehlt".into()) };
    if pcm.len() < 32_000 { return Ok(String::new()); }
    let tmp = std::env::temp_dir().join(format!("quickrec-live-{}", std::process::id()));
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let wav = tmp.join("chunk.wav");
    let base = tmp.join("chunk");
    write_wav(&wav, pcm)?;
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

#[cfg(test)]
mod tests {
    use super::live_language;

    #[test]
    fn live_language_is_read_from_the_raw_request_header() {
        assert_eq!(live_language(Some("de")), "de");
        assert_eq!(live_language(Some("en")), "en");
        assert_eq!(live_language(Some("fr")), "fr");
        assert_eq!(live_language(Some("es")), "es");
        assert_eq!(live_language(Some("it")), "it");
        assert_eq!(live_language(None), "auto");
        assert_eq!(live_language(Some("unsupported")), "auto");
    }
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
