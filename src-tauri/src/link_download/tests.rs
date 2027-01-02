// Downloads gegen einen lokalen Server auf 127.0.0.1; kein Zugriff aufs Internet.
use super::*;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::AtomicUsize;

/// Verhalten des Servers, während des Tests änderbar
struct Server {
    url: String,
    body: Mutex<Vec<u8>>,
    version: Mutex<String>,
    ranges: AtomicBool,
    /// Jede Antwort bricht nach so vielen Bytes ab (0 = nie); `breaks` begrenzt, wie oft
    cut: AtomicUsize,
    breaks: AtomicUsize,
    /// Server fällt aus: Verbindungen enden sofort
    down: AtomicBool,
    /// Pause je 64 KB in Millisekunden
    delay: AtomicU64,
    sent: AtomicU64,
    open: AtomicUsize,
    peak: AtomicUsize,
}

impl Server {
    fn new(size: usize) -> Arc<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let server = Arc::new(Server {
            url: format!("http://{}", listener.local_addr().unwrap()), body: Mutex::new((0..size).map(|i| (i % 251) as u8 ^ (i >> 16) as u8).collect()),
            version: Mutex::new("\"v1\"".into()), ranges: AtomicBool::new(true), cut: 0.into(), breaks: usize::MAX.into(), down: false.into(), delay: 0.into(), sent: 0.into(), open: 0.into(), peak: 0.into(),
        });
        let shared = server.clone();
        std::thread::spawn(move || for stream in listener.incoming().flatten() { let server = shared.clone(); std::thread::spawn(move || { let _ = server.serve(stream); }); });
        server
    }
    fn file(&self, name: &str) -> String { format!("{}/{name}", self.url) }

    fn serve(&self, mut stream: TcpStream) -> std::io::Result<()> {
        let (mut head, mut byte) = (Vec::new(), [0u8; 1]);
        while !head.ends_with(b"\r\n\r\n") { if stream.read(&mut byte)? == 0 { return Ok(()); } head.push(byte[0]); }
        if self.down.load(Ordering::SeqCst) { return Ok(()); }
        let head = String::from_utf8_lossy(&head).to_lowercase();
        let path = head.split(' ').nth(1).unwrap_or_default().to_string();
        let plain = |status: &str, kind: &str| format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
        if let Some(code) = path.strip_prefix("/status/") { return stream.write_all(plain(&format!("{} X", code.split(['/', '.']).next().unwrap()), "video/mp4").as_bytes()); }
        if path.ends_with(".pdf") { return stream.write_all(plain("200 OK", "application/pdf").as_bytes()); }
        let body = self.body.lock().unwrap().clone();
        let version = self.version.lock().unwrap().clone();
        let same = head.lines().find_map(|l| l.strip_prefix("if-range: ")).is_none_or(|v| v == version);
        let span = head.lines().find_map(|l| l.strip_prefix("range: bytes=")).filter(|_| self.ranges.load(Ordering::SeqCst) && same)
            .and_then(|r| r.split_once('-')).map(|(a, b)| (a.parse::<usize>().unwrap(), b.parse::<usize>().unwrap().min(body.len() - 1) + 1));
        let (start, end) = span.unwrap_or((0, body.len()));
        let status = if span.is_some() { format!("206 Partial Content\r\nContent-Range: bytes {start}-{}/{}", end - 1, body.len()) } else { "200 OK".into() };
        write!(stream, "HTTP/1.1 {status}\r\nContent-Type: video/mp4\r\nETag: {version}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", end - start)?;
        if end - start == 1 { return stream.write_all(&body[start..end]); }
        self.peak.fetch_max(self.open.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
        let cut = self.cut.load(Ordering::SeqCst);
        let stop = if cut > 0 && cut < end - start && self.breaks.try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok() { start + cut } else { end };
        let mut result = Ok(());
        for piece in body[start..stop].chunks(65_536) {
            result = stream.write_all(piece);
            if result.is_err() || self.down.load(Ordering::SeqCst) { break; }
            self.sent.fetch_add(piece.len() as u64, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(self.delay.load(Ordering::SeqCst)));
        }
        self.open.fetch_sub(1, Ordering::SeqCst);
        result
    }
}

