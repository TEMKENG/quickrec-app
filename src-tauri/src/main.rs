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

mod transcribe;

#[derive(Serialize)]
struct FileInfo { path: String, name: String, ext: String, size: u64, mtime: f64, transcript: bool }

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
}
struct Cfg(Mutex<Settings>);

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
    Ok(s)
}

#[tauri::command]
async fn save_meeting(app: AppHandle, title: String, txt: String, srt: String) -> Result<FileInfo, String> {
    let dir = rec_dir(&app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let base = free_name(&dir, &title, "meeting-tmp", None);
    let stem = base.file_stem().unwrap_or_default().to_string_lossy().to_string();
    let txt_path = dir.join(format!("{stem}.txt"));
    let srt_path = dir.join(format!("{stem}.srt"));
    fs::write(&txt_path, txt).map_err(|e| e.to_string())?;
    fs::write(&srt_path, srt).map_err(|e| e.to_string())?;
    info(&txt_path)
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
    while p.exists() && Some(p.as_path()) != except { p = dir.join(format!("{base} ({i}).{ext}")); i += 1; }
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
    let mut v: Vec<FileInfo> = fs::read_dir(rec_dir(&app)).into_iter().flatten().flatten()
        .map(|e| e.path())
        .filter(|p| matches!(p.extension().and_then(|e| e.to_str()).map(|e| e.to_lowercase()).as_deref(), Some("mp4") | Some("webm")))
        .filter_map(|p| info(&p).ok())
        .collect();
    v.sort_by(|a, b| b.mtime.partial_cmp(&a.mtime).unwrap());
    Ok(v)
}

#[tauri::command]
async fn rename(app: AppHandle, path: String, name: String) -> Result<FileInfo, String> {
    let p = PathBuf::from(&path);
    if p.parent() != Some(rec_dir(&app).as_path()) { return Err("ungültiger Pfad".into()); }
    let ext = p.extension().unwrap_or_default().to_string_lossy().to_string();
    let np = free_name(&rec_dir(&app), &name, &ext, Some(&p));
    if np != p {
        fs::rename(&p, &np).map_err(|e| e.to_string())?;
        for side in ["txt", "srt"] { // Transkript-Dateien mit umbenennen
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
    for side in ["txt", "srt"] {
        let s = transcribe::sidecar(&p, side);
        if s.exists() { let _ = trash::delete(&s); }
    }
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

fn main() {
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
        .manage(Rec::default())
        .manage(transcribe::Job::default())
        .manage(Bubble(Mutex::new((220.0, 1.0))))
        .setup(|app| {
            // Gespeicherten Speicherort laden und für die Vorschau freigeben
            let h = app.handle().clone();
            let s: Settings = fs::read_to_string(settings_file(&h)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
            app.manage(Cfg(Mutex::new(s)));
            allow_preview(&h, &rec_dir(&h));
            for l in ["main", "bubble", "bar"] { if let Some(w) = app.get_webview_window(l) { auto_allow_media(&w); } }
            // Startpositionen: Blase unten links, Leiste unten mittig (Arbeitsbereich des Hauptmonitors)
            if let (Some(b), Some(bar), Some(m)) = (app.get_webview_window("bubble"), app.get_webview_window("bar"), app.primary_monitor().ok().flatten()) {
                let sf = m.scale_factor();
                let wa = m.work_area();
                let (x, y, w, h) = (wa.position.x as f64 / sf, wa.position.y as f64 / sf, wa.size.width as f64 / sf, wa.size.height as f64 / sf);
                let _ = b.set_position(LogicalPosition::new(x + 30.0, y + h - 250.0));
                let _ = bar.set_position(LogicalPosition::new(x + w / 2.0 - 190.0, y + h - 90.0));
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
            rec_begin, rec_chunk, rec_end, rec_abort, list, rename, trash_file, open_folder, show_item,
            save_meeting,
            set_phase, bubble_set, bubble_resize, quit, get_dir, set_dir,
            get_asr_settings, set_asr_settings,
            transcribe::whisper_status, transcribe::whisper_setup, transcribe::transcribe, transcribe::transcribe_cancel,
            transcribe::read_transcript, transcribe::open_transcript,
            transcribe::model_catalog, transcribe::nemo_status, transcribe::nemo_install, transcribe::transcribe_live_chunk,
            selftest_mode, selftest_window_state, selftest_move_bubble, selftest_done, selftest_set_bounds, selftest_step
        ])
        .run(tauri::generate_context!())
        .expect("QuickRec konnte nicht starten");
}
