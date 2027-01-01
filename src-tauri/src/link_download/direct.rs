// Direkte Videodateien. Mit Range-Unterstützung holen mehrere Verbindungen feste Blöcke der Datei, ohne sie ein
// einzelner Datenstrom. Die Blöcke werden der Reihe nach vergeben: So wächst die Datei fast von vorn nach hinten,
// und Windows muss keine großen Lücken mit Nullen füllen.

use super::{tools::blocking, Fail, CONNECTIONS, GENTLE_RATE};
use futures_util::{future::try_join_all, StreamExt};
use reqwest::{header::HeaderMap, StatusCode, Url};
use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const RETRIES: u32 = 5;
const BUFFER: usize = 1 << 20;

pub fn client() -> Result<reqwest::Client, Fail> { client_with(&[]) }

/// Mit den Kopfzeilen, die eine Videoseite für ihre Dateien erwartet
pub fn client_with(headers: &[(String, String)]) -> Result<reqwest::Client, Fail> {
    let headers: HeaderMap = headers.iter().filter_map(|(k, v)| Some((k.parse::<reqwest::header::HeaderName>().ok()?, v.parse().ok()?))).collect();
    // Nur HTTP/1.1: HTTP/2 würde alle Teile über eine einzige Verbindung schicken.
    reqwest::Client::builder().user_agent("QuickRec").default_headers(headers).http1_only().connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(15)).build().map_err(|e| Fail::other(e.to_string()))
}

#[derive(Clone, Debug)]
pub struct Probe {
    /// Adresse nach allen Weiterleitungen
    pub url: Url,
    pub size: Option<u64>,
    pub ranges: bool,
    /// Kennung dieser Fassung der Datei (ETag oder Änderungsdatum)
    pub version: Option<String>,
    pub content_type: String,
    /// Ohne Längenangabe ist das Ende nur bei stückweiser Übertragung sicher zu erkennen.
    end_known: bool,
}

/// Ein Byte anfordern: verrät Art, Größe und ob der Server Teile liefert.
pub async fn probe(client: &reqwest::Client, url: &Url) -> Result<Probe, Fail> {
    let response = client.get(url.clone()).header("Range", "bytes=0-0").header("Accept-Encoding", "identity").send().await.map_err(net)?;
    let status = response.status();
    let headers = response.headers();
    // Eine leere Datei beantwortet jede Teilanfrage mit 416.
    if status == StatusCode::RANGE_NOT_SATISFIABLE { return Err(Fail::unsupported("Die Datei ist leer.")); }
    if let Some(fail) = status_fail(status) { return Err(fail); }
    if !status.is_success() { return Err(Fail::network(&format!("Der Server antwortet mit Fehler {}.", status.as_u16()))); }
    let range = content_range(headers);
    let ranges = status == StatusCode::PARTIAL_CONTENT && matches!(range, Some((0, _)));
    let size = if ranges { range.map(|r| r.1) } else { response.content_length() };
    let text = |key: &str| headers.get(key).and_then(|v| v.to_str().ok()).map(str::trim).unwrap_or_default().to_string();
    let version = Some(text("etag")).filter(|t| !t.is_empty() && !t.starts_with("W/")).or_else(|| Some(text("last-modified")).filter(|t| !t.is_empty()));
    Ok(Probe {
        url: response.url().clone(), size, ranges, version,
        content_type: text("content-type").split(';').next().unwrap_or_default().trim().to_ascii_lowercase(),
        end_known: size.is_some() || text("transfer-encoding").to_ascii_lowercase().contains("chunked"),
    })
}

/// „bytes 0-99/1000“ → (Anfang, Gesamtgröße)
fn content_range(headers: &HeaderMap) -> Option<(u64, u64)> {
    let (span, total) = headers.get("content-range")?.to_str().ok()?.strip_prefix("bytes ")?.split_once('/')?;
    Some((span.split_once('-')?.0.parse().ok()?, total.parse().ok()?))
}