struct Bench { core: Arc<Core>, dir: PathBuf, gentle: Arc<AtomicBool>, free: Arc<AtomicU64>, log: Arc<Mutex<Vec<(u64, Phase)>>> }

impl Bench {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("quickrec-link-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let (gentle, free) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicU64::new(u64::MAX)));
        let log: Arc<Mutex<Vec<(u64, Phase)>>> = Arc::default();
        let (g, f, l) = (gentle.clone(), free.clone(), log.clone());
        let core = Core::new(Tools::new(dir.join("tools"), vec![]), Hooks { gentle: Box::new(move || g.load(Ordering::SeqCst)), changed: Box::new(move |v| l.lock().unwrap().push((v.id, v.state))), free: Box::new(move |_| Some(f.load(Ordering::SeqCst))) });
        Self { core, dir, gentle, free, log }
    }
    fn start(&self, url: &str) -> Result<u64, Fail> { tauri::async_runtime::block_on(self.core.start(self.dir.clone(), url, None, None, true)) }
    fn view(&self, id: u64) -> LinkDownload { self.core.job(id).unwrap().view.lock().unwrap().clone() }
    fn until(&self, what: &str, done: impl Fn() -> bool) {
        let start = Instant::now();
        while !done() { assert!(start.elapsed() < Duration::from_secs(20), "wartet vergeblich: {what}"); std::thread::sleep(Duration::from_millis(10)); }
    }
    fn wait(&self, id: u64) -> LinkDownload {
        self.until("Ende", || !self.core.job(id).unwrap().active.load(Ordering::SeqCst));
        self.view(id)
    }
    fn files(&self) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(&self.dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }
}
impl Drop for Bench { fn drop(&mut self) { self.core.shutdown(); let _ = fs::remove_dir_all(&self.dir); } }

const MB: usize = 1 << 20;

#[test]
fn parallel_parts_make_the_same_file() {
    let (server, bench) = (Server::new(21 * MB + 123), Bench::new("parallel"));
    server.delay.store(2, Ordering::SeqCst);
    let view = bench.wait(bench.start(&server.file("Mein%20Film.mp4")).unwrap());
    assert_eq!((view.state, view.done), (Phase::Done, 21 * MB as u64 + 123), "{view:?}");
    assert_eq!(bench.files(), ["Mein Film.mp4"]);
    assert!(fs::read(bench.dir.join("Mein Film.mp4")).unwrap() == *server.body.lock().unwrap());
    assert!((2..=CONNECTIONS).contains(&server.peak.load(Ordering::SeqCst)));
}

#[test]
fn without_ranges_one_stream_is_enough() {
    let (server, bench) = (Server::new(3 * MB), Bench::new("single"));
    server.ranges.store(false, Ordering::SeqCst);
    // Einmal bricht die Verbindung ab, der zweite Versuch von vorn klappt.
    server.cut.store(MB, Ordering::SeqCst); server.breaks.store(1, Ordering::SeqCst);
    let view = bench.wait(bench.start(&server.file("a.webm")).unwrap());
    assert_eq!(view.state, Phase::Done, "{view:?}");
    assert!(fs::read(bench.dir.join("a.webm")).unwrap() == *server.body.lock().unwrap());
    assert_eq!(server.peak.load(Ordering::SeqCst), 1);
}

#[test]
fn a_broken_stream_never_reaches_the_library() {
    let (server, bench) = (Server::new(3 * MB), Bench::new("broken"));
    server.ranges.store(false, Ordering::SeqCst);
    server.cut.store(MB, Ordering::SeqCst);
    let id = bench.start(&server.file("a.mp4")).unwrap();
    let view = bench.wait(id);
    assert_eq!((view.state, view.error.unwrap().code), (Phase::Failed, "network"));
    assert!(bench.files().iter().all(|f| f.starts_with(WORK_PREFIX)));
    tauri::async_runtime::block_on(bench.core.remove(id));
    assert!(bench.files().is_empty());
}

