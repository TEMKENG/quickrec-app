// Videoseiten über yt-dlp: Erkennung vor dem Start, Download mit parallelen Fragmenten, verständliche Fehler.
// Ohne Cookies und ohne Anmeldung: Verlangt die Seite eine, ist das ein Fehler und kein Hindernis zum Umgehen.

use super::{direct, tools::Programs, Fail, FRAGMENTS, GENTLE_RATE};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

#[derive(Clone, Debug, PartialEq)]
pub struct Page { pub title: Option<String>, pub duration: Option<f64>,
    /// Wählbare Auflösungen, die höchste zuerst; leer, wenn die Seite keine nennt
    pub choices: Vec<Choice>,
    /// Was ohne Auswahl geladen wird
    pub best: Choice,
    /// Ergebnis der Auswertung. Der Download benutzt es weiter, statt die Seite noch einmal auszuwerten.
    pub info: std::sync::Arc<Vec<u8>> }

/// Eine Auflösung: Bild und dazu passender Ton
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Choice { pub height: u32, pub size: Option<u64>, pub ext: Option<String>,
    /// Formatangabe für yt-dlp; leer = beste Fassung
    format: String,
    /// Dateien, die QuickRec selbst in Teilen laden kann; leer, wenn nur yt-dlp es kann
    files: Vec<MediaFile> }

#[derive(Clone, Debug, PartialEq)]
struct MediaFile { url: String, headers: Vec<(String, String)>, size: u64,
    /// Vorher gibt die Seite die Datei nicht frei (Unix-Zeit).
    from: u64 }

impl Page {
    /// Höchste Auflösung, die nicht über dem Wunsch liegt, sonst die kleinste vorhandene
    pub fn choose(&self, height: Option<u32>) -> &Choice {
        let Some(height) = height else { return &self.best };
        self.choices.iter().find(|c| c.height <= height).or(self.choices.last()).unwrap_or(&self.best)
    }
}

/// Hilfsprozess samt allen Kindprozessen. yt-dlp startet sich selbst noch einmal und dazu Deno und ffmpeg; das
/// Job-Objekt beendet alle zusammen, sobald es geschlossen wird – auch wenn QuickRec abstürzt.
struct Tree {
    child: tokio::process::Child,
    #[cfg(windows)]
    _job: std::os::windows::io::OwnedHandle,
}

fn spawn(program: &Path, args: &[String], temp: &Path) -> Result<Tree, Fail> {
    let mut command = crate::hidden_command(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // yt-dlp entpackt sich in den TEMP-Ordner. Beim Abbrechen bliebe das liegen, deshalb der eigene Ordner.
    command.env("TEMP", temp).env("TMP", temp).env("PYTHONIOENCODING", "utf-8").env("PYTHONUTF8", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000 | 0x0000_4000); // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
    }
    let mut command = tokio::process::Command::from(command);
    command.kill_on_drop(true);
    let child = command.spawn().map_err(|e| Fail::tools(format!("{} startet nicht: {e}", program.file_name().unwrap_or_default().to_string_lossy())))?;
    #[cfg(windows)]
    {
        let _job = kill_on_close_job(&child).map_err(|e| Fail::other(format!("Hilfsprozess konnte nicht abgesichert werden: {e}")))?;
        Ok(Tree { child, _job })
    }
    #[cfg(not(windows))]
    Ok(Tree { child })
}

#[cfg(windows)]
fn kill_on_close_job(child: &tokio::process::Child) -> Result<std::os::windows::io::OwnedHandle, String> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows::Win32::{Foundation::HANDLE, System::JobObjects::*};
    let process = child.raw_handle().ok_or("Prozess schon beendet")?;
    unsafe {
        let job = CreateJobObjectW(None, windows::core::PCWSTR::null()).map_err(|e| e.to_string())?;
        let owned = OwnedHandle::from_raw_handle(job.0 as _);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(HANDLE(owned.as_raw_handle() as _), JobObjectExtendedLimitInformation,
            &limits as *const _ as _, std::mem::size_of_val(&limits) as u32).map_err(|e| e.to_string())?;
        AssignProcessToJobObject(HANDLE(owned.as_raw_handle() as _), HANDLE(process as _)).map_err(|e| e.to_string())?;
        Ok(owned)
    }
}

