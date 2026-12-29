use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

struct AiModel {
    id: &'static str,
    label: &'static str,
    file: &'static str,
    url: &'static str,
    sha256: &'static str,
    size: u64,
}

/// Gepinnte GGUF-Modelle (beide Apache-2.0, höchstens 2 GB je Datei). Der erste Eintrag ist der Standard,
/// gewählt nach docs/performance/TRANSCRIPT_AI_BENCHMARK.md.
const MODELS: [AiModel; 2] = [
    AiModel {
        id: "qwen2.5-1.5b",
        label: "Qwen 2.5 1.5B · empfohlen",
        file: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
        url: "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/91cad51170dc346986eccefdc2dd33a9da36ead9/qwen2.5-1.5b-instruct-q4_k_m.gguf",
        sha256: "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e",
        size: 1_117_320_736,
    },
    AiModel {
        id: "qwen2.5-0.5b",
        label: "Qwen 2.5 0.5B · klein, ungenauer",
        file: "qwen2.5-0.5b-instruct-q4_k_m.gguf",
        url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf",
        sha256: "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db",
        size: 491_400_032,
    },
];

/// Gespeicherte Auswahl auflösen; fehlend oder unbekannt (alte settings.json) → Standardmodell.
fn model_by_id(id: Option<&str>) -> &'static AiModel {
    MODELS.iter().find(|model| Some(model.id) == id).unwrap_or(&MODELS[0])
}

fn selected_model(app: &AppHandle) -> &'static AiModel {
    model_by_id(app.state::<crate::Cfg>().0.lock().unwrap().transcript_ai_model.as_deref())
}

const CPU_RUNTIME_URL: &str = "https://github.com/ggml-org/llama.cpp/releases/download/b12973/llama-b12973-bin-win-cpu-x64.zip";
const CPU_RUNTIME_SHA256: &str = "617e10f8d9ad0029660fa2507c330e2141f98fb29c8712af6f4e4af7a2b3785f";
const CUDA_RUNTIME_URL: &str = "https://github.com/ggml-org/llama.cpp/releases/download/b12973/llama-b12973-bin-win-cuda-12.4-x64.zip";
const CUDA_RUNTIME_SHA256: &str =
    "a66111df88e53aef4cfb17309be34b5f368b8a072168efbf8764b49a7dff7aa2";
const CUDA_RUNTIME_SIZE: u64 = 375_547_479;
/// CUDA-Laufzeitbibliotheken stecken in einem eigenen Archiv; ohne sie findet llama.cpp die GPU nicht und rechnet still auf der CPU.
const CUDART_URL: &str = "https://github.com/ggml-org/llama.cpp/releases/download/b12973/cudart-llama-bin-win-cuda-12.4-x64.zip";
const CUDART_SHA256: &str = "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6";
const CUDART_SIZE: u64 = 391_443_627;
const CUDART_FILE: &str = "cublas64_12.dll";
const CONTEXT_TOKENS: &str = "32768";
const SERVER_FILE: &str = "llama-server.exe";
const IDLE_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Serialize, Clone)]
struct Progress {
    kind: &'static str,
    done: u64,
    total: u64,
}

#[derive(Serialize)]
pub struct Status {
    model_installed: bool,
    cpu_runtime_installed: bool,
    /// NVIDIA-GPU nutzbar, aber Runtime oder CUDA-Bibliotheken fehlen noch
    gpu_setup_available: bool,
    /// NVIDIA-GPU vorhanden, aber für CUDA nicht nutzbar
    gpu_hint: Option<&'static str>,
    gpu_setup_size: u64,
    model_size: u64,
    selected: &'static str,
    models: Vec<ModelInfo>,
}

#[derive(Serialize)]
pub struct ModelInfo {
    id: &'static str,
    label: &'static str,
    size: u64,
    installed: bool,
}

struct RunningServer {
    child: Child,
    model: &'static str,
    port: u16,
    backend: &'static str,
    last_used: Instant,
}

/// Notizen eines langen Transkripts: (Schlüssel aus Modell und Text, Notizen). Folgefragen brauchen sie nicht neu.
type NotesCache = Arc<Mutex<Option<(String, String)>>>;

#[derive(Clone, Default)]
pub struct Worker(Arc<Mutex<Option<RunningServer>>>, NotesCache, Arc<AtomicUsize>);

/// Zählt laufende Antworten; ein Modellwechsel darf sie nicht abbrechen.
struct Answering(Arc<AtomicUsize>);
impl Answering {
    fn begin(worker: &Worker) -> Self { worker.2.fetch_add(1, Ordering::SeqCst); Self(Arc::clone(&worker.2)) }
}
impl Drop for Answering {
    fn drop(&mut self) { self.0.fetch_sub(1, Ordering::SeqCst); }
}