#[test]
fn retry_continues_where_the_network_failed() {
    let (server, bench) = (Server::new(12 * MB), Bench::new("resume"));
    server.delay.store(3, Ordering::SeqCst);
    let id = bench.start(&server.file("film.mp4")).unwrap();
    bench.until("erste Teile", || bench.core.job(id).unwrap().have.total() > 4 * MB as u64);
    server.down.store(true, Ordering::SeqCst);
    let view = bench.wait(id);
    assert_eq!((view.state, view.error.unwrap().code), (Phase::Failed, "network"));
    let before = bench.core.job(id).unwrap().have.total();
    // Lückenlos vorn liegt alles bis auf höchstens die vier zuletzt begonnenen Blöcke, und es sind die richtigen Bytes.
    let start = bench.core.job(id).unwrap().have.prefix() as usize;
    assert!(start + 4 * MB >= before as usize, "{start} von {before}");
    assert!(fs::read(bench.core.job(id).unwrap().work.join("video.part")).unwrap()[..start] == server.body.lock().unwrap()[..start]);
    // Abspielbar machen kann den Anfang nur ffmpeg, das hier fehlt. Der Download bleibt davon unberührt.
    assert_eq!(tauri::async_runtime::block_on(bench.core.partial(id)).unwrap_err().code, "tools");
    assert!((4 * MB as u64..12 * MB as u64).contains(&before));
    bench.until("alte Verbindungen zu", || server.open.load(Ordering::SeqCst) == 0);
    server.down.store(false, Ordering::SeqCst); server.sent.store(0, Ordering::SeqCst);
    bench.core.retry(id).unwrap();
    assert_eq!(bench.wait(id).state, Phase::Done);
    assert_eq!(server.sent.load(Ordering::SeqCst), 12 * MB as u64 - before, "nichts doppelt geladen");
    assert!(fs::read(bench.dir.join("film.mp4")).unwrap() == *server.body.lock().unwrap());
}

#[test]
fn a_changed_file_is_not_mixed_with_old_parts() {
    let have = direct::Have::default();
    let (server, bench) = (Server::new(9 * MB), Bench::new("changed"));
    tauri::async_runtime::block_on(async {
        let client = direct::client().unwrap();
        let url = Url::parse(&server.file("a.mp4")).unwrap();
        let probe = direct::probe(&client, &url).await.unwrap();
        let file = bench.dir.join("x.part");
        *server.version.lock().unwrap() = "\"v2\"".into();
        server.body.lock().unwrap().reverse();
        assert_eq!(direct::download(&client, &probe, &file, &have, &|| false, &|| true).await.unwrap_err().code, "changed");
        let probe = direct::probe(&client, &url).await.unwrap();
        direct::download(&client, &probe, &file, &have, &|| false, &|| true).await.unwrap();
        assert!(fs::read(&file).unwrap() == *server.body.lock().unwrap());
    });
}

#[test]
fn cancelling_leaves_nothing_behind() {
    let (server, bench) = (Server::new(12 * MB), Bench::new("cancel"));
    server.delay.store(20, Ordering::SeqCst);
    let id = bench.start(&server.file("a.mp4")).unwrap();
    bench.until("läuft", || bench.view(id).done > 0);
    let start = Instant::now();
    tauri::async_runtime::block_on(bench.core.remove(id));
    assert!(start.elapsed() < Duration::from_secs(2));
    assert!(bench.files().is_empty() && bench.core.job(id).is_none());
}

#[test]
fn quitting_stops_everything_and_cleans_up() {
    let (server, bench) = (Server::new(12 * MB), Bench::new("quit"));
    server.delay.store(20, Ordering::SeqCst);
    let ids: Vec<_> = (0..5).map(|i| bench.start(&server.file(&format!("{i}.mp4"))).unwrap()).collect();
    bench.until("läuft", || bench.view(ids[0]).done > 0);
    let (start, core) = (Instant::now(), bench.core.clone());
    // Wie der Befehl `quit`: blockierend auf einem Arbeitsthread von tokio
    tauri::async_runtime::block_on(tauri::async_runtime::spawn(async move { core.shutdown() })).unwrap();
    assert!(start.elapsed() < Duration::from_millis(2300) && bench.files().is_empty(), "{:?}", bench.files());
    assert_eq!(bench.start(&server.file("neu.mp4")).unwrap_err().code, "cancelled");
}