fn common_args(programs: &Programs) -> Vec<String> {
    let mut args: Vec<String> = ["--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--no-update", "--no-playlist", "--color", "never",
        "--encoding", "utf-8", "--socket-timeout", "30", "--no-js-runtimes", "--js-runtimes"].map(String::from).into();
    args.push(format!("deno:{}", programs.deno.display()));
    args.push("--ffmpeg-location".into());
    args.push(programs.ffmpeg.display().to_string());
    // Höchste Auflösung zuerst, bei gleicher Auflösung das, was der eingebaute Player sicher abspielt.
    args.extend(["-S", "res,fps,vcodec:h264,acodec:aac", "--merge-output-format", "mp4/mkv"].map(String::from));
    args
}

/// Kürzester Weg bei YouTube: eine einzige Anfrage nach den Formaten, ohne JavaScript-Aufgabe und ohne die Listen
/// für Streaming. Findet er nichts, folgt die vollständige Auswertung mit den Vorgaben von yt-dlp.
const QUICK: &str = "youtube:player_client=visionos;skip=hls,dash,translated_subs";

/// Seite auslesen, ohne etwas zu laden.
pub async fn inspect(programs: &Programs, url: &str, temp: &Path) -> Result<Page, Fail> {
    if !super::is_youtube(url) { return read_page(programs, url, temp, None).await; }
    match read_page(programs, url, temp, Some(QUICK)).await {
        // Nur eine einzige Auflösung heißt meist: YouTube hat diesem Weg den Rest vorenthalten.
        Ok(page) if page.choices.len() > 1 => Ok(page),
        Err(fail) if !matches!(fail.code, "unsupported" | "other" | "login") => Err(fail),
        quick => match (read_page(programs, url, temp, None).await, quick) {
            (Err(_), Ok(page)) => Ok(page),
            (full, _) => full,
        },
    }
}

async fn read_page(programs: &Programs, url: &str, temp: &Path, extractor: Option<&str>) -> Result<Page, Fail> {
    let mut args = common_args(programs);
    if let Some(extractor) = extractor { args.extend(["--extractor-args".into(), extractor.into()]); }
    args.extend(["-f", "bv*+ba/b", "--dump-single-json", "--flat-playlist", "--playlist-items", "1", "--", url].map(String::from));
    let mut tree = spawn(&programs.yt_dlp, &args, temp)?;
    let (mut out, mut err) = (tree.child.stdout.take().unwrap(), tree.child.stderr.take().unwrap());
    let (mut json, mut errors) = (Vec::new(), Vec::new());
    let read = async { tokio::join!(out.read_to_end(&mut json), err.read_to_end(&mut errors), tree.child.wait()).2 };
    let status = tokio::time::timeout(Duration::from_secs(90), read).await
        .map_err(|_| Fail::network("Die Seite antwortet nicht."))?.map_err(|e| Fail::other(e.to_string()))?;
    if !status.success() { return Err(page_error(&String::from_utf8_lossy(&errors))); }
    super::blocking(move || {
        let unreadable = |_| Fail::unsupported("Die Seite liefert kein lesbares Video.");
        let mut info: Value = serde_json::from_slice(&json).map_err(unreadable)?;
        // Untertitel werden nicht geladen, machen bei YouTube aber über 90 % der Angaben aus.
        if let Some(info) = info.as_object_mut() { for key in ["automatic_captions", "subtitles"] { info.remove(key); } }
        Ok(Page { info: serde_json::to_vec(&info).map_err(unreadable)?.into(), ..parse_info(&info)? })
    }).await?
}

