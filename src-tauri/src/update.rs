//! New versions from the GitHub releases: report them, and install only when the user asks.
//! The setup runs only if its SHA-256 matches the digest GitHub publishes for the release asset.

use std::{fs, io::Write, path::PathBuf, time::Duration};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

const LATEST_RELEASE: &str = "https://api.github.com/repos/TEMKENG/quickrec-app/releases/latest";
const DOWNLOADS: &str = "https://github.com/TEMKENG/quickrec-app/releases/download/";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
    #[serde(default)]
    size: u64,
}

#[derive(Debug, PartialEq)]
struct Setup {
    url: String,
    sha256: String,
    size: u64,
}

#[derive(Debug, PartialEq)]
struct Found {
    version: String,
    /// Missing when the release has no setup that can be verified.
    setup: Option<Setup>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    installable: bool,
    size: u64,
}

fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let mut parts = text.strip_prefix('v').unwrap_or(text).split('.').map(|part| part.parse::<u64>().ok());
    let version = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(version)
}

/// The release as an update for `current`, or `None` if it is not newer.
fn newer(release: Release, current: &str, downloads: &str) -> Option<Found> {
    if release.draft || release.prerelease {
        return None;
    }
    let (major, minor, patch) = parse_version(&release.tag_name)?;
    if (major, minor, patch) <= parse_version(current)? {
        return None;
    }
    let version = format!("{major}.{minor}.{patch}");
    let name = format!("QuickRec_{version}_x64-setup.exe");
    let setup = release.assets.into_iter().find(|asset| asset.name == name).and_then(|asset| {
        let sha256 = asset.digest?.strip_prefix("sha256:")?.to_ascii_lowercase();
        let valid = sha256.len() == 64 && sha256.bytes().all(|b| b.is_ascii_hexdigit());
        (valid && asset.browser_download_url.starts_with(downloads))
            .then(|| Setup { url: asset.browser_download_url, sha256, size: asset.size })
    });
    Some(Found { version, setup })
}

/// Release address and allowed download prefix. Only debug builds can point both to a local test server.
fn sources() -> (String, String) {
    if cfg!(debug_assertions) {
        if let Ok(url) = std::env::var("QR_UPDATE_URL") {
            let prefix = url.rsplit_once('/').map_or(url.clone(), |(base, _)| format!("{base}/"));
            return (url, prefix);
        }
    }
    (LATEST_RELEASE.into(), DOWNLOADS.into())
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("QuickRec/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

async fn latest(current: &str) -> Result<Option<Found>, String> {
    let (url, downloads) = sources();
    let response = client()?.get(url).send().await.map_err(|e| e.to_string())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None); // no release yet
    }
    let release = response.error_for_status().map_err(|e| e.to_string())?.json::<Release>().await.map_err(|e| e.to_string())?;
    Ok(newer(release, current, &downloads))
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    // Self-tests must not depend on the network or on what is published.
    if std::env::var("QR_SELFTEST").is_ok() {
        return Ok(None);
    }
    Ok(latest(&app.package_info().version.to_string()).await?.map(|found| UpdateInfo {
        version: found.version,
        installable: found.setup.is_some(),
        size: found.setup.map_or(0, |setup| setup.size),
    }))
}

