/* ---------- TinyASR (Telegram, int4, nur Batch, Prozessor) ---------- */
// Bibliothek: vendor/tinyasr, Erkennung im Hilfsprozess (tiny_worker.rs).
// Modelle fest auf einen Commit angepinnt; Prüfsumme gilt für die gepackte Datei, die Größe für die entpackte.
const TINY_ID: &str = "tinyasr";
macro_rules! tiny_url {
    ($file:literal) => {
        concat!("https://raw.githubusercontent.com/dkaraush/tinyasr/caecfc07cc1ebc5cc13337642ae7641c56455a6d/models/", $file, ".gz")
    };
}
/// (Datei, URL, SHA-256 der .gz, Bytes entpackt)
const TINY_FILES: [(&str, &str, &str, u64); 4] = [
    ("silero_vad.onnx", tiny_url!("silero_vad.onnx"), "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13", 2_204_103),
    ("tinylid.bin", tiny_url!("tinylid.bin"), "3c5a84e8ef21c8245f07a9fe1f3ea2c0bf1366b2a2db7ecc26668d491ecf8e79", 4_443_098),
    ("en-es-it-pt.tzf", tiny_url!("en-es-it-pt.tzf"), "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20", 36_923_569),
    ("fr-de.tzf", tiny_url!("fr-de.tzf"), "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226", 37_013_290),
];

fn tiny_dir(app: &AppHandle) -> PathBuf { app.path().app_local_data_dir().expect("AppData").join("tinyasr") }

fn tiny_model_installed(app: &AppHandle) -> bool {
    TINY_FILES.iter().all(|(file, _, _, size)| sherpa_file_ok(&tiny_dir(app).join(file), *size))
}

/// Gepackte Datei vollständig neben dem Ziel entpacken und erst dann umbenennen.
fn gunzip(packed: &Path, dest: &Path) -> Result<(), String> {
    let temp = dest.with_extension("tmp");
    let mut input = flate2::read::GzDecoder::new(File::open(packed).map_err(|e| e.to_string())?);
    let mut output = File::create(&temp).map_err(|e| e.to_string())?;
    std::io::copy(&mut input, &mut output).map_err(|e| format!("Modell-Datei konnte nicht entpackt werden: {e}"))?;
    drop(output);
    fs::rename(&temp, dest).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(packed);
    Ok(())
}

async fn install_tiny(app: &AppHandle) -> Result<(), String> {
    let dir = tiny_dir(app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    for (file, url, sha, size) in TINY_FILES {
        let dest = dir.join(file);
        if sherpa_file_ok(&dest, size) { continue; }
        if dest.exists() { fs::remove_file(&dest).map_err(|e| format!("Ungültige Modell-Datei konnte nicht ersetzt werden: {e}"))?; }
        let packed = dir.join(format!("{file}.gz"));
        download(app, url, sha, &packed, "modell").await?;
        tauri::async_runtime::spawn_blocking(move || gunzip(&packed, &dest)).await.map_err(|e| e.to_string())??;
    }
    Ok(())
}

async fn run_tiny(app: &AppHandle, job: &Job, lang: &str, pcm: &[u8], progress_path: &str) -> Result<(String, String), String> {
    let tmp = std::env::temp_dir().join(format!("quickrec-tiny-{}", std::process::id()));
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let wav = tmp.join("audio.wav");
    write_wav(&wav, pcm)?;
    let mut cmd = crate::hidden_command(std::env::current_exe().map_err(|e| e.to_string())?);
    cmd.arg(crate::tiny_worker::FLAG).arg(tiny_dir(app)).arg(&wav).arg(if lang.is_empty() { "auto" } else { lang });
    let result = run_segmented(app, job, cmd, "TinyASR", &tmp.join("tiny.log"), pcm, progress_path).await;
    let _ = fs::remove_dir_all(&tmp);
    result
}