pub fn parse_info(info: &Value) -> Result<Page, Fail> {
    if info["_type"].as_str().is_some_and(|kind| kind != "video") {
        return Err(Fail::unsupported("Der Link führt zu einer Liste mit mehreren Videos."));
    }
    if info["is_live"] == true || info["live_status"].as_str().is_some_and(|s| matches!(s, "is_live" | "is_upcoming" | "post_live")) {
        return Err(Fail::unsupported("Livestreams können nicht geladen werden."));
    }
    let requested: Vec<&Value> = info["requested_formats"].as_array().map_or_else(|| vec![info], |formats| formats.iter().collect());
    let best = Choice { format: String::new(), ..choice(&requested) };
    let sound = requested.iter().copied().find(|f| !has(f, "vcodec"));
    let mut choices: Vec<Choice> = Vec::new();
    // yt-dlp liefert die Formate sortiert, das beste zuletzt.
    for format in info["formats"].as_array().into_iter().flatten().rev().filter(|f| has(f, "vcodec") && f["has_drm"] != true) {
        let height = resolution(format);
        if height == 0 || choices.iter().any(|c| c.height == height) { continue; }
        choices.push(match sound { Some(sound) if !has(format, "acodec") => choice(&[format, sound]), _ => choice(&[format]) });
    }
    choices.sort_by_key(|c| std::cmp::Reverse(c.height));
    let title = info["title"].as_str().map(str::trim).filter(|t| !t.is_empty()).map(String::from);
    Ok(Page { title, choices, best, duration: info["duration"].as_f64().filter(|d| *d > 0.0), info: Default::default() })
}

fn has(format: &Value, codec: &str) -> bool { format[codec].as_str().is_some_and(|c| c != "none") }

/// „1080p“ meint die kürzere Seite, auch bei Hochkant-Videos.
fn resolution(format: &Value) -> u32 {
    let side = |key: &str| format[key].as_u64().filter(|n| *n > 0);
    side("height").map_or(0, |h| h.min(side("width").unwrap_or(h)) as u32)
}

fn choice(formats: &[&Value]) -> Choice {
    let size = |f: &Value| f["filesize"].as_f64().or_else(|| f["filesize_approx"].as_f64()).map(|n| n as u64).filter(|n| *n > 0);
    let ext = |f: &Value| f["ext"].as_str().unwrap_or_default().to_string();
    let file = |f: &&Value| {
        if !matches!(f["protocol"].as_str(), Some("https" | "http")) || f["fragments"].is_array() { return None; }
        let headers = f["http_headers"].as_object().into_iter().flatten().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect();
        Some(MediaFile { url: f["url"].as_str()?.into(), headers, size: f["filesize"].as_u64().filter(|n| *n > 0)?, from: f["available_at"].as_u64().unwrap_or(0) })
    };
    let ids: Option<Vec<&str>> = formats.iter().map(|f| f["format_id"].as_str()).collect();
    Choice {
        height: resolution(formats[0]),
        size: formats.iter().map(|f| size(f)).sum(),
        // Bild und Ton im selben Behälter bleiben darin, alles andere kommt in MKV.
        ext: Some(match formats { [one] => ext(one), [v, a] if ext(v) == "mp4" && matches!(ext(a).as_str(), "m4a" | "mp4") => "mp4".into(), [v, a] if ext(v) == "webm" && ext(a) == "webm" => "webm".into(), _ => "mkv".into() }),
        format: ids.unwrap_or_default().join("+"),
        files: formats.iter().map(file).collect::<Option<_>>().unwrap_or_default(),
    }
}

/* ---------- Schneller Weg: Bild und Ton gleichzeitig und in Teilen ---------- */
/// Geladene Teile von Bild und Ton
#[derive(Default)]
pub struct Pair([direct::Have; 2]);
impl Pair {
    pub fn total(&self) -> u64 { self.0.iter().map(direct::Have::total).sum() }
    /// Lückenlos geladene Anfänge von Bild und Ton
    pub fn starts(&self, work: &Path) -> Vec<(PathBuf, u64)> { self.0.iter().enumerate().map(|(i, have)| (work.join(format!("part{i}")), have.prefix())).filter(|s| s.1 > 0).collect() }
}

/// Was yt-dlp bisher geschrieben hat; es lädt jede Datei von vorn nach hinten.
pub fn started_files(work: &Path) -> Vec<(PathBuf, u64)> {
    let mut files: Vec<_> = std::fs::read_dir(work).into_iter().flatten().flatten().filter_map(|entry| {
        let name = entry.file_name().to_string_lossy().into_owned();
        let size = entry.metadata().ok()?.len();
        (name.starts_with("video.") && !name.ends_with(".ytdl") && !name.contains("-Frag") && !name.contains(".temp.") && size > 0).then(|| (entry.path(), size))
    }).collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.1));
    files
}