impl Worker {
    pub fn start_idle_reaper(&self) {
        let process = Arc::clone(&self.0);
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(15));
            let Ok(mut running) = process.lock() else {
                continue;
            };
            let Some(server) = running.as_mut() else {
                continue;
            };
            if server.last_used.elapsed() < IDLE_TIMEOUT {
                continue;
            }
            if server.child.try_wait().ok().flatten().is_none() {
                let _ = server.child.kill();
                let _ = server.child.wait();
            }
            *running = None;
        });
    }

    pub fn stop(&self) -> Result<(), String> {
        let Some(mut server) = self
            .0
            .lock()
            .map_err(|_| "Lokale KI-Runtime ist nicht verfügbar.".to_string())?
            .take()
        else {
            return Ok(());
        };
        if server
            .child
            .try_wait()
            .map_err(|e| format!("KI-Runtime-Status konnte nicht geprüft werden: {e}"))?
            .is_none()
        {
            server
                .child
                .kill()
                .map_err(|e| format!("KI-Runtime konnte nicht beendet werden: {e}"))?;
            server
                .child
                .wait()
                .map_err(|e| format!("KI-Runtime konnte nicht beendet werden: {e}"))?;
        }
        Ok(())
    }
}

fn ai_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|path| path.join("transcript-ai"))
        .map_err(|e| format!("Lokaler KI-Ordner konnte nicht ermittelt werden: {e}"))
}

fn model_path(app: &AppHandle, model: &AiModel) -> Result<PathBuf, String> {
    Ok(ai_dir(app)?.join(model.file))
}

fn model_installed(app: &AppHandle, model: &AiModel) -> Result<bool, String> {
    Ok(model_path(app, model)?.metadata().map(|m| m.is_file() && m.len() == model.size).unwrap_or(false))
}

#[tauri::command]
pub async fn set_transcript_ai_model(app: AppHandle, model: String) -> Result<(), String> {
    if !MODELS.iter().any(|entry| entry.id == model) {
        return Err("Unbekanntes Transkript-KI-Modell.".into());
    }
    crate::store_ai_model(&app, model)?;
    app.emit("models-changed", ()).map_err(|e| format!("Modellauswahl wurde gespeichert, aber nicht an alle Fenster gemeldet: {e}"))
}

fn cpu_server_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(ai_dir(app)?.join("runtime-cpu").join(SERVER_FILE))
}

fn cuda_server_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(ai_dir(app)?.join("runtime-cuda").join(SERVER_FILE))
}

fn cuda_ready(app: &AppHandle) -> Result<bool, String> {
    let server = cuda_server_path(app)?;
    Ok(server.is_file() && server.with_file_name(CUDART_FILE).is_file())
}

#[tauri::command]
pub async fn transcript_ai_status(app: AppHandle) -> Result<Status, String> {
    let selected = selected_model(&app);
    let mut models = Vec::new();
    for model in &MODELS {
        models.push(ModelInfo { id: model.id, label: model.label, size: model.size, installed: model_installed(&app, model)? });
    }
    let gpu = gpu(&app);
    Ok(Status {
        model_installed: model_installed(&app, selected)?,
        cpu_runtime_installed: cpu_server_path(&app)?.is_file(),
        gpu_setup_available: !cuda_ready(&app)? && gpu == Gpu::Usable,
        gpu_hint: (gpu == Gpu::Unusable).then_some(GPU_HINT),
        gpu_setup_size: if cuda_server_path(&app)?.is_file() { CUDART_SIZE } else { CUDART_SIZE + CUDA_RUNTIME_SIZE },
        model_size: selected.size,
        selected: selected.id,
        models,
    })
}

async fn download_verified(
    app: &AppHandle,
    url: &str,
    sha256: &str,
    expected_size: Option<u64>,
    destination: &Path,
    kind: &'static str,
) -> Result<(), String> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("KI-Ordner konnte nicht erstellt werden: {e}"))?;
    }
    let part = destination.with_extension("part");
    let client = reqwest::Client::builder()
        .user_agent("QuickRec")
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("{kind}-Download fehlgeschlagen: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "{kind}-Download fehlgeschlagen: HTTP {}",
            response.status()
        ));
    }
    let total = response.content_length().or(expected_size).unwrap_or(0);
    let mut file = File::create(&part)
        .map_err(|e| format!("Temporäre KI-Datei konnte nicht erstellt werden: {e}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded = 0u64;
    let mut last_reported = 0u64;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("{kind}-Download wurde unterbrochen: {e}"))?;
        file.write_all(&chunk)
            .map_err(|e| format!("{kind}-Download konnte nicht gespeichert werden: {e}"))?;
        hasher.update(&chunk);
        downloaded += chunk.len() as u64;
        if downloaded - last_reported >= 1_000_000 || downloaded == total {
            last_reported = downloaded;
            app.emit(
                "transcript-ai-progress",
                Progress {
                    kind,
                    done: downloaded,
                    total,
                },
            )
            .map_err(|e| format!("KI-Downloadfortschritt konnte nicht gemeldet werden: {e}"))?;
        }
    }
    drop(file);
    let actual_sha256: String = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    if actual_sha256 != sha256 || expected_size.is_some_and(|size| size != downloaded) {
        let _ = fs::remove_file(&part);
        return Err(format!(
            "{kind}-Download wurde wegen ungültiger Größe oder SHA-256-Prüfsumme verworfen."
        ));
    }
    fs::rename(&part, destination)
        .map_err(|e| format!("{kind}-Datei konnte nicht aktiviert werden: {e}"))
}

