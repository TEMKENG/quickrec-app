/* ---------- Aufnahme ---------- */
const getCam = () => navigator.mediaDevices.getUserMedia({ video: { deviceId: $('camSel').value ? { exact: $('camSel').value } : undefined, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
const getMic = () => navigator.mediaDevices.getUserMedia({ audio: { deviceId: $('micSel').value ? { exact: $('micSel').value } : undefined, echoCancellation: true, noiseSuppression: true } });

async function start() {
  if (importReading) return toast('Einen Moment: Die ausgewählte Datei wird noch eingelesen.');
  if (busy || recorder) return;
  if (meetingRunning || meetingVideo || meetingStreams.length) return toast('Beende zuerst das laufende Meeting.');
  if (!FORMATS.length) return setStatus('Aufnahme wird von dieser Windows-Version nicht unterstützt.', 'err');
  window.dispatchEvent(new CustomEvent('quickrec:phase', {detail:'preparing'}));
  busy = true; cancelled = false; streams = []; $('startBtn').disabled = true;
  try {
    let screen = null, cam = null, mic = null;
    // 1) Bildschirm wählen (Windows-Auswahldialog)
    if (mode !== 'cam') {
      setStatus('Im Dialog: zuerst auf das VORSCHAUBILD klicken (blauer Rahmen), dann auf „Teilen".');
      screen = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor', frameRate: 30, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: $('useSys').checked, systemAudio: 'include', selfBrowserSurface: 'exclude',
      });
      streams.push(screen);
      screen.getVideoTracks()[0].addEventListener('ended', () => recorder && stop());
    }
    // 2) Kamera (nur im Kamera-Modus direkt aufnehmen) und Mikrofon – ohne Abfrage, ist in der App dauerhaft erlaubt
    if (mode === 'cam') { cam = await getCam(); streams.push(cam); }
    if ($('useMic').checked) {
      try { mic = await getMic(); streams.push(mic); } catch { toast('Kein Mikrofon gefunden – Aufnahme ohne Mikro.'); }
    }
    listDevices();
    setStatus('');

    const videoTrack = (screen || cam).getVideoTracks()[0];
    const audioSrcs = [mic, screen].filter(s => s && s.getAudioTracks().length);
    let audioTracks = [];
    if (audioSrcs.length === 1) audioTracks = audioSrcs[0].getAudioTracks();
    else if (audioSrcs.length > 1) {
      audioCtx = new AudioContext(); await audioCtx.resume();
      const dest = audioCtx.createMediaStreamDestination();
      audioSrcs.forEach(s => audioCtx.createMediaStreamSource(s).connect(dest));
      audioTracks = dest.stream.getAudioTracks();
    }

    // 3) Countdown in der Steuerleiste, Hauptfenster geht aus dem Weg
    await invoke('set_phase', { phase: 'countdown' });
    if ($('useCd').checked) {
      for (let n = 3; n > 0 && !cancelled; n--) { emitTo('bar', 'bar', { time: '00:00', countdown: n }); await new Promise(r => setTimeout(r, 1000)); }
    }
    if (cancelled) { cleanup(); await invoke('set_phase', { phase: 'idle' }); return; }

    fmt = FORMATS[$('fmtSel').value || 0];
    await invoke('rec_begin', { ext: extOf(fmt[0]) });
    writeQueue = Promise.resolve();
    recorder = new MediaRecorder(new MediaStream([videoTrack, ...audioTracks]), { mimeType: fmt[0], videoBitsPerSecond: 5_000_000 });
    recorder.ondataavailable = (e) => {
      if (!e.data.size) return;
      writeQueue = writeQueue.then(async () => invoke('rec_chunk', new Uint8Array(await e.data.arrayBuffer()))).catch(err => console.error(err));
    };
    recorder.onstop = finish;
    recorder.start(1000);
    tStart = Date.now(); tPausedTotal = 0;
    timerInt = setInterval(sendBar, 500); sendBar();
    await invoke('set_phase', { phase: 'recording' });
  } catch (e) {
    cleanup();
    await invoke('set_phase', { phase: 'idle' });
    const msg = {
      NotAllowedError: 'Teilen abgebrochen.',
      NotFoundError: 'Keine Kamera bzw. kein Mikrofon gefunden. Wähle „Nur Bildschirm" oder schließe ein Gerät an.',
      NotReadableError: 'Kamera/Mikrofon wird gerade von einer anderen App benutzt (z. B. Teams, Zoom). Schließe sie und versuche es erneut.',
    }[e.name] || ('Fehler: ' + e.message);
    setStatus(msg, e.name === 'NotAllowedError' ? 'warn' : 'err');
  } finally {
    busy = false; $('startBtn').disabled = false;
    window.dispatchEvent(new CustomEvent('quickrec:phase', {detail:recorder ? 'recording' : 'idle'}));
  }
}

function elapsed() { return (recorder?.state === 'paused' ? tPauseAt : Date.now()) - tStart - tPausedTotal; }
function sendBar() {
  const activeAudio = streams.filter(stream => stream.getAudioTracks().some(track => track.readyState === 'live'));
  emitTo('bar', 'bar', { time: fmtTime(elapsed()), paused: recorder?.state === 'paused', mic: $('useMic').checked && activeAudio.some(stream => !stream.getVideoTracks().length), system: activeAudio.some(stream => stream.getVideoTracks().length) });
  window.dispatchEvent(new CustomEvent('quickrec:phase', {detail:recorder?.state || 'idle'}));
}

function togglePause() {
  if (!recorder) return;
  if (recorder.state === 'recording') { recorder.pause(); tPauseAt = Date.now(); }
  else if (recorder.state === 'paused') { recorder.resume(); tPausedTotal += Date.now() - tPauseAt; }
  sendBar();
}
function stop() { if (recorder && recorder.state !== 'inactive') recorder.stop(); }
function cancel() { cancelled = true; stop(); }

function cleanup() {
  clearInterval(timerInt);
  // Kamera-Blase bleibt an; nur Aufnahme-Streams beenden
  streams.forEach(s => s.getTracks().forEach(t => t.stop())); streams = [];
  audioCtx?.close(); audioCtx = null;
  recorder = null;
}

async function finish() {
  finishing = true;
  window.dispatchEvent(new CustomEvent('quickrec:phase', {detail:'saving'}));
  cleanup();
  await writeQueue;
  await invoke('set_phase', { phase: 'idle' });
  if (cancelled) { finishing = false; window.dispatchEvent(new CustomEvent('quickrec:phase', {detail:'idle'})); await invoke('rec_abort'); toast('Aufnahme verworfen.'); if (quitting) invoke('quit'); return; }
  const recordedAt = new Date(tStart);
  const pad = value => String(value).padStart(2, '0');
  const name = `${recordedAt.getFullYear()}${pad(recordedAt.getMonth() + 1)}${pad(recordedAt.getDate())}_${pad(recordedAt.getHours())}${pad(recordedAt.getMinutes())}_Aufnahme`;
  try {
    current = await invoke('rec_end', { name, ext: extOf(fmt[0]) });
    showResult(current);
    renderLib();
    toast('Gespeichert');
    if (!quitting && $('autoTr').checked && whisperReady) transcribeFile(current);
  } catch (e) { setStatus('Speichern fehlgeschlagen: ' + e, 'err'); }
  finishing = false;
  window.dispatchEvent(new CustomEvent('quickrec:phase', {detail:'idle'}));
  if (quitting) invoke('quit');
}

/* ---------- Speicherort ---------- */
async function refreshDir() {
  const d = await invoke('get_dir');
  $('dirPath').textContent = d.path; $('dirPath').title = d.path;
  $('dirReset').style.display = d.is_default ? 'none' : '';
  return d;
}
$('dirBtn').onclick = async () => {
  const cur = await invoke('get_dir');
  const sel = await invoke('plugin:dialog|open', { options: { directory: true, title: 'Speicherort für Aufnahmen wählen', defaultPath: cur.path } });
  if (!sel) return;
  await saveDrafts();
  try { await invoke('set_dir', { path: sel }); await refreshDir(); $('newBtn').click(); renderLib(); toast('Neuer Speicherort – neue Aufnahmen landen dort.'); }
  catch (e) { setStatus(String(e), 'err'); }
};
$('dirReset').onclick = async () => { await saveDrafts(); await invoke('set_dir', { path: null }); await refreshDir(); $('newBtn').click(); renderLib(); toast('Speicherort: Videos\\QuickRec'); };

/* ---------- Transkription (lokal mit whisper.cpp) ---------- */
let whisperReady = false, whisperSmallReady = false, trBusy = null;
async function refreshWhisper() {
  const selectedModel = $('normalModel').value || 'whisper-small';
  const [selected, small] = await Promise.all([
    invoke('whisper_model_status', {model:selectedModel}),
    selectedModel === 'whisper-small' ? Promise.resolve(null) : invoke('whisper_model_status', {model:'whisper-small'})
  ]);
  whisperReady = selected.cli_installed && selected.installed;
  whisperSmallReady = selectedModel === 'whisper-small' ? whisperReady : small.cli_installed && small.installed;
  $('whisperBox').classList.toggle('ok', whisperReady);
  $('whisperText').textContent = whisperReady
    ? `${selectedModel} bereit – Transkription läuft offline auf deinem PC.`
    : selectedModel === 'sherpa-parakeet-v3'
      ? 'sherpa-onnx und das Parakeet-Modell werden einmalig heruntergeladen (ca. 705 MB).'
    : selectedModel === 'tinyasr'
      ? 'Die TinyASR-Modelle werden einmalig heruntergeladen (ca. 70 MB).'
    : selectedModel.startsWith('cohere-')
      ? `transcribe.cpp und das gewählte Modell werden einmalig heruntergeladen (ca. ${selectedModel.endsWith('nano') ? '546 MB' : '1,9 GB'}).`
    : !selected.cli_installed
      ? 'whisper.cpp und das gewählte Sprachmodell werden einmalig heruntergeladen.'
      : `Das gewählte Modell ${selectedModel} ist noch nicht installiert. Lade es einmalig über „Whisper-Modell installieren“ herunter.`;
  $('setupBtn').textContent = selectedModel === 'whisper-small'
    ? 'Transkription einrichten (whisper.cpp + Whisper Small)'
    : `${selectedModel} installieren`;
  $('setupBtn').hidden = whisperReady;
}
$('setupBtn').onclick = async () => {
  $('setupBtn').disabled = true; $('setupProg').hidden = false;
  try {
    const model = $('normalModel').value || 'whisper-small';
    if (model === 'whisper-small') await invoke('whisper_setup');
    else await invoke('whisper_model_install', {model});
    toast('Transkription eingerichtet');
  }
  catch (e) { setStatus('Einrichtung fehlgeschlagen: ' + e, 'err'); }
  $('setupBtn').disabled = false; $('setupProg').hidden = true;
  await refreshWhisper();
  if (current) showResult(current);
};
listen('whisper-setup', ({ payload: p }) => {
  const mb = (b) => Math.round(b / 1e6);
  $('whisperText').textContent = `${p.step === 'programm' ? 'Programm' : 'Sprachmodell'} wird geladen … ${mb(p.done)} / ${mb(p.total)} MB`;
  $('setupBar').style.width = (p.total ? (p.done / p.total) * 100 : 0) + '%';
});
listen('transcribe-progress', ({ payload: p }) => {
  if (p.path !== (importViewing ? importName : current?.path)) return;
  $('trState').textContent = p.phase === 'audio' ? 'Ton wird gelesen …' : p.phase === 'text' ? `Sprache wird erkannt … ${p.pct}%` : 'Fertig';
  $('trBar').style.width = (p.phase === 'audio' ? 3 : p.pct) + '%';
});

function trUi(state, text) {
  // state: none | busy | done | error | other
  $('trPanel').hidden = false;
  $('trBtn').hidden = state === 'busy' || state === 'other';
  $('trBtn').textContent = state === 'done' ? 'Neu transkribieren' : 'Transkript erstellen';
  $('trModelWrap').hidden = $('trBtn').hidden || !$('trModel').options.length;
  $('trCopy').hidden = $('trOpen').hidden = state !== 'done';
  $('trCancel').hidden = state !== 'busy';
  $('trProg').hidden = state !== 'busy';
  if (state === 'busy') $('trBar').style.width = '0%';
  $('trText').textContent = state === 'done' ? text : '';
  $('trEdit').hidden = $('trDelete').hidden = state !== 'done';
  showEditor(false);
  $('trState').textContent = {
    none: whisperReady ? 'Noch kein Transkript.' : 'Einrichtung unter Einstellungen → Transkription.',
    busy: 'Wird vorbereitet …', done: current?.model ? `Erstellt mit ${current.model}` : 'Modell nicht gespeichert', error: text, other: 'Eine andere Aufnahme wird gerade transkribiert …',
  }[state];
}

// Ton der Aufnahme lesen und direkt auf 16 kHz Mono umrechnen (das braucht Whisper) → 16-Bit-PCM
async function decodePcm16k(data) {
  const ctx = new OfflineAudioContext(1, 16000, 16000);
  let buf;
  try { buf = await ctx.decodeAudioData(data); }
  catch { throw 'Die Datei hat keine lesbare Tonspur oder ein nicht unterstütztes Format.'; }
  const n = buf.length, ch = buf.numberOfChannels, out = new Int16Array(n);
  const chans = Array.from({ length: ch }, (_, i) => buf.getChannelData(i));
  for (let i = 0; i < n; i++) {
    let s = 0; for (let c = 0; c < ch; c++) s += chans[c][i];
    s = Math.max(-1, Math.min(1, s / ch));
    out[i] = s * 32767;
  }
  return new Uint8Array(out.buffer);
}

// Importierte Dateien dieser Sitzung (Eintragspfad → Datei): So lässt sich ohne erneute Auswahl neu transkribieren.
const importSources = new Map();
const canRetranscribe = f => f.ext?.toLowerCase() !== 'txt' || importSources.has(f.path);
async function transcribeFile(f, model = $('normalModel').value, decoded = null) {
  if (!canRetranscribe(f)) return;
  if (!whisperReady && model === $('normalModel').value) {
    trUi('error', `Das ausgewählte Modell ${model} ist noch nicht installiert. Öffne Einstellungen → KI-Modelle und installiere es zuerst.`);
    return;
  }
  if (trBusy) return;
  trBusy = f.path;
  if (current?.path === f.path) trUi('busy');
  try {
    if (current?.path === f.path) { $('trState').textContent = 'Ton wird gelesen …'; $('trBar').style.width = '3%'; }
    const pcm = decoded || await decodePcm16k(await (importSources.get(f.path) || await fetch(convertFileSrc(f.path))).arrayBuffer());
    const text = await invoke('transcribe', pcm, { headers: { 'x-path': encodeURIComponent(f.path), 'x-lang': $('langSel').value, 'x-model': model } });
    f.model = [...$('trModel').options].find(o => o.value === model)?.text || model;
    if (current?.path === f.path) {
      current.model = f.model;
      trUi('done', text || '(Keine Sprache erkannt)');
      setAiTranscript(transcriptAiMain, text || '', 'recording', f.path);
    }
    toast('Transkript fertig');
  } catch (e) {
    // Ein fehlgeschlagener oder abgebrochener Lauf ändert nichts: das vorhandene Transkript wieder zeigen.
    const cancelled = String(e) === 'abgebrochen';
    trBusy = null;
    if (current?.path === f.path) {
      const text = await invoke('read_transcript', { path: f.path }).catch(() => null);
      trUi(text != null ? 'done' : cancelled ? 'none' : 'error', text ?? 'Fehler: ' + e);
      setAiTranscript(transcriptAiMain, text || '', 'recording', f.path);
      if (text != null && !cancelled) toast('Neu transkribieren fehlgeschlagen: ' + e);
    }
  }
  trBusy = null;
  renderLib();
}
$('trBtn').onclick = async () => {
  const f = current;
  if (!f) return;
  if (await invoke('transcript_edited', { path: f.path }) && !await askConfirm('Neu transkribieren?', 'Deine Bearbeitung wird durch eine neue Erkennung ersetzt.', 'Die allererste Fassung bleibt als .orig-Datei erhalten.', 'Neu transkribieren')) return;
  transcribeFile(f, $('trModel').value || undefined);
};
$('trCancel').onclick = () => { importCancelled = true; invoke('transcribe_cancel'); };

/* ---------- Beliebige Audio-/Videodatei vom PC ---------- */
// importViewing: Die Ergebnisansicht gehört gerade dem laufenden Import (es gibt noch keinen Bibliothekseintrag).
let importName = null, importViewing = false, importCancelled = false;
function canImport() {
  if (isSettingsWindow) return false;
  if (recorder || busy || finishing || meetingRunning || meetingVideo) return toast('Beende zuerst die laufende Aufnahme bzw. das Meeting.');
  if (trBusy) return toast('Es läuft bereits eine Transkription.');
  if (!whisperReady) return toast('Transkriptionsmodell fehlt – unter Einstellungen → KI-Modelle installieren.');
  return true;
}
const IMPORT_VIDEO = ['mp4', 'webm', 'mov', 'm4v', 'mkv'];
/** Nur was der Player wirklich als Bild zeigt, wird ein Videoeintrag; alles andere bleibt ein reines Transkript. */
async function isPlayableVideo(file) {
  if (!IMPORT_VIDEO.includes(file.name.split('.').pop().toLowerCase())) return false;
  const probe = document.createElement('video'), url = URL.createObjectURL(file);
  probe.preload = 'metadata'; probe.muted = true;
  try {
    return await new Promise(resolve => {
      probe.onloadedmetadata = () => resolve(probe.videoWidth > 0);
      probe.onerror = () => resolve(false);
      setTimeout(() => resolve(false), 10000);
      probe.src = url;
    });
  } finally { probe.removeAttribute('src'); probe.load(); URL.revokeObjectURL(url); }
}
/** Video stückweise in den Aufnahmeordner kopieren (derselbe Schreibweg wie eine Aufnahme); das Original bleibt unberührt. */
// importReading: Einlesen und Kopieren gehören zusammen; bis dahin startet keine Aufnahme, sie nutzt denselben Schreibweg.
let importCopy = null, importReading = false;
function setImportReading(on) { importReading = busy = on; }
async function copyVideo(file) {
  const ext = file.name.split('.').pop().toLowerCase(), step = 8 * 1024 * 1024;
  await invoke('rec_begin', { ext });
  try {
    for (let at = 0; at < file.size; at += step) {
      if (importCancelled) throw 'abgebrochen';
      await invoke('rec_chunk', new Uint8Array(await file.slice(at, at + step).arrayBuffer()));
      if (importViewing) {
        const pct = Math.min(100, Math.round((at + step) / file.size * 100));
        $('trState').textContent = `Video wird in die Mediathek kopiert … ${pct}%`; $('trBar').style.width = pct + '%';
      }
    }
    if (importCancelled) throw 'abgebrochen';
    return await invoke('rec_end', { name: file.name.replace(/\.[^.]+$/, ''), ext });
  } catch (error) { await invoke('rec_abort').catch(() => {}); throw error; }
}
async function importFile(file) {
  if (!file || !canImport()) return;
  $('newBtn').click();
  trBusy = importName = file.name; importViewing = true; importCancelled = false;
  document.body.classList.add('has-result');
  $('emptyMsg').textContent = `„${file.name}“ wird transkribiert …`;
  trUi('busy');
  $('trState').textContent = 'Ton wird gelesen …';
  document.querySelector('.review-area').scrollIntoView({block:'start'});
  setImportReading(true);
  try {
    const pcm = await decodePcm16k(await file.arrayBuffer().catch(() => { throw 'Die Datei konnte nicht gelesen werden (zu groß oder gesperrt).'; }));
    if (importCancelled) throw 'abgebrochen';
    if (await isPlayableVideo(file)) {
      importCopy = copyVideo(file);
      const video = await importCopy.finally(() => { importCopy = null; });
      setImportReading(false);
      trBusy = video.path;
      const viewing = importViewing;
      await renderLib();
      if (viewing) { current = video; await showResult(video); paintLibrary(); }
      trBusy = null;
      if (importCancelled) { if (current?.path === video.path) await showResult(video); return; }
      return await transcribeFile(video, undefined, pcm);
    }
    setImportReading(false);
    const saved = await invoke('transcribe_import', pcm, { headers: { 'x-name': encodeURIComponent(file.name), 'x-lang': $('langSel').value, 'x-model': $('normalModel').value } });
    importSources.set(saved.path, file);
    trBusy = null;
    const viewing = importViewing;
    await renderLib();
    if (viewing) { current = saved; await showResult(saved); paintLibrary(); }
    toast('Transkript fertig und in der Mediathek gespeichert');
  } catch (error) {
    if (importReading) setImportReading(false);
    trBusy = null;
    const cancelled = String(error) === 'abgebrochen';
    if (importViewing) {
      trUi('error', cancelled ? 'Abgebrochen.' : `Fehler: ${error?.message || error}`);
      $('trBtn').hidden = true;
      $('emptyMsg').textContent = `„${file.name}“ wurde nicht transkribiert.`;
    } else if (!cancelled) toast(`Transkription fehlgeschlagen: ${error?.message || error}`);
  }
}
for (const button of document.querySelectorAll('[data-import]')) button.onclick = () => canImport() && $('importInput').click();
$('importInput').onchange = () => { const [file] = $('importInput').files; $('importInput').value = ''; importFile(file); };
$('trCopy').onclick = async () => { await navigator.clipboard.writeText($('trText').textContent); toast('Transkript kopiert'); };
$('trOpen').onclick = () => current && invoke('open_transcript', { path: current.path });

