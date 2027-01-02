// QuickRec – kleine Bildschirm- & Kamera-Aufnahme-App (Tauri v2)
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Wichtig: Alle Befehle sind `async`. Synchrone Tauri-Befehle laufen auf dem UI-Thread; Fensteraktionen
// von dort konnten sich mit dem WebView2-Prozess gegenseitig blockieren ("Keine Rückmeldung").

use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{ipc::InvokeBody, AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewWindow, WindowEvent};

#[derive(Default)]
struct Rec(Mutex<Option<(PathBuf, File)>>);

/// Kamera-Blase: Breite (logische Pixel) und Seitenverhältnis (Breite/Höhe)
struct Bubble(Mutex<(f64, f64)>);

mod asr_worker;
mod tiny_worker;
mod link_download;
mod transcribe;
mod transcript_ai;
mod update;

/// Jeder Hilfsprozess läuft hierüber: ohne CREATE_NO_WINDOW blitzt unter Windows eine Konsole auf.
pub(crate) fn hidden_command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    #[allow(unused_mut)]
    let mut command = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

#[derive(Serialize)]
pub(crate) struct FileInfo { path: String, name: String, ext: String, size: u64, mtime: f64, transcript: bool, model: Option<String> }

/* ---------- Einstellungen: Speicherort (in %APPDATA%\app.quickrec.desktop\settings.json) ---------- */
#[derive(Default, Serialize, serde::Deserialize, Clone)]
struct Settings {
    dir: Option<String>,
    #[serde(default)]
    default_transcription_model: Option<String>,
    #[serde(default)]
    default_meeting_model: Option<String>,
    #[serde(default)]
    language: Option<String>,
    #[serde(default)]
    preferred_compute_backend: Option<String>,
    #[serde(default)]
    model_download_directory: Option<String>,
    #[serde(default)]
    transcript_ai_model: Option<String>,
    /// Cohere Nano wurde schon einmal zum Standard gemacht; danach gilt nur noch die Auswahl des Nutzers.
    #[serde(default)]
    cohere_default_applied: bool,
}
struct Cfg(Mutex<Settings>);

impl Settings {
    /// Das beste Modell wird einmalig Standard, sobald es installiert ist → true, wenn sich etwas geändert hat.
    fn prefer_cohere(&mut self, installed: bool) -> bool {
        if !installed || self.cohere_default_applied { return false; }
        self.default_transcription_model = Some(transcribe::COHERE_NANO_ID.into());
        self.cohere_default_applied = true;
        true
    }
}

/// Nach der Installation und beim Start aufrufen (das Modell kann auch schon vorher da gewesen sein).
pub(crate) fn prefer_installed_cohere(app: &AppHandle) {
    let mut s = app.state::<Cfg>().0.lock().unwrap().clone();
    if !s.prefer_cohere(transcribe::cohere_nano_ready(app)) { return; }
    let f = settings_file(app);
    // Eine unlesbare Datei nicht überschreiben.
    if fs::read_to_string(&f).is_ok_and(|t| serde_json::from_str::<Settings>(&t).is_err()) { return; }
    let _ = fs::create_dir_all(f.parent().unwrap());
    match fs::write(&f, serde_json::to_string_pretty(&s).unwrap()) {
        Ok(()) => *app.state::<Cfg>().0.lock().unwrap() = s,
        Err(error) => eprintln!("Standardmodell konnte nicht gespeichert werden: {error}"),
    }
}

fn settings_file(app: &AppHandle) -> PathBuf { app.path().app_config_dir().expect("config").join("settings.json") }
fn default_dir(app: &AppHandle) -> PathBuf {
    app.path().video_dir().unwrap_or_else(|_| app.path().home_dir().unwrap()).join("QuickRec")
}
fn rec_dir(app: &AppHandle) -> PathBuf {
    if let Ok(d) = std::env::var("QR_DIR") { return PathBuf::from(d); }
    app.state::<Cfg>().0.lock().unwrap().dir.clone().map(PathBuf::from).unwrap_or_else(|| default_dir(app))
}
/// Ordner für die Video-Vorschau im Fenster freigeben (Asset-Protokoll)
fn allow_preview(app: &AppHandle, dir: &Path) { let _ = app.asset_protocol_scope().allow_directory(dir, true); }

/// Lädt die Einstellungen und gibt den Speicherort für die Vorschau frei.
/// Als Plugin, weil Tauri Plugins vor den Fenstern startet, `setup` aber erst danach: Die Oberfläche
/// ruft sofort Befehle auf, die `Cfg` brauchen. Fehlt es dann noch, stürzt die App ab oder bleibt leer.
fn load_settings() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("quickrec-settings").setup(|app, _| {
        let s: Settings = fs::read_to_string(settings_file(app)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        app.manage(Cfg(Mutex::new(s)));
        prefer_installed_cohere(app);
        allow_preview(app, &rec_dir(app));
        link_download::setup(app);
        Ok(())
    }).build()
}

#[derive(Serialize)]
struct DirInfo { path: String, is_default: bool }

