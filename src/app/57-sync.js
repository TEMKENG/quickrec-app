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
function syncPlayhead() {
  const editing = !$('trEditor').hidden, box = editing ? $('trMirror') : $('trText');
  const time = $('player').currentTime * 1000;
  const index = syncData ? syncData.cues.findLastIndex(cue => cue.start <= time + 50) : -1;
  const previous = box.querySelector('.cue.now');
  const now = syncData?.lines && index >= 0 ? box.querySelector(`[data-cue="${index}"]`) : null;
  // Ohne eindeutige Zuordnung nur den gesprochenen Untertitel nennen statt eine Zeile zu raten.
  $('trNow').hidden = !(syncData && !syncData.lines && index >= 0);
  if (!$('trNow').hidden) $('trNow').textContent = `Gerade gesprochen: ${syncData.cues[index].text}`;
  if (previous !== now) previous?.classList.remove('now');
  if (!now || previous === now) return;
  now.classList.add('now');
  const scroller = editing ? $('trEditor') : box;
  if (Date.now() - syncScrolledAt > 4000 && !(editing && document.activeElement === scroller)) {
    scroller.scrollTop = Math.max(0, now.offsetTop - scroller.clientHeight / 3);
    if (editing) box.scrollTop = scroller.scrollTop;
  }
}
for (const type of ['timeupdate', 'seeked']) $('player').addEventListener(type, syncPlayhead);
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
  $('player').currentTime = syncData.cues[cue.dataset.cue].start / 1000;
});
