// Zusatzprogramme für Links auf Videoseiten: yt-dlp, Deno (rechnet die JavaScript-Aufgaben von YouTube) und
// ffmpeg (fügt Bild und Ton zusammen). QuickRec sieht zuerst nach, was schon da ist: die eigene Kopie, dann eine
// Installation auf dem PC. Geladen wird nur, was fehlt, und nur, wenn der Nutzer es verlangt. Eigene Kopien haben
// eine feste Version mit fester Prüfsumme, wie bei Whisper. Für eine neue Version nur die Konstanten ändern.

use super::Fail;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
use std::time::{Duration, Instant, SystemTime};

pub struct Tool {
    pub name: &'static str,
    pub version: &'static str,
    url: &'static str,
    /// Prüfsumme und Größe des Downloads
    sha256: &'static str,
    pub size: u64,
    /// Programm im Ordner der Zusatzprogramme
    pub exe: &'static str,
    /// Programm mit Begleitdateien: Unterordner, in den das ganze Archiv kommt
    folder: Option<&'static str>,
    /// Prüfsumme und Größe nach dem Entpacken; bei einem Ordner über alle Dateien (siehe `tree`)
    unpacked_sha256: &'static str,
    unpacked_size: u64,
    /// Ab dieser Version taugt auch eine Installation auf dem PC.
    oldest: &'static [u64],
    version_arg: &'static str,
}

pub const TOOLS: [Tool; 3] = [
    // Der Ordner statt der einzelnen EXE: Die entpackt sich bei jedem Start neu und braucht dafür rund drei Sekunden.
    Tool {
        name: "yt-dlp", version: "2026.12.12", exe: "yt-dlp/yt-dlp.exe", folder: Some("yt-dlp"),
        url: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_win.zip",
        sha256: "838224680e56894d2873fad6441c29a6f52641d96f7ecfd03dd3c799be53a9d7", size: 23_971_608,
        unpacked_sha256: "480de09448f18e0a4752d2c4fe3aafe0636a0546f7fe41a0b24c202b225dc2f4", unpacked_size: 41_490_940,
        oldest: &[2026, 12, 12], version_arg: "--version",
    },
    Tool {
        name: "Deno", version: "2.9.10", exe: "deno.exe", folder: None,
        url: "https://github.com/denoland/deno/releases/download/v2.9.10/deno-x86_64-pc-windows-msvc.zip",
        sha256: "a450f28de01bcad49005eb4a1963883e871c19a0a1f642292882e5d079f3482d", size: 44_231_544,
        unpacked_sha256: "428008ea031e5de664a50d321e1f628bde45d6d40d333e861868b1af412340b2", unpacked_size: 101_156_128,
        oldest: &[2, 3], version_arg: "--version",
    },
    Tool {
        name: "ffmpeg", version: "9.0", exe: "ffmpeg.exe", folder: None,
        url: "https://github.com/GyanD/codexffmpeg/releases/download/9.0/ffmpeg-9.0-essentials_build.zip",
        sha256: "e6b54767a6065919048f1a098eb27211ca4e12b4348a05d88777a5855d0b6e71", size: 111_167_378,
        unpacked_sha256: "227af0691433b703ffc5725e47f7d06eefc34b4a72e7870e73d30e2cda483ecf", unpacked_size: 102_802_944,
        oldest: &[6], version_arg: "-version",
    },
];

/// Ergebnis der Suche nach einem Programm
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    /// Geprüfte Kopie von QuickRec
    Quickrec,
    /// Passende Installation auf dem PC
    System,
    /// Nur eine zu alte Installation auf dem PC
    Outdated,
    /// Die Kopie von QuickRec ist verändert oder veraltet.
    Damaged,
    Missing,
}

#[derive(Serialize, Clone, Debug)]
pub struct Found { pub name: &'static str, pub origin: Origin, pub version: Option<String>, pub size: u64, #[serde(skip)] pub path: PathBuf }

impl Found { pub fn usable(&self) -> bool { matches!(self.origin, Origin::Quickrec | Origin::System) } }

/// Programme für einen Lauf
#[derive(Clone)]
pub struct Programs { pub yt_dlp: PathBuf, pub deno: PathBuf, pub ffmpeg: PathBuf }

/// Dateien, Größe und letzte Änderung: Solange das gleich bleibt, gilt die letzte Prüfung.
type Stamp = (usize, u64, SystemTime);

pub struct Tools {
    pub dir: PathBuf,
    /// Ordner, in denen nach vorhandenen Installationen gesucht wird
    search: Vec<PathBuf>,
    checked: Mutex<HashMap<&'static str, (Stamp, bool)>>,
    /// Gefragte Installationen auf dem PC: Datei und Änderungszeit → Version
    versions: Mutex<HashMap<PathBuf, (SystemTime, Option<String>)>>,
    installing: tokio::sync::Mutex<()>,
    pub busy: AtomicBool,
}

impl Tools {
    pub fn new(dir: PathBuf, search: Vec<PathBuf>) -> Self {
        Self { dir, search, checked: Mutex::default(), versions: Mutex::default(), installing: tokio::sync::Mutex::new(()), busy: AtomicBool::new(false) }
    }

