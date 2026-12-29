/* ---------- transcribe.cpp mit Cohere Transcribe 2 (GGUF; Batch und abschnittsweise im Meeting) ---------- */
// Offizielle, fest angepinnte Downloads; Größe und SHA-256 stammen aus den GitHub-/Hugging-Face-Metadaten.
// Die Vulkan-Laufzeit nutzt jede Grafikkarte und rechnet ohne Treiber auf dem Prozessor.
const COHERE_RUNTIME_URL: &str = "https://github.com/handy-computer/transcribe.cpp/releases/download/v0.6.0/transcribe-native-0.6.0-windows-x86_64-cpu-vulkan.tar.gz";
const COHERE_RUNTIME_SHA256: &str = "d30604227513b5b6545544940806379b5d4e2349efd47265d4db6611cdab453f";
pub(crate) const COHERE_NANO_ID: &str = "cohere-transcribe-2-nano";
const COHERE_LARGE_ID: &str = "cohere-transcribe-2";

fn cohere_spec(id: &str) -> Option<WhisperModelSpec> {
    match id {
        COHERE_NANO_ID => Some(WhisperModelSpec {
            file: "cohere-transcribe-2.0-nano-Q8_0.gguf",
            url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q8_0.gguf",
            sha256: "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89", size: 527_797_280,
        }),
        COHERE_LARGE_ID => Some(WhisperModelSpec {
            file: "cohere-transcribe-2.0-Q6_K.gguf",
            url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/cohere-transcribe-2.0-Q6_K.gguf",
            sha256: "917dce43b6fa76512bb33d1beb80b67e626e578b0fb7791639bf3de2ffb08f09", size: 1_838_045_568,
        }),
        _ => None,
    }
}

fn cohere_dir(app: &AppHandle) -> PathBuf { app.path().app_local_data_dir().expect("AppData").join("cohere") }
fn cohere_runtime(app: &AppHandle) -> PathBuf { cohere_dir(app).join("runtime-0.6.0") }
fn cohere_runtime_ready(app: &AppHandle) -> bool { cohere_runtime(app).join("transcribe.dll").is_file() }
fn cohere_model_installed(app: &AppHandle, id: &str) -> bool {
    cohere_spec(id).is_some_and(|spec| sherpa_file_ok(&cohere_dir(app).join(spec.file), spec.size))
}

pub(crate) fn cohere_nano_ready(app: &AppHandle) -> bool { cohere_runtime_ready(app) && cohere_model_installed(app, COHERE_NANO_ID) }