#[test]
fn full_disks_are_noticed_before_the_start() {
    let (server, bench) = (Server::new(3 * MB), Bench::new("space"));
    bench.free.store(RESERVE + MB as u64, Ordering::SeqCst);
    let fail = bench.start(&server.file("a.mp4")).unwrap_err();
    assert_eq!(fail.code, "space");
    assert!(bench.files().is_empty() && server.peak.load(Ordering::SeqCst) == 0);
    bench.free.store(RESERVE + 3 * MB as u64, Ordering::SeqCst);
    assert_eq!(bench.wait(bench.start(&server.file("a.mp4")).unwrap()).state, Phase::Done);
}

#[test]
fn only_a_few_run_at_once_and_names_stay_unique() {
    let (server, bench) = (Server::new(2 * MB), Bench::new("limit"));
    server.delay.store(5, Ordering::SeqCst);
    fs::write(bench.dir.join("a.mp4"), "eigene Aufnahme").unwrap();
    let ids: Vec<_> = (0..6).map(|_| bench.start(&server.file("a.mp4")).unwrap()).collect();
    for id in &ids { assert_eq!(bench.wait(*id).state, Phase::Done); }
    // Die Meldungen der Reihe nach auswerten: Wie viele liefen höchstens zugleich?
    let (mut running, mut most) = (std::collections::BTreeSet::new(), 0);
    for (id, state) in bench.log.lock().unwrap().iter() {
        if matches!(state, Phase::Running | Phase::Finishing) { running.insert(*id); } else { running.remove(id); }
        most = most.max(running.len());
    }
    assert_eq!(most, MAX_ACTIVE);
    bench.until("aufgeräumt", || bench.files().len() == 7);
    assert_eq!(fs::read_to_string(bench.dir.join("a.mp4")).unwrap(), "eigene Aufnahme");
}

#[test]
fn recordings_come_first() {
    let (server, bench) = (Server::new(12 * MB), Bench::new("gentle"));
    server.delay.store(10, Ordering::SeqCst);
    let running = bench.start(&server.file("a.mp4")).unwrap();
    bench.until("läuft", || bench.view(running).done > 0);
    bench.gentle.store(true, Ordering::SeqCst);
    let waiting = bench.start(&server.file("b.mp4")).unwrap();
    std::thread::sleep(Duration::from_millis(700));
    let (before, at) = (server.sent.load(Ordering::SeqCst), Instant::now());
    std::thread::sleep(Duration::from_millis(2500));
    let rate = (server.sent.load(Ordering::SeqCst) - before) as f64 / at.elapsed().as_secs_f64();
    assert!(rate < GENTLE_RATE as f64 * 1.7, "{rate} B/s"); // Puffer des Betriebssystems eingerechnet
    let view = bench.view(waiting);
    assert!(view.state == Phase::Waiting && view.gentle);
    bench.gentle.store(false, Ordering::SeqCst);
    for id in [running, waiting] { assert_eq!(bench.wait(id).state, Phase::Done); }
    assert!(fs::read(bench.dir.join("a.mp4")).unwrap() == *server.body.lock().unwrap());
}