    /// Eigene Kopie vorhanden und unverändert? Rechnet beim ersten Mal über alle Dateien → nur im Hintergrund aufrufen.
    pub fn ready(&self, tool: &Tool) -> bool {
        let root = self.dir.join(tool.folder.unwrap_or(tool.exe));
        let Some(stamp) = stamp(&root).filter(|s| s.1 == tool.unpacked_size) else { return false };
        // Die Sperre bleibt während des Rechnens: Gleichzeitige Anfragen warten, statt dieselbe Datei mehrfach zu lesen.
        let mut checked = self.checked.lock().unwrap();
        if let Some((seen, ok)) = checked.get(tool.name) { if *seen == stamp { return *ok; } }
        let ok = checksum(&root).is_some_and(|sha| sha == tool.unpacked_sha256);
        checked.insert(tool.name, (stamp, ok));
        ok
    }

    /// Erst die eigene Kopie, dann die Installationen auf dem PC.
    pub fn find(&self, tool: &Tool) -> Found {
        let own = self.dir.join(tool.exe);
        let found = |origin, version, path| Found { name: tool.name, origin, version, size: tool.size, path };
        if self.ready(tool) { return found(Origin::Quickrec, Some(tool.version.into()), own); }
        let file = Path::new(tool.exe).file_name().unwrap();
        let mut old = None;
        for path in self.search.iter().map(|dir| dir.join(file)).filter(|p| p.is_file()) {
            let Some(version) = self.version_of(&path, tool.version_arg) else { continue };
            if numbers(&version).as_slice() >= tool.oldest { return found(Origin::System, Some(version), path); }
            old.get_or_insert((version, path));
        }
        let damaged = own.exists();
        match old {
            Some((version, path)) if !damaged => found(Origin::Outdated, Some(version), path),
            _ => found(if damaged { Origin::Damaged } else { Origin::Missing }, None, own),
        }
    }

    pub fn find_all(&self) -> Vec<Found> { TOOLS.iter().map(|tool| self.find(tool)).collect() }

    /// Alle drei Programme oder die Namen der fehlenden
    pub fn programs(&self) -> Result<Programs, Vec<&'static str>> {
        let all = self.find_all();
        let missing: Vec<_> = all.iter().filter(|f| !f.usable()).map(|f| f.name).collect();
        if !missing.is_empty() { return Err(missing); }
        let [yt_dlp, deno, ffmpeg] = <[Found; 3]>::try_from(all).expect("drei Programme").map(|f| f.path);
        Ok(Programs { yt_dlp, deno, ffmpeg })
    }

    fn version_of(&self, path: &Path, arg: &str) -> Option<String> {
        let modified = path.metadata().and_then(|m| m.modified()).ok()?;
        let mut versions = self.versions.lock().unwrap();
        if let Some((seen, version)) = versions.get(path) { if *seen == modified { return version.clone(); } }
        let version = ask_version(path, arg);
        versions.insert(path.into(), (modified, version.clone()));
        version
    }

    /// Fehlendes, Beschädigtes oder Veraltetes laden. Läuft die Einrichtung schon, wartet der Aufruf auf sie.
    pub async fn install(self: &std::sync::Arc<Self>, progress: impl Fn(u64, u64, bool)) -> Result<(), Fail> {
        let _one = self.installing.lock().await;
        let tools = self.clone();
        let missing: Vec<&Tool> = blocking(move || TOOLS.iter().filter(|tool| !tools.find(tool).usable()).collect()).await?;
        if missing.is_empty() { return Ok(()); }
        self.busy.store(true, Ordering::SeqCst);
        let total = missing.iter().map(|tool| tool.size).sum();
        let mut before = 0;
        let mut result = Ok(());
        for tool in missing {
            progress(before, total, true);
            result = self.install_one(tool, |done| progress(before + done, total, true)).await;
            if result.is_err() { break; }
            before += tool.size;
        }
        self.busy.store(false, Ordering::SeqCst);
        progress(before, total, false);
        result.map_err(Fail::tools)
    }

