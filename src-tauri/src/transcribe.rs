//! Lokale Transkription mit whisper.cpp, sherpa-onnx/Parakeet, TinyASR oder transcribe.cpp/Cohere (läuft komplett offline).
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
use std::process::{Child, Stdio};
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

/// Ohne nutzbare Grafikkarte ist Cohere Nano auf dem Prozessor am schnellsten und liefert Wortzeiten.
fn recommend_for_cpu(models: &mut [ModelInfo]) {
    for model in models.iter_mut().filter(|model| model.id == COHERE_NANO_ID) {
        model.status.push_str(" · für diesen PC empfohlen");
    }
}

#[tauri::command]
pub async fn model_catalog(app: AppHandle) -> Result<Vec<ModelInfo>, String> {
    let small = whisper_model_is_installed(&app, "whisper-small")?;
    let large_v3 = whisper_model_is_installed(&app, "whisper-large-v3")?;
    let large_v3_turbo = whisper_model_is_installed(&app, "whisper-large-v3-turbo")?;
    let sherpa = sherpa_cli(&app).is_file() && sherpa_model_installed(&app);
    let tiny = tiny_model_installed(&app);
    let settings_path = app.path().app_config_dir().expect("config").join("settings.json");
    let settings: serde_json::Value = fs::read_to_string(settings_path)
        .ok().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_else(|| serde_json::json!({}));
    let normal = settings["default_transcription_model"].as_str().unwrap_or("whisper-small");
    let meeting = settings["default_meeting_model"].as_str().unwrap_or("whisper-small");
    let mut models = vec![
        ModelInfo { id:"whisper-small", name:"Whisper Small", provider:"OpenAI / whisper.cpp", description:"Bewährtes, schnelles Offline-Modell für normale Aufnahmen.", languages:"Mehrsprachig; DE/EN geprüft", normal:true, streaming:false, execution:"Lokal", license:"MIT / Modellabhängig", hardware:"CPU; optional GPU via unterstützte Runtime", status: if small {"installiert".into()} else {"nicht installiert".into()}, selected_normal:normal=="whisper-small", selected_meeting:meeting=="whisper-small" },
        ModelInfo { id:"whisper-large-v3", name:"Whisper Large V3", provider:"OpenAI / whisper.cpp", description:"Höhere Transkriptionsqualität; Q5_0-Quantisierung (ca. 1,1 GB).", languages:"Mehrsprachig", normal:true, streaming:false, execution:"Lokal", license:"MIT", hardware:"Mehr RAM/VRAM empfohlen", status: if large_v3 {"installiert · Q5_0".into()} else {"nicht installiert · Q5_0".into()}, selected_normal:normal=="whisper-large-v3", selected_meeting:false },
        ModelInfo { id:"whisper-large-v3-turbo", name:"Whisper Large V3 Turbo", provider:"OpenAI / whisper.cpp", description:"Schnellere Large-V3-Variante; Q5_0-Quantisierung (ca. 575 MB).", languages:"Mehrsprachig", normal:true, streaming:false, execution:"Lokal", license:"MIT", hardware:"Mehr RAM/VRAM empfohlen", status: if large_v3_turbo {"installiert · Q5_0".into()} else {"nicht installiert · Q5_0".into()}, selected_normal:normal=="whisper-large-v3-turbo", selected_meeting:false },
        ModelInfo { id:SHERPA_ID, name:"Parakeet TDT 0.6B V3", provider:"NVIDIA / sherpa-onnx", description:"Mehrsprachige Transkription gespeicherter Aufnahmen und Dateien; int8-Modell, einmalig ca. 705 MB. Die Sprache wird automatisch erkannt.", languages:"25 europäische Sprachen", normal:true, streaming:false, execution:"Lokal", license:"CC BY 4.0", hardware:"CPU", status: if sherpa {"installiert · int8".into()} else {"nicht installiert · int8".into()}, selected_normal:normal==SHERPA_ID, selected_meeting:false },
        ModelInfo { id:TINY_ID, name:"TinyASR", provider:"Telegram / tinyasr", description:"Sehr schnell und klein, für gespeicherte Aufnahmen und Dateien; einmalig ca. 70 MB. Bei „Automatisch“ wird die Sprache erkannt.", languages:"Deutsch, Englisch, Französisch, Spanisch, Italienisch, Portugiesisch", normal:true, streaming:false, execution:"Lokal", license:"Apache 2.0", hardware:"CPU", status: if tiny {"installiert · int4".into()} else {"nicht installiert · int4".into()}, selected_normal:normal==TINY_ID, selected_meeting:false },
        ModelInfo { id:COHERE_NANO_ID, name:"Cohere Transcribe 2 Nano", provider:"Cohere / transcribe.cpp", description:"Schnell, mit genauen Wortzeiten. Laut Hersteller auf Deutsch etwa so genau wie Whisper Large V3 Turbo; einmalig ca. 546 MB.", languages:"14 Sprachen, darunter Deutsch, Englisch und Französisch", normal:true, streaming:false, execution:"Lokal", license:"Apache 2.0", hardware:"Grafikkarte über Vulkan, sonst CPU; in Meetings immer CPU", status: if cohere_runtime_ready(&app) && cohere_model_installed(&app, COHERE_NANO_ID) {"installiert".into()} else {"nicht installiert".into()}, selected_normal:normal==COHERE_NANO_ID, selected_meeting:meeting==COHERE_NANO_ID },
        ModelInfo { id:COHERE_LARGE_ID, name:"Cohere Transcribe 2", provider:"Cohere / transcribe.cpp", description:"Bisher nur mit künstlicher Sprache in kurzen Abschnitten getestet. Laut Hersteller deutlich genauer als Whisper; einmalig ca. 1,9 GB.", languages:"14 Sprachen, darunter Deutsch, Englisch und Französisch", normal:true, streaming:false, execution:"Lokal", license:"Apache 2.0", hardware:"Grafikkarte über Vulkan, sonst CPU; in Meetings immer CPU", status: if cohere_runtime_ready(&app) && cohere_model_installed(&app, COHERE_LARGE_ID) {"installiert".into()} else {"nicht installiert".into()}, selected_normal:normal==COHERE_LARGE_ID, selected_meeting:meeting==COHERE_LARGE_ID },
        ModelInfo { id:"nemotron-3.5", name:"Nemotron 3.5 ASR Streaming 0.6B", provider:"NVIDIA / NeMo-Speech.cpp", description:"Native Streaming-ASR mit 160-ms-Audiochunks und niedriger Latency.", languages:"40 Sprachlokale", normal:true, streaming:true, execution:"Lokal", license:"OpenMDW-1.1", hardware:"CPU oder CUDA/Vulkan je Runtime-Build", status:"Runtime nicht geprüft".into(), selected_normal:normal=="nemotron-3.5", selected_meeting:meeting=="nemotron-3.5" },
        ModelInfo { id:"nemotron-3-diarization", name:"Nemotron 3 Diarization", provider:"NVIDIA / NeMo-Speech.cpp", description:"Streaming-Sprechertrennung für bis zu acht Sprecher; benötigt das zusätzliche Diarisierungsmodell.", languages:"Mehrsprachig", normal:false, streaming:false, execution:"Lokal", license:"NVIDIA Open Model License (OpenMDW 1.1)", hardware:"Zusätzlicher Modellcache; GPU empfohlen", status:"Runtime nicht geprüft".into(), selected_normal:false, selected_meeting:false },
    ];
    if crate::transcript_ai::gpu(&app) != crate::transcript_ai::Gpu::Usable { recommend_for_cpu(&mut models); }
    Ok(models)
}