/* ---------- Bisher Geladenes abspielbar machen ---------- */
/// Aus den lückenlosen Anfängen ein eigenes, kürzeres Video machen → Spieldauer in Sekunden. Die Teile bleiben
/// unverändert, „Fortsetzen“ geht danach weiter.
pub async fn playable_start(ffmpeg: &Path, starts: &[(PathBuf, u64)], target: &Path, work: &Path) -> Result<f64, Fail> {
    let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-v", "error", "-y"].map(String::from).into();
    for (path, size) in starts {
        // Nur bis zur ersten Lücke lesen; das angeschnittene letzte Bild fällt weg.
        args.extend(["-fflags".into(), "+discardcorrupt".into(), "-i".into(), format!("subfile,,start,0,end,{size},,:{}", path.display())]);
    }
    for i in 0..starts.len() { for kind in ["v:0", "a:0"] { args.extend(["-map".into(), format!("{i}:{kind}?")]); } }
    args.extend(["-c", "copy"].map(String::from));
    // Bild und Ton sind verschieden weit: beim kürzeren aufhören.
    if starts.len() > 1 { args.push("-shortest".into()); }
    if target.extension().is_some_and(|e| matches!(e.to_str(), Some("mp4" | "mov" | "m4v"))) { args.extend(["-movflags", "+faststart"].map(String::from)); }
    args.extend(["-progress".into(), "pipe:1".into(), target.display().to_string()]);
    let mut tree = spawn(ffmpeg, &args, work)?;
    let (mut out, mut err) = (tree.child.stdout.take().unwrap(), tree.child.stderr.take().unwrap());
    let (mut text, mut errors) = (String::new(), Vec::new());
    let (_, _, status) = tokio::join!(out.read_to_string(&mut text), err.read_to_end(&mut errors), tree.child.wait());
    // Meldungen über das abgeschnittene Ende sind normal; es zählt, ob etwas herauskam.
    let seconds = played_seconds(&text).unwrap_or(0.0);
    if status.is_ok_and(|s| s.success()) && seconds >= 1.0 { return Ok(seconds); }
    let _ = tokio::fs::remove_file(target).await;
    if String::from_utf8_lossy(&errors).to_lowercase().contains("no space left") { return Err(Fail::space(None)); }
    Err(Fail::too_early())
}

fn played_seconds(progress: &str) -> Option<f64> {
    progress.lines().rev().find_map(|l| l.strip_prefix("out_time_us=")).and_then(|v| v.trim().parse::<f64>().ok()).map(|us| us / 1e6)
}