    async fn install_one(&self, tool: &'static Tool, progress: impl Fn(u64)) -> Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        if super::free_space(&self.dir).is_some_and(|free| free < tool.size + 2 * tool.unpacked_size) {
            return Err("Auf dem Systemlaufwerk ist zu wenig Platz.".into());
        }
        let target = self.dir.join(tool.folder.unwrap_or(tool.exe));
        let download = target.with_extension("download");
        crate::transcribe::download_file(tool.url, tool.sha256, &download, tool.name, |done, _| progress(done)).await?;
        let before = tool.folder.map(|name| self.dir.join(format!("{name}.exe")));
        blocking(move || {
            let fresh = target.with_extension("new");
            remove(&fresh);
            let unpacked = if tool.folder.is_some() { unzip_all(&download, &fresh) } else { unzip_exe(&download, tool.exe, &fresh) };
            let _ = fs::remove_file(&download);
            unpacked?;
            if checksum(&fresh).as_deref() != Some(tool.unpacked_sha256) {
                remove(&fresh);
                return Err(format!("Prüfsumme stimmt nicht ({}). Download verworfen.", tool.name));
            }
            if tool.folder.is_some() { remove(&target); }
            fs::rename(&fresh, &target).map_err(|e| format!("{} konnte nicht ersetzt werden: {e}", tool.name))?;
            // Frühere Fassung als einzelne EXE
            if let Some(before) = before { let _ = fs::remove_file(before); }
            Ok(())
        }).await.map_err(|e| e.message)?
    }
}

fn remove(path: &Path) { let _ = if path.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) }; }

/// Ordner aus PATH. Nur vollständige Pfade: Ein relativer Eintrag zeigte je nach Startordner woandershin.
pub fn search_path() -> Vec<PathBuf> {
    std::env::var_os("PATH").map(|path| std::env::split_paths(&path).filter(|dir| dir.is_absolute()).collect()).unwrap_or_default()
}

/// Erste Zeile von `--version`, darin das erste Wort, das mit einer Ziffer beginnt
fn ask_version(path: &Path, arg: &str) -> Option<String> {
    use std::process::Stdio;
    let mut child = crate::hidden_command(path).arg(arg).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut out = child.stdout.take()?;
    let text = std::thread::spawn(move || { let mut text = Vec::new(); let _ = out.read_to_end(&mut text); text });
    let start = Instant::now();
    while child.try_wait().ok()?.is_none() {
        if start.elapsed() > Duration::from_secs(20) { let _ = child.kill(); let _ = child.wait(); return None; }
        std::thread::sleep(Duration::from_millis(20));
    }
    version_in(&String::from_utf8_lossy(&text.join().ok()?))
}

fn version_in(text: &str) -> Option<String> {
    let word = text.lines().next()?.split_whitespace().find(|w| w.starts_with(|c: char| c.is_ascii_digit()))?;
    Some(word.split(['-', '+']).next().unwrap_or(word).to_string())
}

fn numbers(version: &str) -> Vec<u64> { version.split('.').map_while(|n| n.parse().ok()).collect() }

pub async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, Fail> {
    tokio::task::spawn_blocking(work).await.map_err(|e| Fail::other(format!("Interner Fehler: {e}")))
}

/// Genau eine Datei aus dem Archiv holen; der Pfad im Archiv spielt keine Rolle und wird nie als Ziel benutzt.
fn unzip_exe(archive: &Path, exe: &str, dest: &Path) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(File::open(archive).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().map_err(|e| e.to_string())?.replace('\\', "/");
        if !name.rsplit('/').next().unwrap_or_default().eq_ignore_ascii_case(exe) { continue; }
        std::io::copy(&mut entry, &mut File::create(dest).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        return Ok(());
    }
    Err(format!("{exe} nicht im Download gefunden"))
}

/// Ganzes Archiv auspacken. Einträge, die aus dem Ordner hinauszeigen, gibt es in der geprüften Datei nicht.
fn unzip_all(archive: &Path, dest: &Path) -> Result<(), String> {
    zip::ZipArchive::new(File::open(archive).map_err(|e| e.to_string())?).and_then(|mut zip| zip.extract(dest)).map_err(|e| e.to_string())
}

/// Alle Dateien unter `root` mit ihrem Pfad darin, sortiert; bei einer einzelnen Datei nur sie
fn tree(root: &Path) -> Option<Vec<(String, PathBuf)>> {
    let meta = fs::metadata(root).ok()?;
    if meta.is_file() { return Some(vec![(String::new(), root.into())]); }
    let (mut files, mut folders) = (Vec::new(), vec![(String::new(), root.to_path_buf())]);
    while let Some((prefix, folder)) = folders.pop() {
        for entry in fs::read_dir(folder).ok()? {
            let entry = entry.ok()?;
            let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if entry.file_type().ok()?.is_dir() { folders.push((format!("{name}/"), entry.path())); } else { files.push((name, entry.path())); }
        }
    }
    files.sort();
    Some(files)
}