#[tauri::command]
async fn get_dir(app: AppHandle) -> Result<DirInfo, String> {
    let d = rec_dir(&app);
    Ok(DirInfo { is_default: d == default_dir(&app), path: d.to_string_lossy().into() })
}

/// Neuen Speicherort setzen (None = zurück auf Standard „Videos\QuickRec")
#[tauri::command]
async fn set_dir(app: AppHandle, path: Option<String>) -> Result<DirInfo, String> {
    let dir = path.as_ref().map(PathBuf::from).unwrap_or_else(|| default_dir(&app));
    fs::create_dir_all(&dir).map_err(|e| format!("Ordner nicht nutzbar: {e}"))?;
    // Schreibtest, damit später keine Aufnahme verloren geht
    let probe = dir.join(".quickrec-schreibtest");
    fs::write(&probe, b"ok").map_err(|_| "In diesen Ordner kann nicht geschrieben werden.".to_string())?;
    let _ = fs::remove_file(probe);
    let mut s = app.state::<Cfg>().0.lock().unwrap().clone();
    s.dir = path.filter(|p| PathBuf::from(p) != default_dir(&app));
    let f = settings_file(&app);
    let _ = fs::create_dir_all(f.parent().unwrap());
    fs::write(&f, serde_json::to_string_pretty(&s).unwrap()).map_err(|e| e.to_string())?;
    *app.state::<Cfg>().0.lock().unwrap() = s;
    allow_preview(&app, &dir);
    get_dir(app).await
}

#[tauri::command]
async fn get_asr_settings(app: AppHandle) -> Result<Settings, String> {
    Ok(app.state::<Cfg>().0.lock().unwrap().clone())
}

#[tauri::command]
async fn set_asr_settings(app: AppHandle, settings: Settings) -> Result<Settings, String> {
    let mut s = app.state::<Cfg>().0.lock().unwrap().clone();
    s.default_transcription_model = settings.default_transcription_model;
    s.default_meeting_model = settings.default_meeting_model;
    s.language = settings.language;
    s.preferred_compute_backend = settings.preferred_compute_backend;
    s.model_download_directory = settings.model_download_directory;
    let f = settings_file(&app);
    let _ = fs::create_dir_all(f.parent().unwrap());
    fs::write(&f, serde_json::to_string_pretty(&s).unwrap()).map_err(|e| e.to_string())?;
    *app.state::<Cfg>().0.lock().unwrap() = s.clone();
    app.emit("asr-settings-changed", ()).map_err(|e| format!("Einstellungen wurden gespeichert, andere Fenster konnten aber nicht aktualisiert werden: {e}"))?;
    Ok(s)
}

pub(crate) fn store_ai_model(app: &AppHandle, model: String) -> Result<(), String> {
    let mut s = app.state::<Cfg>().0.lock().unwrap().clone();
    s.transcript_ai_model = Some(model);
    let f = settings_file(app);
    let _ = fs::create_dir_all(f.parent().unwrap());
    fs::write(&f, serde_json::to_string_pretty(&s).unwrap()).map_err(|e| e.to_string())?;
    *app.state::<Cfg>().0.lock().unwrap() = s;
    Ok(())
}

#[derive(Serialize)]
struct AppInfo { version: String, installed_ms: Option<u64> }

/// Der Installer schreibt `uninstall.exe` bei jeder Installation neu; ihr Änderungsdatum ist der Installationstag.
/// `quickrec.exe` taugt dafür nicht, sie behält den Zeitpunkt des Builds. Ohne Installer (Entwicklung) gibt es keinen.
fn installed_ms(exe: &Path) -> Option<u64> {
    let modified = fs::metadata(exe.with_file_name("uninstall.exe")).ok()?.modified().ok()?;
    Some(modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64)
}

#[tauri::command]
async fn app_info(app: AppHandle) -> Result<AppInfo, String> {
    let installed_ms = std::env::current_exe().ok().and_then(|exe| installed_ms(&exe));
    Ok(AppInfo { version: app.package_info().version.to_string(), installed_ms })
}

#[tauri::command]
async fn open_settings(app: AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("settings").ok_or("Einstellungsfenster wurde nicht gefunden.")?;
    window.show().map_err(|e| format!("Einstellungsfenster konnte nicht geöffnet werden: {e}"))?;
    window.set_focus().map_err(|e| format!("Einstellungsfenster konnte nicht fokussiert werden: {e}"))
}

#[tauri::command]
async fn close_settings(window: WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|e| format!("Einstellungsfenster konnte nicht geschlossen werden: {e}"))
}

