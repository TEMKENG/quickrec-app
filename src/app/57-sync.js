/* ---------- Video und Transkript synchron ---------- */
// Zeitmarken kommen aus der .srt neben dem Video; die Zuordnung zu Textzeilen rechnet das Backend.
let syncData = null, syncRequest = 0, syncScrolledAt = 0, syncTimer = 0;

async function syncTranscript() {
  const request = ++syncRequest, path = current?.path, editing = !$('trEditor').hidden;
  const text = editing ? $('trEditor').value : $('trText').textContent;
  let data = null;
  if (path && $('player').getAttribute('src') && text) data = await invoke('transcript_timeline', { path, text });
  if (request !== syncRequest) return;
  syncData = data?.cues.length ? data : null;
  // Whisper setzt Beitragsgrenzen ungenau; mit gemessenen Wörtern beginnt der Beitrag beim ersten Wort.
  if (syncData) syncData.starts = syncData.cues.map((cue, i) => syncData.measured && syncData.words[i].length ? syncData.words[i][0][0] : cue.start);
  updateCaptions();
  document.body.classList.toggle('synced', Boolean(syncData));
  $('trNow').hidden = true;
  $('trMirror').hidden = !editing;
  if (editing) markRows($('trMirror'), text); else if (syncData?.lines) markRows($('trText'), text);
  syncPlayhead();
}
/** Jeden Beitrag in ein eigenes Element setzen; der sichtbare Text bleibt Zeichen für Zeichen gleich. */
function markRows(box, text) {
  const rows = text.split('\n'), nodes = [];
  let next = 0;
  (syncData?.lines || []).forEach(([first, last], index) => {
    if (first > next) nodes.push(rows.slice(next, first).join('\n') + '\n');
    const cue = document.createElement('span');
    cue.className = 'cue';
    cue.dataset.cue = index;
    cue.textContent = rows.slice(first, last + 1).join('\n');
    nodes.push(cue);
    next = last + 1;
    if (next < rows.length) nodes.push('\n');
  });
  if (next < rows.length) nodes.push(rows.slice(next).join('\n'));
  // Die Spiegelfläche braucht am Ende eine Leerzeile wie das Textfeld.
  if (box.id === 'trMirror') nodes.push('\n ');
  box.replaceChildren(...nodes);
}
/** Textstellen der Wörter eines Beitrags. Eine Uhrzeit oder ein Name davor zählt nicht mit. */
function wordRanges(cue) {
  const times = syncData.words[cue.dataset.cue], found = [...cue.textContent.matchAll(/\S+/g)];
  return found.length < times.length ? [] : found.slice(found.length - times.length).map(match => [match.index, match.index + match[0].length]);
}
/** Das gerade gesprochene Wort hervorheben. Highlights ändern weder Text noch Auswahl. */
let spokenKey = '';
function markWord(cue, time) {
  if (!window.Highlight) return;
  let index = -1;
  if (cue && syncData?.measured) {
    const times = syncData.words[cue.dataset.cue];
    index = times.findLastIndex(([start]) => start <= time);
    // In einer längeren Sprechpause ist kein Wort „gerade gesprochen“.
    if (index >= 0 && time > times[index][1] + 700) index = -1;
  }
  const key = index < 0 ? '' : `${cue.dataset.cue}:${index}`;
  if (key === spokenKey && (!key || CSS.highlights.get('spoken')?.cue === cue)) return;
  spokenKey = key;
  const at = key && wordRanges(cue)[index];
  if (!at) return void CSS.highlights.delete('spoken');
  const range = new Range();
  range.setStart(cue.firstChild, at[0]); range.setEnd(cue.firstChild, at[1]);
  CSS.highlights.set('spoken', Object.assign(new Highlight(range), { cue }));
}
/** Während der Wiedergabe jedes Bild prüfen: timeupdate kommt nur etwa viermal pro Sekunde. */
let syncFrame = 0;
function followPlayback() {
  syncPlayhead();
  syncFrame = $('player').paused || $('player').ended ? 0 : requestAnimationFrame(followPlayback);
}
function syncPlayhead() {
  const editing = !$('trEditor').hidden, box = editing ? $('trMirror') : $('trText');
  const time = $('player').currentTime * 1000;
  const index = syncData ? syncData.starts.findLastIndex(start => start <= time + 50) : -1;
  const previous = box.querySelector('.cue.now');
  const now = syncData?.lines && index >= 0 ? box.querySelector(`[data-cue="${index}"]`) : null;
  // Ohne eindeutige Zuordnung nur den gesprochenen Untertitel nennen statt eine Zeile zu raten.
  $('trNow').hidden = !(syncData && !syncData.lines && index >= 0);
  if (!$('trNow').hidden) $('trNow').textContent = `Gerade gesprochen: ${syncData.cues[index].text}`;
  if (previous !== now) previous?.classList.remove('now');
  markWord(editing ? null : now, time + 50);
  if (!now || previous === now) return;
  now.classList.add('now');
  const scroller = editing ? $('trEditor') : box;
  if (Date.now() - syncScrolledAt > 4000 && !(editing && document.activeElement === scroller)) {
    scroller.scrollTop = Math.max(0, now.offsetTop - scroller.clientHeight / 3);
    if (editing) box.scrollTop = scroller.scrollTop;
  }
}
for (const type of ['timeupdate', 'seeked']) $('player').addEventListener(type, syncPlayhead);
$('player').addEventListener('play', () => { cancelAnimationFrame(syncFrame); followPlayback(); });
for (const id of ['trText', 'trEditor']) for (const type of ['wheel', 'pointerdown']) $(id).addEventListener(type, () => { syncScrolledAt = Date.now(); }, { passive:true });
$('trEditor').addEventListener('scroll', () => { $('trMirror').scrollTop = $('trEditor').scrollTop; });
$('trEditor').addEventListener('input', () => {
  // Sofort den Text nachziehen, die Zuordnung kurz danach neu berechnen.
  clearTimeout(syncTimer);
  markRows($('trMirror'), $('trEditor').value);
  syncData = syncData && { ...syncData, lines:null };
  syncTimer = setTimeout(syncTranscript, 400);
});
$('trText').addEventListener('click', event => {
  const cue = event.target.closest('.cue');
  if (!cue || !syncData || !window.getSelection().isCollapsed) return;
  syncScrolledAt = 0;
  // Ein Klick auf ein Wort springt genau dorthin, sonst an den Anfang des Beitrags.
  const caret = syncData.measured && document.caretPositionFromPoint?.(event.clientX, event.clientY);
  const word = caret && caret.offsetNode === cue.firstChild ? wordRanges(cue).findIndex(([from, to]) => caret.offset >= from && caret.offset <= to) : -1;
  $('player').currentTime = (word < 0 ? syncData.starts[cue.dataset.cue] : syncData.words[cue.dataset.cue][word][0]) / 1000;
});
