//! Hilfsprozess für transcribe.cpp: `quickrec.exe --asr-worker <Laufzeit> <Modell> <WAV> <Sprache> <auto|cpu>`.
//!
//! Die Bibliothek läuft bewusst nicht im Hauptprogramm: Stürzt ein Grafiktreiber ab, endet nur dieser Prozess,
//! und Abbrechen heißt einfach beenden. Ausgabe: je Tonabschnitt eine JSON-Zeile (`Piece`).

use serde::{Deserialize, Serialize};

pub const FLAG: &str = "--asr-worker";
const RATE: usize = 16_000;

/// Ergebnis eines Tonabschnitts. Zeiten in Millisekunden ab Beginn der Aufnahme.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Piece { pub start: u64, pub end: u64, pub text: String, pub words: Vec<(u64, u64, String)> }

/// Leiseste Stelle zwischen zwei Positionen (Zehntelsekunden-Raster)
fn quietest(pcm: &[f32], from: usize, to: usize) -> usize {
    const FRAME: usize = RATE / 10;
    let energy = |i: usize| pcm[i..i + FRAME].iter().map(|s| (s * s) as f64).sum::<f64>();
    (from..to - FRAME).step_by(FRAME).min_by(|a, b| energy(*a).total_cmp(&energy(*b))).unwrap_or(from) + FRAME / 2
}

/// Aufnahme in Abschnitte von 60 bis 90 s teilen, jeweils an der leisesten Stelle. So gibt es Fortschritt,
/// und kein Wort wird zerschnitten.
fn split_pieces(pcm: &[f32]) -> Vec<(usize, usize)> {
    let (min, max) = (60 * RATE, 90 * RATE);
    let mut out = Vec::new();
    let mut start = 0;
    while pcm.len() - start > max {
        let cut = quietest(pcm, start + min, start + max);
        out.push((start, cut));
        start = cut;
    }
    if pcm.len() > start { out.push((start, pcm.len())); }
    out
}

/// Zeiten den Wörtern des Fließtexts zuordnen: Er enthält sicher alle Satzzeichen, die Wortliste je nach Modell nicht.
fn merge_words(text: &str, words: Vec<(u64, u64, String)>) -> Vec<(u64, u64, String)> {
    let words: Vec<_> = words.into_iter().map(|(a, b, w)| (a, b, w.trim().to_string())).filter(|w| !w.2.is_empty()).collect();
    let tokens: Vec<&str> = text.split_whitespace().collect();
    if tokens.len() != words.len() { return words; }
    words.into_iter().zip(tokens).map(|((a, b, _), token)| (a, b, token.to_string())).collect()
}

/// Wörter in praktisch lautlosen Stellen verwerfen: Bei stummem Mikrofon erfindet das Modell sonst ganze Sätze.
fn drop_silent_words(pcm: &[f32], text: String, words: Vec<(u64, u64, String)>) -> (String, Vec<(u64, u64, String)>) {
    const SILENCE: f32 = 0.001; // -60 dB
    const MARGIN_MS: u64 = 100;
    let at = |ms: u64| (ms as usize * RATE / 1000).min(pcm.len());
    let heard = |from: usize, to: usize| pcm[from..to].iter().any(|s| s.abs() > SILENCE);
    let count = words.len();
    let words: Vec<_> = words.into_iter().filter(|(a, b, _)| heard(at(a.saturating_sub(MARGIN_MS)), at(b + MARGIN_MS))).collect();
    if words.len() < count { return (words.iter().map(|w| w.2.as_str()).collect::<Vec<_>>().join(" "), words); }
    // Ohne Wortzeiten zählt der ganze Abschnitt.
    if count == 0 && !heard(0, pcm.len()) { return (String::new(), words); }
    (text, words)
}

fn read_wav(path: &str) -> Result<Vec<f32>, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Tondatei nicht lesbar: {e}"))?;
    // Die Datei stammt immer aus `write_wav`: 44 Byte Kopf, dann PCM16 mono mit 16 kHz.
    let pcm = bytes.get(44..).ok_or("Tondatei ist zu kurz")?;
    Ok(pcm.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32_768.0).collect())
}

