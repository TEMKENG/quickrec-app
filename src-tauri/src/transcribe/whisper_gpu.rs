/* ---------- Whisper auf der NVIDIA-Grafikkarte, ohne eigenen Download ---------- */
// whisper.cpp wird nur mit CPU-Bibliotheken geladen. Die CUDA-Laufzeit der Transkript-KI (llama.cpp) nutzt dieselbe
// ggml-Schnittstelle; beide zusammen ergeben ein Whisper mit Grafikkarte. Geprüft ist genau das Paar unten, erkennbar
// an den Dateigrößen. Jede andere Fassung und jeder Fehler führen zurück auf den Prozessor.
const GPU_PAIR: &str = "bin-gpu-b5907-b12973";
const GPU_WHISPER_DLL_SIZE: u64 = 1_315_840;
const GPU_CUDA_DLL_SIZE: u64 = 809_283_584;

fn is_ggml_runtime(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.ends_with(".dll") && (["ggml", "cublas", "cudart"].iter().any(|p| name.starts_with(p)) || name == "libomp.dll") && !name.starts_with("ggml-rpc")
}

/// Ordner mit dem kombinierten Whisper anlegen → Pfad zu `whisper-cli.exe`, `None` ohne geprüftes Paar.
/// Harte Links statt Kopien: Die CUDA-Dateien belegen sonst noch einmal 1,4 GB. Ein Update der Laufzeit kann dadurch
/// auch diesen Ordner ändern, deshalb wird das Paar jedes Mal geprüft.
fn prepare_whisper_gpu(whisper: &Path, cuda: &Path) -> Option<PathBuf> {
    let target = whisper.join(GPU_PAIR);
    let cli = target.join("whisper-cli.exe");
    let bin = whisper.join("bin");
    if !sherpa_file_ok(&bin.join("whisper.dll"), GPU_WHISPER_DLL_SIZE) || !sherpa_file_ok(&cuda.join("ggml-cuda.dll"), GPU_CUDA_DLL_SIZE) { return None; }
    if cli.is_file() { return Some(cli); }
    let part = whisper.join(format!("{GPU_PAIR}.part"));
    let build = || -> std::io::Result<()> {
        let _ = fs::remove_dir_all(&part);
        fs::create_dir_all(&part)?;
        for entry in fs::read_dir(cuda)?.flatten() {
            if is_ggml_runtime(&entry.file_name().to_string_lossy()) { fs::hard_link(entry.path(), part.join(entry.file_name()))?; }
        }
        for name in ["whisper.dll", "whisper-cli.exe"] { fs::hard_link(bin.join(name), part.join(name))?; }
        fs::rename(&part, &target)
    };
    match build() {
        Ok(()) => Some(cli),
        Err(error) => {
            eprintln!("Whisper für die Grafikkarte nicht vorbereitet: {error}");
            let _ = fs::remove_dir_all(&part);
            None
        }
    }
}

fn whisper_gpu_cli(app: &AppHandle) -> Option<PathBuf> {
    prepare_whisper_gpu(&whisper_dir(app), &crate::transcript_ai::cuda_runtime(app)?)
}
