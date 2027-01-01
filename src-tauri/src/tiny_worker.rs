//! Hilfsprozess für TinyASR: `quickrec.exe --tiny-worker <Modellordner> <WAV> <Sprache>`.
//!
//! Wie bei `asr_worker` läuft die Erkennung außerhalb der App: Ein Absturz beendet nur diesen Prozess,
//! und Abbrechen heißt einfach beenden. Ausgabe: je Satzabschnitt eine Zeile wie bei sherpa-onnx
//! („Start -- Ende: Text“, Sekunden).

use std::io::Write;
use std::path::Path;

pub const FLAG: &str = "--tiny-worker";

/// Angebotene Sprachen → Modellpaket, das sie enthält.
pub const LANGUAGES: [(&str, &str); 6] = [
    ("de", "fr-de.tzf"), ("fr", "fr-de.tzf"),
    ("en", "en-es-it-pt.tzf"), ("es", "en-es-it-pt.tzf"), ("it", "en-es-it-pt.tzf"), ("pt", "en-es-it-pt.tzf"),
];
pub const VAD_FILE: &str = "silero_vad.onnx";
pub const LID_FILE: &str = "tinylid.bin";

fn pack(lang: &str) -> Option<&'static str> { LANGUAGES.iter().find(|(code, _)| *code == lang).map(|(_, file)| *file) }

/// Sprache aus der Aufnahme bestimmen: erst die erste Minute, bei Stille am Anfang die ganze Aufnahme.
fn detect(dir: &Path, pcm: &[f32], threads: usize) -> Result<String, String> {
    let mut lid = tinyasr::lid::Model::from_file(dir.join(LID_FILE))?;
    lid.set_vad(&std::fs::read(dir.join(VAD_FILE)).map_err(|e| e.to_string())?)?;
    lid.set_threads(threads);
    let candidates: Vec<&str> = LANGUAGES.iter().map(|(code, _)| *code).collect();
    let minute = &pcm[..pcm.len().min(60 * tinyasr::SAMPLE_RATE as usize)];
    Ok(lid.detect(minute, &candidates).or_else(|| lid.detect(pcm, &candidates)).map_or_else(|| "en".into(), |(code, _)| code))
}

fn run(dir: &str, wav: &str, lang: &str) -> Result<(), String> {
    let dir = Path::new(dir);
    let bytes = std::fs::read(wav).map_err(|e| format!("Tondatei nicht lesbar: {e}"))?;
    // Die Datei stammt immer aus `write_wav`: 44 Byte Kopf, dann PCM16 mono mit 16 kHz.
    let pcm: Vec<f32> = bytes.get(44..).ok_or("Tondatei ist zu kurz")?
        .chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32_768.0).collect();
    let threads = std::thread::available_parallelism().map(|n| n.get().min(8)).unwrap_or(4);
    let lang = if lang == "auto" || lang.is_empty() { detect(dir, &pcm, threads)? } else { lang.to_string() };
    let file = pack(&lang).ok_or_else(|| format!("TinyASR unterstützt die Sprache „{lang}“ in QuickRec nicht."))?;
    eprintln!("Sprache: {lang}");
    let mut models = tinyasr::Models::load_file(dir.join(file), dir.join(VAD_FILE))?;
    models.set_threads(threads);
    let mut transcription = tinyasr::Transcription::new(&models, &lang, tinyasr::DEFAULT_BEAM)?;
    transcription.push(&pcm);
    transcription.finish();
    let mut out = std::io::stdout().lock();
    for words in transcription {
        let Some((first, last)) = words.first().zip(words.last()) else { continue };
        let mut text = String::new();
        for word in &words {
            if !text.is_empty() && !word.join { text.push(' '); }
            text.push_str(&word.text);
        }
        // Ein Zeilenumbruch im Text würde die Zeile zerteilen.
        let text = text.replace(['\r', '\n'], " ");
        writeln!(out, "{:.3} -- {:.3}: {text}", first.start, last.end).and_then(|_| out.flush()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Startet den Hilfsprozess, falls das Programm so aufgerufen wurde → Exitcode.
pub fn run_if_requested() -> Option<i32> {
    let args: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    if args.get(1).map(String::as_str) != Some(FLAG) { return None; }
    let result = match args.get(2..5) {
        Some([dir, wav, lang]) => run(dir, wav, lang),
        _ => Err("Aufruf unvollständig".into()),
    };
    Some(match result { Ok(()) => 0, Err(error) => { eprintln!("{error}"); 1 } })
}

#[cfg(test)]
mod tests {
    #[test]
    fn every_language_has_a_pack() {
        for (code, file) in super::LANGUAGES { assert_eq!(super::pack(code), Some(file)); }
        assert_eq!(super::pack("ru"), None);
    }
}
