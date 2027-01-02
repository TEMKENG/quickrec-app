/* ---------- sherpa-onnx mit NVIDIA Parakeet TDT 0.6B v3 (int8, nur Batch) ---------- */
// Offizielle, fest angepinnte Downloads; Größe und SHA-256 stammen aus den GitHub-/Hugging-Face-Metadaten.
const SHERPA_ID: &str = "sherpa-parakeet-v3";
const SHERPA_RUNTIME_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-no-tts.tar.bz2";
const SHERPA_RUNTIME_SHA256: &str = "156c0bc9d11c2e487988af145b1884e52b407930e4fbe5f0ff16fb65c7a639a8";
const SHERPA_EXE: &str = "sherpa-onnx-vad-with-offline-asr.exe";
macro_rules! parakeet_url {
    ($file:literal) => {
        concat!("https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/47ae16ffe8296c615b38407145d645adf5f9e8c0/", $file)
    };
}
/// (Datei, URL, SHA-256, Bytes)
const SHERPA_FILES: [(&str, &str, &str, u64); 5] = [
    ("silero_vad.onnx", "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx", "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6", 643_854),
    ("tokens.txt", parakeet_url!("tokens.txt"), "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d", 93_939),
    ("decoder.int8.onnx", parakeet_url!("decoder.int8.onnx"), "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5", 11_845_274),
    ("joiner.int8.onnx", parakeet_url!("joiner.int8.onnx"), "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98", 6_355_277),
    ("encoder.int8.onnx", parakeet_url!("encoder.int8.onnx"), "269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8", 653_312_901),
];

fn sherpa_dir(app: &AppHandle) -> PathBuf { app.path().app_local_data_dir().expect("AppData").join("sherpa") }
fn sherpa_cli(app: &AppHandle) -> PathBuf { sherpa_dir(app).join("bin").join(SHERPA_EXE) }

fn sherpa_file_ok(path: &Path, size: u64) -> bool { fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() == size) }

fn sherpa_model_installed(app: &AppHandle) -> bool {
    SHERPA_FILES.iter().all(|(file, _, _, size)| sherpa_file_ok(&sherpa_dir(app).join(file), *size))
}

async fn install_sherpa(app: &AppHandle) -> Result<(), String> {
    let dir = sherpa_dir(app);
    fs::create_dir_all(dir.join("bin")).map_err(|e| e.to_string())?;
    if !sherpa_cli(app).is_file() {
        download(app, SHERPA_RUNTIME_URL, SHERPA_RUNTIME_SHA256, &dir.join("runtime.tar.bz2"), "programm").await?;
        let dir2 = dir.clone();
        tauri::async_runtime::spawn_blocking(move || unpack_sherpa_runtime(&dir2)).await.map_err(|e| e.to_string())??;
    }
    for (file, url, sha, size) in SHERPA_FILES {
        let dest = dir.join(file);
        if sherpa_file_ok(&dest, size) { continue; }
        if dest.exists() { fs::remove_file(&dest).map_err(|e| format!("Ungültige Modell-Datei konnte nicht ersetzt werden: {e}"))?; }
        download(app, url, sha, &dest, "modell").await?;
    }
    Ok(())
}

fn windows_tar() -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32").join("tar.exe")
}

/// `runtime.tar.bz2` mit dem Windows-eigenen tar entpacken; nur das benötigte Programm und seine DLLs behalten.
fn unpack_sherpa_runtime(dir: &Path) -> Result<(), String> {
    let extract = dir.join("extract");
    let _ = fs::remove_dir_all(&extract);
    fs::create_dir_all(&extract).map_err(|e| e.to_string())?;
    let mut cmd = crate::hidden_command(windows_tar());
    cmd.args(["-xjf", "runtime.tar.bz2", "-C", "extract"]).current_dir(dir);
    let status = cmd.status().map_err(|e| format!("sherpa-onnx konnte nicht entpackt werden: {e}"))?;
    if !status.success() { return Err("sherpa-onnx konnte nicht entpackt werden.".into()); }
    let bin = fs::read_dir(&extract).map_err(|e| e.to_string())?.flatten()
        .map(|entry| entry.path().join("bin")).find(|bin| bin.join(SHERPA_EXE).is_file())
        .ok_or_else(|| format!("{SHERPA_EXE} nicht im Download gefunden"))?;
    // Das Programm zuletzt kopieren: seine Existenz bedeutet „vollständig installiert“.
    let mut files: Vec<PathBuf> = fs::read_dir(&bin).map_err(|e| e.to_string())?.flatten().map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("dll"))).collect();
    files.push(bin.join(SHERPA_EXE));
    for file in files {
        let name = file.file_name().ok_or("Ungültiger Dateiname im Download")?;
        fs::copy(&file, dir.join("bin").join(name)).map_err(|e| e.to_string())?;
    }
    let _ = fs::remove_dir_all(&extract);
    let _ = fs::remove_file(dir.join("runtime.tar.bz2"));
    Ok(())
}