#[tauri::command]
async fn save_meeting(app: AppHandle, title: String, started_at: String, txt: String, srt: String, video_path: Option<String>, model: Option<String>) -> Result<FileInfo, String> {
    let dir = rec_dir(&app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if !valid_meeting_stem(&started_at) {
        return Err("Ungültiger Meeting-Zeitstempel. Erwartet wird YYYYMMDD_HHMM_Aufnahme.".into());
    }
    let saved = write_meeting(&dir, &title, &started_at, &txt, &srt, video_path.as_deref().map(Path::new))?;
    transcribe::record_model(Path::new(&saved.path), model.as_deref());
    info(Path::new(&saved.path))
}

/// Mit Meeting-Video liegen TXT/SRT als Sidecars daneben; sonst entsteht ein eigener Transkript-Eintrag.
/// Ein in der Mediathek bearbeitetes Sidecar (.orig vorhanden) wird nie überschrieben.
fn write_meeting(dir: &Path, title: &str, started_at: &str, txt: &str, srt: &str, video: Option<&Path>) -> Result<FileInfo, String> {
    let video = video.filter(|v| {
        v.parent() == Some(dir) && v.is_file()
            && v.extension().and_then(|e| e.to_str()).is_some_and(|e| matches!(e, "mp4" | "webm"))
            && !transcribe::sidecar(v, "txt.orig").exists()
    });
    let txt_path = match video {
        Some(video) => transcribe::sidecar(video, "txt"),
        None => dir.join(format!("{}.txt", free_meeting_stem(dir, started_at))),
    };
    let heading = clean(title);
    fs::write(&txt_path, format!("Meeting: {heading}\n\n{txt}")).map_err(|e| e.to_string())?;
    fs::write(transcribe::sidecar(&txt_path, "srt"), srt).map_err(|e| e.to_string())?;
    // Wortzeiten einer früheren Erkennung passen nicht zu den neuen Untertiteln.
    let _ = fs::remove_file(transcribe::sidecar(&txt_path, "words"));
    info(video.unwrap_or(&txt_path))
}

fn valid_meeting_stem(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 22
        && bytes[..8].iter().all(u8::is_ascii_digit)
        && bytes[8] == b'_'
        && bytes[9..13].iter().all(u8::is_ascii_digit)
        && bytes[13] == b'_'
        && &value[14..] == "Aufnahme"
}

fn free_meeting_stem(dir: &Path, name: &str) -> String {
    let base = clean(name);
    let mut candidate = base.clone();
    let mut index = 2;
    while stem_exists(dir, &candidate, None) {
        candidate = format!("{base} ({index})");
        index += 1;
    }
    candidate
}

/// Videoformate der Mediathek; eigene Aufnahmen sind MP4/WebM, die übrigen kommen aus dem Import.
const VIDEO_EXTENSIONS: [&str; 5] = ["mp4", "webm", "mov", "m4v", "mkv"];

fn stem_exists(dir: &Path, stem: &str, except: Option<&Path>) -> bool {
    if except.and_then(Path::file_stem).and_then(|value| value.to_str()) == Some(stem) {
        return false;
    }
    VIDEO_EXTENSIONS.iter().chain(&["txt", "srt", "txt.orig", "srt.orig", "model", "words"])
        .any(|extension| {
            let path = dir.join(format!("{stem}.{extension}"));
            path.exists() && Some(path.as_path()) != except
        })
}

fn info(p: &Path) -> Result<FileInfo, String> {
    let m = fs::metadata(p).map_err(|e| e.to_string())?;
    let mtime = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as f64).unwrap_or(0.0);
    Ok(FileInfo {
        path: p.to_string_lossy().into(),
        name: p.file_stem().unwrap_or_default().to_string_lossy().into(),
        ext: p.extension().unwrap_or_default().to_string_lossy().into(),
        size: m.len(),
        mtime,
        transcript: transcribe::sidecar(p, "txt").exists(),
        model: transcribe::recorded_model(p),
    })
}

