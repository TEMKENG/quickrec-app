// Videos aus Internet-Links laden: direkte Dateien (direct.rs) und Videoseiten über yt-dlp (page.rs).
//
// Regeln: Im Aufnahmeordner erscheint nur ein vollständiges Video; bis dahin liegt alles in `.quickrec-link-*`.
// Aufnahmen haben Vorrang: Läuft eine Aufnahme oder Transkription, wird gebremst und nichts Neues begonnen.
// Die App prüft keine Rechte am Inhalt und umgeht keine Anmeldung, Altersprüfung oder Kopiersperre.

mod direct;
mod page;
mod tools;

use futures_util::{future::{BoxFuture, Shared}, FutureExt};
use reqwest::Url;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::{atomic::{AtomicBool, AtomicU64, Ordering}, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{watch, OwnedSemaphorePermit, Semaphore};
use tools::{blocking, Found, Tools};

/// So viele Downloads laufen gleichzeitig, weitere warten.
const MAX_ACTIVE: usize = 3;
/// Verbindungen je direktem Download
const CONNECTIONS: usize = 4;
/// Gleichzeitige Fragmente je Seitendownload
const FRAGMENTS: usize = 4;
/// Höchstens so viele Bytes je Sekunde und Download, solange aufgenommen oder transkribiert wird
const GENTLE_RATE: u64 = 1_500_000;
/// Bleibt immer frei, damit eine Aufnahme nicht an der vollen Platte scheitert.
const RESERVE: u64 = 500_000_000;
/// So lange wird versucht, einen Arbeitsordner zu entfernen.
const CLEAN_UP: Duration = Duration::from_secs(8);
const WORK_PREFIX: &str = ".quickrec-link-";

/* ---------- Fehler: Ursache, Satz für den Nutzer, nächster Schritt ---------- */
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Fail { code: &'static str, message: String, hint: String }

impl Fail {
    fn new(code: &'static str, message: impl Into<String>, hint: impl Into<String>) -> Self { Self { code, message: message.into(), hint: hint.into() } }
    fn invalid() -> Self { Self::new("invalid", "Das ist kein gültiger Link.", "Füge die vollständige Adresse ein, sie beginnt mit https://.") }
    fn unsupported(message: &str) -> Self { Self::new("unsupported", message, "Nimm den Link zu einem einzelnen Video oder direkt zu einer Videodatei (MP4, WebM, MOV, M4V, MKV).") }
    fn login(message: &str) -> Self { Self::new("login", message, "QuickRec meldet sich nirgends an. Nimm ein öffentlich zugängliches Video.") }
    fn age() -> Self { Self::new("age", "Dieses Video hat eine Altersbeschränkung.", "QuickRec umgeht keine Altersprüfung. Sieh es dir auf der Seite selbst an.") }
    fn drm() -> Self { Self::new("drm", "Dieses Video ist kopiergeschützt.", "QuickRec umgeht keinen Kopierschutz.") }
    fn unavailable() -> Self { Self::new("unavailable", "Dieses Video ist nicht verfügbar.", "Öffne den Link im Browser und prüfe, ob es das Video dort noch gibt.") }
    fn refused() -> Self { Self::new("unavailable", "Der Server verweigert den Zugriff.", "Der Link ist vielleicht abgelaufen. Kopiere ihn neu von der Seite.") }
    fn changed() -> Self { Self::new("changed", "Die Datei wurde auf dem Server inzwischen geändert.", "Starte den Download neu.") }
    fn network(message: &str) -> Self { Self::new("network", message, "Prüfe die Internetverbindung und versuche es noch einmal.") }
    fn space(need: Option<(u64, u64)>) -> Self {
        let gb = |bytes: u64| format!("{:.1} GB", bytes as f64 / 1e9).replace('.', ",");
        Self::new("space", match need {
            Some((need, free)) => format!("Der Speicherplatz reicht nicht: {} nötig, {} frei.", gb(need), gb(free)),
            None => "Der Speicherplatz ist während des Downloads ausgegangen.".into(),
        }, "Gib Speicherplatz frei oder wähle in den Einstellungen einen anderen Speicherort.")
    }
    fn tools(detail: String) -> Self { Self::new("tools", format!("Die Zusatzprogramme für Videoseiten sind nicht bereit: {detail}"), "Prüfe die Internetverbindung und starte die Einrichtung erneut.") }
    fn missing(names: &[&str]) -> Self { Self::new("tools", format!("Für Videoseiten fehlt noch: {}.", names.join(", ")), "Installiere es hier im Dialog. Danach prüft QuickRec den Link von selbst.") }
    fn preparing() -> Self { Self::new("tools", "Die Zusatzprogramme für Videoseiten werden gerade eingerichtet.", "Das dauert einen Moment. Danach prüft QuickRec den Link von selbst.") }
    fn rights() -> Self { Self::new("rights", "Die Bestätigung der Rechte fehlt.", "Bestätige, dass du die Rechte am Inhalt hast oder ihn laden darfst.") }
    fn title() -> Self { Self::new("title", "Es fehlt ein Titel.", "Gib einen Titel für das Video ein.") }
    fn too_early() -> Self { Self::new("early", "Vom bisher geladenen Teil lässt sich noch nichts abspielen.", "Bei manchen Videos steht das Inhaltsverzeichnis erst am Dateiende. Lade weiter und versuche es dann noch einmal.") }
    fn cancelled() -> Self { Self::new("cancelled", "Der Download wurde abgebrochen.", "Starte ihn bei Bedarf neu.") }
    fn other(message: String) -> Self { Self::new("other", message, "Versuche es noch einmal. Bleibt der Fehler, nimm einen anderen Link.") }
}

/* ---------- Quelle erkennen ---------- */
#[derive(Clone, Debug)]
enum Source {
    Direct { url: Url, name: Option<String>, ext: &'static str, size: Option<u64>, resumable: bool },
    /// Ohne `page` läuft die Auswertung noch. `height` ist die gewünschte Auflösung, ohne Angabe die beste.
    Page { url: Url, page: Option<Box<page::Page>>, height: Option<u32> },
}

#[derive(Serialize, Debug)]
pub struct Quality { height: u32, size: Option<u64> }

#[derive(Serialize, Debug)]
pub struct LinkInfo { kind: &'static str, site: String, name: Option<String>, size: Option<u64>, ext: Option<String>, needs_title: bool, resumable: bool, duration: Option<f64>, qualities: Vec<Quality> }

impl Source {
    fn url(&self) -> &Url { match self { Source::Direct { url, .. } | Source::Page { url, .. } => url } }
    fn choice(&self) -> Option<&page::Choice> { match self { Source::Page { page: Some(page), height, .. } => Some(page.choose(*height)), _ => None } }
    fn size(&self) -> Option<u64> { match self { Source::Direct { size, .. } => *size, _ => self.choice()?.size } }
    /// Platzbedarf; beim Zusammenfügen von Bild und Ton liegen die Teile und das fertige Video kurz nebeneinander.
    fn space(&self) -> u64 { self.size().unwrap_or(0) * if matches!(self, Source::Page { .. }) { 2 } else { 1 } }
    fn info(&self) -> LinkInfo {
        let (site, size) = (site_name(self.url()), self.size());
        match self {
            Source::Direct { name, ext, resumable, .. } => LinkInfo { kind: "direct", site, size, needs_title: name.is_none(), name: name.clone(), ext: Some(ext.to_string()), resumable: *resumable, duration: None, qualities: vec![] },
            Source::Page { page, .. } => LinkInfo {
                kind: "page", site, size, needs_title: true, name: page.as_ref().and_then(|p| p.title.as_deref()).and_then(safe_name), ext: self.choice().and_then(|c| c.ext.clone()), resumable: true,
                duration: page.as_ref().and_then(|p| p.duration),
                qualities: page.iter().flat_map(|p| &p.choices).map(|c| Quality { height: c.height, size: c.size }).collect(),
            },
        }
    }
}

fn site_name(url: &Url) -> String {
    if is_youtube(url.as_str()) { return "YouTube".into(); }
    url.host_str().unwrap_or_default().trim_start_matches("www.").to_string()
}

fn on_host(url: &Url, hosts: &[&str]) -> bool {
    let host = url.host_str().unwrap_or_default();
    hosts.iter().any(|known| host == *known || host.strip_suffix(known).is_some_and(|rest| rest.ends_with('.')))
}

fn is_youtube(url: &str) -> bool { Url::parse(url).is_ok_and(|url| on_host(&url, &["youtube.com", "youtu.be", "youtube-nocookie.com"])) }

fn parse_url(text: &str) -> Result<Url, Fail> {
    let text = text.trim();
    let url = match Url::parse(text) {
        Ok(url) => url,
        // „youtu.be/…“ ohne https://
        Err(_) if text.split('/').next().is_some_and(|host| host.contains('.') && !host.contains(char::is_whitespace)) => Url::parse(&format!("https://{text}")).map_err(|_| Fail::invalid())?,
        Err(_) => return Err(Fail::invalid()),
    };
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none_or(str::is_empty) { return Err(Fail::invalid()); }
    if !url.username().is_empty() || url.password().is_some() { return Err(Fail::login("Der Link enthält Anmeldedaten.")); }
    Ok(url)
}

/// Bekannte Videoseiten: ohne Netzwerk erkennbar, dass yt-dlp zuständig ist.
fn known_page(url: &Url) -> bool {
    on_host(url, &["youtube.com", "youtu.be", "youtube-nocookie.com", "vimeo.com", "dailymotion.com", "dai.ly", "twitch.tv", "tiktok.com", "instagram.com",
        "facebook.com", "fb.watch", "x.com", "twitter.com", "reddit.com", "ardmediathek.de", "zdf.de", "arte.tv"])
}

/// Titel eines YouTube-Videos über die öffentliche oEmbed-Schnittstelle: eine kleine Anfrage, lange vor der Auswertung da
async fn quick_title(url: &Url) -> Option<String> {
    if !is_youtube(url.as_str()) { return None; }
    let mut ask = Url::parse("https://www.youtube.com/oembed?format=json").ok()?;
    ask.query_pairs_mut().append_pair("url", url.as_str());
    let answer = direct::client().ok()?.get(ask).timeout(Duration::from_secs(5)).send().await.ok()?.error_for_status().ok()?;
    safe_name(answer.json::<serde_json::Value>().await.ok()?["title"].as_str()?)
}

/// Dateiname im URL-Pfad → (Name ohne Endung, Endung)
fn path_name(url: &Url) -> Option<(String, String)> {
    let file = crate::transcribe::uri_decode(url.path_segments()?.next_back()?);
    let (stem, ext) = file.rsplit_once('.')?;
    if ext.is_empty() || ext.len() > 5 || !ext.bytes().all(|b| b.is_ascii_alphanumeric()) { return None; }
    Some((safe_name(stem)?, ext.to_ascii_lowercase()))
}

/// Als Windows-Dateiname brauchbar machen; bleibt nichts übrig, fragt der Dialog nach einem Titel.
fn safe_name(name: &str) -> Option<String> {
    if !name.chars().any(char::is_alphanumeric) { return None; }
    let name = crate::clean(name).trim_end_matches(['.', ' ']).to_string();
    let base = name.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    let numbered = |p: &str| base.strip_prefix(p).is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit());
    if matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL") || numbered("COM") || numbered("LPT") { return Some(format!("Video {name}")); }
    Some(name)
}

enum Kind { File(&'static str), Page, No }

fn kind_of(content_type: &str, path_ext: Option<&str>) -> Kind {
    let from_path = crate::VIDEO_EXTENSIONS.into_iter().find(|ext| Some(*ext) == path_ext);
    match content_type {
        "text/html" | "application/xhtml+xml" | "application/vnd.apple.mpegurl" | "application/x-mpegurl" | "application/dash+xml" => Kind::Page,
        "video/mp4" => Kind::File(from_path.unwrap_or("mp4")),
        "video/webm" => Kind::File(from_path.unwrap_or("webm")),
        "video/quicktime" => Kind::File(from_path.unwrap_or("mov")),
        "video/x-m4v" => Kind::File(from_path.unwrap_or("m4v")),
        "video/x-matroska" | "video/matroska" => Kind::File(from_path.unwrap_or("mkv")),
        "" | "application/octet-stream" | "binary/octet-stream" | "application/mp4" | "application/force-download" => from_path.map_or(Kind::No, Kind::File),
        other if other.starts_with("video/") => from_path.map_or(Kind::No, Kind::File),
        _ => Kind::No,
    }
}

/* ---------- Downloads ---------- */
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Phase { Preparing, Waiting, Running, Finishing, Done, Failed, Cancelled }

#[derive(Serialize, Clone, Debug)]
pub struct LinkDownload {
    id: u64, title: String, site: String, kind: &'static str, height: Option<u32>, state: Phase, done: u64, total: Option<u64>, speed: u64, eta: Option<u64>,
    gentle: bool, error: Option<Fail>, path: Option<String>,
}

struct Job {
    id: u64,
    source: Mutex<Source>,
    /// Der Nutzer hat keinen Titel angegeben: Der Titel der Seite ersetzt den vorläufigen.
    untitled: bool,
    dir: PathBuf,
    work: PathBuf,
    view: Mutex<LinkDownload>,
    cancel: watch::Sender<bool>,
    /// Ein Lauf ist unterwegs oder räumt noch auf.
    active: AtomicBool,
    /// Hält den Arbeitsordner belegt, damit ihn keine zweite QuickRec-Instanz als Rest wegräumt.
    lock: Mutex<Option<File>>,
    /// Platz unter den gleichzeitigen Downloads; frei erst, wenn der Endzustand feststeht
    slot: Mutex<Option<OwnedSemaphorePermit>>,
    have: direct::Have,
    pair: page::Pair,
    parts: page::Parts,
    /// Der schnelle Weg hat nicht geklappt, yt-dlp lädt selbst.
    by_yt_dlp: AtomicBool,
    /// Die Adressen wurden schon einmal neu geholt.
    renewed: AtomicBool,
    /// Zuletzt abgelegter Teil: so viele Bytes, diese Datei, so viele Sekunden
    partial: tokio::sync::Mutex<Option<(u64, PathBuf, f64)>>,
}

#[derive(Serialize, Debug)]
pub struct Partial { path: String, seconds: f64 }

/// Laufende oder fertige Auswertung eines Links. Dialog und Download können gemeinsam darauf warten; lässt der
/// letzte sie fallen, endet auch yt-dlp.
type Inspection = Shared<BoxFuture<'static, Result<Source, Fail>>>;

/// Was die Downloads von der App brauchen; in Tests ersetzt.
struct Hooks {
    gentle: Box<dyn Fn() -> bool + Send + Sync>,
    changed: Box<dyn Fn(&LinkDownload) + Send + Sync>,
    free: Box<dyn Fn(&Path) -> Option<u64> + Send + Sync>,
}

pub struct Core {
    jobs: Mutex<BTreeMap<u64, Arc<Job>>>,
    next: AtomicU64,
    slots: Arc<Semaphore>,
    closing: AtomicBool,
    publishing: Mutex<()>,
    /// Zuletzt geprüfter Link, damit der Start die Seite nicht noch einmal auslesen muss
    inspected: Mutex<Option<(Url, Inspection, Instant)>>,
    /// Zählt Prüfungen; eine neue beendet die vorige.
    inspection: watch::Sender<u64>,
    tools: Arc<Tools>,
    hooks: Hooks,
}

pub struct Downloads(pub Arc<Core>);

impl Core {
    fn new(tools: Tools, hooks: Hooks) -> Arc<Self> {
        Arc::new(Self {
            jobs: Mutex::default(), next: AtomicU64::new(1), slots: Arc::new(Semaphore::new(MAX_ACTIVE)), closing: AtomicBool::new(false), publishing: Mutex::default(),
            inspected: Mutex::default(), inspection: watch::Sender::new(0), tools: Arc::new(tools), hooks,
        })
    }

    async fn inspect(&self, text: &str) -> Result<Source, Fail> {
        let url = parse_url(text)?;
        let mut newer = self.inspection.subscribe();
        self.inspection.send_modify(|n| *n += 1);
        newer.mark_unchanged();
        let inspection = self.inspection_of(&url);
        tokio::select! { result = inspection => result, _ = newer.changed() => Err(Fail::cancelled()) }
    }

    /// Auswertung dieses Links: die vorhandene, solange sie gilt, sonst eine neue
    fn inspection_of(&self, url: &Url) -> Inspection {
        let mut inspected = self.inspected.lock().unwrap();
        if let Some((seen, inspection, at)) = inspected.as_ref() {
            if seen == url && at.elapsed() < Duration::from_secs(600) && !matches!(inspection.peek(), Some(Err(_))) { return inspection.clone(); }
        }
        let inspection = recognize(self.tools.clone(), url.clone(), self.next.fetch_add(1, Ordering::SeqCst)).boxed().shared();
        *inspected = Some((url.clone(), inspection.clone(), Instant::now()));
        inspection
    }

    /// Eine unfertige Auswertung vergessen. Wartet sonst niemand darauf, endet sie damit.
    fn forget_unfinished(&self) {
        let mut inspected = self.inspected.lock().unwrap();
        if inspected.as_ref().is_some_and(|(_, inspection, _)| inspection.peek().is_none()) { *inspected = None; }
    }

    fn check_space(&self, dir: &Path, source: &Source, except: u64) -> Result<(), Fail> {
        let others: u64 = self.jobs.lock().unwrap().values().filter(|j| j.id != except && j.active.load(Ordering::SeqCst))
            .map(|j| j.source.lock().unwrap().space().saturating_sub(j.view.lock().unwrap().done)).sum();
        let need = source.space() + others + RESERVE;
        match (self.hooks.free)(dir) { Some(free) if free < need => Err(Fail::space(Some((need, free)))), _ => Ok(()) }
    }

    async fn start(self: &Arc<Self>, dir: PathBuf, text: &str, title: Option<String>, height: Option<u32>, rights: bool) -> Result<u64, Fail> {
        if !rights { return Err(Fail::rights()); }
        let url = parse_url(text)?;
        let ready = self.inspected.lock().unwrap().as_ref().filter(|(seen, _, at)| *seen == url && at.elapsed() < Duration::from_secs(600)).and_then(|(_, inspection, _)| inspection.peek().cloned());
        let mut source = match ready {
            Some(Ok(source)) => source,
            // Die Art der Quelle steht fest. Der Download wertet die Seite selbst fertig aus, statt den Nutzer warten zu lassen.
            _ if known_page(&url) => { programs(&self.tools).await?; Source::Page { url, page: None, height } }
            _ => self.inspect(text).await?,
        };
        if let Source::Page { height: wish, .. } = &mut source { *wish = height; }
        let info = source.info();
        let evaluated = !matches!(source, Source::Page { page: None, .. });
        // Videoseiten nennen selbst einen Titel; nur bei Dateien ohne Namen muss der Nutzer einen eingeben.
        let page = info.kind == "page";
        let title = title.as_deref().and_then(safe_name).or(if info.needs_title && !page { None } else { info.name });
        let untitled = title.is_none() && !evaluated;
        let title = title.or(page.then(|| format!("Video von {}", info.site))).ok_or_else(Fail::title)?;
        fs::create_dir_all(&dir).map_err(|e| Fail::other(format!("Der Aufnahmeordner ist nicht nutzbar: {e}")))?;
        self.check_space(&dir, &source, 0)?;
        if self.closing.load(Ordering::SeqCst) { return Err(Fail::cancelled()); }
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let job = Arc::new(Job {
            id, untitled, work: dir.join(format!("{WORK_PREFIX}{}-{id}", std::process::id())), dir,
            view: Mutex::new(LinkDownload { id, title, site: info.site, kind: info.kind, height: source.choice().map(|c| c.height).filter(|h| *h > 0), state: Phase::Waiting, done: 0, total: info.size, speed: 0, eta: None, gentle: false, error: None, path: None }),
            source: Mutex::new(source), cancel: watch::Sender::new(false), active: AtomicBool::new(true), lock: Mutex::default(), slot: Mutex::default(), have: Default::default(), pair: Default::default(), parts: Default::default(), by_yt_dlp: AtomicBool::new(false), renewed: AtomicBool::new(false), partial: Default::default(),
        });
        self.jobs.lock().unwrap().insert(id, job.clone());
        self.launch(job);
        Ok(id)
    }

    fn launch(self: &Arc<Self>, job: Arc<Job>) {
        let core = self.clone();
        self.update(&job, |v| { v.state = Phase::Waiting; v.error = None; });
        tauri::async_runtime::spawn(async move {
            let mut cancel = job.cancel.subscribe();
            let result = tokio::select! { biased; _ = cancel.wait_for(|c| *c) => Err(Fail::cancelled()), r = core.work(&job) => r };
            match result {
                Ok(path) => {
                    job.clean_up().await;
                    core.update(&job, |v| { v.state = Phase::Done; v.done = v.total.unwrap_or(v.done); v.path = Some(path.to_string_lossy().into()); });
                }
                Err(fail) if fail.code == "cancelled" => {
                    if matches!(*job.source.lock().unwrap(), Source::Page { page: None, .. }) { core.forget_unfinished(); }
                    job.clean_up().await;
                    core.jobs.lock().unwrap().remove(&job.id);
                    core.update(&job, |v| v.state = Phase::Cancelled);
                }
                Err(fail) => {
                    // Nur wo „Fortsetzen“ etwas bringt, bleiben die geladenen Teile liegen.
                    if !matches!(fail.code, "network" | "space") { job.clean_up().await; }
                    core.update(&job, |v| { v.state = Phase::Failed; v.error = Some(fail); });
                }
            }
            job.slot.lock().unwrap().take();
            job.active.store(false, Ordering::SeqCst);
        });
    }

    fn update(&self, job: &Job, change: impl FnOnce(&mut LinkDownload)) {
        let view = {
            let mut view = job.view.lock().unwrap();
            change(&mut view);
            if view.state != Phase::Running { view.speed = 0; view.eta = None; }
            view.gentle = matches!(view.state, Phase::Waiting | Phase::Running) && (self.hooks.gentle)();
            view.clone()
        };
        (self.hooks.changed)(&view);
    }

    /// Auswertung abwarten, falls der Download schon vorher gestartet wurde
    async fn evaluate(&self, job: &Job) -> Result<(), Fail> {
        let url = match &*job.source.lock().unwrap() { Source::Page { url, page: None, .. } => url.clone(), _ => return Ok(()) };
        self.update(job, |v| v.state = Phase::Preparing);
        let Source::Page { page: Some(page), .. } = self.inspection_of(&url).await? else { return Err(Fail::unsupported("Diese Seite wird nicht unterstützt.")) };
        let (title, source) = (page.title.as_deref().and_then(safe_name), {
            let mut source = job.source.lock().unwrap();
            if let Source::Page { page: mine, .. } = &mut *source { *mine = Some(page); }
            source.clone()
        });
        self.check_space(&job.dir, &source, job.id)?;
        self.update(job, |v| {
            v.state = Phase::Waiting;
            v.total = source.size();
            v.height = source.choice().map(|c| c.height).filter(|h| *h > 0);
            if let Some(title) = title.filter(|_| job.untitled) { v.title = title; }
        });
        Ok(())
    }

    /// Die Seite noch einmal auswerten: Ihre Adressen gelten nur eine Weile.
    async fn renew(&self, job: &Job) -> Result<(), Fail> {
        let url = {
            let mut source = job.source.lock().unwrap();
            if let Source::Page { page, .. } = &mut *source { *page = None; }
            source.url().clone()
        };
        {
            let mut inspected = self.inspected.lock().unwrap();
            if inspected.as_ref().is_some_and(|(seen, ..)| *seen == url) { *inspected = None; }
        }
        self.evaluate(job).await
    }

    async fn work(&self, job: &Job) -> Result<PathBuf, Fail> {
        self.evaluate(job).await?;
        let mut source = job.source.lock().unwrap().clone();
        // Neue Downloads beginnen erst, wenn weder aufgenommen noch transkribiert wird.
        let free_slot = async {
            loop {
                while (self.hooks.gentle)() { tokio::time::sleep(Duration::from_millis(300)).await; }
                let slot = self.slots.clone().acquire_owned().await.map_err(|e| Fail::other(e.to_string()))?;
                if !(self.hooks.gentle)() { break Ok::<_, Fail>(slot); }
            }
        };
        tokio::pin!(free_slot);
        let mut tick = tokio::time::interval(Duration::from_millis(500));
        let slot = loop {
            tokio::select! {
                slot = &mut free_slot => break slot?,
                // Den Grund des Wartens aktuell halten
                _ = tick.tick() => {
                    let shown = job.view.lock().unwrap().gentle;
                    if (self.hooks.gentle)() != shown { self.update(job, |_| {}); }
                }
            }
        };
        *job.slot.lock().unwrap() = Some(slot);
        self.check_space(&job.dir, &source, job.id)?;
        job.open()?;
        self.update(job, |v| v.state = Phase::Running);
        let gentle = || (self.hooks.gentle)();
        let (file, ext) = match &mut source {
            Source::Direct { url, ext, .. } => {
                let client = direct::client()?;
                // Neu anfragen: Seit der Prüfung kann Zeit vergangen sein, und beim Fortsetzen zählt die aktuelle Fassung.
                let probe = direct::probe(&client, url).await?;
                self.update(job, |v| v.total = probe.size);
                let file = job.work.join("video.part");
                self.watch(job, || (job.have.total(), probe.size), direct::download(&client, &probe, &file, &job.have, &gentle, &|| true)).await?;
                (file, ext.to_string())
            }
            Source::Page { page, height, .. } => {
                let unread = || Fail::other("Die Seite wurde nicht ausgewertet.".into());
                let programs = programs(&self.tools).await?;
                let step = |step| if let page::Step::Merging = step { self.update(job, |v| v.state = Phase::Finishing) };
                let mut file = None;
                while file.is_none() && !job.by_yt_dlp.load(Ordering::SeqCst) {
                    let choice = page.as_ref().ok_or_else(unread)?.choose(*height);
                    match self.watch(job, || (job.pair.total(), choice.size), page::fast(&programs, choice, &job.work, &job.pair, &gentle, &step)).await {
                        Ok(Some(done)) => file = Some(done),
                        Ok(None) => break,
                        Err(fail) if matches!(fail.code, "network" | "space") => return Err(fail),
                        // Abgelaufene oder abgelehnte Adressen: einmal neue holen. Geladene Teile gelten weiter.
                        Err(fail) if fail.code == "unavailable" && !job.renewed.swap(true, Ordering::SeqCst) => {
                            eprintln!("Adressen werden neu geholt.");
                            self.renew(job).await?;
                            if let Source::Page { page: fresh, .. } = &*job.source.lock().unwrap() { *page = fresh.clone(); }
                            self.update(job, |v| v.state = Phase::Running);
                        }
                        Err(fail) => { eprintln!("Schneller Weg nicht möglich: {}", fail.message); break; }
                    }
                }
                let page = page.as_ref().ok_or_else(unread)?;
                let choice = page.choose(*height);
                let file = match file {
                    Some(file) => file,
                    None => {
                        job.by_yt_dlp.store(true, Ordering::SeqCst);
                        for part in ["part0", "part1"] { let _ = fs::remove_file(job.work.join(part)); }
                        self.update(job, |v| v.state = Phase::Running);
                        let progress = || { let (done, total) = job.parts.sum(); (done, Some(total.max(choice.size.unwrap_or(0))).filter(|t| *t > 0)) };
                        self.watch(job, progress, page::download(&programs, &page.info, choice, &job.work, &gentle, &job.parts, &step)).await?
                    }
                };
                self.update(job, |v| v.state = Phase::Finishing);
                if let Err(fail) = page::verify(&programs, &file, page.duration, &job.work).await {
                    let _ = fs::remove_file(&file); // sonst hielte yt-dlp die Datei beim nächsten Versuch für fertig
                    return Err(fail);
                }
                let ext = file.extension().unwrap_or_default().to_string_lossy().into_owned();
                (file, ext)
            }
        };
        self.update(job, |v| v.state = Phase::Finishing);
        // Ab hier ohne Unterbrechung: Ein Abbruch kommt entweder vorher oder zu spät.
        let title = job.view.lock().unwrap().title.clone();
        let _one = self.publishing.lock().unwrap();
        publish(&file, &job.dir, &title, &ext)
    }

    /// Neben der Arbeit viermal pro Sekunde den Stand melden
    async fn watch<T>(&self, job: &Job, progress: impl Fn() -> (u64, Option<u64>), work: impl std::future::Future<Output = Result<T, Fail>>) -> Result<T, Fail> {
        tokio::pin!(work);
        let mut tick = tokio::time::interval(Duration::from_millis(250));
        let (mut last, mut at, mut speed) = (progress().0, Instant::now(), None::<f64>);
        let report = |speed: f64| self.update(job, |v| {
            let (done, total) = progress();
            v.done = total.map_or(done, |t| done.min(t));
            v.total = total;
            v.speed = speed as u64;
            v.eta = total.filter(|_| speed > 1000.0).map(|t| (t.saturating_sub(done) as f64 / speed).ceil() as u64);
        });
        loop {
            tokio::select! {
                result = &mut work => { report(0.0); return result; }
                _ = tick.tick() => {
                    let (done, seconds) = (progress().0, at.elapsed().as_secs_f64());
                    if seconds < 0.1 { continue; }
                    let now = done.saturating_sub(last) as f64 / seconds;
                    let smooth = speed.map_or(now, |old| old * 0.85 + now * 0.15);
                    (last, at, speed) = (done, Instant::now(), Some(smooth));
                    if job.view.lock().unwrap().state == Phase::Running { report(smooth); }
                }
            }
        }
    }

    /// Den bisher geladenen Anfang als eigenes Video in die Mediathek legen. Geht während des Ladens und nach einem
    /// Netzwerkabbruch; der Download selbst bleibt, wie er ist.
    async fn partial(&self, id: u64) -> Result<Partial, Fail> {
        let job = self.job(id).ok_or_else(Fail::cancelled)?;
        let mut last = job.partial.lock().await;
        let (starts, ext) = {
            let source = job.source.lock().unwrap();
            match &*source {
                Source::Direct { ext, .. } => (vec![(job.work.join("video.part"), job.have.prefix())], ext.to_string()),
                Source::Page { .. } => {
                    let wanted = source.choice().and_then(|c| c.ext.clone()).filter(|ext| crate::VIDEO_EXTENSIONS.contains(&ext.as_str())).unwrap_or("mkv".into());
                    (if job.by_yt_dlp.load(Ordering::SeqCst) { page::started_files(&job.work) } else { job.pair.starts(&job.work) }, wanted)
                }
            }
        };
        let bytes = starts.iter().map(|s| s.1).sum::<u64>();
        if let Some((_, path, seconds)) = last.as_ref().filter(|(seen, path, _)| *seen == bytes && path.is_file()) { return Ok(Partial { path: path.to_string_lossy().into(), seconds: *seconds }); }
        if bytes == 0 || starts.len() > 2 { return Err(Fail::too_early()); }
        let need = bytes + RESERVE;
        if let Some(free) = (self.hooks.free)(&job.dir).filter(|free| *free < need) { return Err(Fail::space(Some((need, free)))); }
        let tools = self.tools.clone();
        let ffmpeg = blocking(move || tools.find_all().into_iter().find(|t| t.name == "ffmpeg" && t.usable())).await?.ok_or_else(|| Fail::missing(&["ffmpeg"]))?;
        let file = job.work.join(format!("start.{ext}"));
        let seconds = page::playable_start(&ffmpeg.path, &starts, &file, &job.work).await?;
        let title = format!("{} (Teil)", job.view.lock().unwrap().title);
        let _one = self.publishing.lock().unwrap();
        let path = publish(&file, &job.dir, &title, &ext)?;
        *last = Some((bytes, path.clone(), seconds));
        Ok(Partial { path: path.to_string_lossy().into(), seconds })
    }

    fn job(&self, id: u64) -> Option<Arc<Job>> { self.jobs.lock().unwrap().get(&id).cloned() }

    fn retry(self: &Arc<Self>, id: u64) -> Result<(), Fail> {
        let job = self.job(id).ok_or_else(Fail::cancelled)?;
        if job.view.lock().unwrap().state != Phase::Failed || job.active.swap(true, Ordering::SeqCst) { return Ok(()); }
        job.renewed.store(false, Ordering::SeqCst);
        self.launch(job);
        Ok(())
    }

    /// Laufendes abbrechen oder Beendetes aus der Liste nehmen; in beiden Fällen bleibt kein Rest liegen.
    async fn remove(&self, id: u64) {
        let Some(job) = self.job(id) else { return };
        job.cancel.send_replace(true);
        while job.active.load(Ordering::SeqCst) { tokio::time::sleep(Duration::from_millis(20)).await; }
        if self.jobs.lock().unwrap().remove(&id).is_some() {
            job.clean_up().await;
            self.update(&job, |v| v.state = Phase::Cancelled);
        }
    }

    /// Beim Beenden: alles abbrechen und die Arbeitsordner entfernen. Die Fenster sind dabei schon ausgeblendet.
    /// Läuft in einem eigenen Thread: `quit` blockiert einen Arbeitsthread von tokio, und was von dort aufgeweckt wird,
    /// bliebe in dessen Warteschlange stecken, bis er wieder frei ist.
    pub fn shutdown(&self) { std::thread::scope(|scope| { scope.spawn(|| self.stop_all()); }); }

    fn stop_all(&self) {
        self.closing.store(true, Ordering::SeqCst);
        self.inspection.send_modify(|n| *n += 1);
        self.inspected.lock().unwrap().take();
        let jobs: Vec<_> = self.jobs.lock().unwrap().values().cloned().collect();
        for job in &jobs { job.cancel.send_replace(true); }
        let start = Instant::now();
        while jobs.iter().any(|j| j.active.load(Ordering::SeqCst)) && start.elapsed() < CLEAN_UP + Duration::from_secs(1) { std::thread::sleep(Duration::from_millis(20)); }
        // Fehlgeschlagene Downloads behalten ihre Teile zum Fortsetzen; jetzt gehen auch sie.
        for job in jobs.iter().filter(|j| !j.active.load(Ordering::SeqCst)) { job.lock.lock().unwrap().take(); if job.work.exists() { remove_dir(&job.work); } }
        // Eine abgebrochene Linkprüfung
        remove_inspections(&self.tools.dir, |name, _| name.starts_with(&format!("tmp-{}-", std::process::id())));
    }
}

async fn programs(tools: &Arc<Tools>) -> Result<tools::Programs, Fail> {
    let finder = tools.clone();
    blocking(move || finder.programs()).await?.map_err(|names| if tools.busy.load(Ordering::SeqCst) { Fail::preparing() } else { Fail::missing(&names) })
}

async fn recognize(tools: Arc<Tools>, url: Url, id: u64) -> Result<Source, Fail> {
    if !known_page(&url) {
        let probe = direct::probe(&direct::client()?, &url).await?;
        let name = path_name(&url).or_else(|| path_name(&probe.url));
        match kind_of(&probe.content_type, name.as_ref().map(|n| n.1.as_str())) {
            Kind::File(ext) => return Ok(Source::Direct { url, name: name.map(|n| n.0), ext, size: probe.size, resumable: probe.ranges }),
            Kind::No => return Err(Fail::unsupported("Hinter diesem Link steckt kein Video, das QuickRec abspielen kann.")),
            Kind::Page => {}
        }
    }
    let programs = programs(&tools).await?;
    // Eigener TEMP-Ordner: Ein yt-dlp vom PC entpackt sich vielleicht erst; nach einem Abbruch bliebe das liegen.
    let temp = TempDir(tools.dir.join(format!("tmp-{}-{id}", std::process::id())));
    fs::create_dir_all(&temp.0).map_err(|e| Fail::other(e.to_string()))?;
    let page = page::inspect(&programs, url.as_str(), &temp.0).await?;
    Ok(Source::Page { url, page: Some(Box::new(page)), height: None })
}

struct TempDir(PathBuf);
impl Drop for TempDir {
    fn drop(&mut self) {
        let dir = std::mem::take(&mut self.0);
        std::thread::spawn(move || remove_dir(&dir));
    }
}

/// Gerade beendete Prozesse geben ihre Dateien erst nach einem Moment frei. `lock` geht zuletzt: Bleibt doch etwas
/// liegen, erkennt der nächste Start den Ordner daran als eigenen.
fn remove_dir(dir: &Path) {
    let start = Instant::now();
    while start.elapsed() < CLEAN_UP {
        let mut empty = true;
        for entry in fs::read_dir(dir).into_iter().flatten().flatten().filter(|e| e.file_name() != "lock") {
            let path = entry.path();
            empty &= if entry.file_type().is_ok_and(|t| t.is_dir()) { fs::remove_dir_all(path) } else { fs::remove_file(path) }.is_ok();
        }
        if empty {
            match fs::remove_dir_all(dir) { Err(e) if e.kind() != std::io::ErrorKind::NotFound => {}, _ => return }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    eprintln!("Temporärer Ordner konnte nicht entfernt werden.");
}

impl Job {
    fn open(&self) -> Result<(), Fail> {
        fs::create_dir_all(&self.work).map_err(|e| Fail::other(format!("Der Aufnahmeordner ist nicht nutzbar: {e}")))?;
        let mut lock = self.lock.lock().unwrap();
        if lock.is_none() { *lock = Some(lock_file(&self.work.join("lock"), true).map_err(|e| Fail::other(e.to_string()))?); }
        Ok(())
    }
    async fn clean_up(&self) {
        self.lock.lock().unwrap().take();
        let work = self.work.clone();
        let _ = blocking(move || remove_dir(&work)).await;
    }
}

fn lock_file(path: &Path, create: bool) -> std::io::Result<File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create(create);
    #[cfg(windows)]
    { use std::os::windows::fs::OpenOptionsExt; options.share_mode(0); }
    options.open(path)
}

/// Reste nach einem Absturz entfernen. Nur eigene Ordner (mit `lock`), die keine andere Instanz gerade benutzt.
fn remove_leftovers(dir: &Path) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let ours = entry.file_name().to_string_lossy().starts_with(WORK_PREFIX) && entry.file_type().is_ok_and(|t| t.is_dir());
        if ours && lock_file(&entry.path().join("lock"), false).is_ok() { remove_dir(&entry.path()); }
    }
}

/// Entpackte Dateien von Linkprüfungen entfernen, die nicht mehr laufen
fn remove_inspections(tools: &Path, over: impl Fn(&str, Duration) -> bool) {
    for entry in fs::read_dir(tools).into_iter().flatten().flatten() {
        let age = entry.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).unwrap_or_default();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with("tmp-") && entry.file_type().is_ok_and(|t| t.is_dir()) && over(&name, age) { remove_dir(&entry.path()); }
    }
}

/// Fertige Datei unter freiem Namen in den Aufnahmeordner verschieben, ohne je etwas zu überschreiben
fn publish(file: &Path, dir: &Path, title: &str, ext: &str) -> Result<PathBuf, Fail> {
    let mut error = None;
    for _ in 0..20 {
        let target = crate::free_name(dir, title, ext, None);
        match move_new(file, &target) {
            Ok(()) => return Ok(target),
            // Name eben vergeben oder die Datei wird gerade vom Virenscanner gelesen
            Err(e) => { error = Some(e); std::thread::sleep(Duration::from_millis(50)); }
        }
    }
    Err(Fail::other(format!("Das Video konnte nicht in die Mediathek verschoben werden: {}", error.unwrap_or_default())))
}

#[cfg(windows)]
fn move_new(from: &Path, to: &Path) -> Result<(), String> {
    use windows::{core::HSTRING, Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS}};
    unsafe { MoveFileExW(&HSTRING::from(from), &HSTRING::from(to), MOVE_FILE_FLAGS(0)) }.map_err(|e| e.message().to_string())
}
#[cfg(not(windows))]
fn move_new(from: &Path, to: &Path) -> Result<(), String> { fs::rename(from, to).map_err(|e| e.to_string()) }

#[cfg(windows)]
fn free_space(dir: &Path) -> Option<u64> {
    use windows::{core::HSTRING, Win32::Storage::FileSystem::GetDiskFreeSpaceExW};
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(&HSTRING::from(dir), Some(&mut free), None, None) }.ok().map(|_| free)
}
#[cfg(not(windows))]
fn free_space(_: &Path) -> Option<u64> { None }

/* ---------- Anbindung an die App ---------- */
/// Nimmt die App gerade auf oder transkribiert sie? Eine belegte Sperre heißt: Es wird gerade geschrieben.
fn app_is_recording(app: &AppHandle) -> bool {
    app.state::<crate::Rec>().0.try_lock().map_or(true, |rec| rec.is_some())
        || app.state::<crate::transcribe::Job>().0.try_lock().map_or(true, |pid| pid.is_some())
}

pub fn setup(app: &AppHandle) {
    let (a, b) = (app.clone(), app.clone());
    let core = Core::new(Tools::new(app.path().app_local_data_dir().expect("AppData").join("link-tools"), tools::search_path()), Hooks {
        gentle: Box::new(move || app_is_recording(&a)),
        changed: Box::new(move |view| { let _ = b.emit("link-download", view); }),
        free: Box::new(free_space),
    });
    app.manage(Downloads(core.clone()));
    let (dir, tools) = (crate::rec_dir(app), core.tools.clone());
    tauri::async_runtime::spawn(async move {
        let _ = blocking(move || {
            remove_leftovers(&dir);
            // Eine Prüfung dauert höchstens 90 Sekunden; Älteres stammt von einem Absturz.
            remove_inspections(&tools.dir, |_, age| age > Duration::from_secs(600));
            // Selbsttests brauchen die Zusatzprogramme nicht.
            if std::env::var_os("QR_SELFTEST").is_some() { return; }
            // Jetzt nachsehen, was installiert ist: Später steht das Ergebnis im Dialog sofort da. Geladen wird nichts.
            std::thread::sleep(Duration::from_secs(3));
            tools.find_all();
        }).await;
    });
}

#[derive(Serialize, Clone)]
struct ToolsProgress { done: u64, total: u64, busy: bool }

async fn install_tools(app: &AppHandle, core: &Core) -> Result<(), Fail> {
    core.tools.install(|done, total, busy| { let _ = app.emit("link-tools", ToolsProgress { done, total, busy }); }).await
}

#[derive(Serialize)]
pub struct ToolsStatus { installed: bool, busy: bool,
    /// Downloadgröße dessen, was fehlt
    size: u64, tools: Vec<Found> }

#[derive(Serialize)]
pub struct Recognized { site: String, youtube: bool }

/// Ohne Netzwerk: Gehört der Link zu einer bekannten Videoseite?
#[tauri::command]
pub async fn link_recognize(url: String) -> Result<Option<Recognized>, Fail> {
    Ok(parse_url(&url).ok().filter(known_page).map(|url| Recognized { site: site_name(&url), youtube: is_youtube(url.as_str()) }))
}

#[tauri::command]
pub async fn link_title(url: String) -> Result<Option<String>, Fail> { Ok(quick_title(&parse_url(&url)?).await) }

#[tauri::command]
pub async fn link_inspect(downloads: State<'_, Downloads>, url: String) -> Result<LinkInfo, Fail> { Ok(downloads.0.inspect(&url).await?.info()) }

#[tauri::command]
pub async fn link_start(app: AppHandle, downloads: State<'_, Downloads>, url: String, title: Option<String>, height: Option<u32>, rights_confirmed: bool) -> Result<u64, Fail> {
    downloads.0.start(crate::rec_dir(&app), &url, title, height, rights_confirmed).await
}

#[tauri::command]
pub async fn link_cancel(downloads: State<'_, Downloads>, id: u64) -> Result<(), Fail> { downloads.0.remove(id).await; Ok(()) }

#[tauri::command]
pub async fn link_dismiss(downloads: State<'_, Downloads>, id: u64) -> Result<(), Fail> { downloads.0.remove(id).await; Ok(()) }

#[tauri::command]
pub async fn link_retry(downloads: State<'_, Downloads>, id: u64) -> Result<(), Fail> { downloads.0.retry(id) }

#[tauri::command]
pub async fn link_partial(downloads: State<'_, Downloads>, id: u64) -> Result<Partial, Fail> { downloads.0.partial(id).await }

#[tauri::command]
pub async fn link_downloads(downloads: State<'_, Downloads>) -> Result<Vec<LinkDownload>, Fail> {
    Ok(downloads.0.jobs.lock().unwrap().values().map(|job| job.view.lock().unwrap().clone()).collect())
}

#[tauri::command]
pub async fn link_tools_status(downloads: State<'_, Downloads>) -> Result<ToolsStatus, Fail> {
    let tools = downloads.0.tools.clone();
    let busy = tools.busy.load(Ordering::SeqCst);
    let tools = blocking(move || tools.find_all()).await?;
    Ok(ToolsStatus { installed: tools.iter().all(Found::usable), busy, size: tools.iter().filter(|t| !t.usable()).map(|t| t.size).sum(), tools })
}

#[tauri::command]
pub async fn link_tools_install(app: AppHandle, downloads: State<'_, Downloads>) -> Result<(), Fail> { install_tools(&app, &downloads.0).await }

#[cfg(test)]
mod tests;