/// Die Dateien der Auswahl selbst laden und zusammenfügen. `None`: Das kann nur yt-dlp.
pub async fn fast(programs: &Programs, choice: &Choice, work: &Path, have: &Pair, gentle: &(dyn Fn() -> bool + Send + Sync), step: &(dyn Fn(Step) + Send + Sync)) -> Result<Option<PathBuf>, Fail> {
    let Some(ext) = choice.ext.clone().filter(|ext| !choice.files.is_empty() && choice.files.len() <= 2 && crate::VIDEO_EXTENSIONS.contains(&ext.as_str())) else { return Ok(None) };
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let wait = choice.files.iter().map(|f| f.from).max().unwrap_or(0).saturating_sub(now);
    if wait > 0 { tokio::time::sleep(Duration::from_secs(wait.min(120))).await; }
    let parts: Vec<PathBuf> = (0..choice.files.len()).map(|i| work.join(format!("part{i}"))).collect();
    futures_util::future::try_join_all(choice.files.iter().zip(&parts).enumerate().map(|(i, (file, path))| async move {
        // Beim Aufnehmen kommt erst der Ton, danach das Bild: zusammen nie mehr als eine Verbindung.
        let sound_done = || i == 1 || choice.files.get(1).is_none_or(|sound| have.0[1].total() >= sound.size);
        let client = direct::client_with(&file.headers)?;
        let url = reqwest::Url::parse(&file.url).map_err(|_| Fail::invalid())?;
        let probe = direct::probe(&client, &url).await?;
        if !probe.ranges || probe.size != Some(file.size) { return Err(Fail::changed()); }
        direct::download(&client, &probe, path, &have.0[i], gentle, &sound_done).await
    })).await?;
    step(Step::Merging);
    let target = work.join(format!("video.{ext}"));
    let [video, sound] = parts.as_slice() else {
        tokio::fs::rename(&parts[0], &target).await.map_err(|e| Fail::other(e.to_string()))?;
        return Ok(Some(target));
    };
    let mut args = ["-hide_banner", "-nostdin", "-v", "error", "-y", "-i", &video.display().to_string(), "-i", &sound.display().to_string(), "-map", "0:v:0", "-map", "1:a:0", "-c", "copy"].map(String::from).to_vec();
    if ext == "mp4" { args.extend(["-movflags", "+faststart"].map(String::from)); }
    args.push(target.display().to_string());
    let mut tree = spawn(&programs.ffmpeg, &args, work)?;
    let (mut out, mut err) = (tree.child.stdout.take().unwrap(), tree.child.stderr.take().unwrap());
    let (mut sink, mut errors) = (Vec::new(), Vec::new());
    let (_, _, status) = tokio::join!(out.read_to_end(&mut sink), err.read_to_end(&mut errors), tree.child.wait());
    if status.is_ok_and(|s| s.success()) { return Ok(Some(target)); }
    let errors = String::from_utf8_lossy(&errors).to_lowercase();
    let _ = tokio::fs::remove_file(&target).await;
    if errors.contains("no space left") { return Err(Fail::space(None)); }
    eprintln!("Zusammenfügen: {errors}");
    Err(Fail::other("Bild und Ton konnten nicht zusammengefügt werden.".into()))
}

/* ---------- Allgemeiner Weg: yt-dlp lädt selbst ---------- */
/// Fortschritt einer Fassung (Bild oder Ton)
#[derive(Default)]
pub struct Parts(Mutex<BTreeMap<String, (u64, u64)>>);

impl Parts {
    /// Zeile „QR|format|geladen|gesamt|geschätzt“ übernehmen
    pub fn line(&self, line: &str) -> bool {
        let Some(rest) = line.trim().strip_prefix("QR|") else { return false };
        let mut fields = rest.split('|');
        let id = fields.next().unwrap_or_default().to_string();
        let mut number = || fields.next().and_then(|v| v.parse::<f64>().ok()).map_or(0, |v| v as u64);
        let (done, total, estimate) = (number(), number(), number());
        let mut parts = self.0.lock().unwrap();
        let entry = parts.entry(id).or_default();
        *entry = (done, if total > 0 { total } else { estimate.max(done) });
        true
    }
    pub fn sum(&self) -> (u64, u64) { self.0.lock().unwrap().values().fold((0, 0), |sum, part| (sum.0 + part.0, sum.1 + part.1)) }
}

pub enum Step { Progress, Merging }