/// Startet den Hilfsprozess, falls das Programm so aufgerufen wurde → Exitcode.
pub fn run_if_requested() -> Option<i32> {
    let args: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    if args.get(1).map(String::as_str) != Some(FLAG) { return None; }
    let result = match args.get(2..7) {
        Some([runtime, model, wav, lang, backend]) => run(runtime, model, wav, lang, backend == "cpu"),
        _ => Err("Aufruf unvollständig".into()),
    };
    Some(match result { Ok(()) => 0, Err(error) => { eprintln!("{error}"); 1 } })
}

#[cfg(windows)]
fn run(runtime: &str, model: &str, wav: &str, lang: &str, cpu_only: bool) -> Result<(), String> {
    use std::io::Write;
    let pcm = read_wav(wav)?;
    let engine = ffi::Engine::open(runtime, model, cpu_only)?;
    eprintln!("Recheneinheit: {}", engine.backend());
    let ms = |sample: usize| (sample * 1000 / RATE) as u64;
    let mut pieces: std::collections::VecDeque<_> = split_pieces(&pcm).into();
    while let Some((from, to)) = pieces.pop_front() {
        let (text, words, complete) = engine.transcribe(&pcm[from..to], (lang != "auto").then_some(lang))?;
        if !complete {
            // Abgebrochene Erkennung: anders geteilt gelingt sie meist; sonst fehlte Text, ohne dass es auffällt.
            let length = to - from;
            if length >= 10 * RATE {
                let cut = quietest(&pcm, from + length / 3, to - length / 3);
                pieces.push_front((cut, to));
                pieces.push_front((from, cut));
                continue;
            }
            eprintln!("Text ab {} s ist möglicherweise unvollständig", from / RATE);
        }
        let words = merge_words(&text, words);
        let (text, words) = drop_silent_words(&pcm[from..to], text, words);
        let words = words.into_iter().map(|(a, b, w)| (a + ms(from), b + ms(from), w)).collect();
        let piece = Piece { start: ms(from), end: ms(to), text, words };
        let mut out = std::io::stdout().lock();
        writeln!(out, "{}", serde_json::to_string(&piece).map_err(|e| e.to_string())?).and_then(|_| out.flush()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(not(windows))]
fn run(_: &str, _: &str, _: &str, _: &str, _: bool) -> Result<(), String> { Err("transcribe.cpp wird nur unter Windows unterstützt".into()) }

/// Bindung an `transcribe.dll` 0.6.0 (`include/transcribe.h`). Vor dem ersten Aufruf prüft `open` Version und Strukturgrößen.
#[cfg(windows)]
mod ffi {
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    #[repr(C)]
    pub struct BackendInit { size: u64, dir: *const c_char, allowed: u32 }
    #[repr(C)]
    pub struct RunParams {
        size: u64, task: c_int, timestamps: c_int, pnc: c_int, itn: c_int, diarize: c_int,
        language: *const c_char, target_language: *const c_char, keep_special_tags: bool,
        family: *const c_void, spec_k_drafts: i32, vocabulary: *const *const c_char, n_vocabulary: i32,
        prompt: *const c_char, prefix: *const c_char, style: c_int,
    }
    #[repr(C)]
    pub struct Word { size: u64, t0: i64, t1: i64, segment: c_int, first_token: c_int, n_tokens: c_int, text: *const c_char }

    const VERSION: &str = "0.6.0";
    const TIMESTAMPS_WORD: c_int = 3;
    const STYLE_CLEAN: c_int = 2;
    const MASK_CPU: u32 = 1;
    /// Abgeschnittener oder sich wiederholender Text: Das Teilergebnis bleibt lesbar.
    const PARTIAL: [c_int; 2] = [18, 19];
    const TOO_SHORT: c_int = 21;
    /// (Kennung in `transcribe_abi_struct`, Größe)
    pub const SIZES: [(c_int, usize); 3] = [(2, size_of::<RunParams>()), (7, size_of::<Word>()), (15, size_of::<BackendInit>())];

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryExW(name: *const u16, file: *mut c_void, flags: u32) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const c_char) -> *mut c_void;
    }
    const LOAD_WITH_ALTERED_SEARCH_PATH: u32 = 8;

    type Session = *mut c_void;
    struct Api {
        status: unsafe extern "C" fn(c_int) -> *const c_char,
        run_init: unsafe extern "C" fn(*mut RunParams),
        run: unsafe extern "C" fn(Session, *const f32, c_int, *const RunParams) -> c_int,
        text: unsafe extern "C" fn(Session) -> *const c_char,
        n_words: unsafe extern "C" fn(Session) -> c_int,
        word_init: unsafe extern "C" fn(*mut Word),
        word: unsafe extern "C" fn(Session, c_int, *mut Word) -> c_int,
        model: unsafe extern "C" fn(Session) -> *const c_void,
        backend: unsafe extern "C" fn(*const c_void) -> *const c_char,
    }

    /// Sitzung und Bibliothek leben bis zum Prozessende; das Betriebssystem räumt beide auf.
    pub struct Engine { api: Api, session: Session }

    unsafe fn string(p: *const c_char) -> String {
        if p.is_null() { String::new() } else { CStr::from_ptr(p).to_string_lossy().into_owned() }
    }

    impl Engine {
        pub fn open(runtime: &str, model: &str, cpu_only: bool) -> Result<Self, String> {
            let dll: Vec<u16> = Path::new(runtime).join("transcribe.dll").as_os_str().encode_wide().chain([0]).collect();
            let (dir, model) = (CString::new(runtime).map_err(|e| e.to_string())?, CString::new(model).map_err(|e| e.to_string())?);
            unsafe {
                let module = LoadLibraryExW(dll.as_ptr(), std::ptr::null_mut(), LOAD_WITH_ALTERED_SEARCH_PATH);
                if module.is_null() { return Err(format!("transcribe.dll konnte nicht geladen werden: {}", std::io::Error::last_os_error())); }
                // Der Funktionstyp ergibt sich aus dem Zielfeld; die Signaturen stehen in `Api` und unten.
                macro_rules! symbol {
                    ($name:literal) => {{
                        let p = GetProcAddress(module, concat!($name, "\0").as_ptr().cast());
                        if p.is_null() { return Err(concat!($name, " fehlt in transcribe.dll").into()); }
                        std::mem::transmute(p)
                    }};
                }
                let version: unsafe extern "C" fn() -> *const c_char = symbol!("transcribe_version");
                let version = string(version());
                if version != VERSION { return Err(format!("transcribe.cpp {version} passt nicht, erwartet wird {VERSION}")); }
                let struct_size: unsafe extern "C" fn(c_int) -> usize = symbol!("transcribe_abi_struct_size");
                if SIZES.iter().any(|(id, size)| struct_size(*id) != *size) { return Err("transcribe.dll hat eine unerwartete Schnittstelle".into()); }
                let api = Api {
                    status: symbol!("transcribe_status_string"),
                    run_init: symbol!("transcribe_run_params_init"),
                    run: symbol!("transcribe_run"),
                    text: symbol!("transcribe_full_text"),
                    n_words: symbol!("transcribe_n_words"),
                    word_init: symbol!("transcribe_word_init"),
                    word: symbol!("transcribe_get_word"),
                    model: symbol!("transcribe_get_model"),
                    backend: symbol!("transcribe_model_backend"),
                };
                let check = |code: c_int, what: &str| if code == 0 { Ok(()) } else { Err(format!("{what}: {}", string((api.status)(code)))) };
                let backend_init: unsafe extern "C" fn(*mut BackendInit) = symbol!("transcribe_backend_init_params_init");
                let init: unsafe extern "C" fn(*const BackendInit) -> c_int = symbol!("transcribe_init_backends_ex");
                let mut params: BackendInit = std::mem::zeroed();
                backend_init(&mut params);
                params.dir = dir.as_ptr();
                if cpu_only { params.allowed = MASK_CPU; }
                check(init(&params), "Recheneinheit nicht verfügbar")?;
                let open: unsafe extern "C" fn(*const c_char, *const c_void, *const c_void, *mut Session) -> c_int = symbol!("transcribe_open");
                let mut session = std::ptr::null_mut();
                check(open(model.as_ptr(), std::ptr::null(), std::ptr::null(), &mut session), "Modell konnte nicht geladen werden")?;
                Ok(Self { api, session })
            }
        }

        pub fn backend(&self) -> String { unsafe { string((self.api.backend)((self.api.model)(self.session))) } }

        /// → (Text, Wörter mit Start und Ende in ms ab Abschnittsbeginn, vollständig erkannt?)
        pub fn transcribe(&self, pcm: &[f32], lang: Option<&str>) -> Result<(String, Vec<(u64, u64, String)>, bool), String> {
            let lang = lang.map(CString::new).transpose().map_err(|e| e.to_string())?;
            unsafe {
                let mut params: RunParams = std::mem::zeroed();
                (self.api.run_init)(&mut params);
                params.timestamps = TIMESTAMPS_WORD;
                params.style = STYLE_CLEAN;
                if let Some(lang) = &lang { params.language = lang.as_ptr(); }
                let code = (self.api.run)(self.session, pcm.as_ptr(), pcm.len() as c_int, &params);
                if code == TOO_SHORT { return Ok((String::new(), Vec::new(), true)); }
                if code != 0 && !PARTIAL.contains(&code) { return Err(format!("Erkennung fehlgeschlagen: {}", string((self.api.status)(code)))); }
                let mut words = Vec::new();
                for i in 0..(self.api.n_words)(self.session) {
                    let mut word: Word = std::mem::zeroed();
                    (self.api.word_init)(&mut word);
                    if (self.api.word)(self.session, i, &mut word) == 0 && !word.text.is_null() {
                        words.push((word.t0.max(0) as u64, word.t1.max(word.t0).max(0) as u64, string(word.text)));
                    }
                }
                Ok((string((self.api.text)(self.session)).trim().to_string(), words, code == 0))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pieces_cut_in_silence_and_cover_everything() {
        let mut pcm = vec![0.5f32; 200 * RATE];
        for quiet in [70, 150] { pcm[quiet * RATE..(quiet + 1) * RATE].fill(0.0); }
        let pieces = split_pieces(&pcm);
        assert_eq!(pieces.first().unwrap().0, 0);
        assert_eq!(pieces.last().unwrap().1, pcm.len());
        assert!(pieces.windows(2).all(|p| p[0].1 == p[1].0));
        assert!((70 * RATE..71 * RATE).contains(&pieces[0].1) && (150 * RATE..151 * RATE).contains(&pieces[1].1));
        assert!(pieces.iter().all(|(a, b)| b - a <= 90 * RATE));
        assert!(split_pieces(&[]).is_empty());
    }

    #[test]
    fn word_times_keep_the_punctuation_of_the_text() {
        let words = vec![(0, 10, " Hallo".to_string()), (20, 30, "Welt".to_string())];
        assert_eq!(merge_words("Hallo, Welt.", words.clone()), vec![(0, 10, "Hallo,".into()), (20, 30, "Welt.".into())]);
        assert_eq!(merge_words("Hallo schöne Welt.", words)[1].2, "Welt");
    }

    #[test]
    fn invented_words_in_silence_are_dropped() {
        let mut pcm = vec![0.0f32; 4 * RATE];
        pcm[..RATE].fill(0.1);
        let words = || vec![(100, 900, "Hallo".to_string()), (2500, 2900, "erfunden".to_string())];
        assert_eq!(drop_silent_words(&pcm, "Hallo erfunden".into(), words()), ("Hallo".into(), vec![(100, 900, "Hallo".into())]));
        assert_eq!(drop_silent_words(&vec![0.0; RATE], "erfunden".into(), Vec::new()), (String::new(), Vec::new()));
        pcm.fill(0.01);
        assert_eq!(drop_silent_words(&pcm, "Hallo erfunden".into(), words()).1.len(), 2);
    }

    /// Größen laut C-Compiler für `transcribe.h` 0.6.0 (x64)
    #[cfg(windows)]
    #[test]
    fn struct_sizes_match_the_c_header() { assert_eq!(ffi::SIZES, [(2, 112), (7, 48), (15, 24)]); }
}