fn clean(name: &str) -> String {
    let s: String = name.chars().map(|c| if r#"\/:*?"<>|"#.contains(c) || c.is_control() { '-' } else { c }).collect();
    let s = s.trim().chars().take(120).collect::<String>();
    if s.is_empty() { "Aufnahme".into() } else { s }
}

fn free_name(dir: &Path, name: &str, ext: &str, except: Option<&Path>) -> PathBuf {
    let base = clean(name);
    let mut p = dir.join(format!("{base}.{ext}"));
    let mut i = 2;
    while stem_exists(dir, p.file_stem().and_then(|value| value.to_str()).unwrap_or_default(), except) {
        p = dir.join(format!("{base} ({i}).{ext}"));
        i += 1;
    }
    p
}

/* ---------- Aufnahme direkt stückweise auf die Platte schreiben ---------- */
#[tauri::command]
async fn rec_begin(app: AppHandle, rec: State<'_, Rec>, ext: String) -> Result<(), String> {
    let dir = rec_dir(&app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
    let p = dir.join(format!(".aufnahme-{ts}.{ext}.part"));
    let f = OpenOptions::new().create(true).write(true).truncate(true).open(&p).map_err(|e| e.to_string())?;
    *rec.0.lock().unwrap() = Some((p, f));
    Ok(())
}

#[tauri::command]
async fn rec_chunk(rec: State<'_, Rec>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("erwartet Binärdaten".into()) };
    let mut g = rec.0.lock().unwrap();
    let (_, f) = g.as_mut().ok_or("keine laufende Aufnahme")?;
    f.write_all(data).map_err(|e| e.to_string())
}

#[tauri::command]
async fn rec_end(app: AppHandle, rec: State<'_, Rec>, name: String, ext: String) -> Result<FileInfo, String> {
    let (part, mut f) = rec.0.lock().unwrap().take().ok_or("keine laufende Aufnahme")?;
    f.flush().ok();
    drop(f);
    let p = free_name(&rec_dir(&app), &name, &ext, None);
    fs::rename(&part, &p).map_err(|e| e.to_string())?;
    info(&p)
}

#[tauri::command]
async fn rec_abort(rec: State<'_, Rec>) -> Result<(), String> {
    if let Some((p, f)) = rec.0.lock().unwrap().take() { drop(f); let _ = fs::remove_file(p); }
    Ok(())
}

/* ---------- Bibliothek ---------- */
#[tauri::command]
async fn list(app: AppHandle) -> Result<Vec<FileInfo>, String> {
    let dir = rec_dir(&app);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Aufnahmeordner konnte nicht gelesen werden: {error}")),
    };
    let mut paths = Vec::new();
    for entry in entries {
        let path = entry.map_err(|e| format!("Datei im Aufnahmeordner konnte nicht gelesen werden: {e}"))?.path();
        let extension = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
        if VIDEO_EXTENSIONS.contains(&extension.as_str()) {
            paths.push(path);
        } else if extension == "txt" && !VIDEO_EXTENSIONS.iter().any(|video| path.with_extension(video).exists()) {
            paths.push(path);
        }
    }
    let mut v: Vec<FileInfo> = paths.into_iter().filter_map(|p| info(&p).ok()).collect();
    v.sort_by(|a, b| b.mtime.partial_cmp(&a.mtime).unwrap());
    Ok(v)
}

/// Begleitdateien eines Eintrags; beim reinen Transkript ist die TXT die Datei selbst.
fn sidecars_of(p: &Path) -> &'static [&'static str] {
    if p.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("txt")) {
        &["srt", "txt.orig", "srt.orig", "model", "words"]
    } else {
        &["txt", "srt", "txt.orig", "srt.orig", "model", "words"]
    }
}

fn trash_sidecars(p: &Path) -> Result<(), String> {
    for side in sidecars_of(p) {
        let s = transcribe::sidecar(p, side);
        if s.exists() { trash::delete(&s).map_err(|e| e.to_string())?; }
    }
    Ok(())
}

/// Video, dessen Transkript allein gelöscht werden darf. Bei einem reinen Transkript ist der Text der Eintrag selbst.
fn video_with_transcript(dir: &Path, path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if p.parent() != Some(dir) || !p.is_file() { return Err("ungültiger Pfad".into()); }
    if !p.extension().and_then(|e| e.to_str()).is_some_and(|e| VIDEO_EXTENSIONS.iter().any(|v| v.eq_ignore_ascii_case(e))) { return Err("Dieser Eintrag ist selbst ein Transkript. Lösche ihn in der Mediathek.".into()); }
    if !transcribe::sidecar(&p, "txt").is_file() { return Err("Zu diesem Video gibt es kein Transkript.".into()); }
    Ok(p)
}

/// Nur das Transkript mit Untertiteln und Nebendateien in den Papierkorb; das Video bleibt.
#[tauri::command]
async fn trash_transcript(app: AppHandle, job: tauri::State<'_, transcribe::Job>, path: String) -> Result<(), String> {
    let video = video_with_transcript(&rec_dir(&app), &path)?;
    if job.0.try_lock().map_or(true, |pid| pid.is_some()) { return Err("Es läuft gerade eine Transkription. Warte, bis sie fertig ist.".into()); }
    trash_sidecars(&video)
}

#[tauri::command]
async fn rename(app: AppHandle, path: String, name: String) -> Result<FileInfo, String> {
    let p = PathBuf::from(&path);
    if p.parent() != Some(rec_dir(&app).as_path()) { return Err("ungültiger Pfad".into()); }
    let ext = p.extension().unwrap_or_default().to_string_lossy().to_string();
    let np = free_name(&rec_dir(&app), &name, &ext, Some(&p));
    if np != p {
        fs::rename(&p, &np).map_err(|e| e.to_string())?;
        for side in sidecars_of(&p) {
            let s = transcribe::sidecar(&p, side);
            if s.exists() { let _ = fs::rename(&s, transcribe::sidecar(&np, side)); }
        }
    }
    info(&np)
}

#[tauri::command]
async fn trash_file(app: AppHandle, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if p.parent() != Some(rec_dir(&app).as_path()) { return Err("ungültiger Pfad".into()); }
    trash_sidecars(&p)?;
    trash::delete(&p).map_err(|e| e.to_string()) // in den Papierkorb, nicht endgültig
}