/// Laden und zusammenfügen → fertige Datei im Arbeitsordner. Ein erneuter Aufruf setzt angefangene Teile fort.
/// Wechselt `gentle`, startet yt-dlp mit der passenden Bremse neu und macht an derselben Stelle weiter.
pub async fn download(programs: &Programs, info: &[u8], choice: &Choice, work: &Path, gentle: &(dyn Fn() -> bool + Send + Sync), parts: &Parts, step: &(dyn Fn(Step) + Send + Sync)) -> Result<PathBuf, Fail> {
    // Sind die Adressen darin abgelaufen, wertet yt-dlp die Seite von selbst neu aus.
    let saved = work.join("info.json");
    tokio::fs::write(&saved, info).await.map_err(|e| Fail::other(format!("Der Aufnahmeordner ist nicht nutzbar: {e}")))?;
    loop {
        let slow = gentle();
        let mut args = common_args(programs);
        args.extend(["-f".into(), if choice.format.is_empty() { "bv*+ba/b".into() } else { format!("{}/bv*+ba/b", choice.format) }]);
        args.extend(["--newline", "--progress", "--progress-delta", "0.25", "--progress-template",
            "download:QR|%(info.format_id)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s",
            "--remux-video", "webm>webm/mkv>mkv/mov>mov/mp4", "--abort-on-unavailable-fragments", "--no-mtime", "--continue",
            "--retries", "10", "--fragment-retries", "10", "--retry-sleep", "exp=1:15", "-N"].map(String::from));
        args.push(if slow { 1 } else { FRAGMENTS }.to_string());
        if slow { args.extend(["--limit-rate".into(), GENTLE_RATE.to_string()]); }
        args.extend(["-P".into(), work.display().to_string(), "-o".into(), "video.%(ext)s".into(), "--load-info-json".into(), saved.display().to_string()]);
        let mut tree = spawn(&programs.yt_dlp, &args, work)?;
        let mut lines = BufReader::new(tree.child.stdout.take().unwrap()).lines();
        let mut errors = Vec::new();
        let mut stderr = tree.child.stderr.take().unwrap();
        let started = tokio::time::Instant::now();
        let mut merging = false;
        let switched = {
            let read_errors = stderr.read_to_end(&mut errors);
            tokio::pin!(read_errors);
            let mut errors_open = true;
            let mut tick = tokio::time::interval(Duration::from_millis(500));
            loop {
                tokio::select! {
                    line = lines.next_line() => match line {
                        Ok(Some(line)) => {
                            if parts.line(&line) { step(Step::Progress); }
                            else if ["[Merger]", "[VideoRemuxer]", "[Fixup"].iter().any(|p| line.starts_with(p)) { merging = true; step(Step::Merging); }
                        }
                        _ => break false,
                    },
                    _ = &mut read_errors, if errors_open => errors_open = false,
                    _ = tick.tick() => if !merging && gentle() != slow && started.elapsed() > Duration::from_secs(3) { break true; },
                }
            }
        };
        if switched { drop(tree); tokio::time::sleep(Duration::from_millis(300)).await; continue; }
        let _ = stderr.read_to_end(&mut errors).await;
        let status = tree.child.wait().await.map_err(|e| Fail::other(e.to_string()))?;
        if !status.success() { return Err(page_error(&String::from_utf8_lossy(&errors))); }
        return finished_file(work).ok_or_else(|| Fail::unsupported("Die Seite liefert kein Video in einem Format, das QuickRec abspielen kann."));
    }
}

fn finished_file(work: &Path) -> Option<PathBuf> {
    crate::VIDEO_EXTENSIONS.iter().map(|ext| work.join(format!("video.{ext}"))).find(|p| p.metadata().is_ok_and(|m| m.len() > 0))
}

/// Die ganze Datei einmal lesen und die Länge mit der Angabe der Seite vergleichen. Eine Dateigröße nennt die Seite
/// für das zusammengefügte Video nicht, deshalb zählt hier die Spieldauer.
pub async fn verify(programs: &Programs, file: &Path, expected: Option<f64>, work: &Path) -> Result<(), Fail> {
    let args = ["-hide_banner", "-nostdin", "-v", "error", "-i", &file.display().to_string(), "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-f", "null", "-progress", "pipe:1", "-"].map(String::from);
    let mut tree = spawn(&programs.ffmpeg, &args, work)?;
    let (mut out, mut err) = (tree.child.stdout.take().unwrap(), tree.child.stderr.take().unwrap());
    let (mut text, mut errors) = (String::new(), Vec::new());
    let (_, _, status) = tokio::join!(out.read_to_string(&mut text), err.read_to_end(&mut errors), tree.child.wait());
    let incomplete = || Fail::network("Das geladene Video ist unvollständig oder beschädigt.");
    if !status.is_ok_and(|s| s.success()) || !errors.is_empty() {
        eprintln!("Prüfung des Downloads: {}", String::from_utf8_lossy(&errors));
        return Err(incomplete());
    }
    if long_enough(played_seconds(&text), expected) { Ok(()) } else { Err(incomplete()) }
}

