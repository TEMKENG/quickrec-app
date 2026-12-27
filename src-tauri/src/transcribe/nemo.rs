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
        let mut command = crate::hidden_command(cli);
        command.args(["pull", &alias]).stdout(Stdio::piped()).stderr(Stdio::piped());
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
    // Der Status wird bei jedem Modellwechsel aus mehreren Fenstern abgefragt: Version nur einmal je Installation ermitteln.
    static VERSION: Mutex<Option<(PathBuf, std::time::SystemTime, String)>> = Mutex::new(None);
    let modified = fs::metadata(&path).and_then(|m| m.modified()).ok();
    if let (Some(modified), Ok(cache)) = (modified, VERSION.lock()) {
        if let Some((_, _, detail)) = cache.as_ref().filter(|(p, m, _)| *p == path && *m == modified) {
            return Ok(NemoStatus { installed:true, path:Some(path.to_string_lossy().into()), detail:detail.clone() });
        }
    }
    let command_path = path.clone();
    let output = tauri::async_runtime::spawn_blocking(move || {
        crate::hidden_command(command_path).arg("--version").stdout(Stdio::piped()).stderr(Stdio::piped()).output()
    }).await.map_err(|e| e.to_string())?;
    match output {
        Ok(result) => {
            let detail = String::from_utf8_lossy(if result.status.success() { &result.stdout } else { &result.stderr }).trim().to_string();
            if let (true, Some(modified), Ok(mut cache)) = (result.status.success(), modified, VERSION.lock()) {
                *cache = Some((path.clone(), modified, detail.clone()));
            }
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
        let mut command = crate::hidden_command(&cli);
        command.args(["serve", "--asr-model", "nemotron-3.5"]);
        if diarization { command.args(["--diar-model", "nemotron-3-diarization"]); }
        command.args(["--host", "127.0.0.1", "--port", &port_arg, "--no-ui"])
            .current_dir(cli.parent().unwrap_or_else(|| Path::new(".")))
            .stdin(Stdio::null()).stdout(Stdio::from(stdout)).stderr(Stdio::from(log));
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
            let mut cmd = crate::hidden_command("powershell");
            cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script]);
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