#[tauri::command]
pub async fn whisper_status(app: AppHandle) -> Result<Status, String> {
    Ok(Status { installed: cli_path(&app).is_file() && whisper_model_is_installed(&app, "whisper-small")?, dir: whisper_dir(&app).to_string_lossy().into() })
}

#[tauri::command]
pub async fn whisper_model_status(app: AppHandle, model: String) -> Result<WhisperModelStatus, String> {
    if model == SHERPA_ID {
        return Ok(WhisperModelStatus {
            installed: sherpa_model_installed(&app),
            cli_installed: sherpa_cli(&app).is_file(),
            path: sherpa_dir(&app).to_string_lossy().into(),
            model_id: model,
        });
    }
    if model == TINY_ID {
        return Ok(WhisperModelStatus {
            installed: tiny_model_installed(&app),
            cli_installed: true,
            path: tiny_dir(&app).to_string_lossy().into(),
            model_id: model,
        });
    }
    if cohere_spec(&model).is_some() {
        return Ok(WhisperModelStatus {
            installed: cohere_model_installed(&app, &model),
            cli_installed: cohere_runtime_ready(&app),
            path: cohere_dir(&app).to_string_lossy().into(),
            model_id: model,
        });
    }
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

/// Datei herunterladen, dabei SHA-256 prüfen und Fortschritt melden.
/// Bricht die Verbindung ab, bleibt der geladene Teil liegen und der nächste Versuch setzt dort fort.
async fn download(app: &AppHandle, url: &str, sha: &str, dest: &Path, step: &'static str) -> Result<(), String> {
    download_file(url, sha, dest, step, |done, total| { let _ = app.emit("whisper-setup", SetupProgress { step, done, total }); }).await
}

pub(crate) async fn download_file(url: &str, sha: &str, dest: &Path, step: &str, progress: impl Fn(u64, u64)) -> Result<(), String> {
    let part = dest.with_extension("part");
    let client = reqwest::Client::builder().user_agent("QuickRec").build().map_err(|e| e.to_string())?;
    let known = part.clone();
    let (hasher, mut done) = tauri::async_runtime::spawn_blocking(move || hash_partial(&known)).await.map_err(|e| e.to_string())?;
    let mut hasher = hasher.unwrap_or_default();
    // Vollständig geladen, aber noch nicht umbenannt.
    if done > 0 && hex(hasher.clone()) == sha { return fs::rename(&part, dest).map_err(|e| e.to_string()); }
    let mut request = client.get(url);
    if done > 0 { request = request.header("Range", format!("bytes={done}-")); }
    let resp = request.send().await.map_err(|e| format!("Download fehlgeschlagen: {e}"))?;
    let status = resp.status();
    match resume_action(status.as_u16(), resp.headers().get("content-range").and_then(|v| v.to_str().ok()), done) {
        Resume::Append => {}
        Resume::Restart => (hasher, done) = (Sha256::new(), 0),
        Resume::Discard => {
            let _ = fs::remove_file(&part);
            return Err("Der angefangene Download passte nicht mehr und wurde verworfen. Bitte erneut starten.".into());
        }
        Resume::Fail => return Err(format!("Download fehlgeschlagen: HTTP {status}")),
    }
    let total = resp.content_length().map_or(0, |rest| rest + done);
    let mut f = if done > 0 { fs::OpenOptions::new().append(true).open(&part) } else { File::create(&part) }.map_err(|e| e.to_string())?;
    let mut last = done;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Download unterbrochen, der nächste Versuch setzt hier fort: {e}"))?;
        f.write_all(&chunk).map_err(|e| e.to_string())?;
        hasher.update(&chunk);
        done += chunk.len() as u64;
        if done - last > 1_000_000 || done == total { last = done; progress(done, total); }
    }
    drop(f);
    if hex(hasher) != sha {
        let _ = fs::remove_file(&part);
        return Err(format!("Prüfsumme stimmt nicht ({step}). Download verworfen."));
    }
    fs::rename(&part, dest).map_err(|e| e.to_string())
}

/// Vorhandenen Teil eines Downloads einlesen → (Prüfsumme bis hier, Länge)
fn hash_partial(part: &Path) -> (Option<Sha256>, u64) {
    let Ok(mut file) = File::open(part) else { return (None, 0) };
    let (mut hasher, mut len, mut buffer) = (Sha256::new(), 0u64, vec![0u8; 1 << 20]);
    loop {
        match file.read(&mut buffer) {
            Ok(0) => return (Some(hasher), len),
            Ok(n) => { hasher.update(&buffer[..n]); len += n as u64; }
            Err(_) => return (None, 0),
        }
    }
}

fn hex(hasher: Sha256) -> String { hasher.finalize().iter().map(|b| format!("{b:02x}")).collect() }

#[derive(Debug, PartialEq)]
enum Resume { Append, Restart, Discard, Fail }