/// Kleinster NVIDIA-Treiber unter Windows für CUDA 12.x (Release Notes CUDA 12.4.1, „Minor Version Compatibility“).
const MIN_CUDA_DRIVER: (u32, u32) = (528, 33);
const GPU_HINT: &str = "Die NVIDIA-Grafikkarte ist für CUDA nicht nutzbar. Ein aktueller NVIDIA-Treiber kann helfen.";

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Gpu { Missing, Unusable, Usable }

/// Eine installierte Laufzeit wird selbst gefragt; ohne sie entscheidet die Treiberversion über den Download.
pub(crate) fn gpu(app: &AppHandle) -> Gpu {
    static DRIVERS: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    let Some(drivers) = DRIVERS.get_or_init(nvidia_drivers) else { return Gpu::Missing };
    let usable = match cuda_server_path(app) {
        Ok(server) if cuda_ready(app).unwrap_or(false) => finds_cuda_device(&server),
        _ => driver_supports_cuda(drivers),
    };
    if usable { Gpu::Usable } else { Gpu::Unusable }
}

/// Ordner der CUDA-Laufzeit, falls die NVIDIA-Karte nutzbar und alle Bibliotheken vorhanden sind.
pub(crate) fn cuda_runtime(app: &AppHandle) -> Option<PathBuf> {
    (cuda_ready(app).ok()? && gpu(app) == Gpu::Usable).then(|| ai_dir(app).ok().map(|dir| dir.join("runtime-cuda")))?
}