/// Antworten, bei denen ein neuer Versuch nichts ändert
fn status_fail(status: StatusCode) -> Option<Fail> {
    match status.as_u16() {
        401 | 407 => Some(Fail::login("Für diese Datei ist eine Anmeldung nötig.")),
        403 => Some(Fail::refused()),
        404 | 410 | 451 => Some(Fail::unavailable()),
        408 | 425 | 429 => None,
        400..=499 => Some(Fail::other(format!("Der Server lehnt die Anfrage ab (Fehler {}).", status.as_u16()))),
        _ => None,
    }
}

fn net(error: reqwest::Error) -> Fail {
    eprintln!("Link-Download: {}", error.without_url());
    Fail::network("Die Verbindung zum Server ist abgebrochen.")
}

fn disk(error: std::io::Error) -> Fail {
    if matches!(error.raw_os_error(), Some(39 | 112)) || error.kind() == std::io::ErrorKind::StorageFull { return Fail::space(None); }
    Fail::other(format!("Die Datei konnte nicht geschrieben werden: {error}"))
}

/// Was schon auf der Platte liegt. Bleibt nach einem Netzwerkfehler erhalten, damit „Fortsetzen“ dort weitermacht.
#[derive(Default)]
pub struct Have(Mutex<Blocks>);
#[derive(Default)]
struct Blocks { version: Option<String>, size: u64, block: u64, done: Vec<u64> }

impl Have {
    pub fn total(&self) -> u64 { self.0.lock().unwrap().done.iter().sum() }

    /// So viele Bytes liegen ohne Lücke am Anfang der Datei.
    pub fn prefix(&self) -> u64 {
        let have = self.0.lock().unwrap();
        let mut sum = 0;
        for done in &have.done { sum += done; if *done < have.block { break; } }
        sum
    }

    fn blocks(&self) -> usize { self.0.lock().unwrap().done.len() }

    /// Vorhandene Teile nur behalten, wenn es nachweislich noch dieselbe Datei ist.
    fn prepare(&self, probe: &Probe, size: u64) -> bool {
        let mut have = self.0.lock().unwrap();
        if have.size == size && !have.done.is_empty() && probe.version.is_some() && have.version == probe.version { return true; }
        // Höchstens 10 MiB: Größere Ausschnitte bremst YouTube. Kleine Dateien in kleinen Blöcken, damit nach einem
        // Abbruch möglichst viel davon lückenlos vorn liegt und sich abspielen lässt.
        let block = (size / 64).clamp(1 << 20, 10 << 20);
        *have = Blocks { version: probe.version.clone(), size, block, done: vec![0; size.div_ceil(block) as usize] };
        false
    }
    fn span(&self, index: usize) -> (u64, u64, u64) {
        let have = self.0.lock().unwrap();
        let start = index as u64 * have.block;
        (start, (start + have.block).min(have.size), have.done[index])
    }
    fn add(&self, index: usize, bytes: u64) { self.0.lock().unwrap().done[index] += bytes; }
}

type Gentle<'a> = &'a (dyn Fn() -> bool + Send + Sync);
type Disk = Arc<Mutex<File>>;

async fn write_at(file: &Disk, at: u64, data: Vec<u8>) -> Result<(), Fail> {
    let file = file.clone();
    blocking(move || {
        let mut file = file.lock().unwrap();
        file.seek(SeekFrom::Start(at)).and_then(|_| file.write_all(&data)).map_err(disk)
    }).await?
}