#[test]
fn links_are_recognized_and_refused_with_a_reason() {
    let (server, bench) = (Server::new(1000), Bench::new("inspect"));
    let inspect = |url: &str| tauri::async_runtime::block_on(bench.core.inspect(url));
    let info = inspect(&server.file("Urlaub%202026.mp4?token=x")).unwrap().info();
    assert_eq!((info.kind, info.name.as_deref(), info.size, info.needs_title, info.resumable), ("direct", Some("Urlaub 2026"), Some(1000), false, true));
    let info = inspect(&server.file("download")).unwrap().info();
    assert_eq!((info.name, info.needs_title, info.ext.as_deref()), (None, true, Some("mp4")));
    for (url, code) in [("", "invalid"), ("hallo welt", "invalid"), ("ftp://x.de/a.mp4", "invalid"), ("file:///C:/a.mp4", "invalid"), ("https://a:b@x.de/a.mp4", "login")] {
        assert_eq!(inspect(url).unwrap_err().code, code, "{url}");
    }
    for (path, code) in [("status/401/a.mp4", "login"), ("status/403/a.mp4", "unavailable"), ("status/404/a.mp4", "unavailable"), ("status/503/a.mp4", "network"), ("a.pdf", "unsupported")] {
        assert_eq!(inspect(&server.file(path)).unwrap_err().code, code, "{path}");
    }
    // Videoseiten erkennt QuickRec ohne Netz; hier fehlen die Zusatzprogramme.
    assert_eq!(inspect("youtu.be/abc").unwrap_err(), Fail::missing(&["yt-dlp", "Deno", "ffmpeg"]));
    assert_eq!(bench.start("youtu.be/abc").unwrap_err().code, "tools");
    let start = |title: Option<&str>, rights| tauri::async_runtime::block_on(bench.core.start(bench.dir.clone(), &server.file("download"), title.map(String::from), None, rights));
    assert_eq!(start(Some("x"), false).unwrap_err().code, "rights");
    assert_eq!(start(Some(" .. "), true).unwrap_err().code, "title");
    assert_eq!(bench.wait(start(Some("Mein: Titel."), true).unwrap()).state, Phase::Done);
    assert!(bench.dir.join("Mein- Titel.mp4").is_file());
}

#[test]
fn names_and_pages_without_network() {
    let url = |u: &str| Url::parse(u).unwrap();
    for page in ["https://www.youtube.com/watch?v=x", "https://youtu.be/x", "https://m.youtube.com/x"] { assert!(known_page(&url(page))); }
    for other in ["https://notyoutube.com/x", "https://youtube.com.example.org/x"] { assert!(!known_page(&url(other))); }
    assert_eq!(path_name(&url("https://x.de/a/b.tar.MP4")), Some(("b.tar".into(), "mp4".into())));
    for none in ["https://x.de/", "https://x.de/watch", "https://x.de/%20.mp4"] { assert_eq!(path_name(&url(none)), None, "{none}"); }
    assert_eq!(safe_name("con").as_deref(), Some("Video con"));
    assert_eq!(safe_name("../../böse?").as_deref(), Some("..-..-böse-"));
}

#[test]
fn leftovers_of_a_crash_disappear_but_active_folders_stay() {
    let bench = Bench::new("leftovers");
    for name in ["1-1", "2-1", "3-1"] { fs::create_dir_all(bench.dir.join(format!("{WORK_PREFIX}{name}"))).unwrap(); }
    fs::write(bench.dir.join(format!("{WORK_PREFIX}1-1/lock")), "").unwrap();
    let held = lock_file(&bench.dir.join(format!("{WORK_PREFIX}2-1/lock")), true).unwrap();
    fs::write(bench.dir.join("Aufnahme.mp4"), "x").unwrap();
    remove_leftovers(&bench.dir);
    // 2 ist belegt, 3 stammt nicht von QuickRec (kein `lock`).
    assert_eq!(bench.files(), [format!("{WORK_PREFIX}2-1"), format!("{WORK_PREFIX}3-1"), "Aufnahme.mp4".into()]);
    drop(held);
}

#[test]
fn a_blocked_folder_keeps_its_mark_and_goes_later() {
    let bench = Bench::new("blocked");
    let work = bench.dir.join(format!("{WORK_PREFIX}9-1"));
    fs::create_dir_all(work.join("sub")).unwrap();
    fs::write(work.join("lock"), "").unwrap();
    let busy = lock_file(&work.join("sub/busy"), true).unwrap();
    let cleaner = { let work = work.clone(); std::thread::spawn(move || remove_dir(&work)) };
    std::thread::sleep(Duration::from_millis(400));
    assert!(work.join("lock").exists(), "ohne lock erkennt der nächste Start den Rest nicht");
    drop(busy);
    cleaner.join().unwrap();
    assert!(!work.exists());
}

#[test]
fn only_finished_inspections_are_removed() {
    let bench = Bench::new("inspections");
    for name in ["tmp-1-1", "tmp-2-1", "other"] { fs::create_dir_all(bench.dir.join(name)).unwrap(); }
    remove_inspections(&bench.dir, |name, _| name.starts_with("tmp-1-"));
    assert_eq!(bench.files(), ["other", "tmp-2-1"]);
}