/// Treiberversionen aller NVIDIA-Karten, `None` ohne NVIDIA.
fn nvidia_drivers() -> Option<String> {
    let output = crate::hidden_command("nvidia-smi")
        .args(["--query-gpu=driver_version", "--format=csv,noheader"])
        .stderr(Stdio::null())
        .output()
        .ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

fn driver_supports_cuda(drivers: &str) -> bool {
    drivers.lines().any(|line| {
        let mut parts = line.trim().split('.').map(|part| part.parse::<u32>().ok());
        matches!((parts.next().flatten(), parts.next().flatten()), (Some(major), Some(minor)) if (major, minor) >= MIN_CUDA_DRIVER)
    })
}

static PROBE: Mutex<Option<bool>> = Mutex::new(None);

/// Ohne nutzbares CUDA-Gerät startet llama-server trotzdem und rechnet still auf dem Prozessor.
/// Das Ergebnis gilt bis zur nächsten Installation oder zum Programmende.
fn finds_cuda_device(server: &Path) -> bool {
    let mut probe = PROBE.lock().unwrap_or_else(|lock| lock.into_inner());
    if let Some(found) = *probe { return found; }
    let found = crate::hidden_command(server)
        .arg("--list-devices")
        .output()
        .is_ok_and(|output| lists_cuda_device(&String::from_utf8_lossy(&output.stdout)));
    *probe = Some(found);
    found
}

fn lists_cuda_device(output: &str) -> bool {
    output.lines().any(|line| line.trim_start().starts_with("CUDA0:"))
}

fn extract_runtime(archive_path: &Path, destination: &Path, marker: &str) -> Result<(), String> {
    fs::create_dir_all(destination)
        .map_err(|e| format!("llama.cpp-Runtime-Ordner konnte nicht erstellt werden: {e}"))?;
    let file = File::open(archive_path)
        .map_err(|e| format!("llama.cpp-Archiv konnte nicht geöffnet werden: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("llama.cpp-Archiv ist ungültig: {e}"))?;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("llama.cpp-Archiv konnte nicht gelesen werden: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        let filename = entry
            .name()
            .map_err(|e| format!("Runtime-Dateiname konnte nicht gelesen werden: {e}"))?
            .replace('\\', "/")
            .rsplit('/')
            .next()
            .unwrap_or("")
            .to_string();
        let lower = filename.to_ascii_lowercase();
        if !(lower.ends_with(".exe") || lower.ends_with(".dll")) {
            continue;
        }
        let mut bytes = Vec::new();
        entry
            .read_to_end(&mut bytes)
            .map_err(|e| format!("Runtime-Datei {filename} konnte nicht entpackt werden: {e}"))?;
        fs::write(destination.join(&filename), bytes).map_err(|e| {
            format!("Runtime-Datei {filename} konnte nicht gespeichert werden: {e}")
        })?;
    }
    if !destination.join(marker).is_file() {
        return Err(format!("{marker} fehlt im offiziellen Runtime-Archiv."));
    }
    Ok(())
}

async fn install_runtime(
    app: &AppHandle,
    url: &str,
    sha256: &str,
    directory: &Path,
    marker: &str,
    kind: &'static str,
) -> Result<(), String> {
    if directory.join(marker).is_file() {
        return Ok(());
    }
    let archive_path = directory.with_extension("zip");
    download_verified(app, url, sha256, None, &archive_path, kind).await?;
    let result = extract_runtime(&archive_path, directory, marker);
    let _ = fs::remove_file(archive_path);
    result
}

async fn install_cuda(app: &AppHandle) -> Result<(), String> {
    let dir = ai_dir(app)?.join("runtime-cuda");
    install_runtime(app, CUDA_RUNTIME_URL, CUDA_RUNTIME_SHA256, &dir, SERVER_FILE, "runtime-cuda").await?;
    install_runtime(app, CUDART_URL, CUDART_SHA256, &dir, CUDART_FILE, "runtime-cuda").await?;
    // Eine Prüfung während des Entpackens zählt nicht.
    *PROBE.lock().unwrap_or_else(|lock| lock.into_inner()) = None;
    Ok(())
}

/// Nur die NVIDIA-Beschleunigung nachrüsten, etwa bei Installationen ohne CUDA-Bibliotheken.
#[tauri::command]
pub async fn transcript_ai_install_gpu(app: AppHandle, worker: State<'_, Worker>) -> Result<(), String> {
    match gpu(&app) {
        Gpu::Missing => return Err("Es wurde keine NVIDIA-GPU gefunden.".into()),
        Gpu::Unusable => return Err(GPU_HINT.into()),
        Gpu::Usable => install_cuda(&app).await?,
    }
    if gpu(&app) != Gpu::Usable {
        app.emit("models-changed", ()).map_err(|e| e.to_string())?;
        return Err(GPU_HINT.into());
    }
    let worker = worker.inner().clone();
    // Der CPU-Server weicht, damit die nächste Frage auf der GPU läuft.
    if worker.2.load(Ordering::SeqCst) == 0 { tauri::async_runtime::spawn_blocking(move || worker.stop()).await.map_err(|e| e.to_string())??; }
    app.emit("models-changed", ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn transcript_ai_install(app: AppHandle) -> Result<(), String> {
    install_runtime(
        &app,
        CPU_RUNTIME_URL,
        CPU_RUNTIME_SHA256,
        &ai_dir(&app)?.join("runtime-cpu"),
        SERVER_FILE,
        "runtime-cpu",
    )
    .await?;
    let model = selected_model(&app);
    let destination = model_path(&app, model)?;
    if !model_installed(&app, model)? {
        let _ = fs::remove_file(&destination);
        download_verified(
            &app,
            model.url,
            model.sha256,
            Some(model.size),
            &destination,
            "model",
        )
        .await?;
    }
    let mut notice = None;
    if gpu(&app) == Gpu::Usable {
        if let Err(error) = install_cuda(&app).await {
            notice = Some(format!("NVIDIA-Runtime nicht verfügbar; CPU-Fallback bleibt aktiv: {error}"));
        }
    }
    if notice.is_none() && gpu(&app) == Gpu::Unusable { notice = Some(GPU_HINT.to_string()); }
    if let Some(notice) = notice {
        app.emit("transcript-ai-notice", notice).map_err(|e| format!("Runtime-Hinweis konnte nicht gemeldet werden: {e}"))?;
    }
    app.emit("models-changed", ()).map_err(|e| format!("Lokales KI-Modell wurde installiert, Modellstatus konnte aber nicht aktualisiert werden: {e}"))
}

fn tail_log(path: &Path) -> String {
    fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .rev()
        .take(12)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join(" | ")
}

fn server_is_ready(address: &SocketAddr) -> bool {
    let Ok(mut stream) = TcpStream::connect_timeout(address, Duration::from_millis(250)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    if stream.write_all(b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").is_err() {
        return false;
    }
    let mut response = String::new();
    stream.read_to_string(&mut response).is_ok()
        && response.lines().next().is_some_and(|line| line.contains(" 200 "))
}

fn start_server_blocking(
    app: &AppHandle,
    backend: &'static str,
    binary: PathBuf,
    model: PathBuf,
    model_id: &'static str,
) -> Result<RunningServer, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Lokaler KI-Port konnte nicht geöffnet werden: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    drop(listener);
    let log_path = ai_dir(app)?.join(format!("llama-{backend}.log"));
    let log = File::create(&log_path)
        .map_err(|e| format!("KI-Logdatei konnte nicht erstellt werden: {e}"))?;
    let stdout = log.try_clone().map_err(|e| e.to_string())?;
    let mut command = crate::hidden_command(&binary);
    command.args([
        "--model",
        &model.to_string_lossy(),
        "--alias",
        "quickrec-qwen",
        "--ctx-size",
        CONTEXT_TOKENS,
        // Eine Anfrage nach der anderen: ein Platz behält den vorbereiteten Transkript-Anfang für Folgefragen.
        "--parallel",
        "1",
        "--host",
        "127.0.0.1",
        "--port",
        &port.to_string(),
        "--no-webui",
    ]);
    if backend == "cuda" {
        command.args(["--n-gpu-layers", "99"]);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(log));
    let mut child = command
        .spawn()
        .map_err(|e| format!("llama.cpp ({backend}) konnte nicht gestartet werden: {e}"))?;
    let address = format!("127.0.0.1:{port}")
        .parse::<SocketAddr>()
        .map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|e| format!("KI-Runtime-Status konnte nicht geprüft werden: {e}"))?
        {
            return Err(format!(
                "llama.cpp ({backend}) wurde beim Start beendet ({status}). {}",
                tail_log(&log_path)
            ));
        }
        if server_is_ready(&address) {
            return Ok(RunningServer {
                child,
                model: model_id,
                port,
                backend,
                last_used: Instant::now(),
            });
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "llama.cpp ({backend}) wurde nicht rechtzeitig bereit. {}",
                tail_log(&log_path)
            ));
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}

#[derive(Clone, Serialize)]
struct PhaseEvent { text: String, busy: bool }

/// Sichtbarer Zwischenstand, solange noch keine Antwort fließt (Modellstart, lange Transkripte).
fn emit_phase(app: &AppHandle, text: String, busy: bool) {
    let _ = app.emit("transcript-ai-phase", PhaseEvent { text, busy });
}

/// Nach einem Modellwechsel sofort laden, damit nicht erst die nächste Frage darauf wartet.
#[tauri::command]
pub async fn transcript_ai_prepare(app: AppHandle, worker: State<'_, Worker>) -> Result<(), String> {
    if worker.2.load(Ordering::SeqCst) > 0 {
        emit_phase(&app, "Das neue Modell gilt ab der nächsten Frage.".into(), false);
        return Ok(());
    }
    ensure_server(&app, &worker).await.map(|_| ())
}

fn backend_label(backend: &str) -> &'static str { if backend == "cuda" { "NVIDIA-GPU" } else { "CPU" } }

async fn ensure_server(app: &AppHandle, worker: &Worker) -> Result<(u16, &'static str), String> {
    let shared = Arc::clone(&worker.0);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut running = shared.lock().map_err(|_| "Lokale KI-Runtime ist nicht verfügbar.".to_string())?;
        let selected = selected_model(&app);
        if let Some(server) = running.as_mut() {
            let alive = server.child.try_wait().map_err(|e| format!("KI-Runtime-Status konnte nicht geprüft werden: {e}"))?.is_none();
            if alive && server.model == selected.id {
                server.last_used = Instant::now();
                return Ok((server.port, server.backend));
            }
            // Anderes Modell gewählt: den laufenden Server beenden, sonst antwortete weiter das alte.
            let _ = server.child.kill();
            let _ = server.child.wait();
            *running = None;
        }
        let model = model_path(&app, selected)?;
        let cpu = cpu_server_path(&app)?;
        if !model_installed(&app, selected)? || !cpu.is_file() {
            return Err(format!("{} ist noch nicht installiert. Lade es zuerst herunter.", selected.label));
        }
        emit_phase(&app, format!("{} wird gestartet …", selected.label), true);
        let cuda = cuda_server_path(&app)?;
        let gpu = gpu(&app);
        let wants_cuda = gpu == Gpu::Usable && cuda_ready(&app)?;
        if wants_cuda {
            match start_server_blocking(&app, "cuda", cuda, model.clone(), selected.id) {
                Ok(server) => {
                    let result = (server.port, server.backend);
                    emit_phase(&app, format!("{} ist bereit · {}", selected.label, backend_label(server.backend)), false);
                    *running = Some(server);
                    return Ok(result);
                }
                Err(error) => {
                    app.emit("transcript-ai-notice", format!("NVIDIA-Beschleunigung konnte nicht gestartet werden; verwende CPU: {error}"))
                        .map_err(|e| format!("CPU-Fallback konnte nicht gemeldet werden: {e}"))?;
                }
            }
        }
        let server = start_server_blocking(&app, "cpu", cpu, model, selected.id).inspect_err(|error| emit_phase(&app, error.clone(), false))?;
        let hint = if gpu == Gpu::Unusable { format!(" · {GPU_HINT}") } else { String::new() };
        emit_phase(&app, format!("{} ist bereit · {}{hint}", selected.label, backend_label(server.backend)), false);
        let result = (server.port, server.backend);
        *running = Some(server);
        Ok(result)
    }).await.map_err(|e| format!("KI-Runtime konnte nicht vorbereitet werden: {e}"))?
}