/// `lead`: Lädt diese Datei beim Aufnehmen weiter? Gehören zwei zusammen, pausiert dann die andere.
pub async fn download(client: &reqwest::Client, probe: &Probe, path: &Path, have: &Have, gentle: Gentle<'_>, lead: Gentle<'_>) -> Result<(), Fail> {
    let size = match probe.size {
        Some(size) if probe.ranges && size > 0 => size,
        _ => return single(client, probe, path, have, gentle).await,
    };
    let keep = have.prepare(probe, size) && path.metadata().is_ok_and(|m| m.len() == size);
    if !keep { *have.0.lock().unwrap() = Blocks::default(); have.prepare(probe, size); }
    let file = OpenOptions::new().create(true).write(true).truncate(!keep).open(path).map_err(disk)?;
    file.set_len(size).map_err(disk)?;
    let file: Disk = Arc::new(Mutex::new(file));
    let queue: Mutex<VecDeque<usize>> = Mutex::new((0..have.blocks()).filter(|i| { let (start, end, done) = have.span(*i); start + done < end }).collect());
    let (file_ref, queue_ref) = (&file, &queue);
    try_join_all((0..CONNECTIONS).map(|worker| async move {
        loop {
            // Beim Aufnehmen arbeitet nur noch die erste Verbindung.
            if gentle() && (worker > 0 || !lead()) {
                if queue_ref.lock().unwrap().is_empty() { return Ok(()); }
                tokio::time::sleep(Duration::from_millis(500)).await;
                continue;
            }
            let Some(index) = queue_ref.lock().unwrap().pop_front() else { return Ok(()) };
            if !block(client, probe, file_ref, have, index, &|| gentle() && (worker > 0 || !lead()), gentle).await? {
                queue_ref.lock().unwrap().push_front(index);
            }
        }
    })).await?;
    finish(file, size).await
}

async fn finish(file: Disk, size: u64) -> Result<(), Fail> {
    blocking(move || {
        let file = file.lock().unwrap();
        file.sync_all().map_err(disk)?;
        if file.metadata().map_err(disk)?.len() != size { return Err(Fail::network("Die Datei ist unvollständig.")); }
        Ok(())
    }).await?
}

/// Einen Block laden, bei Störungen an der erreichten Stelle weiter → false, wenn die Verbindung wegen einer Aufnahme pausiert
async fn block(client: &reqwest::Client, probe: &Probe, file: &Disk, have: &Have, index: usize, paused: Gentle<'_>, gentle: Gentle<'_>) -> Result<bool, Fail> {
    let mut attempt = 0;
    loop {
        let before = have.span(index).2;
        match block_once(client, probe, file, have, index, paused, gentle).await {
            Ok(complete) => return Ok(complete),
            Err(fail) if fail.code != "network" => return Err(fail),
            Err(fail) => {
                attempt = if have.span(index).2 > before { 1 } else { attempt + 1 };
                if attempt > RETRIES { return Err(fail); }
                wait_before_retry(attempt).await;
            }
        }
    }
}

async fn wait_before_retry(attempt: u32) {
    let base = if cfg!(test) { 20 } else { 1000 };
    tokio::time::sleep(Duration::from_millis(base << (attempt - 1).min(3))).await;
}