/// Wie es nach der Antwort des Servers weitergeht. Vorübergehende Fehler (429, 503 …) lassen den geladenen Teil liegen.
fn resume_action(status: u16, content_range: Option<&str>, offset: u64) -> Resume {
    match status {
        206 if offset > 0 && content_range.is_some_and(|range| range.starts_with(&format!("bytes {offset}-"))) => Resume::Append,
        206 | 416 => Resume::Discard,
        200..=299 => Resume::Restart,
        _ => Resume::Fail,
    }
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
    if model == SHERPA_ID { install_sherpa(&app).await?; }
    else if model == TINY_ID { install_tiny(&app).await?; }
    else if cohere_spec(&model).is_some() { install_cohere(&app, &model).await?; crate::prefer_installed_cohere(&app); }
    else { install_whisper_model(&app, &model).await?; }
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
pub(crate) fn uri_decode(s: &str) -> String {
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

fn engine_ready(app: &AppHandle, model_id: &str) -> Result<bool, String> {
    if model_id == SHERPA_ID { return Ok(sherpa_cli(app).is_file() && sherpa_model_installed(app)); }
    if model_id == TINY_ID { return Ok(tiny_model_installed(app)); }
    if cohere_spec(model_id).is_some() { return Ok(cohere_runtime_ready(app) && cohere_model_installed(app, model_id)); }
    Ok(cli_path(app).is_file() && whisper_model_is_installed(app, model_id)?)
}

/// Kopfdaten eines Transkriptionsaufrufs prüfen → (Modell, Sprache, PCM)
fn asr_request<'a>(app: &AppHandle, request: &'a tauri::ipc::Request<'_>) -> Result<(String, String, &'a [u8]), String> {
    let model_id = header_value(request, "x-model");
    let model_id = if model_id.is_empty() { "whisper-small".to_string() } else { model_id };
    if !engine_ready(app, &model_id)? {
        return Err(format!("{model_id} ist nicht eingerichtet. Installiere das Modell unter Einstellungen → KI-Modelle."));
    }
    let tauri::ipc::InvokeBody::Raw(pcm) = request.body() else { return Err("Tondaten fehlen".into()) };
    if pcm.len() < 16_000 { return Err("Die Aufnahme hat zu wenig Ton für ein Transkript.".into()); }
    Ok((model_id, header_value(request, "x-lang"), pcm))
}

fn header_value(request: &tauri::ipc::Request<'_>, key: &str) -> String {
    request.headers().get(key).and_then(|v| v.to_str().ok()).map(uri_decode).unwrap_or_default()
}

/// PCM mit der gewählten Engine transkribieren → (Text, SRT)
async fn run_engine(app: &AppHandle, job: &Job, model_id: &str, lang: &str, pcm: &[u8], progress_path: &str) -> Result<(String, String), String> {
    let _ = app.emit("transcribe-progress", Progress { path: progress_path.to_string(), phase: "text", pct: 0 });
    if model_id == SHERPA_ID { return run_sherpa(app, job, pcm, progress_path).await; }
    if model_id == TINY_ID { return run_tiny(app, job, lang, pcm, progress_path).await; }
    if cohere_spec(model_id).is_some() { return run_cohere(app, job, model_id, lang, pcm, progress_path).await; }
    // Zuerst mit Grafikkarte; scheitert das (Treiber, zu wenig Speicher), noch einmal auf dem Prozessor.
    let gpu = { let app = app.clone(); tauri::async_runtime::spawn_blocking(move || whisper_gpu_cli(&app)).await.map_err(|e| e.to_string())? };
    if let Some(cli) = gpu {
        match run_whisper(app, job, &cli, model_id, lang, pcm, progress_path).await {
            Err(error) if error != "abgebrochen" => eprintln!("Whisper auf der Grafikkarte: {error}"),
            result => return result,
        }
    }
    run_whisper(app, job, &cli_path(app), model_id, lang, pcm, progress_path).await
}

async fn run_whisper(app: &AppHandle, job: &Job, cli: &Path, model_id: &str, lang: &str, pcm: &[u8], progress_path: &str) -> Result<(String, String), String> {
    let model = whisper_model_file(app, model_id)?;
    // ASCII-sichere Temp-Pfade (whisper-cli mag keine Sonderzeichen in Pfaden)
    let tmp = std::env::temp_dir().join(format!("quickrec-{}", std::process::id()));
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let wav = tmp.join("audio.wav");
    let base = tmp.join("transkript");
    write_wav(&wav, pcm)?;
    let threads = std::thread::available_parallelism().map(|n| n.get().min(8)).unwrap_or(4).to_string();
    let lang = if ["de", "en", "auto", "fr", "es", "it"].contains(&lang) { lang } else { "auto" };
    let mut cmd = crate::hidden_command(cli);
    cmd.args(["-m", &model.to_string_lossy(), "-f", &wav.to_string_lossy(), "-l", &lang, "-t", &threads,
              "-otxt", "-osrt", "-of", &base.to_string_lossy(), "-pp"])
        .current_dir(cli.parent().unwrap())
        .stdout(Stdio::null()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("whisper konnte nicht gestartet werden: {e}"))?;
    *job.0.lock().unwrap() = Some(child.id());
    let stderr = child.stderr.take().unwrap();
    let app2 = app.clone();
    let p2 = progress_path.to_string();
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
    let srt = fs::read_to_string(base.with_extension("srt")).unwrap_or_default();
    let _ = fs::remove_dir_all(&tmp);
    Ok((text, srt))
}

/// Anzeigename einer Engine; unbekannte Kennungen bleiben lesbar stehen.
fn model_label(id: &str) -> &str {
    match id {
        "whisper-small" => "Whisper Small",
        "whisper-large-v3" => "Whisper Large V3",
        "whisper-large-v3-turbo" => "Whisper Large V3 Turbo",
        SHERPA_ID => "Parakeet TDT 0.6B V3",
        TINY_ID => "TinyASR",
        COHERE_NANO_ID => "Cohere Transcribe 2 Nano",
        COHERE_LARGE_ID => "Cohere Transcribe 2",
        "nemotron-3.5" => "Nemotron 3.5 ASR",
        other => other,
    }
}

/// Mit welchem Modell das Transkript entstand, steht als Kennung in `<name>.model`.
/// Lässt sie sich nicht schreiben, verschwindet auch die alte: lieber keine als eine falsche Angabe.
pub fn record_model(entry: &Path, model: Option<&str>) {
    let file = sidecar(entry, "model");
    if !model.is_some_and(|id| fs::write(&file, id).is_ok()) { let _ = fs::remove_file(file); }
}

pub fn recorded_model(entry: &Path) -> Option<String> {
    let id = fs::read_to_string(sidecar(entry, "model")).ok()?;
    let id = id.trim();
    (!id.is_empty() && sidecar(entry, "txt").is_file()).then(|| model_label(id).to_string())
}

/// Kopfzeile eines importierten Transkripts. Reine Meeting-Transkripte haben keine Tonquelle und bleiben gesperrt.
fn import_heading(entry: &Path) -> Result<Option<String>, String> {
    if !entry.extension().is_some_and(|e| e.eq_ignore_ascii_case("txt")) { return Ok(None); }
    let text = fs::read_to_string(entry).map_err(|e| e.to_string())?;
    text.lines().next().filter(|line| line.starts_with("Quelle: ")).map(|line| Some(line.to_string()))
        .ok_or_else(|| "Zu diesem Transkript gibt es keine Tonquelle.".into())
}

/// Transkript für einen Eintrag (neu) erstellen → schreibt <name>.txt, <name>.srt, <name>.words und <name>.model, gibt den Text zurück.
/// Bei einer importierten Datei ist der Eintrag die TXT selbst; ihre Kopfzeile „Quelle: …“ bleibt stehen.
/// Body: 16-kHz-Mono-PCM (i16 LE) vom Fenster · Header: x-path (Video, URI-kodiert), x-lang (de/en/auto …), x-model
#[tauri::command]
pub async fn transcribe(app: AppHandle, job: State<'_, Job>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let (model_id, lang, pcm) = asr_request(&app, &request)?;
    let path = header_value(&request, "x-path");
    let video = PathBuf::from(&path);
    if video.parent() != Some(crate::rec_dir(&app).as_path()) || !video.is_file() { return Err("Eintrag nicht gefunden".into()); }
    let heading = import_heading(&video)?;
    let (text, srt) = run_engine(&app, &job, &model_id, &lang, pcm, &path).await?;
    let text = match heading {
        Some(_) if text.trim().is_empty() => return Err("In der Datei wurde keine Sprache erkannt.".into()),
        Some(heading) => format!("{heading}\n\n{text}"),
        None => text,
    };
    write_result(&video, &text, &srt, &model_id)?;
    write_words(&video, &srt, pcm);
    let _ = app.emit("transcribe-progress", Progress { path, phase: "fertig", pct: 100 });
    Ok(text)
}

/// Beliebige Audio-/Videodatei vom PC: Das Fenster dekodiert den Ton, das Transkript landet als
/// eigenständiger TXT-/SRT-Eintrag im Aufnahmeordner. Die Quelldatei und ihr Ordner bleiben unberührt.
/// Header: x-name (Dateiname der Quelle, URI-kodiert), x-lang, x-model
#[tauri::command]
pub async fn transcribe_import(app: AppHandle, job: State<'_, Job>, request: tauri::ipc::Request<'_>) -> Result<crate::FileInfo, String> {
    let (model_id, lang, pcm) = asr_request(&app, &request)?;
    let name = header_value(&request, "x-name");
    let (text, srt) = run_engine(&app, &job, &model_id, &lang, pcm, &name).await?;
    if text.trim().is_empty() { return Err("In der Datei wurde keine Sprache erkannt.".into()); }
    let saved = save_import(&crate::rec_dir(&app), &name, &text, &srt)?;
    record_model(&saved, Some(&model_id));
    write_words(&saved, &srt, pcm);
    let _ = app.emit("transcribe-progress", Progress { path: name, phase: "fertig", pct: 100 });
    crate::info(&saved)
}

/// Text zuerst: Erst wenn er steht, werden Untertitel und Modellangabe passend dazu ersetzt.
fn write_result(entry: &Path, text: &str, srt: &str, model: &str) -> Result<(), String> {
    replace_file(&sidecar(entry, "txt"), text)?;
    let cues = sidecar(entry, "srt");
    if srt.is_empty() { let _ = fs::remove_file(cues); } else { fs::write(cues, srt).map_err(|e| e.to_string())?; }
    record_model(entry, Some(model));
    Ok(())
}

fn save_import(dir: &Path, name: &str, text: &str, srt: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let stem = Path::new(name).file_stem().and_then(|s| s.to_str()).unwrap_or("Datei");
    let txt = crate::free_name(dir, stem, "txt", None);
    fs::write(&txt, format!("Quelle: {name}\n\n{text}")).map_err(|e| e.to_string())?;
    if !srt.is_empty() { fs::write(sidecar(&txt, "srt"), srt).map_err(|e| e.to_string())?; }
    Ok(txt)
}

/// Ganze Meeting-Aufnahme nach dem Ende noch einmal in einem Zug erkennen → SRT. Schreibt nichts: Das Fenster
/// behält den Live-Text, bis das Ergebnis da ist. Body wie bei `transcribe`.
#[tauri::command]
pub async fn transcribe_meeting(app: AppHandle, job: State<'_, Job>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let (model_id, lang, pcm) = asr_request(&app, &request)?;
    let (_, srt) = run_engine(&app, &job, &model_id, &lang, pcm, "meeting").await?;
    Ok(srt)
}

/// Wortzeiten zu den gespeicherten Untertiteln eines Meeting-Videos berechnen (`<name>.words`).
#[tauri::command]
pub async fn meeting_words(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let entry = PathBuf::from(header_value(&request, "x-path"));
    if entry.parent() != Some(crate::rec_dir(&app).as_path()) || !entry.is_file() { return Err("Eintrag nicht gefunden".into()); }
    let tauri::ipc::InvokeBody::Raw(pcm) = request.body() else { return Err("Tondaten fehlen".into()) };
    let srt = fs::read_to_string(sidecar(&entry, "srt")).map_err(|e| e.to_string())?;
    write_words(&entry, &srt, pcm);
    Ok(())
}

#[tauri::command]
pub async fn transcribe_cancel(job: State<'_, Job>) -> Result<(), String> {
    if let Some(pid) = job.0.lock().unwrap().take() {
        let mut c = crate::hidden_command("taskkill");
        c.args(["/PID", &pid.to_string(), "/F"]);
        let _ = c.status();
    }
    Ok(())
}

include!("transcribe/nemo.rs");
include!("transcribe/sherpa.rs");
include!("transcribe/words.rs");
include!("transcribe/tiny.rs");
include!("transcribe/cohere.rs");
include!("transcribe/whisper_gpu.rs");

/// Kurzes Live-Segment mit Whisper Small (ohne `x-model`) oder einem Cohere-Modell transkribieren.
/// Diese Methode ist abschnittsbasiert und wird bewusst nicht als natives Streaming beworben.
#[tauri::command]
pub async fn transcribe_live_chunk(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let cohere = request.headers().get("x-model").and_then(|v| v.to_str().ok()).filter(|id| cohere_spec(id).is_some());
    let (cli, model) = (cli_path(&app), whisper_model_file(&app, "whisper-small")?);
    if let Some(id) = cohere {
        if !cohere_runtime_ready(&app) || !cohere_model_installed(&app, id) { return Err(format!("{} ist nicht eingerichtet.", model_label(id))); }
    } else if !cli.is_file() || !whisper_model_is_installed(&app, "whisper-small")? {
        return Err("Whisper Small ist nicht eingerichtet.".into());
    }
    let lang = live_language(request.headers().get("x-lang").and_then(|v| v.to_str().ok()));
    let tauri::ipc::InvokeBody::Raw(pcm) = request.body() else { return Err("Tonsegment fehlt".into()) };
    if pcm.len() < 32_000 { return Ok(String::new()); }
    let tmp = std::env::temp_dir().join(format!("quickrec-live-{}", std::process::id()));
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let wav = tmp.join("chunk.wav");
    let base = tmp.join("chunk");
    write_wav(&wav, pcm)?;
    if let Some(id) = cohere {
        let text = cohere_live_text(&app, id, &wav, &lang, request.headers().contains_key("x-words")).await;
        let _ = fs::remove_dir_all(&tmp);
        return text;
    }
    let threads = std::thread::available_parallelism().map(|n| n.get().min(4).to_string()).unwrap_or_else(|_| "2".into());
    let mut cmd = crate::hidden_command(&cli);
    cmd.args(["-m", &model.to_string_lossy(), "-f", &wav.to_string_lossy(), "-l", &lang, "-t", &threads, "-otxt", "-of", &base.to_string_lossy(), "-np"])
        .current_dir(cli.parent().unwrap()).stdout(Stdio::piped()).stderr(Stdio::piped());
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
    use super::{cues_from_words, cues_to_result, cohere_spec, download_file, hash_partial, hex, prepare_whisper_gpu, resume_action, unpack_cohere_runtime, Resume, COHERE_LARGE_ID, COHERE_NANO_ID, COHERE_RUNTIME_SHA256};
    use super::{align_cues, cue_words, import_heading, parse_cues, read_words, write_words, record_model, recorded_model, write_result, timeline, live_language, parse_sherpa_line, retext_srt, save_import, srt_time, write_edited, SHERPA_FILES, SHERPA_RUNTIME_SHA256};
    use std::fs;

    #[test]
    fn sherpa_output_lines_become_timed_segments() {
        assert_eq!(parse_sherpa_line("0.512 -- 3.200: Guten Morgen: los geht's.\r"), Some((0.512, 3.2, "Guten Morgen: los geht's.")));
        assert_eq!(parse_sherpa_line("Elapsed seconds: 1.0 s"), None);
        assert_eq!(parse_sherpa_line("1.000 -- 2.000: "), None);
        assert_eq!(srt_time(3661.0424), "01:01:01,042");
    }

    /// Sprechabschnitte als Ton, dazwischen Stille: (Anfang, Ende) in ms.
    fn speech(total_ms: usize, spoken: &[(usize, usize)]) -> Vec<u8> {
        (0..total_ms * 16).flat_map(|i| {
            let loud = spoken.iter().any(|(a, b)| (a * 16..b * 16).contains(&i));
            ((if loud { 8000.0 } else { 20.0 } * (i as f64 * 0.17).sin()) as i16).to_le_bytes()
        }).collect()
    }

    #[test]
    fn words_follow_the_audible_pauses() {
        let pcm = speech(6000, &[(1000, 2000), (4000, 5000)]);
        let words = align_cues(&pcm, &[(500, 5500, "Hallo zusammen. Weiter geht's.")]).remove(0);
        assert_eq!(words.len(), 4);
        assert!(words[0][0].abs_diff(1000) <= 20 && words[1][1].abs_diff(2000) <= 20, "{words:?}");
        assert!(words[2][0].abs_diff(4000) <= 20 && words[3][1].abs_diff(5000) <= 20, "{words:?}");
        // Grenze mitten im zweiten Sprechabschnitt: beide Beiträge werden gemeinsam verteilt.
        let split = align_cues(&pcm, &[(500, 4300, "Hallo zusammen."), (4300, 5500, "Weiter geht's.")]);
        assert!(split[1][0][0].abs_diff(4000) <= 20, "{split:?}");
        // Ohne Ton, ohne Wörter und mit Zeiten hinter dem Dateiende darf nichts abbrechen.
        assert_eq!(align_cues(&[], &[(0, 1000, "a b")])[0].len(), 2);
        assert_eq!(align_cues(&pcm, &[(9000, 9500, "a"), (9500, 9400, "")]).iter().map(Vec::len).collect::<Vec<_>>(), [1, 0]);
    }

    #[test]
    fn edited_words_keep_the_measured_times_around_them() {
        let dir = std::env::temp_dir().join(format!("quickrec-words-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let video = dir.join("a.mp4");
        let srt = "1\n00:00:00,500 --> 00:00:05,500\nHallo zusammen. Weiter geht's.\n\n";
        write_words(&video, srt, &speech(6000, &[(1000, 2000), (4000, 5000)]));
        let stored = read_words(&video).unwrap();
        let mut cue = parse_cues(srt).remove(0);
        let before = cue_words(&cue, &stored[0]);
        cue.text = "Hallo an alle. Weiter geht's.".into();
        let after = cue_words(&cue, &stored[0]);
        assert_eq!((after.len(), after[0], &after[3..]), (5, before[0], &before[2..]));
        assert!(after[1][0] >= before[0][1] && after[2][1] <= before[2][0]);
        assert!(timeline(srt, Some(stored), "Hallo an alle. Weiter geht's.").measured);
        assert!(!timeline(srt, None, "Hallo").measured);
        cue.text.clear();
        assert!(cue_words(&cue, &[]).is_empty());
        write_words(&video, "", &[]);
        assert!(read_words(&video).is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn imported_files_never_overwrite_existing_entries() {
        let dir = std::env::temp_dir().join(format!("quickrec-import-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("Notiz.txt"), "alt").unwrap();
        let saved = save_import(&dir, "Notiz.opus", "Hallo", "1\n").unwrap();
        assert_eq!(saved.file_name().unwrap(), "Notiz (2).txt");
        assert_eq!(fs::read_to_string(dir.join("Notiz.txt")).unwrap(), "alt");
        assert_eq!(fs::read_to_string(&saved).unwrap(), "Quelle: Notiz.opus\n\nHallo");
        assert!(dir.join("Notiz (2).srt").is_file());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn retranscribing_replaces_text_subtitles_and_model_together() {
        let dir = std::env::temp_dir().join(format!("quickrec-model-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let entry = save_import(&dir, "Notiz.opus", "alt", "1\n").unwrap();
        assert_eq!(recorded_model(&entry), None);
        assert_eq!(import_heading(&entry).unwrap().unwrap(), "Quelle: Notiz.opus");
        assert_eq!(import_heading(&dir.join("Clip.mp4")).unwrap(), None);
        write_result(&entry, "neu", "", "sherpa-parakeet-v3").unwrap();
        assert_eq!(fs::read_to_string(&entry).unwrap(), "neu");
        assert!(!dir.join("Notiz.srt").exists());
        assert_eq!(recorded_model(&entry).unwrap(), "Parakeet TDT 0.6B V3");
        assert!(import_heading(&entry).is_err());
        record_model(&entry, None);
        assert_eq!(recorded_model(&entry), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn edited_text_keeps_subtitle_timing_only_when_lines_still_match() {
        let srt = "1\r\n00:00:00,000 --> 00:00:01,000\r\nIch: alt\r\n\r\n2\r\n00:00:01,000 --> 00:00:02,000\r\nzwei\r\n\r\n";
        let updated = retext_srt(srt, "Meeting: T\n\n12:30:01.123  Ich: neu\n~12:30:02.000  zwei!").unwrap();
        assert_eq!(updated, "1\n00:00:00,000 --> 00:00:01,000\nIch: neu\n\n2\n00:00:01,000 --> 00:00:02,000\nzwei!\n\n");
        assert_eq!(retext_srt(srt, "nur eine Zeile"), None);
        let cues = "1\n00:00:01,500 --> 00:00:04,000\nHallo zusammen.\n\n2\n01:00:05,000 --> 01:00:06,000\nHallo zusammen.\n\n";
        let studio = timeline(cues, None, "Hallo zusammen.\r\nHallo zusammen.");
        assert_eq!((studio.cues[0].start, studio.cues[1].start), (1500, 3_605_000));
        assert_eq!(studio.lines, Some(vec![[0, 0], [1, 1]]));
        let meeting = timeline(cues, None, "Meeting: T\n\n~12:30:01.123  Ich: a\nb\n~12:30:02.000  Ich: c");
        assert_eq!(meeting.lines, Some(vec![[2, 3], [4, 4]]));
        assert_eq!(timeline(cues, None, "nur eine Zeile").lines, None);
        // Whisper-Meetingbeiträge enthalten Zeilenumbrüche innerhalb eines Blocks
        let multi = retext_srt(srt, "Meeting: T\n\n~12:30:01.123  Ich: Hallo.\nWeiter.\n~12:30:02.000  Ich: Ende.").unwrap();
        assert!(multi.contains("Ich: Hallo.\nWeiter.\n\n") && multi.contains("Ich: Ende."));
    }

    #[test]
    fn saving_an_edit_keeps_the_first_original() {
        let dir = std::env::temp_dir().join(format!("quickrec-edit-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let video = dir.join("Clip.mp4");
        assert!(write_edited(&video, "x").is_err());
        fs::write(dir.join("Clip.txt"), "Original").unwrap();
        assert_eq!(write_edited(&video, "Erste Fassung").unwrap(), "none");
        write_edited(&video, "Zweite Fassung").unwrap();
        assert_eq!(fs::read_to_string(dir.join("Clip.txt")).unwrap(), "Zweite Fassung");
        assert_eq!(fs::read_to_string(dir.join("Clip.txt.orig")).unwrap(), "Original");
        assert!(!dir.join("Clip.saving").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sherpa_downloads_are_pinned() {
        assert_eq!(SHERPA_RUNTIME_SHA256.len(), 64);
        for (file, url, sha, size) in SHERPA_FILES {
            assert!(url.starts_with("https://") && url.ends_with(file) && size > 0);
            assert!(sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit()), "{file}");
        }
    }

    #[test]
    fn live_text_joins_the_pieces_of_the_worker() {
        let output = "{\"start\":0,\"end\":4000,\"text\":\" Guten Morgen. \",\"words\":[]}\nLog\n{\"start\":4000,\"end\":5000,\"text\":\"\",\"words\":[]}\n";
        assert_eq!(super::live_text(output), "Guten Morgen.");
        assert_eq!(super::live_text(""), "");
    }

    #[test]
    fn live_words_fall_back_to_the_section_times() {
        let output = "{\"start\":0,\"end\":6000,\"text\":\"Ja.\",\"words\":[[100,400,\"Ja.\"]]}\n{\"start\":6000,\"end\":7000,\"text\":\"Gut so\",\"words\":[]}\n";
        assert_eq!(super::live_words(output), vec![(100, 400, "Ja.".to_string()), (6000, 7000, "Gut".to_string()), (6000, 7000, "so".to_string())]);
    }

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

    fn word(start: u64, end: u64, text: &str) -> (u64, u64, String) { (start, end, text.into()) }

    #[test]
    fn cohere_words_become_sentences_with_exact_times() {
        let words = [word(0, 300, "Am"), word(320, 600, "3."), word(620, 900, "März"), word(910, 1200, "beginnt"), word(1210, 1500, "es."),
            word(1600, 1900, "Danke"), word(4000, 4300, "Weiter"), word(4310, 4600, "geht’s!")];
        let cues = cues_from_words(&words);
        assert_eq!(cues, vec![word(0, 1500, "Am 3. März beginnt es."), word(1600, 1900, "Danke"), word(4000, 4600, "Weiter geht’s!")]);
        let (text, srt) = cues_to_result(&cues);
        assert_eq!(text.lines().count(), 3);
        assert!(srt.starts_with("1\n00:00:00,000 --> 00:00:01,500\nAm 3. März beginnt es.\n\n2\n00:00:01,600"));
        let long: Vec<_> = (0..60).map(|i| word(i * 100, i * 100 + 90, "Wort")).collect();
        assert!(cues_from_words(&long).iter().all(|c| c.2.len() <= 125));
        assert!(cues_from_words(&[]).is_empty());
    }

    #[test]
    fn cohere_artifacts_are_pinned() {
        assert_eq!(COHERE_RUNTIME_SHA256.len(), 64);
        for id in [COHERE_NANO_ID, COHERE_LARGE_ID] {
            let spec = cohere_spec(id).unwrap();
            assert!(spec.sha256.len() == 64 && spec.url.ends_with(spec.file) && !spec.url.contains("/main/"));
            assert!(spec.size <= 2_000_000_000, "höchstens 2 GB je Modell");
        }
        assert!(cohere_spec("whisper-small").is_none());
    }

    #[test]
    fn interrupted_downloads_continue_where_they_stopped() {
        use sha2::{Digest, Sha256};
        let dir = std::env::temp_dir().join(format!("quickrec-resume-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let part = dir.join("modell.part");
        assert_eq!(hash_partial(&part).1, 0);
        std::fs::write(&part, b"Hallo ").unwrap();
        let (hasher, len) = hash_partial(&part);
        let mut hasher = hasher.unwrap();
        hasher.update(b"Welt");
        assert_eq!((len, hasher.finalize()), (6, Sha256::digest(b"Hallo Welt")));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(resume_action(206, Some("bytes 6-9/10"), 6), Resume::Append);
        assert_eq!(resume_action(206, Some("bytes 0-9/10"), 6), Resume::Discard);
        assert_eq!(resume_action(416, None, 6), Resume::Discard);
        assert_eq!(resume_action(200, None, 6), Resume::Restart);
        for status in [403, 429, 500, 503] { assert_eq!(resume_action(status, None, 6), Resume::Fail); }
    }

    /// Lokaler Server: bricht erst mitten in der Datei ab, ist dann überlastet und liefert zuletzt den Rest.
    #[test]
    fn download_survives_a_lost_connection_and_a_busy_server() {
        use std::io::{Read, Write};
        let body: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        let mut sha = sha2::Sha256::default();
        sha2::Digest::update(&mut sha, &body);
        let sha = hex(sha);
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/modell", listener.local_addr().unwrap());
        let data = body.clone();
        let server = std::thread::spawn(move || for round in 0..3 {
            let (mut stream, _) = listener.accept().unwrap();
            let (mut request, mut buffer) = (String::new(), [0u8; 1024]);
            while !request.contains("\r\n\r\n") { let n = stream.read(&mut buffer).unwrap(); request.push_str(&String::from_utf8_lossy(&buffer[..n])); }
            let offset = request.to_ascii_lowercase().split("range: bytes=").nth(1).map_or(0, |r| r.split('-').next().unwrap().parse::<usize>().unwrap());
            match round {
                0 => { write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", data.len()).unwrap(); stream.write_all(&data[..120_000]).unwrap(); }
                1 => write!(stream, "HTTP/1.1 503 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap(),
                _ => {
                    assert!(offset > 0, "der geladene Teil wird fortgesetzt");
                    write!(stream, "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {offset}-{}/{}\r\nConnection: close\r\n\r\n", data.len() - offset, data.len() - 1, data.len()).unwrap();
                    stream.write_all(&data[offset..]).unwrap();
                }
            }
        });
        let dir = std::env::temp_dir().join(format!("quickrec-download-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dest = dir.join("modell.gguf");
        let run = || tauri::async_runtime::block_on(download_file(&url, &sha, &dest, "modell", |_, _| {}));
        assert!(run().unwrap_err().contains("unterbrochen"));
        assert!(run().unwrap_err().contains("503") && dir.join("modell.part").is_file());
        run().unwrap();
        server.join().unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        // Fertig geladen, aber nicht umbenannt: kein weiterer Zugriff aufs Netz.
        std::fs::rename(&dest, dir.join("modell.part")).unwrap();
        run().unwrap();
        assert!(dest.is_file());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn cohere_runtime_archive_unpacks_to_its_final_folder() {
        let dir = std::env::temp_dir().join(format!("quickrec-unpack-{}", std::process::id()));
        let bundle = dir.join("transcribe-native-windows-x86_64-cpu-vulkan");
        std::fs::create_dir_all(bundle.join("licenses")).unwrap();
        for file in ["transcribe.dll", "ggml.dll", "contract.json", "licenses/LICENSE"] { std::fs::write(bundle.join(file), file).unwrap(); }
        let status = crate::hidden_command(super::windows_tar()).args(["-czf", "runtime.tar.gz", "transcribe-native-windows-x86_64-cpu-vulkan"]).current_dir(&dir).status().unwrap();
        assert!(status.success());
        let runtime = dir.join("runtime-0.6.0");
        unpack_cohere_runtime(&dir, &runtime).unwrap();
        assert!(runtime.join("transcribe.dll").is_file() && runtime.join("licenses/LICENSE").is_file());
        assert!(!dir.join("extract").exists() && !dir.join("runtime.tar.gz").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn unknown_runtime_pairs_never_reach_the_gpu_path() {
        let dir = std::env::temp_dir().join(format!("quickrec-gpu-{}", std::process::id()));
        let (whisper, cuda) = (dir.join("whisper"), dir.join("cuda"));
        std::fs::create_dir_all(whisper.join("bin")).unwrap();
        std::fs::create_dir_all(&cuda).unwrap();
        std::fs::write(whisper.join("bin/whisper.dll"), b"x").unwrap();
        std::fs::write(cuda.join("ggml-cuda.dll"), b"x").unwrap();
        assert!(prepare_whisper_gpu(&whisper, &cuda).is_none());
        assert_eq!(std::fs::read_dir(&whisper).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[tauri::command]
pub async fn read_transcript(path: String) -> Result<Option<String>, String> {
    let p = sidecar(Path::new(&path), "txt");
    Ok(if p.exists() { Some(fs::read_to_string(p).map_err(|e| e.to_string())?) } else { None })
}

/// Bearbeitetes Transkript speichern. Beim ersten Mal bleiben Erkennungsergebnis und Untertitel als
/// `.txt.orig`/`.srt.orig` erhalten. Rückgabe zu den Untertiteln: "synced", "kept" oder "none".
#[tauri::command]
pub async fn save_transcript(app: AppHandle, path: String, text: String) -> Result<String, String> {
    let entry = PathBuf::from(path);
    if entry.parent() != Some(crate::rec_dir(&app).as_path()) { return Err("ungültiger Pfad".into()); }
    write_edited(&entry, &text).map(str::to_string)
}

#[tauri::command]
pub async fn transcript_edited(path: String) -> Result<bool, String> {
    Ok(sidecar(Path::new(&path), "txt.orig").is_file())
}

fn write_edited(entry: &Path, text: &str) -> Result<&'static str, String> {
    let txt = sidecar(entry, "txt");
    if !txt.is_file() { return Err("Zu diesem Eintrag gibt es noch kein Transkript.".into()); }
    let srt = sidecar(entry, "srt");
    keep_original(&txt, &sidecar(entry, "txt.orig"))?;
    let state = match fs::read_to_string(&srt) {
        Ok(cues) => match retext_srt(&cues, text) {
            Some(updated) => {
                keep_original(&srt, &sidecar(entry, "srt.orig"))?;
                replace_file(&srt, &updated)?;
                "synced"
            }
            None => "kept",
        },
        Err(_) => "none",
    };
    replace_file(&txt, text)?;
    Ok(state)
}

fn keep_original(file: &Path, copy: &Path) -> Result<(), String> {
    if !copy.exists() { fs::copy(file, copy).map_err(|e| format!("Original konnte nicht gesichert werden: {e}"))?; }
    Ok(())
}

/// Erst vollständig daneben schreiben, dann tauschen: ein Abbruch hinterlässt nie eine halbe Datei.
fn replace_file(file: &Path, content: &str) -> Result<(), String> {
    let tmp = file.with_extension("saving");
    fs::write(&tmp, content).and_then(|_| fs::rename(&tmp, file)).map_err(|e| format!("Transkript konnte nicht gespeichert werden: {e}"))
}

/// Beiträge eines Transkripts: erste und letzte Textzeile (0-basiert) sowie der Text ohne Uhrzeit.
/// Meeting-Beiträge beginnen mit einer Uhrzeit und können mehrzeilig sein; sonst gilt eine Zeile je Beitrag.
fn entries(text: &str) -> Vec<(usize, usize, String)> {
    let body = text.lines().enumerate()
        .filter(|(i, l)| !(*i == 0 && (l.starts_with("Meeting: ") || l.starts_with("Quelle: "))))
        .map(|(i, l)| (i, l.trim()))
        .filter(|(_, l)| !l.is_empty());
    let clocked = body.clone().any(|(_, l)| strip_clock(l) != l);
    let mut out: Vec<(usize, usize, String)> = Vec::new();
    for (i, line) in body {
        let plain = strip_clock(line);
        match out.last_mut() {
            Some(entry) if clocked && plain == line => { entry.1 = i; entry.2.push('\n'); entry.2.push_str(line); }
            _ => out.push((i, i, plain.to_string())),
        }
    }
    out
}

fn cue_blocks(srt: &str) -> Vec<String> {
    srt.replace("\r\n", "\n").split("\n\n").filter(|c| c.contains("-->")).map(|c| c.trim().to_string()).collect()
}

/// Neue Texte in die Untertitel-Blöcke einsetzen; Zeitmarken bleiben. `None`, wenn die Anzahl nicht mehr passt.
fn retext_srt(srt: &str, text: &str) -> Option<String> {
    let (lines, cues) = (entries(text), cue_blocks(srt));
    if cues.len() != lines.len() || cues.is_empty() { return None; }
    Some(cues.iter().zip(lines).map(|(cue, entry)| {
        let head: Vec<&str> = cue.lines().take(2).collect();
        format!("{}\n{}\n\n", head.join("\n"), entry.2)
    }).collect())
}

fn srt_ms(stamp: &str) -> Option<u64> {
    let (clock, ms) = stamp.trim().split_once([',', '.'])?;
    let seconds = clock.split(':').try_fold(0u64, |sum, part| Some(sum * 60 + part.parse::<u64>().ok()?))?;
    Some(seconds * 1000 + ms.parse::<u64>().ok()?)
}

#[derive(Serialize, Debug)]
pub struct Cue { start: u64, end: u64, text: String }

/// `words`: Zeiträume je Wort des Untertiteltexts. `measured` heißt am Ton ausgerichtet, sonst nur nach Wortlänge geschätzt.
#[derive(Serialize, Debug)]
pub struct Timeline { cues: Vec<Cue>, lines: Option<Vec<[usize; 2]>>, words: Vec<Vec<[u64; 2]>>, measured: bool }

fn parse_cues(srt: &str) -> Vec<Cue> {
    cue_blocks(srt).iter().filter_map(|block| {
        let mut rows = block.lines().skip_while(|l| !l.contains("-->"));
        let (start, end) = rows.next()?.split_once("-->")?;
        Some(Cue { start: srt_ms(start)?, end: srt_ms(end)?, text: rows.collect::<Vec<_>>().join("\n") })
    }).collect()
}

/// Zeitmarken zur Wiedergabe. `lines` fehlt, wenn Text und Untertitel nicht mehr eindeutig zusammenpassen.
fn timeline(srt: &str, stored: Option<Vec<Vec<Word>>>, text: &str) -> Timeline {
    let cues = parse_cues(srt);
    let found = entries(text);
    let lines = (found.len() == cues.len()).then(|| found.iter().map(|e| [e.0, e.1]).collect());
    let stored = stored.filter(|words| words.len() == cues.len());
    let words = cues.iter().enumerate().map(|(i, cue)| match &stored {
        Some(stored) => cue_words(cue, &stored[i]),
        None => spread(cue.start, cue.end.max(cue.start), &cue.text.split_whitespace().collect::<Vec<_>>()),
    }).collect();
    Timeline { cues, lines, words, measured: stored.is_some() }
}

#[tauri::command]
pub async fn transcript_timeline(path: String, text: String) -> Result<Option<Timeline>, String> {
    let entry = Path::new(&path);
    let p = sidecar(entry, "srt");
    if !p.exists() { return Ok(None); }
    Ok(Some(timeline(&fs::read_to_string(p).map_err(|e| e.to_string())?, read_words(entry), &text)))
}

/// Meeting-Zeilen beginnen mit "~12:30:01.123  "; diese Uhrzeit gehört nicht in die Untertitel.
pub(crate) fn strip_clock(line: &str) -> &str {
    let rest = line.strip_prefix('~').unwrap_or(line);
    let b = rest.as_bytes();
    let is_clock = b.len() > 12 && b[..12].iter().enumerate().all(|(i, c)| match i {
        2 | 5 => *c == b':', 8 => *c == b'.', _ => c.is_ascii_digit(),
    });
    if is_clock { rest[12..].trim_start() } else { line }
}

#[tauri::command]
pub async fn open_transcript(path: String) -> Result<(), String> {
    let p = sidecar(Path::new(&path), "txt");
    let mut c = crate::hidden_command("cmd");
    c.args(["/C", "start", "", &p.to_string_lossy()]);
    c.spawn().map(|_| ()).map_err(|e| e.to_string())
}
