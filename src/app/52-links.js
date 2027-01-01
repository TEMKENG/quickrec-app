
/* ---------- Video aus Link laden: Dialog, Downloadliste, Übernahme in die Mediathek ---------- */
// Vertrag mit dem Backend: IPC link_recognize, link_title, link_inspect, link_start, link_cancel, link_retry, link_dismiss, link_partial, link_downloads,
// link_tools_status, link_tools_install; Events link-download und link-tools. Fehler: { code, message, hint }.
const linkItems = new Map(), linkFinished = new Set();
let linkInfo = null, linkSeq = 0, linkTimer = 0, linkStarting = false, linkToolsBusy = false, linkLastUrl = '', linkTitleEdited = false;
const linkActive = ['preparing', 'waiting', 'running', 'finishing'];

const linkMB = (bytes) => bytes >= 1e6 ? (bytes / 1e6).toFixed(1).replace('.', ',') + ' MB' : Math.round(bytes / 1e3) + ' KB';
const linkClock = (seconds) => {
  const s = Math.max(0, Math.round(seconds)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};
const linkPercent = (item) => item.total ? Math.min(100, Math.floor(item.done / item.total * 100)) : null;
function linkErrorOf(error) {
  if (error && typeof error === 'object') return { code: error.code || 'other', message: error.message || 'Unbekannter Fehler.', hint: error.hint || '' };
  return { code: 'other', message: String(error || 'Unbekannter Fehler.'), hint: '' };
}
// Fortschrittsbalken: role=progressbar; ohne bekannte Größe unbestimmt (kein aria-valuenow).
function setLinkBar(bar, percent, label) {
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  if (label) bar.setAttribute('aria-label', label);
  const fill = bar.firstElementChild;
  if (percent == null) { bar.classList.add('indeterminate'); bar.removeAttribute('aria-valuenow'); fill.style.width = ''; return; }
  bar.classList.remove('indeterminate');
  bar.setAttribute('aria-valuenow', String(percent));
  fill.style.width = percent + '%';
}

/* ---------- Dialog: Prüfung, Fehler, Zusatzprogramme ---------- */
function setLinkSource(text, warn = false) { const s = $('linkSource'); s.textContent = text; s.classList.toggle('warn', warn); }
function describeLink(info) {
  if (info.kind === 'direct') return ['Direkte Videodatei', info.site, info.size == null ? '' : linkMB(info.size)].filter(Boolean).join(' · ');
  return [`${info.site}-Video erkannt`, info.provisional ? 'Auflösungen werden geladen …' : info.duration ? linkClock(info.duration) : ''].filter(Boolean).join(' · ');
}
// Vor dem Ergebnis der Auswertung stehen übliche Stufen zur Wahl; geladen wird dann die höchste vorhandene bis dahin.
const linkStages = [2160, 1440, 1080, 720, 480, 360].map(height => ({ height, size: null }));
const linkStageName = (height) => `${height}p${height === 2160 ? ' (4K)' : ''}`;
function renderLinkQuality(info) {
  const wrap = $('linkQualityWrap'), select = $('linkQuality');
  const stages = info?.provisional ? linkStages : info?.qualities || [];
  wrap.hidden = info?.kind !== 'page' || !stages.length;
  if (wrap.hidden) return;
  const wish = Number(localStorage.getItem('linkQuality')) || 0;
  const label = (q) => [linkStageName(q.height), q.size == null ? '' : linkMB(q.size)].filter(Boolean).join(' · ');
  select.replaceChildren(new Option(info.provisional ? 'Beste verfügbare' : `Beste verfügbare (${label(stages[0])})`, ''), ...stages.map(q => new Option(label(q), q.height)));
  const match = wish && (stages.find(q => q.height <= wish) || stages[stages.length - 1]);
  select.value = match ? match.height : '';
}
function showLinkError(error) {
  if (!error) { $('linkError').hidden = true; return; }
  const e = linkErrorOf(error);
  $('linkError').dataset.code = e.code;
  $('linkErrorMessage').textContent = e.message;
  $('linkErrorHint').textContent = e.hint;
  $('linkErrorHint').hidden = !e.hint;
  // Fehlende Programme installiert der Bereich darunter.
  $('linkRetry').hidden = e.code === 'tools';
  if (e.code === 'tools') loadLinkTools();
  $('linkError').hidden = false;
}
function updateLinkStart() {
  const url = $('linkUrl').value.trim();
  const ready = !!linkInfo && linkInfo.url === url && $('linkRights').checked && !linkStarting
    && (!linkInfo.needs_title || linkInfo.provisional || $('linkTitle').value.trim() !== '');
  $('linkStart').disabled = !ready;
}
function setLinkInfo(info) {
  linkInfo = info;
  $('linkTitleWrap').hidden = !info?.needs_title;
  renderLinkQuality(info);
  setLinkSource(info ? describeLink(info) : '');
  updateLinkStart();
}
function suggestLinkTitle(title) { if (title && !linkTitleEdited) $('linkTitle').value = title; updateLinkStart(); }
// Bekannte Videoseiten erkennt die App ohne Netz. Der Nutzer kann sofort wählen und starten, die Auswertung läuft nebenher.
async function recognizeLink(url, seq) {
  const known = await invoke('link_recognize', { url }).catch(() => null);
  if (!known || seq !== linkSeq || linkInfo) return;
  setLinkInfo({ kind: 'page', site: known.site, needs_title: true, provisional: true, url });
  showLinkError(null);
  if (known.youtube) invoke('link_title', { url }).then(title => { if (seq === linkSeq) suggestLinkTitle(title); }).catch(() => {});
}
// Nur die jeweils letzte Eingabe zählt: linkSeq verwirft Antworten auf veraltete Links.
async function inspectLink() {
  const url = $('linkUrl').value.trim(), seq = linkSeq;
  if (!url) { setLinkInfo(null); showLinkError(null); return; }
  if (!linkInfo) setLinkSource('Link wird geprüft …');
  try {
    const info = await invoke('link_inspect', { url });
    if (seq !== linkSeq) return;
    setLinkInfo({ ...info, url });
    showLinkError(null);
    suggestLinkTitle(info.name);
  } catch (error) {
    if (seq !== linkSeq) return;
    setLinkInfo(null);
    showLinkError(error);
  }
}
function onLinkInput(event) {
  const url = $('linkUrl').value.trim();
  if (url !== linkLastUrl) { linkLastUrl = url; $('linkRights').checked = false; $('linkTitle').value = ''; linkTitleEdited = false; }
  linkSeq++; clearTimeout(linkTimer);
  setLinkInfo(null); showLinkError(null);
  if (url) recognizeLink(url, linkSeq);
  // Eingefügtes ist vollständig; beim Tippen kurz warten.
  linkTimer = setTimeout(inspectLink, event?.inputType === 'insertFromPaste' ? 0 : 400);
}
async function startLink() {
  if ($('linkStart').disabled || !linkInfo) return;
  const info = linkInfo, title = info.needs_title ? $('linkTitle').value.trim() : null;
  linkStarting = true; updateLinkStart(); showLinkError(null);
  try {
    const height = $('linkQualityWrap').hidden ? null : Number($('linkQuality').value) || null;
    await invoke('link_start', { url: info.url, title: title || null, height, rightsConfirmed: $('linkRights').checked });
    clearTimeout(linkTimer); linkSeq++; linkLastUrl = ''; linkTitleEdited = false;
    $('linkUrl').value = ''; $('linkTitle').value = ''; $('linkRights').checked = false;
    setLinkInfo(null);
    toast('Download gestartet. Er läuft im Hintergrund weiter.');
  } catch (error) {
    showLinkError(error);
  } finally {
    linkStarting = false; updateLinkStart();
  }
}
/* ---------- Zusatzprogramme: erst nachsehen, dann anzeigen, installieren nur auf Klick ---------- */
const linkToolPurpose = { 'yt-dlp': 'liest Videoseiten', Deno: 'rechnet Aufgaben von YouTube', ffmpeg: 'fügt Bild und Ton zusammen' };
const linkToolState = {
  quickrec: t => `Installiert · Version ${t.version}`,
  system: t => `Auf dem PC gefunden · Version ${t.version}`,
  outdated: t => `Auf dem PC zu alt (Version ${t.version}) · ${linkMB(t.size)}`,
  damaged: t => `Beschädigt oder veraltet · ${linkMB(t.size)}`,
  missing: t => `Nicht installiert · ${linkMB(t.size)}`,
};
function renderLinkTools(status) {
  const missing = status.tools.filter(t => !['quickrec', 'system'].includes(t.origin));
  linkToolsBusy = status.busy;
  $('linkToolsText').textContent = linkToolsBusy ? 'Wird installiert …' : missing.length ? `${missing.length} von ${status.tools.length} fehlen` : 'Alles installiert';
  $('linkToolsText').classList.toggle('warn', !!missing.length);
  $('linkToolsList').replaceChildren(...status.tools.map(tool => {
    const row = document.createElement('li'), name = document.createElement('b'), purpose = document.createElement('span'), state = document.createElement('span');
    name.textContent = tool.name; purpose.textContent = linkToolPurpose[tool.name] || ''; state.textContent = linkToolState[tool.origin](tool);
    state.className = 'link-tool-state'; row.dataset.origin = tool.origin;
    row.append(name, purpose, state);
    return row;
  }));
  $('linkToolsSetup').hidden = !missing.length;
  $('linkToolsSetup').disabled = linkToolsBusy;
  $('linkToolsSetup').textContent = `Fehlendes installieren (${linkMB(status.size)})`;
  $('linkToolsBar').hidden = !linkToolsBusy;
  if (missing.length || linkToolsBusy) $('linkTools').open = true;
}
function loadLinkTools() { return invoke('link_tools_status').then(renderLinkTools).catch(() => {}); }
function onLinkToolsProgress({ done, total, busy }) {
  if (!busy) { linkToolsBusy = false; loadLinkTools(); return; }
  const percent = total ? Math.min(100, Math.floor(done / total * 100)) : null;
  linkToolsBusy = true;
  $('linkToolsSetup').disabled = true;
  $('linkToolsText').textContent = `Wird installiert …${percent == null ? '' : ' ' + percent + ' %'}`;
  $('linkToolsBar').hidden = false;
  setLinkBar($('linkToolsBar'), percent, 'Installation der Zusatzprogramme');
}
async function installLinkTools() {
  $('linkToolsSetup').disabled = true; showLinkError(null);
  try {
    await invoke('link_tools_install');
    await loadLinkTools();
    $('linkTools').open = false;
    onLinkInput({ inputType: 'insertFromPaste' });
  } catch (error) {
    showLinkError(error);
  }
}
function openLinkDialog() {
  const dialog = $('linkDialog');
  if (!dialog.open) dialog.showModal();
  loadLinkTools();
  $('linkUrl').focus();
}

/* ---------- Downloadliste: Dialog und Mediathek zeigen dieselben Zeilen ---------- */
// Nach einem Netzwerkabbruch oder bei voller Platte bleiben die geladenen Teile liegen, sonst nicht.
const linkPlayable = (item) => item.done > 0 && (item.state === 'running' || (item.state === 'failed' && ['network', 'space'].includes(item.error?.code)));
function linkMetaText(item) {
  if (item.state === 'preparing') return 'Auflösung wird ermittelt …';
  if (item.state === 'waiting') return item.gentle ? 'Wartet, bis Aufnahme oder Transkription fertig ist' : 'Wartet';
  if (item.state === 'finishing') return 'Wird geprüft und gespeichert …';
  if (item.state === 'failed') return linkPlayable(item) ? [`${linkMB(item.done)}${item.total ? ' von ' + linkMB(item.total) : ''} geladen`, 'Der geladene Teil bleibt, solange QuickRec geöffnet ist.'].join(' · ') : '';
  const parts = item.height ? [`${item.height}p`] : [];
  if (item.total) parts.push(`${linkMB(item.done)} von ${linkMB(item.total)}`, `${linkPercent(item)} %`);
  else if (item.done) parts.push(linkMB(item.done));
  if (item.speed > 0) parts.push(`${linkMB(item.speed)}/s`);
  if (item.eta != null) parts.push(`noch ${linkClock(item.eta)}`);
  if (item.gentle) parts.push('Langsamer, solange aufgenommen oder transkribiert wird');
  return parts.join(' · ');
}
// Zeilen werden einmal erzeugt und danach nur aktualisiert, damit der Tastaturfokus erhalten bleibt.
function createLinkRow(id) {
  const row = document.createElement('div');
  row.className = 'link-row';
  row.innerHTML = '<b class="link-row-title"></b>'
    + '<div class="progress"><i></i></div>'
    + '<small class="link-row-meta"></small>'
    + '<div class="link-row-error"><b class="link-row-message"></b><span class="link-row-hint"></span></div>'
    + '<div class="link-row-acts">'
    + '<button class="btn small" type="button" data-act="cancel">Abbrechen</button>'
    + '<button class="btn small" type="button" data-act="partial" title="Legt den bisher geladenen Anfang als eigenes Video in die Mediathek. Der Download bleibt erhalten.">Geladenen Teil abspielen</button>'
    + '<button class="btn small" type="button" data-act="retry">Fortsetzen</button>'
    + '<button class="btn small" type="button" data-act="dismiss">Entfernen</button></div>';
  row.querySelector('[data-act=cancel]').onclick = () => linkAction(id, 'link_cancel');
  row.querySelector('[data-act=retry]').onclick = () => linkAction(id, 'link_retry');
  row.querySelector('[data-act=partial]').onclick = event => playLinkPartial(id, event.currentTarget);
  row.querySelector('[data-act=dismiss]').onclick = () => linkAction(id, 'link_dismiss');
  return row;
}
function updateLinkRow(row, item) {
  const failed = item.state === 'failed';
  row.querySelector('.link-row-title').textContent = item.title || item.site || 'Video';
  row.querySelector('.link-row-meta').textContent = linkMetaText(item);
  const bar = row.querySelector('.progress');
  bar.hidden = failed;
  if (!failed) setLinkBar(bar, item.state === 'waiting' ? 0 : ['preparing', 'finishing'].includes(item.state) ? null : linkPercent(item), item.title || 'Download');
  const error = linkErrorOf(item.error || 'Der Download ist fehlgeschlagen.');
  row.querySelector('.link-row-error').hidden = !failed;
  row.querySelector('.link-row-message').textContent = error.message;
  row.querySelector('.link-row-hint').textContent = error.hint;
  row.querySelector('[data-act=cancel]').hidden = !linkActive.includes(item.state);
  row.querySelector('[data-act=partial]').hidden = !linkPlayable(item);
  row.querySelector('[data-act=retry]').hidden = !failed;
  row.querySelector('[data-act=dismiss]').hidden = !failed;
}
function renderLinkLists() {
  const items = [...linkItems.values()];
  for (const list of document.querySelectorAll('[data-link-list]')) {
    const rows = list._rows || (list._rows = new Map());
    const ids = new Set(items.map(item => item.id));
    for (const [id, row] of rows) if (!ids.has(id)) { row.remove(); rows.delete(id); }
    items.forEach((item, index) => {
      let row = rows.get(item.id);
      if (!row) { row = createLinkRow(item.id); rows.set(item.id, row); }
      updateLinkRow(row, item);
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
    });
    list.hidden = !items.length;
  }
  for (const label of document.querySelectorAll('[data-link-label]')) label.hidden = !items.length;
}
async function linkAction(id, command) {
  try {
    await invoke(command, { id });
    if (command !== 'link_retry') { linkItems.delete(id); renderLinkLists(); }
    if (command === 'link_cancel') toast('Download abgebrochen.');
  } catch (error) {
    toast(linkErrorOf(error).message);
  }
}

/* ---------- Übernahme: fertiges Video in die Mediathek ---------- */
// Die Ansicht wechselt nur, wenn dadurch nichts verloren geht; sonst bleibt es beim Hinweis.
function linkCanShowResult() {
  const player = $('player');
  return !(recorder || busy || finishing || quitting || meetingRunning || meetingVideo || meetingStopping || meetingRefining
    || trBusy || importViewing || $('meetingPanel').classList.contains('show')
    || (!player.paused && player.getAttribute('src'))
    || !$('trEditor').hidden || (current && transcriptDrafts.has(current.path)));
}
/** Den bisher geladenen Anfang als eigenes Video zeigen; der Download läuft weiter oder lässt sich fortsetzen. */
async function playLinkPartial(id, button) {
  button.disabled = true;
  try {
    const part = await invoke('link_partial', { id });
    await renderLib();
    const file = libraryFiles.find(f => f.path === part.path);
    if (file && linkCanShowResult()) {
      if ($('linkDialog').open) $('linkDialog').close();
      setView('library');
      current = file;
      await showResult(file);
      paintLibrary();
      $('player').play().catch(() => {});
    }
    toast(`Der geladene Teil (${linkClock(part.seconds)}) liegt in der Mediathek.`);
  } catch (error) {
    const e = linkErrorOf(error);
    toast([e.message, e.hint].filter(Boolean).join(' '));
  } finally { button.disabled = false; }
}
async function finishLinkDownload(item, silent = false) {
  if (linkFinished.has(item.id)) return;
  linkFinished.add(item.id);
  linkItems.delete(item.id); renderLinkLists();
  await renderLib();
  const file = item.path ? libraryFiles.find(f => f.path === item.path) : null;
  if (!silent) {
    if (file && linkCanShowResult()) {
      const dialog = $('linkDialog');
      const others = [...linkItems.values()].some(i => linkActive.includes(i.state));
      if (dialog.open && !others && !$('linkUrl').value.trim()) dialog.close();
      setView('library');
      current = file;
      await showResult(file);
      paintLibrary();
    } else {
      toast(`Download fertig: ${item.title || file?.name || 'Video'}`);
    }
  }
  invoke('link_dismiss', { id: item.id }).catch(() => {});
}
function handleLinkEvent(item) {
  if (!item) return;
  if (item.state === 'cancelled') { linkItems.delete(item.id); renderLinkLists(); return; }
  if (item.state === 'done') { finishLinkDownload(item); return; }
  linkItems.set(item.id, item);
  renderLinkLists();
}
// Beim Laden der Seite: laufende Downloads anzeigen, fertige still übernehmen.
async function loadLinkDownloads() {
  try {
    const items = await invoke('link_downloads');
    for (const item of items) {
      if (item.state === 'done') finishLinkDownload(item, true);
      else if (item.state !== 'cancelled' && !linkItems.has(item.id)) linkItems.set(item.id, item);
    }
    renderLinkLists();
  } catch {}
}

/* ---------- Verdrahtung ---------- */
if (!isSettingsWindow) {
  $('linkOpen').onclick = openLinkDialog;
  $('linkClose').onclick = () => $('linkDialog').close();
  $('linkUrl').addEventListener('input', onLinkInput);
  $('linkTitle').addEventListener('input', () => { linkTitleEdited = true; updateLinkStart(); });
  $('linkQuality').addEventListener('change', () => localStorage.setItem('linkQuality', $('linkQuality').value));
  $('linkRights').addEventListener('change', updateLinkStart);
  for (const id of ['linkUrl', 'linkTitle']) $(id).addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); startLink(); } });
  $('linkStart').onclick = startLink;
  $('linkRetry').onclick = () => onLinkInput({ inputType: 'insertFromPaste' });
  $('linkToolsSetup').onclick = installLinkTools;
  listen('link-download', ({ payload }) => handleLinkEvent(payload));
  listen('link-tools', ({ payload }) => onLinkToolsProgress(payload));
  loadLinkDownloads();
}