#[derive(Deserialize, Serialize, Clone)]
pub struct ChatMessage {
    role: String,
    content: String,
}

#[derive(Clone, Serialize)]
struct TokenEvent<'a> {
    request_id: &'a str,
    token: &'a str,
}

#[derive(Clone, Serialize)]
struct DoneEvent<'a> {
    request_id: &'a str,
    backend: &'a str,
    model: &'a str,
}

#[derive(Clone, Serialize)]
struct ErrorEvent<'a> {
    request_id: &'a str,
    error: &'a str,
}

async fn stream_response(
    app: &AppHandle,
    worker: &Worker,
    request_id: &str,
    messages: Vec<ChatMessage>,
    max_tokens: u32,
    show: bool,
) -> Result<String, String> {
    let model = selected_model(app).label;
    let (port, backend) = ensure_server(app, worker).await?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .json(&json!({
            "model":"quickrec-qwen",
            "messages":messages,
            "temperature":0.2,
            "top_p":0.9,
            "max_tokens":max_tokens,
            "cache_prompt":true,
            "chat_template_kwargs":{"enable_thinking":false},
            "stream":true
        }))
        .send()
        .await
        .map_err(|e| format!("Lokale KI-Anfrage fehlgeschlagen: {e}"))?;
    if !response.status().is_success() {
        let status = response.status();
        let detail = response.text().await.unwrap_or_default();
        return Err(format!(
            "Lokale KI antwortete mit HTTP {status}: {}",
            detail.chars().take(1200).collect::<String>()
        ));
    }
    let mut stream = response.bytes_stream();
    let mut buffered = Vec::<u8>::new();
    let mut answer = String::new();
    while let Some(chunk) = stream.next().await {
        let chunk =
            chunk.map_err(|e| format!("Token-Stream der lokalen KI wurde unterbrochen: {e}"))?;
        buffered.extend_from_slice(&chunk);
        while let Some(newline) = buffered.iter().position(|byte| *byte == b'\n') {
            let line = buffered.drain(..=newline).collect::<Vec<_>>();
            let line = String::from_utf8_lossy(&line);
            let Some(data) = line.trim().strip_prefix("data:") else {
                continue;
            };
            let data = data.trim();
            if data.is_empty() || data == "[DONE]" {
                continue;
            }
            let event: Value = serde_json::from_str(data)
                .map_err(|e| format!("Ungültiges Token-Event der lokalen KI: {e}"))?;
            if let Some(token) = event["choices"][0]["delta"]["content"]
                .as_str()
                .filter(|s| !s.is_empty())
            {
                if show { emit_token(app, request_id, token)?; }
                answer.push_str(token);
            }
            if let Some(reason) = event["error"]["message"].as_str() {
                return Err(format!("Lokale KI meldete einen Fehler: {reason}"));
            }
        }
    }
    if !buffered.is_empty() {
        let line = String::from_utf8_lossy(&buffered);
        if let Some(data) = line
            .trim()
            .strip_prefix("data:")
            .map(str::trim)
            .filter(|data| !data.is_empty() && *data != "[DONE]")
        {
            let event: Value = serde_json::from_str(data)
                .map_err(|e| format!("Ungültiges letztes Token-Event der lokalen KI: {e}"))?;
            if let Some(token) = event["choices"][0]["delta"]["content"]
                .as_str()
                .filter(|s| !s.is_empty())
            {
                if show { emit_token(app, request_id, token)?; }
                answer.push_str(token);
            }
        }
    }
    if let Ok(mut running) = worker.0.lock() {
        if let Some(server) = running.as_mut() {
            server.last_used = Instant::now();
        }
    }
    if !show { return Ok(answer); }
    app.emit(
        "transcript-ai-done",
        DoneEvent {
            request_id,
            backend: backend_label(backend),
            model,
        },
    )
    .map_err(|e| format!("KI-Abschluss konnte nicht an die Oberfläche gesendet werden: {e}"))?;
    Ok(answer)
}

