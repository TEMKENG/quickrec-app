/* ---------- Zeitmarken pro Wort ---------- */
// Unabhängig vom Erkennungsmodell: Aus Beitrag (Start, Ende, Text) und Ton entsteht für jedes Wort ein Zeitraum.
// Die Wörter werden auf die Sprechabschnitte zwischen hörbaren Pausen verteilt; so summiert sich kein Fehler auf.
const FRAME_MS: u64 = 10;
/// Kürzere Lücken sind Verschlusslaute (p, t, k) oder Schwankungen im Rauschen, keine Pausen.
const MIN_PAUSE: usize = 20;

/// Ein Wort mit Start und Ende in Millisekunden; `<name>.words` enthält je Untertitel eine Liste davon.
type Word = (u64, u64, String);

fn frame_levels(pcm: &[u8]) -> Vec<f64> {
    pcm.chunks_exact(320).map(|frame| {
        let sum: f64 = frame.chunks_exact(2).map(|b| (i16::from_le_bytes([b[0], b[1]]) as f64).powi(2)).sum();
        10.0 * (sum / 160.0 + 1.0).log10()
    }).collect()
}

/// Sprechdauer eines Wortes grob schätzen. Zahlen werden ausgeschrieben gesprochen („145“ = einhundertfünfundvierzig).
fn word_weight(word: &str) -> f64 {
    let digits = word.chars().filter(char::is_ascii_digit).count();
    let spoken = match digits { 0 => 0, 1 => 4, 2 => 11, 3 => 24, 4 => 26, n => n * 7 };
    (word.chars().filter(|c| c.is_alphabetic()).count() + spoken + 1) as f64
}

fn ends_phrase(word: &str) -> bool { word.ends_with(['.', ',', '!', '?', ':', ';', '–', '-', '…']) }

/// Sprechabschnitte (Anfang, Ende in Frames) innerhalb eines Beitrags.
fn speech_runs(levels: &[f64], from: usize, to: usize) -> Vec<(usize, usize)> {
    let part = &levels[from..to];
    let mut sorted = part.to_vec();
    sorted.sort_by(f64::total_cmp);
    let (floor, peak) = (sorted[sorted.len() / 20], sorted[sorted.len() * 19 / 20]);
    if peak - floor < 6.0 { return vec![(from, to)]; }
    let limit = floor + (peak - floor) * 0.3;
    let mut runs: Vec<(usize, usize)> = Vec::new();
    for (i, level) in part.iter().enumerate() {
        if *level < limit { continue; }
        let at = from + i;
        match runs.last_mut() {
            Some(run) if at - run.1 < MIN_PAUSE => run.1 = at + 1,
            _ => runs.push((at, at + 1)),
        }
    }
    // Knackser fallen weg, solange noch Sprache übrig bleibt.
    if runs.iter().any(|r| r.1 - r.0 >= 6) { runs.retain(|r| r.1 - r.0 >= 6); }
    runs
}

/// Zeiträume (Start, Ende in ms) für alle Wörter eines Beitrags.
fn align_words(levels: &[f64], start: u64, end: u64, words: &[&str]) -> Vec<[u64; 2]> {
    if words.is_empty() { return Vec::new(); }
    let to = ((end / FRAME_MS) as usize).min(levels.len());
    let from = ((start / FRAME_MS) as usize).min(to);
    if to - from < 2 { return spread(start, end.max(start), words); }
    let mut runs = speech_runs(levels, from, to);
    // Mehr Abschnitte als Wörter: die kürzesten Pausen schließen.
    while runs.len() > words.len() {
        let i = (1..runs.len()).min_by_key(|i| runs[*i].0 - runs[*i - 1].1).unwrap_or(1);
        runs[i - 1].1 = runs[i].1;
        runs.remove(i);
    }
    let weights: Vec<f64> = words.iter().map(|w| word_weight(w)).collect();
    let mut sums = vec![0.0];
    for w in &weights { sums.push(sums[sums.len() - 1] + w); }
    let spoken: usize = runs.iter().map(|r| r.1 - r.0).sum();
    let rate = spoken as f64 / sums[words.len()];
    // cost[r][w]: beste Verteilung der ersten w Wörter auf die ersten r Abschnitte
    let (n, m) = (words.len(), runs.len());
    let mut cost = vec![vec![f64::INFINITY; n + 1]; m + 1];
    let mut back = vec![vec![0usize; n + 1]; m + 1];
    cost[0][0] = 0.0;
    for r in 1..=m {
        let length = (runs[r - 1].1 - runs[r - 1].0) as f64;
        for w in r..=n - (m - r) {
            for p in r - 1..w {
                if !cost[r - 1][p].is_finite() { continue; }
                let expected = rate * (sums[w] - sums[p]);
                let mut c = cost[r - 1][p] + (length - expected).powi(2) / (expected + 10.0);
                if r < m {
                    // Eine lange Pause gehört hinter ein Satzzeichen.
                    let pause = (runs[r].0 - runs[r - 1].1) as f64;
                    c += if ends_phrase(words[w - 1]) { -pause.min(60.0) * 0.3 } else { pause.min(60.0) * 0.1 };
                }
                if c < cost[r][w] { cost[r][w] = c; back[r][w] = p; }
            }
        }
    }
    let mut out = Vec::with_capacity(n);
    let mut w = n;
    for r in (1..=m).rev() {
        let p = back[r][w];
        let mut part = spread(runs[r - 1].0 as u64 * FRAME_MS, runs[r - 1].1 as u64 * FRAME_MS, &words[p..w]);
        part.append(&mut out);
        out = part;
        w = p;
    }
    out
}