async fn install_cohere(app: &AppHandle, id: &str) -> Result<(), String> {
    let spec = cohere_spec(id).ok_or_else(|| format!("Unbekanntes Modell: {id}"))?;
    let dir = cohere_dir(app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if !cohere_runtime_ready(app) {
        let archive = dir.join("runtime.tar.gz");
        download(app, COHERE_RUNTIME_URL, COHERE_RUNTIME_SHA256, &archive, "programm").await?;
        let (dir, runtime) = (dir.clone(), cohere_runtime(app));
        tauri::async_runtime::spawn_blocking(move || unpack_cohere_runtime(&dir, &runtime)).await.map_err(|e| e.to_string())??;
    }
    let dest = dir.join(spec.file);
    if !cohere_model_installed(app, id) {
        if dest.exists() { fs::remove_file(&dest).map_err(|e| format!("Ungültige Modell-Datei konnte nicht ersetzt werden: {e}"))?; }
        download(app, spec.url, spec.sha256, &dest, "modell").await?;
    }
    Ok(())
}

/// Erst vollständig entpacken, dann umbenennen: Der Zielordner bedeutet „vollständig installiert“.
fn unpack_cohere_runtime(dir: &Path, runtime: &Path) -> Result<(), String> {
    let extract = dir.join("extract");
    let _ = fs::remove_dir_all(&extract);
    fs::create_dir_all(&extract).map_err(|e| e.to_string())?;
    let mut cmd = crate::hidden_command(windows_tar());
    cmd.args(["-xzf", "runtime.tar.gz", "-C", "extract"]).current_dir(dir);
    let status = cmd.status().map_err(|e| format!("transcribe.cpp konnte nicht entpackt werden: {e}"))?;
    if !status.success() { return Err("transcribe.cpp konnte nicht entpackt werden.".into()); }
    let root = fs::read_dir(&extract).map_err(|e| e.to_string())?.flatten()
        .map(|entry| entry.path()).find(|path| path.join("transcribe.dll").is_file())
        .ok_or("transcribe.dll nicht im Download gefunden")?;
    let _ = fs::remove_dir_all(runtime);
    fs::rename(root, runtime).map_err(|e| e.to_string())?;
    let _ = fs::remove_dir_all(&extract);
    let _ = fs::remove_file(dir.join("runtime.tar.gz"));
    Ok(())
}

/// Wörter zu Beiträgen (Start, Ende, Text) zusammenfassen: neuer Beitrag nach Satzende, Pause oder zu viel Text.
fn cues_from_words(words: &[(u64, u64, String)]) -> Vec<(u64, u64, String)> {
    const MAX_CHARS: usize = 120;
    const PAUSE_MS: u64 = 1_000;
    let ends_sentence = |w: &str| {
        let w = w.trim_end_matches(['"', '“', '”', '«', '»', ')']);
        // „3.“ ist meist eine Ordnungszahl, „z.“ eine Abkürzung.
        w.ends_with(['!', '?', '…']) || w.strip_suffix('.').is_some_and(|w| w.chars().count() > 1 && !w.ends_with(|c: char| c.is_ascii_digit()))
    };
    let mut out: Vec<(u64, u64, String)> = Vec::new();
    let mut open = false;
    for (start, end, word) in words {
        match out.last_mut() {
            Some(cue) if open && *start < cue.1 + PAUSE_MS && cue.2.chars().count() + word.chars().count() < MAX_CHARS => {
                cue.1 = cue.1.max(*end);
                cue.2.push(' ');
                cue.2.push_str(word);
            }
            _ => out.push((*start, *end, word.clone())),
        }
        open = !ends_sentence(word);
    }
    out
}

fn cues_to_result(cues: &[(u64, u64, String)]) -> (String, String) {
    let text = cues.iter().map(|c| c.2.as_str()).collect::<Vec<_>>().join("\n");
    let srt = cues.iter().enumerate()
        .map(|(i, (start, end, text))| format!("{}\n{} --> {}\n{}\n\n", i + 1, srt_time(*start as f64 / 1000.0), srt_time(*end as f64 / 1000.0), text))
        .collect();
    (text, srt)
}

/// Kurzer Meeting-Abschnitt mit einem Cohere-Modell. Bewusst auf dem Prozessor: Bei wenigen Sekunden Ton kostet der Start der
/// Grafikkarte mehr, als sie spart. Ohne `Job` und Fortschritt, damit eine parallele Dateitranskription unberührt bleibt.
async fn cohere_live_text(app: &AppHandle, model_id: &str, wav: &Path, lang: &str, with_words: bool) -> Result<String, String> {
    let spec = cohere_spec(model_id).ok_or_else(|| format!("Unbekanntes Modell: {model_id}"))?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut cmd = crate::hidden_command(exe);
    cmd.arg(crate::asr_worker::FLAG).arg(cohere_runtime(app)).arg(cohere_dir(app).join(spec.file)).arg(wav).args([lang, "cpu"])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let output = tauri::async_runtime::spawn_blocking(move || cmd.output()).await.map_err(|e| e.to_string())?
        .map_err(|e| format!("transcribe.cpp konnte nicht gestartet werden: {e}"))?;
    if !output.status.success() {
        eprintln!("transcribe.cpp (live): {}", String::from_utf8_lossy(&output.stderr));
        return Err("Live-Segment konnte nicht erkannt werden.".into());
    }
    let output = String::from_utf8_lossy(&output.stdout);
    if with_words { serde_json::to_string(&live_words(&output)).map_err(|e| e.to_string()) } else { Ok(live_text(&output)) }
}

/// Wörter mit Zeiten ab Beginn des Abschnitts. Ohne Wortzeiten gilt für jedes Wort der ganze Abschnitt.
fn live_words(output: &str) -> Vec<(u64, u64, String)> {
    output.lines().filter_map(|line| serde_json::from_str::<crate::asr_worker::Piece>(line).ok())
        .flat_map(|piece| {
            if !piece.words.is_empty() { return piece.words; }
            piece.text.split_whitespace().map(|word| (piece.start, piece.end, word.to_string())).collect()
        }).collect()
}

fn live_text(output: &str) -> String {
    output.lines().filter_map(|line| serde_json::from_str::<crate::asr_worker::Piece>(line).ok())
        .map(|piece| piece.text.trim().to_string()).filter(|text| !text.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Zuerst mit Grafikkarte; scheitert das (Treiber, zu wenig Speicher), noch einmal nur auf dem Prozessor.
async fn run_cohere(app: &AppHandle, job: &Job, model_id: &str, lang: &str, pcm: &[u8], progress_path: &str) -> Result<(String, String), String> {
    let spec = cohere_spec(model_id).ok_or_else(|| format!("Unbekanntes Modell: {model_id}"))?;
    let tmp = std::env::temp_dir().join(format!("quickrec-cohere-{}", std::process::id()));
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let wav = tmp.join("audio.wav");
    let lang = live_language(Some(lang));
    let mut result = write_wav(&wav, pcm).map(|_| Default::default());
    if result.is_ok() {
        for backend in ["auto", "cpu"] {
            result = run_cohere_once(app, job, &cohere_dir(app).join(spec.file), &wav, &lang, backend, pcm.len(), progress_path).await;
            match &result { Err(error) if error != "abgebrochen" => eprintln!("transcribe.cpp ({backend}): {error}"), _ => break }
        }
    }
    let _ = fs::remove_dir_all(&tmp);
    result
}

#[allow(clippy::too_many_arguments)]
async fn run_cohere_once(app: &AppHandle, job: &Job, model: &Path, wav: &Path, lang: &str, backend: &str, bytes: usize, progress_path: &str) -> Result<(String, String), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let log_path = wav.with_extension("log");
    let mut cmd = crate::hidden_command(exe);
    cmd.arg(crate::asr_worker::FLAG).arg(cohere_runtime(app)).arg(model).arg(wav).args([lang, backend])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(File::create(&log_path).map_err(|e| e.to_string())?);
    let mut child = cmd.spawn().map_err(|e| format!("transcribe.cpp konnte nicht gestartet werden: {e}"))?;
    *job.0.lock().unwrap() = Some(child.id());
    let stdout = child.stdout.take().unwrap();
    let total_ms = (bytes as u64 / 32).max(1);
    let (app2, path) = (app.clone(), progress_path.to_string());
    let (status, cues) = tauri::async_runtime::spawn_blocking(move || {
        let mut cues = Vec::new();
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Ok(piece) = serde_json::from_str::<crate::asr_worker::Piece>(&line) else { continue };
            let pct = (piece.end * 100 / total_ms).min(99) as u32;
            let _ = app2.emit("transcribe-progress", Progress { path: path.clone(), phase: "text", pct });
            // Ohne Wortzeiten (Ausrichtung gescheitert) bleibt wenigstens der Abschnitt als Ganzes.
            if !piece.words.is_empty() { cues.extend(cues_from_words(&piece.words)); }
            else if !piece.text.is_empty() { cues.push((piece.start, piece.end, piece.text)); }
        }
        (child.wait(), cues)
    }).await.map_err(|e| e.to_string())?;
    if job.0.lock().unwrap().take().is_none() { return Err("abgebrochen".into()); }
    if !status.is_ok_and(|s| s.success()) {
        let log = fs::read(&log_path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        let tail = log.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
        return Err(format!("transcribe.cpp ist fehlgeschlagen: {tail}"));
    }
    Ok(cues_to_result(&cues))
}
