/* ---------- Beenden: laufende Aufnahme erst speichern, dann App inkl. Kamera-Blase schließen ---------- */
let quitting = false;
let finishing = false;
async function quitApp() {
  if (quitting) return;
  quitting = true;
  try { await invoke('transcribe_cancel'); } catch {}
  // Ein halb kopiertes Import-Video nicht liegen lassen.
  importCancelled = true;
  await importCopy?.catch(() => {});
  await saveDrafts();
  // Laufendes Meeting mit Video erst vollständig speichern.
  if (meetingVideo) { try { await stopMeeting(); } catch (error) { console.error(error); } }
  // An inactive recorder can still have a queued stop event; never exit before its save handler.
  if (recorder) { if (recorder.state !== 'inactive') recorder.stop(); return; }
  if (finishing) return; // finish() owns shutdown while queued chunks are being saved
  try { await invoke('bubble_set', { show: false }); } catch {}
  invoke('quit');
}

let shownPath = null;
async function showResult(f) {
  importViewing = false;
  document.body.classList.add('has-result');
  if (shownPath !== f.path) { shownPath = f.path; trModelTouched = false; $('trModel').value = $('normalModel').value; }
  const isTranscriptOnly = f.ext?.toLowerCase() === 'txt';
  const p = $('player');
  if (isTranscriptOnly) {
    p.pause(); p.removeAttribute('src'); p.load(); p.style.display = 'none';
    $('emptyMsg').textContent = 'Gespeichertes Transkript · lokale KI-Auswertung verfügbar';
    $('emptyMsg').style.display = '';
  } else {
    p.src = convertFileSrc(f.path); p.style.display = ''; $('emptyMsg').style.display = 'none';
  }
  $('nameInput').value = f.name; $('result').classList.add('show');
  if (trBusy) {
    trUi(trBusy === f.path ? 'busy' : 'other');
    if (!canRetranscribe(f)) $('trBtn').hidden = $('trModelWrap').hidden = true;
    setAiTranscript(transcriptAiMain, '', 'recording', f.path, false);
    return;
  }
  const text = await invoke('read_transcript', { path: f.path });
  trUi(text != null ? 'done' : 'none', text);
  if (!canRetranscribe(f)) $('trBtn').hidden = $('trModelWrap').hidden = true;
  setAiTranscript(transcriptAiMain, text || '', 'recording', f.path);
  if (transcriptDrafts.has(f.path)) showEditor(true);
}