#[tauri::command]
async fn open_folder(app: AppHandle) -> Result<(), String> {
    let d = rec_dir(&app);
    let _ = fs::create_dir_all(&d);
    std::process::Command::new("explorer").arg(d).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
async fn show_item(path: String) -> Result<(), String> {
    std::process::Command::new("explorer").arg(format!("/select,{path}")).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/* ---------- Fenster: Hauptfenster, Kamera-Blase, Steuerleiste ---------- */
#[tauri::command]
async fn set_phase(app: AppHandle, phase: String) -> Result<(), String> {
    let (Some(main), Some(bar)) = (app.get_webview_window("main"), app.get_webview_window("bar")) else { return Ok(()) };
    if phase == "countdown" || phase == "recording" {
        let _ = bar.show();
        let _ = main.minimize();
    } else {
        let _ = bar.hide();
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
    Ok(())
}

/// show: Blase zeigen/verstecken · aspect: Seitenverhältnis der gewählten Form (1 = rund/quadratisch, 1.33 = 4:3, 1.78 = 16:9)
#[tauri::command]
async fn bubble_set(app: AppHandle, st: State<'_, Bubble>, show: bool, aspect: Option<f64>) -> Result<(), String> {
    let Some(b) = app.get_webview_window("bubble") else { return Ok(()) };
    if let Some(a) = aspect {
        let mut g = st.0.lock().unwrap();
        g.1 = a.clamp(0.5, 2.0);
        apply_bubble_size(&b, g.0, g.1);
    }
    if show { let _ = b.show(); } else { let _ = b.hide(); }
    Ok(())
}

#[tauri::command]
async fn bubble_resize(app: AppHandle, st: State<'_, Bubble>, delta: f64) -> Result<f64, String> {
    let Some(b) = app.get_webview_window("bubble") else { return Ok(0.0) };
    let mut g = st.0.lock().unwrap();
    g.0 = (g.0 + delta).clamp(120.0, 560.0);
    apply_bubble_size(&b, g.0, g.1);
    Ok(g.0)
}

/// Größe ändern und dabei die Mitte der Blase beibehalten
fn apply_bubble_size(b: &WebviewWindow, w: f64, aspect: f64) {
    let h = (w / aspect).round();
    let sf = b.scale_factor().unwrap_or(1.0);
    if let (Ok(pos), Ok(size)) = (b.outer_position(), b.outer_size()) {
        let cx = pos.x as f64 / sf + size.width as f64 / sf / 2.0;
        let cy = pos.y as f64 / sf + size.height as f64 / sf / 2.0;
        let _ = b.set_size(LogicalSize::new(w, h));
        let _ = b.set_position(LogicalPosition::new(cx - w / 2.0, cy - h / 2.0));
    }
}

/// Sauber beenden: alle Fenster (auch Kamera-Blase und Leiste) schließen, Prozess beenden
fn shutdown(app: &AppHandle) {
    for l in ["bubble", "bar", "main"] {
        if let Some(w) = app.get_webview_window(l) { let _ = w.hide(); }
    }
    if let Some(downloads) = app.try_state::<link_download::Downloads>() { downloads.0.shutdown(); }
    if let Some(server) = app.try_state::<transcribe::NemoServer>() {
        let _ = transcribe::stop_nemo_server(&server);
    }
    if let Some(worker) = app.try_state::<transcript_ai::Worker>() {
        let _ = worker.stop();
    }
    // Sicherheitsnetz: falls WebView2 beim Beenden hängt, Prozess hart beenden
    std::thread::spawn(|| { std::thread::sleep(Duration::from_millis(2500)); std::process::exit(0); });
    app.exit(0);
}

#[tauri::command]
async fn quit(app: AppHandle) -> Result<(), String> { shutdown(&app); Ok(()) }

/* ---------- Selbsttest (nur mit Umgebungsvariable QR_SELFTEST) ---------- */
#[tauri::command]
async fn selftest_mode() -> Result<Option<String>, String> { Ok(std::env::var("QR_SELFTEST").ok()) }

#[tauri::command]
async fn selftest_window_state(app: AppHandle) -> Result<serde_json::Value, String> {
    let w = |l: &str| app.get_webview_window(l).map(|w| serde_json::json!({
        "sichtbar": w.is_visible().unwrap_or(false), "minimiert": w.is_minimized().unwrap_or(false),
        "pos": w.outer_position().map(|p| [p.x, p.y]).unwrap_or([0, 0]), "groesse": w.outer_size().map(|s| [s.width, s.height]).unwrap_or([0, 0]) }));
    Ok(serde_json::json!({ "main": w("main"), "bubble": w("bubble"), "bar": w("bar") }))
}

#[tauri::command]
async fn selftest_move_bubble(app: AppHandle, dx: i32, dy: i32) -> Result<(), String> {
    if let Some(b) = app.get_webview_window("bubble") {
        if let Ok(p) = b.outer_position() { let _ = b.set_position(tauri::PhysicalPosition::new(p.x + dx, p.y + dy)); }
    }
    Ok(())
}

/// Fenster für Doku-Screenshots platzieren (logische Pixel)
#[tauri::command]
async fn selftest_set_bounds(app: AppHandle, label: String, x: f64, y: f64, w: Option<f64>, h: Option<f64>) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.unminimize();
        if let (Some(w), Some(h)) = (w, h) { let _ = win.set_size(LogicalSize::new(w, h)); }
        let _ = win.set_position(LogicalPosition::new(x, y));
        let _ = win.show();
        // Doku-Modus: App-Fenster ganz nach vorn, damit Screenshots nie fremde Fenster zeigen.
        // Blase/Leiste danach erneut nach oben holen (zuletzt gesetztes „Immer im Vordergrund“ liegt oben).
        if std::env::var("QR_DOCS").is_ok() {
            let raise = |w: &WebviewWindow| { let _ = w.set_always_on_top(false); let _ = w.set_always_on_top(true); };
            raise(&win);
            if label == "main" {
                for l in ["bubble", "bar"] { if let Some(o) = app.get_webview_window(l) { if o.is_visible().unwrap_or(false) { raise(&o); } } }
            }
        }
    }
    Ok(())
}

/// Doku-Modus: meldet einen Schritt an das Screenshot-Skript und wartet auf dessen Bestätigung
#[tauri::command]
async fn selftest_step(name: String) -> Result<(), String> {
    let Ok(out) = std::env::var("QR_SELFTEST_OUT") else { return Ok(()) };
    let (step, ack) = (format!("{out}.step"), format!("{out}.ack"));
    let _ = fs::remove_file(&ack);
    fs::write(&step, &name).map_err(|e| e.to_string())?;
    for _ in 0..300 {
        if fs::read_to_string(&ack).map(|a| a.trim() == name).unwrap_or(false) { return Ok(()); }
        tokio_sleep(100).await;
    }
    Err(format!("Screenshot-Skript hat Schritt {name} nicht bestätigt"))
}
async fn tokio_sleep(ms: u64) { let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(Duration::from_millis(ms))).await; }