fn stamp(root: &Path) -> Option<Stamp> {
    let files = tree(root)?;
    let mut stamp = (files.len(), 0, SystemTime::UNIX_EPOCH);
    for (_, path) in files {
        let meta = path.metadata().ok()?;
        stamp = (stamp.0, stamp.1 + meta.len(), stamp.2.max(meta.modified().ok()?));
    }
    Some(stamp)
}

/// Datei: ihre SHA-256. Ordner: SHA-256 über „Pfad⏎Prüfsumme⏎“ aller Dateien.
fn checksum(root: &Path) -> Option<String> {
    let files = tree(root)?;
    if root.is_file() { return file_sha256(root); }
    let mut all = Sha256::new();
    for (name, path) in files { all.update(format!("{name}\n{}\n", file_sha256(&path)?)); }
    Some(hex(all))
}

fn hex(hasher: Sha256) -> String { hasher.finalize().iter().map(|b| format!("{b:02x}")).collect() }

fn file_sha256(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let (mut hasher, mut buffer) = (Sha256::new(), vec![0u8; 1 << 20]);
    loop {
        match file.read(&mut buffer).ok()? {
            0 => return Some(hex(hasher)),
            n => hasher.update(&buffer[..n]),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("quickrec-link-tools-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn tools_are_pinned_to_a_version() {
        for tool in TOOLS {
            assert!(tool.url.starts_with("https://github.com/") && tool.url.contains(tool.version) && !tool.url.contains("latest"), "{}", tool.name);
            for sha in [tool.sha256, tool.unpacked_sha256] { assert!(sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit())); }
            assert!(numbers(tool.version).as_slice() >= tool.oldest);
        }
    }

    #[test]
    fn missing_and_damaged_tools_are_reported_as_such() {
        let dir = folder("own");
        let tools = Tools::new(dir.clone(), vec![]);
        let deno = &TOOLS[1];
        assert_eq!(tools.find(deno).origin, Origin::Missing);
        // Richtige Größe, falscher Inhalt
        File::create(dir.join(deno.exe)).unwrap().set_len(deno.unpacked_size).unwrap();
        assert_eq!(tools.find(deno).origin, Origin::Damaged);
        assert_eq!(tools.programs().err().unwrap(), ["yt-dlp", "Deno", "ffmpeg"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    #[cfg(windows)]
    fn installed_programs_are_asked_for_their_version() {
        let (dir, pc) = (folder("empty"), folder("pc"));
        // „where.exe“ startet, nennt aber keine Version: kein brauchbares Programm.
        fs::copy(r"C:\Windows\System32\where.exe", pc.join("deno.exe")).unwrap();
        let tools = Tools::new(dir.clone(), vec![pc.clone()]);
        assert_eq!(tools.find(&TOOLS[1]).origin, Origin::Missing);
        // Bekannte Antworten: zu alt und neu genug
        let path = pc.join("deno.exe");
        let modified = path.metadata().unwrap().modified().unwrap();
        for (version, origin) in [("2.2.9", Origin::Outdated), ("2.3.0", Origin::System), ("2.10.1", Origin::System)] {
            tools.versions.lock().unwrap().insert(path.clone(), (modified, Some(version.into())));
            let found = tools.find(&TOOLS[1]);
            assert_eq!((found.origin, found.version.as_deref()), (origin, Some(version)));
        }
        for dir in [dir, pc] { fs::remove_dir_all(dir).unwrap(); }
    }

    #[test]
    fn versions_are_read_from_the_first_line() {
        for (text, version) in [("2026.12.12\n", "2026.12.12"), ("deno 2.9.10 (stable, release)\nv8 1", "2.9.10"), ("ffmpeg version 9.0-essentials_build Copyright", "9.0")] {
            assert_eq!(version_in(text).as_deref(), Some(version));
        }
        assert_eq!(version_in("ffmpeg version N-120000-gabc"), None);
    }

    #[test]
    fn a_folder_is_checked_with_all_its_files() {
        let dir = folder("tree");
        fs::create_dir_all(dir.join("x/b")).unwrap();
        for (name, text) in [("x/a.txt", "1"), ("x/b/c.txt", "2")] { fs::write(dir.join(name), text).unwrap(); }
        let before = checksum(&dir.join("x")).unwrap();
        assert_eq!(stamp(&dir.join("x")).unwrap().1, 2);
        fs::write(dir.join("x/b/c.txt"), "3").unwrap();
        assert_ne!(checksum(&dir.join("x")).unwrap(), before);
        fs::remove_dir_all(dir).unwrap();
    }
}