fn emit_token(app: &AppHandle, request_id: &str, token: &str) -> Result<(), String> {
    app.emit("transcript-ai-token", TokenEvent { request_id, token })
        .map_err(|e| format!("KI-Token konnte nicht an die Oberfläche gesendet werden: {e}"))
}

fn emit_error(app: &AppHandle, request_id: &str, error: &str) {
    let _ = app.emit("transcript-ai-error", ErrorEvent { request_id, error });
}

fn validate_request(request_id: &str, transcript: &str) -> Result<(), String> {
    if request_id.is_empty() || request_id.len() > 80 {
        return Err("Ungültige KI-Anfrage-ID.".into());
    }
    if transcript.trim().is_empty() {
        return Err("Das Transkript ist leer.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn ask_transcript_ai(
    app: AppHandle,
    worker: State<'_, Worker>,
    request_id: String,
    transcript: String,
    question: String,
    history: Vec<ChatMessage>,
    action: Option<String>,
) -> Result<(), String> {
    let result: Result<(), String> = async {
        validate_request(&request_id, &transcript)?;
        if question.trim().is_empty() {
            return Err("Gib zuerst eine Frage zum Transkript ein.".into());
        }
        let _answering = Answering::begin(&worker);
        let compact = compact_transcript(&transcript);
        let source = if compact.len() > DIRECT_LIMIT { long_transcript_notes(&app, &worker, &request_id, &compact).await? } else { compact };
        let messages = build_messages(&source, history, action.as_deref(), question.trim());
        stream_response(&app, &worker, &request_id, messages, 1536, true).await.map(|_| ())
    }.await;
    if let Err(error) = &result {
        emit_error(&app, &request_id, error);
    }
    result
}

/// Ab dieser Länge (Bytes, grob 50 Minuten Gespräch) arbeitet die KI mit Notizen je Abschnitt statt mit dem ganzen Text.
const DIRECT_LIMIT: usize = 48_000;
const NOTES_CHUNK: usize = 12_000;

const ASK_RULES: &str = include_str!("prompts/ask.txt");
const QUESTION_RULES: &str = include_str!("prompts/question.txt");
const NOTES_RULES: &str = include_str!("prompts/notes.txt");
const CLEANUP_RULES: &str = include_str!("prompts/cleanup.txt");

/// Schnellaktionen bekommen eine feste Gliederung; freie Fragen einen kurzen Hinweis am Ende, weil kleine Modelle Regeln weit vorn leicht vergessen.
fn action_prompt(action: Option<&str>) -> Option<&'static str> {
    match action? {
        "summary" => Some(include_str!("prompts/summary.txt")),
        "points" => Some(include_str!("prompts/points.txt")),
        "tasks" => Some(include_str!("prompts/tasks.txt")),
        _ => None,
    }
}

/// Regeln und Transkript stehen immer unverändert vorn: So kann llama.cpp diesen Anfang für jede
/// weitere Frage wiederverwenden und muss nur Verlauf und Frage neu lesen.
fn build_messages(source: &str, history: Vec<ChatMessage>, action: Option<&str>, question: &str) -> Vec<ChatMessage> {
    let mut messages = vec![ChatMessage { role: "system".into(), content: format!("{}\n\n<transkript>\n{}\n</transkript>", ASK_RULES.trim(), source.trim()) }];
    // Schnellaktionen werten nur das Transkript aus; frühere Antworten würden sie verfälschen.
    if action_prompt(action).is_none() { messages.extend(recent_history(history)); }
    messages.push(ChatMessage { role: "user".into(), content: match action_prompt(action) {
        Some(prompt) => prompt.trim().into(),
        None => format!("{question}\n\n{}", QUESTION_RULES.trim()),
    } });
    messages
}

/// Millisekunden und Näherungszeichen kosten je Zeile viele Tokens und helfen beim Verstehen nicht.
fn compact_transcript(transcript: &str) -> String {
    transcript.lines().map(|line| {
        let plain = crate::transcribe::strip_clock(line);
        if plain.len() == line.len() { return line.trim_end().to_string(); }
        let clock = line.trim_start_matches('~');
        format!("[{}] {}", &clock[..8], plain.trim_end())
    }).collect::<Vec<_>>().join("\n")
}

async fn long_transcript_notes(app: &AppHandle, worker: &Worker, request_id: &str, transcript: &str) -> Result<String, String> {
    let key: String = Sha256::digest(format!("{}\n{transcript}", selected_model(app).id)).iter().map(|b| format!("{b:02x}")).collect();
    if let Some((_, notes)) = worker.1.lock().map_err(|e| e.to_string())?.as_ref().filter(|(k, _)| *k == key) {
        return Ok(notes.clone());
    }
    let chunks = split_transcript(transcript, NOTES_CHUNK);
    let mut notes = String::new();
    for (index, chunk) in chunks.iter().enumerate() {
        ensure_server(app, worker).await?;
        emit_phase(app, format!("Langes Transkript: Abschnitt {} von {} wird gelesen …", index + 1, chunks.len()), true);
        let messages = vec![
            ChatMessage { role: "system".into(), content: NOTES_RULES.trim().into() },
            ChatMessage { role: "user".into(), content: format!("<abschnitt>\n{}\n</abschnitt>", chunk.trim()) },
        ];
        let part = stream_response(app, worker, request_id, messages, 700, false).await?;
        notes.push_str(&format!("Abschnitt {} von {}:\n{}\n\n", index + 1, chunks.len(), part.trim()));
    }
    emit_phase(app, "Antwort wird lokal erzeugt …".into(), true);
    *worker.1.lock().map_err(|e| e.to_string())? = Some((key, notes.clone()));
    Ok(notes)
}

/// Nur echte Gesprächsbeiträge und davon die letzten zwölf, damit lange Verläufe aktuell bleiben.
fn recent_history(history: Vec<ChatMessage>) -> Vec<ChatMessage> {
    let mut messages: Vec<ChatMessage> = history.into_iter().filter(|message| {
        (message.role == "user" || message.role == "assistant") && !message.content.trim().is_empty()
    }).collect();
    messages.drain(..messages.len().saturating_sub(12));
    messages
}

fn split_transcript(transcript: &str, limit: usize) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    for line in transcript.split_inclusive('\n') {
        if line.len() > limit {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
            }
            let mut part = String::new();
            for character in line.chars() {
                if part.len() + character.len_utf8() > limit {
                    chunks.push(std::mem::take(&mut part));
                }
                part.push(character);
            }
            if !part.is_empty() {
                current = part;
            }
        } else if current.len() + line.len() + 1 > limit && !current.is_empty() {
            chunks.push(std::mem::take(&mut current));
            current.push_str(line);
        } else {
            current.push_str(line);
        }
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

#[tauri::command]
pub async fn cleanup_transcript(
    app: AppHandle,
    worker: State<'_, Worker>,
    request_id: String,
    transcript: String,
) -> Result<(), String> {
    let result: Result<(), String> = async {
        validate_request(&request_id, &transcript)?;
        let _answering = Answering::begin(&worker);
        let chunks = split_transcript(&transcript, 6000);
        for chunk in chunks {
            let messages = vec![
                ChatMessage {
                    role: "system".into(),
                    content: CLEANUP_RULES.trim().into(),
                },
                ChatMessage { role: "user".into(), content: chunk },
            ];
            stream_response(&app, &worker, &request_id, messages, 8192, true).await?;
            emit_token(&app, &request_id, "\n")?;
        }
        Ok(())
    }.await;
    if let Err(error) = &result {
        emit_error(&app, &request_id, error);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::{driver_supports_cuda, lists_cuda_device, build_messages, compact_transcript, model_by_id, recent_history, split_transcript, ChatMessage, MODELS};

    #[test]
    fn old_drivers_and_runtimes_without_a_device_count_as_unusable() {
        assert!(driver_supports_cuda("528.33\n") && driver_supports_cuda("591.66\r\n"));
        assert!(!driver_supports_cuda("528.24\n") && !driver_supports_cuda("472.12\n") && !driver_supports_cuda(""));
        assert!(lists_cuda_device("Available devices:\n  CUDA0: NVIDIA GeForce RTX 4060 Laptop GPU (8187 MiB, 7096 MiB free)\n"));
        assert!(!lists_cuda_device("Available devices:\n  (none)\n"));
    }

    #[test]
    fn unknown_or_missing_model_choice_falls_back_to_the_default() {
        assert_eq!(model_by_id(None).id, MODELS[0].id);
        assert_eq!(model_by_id(Some("weg")).id, MODELS[0].id);
        assert_eq!(model_by_id(Some("qwen2.5-1.5b")).file, "qwen2.5-1.5b-instruct-q4_k_m.gguf");
        assert!(MODELS.iter().all(|m| m.sha256.len() == 64 && m.url.ends_with(m.file) && m.size > 0));
    }

    #[test]
    fn chat_history_keeps_the_latest_messages() {
        let history = (0..20).map(|i| ChatMessage { role: "user".into(), content: i.to_string() }).collect();
        let kept = recent_history(history);
        assert_eq!((kept.len(), kept[0].content.as_str(), kept[11].content.as_str()), (12, "8", "19"));
    }

    #[test]
    fn follow_up_questions_share_the_prompt_prefix() {
        let history = vec![ChatMessage { role: "user".into(), content: "Alt?".into() }, ChatMessage { role: "assistant".into(), content: "Ja.".into() }];
        let first = build_messages("Ich: Hallo", Vec::new(), None, "Wer?");
        let next = build_messages("Ich: Hallo", history.clone(), None, "Wann?");
        let summary = build_messages("Ich: Hallo", history, Some("summary"), "");
        assert_eq!(first[0].content, next[0].content);
        assert_eq!(first[0].content, summary[0].content);
        assert!(next.len() == 4 && next[3].content.starts_with("Wann?\n"));
        assert!(summary.len() == 2 && !summary[1].content.is_empty());
    }

    #[test]
    fn transcript_clock_is_shortened_for_the_model() {
        assert_eq!(compact_transcript("Meeting: T\n\n~12:30:01.123  Ich: Hallo\nweiter"), "Meeting: T\n\n[12:30:01] Ich: Hallo\nweiter");
    }

    #[test]
    fn cleanup_chunks_preserve_all_text_and_respect_limit() {
        let transcript = format!(
            "Sprecher 1: {}\n12:30:01.123  Ich: Ende",
            "Wort ".repeat(1500)
        );
        let chunks = split_transcript(&transcript, 6000);
        assert!(chunks.len() > 1);
        assert!(chunks.iter().all(|chunk| chunk.len() <= 6000));
        assert_eq!(chunks.concat(), transcript);
    }
}