/// Seite mit einem Video in Bild und Ton (720p) und einem in einer Datei (360p), beide auf dem Testserver
fn page_on(server: &Server) -> page::Page {
    let size = server.body.lock().unwrap().len();
    let file = |id: &str, h: u32, v: &str, a: &str, ext: &str| serde_json::json!({"format_id":id,"height":h,"vcodec":v,"acodec":a,"ext":ext,"filesize":size,"protocol":"http","url":server.file(id)});
    page::parse_info(&serde_json::json!({"title":"x","formats":[file("s", 0, "none", "mp4a", "m4a"), file("18", 360, "avc1", "mp4a", "mp4"), file("136", 720, "avc1", "none", "mp4")],
        "requested_formats":[file("136", 720, "avc1", "none", "mp4"), file("s", 0, "none", "mp4a", "m4a")]})).unwrap()
}

#[test]
fn page_files_are_loaded_in_parts_and_picture_and_sound_together() {
    let (server, bench) = (Server::new(9 * MB + 7), Bench::new("fast"));
    server.delay.store(2, Ordering::SeqCst);
    let page = page_on(&server);
    let nowhere = PathBuf::from("gibt-es-nicht.exe");
    let programs = tools::Programs { yt_dlp: nowhere.clone(), deno: nowhere.clone(), ffmpeg: nowhere };
    let run = |height, have: &page::Pair| tauri::async_runtime::block_on(page::fast(&programs, page.choose(Some(height)), &bench.dir, have, &|| bench.gentle.load(Ordering::SeqCst), &|_| {}));
    let same = |name: &str| fs::read(bench.dir.join(name)).unwrap() == *server.body.lock().unwrap();
    // Eine Datei: fertig ohne ffmpeg
    assert_eq!(run(360, &page::Pair::default()).unwrap(), Some(bench.dir.join("video.mp4")));
    assert!(same("video.mp4"));
    // Zwei Dateien: beide vollständig, erst das Zusammenfügen scheitert am fehlenden ffmpeg
    let have = page::Pair::default();
    server.peak.store(0, Ordering::SeqCst);
    assert_eq!(run(720, &have).unwrap_err().code, "tools");
    assert!(same("part0") && same("part1") && have.total() == 2 * (9 * MB as u64 + 7));
    assert!(server.peak.load(Ordering::SeqCst) > 2, "Bild und Ton zugleich");
    // Ändert sich die Datei, ist das kein Fall für halbe Ergebnisse.
    server.body.lock().unwrap().pop();
    assert_eq!(run(720, &page::Pair::default()).unwrap_err().code, "changed");
}

#[test]
fn page_files_use_one_connection_while_recording() {
    let (server, bench) = (Server::new(2 * MB), Bench::new("fast-gentle"));
    server.delay.store(2, Ordering::SeqCst);
    let page = page_on(&server);
    let nowhere = PathBuf::from("gibt-es-nicht.exe");
    let programs = tools::Programs { yt_dlp: nowhere.clone(), deno: nowhere.clone(), ffmpeg: nowhere };
    let have = page::Pair::default();
    let result = tauri::async_runtime::block_on(page::fast(&programs, page.choose(None), &bench.dir, &have, &|| true, &|_| {}));
    assert_eq!((result.unwrap_err().code, have.total()), ("tools", 4 * MB as u64));
    assert_eq!(server.peak.load(Ordering::SeqCst), 1);
}

#[test]
fn a_shared_evaluation_runs_once_and_errors_are_tried_again() {
    let (server, bench) = (Server::new(1000), Bench::new("shared"));
    let url = Url::parse(&server.file("a.mp4")).unwrap();
    let (first, second) = (bench.core.inspection_of(&url), bench.core.inspection_of(&url));
    assert!(first.ptr_eq(&second));
    bench.core.forget_unfinished();
    assert!(!first.ptr_eq(&bench.core.inspection_of(&url)));
    let bad = Url::parse(&server.file("status/404/a.mp4")).unwrap();
    let failed = bench.core.inspection_of(&bad);
    assert!(tauri::async_runtime::block_on(failed.clone()).is_err());
    assert!(!failed.ptr_eq(&bench.core.inspection_of(&bad)));
}