async fn block_once(client: &reqwest::Client, probe: &Probe, file: &Disk, have: &Have, index: usize, paused: Gentle<'_>, gentle: Gentle<'_>) -> Result<bool, Fail> {
    let (start, end, done) = have.span(index);
    let mut at = start + done;
    let mut request = client.get(probe.url.clone()).header("Range", format!("bytes={at}-{}", end - 1)).header("Accept-Encoding", "identity");
    if let Some(version) = &probe.version { request = request.header("If-Range", version); }
    let response = request.send().await.map_err(net)?;
    let status = response.status();
    if let Some(fail) = status_fail(status).filter(|_| status != StatusCode::RANGE_NOT_SATISFIABLE) { return Err(fail); }
    if status.is_success() || status == StatusCode::RANGE_NOT_SATISFIABLE {
        // Passt der Ausschnitt nicht, liegt auf dem Server inzwischen eine andere Datei.
        if status != StatusCode::PARTIAL_CONTENT || content_range(response.headers()) != Some((at, probe.size.unwrap_or_default())) { return Err(Fail::changed()); }
    } else { return Err(Fail::network(&format!("Der Server antwortet mit Fehler {}.", status.as_u16()))); }
    let mut stream = response.bytes_stream();
    let mut buffer = Vec::with_capacity(BUFFER);
    loop {
        let (mut stop, mut pause) = (None, false);
        match stream.next().await {
            Some(Ok(chunk)) => {
                let room = (end - at) as usize - buffer.len();
                buffer.extend_from_slice(&chunk[..chunk.len().min(room)]);
                if gentle() {
                    pause = paused();
                    if !pause { brake(chunk.len()).await; }
                }
            }
            Some(Err(error)) => stop = Some(net(error)),
            None => stop = Some(Fail::network("Die Verbindung zum Server ist abgebrochen.")),
        }
        let full = at + buffer.len() as u64 == end;
        if !buffer.is_empty() && (full || pause || stop.is_some() || buffer.len() >= BUFFER) {
            let data = std::mem::replace(&mut buffer, Vec::with_capacity(BUFFER));
            let len = data.len() as u64;
            write_at(file, at, data).await?;
            have.add(index, len);
            at += len;
        }
        if full { return Ok(true); }
        if let Some(fail) = stop { return Err(fail); }
        if pause { return Ok(false); }
    }
}

async fn brake(bytes: usize) { tokio::time::sleep(Duration::from_secs_f64(bytes as f64 / GENTLE_RATE as f64)).await; }

/// Ohne Range-Unterstützung: ein Datenstrom. Nach einer Störung beginnt er von vorn, der Server kann es nicht anders.
async fn single(client: &reqwest::Client, probe: &Probe, path: &Path, have: &Have, gentle: Gentle<'_>) -> Result<(), Fail> {
    if !probe.end_known { return Err(Fail::unsupported("Der Server nennt keine Dateigröße. Ob das Video vollständig wäre, ließe sich nicht prüfen.")); }
    let mut attempt = 1;
    loop {
        match single_once(client, probe, path, have, gentle).await {
            Err(fail) if fail.code == "network" && attempt < 3 => { wait_before_retry(attempt).await; attempt += 1; }
            result => return result,
        }
    }
}

async fn single_once(client: &reqwest::Client, probe: &Probe, path: &Path, have: &Have, gentle: Gentle<'_>) -> Result<(), Fail> {
    *have.0.lock().unwrap() = Blocks { done: vec![0], ..Blocks::default() };
    let file: Disk = Arc::new(Mutex::new(File::create(path).map_err(disk)?));
    let response = client.get(probe.url.clone()).header("Accept-Encoding", "identity").send().await.map_err(net)?;
    let status = response.status();
    if let Some(fail) = status_fail(status) { return Err(fail); }
    if status != StatusCode::OK { return Err(Fail::network(&format!("Der Server antwortet mit Fehler {}.", status.as_u16()))); }
    let expected = response.content_length();
    if probe.size.is_some() && expected != probe.size { return Err(Fail::changed()); }
    let mut stream = response.bytes_stream();
    let (mut at, mut buffer) = (0u64, Vec::with_capacity(BUFFER));
    loop {
        let chunk = stream.next().await.transpose().map_err(net)?;
        let end = chunk.is_none();
        if let Some(chunk) = chunk {
            buffer.extend_from_slice(&chunk);
            if gentle() { brake(chunk.len()).await; }
        }
        if !buffer.is_empty() && (end || buffer.len() >= BUFFER) {
            let data = std::mem::replace(&mut buffer, Vec::with_capacity(BUFFER));
            let len = data.len() as u64;
            write_at(&file, at, data).await?;
            have.add(0, len);
            at += len;
        }
        if end { break; }
    }
    if at == 0 || expected.is_some_and(|size| size != at) { return Err(Fail::network("Die Datei ist unvollständig.")); }
    finish(file, at).await
}