fn long_enough(actual: Option<f64>, expected: Option<f64>) -> bool {
    match (actual, expected) {
        (Some(actual), Some(expected)) => actual + (expected * 0.02).max(2.0) >= expected,
        (None, Some(_)) => false,
        _ => true,
    }
}

/// Meldung von yt-dlp (englisch) in einen Fehler mit nächstem Schritt übersetzen
pub fn page_error(stderr: &str) -> Fail {
    let line = stderr.lines().rev().find(|l| l.starts_with("ERROR:")).unwrap_or(stderr).to_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| line.contains(n));
    if has(&["confirm your age", "age-restricted", "age restricted", "age verification", "inappropriate for some users"]) { return Fail::age(); }
    if has(&["drm"]) { return Fail::drm(); }
    if has(&["not a bot"]) { return Fail::login("Die Seite verlangt gerade eine Anmeldung, um automatische Zugriffe auszuschließen."); }
    if has(&["private video", "login", "log in", "logged-in", "sign in", "members-only", "join this channel", "registered users", "requires authentication", "password", "--cookies", "http error 401"]) {
        return Fail::login("Dieses Video ist nur nach einer Anmeldung zu sehen.");
    }
    if has(&["unsupported url", "no video formats", "requested format is not available", "no video could be found", "no media found"]) { return Fail::unsupported("Diese Seite wird nicht unterstützt."); }
    if has(&["no space left", "errno 28", "winerror 112"]) { return Fail::space(None); }
    if has(&["unavailable", "not available", "removed", "terminated", "no longer", "does not exist", "premieres in", "not found", "http error 404", "http error 410", "in your country", "geo"]) { return Fail::unavailable(); }
    if has(&["getaddrinfo", "timed out", "timeout", "connection", "network", "http error 5", "http error 429", "ssl", "incomplete", "transporterror", "fragment"]) { return Fail::network("Die Verbindung zur Seite ist abgebrochen."); }
    if has(&["http error 403"]) { return Fail::refused(); }
    eprintln!("yt-dlp: {}", line.chars().take(400).collect::<String>());
    Fail::other("Das Video konnte nicht geladen werden.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn page_errors_name_the_cause() {
        for (text, code) in [
            ("ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.", "age"),
            ("ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies-from-browser", "login"),
            ("ERROR: [youtube] x: Private video. Sign in if you've been granted access", "login"),
            ("ERROR: [youtube] x: Video unavailable. This video has been removed by the uploader", "unavailable"),
            ("ERROR: Unsupported URL: https://example.com/", "unsupported"),
            ("ERROR: [generic] The requested site is known to use DRM protection.", "drm"),
            ("WARNING: x\nERROR: unable to download video data: [Errno 28] No space left on device", "space"),
            ("ERROR: [youtube] x: Unable to download webpage: [Errno 11001] getaddrinfo failed", "network"),
            ("ERROR: unable to download video data: HTTP Error 403: Forbidden", "unavailable"),
            ("ERROR: etwas völlig anderes", "other"),
        ] {
            let fail = page_error(text);
            assert_eq!(fail.code, code, "{text}");
            assert!(!fail.message.is_empty() && !fail.hint.is_empty());
        }
    }

    #[test]
    fn page_info_gives_title_size_and_rejects_lists_and_live() {
        let page = parse_info(&json!({"_type":"video","title":" Test ","duration":12.5,"ext":"mp4","requested_formats":[{"ext":"mp4","filesize":100},{"ext":"m4a","filesize_approx":20.7}]})).unwrap();
        assert_eq!((page.title.as_deref(), page.duration, page.best.size, page.best.ext.as_deref()), (Some("Test"), Some(12.5), Some(120), Some("mp4")));
        assert!(page.choices.is_empty() && page.choose(Some(720)) == &page.best);
        // Eine Teilgröße fehlt: lieber keine Angabe als eine falsche.
        assert_eq!(parse_info(&json!({"title":"x","requested_formats":[{"filesize":100},{}]})).unwrap().best.size, None);
        for bad in [json!({"_type":"playlist"}), json!({"is_live":true}), json!({"live_status":"is_upcoming"})] { assert_eq!(parse_info(&bad).unwrap_err().code, "unsupported"); }
    }

    /// Formate wie von yt-dlp: sortiert, das beste zuletzt
    fn sample() -> Value {
        let video = |id: &str, w: u32, h: u32, codec: &str, ext: &str, size: u64| json!({"format_id":id,"width":w,"height":h,"vcodec":codec,"acodec":"none","ext":ext,"filesize":size,"protocol":"https","url":format!("https://x.de/{id}"),"http_headers":{"User-Agent":"y"}});
        let sound = json!({"format_id":"140","vcodec":"none","acodec":"mp4a","ext":"m4a","filesize":10,"protocol":"https","url":"https://x.de/140","available_at":5});
        let mut both = video("18", 640, 360, "avc1", "mp4", 25); both["acodec"] = json!("mp4a");
        let list = video("hls", 2560, 1440, "vp9", "mp4", 0);
        let mut list = list; list["protocol"] = json!("m3u8_native"); list["filesize"] = Value::Null;
        let mut locked = video("drm", 3840, 2160, "avc1", "mp4", 9); locked["has_drm"] = json!(true);
        let best = video("299", 1920, 1080, "avc1", "mp4", 90);
        json!({"title":"x","formats":[{"format_id":"sb0","vcodec":"none","acodec":"none","height":90}, sound, video("396", 640, 360, "av01", "mp4", 7), both,
            video("247", 1280, 720, "vp9", "webm", 44), video("136", 1280, 720, "avc1", "mp4", 25), video("303", 1920, 1080, "vp9", "webm", 200), best, list, locked], "requested_formats":[best, sound]})
    }

    #[test]
    fn every_resolution_is_offered_once_with_its_best_format() {
        let page = parse_info(&sample()).unwrap();
        let seen: Vec<_> = page.choices.iter().map(|c| (c.height, c.format.as_str(), c.size, c.files.len())).collect();
        assert_eq!(seen, [(1440, "hls+140", None, 0), (1080, "299+140", Some(100), 2), (720, "136+140", Some(35), 2), (360, "18", Some(25), 1)]);
        assert_eq!(page.choices[1].files[1].from, 5);
        for (wish, height) in [(Some(2160), 1440), (Some(1080), 1080), (Some(480), 360), (Some(144), 360), (None, 1080)] { assert_eq!(page.choose(wish).height, height, "{wish:?}"); }
    }

    #[test]
    fn upright_videos_are_named_by_their_short_side() {
        assert_eq!(resolution(&json!({"width":1080,"height":1920})), 1080);
        assert_eq!((resolution(&json!({"height":480})), resolution(&json!({"width":5}))), (480, 0));
    }

    #[test]
    fn progress_adds_picture_and_sound() {
        let parts = Parts::default();
        assert!(parts.line("QR|137|50|100|NA") && parts.line("QR|140|5|NA|20.4") && !parts.line("[Merger] x"));
        assert_eq!(parts.sum(), (55, 120));
        parts.line("QR|137|100|100|NA");
        assert_eq!(parts.sum().0, 105);
    }

    #[test]
    fn shortened_videos_are_noticed() {
        assert!(long_enough(Some(99.0), Some(100.0)) && long_enough(Some(1.0), None));
        assert!(!long_enough(Some(60.0), Some(100.0)) && !long_enough(None, Some(100.0)));
    }

    #[test]
    #[cfg(windows)]
    fn closing_the_job_ends_child_processes_too() {
        tauri::async_runtime::block_on(async {
            let dir = std::env::temp_dir();
            let ping = |n: &str| ["/c", "ping", "-n", n, "127.0.0.1"].map(String::from);
            let mut tree = spawn(Path::new("cmd.exe"), &ping("30"), &dir).unwrap();
            let mut out = tree.child.stdout.take().unwrap();
            tokio::time::sleep(Duration::from_millis(500)).await;
            drop(tree);
            // Die Leitung schließt erst, wenn auch das Kind `ping` weg ist.
            let mut rest = Vec::new();
            tokio::time::timeout(Duration::from_secs(5), out.read_to_end(&mut rest)).await.expect("Kindprozess läuft weiter").unwrap();
        });
    }
}
