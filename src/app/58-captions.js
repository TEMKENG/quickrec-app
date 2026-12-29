/* ---------- Untertitel auf dem Video ---------- */
// Eine echte Textspur statt eines eigenen Overlays: So bleiben die Untertitel auch im Vollbild sichtbar,
// und das Untertitelmenü des Players schaltet dieselbe Einstellung wie der Knopf.
const CAPTION_LINE = 42, CAPTION_PAUSE_MS = 700;
let captionTrack = null, captionKey = '', captionsOn = localStorage.getItem('quickrecCaptions') !== 'off';

/** Lange Beiträge in lesbare Abschnitte von höchstens zwei Zeilen teilen. */
function captionChunks({ cues, words }) {
  const chunks = [];
  cues.forEach((cue, i) => {
    let chunk = null;
    cue.text.split(/\s+/).filter(Boolean).forEach((text, k) => {
      const [start, end] = words[i][k] || [cue.start, cue.end], previous = chunk?.words.at(-1);
      const full = chunk && (chunk.length + 1 + text.length > CAPTION_LINE * 2 - 8
        || start - previous.end > CAPTION_PAUSE_MS || /[.!?…]$/.test(previous.text) && chunk.length > CAPTION_LINE / 2);
      if (!chunk || full) chunks.push(chunk = { words:[], length:-1 });
      chunk.words.push({ text, start, end }); chunk.length += text.length + 1;
    });
  });
  return chunks;
}
const captionStamp = ms => new Date(ms).toISOString().slice(11, 23);
const captionEscape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Zeitmarken im Text lassen den Player noch nicht gesprochene Wörter abgeschwächt zeigen. */
function captionText(chunk, measured) {
  let line = 0, last = chunk.words[0].start;
  // Zwei Zeilen möglichst gleich lang umbrechen.
  const wrap = chunk.length > CAPTION_LINE ? chunk.length / 2 : Infinity;
  let broken = false;
  return chunk.words.map((word, i) => {
    const stamp = measured && i && word.start > last ? `<${captionStamp(word.start)}>` : '';
    if (stamp) last = word.start;
    const gap = !i ? '' : !broken && line >= wrap ? (broken = true, '\n') : ' ';
    line += word.text.length + 1;
    return gap + stamp + captionEscape(word.text);
  }).join('');
}
function updateCaptions() {
  $('captionsBtn').hidden = !syncData;
  // Während des Bearbeitens nicht bei jedem Tastendruck neu aufbauen.
  const key = syncData ? JSON.stringify([current?.path, syncData.measured, syncData.cues, syncData.words]) : '';
  if (key !== captionKey) {
    captionKey = key;
    if (syncData && !captionTrack) {
      captionTrack = $('player').addTextTrack('captions', 'Transkript');
      $('player').textTracks.addEventListener('change', () => setCaptions(captionTrack.mode === 'showing'));
    }
    if (captionTrack) {
      // Eine ausgeschaltete Spur gibt ihre Einträge nicht heraus.
      if (captionTrack.mode === 'disabled') captionTrack.mode = 'hidden';
      for (const cue of [...captionTrack.cues]) captionTrack.removeCue(cue);
      const chunks = syncData ? captionChunks(syncData) : [];
      chunks.forEach((chunk, i) => {
        const start = chunk.words[0].start, next = chunks[i + 1]?.words[0].start ?? Infinity;
        const end = Math.max(start + 1, Math.min(chunk.words.at(-1).end + 400, next));
        captionTrack.addCue(new VTTCue(start / 1000, end / 1000, captionText(chunk, syncData.measured)));
      });
    }
  }
  showCaptions();
}
function showCaptions() {
  const mode = captionsOn ? 'showing' : 'hidden';
  if (captionTrack && captionTrack.mode !== mode && !(mode === 'hidden' && captionTrack.mode === 'disabled')) captionTrack.mode = mode;
  $('captionsBtn').setAttribute('aria-pressed', String(captionsOn));
}
function setCaptions(on) {
  if (on !== captionsOn && syncData) { captionsOn = on; localStorage.setItem('quickrecCaptions', on ? 'on' : 'off'); }
  showCaptions();
}
$('captionsBtn').onclick = () => setCaptions(!captionsOn);
// „C“ wie bei YouTube, aber nie beim Schreiben oder in Dialogen.
window.addEventListener('keydown', event => {
  if (event.key.toLowerCase() !== 'c' || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
  if ($('captionsBtn').hidden || !$('captionsBtn').offsetParent || document.querySelector('dialog[open]')) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  setCaptions(!captionsOn);
});