#[tauri::command]
async fn selftest_done(app: AppHandle, result: String) -> Result<(), String> {
    if let Ok(out) = std::env::var("QR_SELFTEST_OUT") { let _ = fs::write(out, result); }
    if std::env::var("QR_SELFTEST_KEEP").is_err() { shutdown(&app); }
    Ok(())
}

/* ---------- Kamera & Mikrofon in WebView2 dauerhaft erlauben (keine Abfragen) ---------- */
#[cfg(windows)]
fn auto_allow_media(w: &WebviewWindow) {
    let _ = w.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use webview2_com::PermissionRequestedEventHandler;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                if kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA || kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}
#[cfg(not(windows))]
fn auto_allow_media(_: &WebviewWindow) {}

/// Wartet beim schnellen Neustart, bis das WebView der vorigen Sitzung seinen Datenordner freigibt.
/// Der Browserprozess lebt nach dem Schließen kurz weiter, bei ausgelastetem PC mehrere Sekunden. WebView2
/// wartet selbst nur etwa zwei Sekunden und bricht dann mit 0x800700AA ab. Nach `max` geht es trotzdem weiter.
fn wait_until_released(lockfile: &Path, max: Duration) {
    let start = std::time::Instant::now();
    // Chromium hält die Datei exklusiv offen und löscht sie am Ende; nach einem Stromausfall kann sie frei übrig bleiben.
    let held = || matches!(fs::OpenOptions::new().write(true).open(lockfile), Err(e) if e.kind() != std::io::ErrorKind::NotFound);
    while held() && start.elapsed() < max { std::thread::sleep(Duration::from_millis(50)); }
}