/* ---------- Bibliothek ---------- */
let libraryFiles = [], libraryLimit = 24, libraryRequest = 0;
const libraryObserver = new IntersectionObserver(entries => {
  for (const entry of entries) if (entry.isIntersecting) {
    const video = entry.target;
    if (video.dataset.src) { video.src = video.dataset.src; delete video.dataset.src; }
    libraryObserver.unobserve(video);
  }
}, {rootMargin:'150px'});
async function renderLib() {
  const request = ++libraryRequest;
  try {
    const files = await invoke('list');
    if (request !== libraryRequest) return;
    libraryFiles = files;
    paintLibrary();
  } catch (error) {
    $('libEmpty').style.display = '';
    $('libEmpty').textContent = `Aufnahmen konnten nicht geladen werden: ${error?.message || error}`;
  }
}
function paintLibrary() {
  libraryObserver.disconnect();
  const lib = $('lib'); lib.replaceChildren();
  const query = $('librarySearch').value.trim().toLocaleLowerCase('de');
  const filter = $('libraryFilter').value;
  const files = libraryFiles.filter(file => file.name.toLocaleLowerCase('de').includes(query)
    && (filter === 'all' || filter === 'meeting' && file.ext === 'txt' || filter === 'video' && file.ext !== 'txt' || filter === 'transcript' && file.transcript));
  files.sort((a,b) => $('librarySort').value === 'name' ? a.name.localeCompare(b.name, 'de')
    : $('librarySort').value === 'oldest' ? a.mtime-b.mtime : b.mtime-a.mtime);
  $('libraryCount').textContent = libraryFiles.length;
  $('libraryTotal').textContent = files.length;
  $('libEmpty').style.display = files.length ? 'none' : '';
  $('libEmpty').innerHTML = icon('library') + (libraryFiles.length
    ? '<h3>Keine passenden Aufnahmen.</h3><p>Versuche einen anderen Titel oder Filter.</p>'
    : '<h3>Deine Sammlung beginnt hier.</h3><p>Deine Aufnahmen und gespeicherten Meetings erscheinen hier.</p>');
  $('libraryMore').hidden = files.length <= libraryLimit;
  for (const f of files.slice(0,libraryLimit)) {
    const transcriptOnly = f.ext?.toLowerCase() === 'txt';
    const el = document.createElement('article'); el.className = 'item';
    el.classList.toggle('selected', current?.path === f.path);
    const preview = document.createElement('button'); preview.className = 'item-preview';
    preview.setAttribute('aria-label', `${f.name} öffnen`);
    if (!transcriptOnly) {
      const video = document.createElement('video');
      video.preload = 'metadata'; video.muted = true; video.tabIndex = -1;
      video.setAttribute('aria-hidden','true'); video.dataset.src = convertFileSrc(f.path) + '#t=0.5';
      preview.appendChild(video); libraryObserver.observe(video);
    } else preview.innerHTML = icon('text');
    const type = document.createElement('span'); type.className = 'item-type';
    type.textContent = transcriptOnly ? 'TRANSKRIPT' : f.ext.toUpperCase(); preview.appendChild(type);
    el.appendChild(preview);
    const meta = document.createElement('div'); meta.className = 'meta';
    const title = document.createElement('b'); title.textContent = f.name; title.title = f.name;
    const small = document.createElement('small');
    small.textContent = `${new Date(f.mtime).toLocaleString('de-DE', {dateStyle:'short',timeStyle:'short'})} · ${fmtSize(f.size)}`;
    if (f.transcript) {
      const badge = document.createElement('span'); badge.className = 'badge'; badge.textContent = f.model || 'Transkript'; badge.title = f.model ? `Transkript mit ${f.model}` : 'Transkript vorhanden'; small.appendChild(badge);
    }
    meta.append(title,small); el.appendChild(meta);
    const acts = document.createElement('div'); acts.className = 'acts';
    acts.innerHTML = `<button class="btn small" data-a="open">${icon('play')} Öffnen</button><button class="btn small" data-a="show" title="Im Ordner zeigen" aria-label="Im Ordner zeigen">${icon('folder')}</button><button class="btn small" data-a="del" title="In den Papierkorb" aria-label="Aufnahme in den Papierkorb verschieben">${icon('trash')}</button>`;
    el.appendChild(acts);
    const open = async () => {
      current = f; await showResult(f); paintLibrary();
      document.querySelector('.review-area').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',block:'start'});
      $('nameInput').focus({preventScroll:true});
    };
    preview.onclick = el.querySelector('[data-a=open]').onclick = open;
    el.querySelector('[data-a=show]').onclick = () => invoke('show_item',{path:f.path}).catch(error => toast(String(error)));
    el.querySelector('[data-a=del]').onclick = async () => {
      if (!await confirmTrash(f.name)) return;
      try {
        if (current?.path === f.path) $('newBtn').click();
        transcriptDrafts.delete(f.path); importSources.delete(f.path);
        await invoke('trash_file',{path:f.path}); await renderLib(); toast('In den Papierkorb verschoben.');
      } catch(error) { toast(`Löschen fehlgeschlagen: ${error}`); }
    };
    lib.appendChild(el);
  }
}
function confirmTrash(name) {
  return askConfirm('Aufnahme entfernen?', `„${name}“ entfernen?`, 'Video und zugehörige Transkripte werden in den Windows-Papierkorb verschoben.', 'In den Papierkorb');
}
function askConfirm(title, message, hint, confirmLabel) {
  const dialog = $('confirmDialog');
  $('confirmTitle').textContent = title;
  $('confirmMessage').textContent = message;
  $('confirmHint').textContent = hint;
  $('confirmOkLabel').textContent = confirmLabel;
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'delete'), {once:true});
    dialog.returnValue = 'cancel'; dialog.showModal();
  });
}
for (const id of ['librarySearch','libraryFilter','librarySort']) $(id).addEventListener(id === 'librarySearch' ? 'input' : 'change', () => {libraryLimit=24;paintLibrary();});
$('libraryMore').onclick = () => {libraryLimit+=24;paintLibrary();};

/* ---------- Events ---------- */
$('startBtn').onclick = start;
$('showBtn').onclick = () => current && invoke('show_item', { path: current.path });
$('folderBtn').onclick = () => invoke('open_folder');
$('newBtn').onclick = () => {
  importViewing = false;
  const p = $('player'); p.pause(); p.removeAttribute('src'); p.load(); p.style.display = 'none';
  document.body.classList.remove('has-result');
  $('result').classList.remove('show'); $('trPanel').hidden = true;
  $('emptyMsg').textContent = 'Hier erscheint deine letzte Aufnahme.';
  $('emptyMsg').style.display = ''; current = null;
  setAiTranscript(transcriptAiMain, '', '', '');
};
$('nameInput').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
$('nameInput').onchange = async () => {
  if (!current || !$('nameInput').value.trim()) return;
  const p = $('player'), t = p.currentTime; p.pause(); p.removeAttribute('src'); p.load(); // Datei freigeben
  try {
    const from = current.path;
    current = await invoke('rename', { path: from, name: $('nameInput').value });
    if (transcriptDrafts.has(from)) { transcriptDrafts.set(current.path, transcriptDrafts.get(from)); transcriptDrafts.delete(from); }
    renameAiThread(from, current.path);
    if (importSources.has(from)) { importSources.set(current.path, importSources.get(from)); importSources.delete(from); }
    toast('Umbenannt');
  }
  catch (e) { toast('Umbenennen fehlgeschlagen: ' + e); }
  await showResult(current); $('player').currentTime = t; await renderLib();
};
listen('cmd', ({ payload: c }) => {
  // Settings reuses this document but must never own recording or app shutdown.
  if (isSettingsWindow) return;
  if (c === 'toggle') recorder ? stop() : start();
  else if (c === 'stop') stop();
  else if (c === 'pause') togglePause();
  else if (c === 'cancel') cancel();
  else if (c === 'quit') quitApp();
});
window.addEventListener('keydown', e => { if (e.key === 'F5' || (e.ctrlKey && e.key === 'r')) e.preventDefault(); });