/// Zeiträume für alle Beiträge (Start, Ende, Text). Whisper setzt Beitragsgrenzen manchmal mitten in ein Wort;
/// solche Nachbarn werden gemeinsam verteilt, damit der Fehler der Grenze nicht auf die Wörter übergeht.
fn align_cues(pcm: &[u8], cues: &[(u64, u64, &str)]) -> Vec<Vec<[u64; 2]>> {
    const MAX_GROUP_MS: u64 = 60_000;
    let levels = frame_levels(pcm);
    let cut_in_speech = |a: &(u64, u64, &str), b: &(u64, u64, &str)| {
        let (from, border, to) = ((a.0 / FRAME_MS) as usize, (b.0 / FRAME_MS) as usize, ((b.1 / FRAME_MS) as usize).min(levels.len()));
        b.0 <= a.1 + 50 && from + 1 < to && speech_runs(&levels, from, to).iter().any(|run| run.0 < border && border < run.1)
    };
    let mut out = Vec::with_capacity(cues.len());
    let mut first = 0;
    while first < cues.len() {
        let mut last = first;
        while last + 1 < cues.len() && cues[last + 1].1.saturating_sub(cues[first].0) <= MAX_GROUP_MS && cut_in_speech(&cues[last], &cues[last + 1]) { last += 1; }
        let words: Vec<&str> = cues[first..=last].iter().flat_map(|c| c.2.split_whitespace()).collect();
        let mut times = align_words(&levels, cues[first].0, cues[last].1, &words).into_iter();
        for cue in &cues[first..=last] { out.push(times.by_ref().take(cue.2.split_whitespace().count()).collect()); }
        first = last + 1;
    }
    out
}

/// Zeitraum nach Wortlänge aufteilen.
fn spread(start: u64, end: u64, words: &[&str]) -> Vec<[u64; 2]> {
    let total: f64 = words.iter().map(|w| word_weight(w)).sum();
    let mut sum = 0.0;
    let at = |sum: f64| start + ((end - start) as f64 * sum / total).round() as u64;
    words.iter().map(|word| {
        let from = at(sum);
        sum += word_weight(word);
        [from, at(sum)]
    }).collect()
}

/// Wortzeiten zu den Untertiteln berechnen und als `<name>.words` ablegen.
/// Ohne sie bleibt die Markierung pro Beitrag; ein Fehler darf das fertige Transkript deshalb nicht verwerfen.
fn write_words(entry: &Path, srt: &str, pcm: &[u8]) {
    let cues = parse_cues(srt);
    let spans: Vec<(u64, u64, &str)> = cues.iter().map(|c| (c.start, c.end, c.text.as_str())).collect();
    let words: Vec<Vec<Word>> = align_cues(pcm, &spans).into_iter().zip(&cues)
        .map(|(times, cue)| times.into_iter().zip(cue.text.split_whitespace()).map(|(t, w)| (t[0], t[1], w.to_string())).collect())
        .collect();
    let file = sidecar(entry, "words");
    let saved = !words.is_empty() && serde_json::to_string(&words).is_ok_and(|json| fs::write(&file, json).is_ok());
    if !saved { let _ = fs::remove_file(file); }
}

fn read_words(entry: &Path) -> Option<Vec<Vec<Word>>> {
    serde_json::from_str(&fs::read_to_string(sidecar(entry, "words")).ok()?).ok()
}

/// Wortzeiten für den aktuellen Text eines Untertitels. Nach einer Bearbeitung behalten unveränderte Wörter
/// am Anfang und Ende ihre Zeit; dazwischen wird der freie Zeitraum nach Wortlänge aufgeteilt.
fn cue_words(cue: &Cue, stored: &[Word]) -> Vec<[u64; 2]> {
    let words: Vec<&str> = cue.text.split_whitespace().collect();
    let head = words.iter().zip(stored).take_while(|(a, b)| **a == b.2).count();
    let rest = words.len().min(stored.len()) - head;
    let tail = words.iter().rev().zip(stored.iter().rev()).take(rest).take_while(|(a, b)| **a == b.2).count();
    let time = |word: &Word| [word.0, word.1];
    let from = if head > 0 { stored[head - 1].1 } else { stored.first().map_or(cue.start, |w| w.0) };
    let to = if tail > 0 { stored[stored.len() - tail].0 } else { stored.last().map_or(cue.end, |w| w.1) };
    let mut out: Vec<[u64; 2]> = stored[..head].iter().map(time).collect();
    out.extend(spread(from, to.max(from), &words[head..words.len() - tail]));
    out.extend(stored[stored.len() - tail..].iter().map(time));
    out
}