fn main() {
    // Hilfsprozess für die Transkription: vor allem anderen, damit kein Fenster entsteht.
    if let Some(code) = asr_worker::run_if_requested() { std::process::exit(code); }
    if let Some(code) = tiny_worker::run_if_requested() { std::process::exit(code); }
    let context = tauri::generate_context!();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let data = Path::new(&local).join(&context.config().identifier).join("EBWebView");
        wait_until_released(&data.join("lockfile"), Duration::from_secs(10));
    }
    use tauri_plugin_global_shortcut::{Code, Modifiers, ShortcutState};
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_shortcuts(["alt+shift+r", "alt+shift+p"]).expect("Kürzel")
                .with_handler(|app, sc, ev| {
                    if ev.state == ShortcutState::Pressed {
                        let cmd = if sc.matches(Modifiers::ALT | Modifiers::SHIFT, Code::KeyR) { "toggle" } else { "pause" };
                        let _ = app.emit_to("main", "cmd", cmd);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(load_settings())
        .manage(Rec::default())
        .manage(transcribe::Job::default())
        .manage(transcribe::NemoServer::default())
        .manage(transcript_ai::Worker::default())
        .manage(Bubble(Mutex::new((220.0, 1.0))))
        .setup(|app| {
            app.state::<transcript_ai::Worker>().start_idle_reaper();
            for l in ["main", "settings", "bubble", "bar"] { if let Some(w) = app.get_webview_window(l) { auto_allow_media(&w); } }
            // Startpositionen: Blase unten links, Leiste unten mittig (Arbeitsbereich des Hauptmonitors)
            if let (Some(b), Some(bar), Some(m)) = (app.get_webview_window("bubble"), app.get_webview_window("bar"), app.primary_monitor().ok().flatten()) {
                let sf = m.scale_factor();
                let wa = m.work_area();
                let (x, y, w, h) = (wa.position.x as f64 / sf, wa.position.y as f64 / sf, wa.size.width as f64 / sf, wa.size.height as f64 / sf);
                // Keep initial content within the work area at Windows display scaling levels.
                // The responsive frontend scrolls below this size; never resize a capture surface.
                for (label, min_w, min_h) in [("main", 640.0_f64, 540.0_f64), ("settings", 680.0, 560.0)] {
                    if let Some(window) = app.get_webview_window(label) {
                        if let Ok(size) = window.inner_size() {
                            let scale = window.scale_factor().unwrap_or(sf);
                            let requested_w = size.width as f64 / scale;
                            let requested_h = size.height as f64 / scale;
                            let fit_w = requested_w.min((w - 32.0).max(min_w));
                            let fit_h = requested_h.min((h - 64.0).max(min_h));
                            if fit_w < requested_w || fit_h < requested_h {
                                let _ = window.set_size(LogicalSize::new(fit_w, fit_h));
                                let _ = window.center();
                            }
                        }
                    }
                }
                let _ = b.set_position(LogicalPosition::new(x + 30.0, y + h - 250.0));
                let _ = bar.set_position(LogicalPosition::new(x + w / 2.0 - 250.0, y + h - 100.0));
            }
            // Steuerleiste nie im Video – außer im Doku-Modus (QR_DOCS), damit sie fotografiert werden kann
            if let Some(bar) = app.get_webview_window("bar") { let _ = bar.set_content_protected(std::env::var("QR_DOCS").is_err()); }
            Ok(())
        })
        .on_window_event(|w, ev| {
            if let WindowEvent::CloseRequested { api, .. } = ev {
                if w.label() != "main" {
                    // Blase/Leiste nie zerstören (z. B. Alt+F4) – nur verstecken; die App bleibt steuerbar
                    api.prevent_close();
                    let _ = w.hide();
                    return;
                }
                // Hauptfenster schließen = App beenden. Erst der Seite Bescheid geben (laufende Aufnahme wird gespeichert),
                // die dann `quit` aufruft. Sicherheitsnetz: nach 6 s trotzdem beenden.
                api.prevent_close();
                let app = w.app_handle().clone();
                let _ = app.emit_to("main", "cmd", "quit");
                std::thread::spawn(move || { std::thread::sleep(Duration::from_secs(6)); shutdown(&app); });
            }
        })
        .invoke_handler(tauri::generate_handler![
            rec_begin, rec_chunk, rec_end, rec_abort, list, rename, trash_file, trash_transcript, open_folder, show_item,
            save_meeting,
            link_download::link_recognize, link_download::link_partial, link_download::link_title, link_download::link_inspect, link_download::link_start, link_download::link_cancel, link_download::link_retry, link_download::link_dismiss,
            link_download::link_downloads, link_download::link_tools_status, link_download::link_tools_install,
            transcript_ai::transcript_ai_status, transcript_ai::transcript_ai_install, transcript_ai::transcript_ai_install_gpu, transcript_ai::transcript_ai_prepare,
            transcript_ai::ask_transcript_ai, transcript_ai::cleanup_transcript, transcript_ai::set_transcript_ai_model,
            set_phase, bubble_set, bubble_resize, quit, get_dir, set_dir, open_settings, close_settings, app_info,
            get_asr_settings, set_asr_settings,
            transcribe::whisper_status, transcribe::whisper_model_status, transcribe::whisper_model_install,
            transcribe::whisper_setup, transcribe::transcribe, transcribe::transcribe_meeting, transcribe::meeting_words, transcribe::transcribe_import, transcribe::transcribe_cancel,
            transcribe::read_transcript, transcribe::transcript_timeline, transcribe::open_transcript, transcribe::save_transcript, transcribe::transcript_edited,
            transcribe::model_catalog, transcribe::nemo_status, transcribe::nemo_install,
            transcribe::nemo_model_status, transcribe::nemo_model_install,
            transcribe::nemo_live_start, transcribe::nemo_live_stop, transcribe::transcribe_live_chunk,
            update::update_check, update::update_download, update::update_install,
            selftest_mode, selftest_window_state, selftest_move_bubble, selftest_done, selftest_set_bounds, selftest_step
        ])
        .run(context)
        .expect("QuickRec konnte nicht starten");
}

#[cfg(test)]
mod tests {
    use super::{free_meeting_stem, free_name, valid_meeting_stem, wait_until_released, write_meeting, Settings};
    use std::fs;
    use std::path::PathBuf;
    use crate::video_with_transcript;

    #[test]
    #[cfg(windows)]
    fn start_waits_only_while_the_webview_data_is_in_use() {
        use std::os::windows::fs::OpenOptionsExt;
        use std::time::{Duration, Instant};
        let file = std::env::temp_dir().join(format!("quickrec-lockfile-{}", std::process::id()));
        let timed = |max| { let t = Instant::now(); wait_until_released(&file, Duration::from_millis(max)); t.elapsed().as_millis() };
        assert!(timed(2000) < 500, "ohne Datei sofort weiter");
        let lock = fs::OpenOptions::new().write(true).create(true).truncate(true).share_mode(1).open(&file).unwrap();
        assert!(timed(300) >= 300, "belegt: bis zur Grenze warten");
        let release = std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(300)); drop(lock); });
        let waited = timed(5000);
        assert!((200..2000).contains(&waited), "nach Freigabe weiter, gewartet {waited} ms");
        release.join().unwrap();
        assert!(timed(2000) < 500, "übrig gebliebene Datei hält nicht auf");
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn old_settings_load_and_keep_the_ai_model_optional() {
        let old: Settings = serde_json::from_str(r#"{"dir":"C:\\x","language":"de"}"#).unwrap();
        assert_eq!(old.transcript_ai_model, None);
        assert!(!old.cohere_default_applied);
        let new = Settings { transcript_ai_model: Some("qwen2.5-1.5b".into()), ..old };
        let back: Settings = serde_json::from_str(&serde_json::to_string(&new).unwrap()).unwrap();
        assert_eq!(back.transcript_ai_model.as_deref(), Some("qwen2.5-1.5b"));
    }

    #[test]
    fn meeting_transcript_lands_next_to_its_video_and_spares_edits() {
        let dir = std::env::temp_dir().join(format!("quickrec-meeting-video-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let video = dir.join("20260512_1435_Aufnahme.mp4");
        fs::write(&video, "v").unwrap();
        let saved = write_meeting(&dir, "Test", "20260512_1435_Aufnahme", "Hallo", "1\n", Some(&video)).unwrap();
        assert!(saved.path.ends_with(".mp4") && saved.transcript);
        assert!(dir.join("20260512_1435_Aufnahme.srt").is_file());
        fs::write(dir.join("20260512_1435_Aufnahme.txt.orig"), "Hallo").unwrap();
        let other = write_meeting(&dir, "Test", "20260512_1435_Aufnahme", "Neu", "1\n", Some(&video)).unwrap();
        assert_eq!(other.name, "20260512_1435_Aufnahme (2)");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn meeting_stem_requires_the_requested_timestamp_format() {
        assert!(valid_meeting_stem("20260512_1435_Aufnahme"));
        assert!(!valid_meeting_stem("20260512_1435"));
        assert!(!valid_meeting_stem("../20260512_1435_Aufnahme"));
        assert!(!valid_meeting_stem("2026051ä_1435_Aufnahme"));
    }

    #[test]
    fn only_transcripts_of_videos_can_be_deleted_alone() {
        let dir = std::env::temp_dir().join(format!("quickrec-trash-{}", std::process::id()));
        fs::create_dir_all(dir.join("sub")).unwrap();
        for name in ["Film.mp4", "Film.txt", "Ohne.mp4", "Notiz.txt", "sub/Film.mp4", "sub/Film.txt"] { fs::write(dir.join(name), "x").unwrap(); }
        let check = |name: &str| video_with_transcript(&dir, &dir.join(name).to_string_lossy());
        assert_eq!(check("Film.mp4").unwrap(), dir.join("Film.mp4"));
        for refused in ["Ohne.mp4", "Notiz.txt", "sub/Film.mp4", "fehlt.mp4"] { assert!(check(refused).is_err(), "{refused}"); }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn recordings_and_meeting_transcripts_do_not_claim_the_same_stem() {
        let dir = std::env::temp_dir().join(format!("quickrec-name-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let base = "20260512_1435_Aufnahme";
        fs::write(dir.join(format!("{base}.txt")), "meeting").unwrap();
        assert_eq!(free_name(&dir, base, "mp4", None).file_stem().unwrap(), "20260512_1435_Aufnahme (2)");
        fs::remove_file(dir.join(format!("{base}.txt"))).unwrap();
        fs::write(dir.join(format!("{base}.mp4")), "recording").unwrap();
        assert_eq!(free_meeting_stem(&dir, base), "20260512_1435_Aufnahme (2)");
        fs::remove_dir_all(PathBuf::from(dir)).unwrap();
    }

    #[test]
    fn cohere_becomes_the_default_once_and_later_choices_stay() {
        let mut s = Settings { default_transcription_model: Some("sherpa-parakeet-v3".into()), ..Default::default() };
        assert!(!s.prefer_cohere(false));
        assert_eq!(s.default_transcription_model.as_deref(), Some("sherpa-parakeet-v3"));
        assert!(s.prefer_cohere(true));
        assert_eq!(s.default_transcription_model.as_deref(), Some("cohere-transcribe-2-nano"));
        s.default_transcription_model = Some("whisper-small".into());
        assert!(!s.prefer_cohere(true));
        assert_eq!(s.default_transcription_model.as_deref(), Some("whisper-small"));
    }
}