/// Ausgabezeile „0.000 -- 3.200: Text“ → (Start, Ende, Text)
fn parse_sherpa_line(line: &str) -> Option<(f64, f64, &str)> {
    let (start, rest) = line.trim().split_once(" -- ")?;
    let (end, text) = rest.split_once(':')?;
    let text = text.trim();
    if text.is_empty() { return None; }
    Some((start.trim().parse().ok()?, end.trim().parse().ok()?, text))
}

fn srt_time(seconds: f64) -> String {
    let ms = (seconds.max(0.0) * 1000.0).round() as u64;
    format!("{:02}:{:02}:{:02},{:03}", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000)
}

/// Lange Dateien zerlegt die Silero-Spracherkennung selbst in Abschnitte; jeder Abschnitt wird eine Zeile.
async fn run_sherpa(app: &AppHandle, job: &Job, pcm: &[u8], progress_path: &str) -> Result<(String, String), String> {
    let (dir, cli) = (sherpa_dir(app), sherpa_cli(app));
    // Nur relative Pfade übergeben: sherpa-onnx verträgt keine Sonderzeichen (z. B. im Benutzernamen).
    let tmp_name = format!("tmp-{}", std::process::id());
    let tmp = dir.join(&tmp_name);
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    write_wav(&tmp.join("audio.wav"), pcm)?;
    let threads = std::thread::available_parallelism().map(|n| n.get().min(8)).unwrap_or(4);
    let mut cmd = crate::hidden_command(&cli);
    cmd.args([
            "--silero-vad-model=silero_vad.onnx", "--silero-vad-max-speech-duration=20",
            "--tokens=tokens.txt", "--encoder=encoder.int8.onnx", "--decoder=decoder.int8.onnx", "--joiner=joiner.int8.onnx",
            "--model-type=nemo_transducer",
        ])
        .arg(format!("--num-threads={threads}")).arg(format!("{tmp_name}/audio.wav"))
        .current_dir(&dir);
    let result = run_segmented(app, job, cmd, "sherpa-onnx", &tmp.join("sherpa.log"), pcm, progress_path).await;
    let _ = fs::remove_dir_all(&tmp);
    result
}

/// Hilfsprogramm starten, das je Sprechabschnitt eine Zeile „Start -- Ende: Text“ ausgibt → (Text, SRT).
/// Meldet Fortschritt, ist abbrechbar und nennt bei einem Fehler das Ende der Fehlerausgabe.
async fn run_segmented(app: &AppHandle, job: &Job, mut cmd: std::process::Command, name: &str, log_path: &Path, pcm: &[u8], progress_path: &str) -> Result<(String, String), String> {
    let log = File::create(log_path).map_err(|e| e.to_string())?;
    cmd.stdout(Stdio::piped()).stderr(Stdio::from(log));
    let mut child = cmd.spawn().map_err(|e| format!("{name} konnte nicht gestartet werden: {e}"))?;
    *job.0.lock().unwrap() = Some(child.id());
    let stdout = child.stdout.take().unwrap();
    let total = (pcm.len() as f64 / 32_000.0).max(1.0);
    let (app2, path) = (app.clone(), progress_path.to_string());
    let (status, segments) = tauri::async_runtime::spawn_blocking(move || {
        let mut segments: Vec<(f64, f64, String)> = Vec::new();
        for bytes in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
            if let Some((start, end, text)) = parse_sherpa_line(&String::from_utf8_lossy(&bytes)) {
                let pct = (end / total * 100.0).clamp(0.0, 99.0) as u32;
                let _ = app2.emit("transcribe-progress", Progress { path: path.clone(), phase: "text", pct });
                segments.push((start, end, text.to_string()));
            }
        }
        (child.wait(), segments)
    }).await.map_err(|e| e.to_string())?;
    let cancelled = job.0.lock().unwrap().take().is_none();
    let log = fs::read(log_path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    if cancelled { return Err("abgebrochen".into()); }
    if !status.is_ok_and(|s| s.success()) {
        let tail: String = log.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
        return Err(format!("{name} ist fehlgeschlagen: {tail}"));
    }
    let text = segments.iter().map(|(_, _, text)| text.as_str()).collect::<Vec<_>>().join("\n");
    let srt = segments.iter().enumerate()
        .map(|(i, (start, end, text))| format!("{}\n{} --> {}\n{}\n\n", i + 1, srt_time(*start), srt_time(*end), text))
        .collect();
    Ok((text, srt))
}