/// Download folder of the verified setup. The next start of an update replaces it.
fn setup_path(app: &AppHandle, version: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("update");
    Ok(dir.join(format!("QuickRec_{version}_x64-setup.exe")))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Loads and verifies the setup of the newest release, then returns its version.
/// The address is read from GitHub again here, never taken from the window.
#[tauri::command]
pub async fn update_download(app: AppHandle) -> Result<String, String> {
    let found = latest(&app.package_info().version.to_string()).await?.ok_or("Es gibt keine neuere Version.")?;
    let setup = found.setup.ok_or("Diese Version hat kein prüfbares Setup.")?;
    let path = setup_path(&app, &found.version)?;
    let dir = path.parent().ok_or("Kein Update-Ordner")?;
    let _ = fs::remove_dir_all(dir);
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let part = path.with_extension("part");
    let mut response = client()?.get(&setup.url).send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
    let mut file = fs::File::create(&part).map_err(|e| e.to_string())?;
    let (mut hasher, mut done) = (Sha256::new(), 0u64);
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        done += chunk.len() as u64;
        if done > setup.size {
            return Err("Der Download ist größer als angekündigt.".into());
        }
        hasher.update(&chunk);
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        let _ = app.emit_to("main", "update-progress", (done * 100 / setup.size.max(1)) as u32);
    }
    drop(file);
    if hex(&hasher.finalize()) != setup.sha256 {
        let _ = fs::remove_file(&part);
        return Err("Die Prüfsumme des Setups stimmt nicht. Es wurde verworfen.".into());
    }
    fs::rename(&part, &path).map_err(|e| e.to_string())?;
    Ok(found.version)
}

/// Starts the downloaded setup and closes QuickRec. The setup updates the app and starts it again.
#[tauri::command]
pub async fn update_install(app: AppHandle, version: String) -> Result<(), String> {
    parse_version(&version).ok_or("Ungültige Version")?;
    if app.state::<crate::Rec>().0.lock().map_err(|e| e.to_string())?.is_some() {
        return Err("Während einer Aufnahme wird nicht aktualisiert.".into());
    }
    let path = setup_path(&app, &version)?;
    if !path.is_file() {
        return Err("Das Setup wurde noch nicht geladen.".into());
    }
    // Same switches as Tauri's own updater: progress window only, update mode, restart afterwards.
    std::process::Command::new(&path).args(["/P", "/R", "/UPDATE"]).spawn()
        .map_err(|e| format!("Das Setup konnte nicht gestartet werden: {e}"))?;
    crate::shutdown(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, url: &str, digest: Option<&str>) -> Release {
        let version = tag.trim_start_matches('v');
        Release {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
            assets: vec![Asset { name: format!("QuickRec_{version}_x64-setup.exe"), browser_download_url: url.into(), digest: digest.map(Into::into), size: 7 }],
        }
    }

    #[test]
    fn only_newer_versions_are_reported() {
        let digest = format!("sha256:{}", "a".repeat(64));
        let url = format!("{DOWNLOADS}v0.7.0/setup.exe");
        let found = newer(release("v0.7.0", &url, Some(&digest)), "0.6.0", DOWNLOADS).unwrap();
        assert_eq!(found.version, "0.7.0");
        assert_eq!(found.setup.unwrap().sha256, "a".repeat(64));
        assert!(newer(release("v0.10.0", &url, None), "0.9.0", DOWNLOADS).is_some());
        assert!(newer(release("v0.6.0", &url, None), "0.6.0", DOWNLOADS).is_none());
        assert!(newer(release("v0.5.0", &url, None), "0.6.0", DOWNLOADS).is_none());
        assert!(newer(release("nightly", &url, None), "0.6.0", DOWNLOADS).is_none());
        let mut draft = release("v0.7.0", &url, Some(&digest));
        draft.draft = true;
        assert!(newer(draft, "0.6.0", DOWNLOADS).is_none());
    }

    #[test]
    fn a_setup_needs_a_digest_and_the_release_address() {
        let digest = format!("sha256:{}", "b".repeat(64));
        let good = format!("{DOWNLOADS}v0.7.0/setup.exe");
        assert!(newer(release("v0.7.0", &good, None), "0.6.0", DOWNLOADS).unwrap().setup.is_none());
        assert!(newer(release("v0.7.0", &good, Some("sha256:1234")), "0.6.0", DOWNLOADS).unwrap().setup.is_none());
        let foreign = newer(release("v0.7.0", "https://example.com/setup.exe", Some(&digest)), "0.6.0", DOWNLOADS);
        assert!(foreign.unwrap().setup.is_none());
    }
}
