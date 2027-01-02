// GENERIERT aus src/app/*.js – nicht bearbeiten; npm run build ausführen.

const { invoke, convertFileSrc } = window.__TAURI__.core;
const { listen, emitTo } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
const isSettingsWindow = new URLSearchParams(window.location.search).has('settings');
const transcriptAiTemplate = $('transcriptAiTemplate');
const transcriptAiMain = transcriptAiTemplate.content.firstElementChild.cloneNode(true);
const transcriptAiMeeting = transcriptAiTemplate.content.firstElementChild.cloneNode(true);
$('trPanel').append(transcriptAiMain);
$('meetingAiMount').append(transcriptAiMeeting);
if (isSettingsWindow) {
  document.body.classList.add('settings-window');
  $('settingsDisclosure').open = true;
}
let mode = 'screencam';
let streams = [], recorder = null, audioCtx = null, writeQueue = Promise.resolve();
let tStart = 0, tPausedTotal = 0, tPauseAt = 0, timerInt = null, current = null, cancelled = false, busy = false, fmt = null;

/* ---------- Formate ---------- */
const FORMATS = [
  ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'MP4 (empfohlen)'],
  ['video/mp4', 'MP4'],
  ['video/webm;codecs=vp9,opus', 'WebM (VP9)'],
  ['video/webm', 'WebM'],
].filter(f => window.MediaRecorder && MediaRecorder.isTypeSupported(f[0]));
FORMATS.forEach((f, i) => $('fmtSel').add(new Option(f[1], i)));
const extOf = (type) => type.includes('mp4') ? 'mp4' : 'webm';

/* ---------- UI-Helfer ---------- */
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2600); }
function setStatus(msg, kind = '') { const s = $('status'); s.textContent = msg; s.className = 'status' + (msg ? ' show ' + kind : ''); }
const fmtTime = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const fmtSize = (b) => b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1e3) + ' KB';

const transcriptAiContexts = new WeakMap();
const transcriptAiRequests = new Map();
let transcriptAiInstallPromise = null;
function aiContext(panel) {
  if (!transcriptAiContexts.has(panel)) {
    transcriptAiContexts.set(panel, { transcript:'', source:'', path:'', history:[], installed:false, busy:false, ready:true });
  }
  return transcriptAiContexts.get(panel);
}
function syncAiPanel(panel) {
  const context = aiContext(panel);
  const enabled = context.installed && context.ready && Boolean(context.transcript.trim()) && !context.busy;
  for (const button of panel.querySelectorAll('[data-ai-action], [data-ai-ask]')) button.disabled = !enabled;
  panel.querySelector('[data-ai-question]').disabled = !enabled;
  panel.querySelector('[data-ai-model]').disabled = context.busy;
  panel.querySelector('[data-ai-messages]').setAttribute('aria-live', context.busy ? 'off' : 'polite');
  panel.querySelector('[data-ai-install]').hidden = context.installed;
  // Statt eines Blocks deaktivierter Bedienelemente nur den einen nächsten Schritt zeigen.
  const hasText = Boolean(context.transcript.trim());
  const wait = panel.querySelector('[data-ai-wait]');
  panel.querySelector('[data-ai-body]').hidden = !(context.installed && context.ready && hasText);
  wait.hidden = !context.installed || (context.ready && hasText);
  wait.textContent = !context.ready && panel === transcriptAiMeeting && context.path !== 'meeting:0'
    ? 'Fragen kannst du stellen, sobald das Meeting beendet ist.'
    : panel === transcriptAiMeeting ? 'Nach dem Meeting kannst du hier Fragen zum Gesagten stellen.'
      : 'Sobald ein Transkript da ist, kannst du hier Fragen dazu stellen.';
}
async function refreshAiStatus(panel) {
  try {
    const status = await invoke('transcript_ai_status');
    const context = aiContext(panel);
    context.installed = status.model_installed && status.cpu_runtime_installed;
    for (const button of [panel.querySelector('[data-ai-gpu]'), $('aiGpuInstall')]) {
      button.hidden = !status.gpu_setup_available || !context.installed;
      button.textContent = `NVIDIA-Beschleunigung laden (${Math.round(status.gpu_setup_size / 1e6)} MB)`;
    }
    for (const select of [panel.querySelector('[data-ai-model]'), $('aiModelSel')]) {
      select.replaceChildren(...status.models.map(m => new Option(`${m.label}${m.installed ? '' : ` · nicht geladen (${Math.round(m.size / 1e6)} MB)`}`, m.id)));
      select.value = status.selected;
    }
    $('aiModelInstall').hidden = context.installed;
    panel.querySelector('[data-ai-install]').textContent = `Modell laden (ca. ${Math.round(status.model_size / 1e6)} MB)`;
    if (!aiPhaseBusy) panel.querySelector('[data-ai-progress]').hidden = context.installed;
    const line = panel.querySelector('[data-ai-status]');
    if (!aiPhaseBusy) line.textContent = context.installed
      ? status.gpu_hint ? `Lokal bereit · CPU. ${status.gpu_hint}` : 'Lokal bereit'
      : `Lokales Modell benötigt ca. ${Math.round(status.model_size / 1e6)} MB; CPU-Fallback und optionale NVIDIA-Runtime werden automatisch eingerichtet.`;
    line.title = 'Antworten entstehen auf deinem PC. Das Original bleibt unverändert. NVIDIA-CUDA wird bei vorhandener GPU genutzt.';
    syncAiPanel(panel);
  } catch (error) {
    panel.querySelector('[data-ai-status]').textContent = `Status der lokalen KI konnte nicht gelesen werden: ${error?.message || String(error)}`;
  }
}
// Ein Verlauf je Transkript, nur im Arbeitsspeicher dieser Sitzung.
const aiThreads = new WeakMap();
function threadsOf(panel) {
  if (!aiThreads.has(panel)) aiThreads.set(panel, new Map());
  return aiThreads.get(panel);
}
function setAiTranscript(panel, transcript, source, path = '', ready = true) {
  const context = aiContext(panel);
  if (context.source !== source || context.path !== path) {
    const threads = threadsOf(panel), list = panel.querySelector('[data-ai-messages]');
    if (context.path) threads.set(`${context.source}|${context.path}`, { history: context.history, nodes: [...list.childNodes] });
    const thread = threads.get(`${source}|${path}`) || { history: [], nodes: [] };
    context.history = thread.history;
    list.replaceChildren(...thread.nodes);
    context.source = source;
    context.path = path;
    scrollAiThread(list);
  }
  context.transcript = transcript || '';
  context.ready = ready;
  syncAiPanel(panel);
}
/** Umbenennen ändert den Pfad; der Verlauf soll beim Eintrag bleiben. */
function renameAiThread(from, to) {
  const context = aiContext(transcriptAiMain), threads = threadsOf(transcriptAiMain);
  if (context.path === from) context.path = to;
  const thread = threads.get(`recording|${from}`);
  if (thread) { threads.delete(`recording|${from}`); threads.set(`recording|${to}`, thread); }
}
function scrollAiThread(list) { list.scrollTop = list.scrollHeight; }
function appendAiMessage(panel, role, content = '') {
  const message = document.createElement('div');
  message.className = `ai-message ${role}`;
  const who = document.createElement('span');
  who.className = 'sr-only';
  who.textContent = role === 'user' ? 'Du: ' : 'KI: ';
  const body = document.createElement('span');
  body.className = 'ai-content';
  body.textContent = content;
  const time = document.createElement('time');
  time.className = 'ai-time';
  time.textContent = new Date().toLocaleTimeString('de-DE', { hour:'2-digit', minute:'2-digit' });
  message.append(who, body, time);
  const list = panel.querySelector('[data-ai-messages]');
  list.appendChild(message);
  scrollAiThread(list);
  return message;
}
async function runTranscriptAi(panel, question, cleanup = false, action = null) {
  const context = aiContext(panel);
  if (!context.installed) {
    panel.querySelector('[data-ai-status]').textContent = 'Lade zuerst das gewählte lokale Modell herunter.';
    return;
  }
  if (!context.transcript.trim() || context.busy) return;
  context.busy = true;
  panel.setAttribute('aria-busy','true');
  panel.querySelector('[data-ai-status]').textContent = cleanup ? 'Separate bereinigte Fassung wird erzeugt …' : 'Antwort wird lokal erzeugt …';
  syncAiPanel(panel);
  const history = context.history;
  const requestId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  appendAiMessage(panel, 'user', cleanup ? 'Text bereinigen' : question);
  const answer = appendAiMessage(panel, 'assistant');
  answer.classList.add('streaming');
  const output = answer.querySelector('.ai-content');
  transcriptAiRequests.set(requestId, { answer:output, content:'', message:answer });
  try {
    if (cleanup) await invoke('cleanup_transcript', { requestId, transcript:context.transcript });
    else await invoke('ask_transcript_ai', { requestId, transcript:context.transcript, question, history, action });
    const response = transcriptAiRequests.get(requestId)?.content.trim() || '';
    output.textContent = response || 'Die lokale KI hat keine Antwort zurückgegeben.';
    if (response) {
      const copy = document.createElement('button');
      copy.className = 'btn small ghost ai-copy';
      copy.textContent = 'Kopieren';
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(output.textContent); toast('KI-Antwort kopiert'); }
        catch (error) { toast(`Kopieren fehlgeschlagen: ${error?.message || String(error)}`); }
      };
      answer.appendChild(copy);
      if (!cleanup) history.push({ role:'user', content:question }, { role:'assistant', content:response });
      else answer.dataset.cleanedTranscript = response;
    }
    panel.querySelector('[data-ai-status]').textContent = 'Fertig · bitte am Original prüfen';
  } catch (error) {
    output.textContent = `Fehler: ${error?.message || String(error)}`;
    panel.querySelector('[data-ai-status]').textContent = 'Die lokale KI-Anfrage ist fehlgeschlagen.';
  } finally {
    transcriptAiRequests.delete(requestId);
    context.busy = false;
    showAiPhase({ text:panel.querySelector('[data-ai-status]').textContent, busy:false });
    panel.setAttribute('aria-busy','false');
    answer.classList.remove('streaming');
    scrollAiThread(panel.querySelector('[data-ai-messages]'));
    syncAiPanel(panel);
  }
}
async function chooseAiModel(model) {
  showAiPhase({ text:'Modell wird gewechselt …', busy:true });
  try {
    await invoke('set_transcript_ai_model', { model });
    // Gleich starten: Der Fortschritt ist sichtbar und die erste Frage muss nicht mehr darauf warten.
    const status = await invoke('transcript_ai_status');
    if (status.model_installed && status.cpu_runtime_installed) await invoke('transcript_ai_prepare');
    else showAiPhase({ text:'Gewähltes Modell ist noch nicht geladen.', busy:false });
  } catch (error) {
    showAiPhase({ text:`Modellwechsel fehlgeschlagen: ${error?.message || String(error)}`, busy:false });
  }
}
// Modellstart und lange Transkripte: laufender Balken ohne Prozentwert, in allen Fenstern gleich.
let aiPhaseBusy = false;
function showAiPhase({ text, busy }) {
  aiPhaseBusy = busy;
  $('aiModelNote').textContent = text;
  $('aiModelProgress').hidden = !busy;
  for (const panel of [transcriptAiMain, transcriptAiMeeting]) {
    panel.querySelector('[data-ai-status]').textContent = text;
    const bar = panel.querySelector('[data-ai-progress]');
    bar.hidden = !busy;
    bar.classList.toggle('indeterminate', busy);
  }
}
listen('transcript-ai-phase', ({ payload }) => showAiPhase(payload));
async function installAiGpu(button) {
  button.disabled = true;
  try { await invoke('transcript_ai_install_gpu'); showAiPhase({ text:'NVIDIA-Beschleunigung ist eingerichtet.', busy:false }); }
  catch (error) { showAiPhase({ text:`Installation fehlgeschlagen: ${error?.message || String(error)}`, busy:false }); }
  finally { button.disabled = false; }
}
document.addEventListener('click', async event => {
  const gpuButton = event.target.closest('[data-ai-gpu], #aiGpuInstall');
  if (gpuButton) return installAiGpu(gpuButton);
  const button = event.target.closest('[data-ai-install], [data-ai-action], [data-ai-ask]');
  if (!button) return;
  const panel = button.closest('.ai-panel');
  if (!panel) return;
  if (button.hasAttribute('data-ai-install')) {
    if (transcriptAiInstallPromise) return;
    for (const aiPanel of [transcriptAiMain, transcriptAiMeeting]) {
      aiPanel.querySelector('[data-ai-install]').disabled = true;
      aiPanel.querySelector('[data-ai-status]').textContent = 'Lokale KI-Runtime und Modell werden geladen …';
    }
    transcriptAiInstallPromise = invoke('transcript_ai_install');
    try {
      await transcriptAiInstallPromise;
      await Promise.all([refreshAiStatus(transcriptAiMain), refreshAiStatus(transcriptAiMeeting)]);
      toast('Lokale Transkript-KI ist bereit');
    } catch (error) {
      for (const aiPanel of [transcriptAiMain, transcriptAiMeeting]) {
        aiPanel.querySelector('[data-ai-status]').textContent = `Installation fehlgeschlagen: ${error?.message || String(error)}`;
      }
    } finally {
      transcriptAiInstallPromise = null;
      for (const aiPanel of [transcriptAiMain, transcriptAiMeeting]) aiPanel.querySelector('[data-ai-install]').disabled = false;
    }
    return;
  }
  const actions = {
    summary:'Fasse das Transkript kurz zusammen.',
    points:'Was sind die wichtigsten Punkte im Transkript?',
    tasks:'Welche Aufgaben und nächsten Schritte ergeben sich aus dem Transkript?'
  };
  if (button.hasAttribute('data-ai-action')) {
    const action = button.dataset.aiAction;
    await runTranscriptAi(panel, actions[action] || '', action === 'cleanup', action);
    return;
  }
  const input = panel.querySelector('[data-ai-question]');
  const question = input.value.trim();
  if (!question) return;
  input.value = '';
  await runTranscriptAi(panel, question);
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || !event.target.matches('[data-ai-question]')) return;
  event.preventDefault();
  event.target.closest('.ai-panel').querySelector('[data-ai-ask]').click();
});
listen('transcript-ai-token', ({ payload }) => {
  const request = transcriptAiRequests.get(payload.request_id);
  if (!request) return;
  request.content += payload.token;
  request.answer.textContent = request.content;
  const list = request.answer.closest('[data-ai-messages]');
  if (list) scrollAiThread(list);
});
listen('transcript-ai-done', ({ payload }) => {
  const time = transcriptAiRequests.get(payload.request_id)?.message.querySelector('.ai-time');
  if (time && !time.dataset.model) { time.dataset.model = payload.model; time.textContent = `${payload.model} · ${payload.backend} · ${time.textContent}`; }
});
document.addEventListener('change', event => {
  if (event.target.matches('[data-ai-model], #aiModelSel')) chooseAiModel(event.target.value);
});
$('aiModelInstall').onclick = async () => {
  $('aiModelInstall').disabled = true;
  $('aiModelNote').textContent = 'Modell wird geladen …';
  try { await invoke('transcript_ai_install'); $('aiModelNote').textContent = ''; }
  catch (error) { $('aiModelNote').textContent = `Installation fehlgeschlagen: ${error?.message || String(error)}`; }
  $('aiModelInstall').disabled = false;
};
listen('transcript-ai-progress', ({ payload }) => {
  const kind = payload.kind === 'model' ? 'Modell' : payload.kind === 'runtime-cuda' ? 'NVIDIA-Runtime' : 'CPU-Runtime';
  const percent = payload.total ? Math.min(100, Math.round(payload.done / payload.total * 100)) : 0;
  $('aiModelNote').textContent = `${kind} wird geladen … ${percent}%`;
  for (const panel of [transcriptAiMain, transcriptAiMeeting]) {
    panel.querySelector('[data-ai-progress]').hidden = false;
    panel.querySelector('[data-ai-progress]').classList.remove('indeterminate');
    panel.querySelector('[data-ai-progress] i').style.width = `${percent}%`;
    panel.querySelector('[data-ai-status]').textContent = `${kind} wird geladen … ${percent}%`;
  }
});
listen('transcript-ai-notice', ({ payload }) => {
  console.warn(payload);
  for (const panel of [transcriptAiMain, transcriptAiMeeting]) panel.querySelector('[data-ai-status]').textContent = payload;
});
listen('models-changed', () => {
  refreshAiStatus(transcriptAiMain);
  refreshAiStatus(transcriptAiMeeting);
});

document.querySelectorAll('.mode').forEach(b => b.onclick = () => {
  if (recorder || busy) return;
  document.querySelectorAll('.mode').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); mode = b.dataset.mode; syncMode();
});
function syncMode({ persist = true, updatePreview = true } = {}) {
  for (const button of document.querySelectorAll('.mode')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  window.dispatchEvent(new Event('quickrec:configuration'));
  $('camRow').style.display = mode === 'screen' ? 'none' : '';
  $('shapeRow').style.display = mode === 'screen' ? 'none' : '';
  $('sysRow').style.display = mode === 'cam' ? 'none' : '';
  if (updatePreview) updateBubble();
  if (persist) saveSettings();
}

/* ---------- Kamera-Blase: Form ---------- */
const SHAPES = { circle: 1, rounded: 1, rect: 4 / 3, wide: 16 / 9 };
const SHAPE_ORDER = Object.keys(SHAPES);
let shape = 'circle';
function setShape(s) {
  if (!SHAPES[s]) return;
  shape = s;
  document.querySelectorAll('.shape').forEach(b => { b.classList.toggle('active', b.dataset.shape === s); b.setAttribute('aria-pressed', String(b.dataset.shape === s)); });
  updateBubble(true);
  saveSettings();
}
document.querySelectorAll('.shape').forEach(b => b.onclick = () => setShape(b.dataset.shape));
listen('shapeCycle', () => { if (!isSettingsWindow) setShape(SHAPE_ORDER[(SHAPE_ORDER.indexOf(shape) + 1) % SHAPE_ORDER.length]); });

// Kamera-Blase zeigen, sobald ein Modus mit Kamera gewählt ist (wie bei Loom: man sieht sich schon vorher)
let bubbleWanted = true;
async function updateBubble(withShape = false) {
  if (isSettingsWindow) return;
  const on = mode !== 'screen' && bubbleWanted;
  await invoke('bubble_set', { show: on, aspect: withShape ? SHAPES[shape] : null });
  emitTo('bubble', 'bubble:cfg', { on, deviceId: $('camSel').value, shape });
}
$('camSel').onchange = () => { updateBubble(); saveSettings(); };
listen('bubbleHidden', () => { bubbleWanted = false; toast('Kamera-Blase ausgeblendet – Modus neu wählen, um sie wieder zu zeigen.'); });
document.querySelectorAll('.mode').forEach(b => b.addEventListener('click', () => { bubbleWanted = true; updateBubble(); }));

/* ---------- Einstellungen merken ---------- */
const SETTINGS = ['useMic', 'micSel', 'camSel', 'useSys', 'useCd', 'fmtSel', 'langSel', 'autoTr'];
function saveSettings() {
  const s = { mode, shape };
  for (const id of SETTINGS) s[id] = $(id).type === 'checkbox' ? $(id).checked : $(id).value;
  localStorage.setItem('quickrec', JSON.stringify(s));
  window.dispatchEvent(new Event('quickrec:configuration'));
}
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('quickrec') || '{}');
    for (const id of SETTINGS) if (id in s) {
      if ($(id).type === 'checkbox') $(id).checked = s[id];
      else if ([...$(id).options].some(o => o.value === s[id])) $(id).value = s[id];
    }
    if (s.mode) { mode = s.mode; document.querySelectorAll('.mode').forEach(b => b.classList.toggle('active', b.dataset.mode === mode)); }
    if (SHAPES[s.shape]) { shape = s.shape; document.querySelectorAll('.shape').forEach(b => {b.classList.toggle('active', b.dataset.shape === shape);b.setAttribute('aria-pressed',String(b.dataset.shape===shape));}); }
  } catch {}
}
for (const id of SETTINGS) $(id).addEventListener('change', saveSettings);

/* ---------- Flexible Modellverwaltung ---------- */
let nemoRuntimeInstalled = false;
let nemoModelInstalled = false;
let nemoDiarizationInstalled = false;
let modelScope = 'normal';
let modelCatalogCache = [];
let modelPickerSelection = null;
let trModelTouched = false;
$('trModel').onchange = () => { trModelTouched = true; };
function updateModelScope() {
  for (const button of document.querySelectorAll('[data-model-scope]')) {
    const active = button.dataset.modelScope === modelScope;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  $('modelScopeHint').textContent = modelScope === 'normal'
    ? 'Modelle für Transkripte aus gespeicherten Bildschirm- und Kameraaufnahmen.'
    : 'Modelle, die während eines Meetings live transkribieren können.';
}
function meetingModelStatus(model) {
  if (model.id === 'nemotron-3.5') {
    if (!nemoRuntimeInstalled) return 'NeMo-Speech.cpp Runtime nicht installiert';
    return nemoModelInstalled ? 'Runtime und Nemotron-ASR installiert' : 'Nemotron-ASR nicht installiert';
  }
  if (model.id === 'nemotron-3-diarization') {
    if (!nemoRuntimeInstalled) return 'NeMo-Speech.cpp Runtime nicht installiert';
    return nemoDiarizationInstalled ? 'Diarisierungsmodell installiert' : 'Diarisierungsmodell nicht installiert';
  }
  return model.status;
}
// Engines für gespeicherte Aufnahmen und Dateien (Batch); Meetings kennen Whisper Small, Cohere und Nemotron.
const COHERE_LIVE = { 'cohere-transcribe-2-nano':'Cohere Transcribe 2 Nano', 'cohere-transcribe-2':'Cohere Transcribe 2' };
const cohereLiveReady = id => modelCatalogCache.some(model => model.id === id && model.status.startsWith('installiert'));
const isBatchModel = id => id.startsWith('whisper-') || id.startsWith('cohere-') || id === 'sherpa-parakeet-v3' || id === 'tinyasr';
function modelsForScope() {
  return modelCatalogCache.filter(model => modelScope === 'normal'
    ? isBatchModel(model.id)
    : ['whisper-small', ...Object.keys(COHERE_LIVE), 'nemotron-3.5', 'nemotron-3-diarization'].includes(model.id));
}
function renderModelDetails() {
  const model = modelCatalogCache.find(item => item.id === $('modelChoice').value);
  const root = $('modelList');
  root.replaceChildren();
  if (!model) return;
  const details = document.createElement('article');
  details.className = 'model-detail';
  const title = document.createElement('h3');
  title.textContent = model.name;
  const status = document.createElement('p');
  status.textContent = `${model.provider} · ${meetingModelStatus(model)}`;
  const description = document.createElement('p');
  description.textContent = model.description;
  const metadata = document.createElement('p');
  metadata.textContent = `Lizenz: ${model.license}`;
  const facts = document.createElement('dl'); facts.className = 'model-facts';
  for (const [label,value] of [['Verarbeitung',model.execution],['Arbeitsweise',model.streaming ? 'Natives Live-Streaming' : model.id === 'nemotron-3-diarization' ? 'Sprechertrennung / Add-on' : modelScope === 'meeting' ? 'Abschnittsweise / kein Streaming' : 'Datei / Batch'],['Sprachen',model.languages],['Hardware',model.hardware]]) {
    const item=document.createElement('div'), term=document.createElement('dt'), detail=document.createElement('dd');
    term.textContent=label; detail.textContent=value; item.append(term,detail); facts.appendChild(item);
  }
  status.className = meetingModelStatus(model).includes('nicht installiert') || meetingModelStatus(model).includes('Runtime nicht') ? 'model-status missing' : 'model-status';
  const actions = document.createElement('div');
  actions.className = 'model-actions';
  const addButton = (text, dataset, disabled = false) => {
    const button = document.createElement('button');
    button.className = 'btn small accent';
    button.textContent = text;
    button.disabled = disabled;
    for (const [key, value] of Object.entries(dataset)) button.setAttribute(`data-${key}`, value);
    actions.appendChild(button);
  };
  const installedBatch = isBatchModel(model.id) && model.status.startsWith('installiert');
  const selected = modelScope === 'normal' ? model.selected_normal : model.selected_meeting;
  if (model.id === 'nemotron-3-diarization') {
    if (!nemoRuntimeInstalled) addButton('NeMo-Speech.cpp installieren', {'nemo-install':''});
    else if (!nemoDiarizationInstalled) addButton('Diarisierungsmodell installieren', {'nemo-model':model.id});
    else addButton('Für ein Meeting auswählen', {'use-diarization':''});
  } else if (model.id === 'nemotron-3.5') {
    if (!nemoRuntimeInstalled) addButton('NeMo-Speech.cpp installieren', {'nemo-install':''});
    else if (!nemoModelInstalled) addButton('Nemotron-ASR installieren', {'nemo-model':model.id});
    else addButton(selected ? 'Ausgewählt' : 'Als Meeting-Modell wählen', {model:model.id, use:'meeting'}, selected);
  } else if (!installedBatch) {
    addButton('Modell installieren', {'whisper-install':model.id});
  } else {
    addButton(selected ? 'Ausgewählt' : modelScope === 'meeting' ? 'Als Meeting-Modell wählen' : 'Als Standard wählen', {model:model.id, use:modelScope}, selected);
  }
  details.append(title, status, description, facts, metadata, actions);
  root.appendChild(details);
}
async function refreshModels() {
  $('modelProgress').hidden = false;
  $('modelList').setAttribute('aria-busy', 'true');
  try {
    const catalog = await invoke('model_catalog');
    const nemoStatus = await invoke('nemo_status');
    nemoRuntimeInstalled = nemoStatus.installed;
    nemoModelInstalled = false;
    nemoDiarizationInstalled = false;
    if (nemoRuntimeInstalled) {
      try {
        nemoModelInstalled = (await invoke('nemo_model_status', {model:'nemotron-3.5'})).installed;
      } catch (error) { console.error('NVIDIA-Modellstatus konnte nicht ermittelt werden:', error); }
      try {
        nemoDiarizationInstalled = (await invoke('nemo_model_status', {model:'nemotron-3-diarization'})).installed;
      } catch (error) { console.error('NVIDIA-Diarisierungsmodellstatus konnte nicht ermittelt werden:', error); }
    }
    // Zwischen Leeren und Neuwählen der Listen darf nicht gewartet werden: Sonst gilt kurz Whisper Small als Auswahl.
    const settings = await invoke('get_asr_settings');
    modelCatalogCache = catalog;
    const normal = $('normalModel'), meeting = $('meetingModel');
    const once = $('trModel').value;
    normal.innerHTML = ''; meeting.innerHTML = '';
    for (const m of catalog) {
      if (m.provider.includes('NeMo-Speech.cpp')) {
        m.status = meetingModelStatus(m);
      }
      if (isBatchModel(m.id)) {
        const installed = m.status.startsWith('installiert');
        normal.add(new Option(`${m.name} · ${installed ? 'installiert' : 'Download erforderlich'}${m.status.endsWith('empfohlen') ? ' · empfohlen' : ''}`, m.id));
      }
    }
    meeting.add(new Option('Whisper Small · abschnittsweise Live', 'whisper-small'));
    for (const [id, name] of Object.entries(COHERE_LIVE)) meeting.add(new Option(`${name} · abschnittsweise Live`, id));
    meeting.add(new Option('NVIDIA Nemotron · Live-Streaming', 'nemotron-3.5'));
    const savedNormal = settings.default_transcription_model || 'whisper-small';
    const savedMeeting = settings.default_meeting_model || 'whisper-small';
    normal.value = [...normal.options].some(o => o.value === savedNormal) ? savedNormal : 'whisper-small';
    meeting.value = [...meeting.options].some(o => o.value === savedMeeting) ? savedMeeting : 'whisper-small';
    // Auswahl am Transkript: nur installierte Modelle, gilt für diesen einen Lauf und ändert den Standard nicht.
    $('trModel').replaceChildren(...catalog.filter(m => isBatchModel(m.id) && m.status.startsWith('installiert')).map(m => new Option(m.name, m.id)));
    $('trModel').value = [...$('trModel').options].some(o => o.value === once) && trModelTouched ? once : normal.value;
    const picker = $('modelChoice');
    picker.replaceChildren();
    const scopeModels = modelsForScope();
    for (const model of scopeModels) {
      picker.add(new Option(`${model.name} · ${meetingModelStatus(model)}`, model.id));
    }
    const preferred = modelScope === 'normal' ? normal.value : meeting.value;
    const choice = modelPickerSelection && scopeModels.some(model => model.id === modelPickerSelection)
      ? modelPickerSelection
      : preferred;
    picker.value = scopeModels.some(model => model.id === choice) ? choice : scopeModels[0]?.id || '';
    modelPickerSelection = picker.value;
    renderModelDetails();
    await refreshWhisper();
    updateMeetingEngine();
  } catch (e) { console.error(e); }
  finally { $('modelProgress').hidden = true; $('modelList').removeAttribute('aria-busy'); }
}
document.querySelectorAll('[data-model-scope]').forEach(button => {
  button.onclick = async () => {
    modelScope = button.dataset.modelScope;
    modelPickerSelection = null;
    updateModelScope();
    await refreshModels();
  };
});
function updateMeetingEngine() {
  const model = $('meetingModel').value || 'whisper-small';
  const engine = $('meetingEngine');
  engine.replaceChildren();
  engine.add(new Option(`Whisper Small · ${whisperSmallReady ? 'installiert' : 'Installation erforderlich'}`, 'whisper-small'));
  for (const [id, name] of Object.entries(COHERE_LIVE)) engine.add(new Option(`${name} · ${cohereLiveReady(id) ? 'installiert' : 'Installation erforderlich'}`, id));
  engine.add(new Option(`NVIDIA Nemotron · ${meetingModelStatus({id:'nemotron-3.5'})}`, 'nemotron-3.5'));
  engine.value = [...engine.options].some(option => option.value === model) ? model : 'whisper-small';
  const diarization = $('meetingDiarizationModel');
  const selectedDiarization = localStorage.getItem('quickrecMeetingDiarizationModel') || diarization.value || 'nemotron-3-diarization';
  diarization.replaceChildren(
    new Option('Keine Sprechertrennung', 'none'),
    new Option(`Nemotron 3 Diarization · ${nemoDiarizationInstalled ? 'installiert' : 'Installation erforderlich'}`, 'nemotron-3-diarization')
  );
  diarization.value = [...diarization.options].some(option => option.value === selectedDiarization) ? selectedDiarization : 'nemotron-3-diarization';
  updateMeetingModelControls();
}
function updateMeetingModelControls() {
  const useNemo = $('meetingEngine').value === 'nemotron-3.5';
  const hasSystemAudio = $('meetingSource').value !== 'mic';
  const diarizationSelected = $('meetingDiarizationModel').value === 'nemotron-3-diarization';
  const needsDiarization = useNemo && hasSystemAudio && diarizationSelected;
  const setupNemo = $('meetingSetupNemo');
  setupNemo.hidden = !useNemo || (nemoRuntimeInstalled && nemoModelInstalled);
  setupNemo.textContent = nemoRuntimeInstalled ? 'Nemotron-ASR installieren' : 'NeMo-Speech.cpp installieren';
  const setupDiarization = $('meetingSetupDiarization');
  setupDiarization.hidden = !needsDiarization || !nemoRuntimeInstalled || nemoDiarizationInstalled;
  setupDiarization.textContent = 'Nemotron 3 Diarization installieren';
  const status = $('meetingModelStatus');
  if (!useNemo) {
    status.textContent = diarizationSelected
      ? 'Für die Live-Sprechertrennung Nemotron als Transkriptionsmodell wählen.'
      : `${COHERE_LIVE[$('meetingEngine').value] || 'Whisper Small'} transkribiert abschnittsweise.`;
  } else if (!nemoRuntimeInstalled) {
    status.textContent = 'Die NVIDIA-Runtime fehlt. Installiere sie hier, um ASR- und Diarisierungsmodelle zu verwenden.';
  } else if (!nemoModelInstalled) {
    status.textContent = 'Nemotron-ASR fehlt noch. Die Auswahl bleibt aktiv; installiere das Modell hier.';
  } else if (!hasSystemAudio) {
    status.textContent = 'Sprechertrennung benötigt Systemaudio. Das Mikrofon wird als „Ich“ dargestellt.';
  } else if (!diarizationSelected) {
    status.textContent = 'Sprechertrennung ist ausgeschaltet. Wähle Nemotron 3 Diarization, um Sprecher im Systemaudio zu trennen.';
  } else if (!nemoDiarizationInstalled) {
    status.textContent = 'Nemotron 3 Diarization ist ausgewählt, aber noch nicht installiert. Installiere es hier.';
  } else {
    status.textContent = 'Nemotron-ASR und Sprechertrennung sind installiert und für dieses Meeting ausgewählt.';
  }
  const needsInstall = (useNemo && (!nemoRuntimeInstalled || !nemoModelInstalled))
    || (hasSystemAudio && diarizationSelected && (!useNemo || !nemoDiarizationInstalled));
  if ($('meetingPanel').classList.contains('show') && needsInstall) $('meetingModelSettings').open = true;
}
function openSettingsWindow() {
  return invoke('open_settings').catch(error => toast('Einstellungen konnten nicht geöffnet werden: ' + error));
}
function updateSelectedModel() {
  modelPickerSelection = $('modelChoice').value;
  renderModelDetails();
}
$('modelChoice').onchange = updateSelectedModel;
async function saveAsrSettings() {
  try {
    const old = await invoke('get_asr_settings');
    await invoke('set_asr_settings', { settings: {
      dir: old.dir,
      default_transcription_model: $('normalModel').value,
      default_meeting_model: $('meetingModel').value,
      language: $('langSel').value,
      preferred_compute_backend: 'auto',
      model_download_directory: old.model_download_directory
    }});
  } catch (error) {
    toast(`ASR-Einstellungen konnten nicht gespeichert oder synchronisiert werden: ${error?.message || String(error)}`);
    throw error;
  }
}
$('normalModel').onchange = async () => { await saveAsrSettings(); await refreshModels(); toast('Modell für normale Aufnahmen gewählt'); };
$('meetingModel').onchange = async () => { await saveAsrSettings(); updateMeetingEngine(); await refreshModels(); toast('Meeting-Modell-Auswahl gespeichert'); };
$('meetingEngine').onchange = async () => {
  $('meetingModel').value = $('meetingEngine').value;
  await saveAsrSettings();
  updateMeetingModelControls();
  modelPickerSelection = $('meetingEngine').value;
  await refreshModels();
};
$('meetingSource').onchange = updateMeetingModelControls;
$('meetingDiarizationModel').onchange = () => {
  localStorage.setItem('quickrecMeetingDiarizationModel', $('meetingDiarizationModel').value);
  updateMeetingModelControls();
};
$('langSel').onchange = async () => {
  await saveAsrSettings();
  $('languageHint').textContent = $('langSel').value === 'auto'
    ? 'Automatische Spracherkennung ist aktiv. Bei Sprachwechseln bleibt der gesprochene Wortlaut erhalten; QuickRec übersetzt nicht.'
    : 'Für Gespräche mit Sprachwechsel „Automatisch / mehrere Sprachen“ wählen. QuickRec transkribiert im Original und übersetzt nicht.';
};
$('modelList').onclick = async (e) => {
  if (e.target.closest('[data-nemo-install]')) {
    await installNemo(e.target.closest('[data-nemo-install]'));
    return;
  }
  if (e.target.closest('[data-use-diarization]')) {
    $('meetingModel').value = 'nemotron-3.5';
    $('meetingEngine').value = 'nemotron-3.5';
    $('meetingDiarizationModel').value = 'nemotron-3-diarization';
    localStorage.setItem('quickrecMeetingDiarizationModel', 'nemotron-3-diarization');
    await saveAsrSettings();
    updateMeetingModelControls();
    await refreshModels();
    toast('Nemotron-Sprechertrennung für Meetings ausgewählt');
    return;
  }
  const modelButton = e.target.closest('[data-nemo-model]');
  if (modelButton) {
    await installNemoModel(modelButton, modelButton.dataset.nemoModel);
    return;
  }
  const whisperButton = e.target.closest('[data-whisper-install]');
  if (whisperButton) {
    await installWhisperModel(whisperButton, whisperButton.dataset.whisperInstall);
    return;
  }
  const btn = e.target.closest('[data-model]');
  if (!btn) return;
  if (btn.dataset.use === 'normal') $('normalModel').value = btn.dataset.model;
  if (btn.dataset.use === 'meeting') $('meetingModel').value = btn.dataset.model;
  await saveAsrSettings();
  await refreshModels();
  toast('Modell-Auswahl gespeichert');
};
async function installNemo(button) {
  button.disabled = true;
  setMeetingStatus('NeMo-Speech.cpp wird installiert …');
  try {
    await invoke('nemo_install');
    await refreshModels();
    if (button.id === 'meetingSetupNemo') {
      button.textContent = 'Nemotron-Modell herunterladen';
      button.hidden = false;
    }
    setMeetingStatus('NeMo-Speech.cpp ist installiert. Lade jetzt das Nemotron-Modell herunter.');
    toast('NeMo-Speech.cpp installiert');
  } catch (error) {
    setMeetingStatus(`NeMo-Speech.cpp Installation fehlgeschlagen: ${error?.message || String(error)}`, true);
    toast('NeMo-Speech.cpp Installation fehlgeschlagen: ' + error);
  } finally { button.disabled = false; }
}
async function installNemoModel(button, model) {
  button.disabled = true;
  setMeetingStatus('NVIDIA Nemotron wird heruntergeladen und die Prüfsumme geprüft …');
  try {
    await invoke('nemo_model_install', {model});
    await refreshModels();
    if (button.id === 'meetingSetupNemo' || button.id === 'meetingSetupDiarization') button.hidden = true;
    setMeetingStatus(model === 'nemotron-3-diarization'
      ? 'Nemotron-Sprechererkennung ist installiert. Systemaudio-Meetings können jetzt Sprecher trennen.'
      : 'NVIDIA Nemotron ist lokal installiert und bereit für Live-Meetings.');
    toast(model === 'nemotron-3-diarization' ? 'Sprechererkennung installiert' : 'NVIDIA Nemotron installiert');
  } catch (error) {
    setMeetingStatus(`NVIDIA-Modell konnte nicht installiert werden: ${error?.message || String(error)}`, true);
    toast('NVIDIA-Modellinstallation fehlgeschlagen: ' + error);
  } finally { button.disabled = false; }
}
async function installWhisperModel(button, model) {
  button.disabled = true;
  $('setupProg').hidden = false;
  $('whisperText').textContent = `${model} wird heruntergeladen und die Prüfsumme geprüft …`;
  try {
    await invoke('whisper_model_install', {model});
    toast('Modell installiert');
    await refreshModels();
  } catch (error) {
    setStatus(`Modell konnte nicht installiert werden: ${error?.message || String(error)}`, 'err');
    toast('Modellinstallation fehlgeschlagen: ' + (error?.message || error));
  } finally {
    $('setupProg').hidden = true;
    button.disabled = false;
    await refreshWhisper();
  }
}
$('settingsToggle').onclick = openSettingsWindow;
$('settingsDisclosure').querySelector('summary').onclick = event => {
  if (isSettingsWindow) return;
  event.preventDefault();
  return openSettingsWindow();
};
$('settingsWindowClose').onclick = () => invoke('close_settings').catch(error => toast('Einstellungen konnten nicht geschlossen werden: ' + error));
window.addEventListener('storage', event => {
  if (event.key !== 'quickrec') return;
  loadSettings();
  syncMode({ persist:false, updatePreview:false });
  updateBubble(true);
});
listen('asr-settings-changed', () => refreshModels()).catch(error => console.error('ASR-Einstellungen konnten nicht synchronisiert werden:', error));
listen('models-changed', () => refreshModels()).catch(error => console.error('Modellstatus konnte nicht synchronisiert werden:', error));

async function listDevices() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    window.quickrecDevices = devs;
    for (const [sel, kind, label] of [[$('micSel'), 'audioinput', 'Mikrofon'], [$('camSel'), 'videoinput', 'Kamera']]) {
      const cur = sel.value; sel.length = 1;
      devs.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
          .forEach((d, i) => sel.add(new Option(d.label || `${label} ${i + 1}`, d.deviceId)));
      sel.value = [...sel.options].some(o => o.value === cur) ? cur : '';
    }
  } catch {}
  window.dispatchEvent(new Event('quickrec:configuration'));
}
navigator.mediaDevices.addEventListener('devicechange', listDevices);


/* ---------- Version und Installationstag in den Einstellungen ---------- */
async function showAppVersion() {
  const { version, installed_ms: installed } = await invoke('app_info');
  const date = installed ? new Date(installed).toLocaleDateString('de-DE', { day:'2-digit', month:'2-digit', year:'numeric' }) : '';
  $('appVersion').textContent = date ? `Version ${version} · installiert am ${date}` : `Version ${version}`;
  $('appVersion').hidden = false;
}
showAppVersion().catch(error => console.error('Version konnte nicht gelesen werden:', error));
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
/* ---------- Transkript bearbeiten ---------- */
// Ungespeicherte Entwürfe bleiben pro Eintrag erhalten, bis sie gespeichert oder verworfen werden.
const transcriptDrafts = new Map();

function showEditor(open) {
  $('trEditor').hidden = !open;
  $('trSave').hidden = $('trDiscard').hidden = !open;
  if (!open) { syncTranscript(); return; }
  $('trEditor').value = transcriptDrafts.get(current.path);
  $('trText').textContent = '';
  for (const id of ['trBtn', 'trModelWrap', 'trEdit', 'trCopy', 'trOpen', 'trDelete']) $(id).hidden = true;
  $('trState').textContent = 'Bearbeitung · noch nicht gespeichert';
  syncTranscript();
}
async function writeDraft(path) {
  const state = await invoke('save_transcript', { path, text: transcriptDrafts.get(path) });
  transcriptDrafts.delete(path);
  return state;
}
/** Vor Beenden oder Ordnerwechsel: offene Entwürfe sichern (das Original bleibt ohnehin als .orig liegen). */
async function saveDrafts() {
  for (const path of [...transcriptDrafts.keys()]) {
    try { await writeDraft(path); } catch (error) { console.error(error); toast(`Entwurf nicht gespeichert: ${error}`); }
  }
}
async function reopenResult() {
  const f = current;
  if (!f) return;
  await showResult(f);
  await renderLib();
}
$('trEdit').onclick = async () => {
  if (!current || trBusy === current.path) return;
  const path = current.path;
  const text = await invoke('read_transcript', { path });
  if (text == null || current?.path !== path) return;
  transcriptDrafts.set(path, text);
  showEditor(true);
  $('trEditor').focus();
};
// Bei einem Video verschwindet nur das Transkript. Ein reines Transkript ist selbst der Eintrag und geht ganz.
$('trDelete').onclick = async () => {
  const f = current;
  if (!f || trBusy) return;
  const only = f.ext?.toLowerCase() === 'txt';
  const hint = only ? 'Der Eintrag besteht nur aus diesem Transkript und verschwindet aus der Mediathek. Im Windows-Papierkorb bleibt er erhalten.' : 'Text, Untertitel und frühere Fassungen kommen in den Windows-Papierkorb. Das Video bleibt erhalten.';
  if (!await askConfirm('Transkript löschen?', `Transkript von „${f.name}“ löschen?`, hint, 'In den Papierkorb')) return;
  try {
    if (only && current?.path === f.path) $('newBtn').click();
    await invoke(only ? 'trash_file' : 'trash_transcript', { path: f.path });
    transcriptDrafts.delete(f.path);
    if (only) importSources.delete(f.path); else { f.transcript = false; f.model = null; }
    if (current?.path === f.path) { current.model = null; await showResult(current); }
    await renderLib();
    toast('Transkript in den Papierkorb verschoben.');
  } catch (error) { toast(`Löschen fehlgeschlagen: ${error}`); }
};
$('trEditor').addEventListener('input', () => current && transcriptDrafts.set(current.path, $('trEditor').value));
$('trDiscard').onclick = async () => {
  if (!current) return;
  transcriptDrafts.delete(current.path);
  await reopenResult();
};
$('trSave').onclick = async () => {
  if (!current) return;
  if (!$('trEditor').value.trim()) return toast('Ein leeres Transkript wird nicht gespeichert.');
  try {
    const state = await writeDraft(current.path);
    await reopenResult();
    toast(state === 'kept' ? 'Gespeichert. Untertitel behalten den alten Wortlaut (Zeilenzahl geändert).' : 'Transkript gespeichert');
  } catch (error) { toast(`Speichern fehlgeschlagen: ${error}`); }
};
$('trEditor').addEventListener('keydown', event => {
  if (event.ctrlKey && event.key === 's') { event.preventDefault(); $('trSave').click(); }
});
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
/* ---------- Meeting-Modus: getrennte Audiostreams und strukturierte Live-Transkription ---------- */
let meetingStreams = [], meetingAudioSources = {}, meetingAudioContext = null, meetingProcessors = [], meetingSources = [];
let meetingFlushTimer = null, meetingQueue = Promise.resolve(), meetingPcmSamples = [], meetingPcmBySource = {};
// Ganzer Meeting-Ton (16-kHz-PCM, ohne Pausen) für die genaue Erkennung nach dem Ende; bleibt nur im Speicher.
let meetingFullPcm = [], meetingAudioPauses = [];
// Nano bekommt jeden Abschnitt mit den letzten 2 s davor; Zeiten zählen in Tonsamples.
let meetingTail = [], meetingSamples = 0, meetingLiveWords = [], meetingPeriodHeld = false;
// Modell, von dem der angezeigte Text stammt (live oder nach dem Meeting).
let meetingTextModel = '';
let meetingRunning = false, meetingPaused = false, meetingText = '', meetingSegments = [], meetingStartedAt = 0, meetingEndedAt = 0;
let meetingNemoSockets = {}, meetingNemoPartials = {}, meetingNemoPartialStartedAt = {}, meetingNemoClockOffsets = {};
let meetingNemoCommitResolvers = {}, meetingNemoSentAudio = {}, meetingNemoClosing = false;
let meetingSpeakerLabels = new Map(), meetingSpeakerOrder = [], meetingNemoCompletedIds = {};

$('meetingOpen').onclick = () => {
  if (recorder || busy) return toast('Beende zuerst die laufende Videoaufnahme.');
  $('meetingPanel').classList.add('show');
  updateMeetingModelControls();
};
$('meetingClose').onclick = () => { if (meetingRunning) return toast('Meeting zuerst beenden.'); $('meetingPanel').classList.remove('show'); };

function setMeetingStatus(message, error = false) {
  const status = $('meetingStatus');
  status.textContent = message;
  status.classList.toggle('error', error);
  window.dispatchEvent(new Event('quickrec:meeting'));
}
function meetingErrorMessage(error, source) {
  const name = error?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Aufnahme wurde nicht freigegeben. Bitte erlaube den Mikrofonzugriff bzw. bestätige die Windows-Freigabe für Audio oder Bildschirm.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Die gewählte Audioquelle wurde nicht gefunden. Prüfe, ob ein Mikrofon angeschlossen ist.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Die Audioquelle kann nicht geöffnet werden. Schließe andere Apps, die das Mikrofon verwenden, und versuche es erneut.';
  }
  if (source !== 'mic' && error?.message?.includes('Systemaudio')) {
    return 'Es wurde kein Systemaudio freigegeben. Wähle im Windows-Dialog einen Bildschirm und aktiviere „Systemaudio freigeben“.';
  }
  return `Meeting konnte nicht gestartet werden: ${error?.message || String(error)}`;
}
function releaseMeetingCapture() {
  clearInterval(meetingFlushTimer);
  meetingFlushTimer = null;
  meetingProcessors.forEach(processor => {
    processor.onaudioprocess = null;
    try { processor.disconnect(); } catch {}
  });
  meetingProcessors = [];
  meetingSources.forEach(node => { try { node.disconnect(); } catch {} });
  meetingSources = [];
  meetingStreams.forEach(stream => stream.getTracks().forEach(track => track.stop()));
  meetingStreams = [];
  meetingAudioSources = {};
  meetingPcmSamples = [];
  meetingPcmBySource = {};
  if (meetingAudioContext) {
    const ctx = meetingAudioContext;
    meetingAudioContext = null;
    ctx.close().catch(error => console.error('Meeting-Audiokontext konnte nicht geschlossen werden:', error));
  }
}
function floatSamplesToPcm(samples, sampleRate) {
  const ratio = sampleRate / 16000;
  const count = Math.floor(samples.length / ratio);
  const pcm = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    const sourceIndex = i * ratio;
    const lower = Math.floor(sourceIndex);
    const fraction = sourceIndex - lower;
    const value = samples[lower] * (1 - fraction) + (samples[Math.min(lower + 1, samples.length - 1)] || 0) * fraction;
    pcm[i] = Math.max(-1, Math.min(1, value)) * 32767;
  }
  return new Uint8Array(pcm.buffer);
}
function meetingStamp(milliseconds) {
  const ms = Math.max(0, Math.round(milliseconds));
  const h = String(Math.floor(ms / 3600000)).padStart(2,'0');
  const m = String(Math.floor(ms / 60000) % 60).padStart(2,'0');
  const sec = String(Math.floor(ms / 1000) % 60).padStart(2,'0');
  return `${h}:${m}:${sec},${String(ms % 1000).padStart(3,'0')}`;
}
function meetingClock(epochMs) {
  const date = new Date(epochMs);
  return `${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}:${String(date.getSeconds()).padStart(2,'0')}.${String(date.getMilliseconds()).padStart(3,'0')}`;
}
function meetingFilenameStem(epochMs) {
  const date = new Date(epochMs);
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}_Aufnahme`;
}
function meetingSpeakerColor(speakerId) {
  const colors = ['#f0c070','#8fd0ff','#a8e07a','#ff9f85','#d2b4ff','#7fdcc4','#ffd36b','#a9b8ff'];
  let index = meetingSpeakerOrder.indexOf(speakerId);
  if (index < 0) { meetingSpeakerOrder.push(speakerId); index = meetingSpeakerOrder.length - 1; }
  return colors[index % colors.length];
}
function meetingSpeaker(source, word) {
  if (source === 'mic') {
    meetingSpeakerLabels.set('mic', 'Ich');
    return { id:'mic', label:'Ich' };
  }
  if (source === 'mixed') {
    // Nur beim ersten Mal: Ein umbenannter Sprecher bleibt, auch wenn die Vorschau neu aufgebaut wird.
    if (!meetingSpeakerLabels.has('mixed')) meetingSpeakerLabels.set('mixed', 'Sprecher (nicht erkannt)');
    return { id:'mixed', label:meetingSpeakerLabels.get('mixed') };
  }
  const rawId = word.speakerId ?? word.speaker_id ?? word.speaker ?? word.speaker_slot;
  const key = rawId == null || rawId === '' ? 'unknown' : String(rawId);
  const id = `system:${key}`;
  if (!meetingSpeakerLabels.has(id)) {
    const number = key.match(/(?:speaker|spk)[_-]?(\d+)/i) || key.match(/(\d+)$/);
    meetingSpeakerLabels.set(id, key === 'unknown' ? 'Teilnehmer (nicht erkannt)' : `Sprecher ${number ? Number(number[1]) + 1 : meetingSpeakerOrder.length + 1}`);
  }
  meetingSpeakerColor(id);
  return { id, label:meetingSpeakerLabels.get(id) };
}
function joinMeetingText(left, right) {
  if (!left) return right;
  if (/^[,.;:!?%)\]}]/.test(right) || /[(\[{]$/.test(left)) return left + right;
  return `${left} ${right}`;
}
function orderedMeetingSegments() {
  const ordered = [...meetingSegments].sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
  const merged = [];
  for (const segment of ordered) {
    const previous = merged[merged.length - 1];
    if (previous && !segment.final && previous.speakerId === segment.speakerId && segment.startOffsetMs <= previous.endOffsetMs + 800) {
      previous.text = joinMeetingText(previous.text, segment.text);
      previous.endOffsetMs = Math.max(previous.endOffsetMs, segment.endOffsetMs);
      previous.endTime = Math.max(previous.endTime, segment.endTime);
      previous.approximate = previous.approximate && segment.approximate;
    } else {
      merged.push({ ...segment });
    }
  }
  return merged;
}
function refreshMeetingActions() {
  const lines = meetingSegments.map(segment => segment.text).filter(Boolean);
  const actions = lines.filter(l => /\b(please|please |bitte|todo|task|aufgabe|nächster schritt|next step|umsetzen|prüfen|send|senden)\b/i.test(l));
  $('meetingActions').textContent = actions.length ? actions.join('\n') : 'Noch keine Aktionspunkte erkannt.';
}
function renderMeetingTranscript() {
  const root = $('meetingText');
  const previousScroll = root.scrollTop;
  root.replaceChildren();
  const segments = orderedMeetingSegments();
  meetingText = segments.map(segment => `${segment.approximate ? '~' : ''}${meetingClock(segment.startTime)}  ${segment.speakerLabel ? `${segment.speakerLabel}: ` : ''}${segment.text}`).join('\n');
  for (const segment of segments) {
    const block = document.createElement('article');
    block.className = 'meeting-turn';
    const head = document.createElement('div');
    head.className = 'meeting-turn-head';
    const time = document.createElement('time');
    time.className = 'meeting-turn-time';
    time.dateTime = new Date(segment.startTime).toISOString();
    time.textContent = `${segment.approximate ? '~' : ''}${meetingClock(segment.startTime)}`;
    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'speaker-badge';
    badge.dataset.speakerId = segment.speakerId;
    badge.style.color = meetingSpeakerColor(segment.speakerId);
    badge.style.borderColor = meetingSpeakerColor(segment.speakerId);
    badge.textContent = segment.speakerLabel;
    badge.title = 'Sprecher umbenennen';
    badge.setAttribute('aria-label', segment.speakerLabel + ' – Sprecher umbenennen');
    head.append(time);
    if (segment.speakerLabel) head.append(badge);
    const text = document.createElement('p');
    text.className = 'meeting-turn-text';
    text.textContent = segment.text;
    block.append(head, text);
    root.appendChild(block);
  }
  for (const [source, partial] of Object.entries(meetingNemoPartials)) {
    if (!partial) continue;
    const preview = document.createElement('div');
    preview.className = 'meeting-partial';
    const speaker = source === 'mic' ? 'Ich' : 'Teilnehmer (Sprecher wird erkannt)';
    const startTime = meetingNemoPartialStartedAt[source] || Date.now();
    preview.textContent = `~${meetingClock(startTime)}  ${speaker} (live): ${partial}`;
    root.appendChild(preview);
  }
  refreshMeetingActions();
  setAiTranscript(transcriptAiMeeting, meetingText, 'meeting', `meeting:${meetingStartedAt}`, !meetingRunning);
  root.scrollTop = $('meetingScroll').checked ? root.scrollHeight : previousScroll;
}
function appendMeetingWords(source, words, fallbackText = '', fallbackRange = null) {
  const parsed = (Array.isArray(words) ? words : []).map(word => {
    const text = String(word.word ?? word.text ?? '').trim();
    const start = Number(word.start ?? word.start_time ?? word.startTime);
    const end = Number(word.end ?? word.end_time ?? word.endTime);
    return { text, start, end, speaker:meetingSpeaker(source, word) };
  }).filter(word => word.text && Number.isFinite(word.start) && Number.isFinite(word.end)).sort((a, b) => a.start - b.start);
  if (!parsed.length && fallbackText.trim()) {
    const now = Math.max(0, Date.now() - meetingStartedAt);
    const startOffsetMs = fallbackRange?.start ?? now;
    const endOffsetMs = fallbackRange?.end ?? now;
    const speaker = meetingSpeaker(source, {});
    meetingSegments.push({
      speakerId:speaker.id, speakerLabel:speaker.label, text:fallbackText.trim(),
      startOffsetMs, endOffsetMs, startTime:meetingStartedAt + startOffsetMs, endTime:meetingStartedAt + endOffsetMs,
      approximate:true
    });
  } else {
    let active = null;
    for (const word of parsed) {
      const sourceClockOffset = meetingNemoClockOffsets[source] || 0;
      const startOffsetMs = Math.max(0, Math.round(sourceClockOffset + word.start * 1000));
      const endOffsetMs = Math.max(startOffsetMs, Math.round(sourceClockOffset + word.end * 1000));
      if (active && active.speakerId === word.speaker.id && startOffsetMs <= active.endOffsetMs + 800) {
        active.text = joinMeetingText(active.text, word.text);
        active.endOffsetMs = Math.max(active.endOffsetMs, endOffsetMs);
        active.endTime = meetingStartedAt + active.endOffsetMs;
      } else {
        active = {
          speakerId:word.speaker.id, speakerLabel:meetingSpeakerLabels.get(word.speaker.id), text:word.text,
          startOffsetMs, endOffsetMs, startTime:meetingStartedAt + startOffsetMs, endTime:meetingStartedAt + endOffsetMs
        };
        meetingSegments.push(active);
      }
    }
  }
  renderMeetingTranscript();
}
function meetingNemoMessage(event, socket) {
  const source = socket._quickrecSource;
  let message;
  try { message = JSON.parse(event.data); }
  catch (error) {
    console.error('Ungültige NeMo-Realtime-Antwort:', error);
    setMeetingStatus('NeMo-Speech.cpp hat eine ungültige Realtime-Antwort gesendet.', true);
    return;
  }
  if (message.type === 'session.created') {
    const session = {
      sample_rate:16000, automatic_punctuation:true, endpointing_ms:900, word_timestamps:true,
      speaker_diarization:source === 'system' && $('meetingDiarizationModel').value === 'nemotron-3-diarization'
    };
    const language = $('langSel').value;
    const locales = {de:'de-DE', en:'en-US', fr:'fr-FR', es:'es-ES', it:'it-IT'};
    if (language !== 'auto' && locales[language]) session.language = locales[language];
    socket.send(JSON.stringify({type:'session.update', session}));
  } else if (message.type === 'session.updated') {
    socket._quickrecReady?.();
  } else if (message.type === 'error') {
    const text = message.message || message.error?.message || 'Unbekannter NeMo-Realtime-Fehler';
    socket._quickrecFail?.(new Error(text), message.code);
    meetingNemoCommitResolvers[source]?.error?.(new Error(text));
    if (meetingRunning) setMeetingStatus(`NVIDIA-Live-Transkription fehlgeschlagen: ${text}`, true);
  } else if (message.type === 'conversation.item.input_audio_transcription.delta') {
    if (!meetingNemoPartials[source]) meetingNemoPartialStartedAt[source] = Date.now();
    meetingNemoPartials[source] = (meetingNemoPartials[source] || '') + (message.delta || '');
    renderMeetingTranscript();
  } else if (message.type === 'conversation.item.input_audio_transcription.completed') {
    const itemId = message.item_id || message.item?.id;
    if (!itemId || !meetingNemoCompletedIds[source]?.has(itemId)) {
      const transcript = String(message.transcript || message.item?.transcript || '').trim();
      const words = message.words || message.item?.words || message.result?.words || [];
      if (transcript || words.length) appendMeetingWords(source, words, transcript);
      if (itemId) {
        meetingNemoCompletedIds[source] ||= new Set();
        meetingNemoCompletedIds[source].add(itemId);
      }
    }
    meetingNemoPartials[source] = '';
    delete meetingNemoPartialStartedAt[source];
    renderMeetingTranscript();
    meetingNemoCommitResolvers[source]?.completed?.();
  } else if (message.type === 'input_audio_buffer.committed') {
    meetingNemoCommitResolvers[source]?.committed?.();
  }
}
/* ---------- Meeting: optional zusätzlich Video aufnehmen ---------- */
// Eigener Recorder: die Videoaufnahme des Studios (finish, Auto-Transkript, Fensterphasen) bleibt unberührt.
let meetingVideo = null, meetingVideoPath = null, meetingVideoPauses = [];

const RECORD_LABEL = { screen:'Bildschirm', cam:'Kamera', both:'Bildschirm + Kamera' };
const RECORD_HINT = {
  '':'Es wird kein Video aufgezeichnet, nur das Transkript.',
  screen:'Aufgezeichnet werden der Bildschirm, der Ton und das Transkript. Deine Kamera bleibt aus.',
  cam:'Aufgezeichnet werden deine Kamera, der Ton und das Transkript. Der Bildschirm wird nicht aufgezeichnet.',
  both:'Aufgezeichnet werden Bildschirm und Kamera gleichzeitig (Kamera unten rechts im selben Video), der Ton und das Transkript.',
};
function showRecordHint() { $('meetingRecordHint').textContent = RECORD_HINT[$('meetingRecord').value]; }
$('meetingRecord').addEventListener('change', showRecordHint);
showRecordHint();

/** Zeigt, was gerade im Video landet: dieselbe Spur, die auch der Recorder bekommt. */
function showMeetingPreview(kind, track, paused = false) {
  $('meetingPreview').hidden = $('meetingRecInfo').hidden = !kind;
  $('meetingPreviewVideo').srcObject = track ? new MediaStream([track]) : $('meetingPreviewVideo').srcObject;
  if (!kind) { $('meetingPreviewVideo').srcObject = null; return; }
  const text = `${paused ? 'Video pausiert' : 'Video läuft'}: ${RECORD_LABEL[kind]}`;
  $('meetingRecInfo').textContent = $('meetingPreviewLabel').textContent = text;
  $('meetingRecInfo').classList.toggle('paused', paused);
}
/** Bildschirm mit Kamerabild unten rechts in ein gemeinsames Video rechnen. */
async function composeScreenCam(screenTrack, camTrack) {
  const [screen, cam] = await Promise.all([screenTrack, camTrack].map(async track => {
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = new MediaStream([track]);
    await video.play();
    return video;
  }));
  const scale = Math.min(1, 1920 / screen.videoWidth, 1080 / screen.videoHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(screen.videoWidth * scale / 2) * 2;
  canvas.height = Math.round(screen.videoHeight * scale / 2) * 2;
  const paint = canvas.getContext('2d');
  const draw = () => {
    paint.fillStyle = '#000';
    paint.fillRect(0, 0, canvas.width, canvas.height);
    const fit = Math.min(canvas.width / screen.videoWidth, canvas.height / screen.videoHeight);
    const sw = screen.videoWidth * fit, sh = screen.videoHeight * fit;
    paint.drawImage(screen, (canvas.width - sw) / 2, (canvas.height - sh) / 2, sw, sh);
    const width = canvas.width / 4, height = width * cam.videoHeight / cam.videoWidth, gap = canvas.width / 64;
    paint.drawImage(cam, canvas.width - width - gap, canvas.height - height - gap, width, height);
  };
  draw();
  // Takt aus einem Worker: Zeitgeber der Seite werden bei minimiertem Fenster auf 1 Bild/s gedrosselt.
  const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 33)'], { type:'text/javascript' }));
  const clock = new Worker(url);
  clock.onmessage = draw;
  const stream = canvas.captureStream(30);
  return { stream, stop: () => { clock.terminate(); URL.revokeObjectURL(url); screen.srcObject = cam.srcObject = null; } };
}

async function prepareMeetingVideo(kind, display, context) {
  if (!FORMATS.length) throw new Error('Videoaufnahme wird von dieser Windows-Version nicht unterstützt.');
  let videoStream = display, camStream = null, composed = null;
  if (kind !== 'screen') { camStream = await getCam(); meetingStreams.push(camStream); }
  if (kind === 'cam') videoStream = camStream;
  if (!videoStream?.getVideoTracks()[0]) throw new Error('Kein Videosignal verfügbar.');
  if (kind === 'both') {
    composed = await composeScreenCam(display.getVideoTracks()[0], camStream.getVideoTracks()[0]);
    meetingStreams.push(composed.stream);
    videoStream = composed.stream;
  }
  const videoTrack = videoStream.getVideoTracks()[0];
  const destination = context.createMediaStreamDestination();
  for (const stream of Object.values(meetingAudioSources)) {
    if (stream.getAudioTracks().length) context.createMediaStreamSource(stream).connect(destination);
  }
  const format = FORMATS[$('fmtSel').value || 0];
  await invoke('rec_begin', { ext: extOf(format[0]) });
  const recorder = new MediaRecorder(new MediaStream([videoTrack, ...destination.stream.getAudioTracks()]), { mimeType: format[0], videoBitsPerSecond: 5_000_000 });
  const video = { recorder, kind, ext: extOf(format[0]), queue: Promise.resolve(), pauses: [], failed: null,
    release: () => { composed?.stop(); showMeetingPreview(''); } };
  showMeetingPreview(kind, videoTrack);
  recorder.ondataavailable = event => {
    if (!event.data.size) return;
    video.queue = video.queue.then(async () => invoke('rec_chunk', new Uint8Array(await event.data.arrayBuffer())))
      .catch(error => { video.failed = error; });
  };
  video.stopped = new Promise(resolve => { recorder.onstop = resolve; });
  meetingVideo = video;
}
function pauseMeetingVideo(paused) {
  if (!meetingVideo || meetingVideo.recorder.state === 'inactive') return;
  if (paused) { meetingVideo.recorder.pause(); meetingVideo.pauses.push({ from: Date.now() - meetingStartedAt, length: null }); }
  else {
    meetingVideo.recorder.resume();
    const pause = meetingVideo.pauses.at(-1);
    if (pause) pause.length = Date.now() - meetingStartedAt - pause.from;
  }
  showMeetingPreview(meetingVideo.kind, null, paused);
}
/** Untertitelzeit des Videos: Pausen fehlen im Video, also auch in den Zeitmarken. */
function videoOffset(offsetMs, pauses) {
  return offsetMs - pauses.reduce((sum, p) => sum + Math.max(0, Math.min(offsetMs - p.from, p.length ?? Infinity)), 0);
}
/** Beendet den Recorder und speichert die Datei. Liefert den Bibliothekseintrag oder wirft. */
async function finishMeetingVideo() {
  const video = meetingVideo;
  if (!video) return null;
  video.saving ||= (async () => {
    try {
      if (video.recorder.state !== 'inactive') { video.recorder.stop(); await video.stopped; }
      video.release();
      await video.queue;
      if (video.failed) throw video.failed;
      return await invoke('rec_end', { name: meetingFilenameStem(meetingStartedAt), ext: video.ext });
    } catch (error) {
      video.release();
      await invoke('rec_abort');
      throw error;
    }
  })();
  return video.saving;
}
async function abortMeetingVideo() {
  const video = meetingVideo;
  if (!video) return;
  meetingVideo = null;
  if (video.recorder.state !== 'inactive') video.recorder.stop();
  video.release();
  await video.queue;
  await invoke('rec_abort');
}
function connectNemoOnce(url, source) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket._quickrecSource = source;
    let settled = false;
    const timer = setTimeout(() => fail(new Error('NeMo-Realtime-Verbindung hat zu lange gedauert.')), 8000);
    function finish() { settled = true; clearTimeout(timer); }
    function fail(error, code) {
      if (settled) return;
      finish();
      socket.close();
      error.nemoCode = code;
      reject(error);
    }
    socket.binaryType = 'arraybuffer';
    socket.onmessage = event => meetingNemoMessage(event, socket);
    socket._quickrecReady = () => {
      if (settled) return;
      finish();
      socket._quickrecReady = null;
      resolve(socket);
    };
    socket._quickrecFail = fail;
    socket.onerror = () => fail(new Error('Lokaler NeMo-Server ist noch nicht bereit.'));
    socket.onclose = () => {
      if (!settled) fail(new Error('NeMo-Realtime-Verbindung wurde vorzeitig geschlossen.'));
      else if (meetingRunning && !meetingNemoClosing) setMeetingStatus(`${source === 'mic' ? 'Mikrofon' : 'Systemaudio'}-NeMo-Verbindung unerwartet beendet.`, true);
    };
  });
}
async function connectNemo(url, source) {
  const deadline = Date.now() + 180000;
  let lastError;
  while (Date.now() < deadline) {
    try { return await connectNemoOnce(url, source); }
    catch (error) {
      lastError = error;
      if (error.nemoCode === 'streaming_unsupported') {
        throw new Error('Das installierte NVIDIA-Modell unterstützt kein Live-Streaming. QuickRec benötigt Nemotron 3.5 ASR Streaming.');
      }
      setMeetingStatus('Nemotron wird geladen. Beim ersten Start kann der Modell-Download einige Minuten dauern …');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  throw new Error(`NeMo-Speech.cpp wurde nicht rechtzeitig bereit${lastError ? `: ${lastError.message}` : '.'}`);
}
const chunkEngineName = () => COHERE_LIVE[$('meetingEngine').value] || 'Whisper Small';
async function transcribeMeetingChunk(samples, fallbackRange = null, final = false) {
  const pcm = floatSamplesToPcm(samples, meetingAudioContext.sampleRate);
  meetingFullPcm.push(pcm);
  if ($('meetingEngine').value === 'cohere-transcribe-2-nano') return transcribeOverlapped(samples, pcm, final);
  if (pcm.byteLength < 32000) return;
  const endOffsetMs = fallbackRange?.end ?? Math.max(0, Date.now() - meetingStartedAt);
  const startOffsetMs = fallbackRange?.start ?? Math.max(0, endOffsetMs - samples.length / meetingAudioContext.sampleRate * 1000);
  meetingQueue = meetingQueue.then(async () => {
    try {
      setMeetingStatus('Audio wird lokal verarbeitet …');
      const text = await invoke('transcribe_live_chunk', pcm, {headers:{'x-lang': $('langSel').value, 'x-model': $('meetingEngine').value}});
      if (text?.trim()) appendMeetingWords('mixed', [], text.trim(), {start:startOffsetMs, end:endOffsetMs});
      if (meetingRunning) setMeetingStatus(meetingPaused ? 'Pausiert' : `Läuft · ${chunkEngineName()}, abschnittsweise`);
    } catch (error) {
      setMeetingStatus(`Live-Transkription fehlgeschlagen: ${error?.message || String(error)}`, true);
    }
  });
  await meetingQueue;
}
function commitMeetingNemo(source, socket) {
  const pending = meetingPcmBySource[source] || [];
  meetingPcmBySource[source] = [];
  const hasAudio = pending.length > 0 || meetingNemoSentAudio[source];
  if (!hasAudio) return Promise.resolve();
  if (!meetingPaused && pending.length && meetingAudioContext && socket.readyState === WebSocket.OPEN) {
    try { socket.send(floatSamplesToPcm(pending, meetingAudioContext.sampleRate)); }
    catch (error) { return Promise.reject(error); }
    meetingNemoSentAudio[source] = true;
  }
  if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error(`${source} NeMo-Realtime-Verbindung ist nicht mehr offen.`));
  return new Promise((resolve, reject) => {
    let done = false;
    let committed = false;
    let completed = false;
    let graceTimer = null;
    const timeout = setTimeout(() => finish(new Error(`${source} NeMo-Segment wurde nicht rechtzeitig abgeschlossen.`)), 7000);
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      clearTimeout(graceTimer);
      delete meetingNemoCommitResolvers[source];
      if (error) reject(error);
      else resolve();
    }
    meetingNemoCommitResolvers[source] = {
      completed:() => { completed = true; if (committed) finish(); },
      committed:() => {
        committed = true;
        if (completed) finish();
        else graceTimer = setTimeout(() => finish(), 1500);
      },
      error:finish
    };
    try { socket.send(JSON.stringify({type:'input_audio_buffer.commit'})); }
    catch (error) { finish(error); }
  });
}
$('meetingStart').onclick = async () => {
  if (meetingRunning || meetingStopping || meetingRefining || recorder || busy || finishing) return;
  $('meetingSetupWhisper').hidden = true;
  $('meetingSetupNemo').hidden = true;
  $('meetingSetupDiarization').hidden = true;
  const selectedModel = $('meetingEngine').value;
  const useNemo = selectedModel === 'nemotron-3.5';
  const source = $('meetingSource').value;
  const diarizationRequested = source !== 'mic' && $('meetingDiarizationModel').value === 'nemotron-3-diarization';
  const needsDiarization = useNemo && diarizationRequested;
  if (diarizationRequested && !useNemo) {
    $('meetingModelSettings').open = true;
    setMeetingStatus('Die ausgewählte Sprechertrennung benötigt NVIDIA Nemotron. Wähle es als Transkriptionsmodell oder schalte die Sprechertrennung aus.', true);
    return;
  }
  if (selectedModel !== 'whisper-small' && !COHERE_LIVE[selectedModel] && !useNemo) {
    setMeetingStatus('Dieses Modell kann nicht für Live-Meetings verwendet werden. Wähle Whisper Small, Cohere oder NVIDIA Nemotron.', true);
    return;
  }
  if (selectedModel === 'whisper-small' && !whisperSmallReady) {
    setMeetingStatus('Whisper Small ist noch nicht eingerichtet. Ohne das installierte Modell kann QuickRec das Meeting nicht transkribieren.', true);
    $('meetingSetupWhisper').hidden = false;
    return;
  }
  if (COHERE_LIVE[selectedModel] && !cohereLiveReady(selectedModel)) {
    $('meetingModelSettings').open = true;
    setMeetingStatus(`${COHERE_LIVE[selectedModel]} ist noch nicht installiert. Installiere es in den Einstellungen unter „KI-Modelle“, bevor du das Meeting startest.`, true);
    return;
  }
  if (useNemo && !nemoRuntimeInstalled) {
    $('meetingModelSettings').open = true;
    setMeetingStatus('Die NVIDIA-Runtime ist noch nicht installiert. Installiere NeMo-Speech.cpp in den Einstellungen, bevor du das Meeting startest.', true);
    $('meetingSetupNemo').textContent = 'NeMo-Speech.cpp installieren';
    $('meetingSetupNemo').hidden = false;
    return;
  }
  if (useNemo && !nemoModelInstalled) {
    $('meetingModelSettings').open = true;
    setMeetingStatus('Das Nemotron-Modell fehlt noch im lokalen Cache. Lade es zuerst unter Einstellungen → KI-Modelle herunter.', true);
    $('meetingSetupNemo').textContent = 'Nemotron-Modell herunterladen';
    $('meetingSetupNemo').hidden = false;
    return;
  }
  if (needsDiarization && !nemoDiarizationInstalled) {
    $('meetingModelSettings').open = true;
    setMeetingStatus('Für die Sprechertrennung im Systemaudio-Stream fehlt das Nemotron-Diarisierungsmodell. Installiere es zuerst.', true);
    $('meetingSetupDiarization').hidden = false;
    return;
  }
  $('meetingSetupWhisper').hidden = true;
  $('meetingSetupNemo').hidden = true;
  $('meetingSetupDiarization').hidden = true;
  meetingPaused = false; meetingText = ''; meetingSegments = []; meetingQueue = Promise.resolve();
  meetingFullPcm = []; meetingAudioPauses = [];
  meetingTextModel = $('meetingEngine').value;
  meetingTail = []; meetingSamples = 0; meetingLiveWords = []; meetingPeriodHeld = false;
  meetingStartedAt = 0;
  meetingNemoSockets = {};
  meetingNemoPartials = {};
  meetingNemoPartialStartedAt = {};
  meetingNemoClockOffsets = {};
  meetingNemoCommitResolvers = {};
  meetingNemoSentAudio = {};
  meetingNemoCompletedIds = {};
  meetingPcmBySource = {};
  meetingSpeakerLabels = new Map();
  meetingSpeakerOrder = [];
  meetingVideoPath = null;
  const videoKind = $('meetingRecord').value;
  $('meetingText').replaceChildren(); $('meetingActions').textContent = 'Noch keine Aktionspunkte erkannt.';
  setMeetingStatus('Audioquellen werden geöffnet …');
  $('meetingStart').disabled = true;
  try {
    let mic = null, system = null;
    meetingStreams = [];
    meetingAudioSources = {};
    let display = null;
    if (source === 'system' || source === 'both') display = system = await navigator.mediaDevices.getDisplayMedia({video:true, audio:true, systemAudio:'include'});
    else if (videoKind === 'screen' || videoKind === 'both') display = await navigator.mediaDevices.getDisplayMedia({video:{frameRate:30}, audio:false});
    if (display) meetingStreams.push(display);
    if (source === 'mic' || source === 'both') mic = await navigator.mediaDevices.getUserMedia({audio:{deviceId:$('micSel').value ? {exact:$('micSel').value} : undefined, echoCancellation:true, noiseSuppression:true}});
    if (mic) meetingStreams.push(mic);
    if (system) meetingAudioSources.system = system;
    if (mic) meetingAudioSources.mic = mic;
    if (source === 'mic' && !mic?.getAudioTracks().length) throw new Error('Kein Mikrofon-Audiosignal verfügbar.');
    if (source === 'system' && !system?.getAudioTracks().length) throw new Error('Systemaudio wurde nicht freigegeben.');
    if (source === 'both' && (!mic?.getAudioTracks().length || !system?.getAudioTracks().length)) {
      throw new Error('Für „Mikrofon und Systemaudio“ müssen beide Quellen freigegeben werden. Aktiviere im Windows-Dialog „Systemaudio freigeben“.');
    }
    if (useNemo) {
      setMeetingStatus('NVIDIA Nemotron wird gestartet …');
      const url = await invoke('nemo_live_start', {diarization:needsDiarization});
      const channels = source === 'both' ? ['mic', 'system'] : [source];
      for (const channel of channels) meetingNemoSockets[channel] = await connectNemo(url, channel);
    }
    meetingAudioContext = new AudioContext();
    await meetingAudioContext.resume();
    if (meetingAudioContext.state !== 'running') throw new Error('Audioverarbeitung konnte nicht gestartet werden.');
    const mute = meetingAudioContext.createGain();
    mute.gain.value = 0;
    const audioEntries = Object.entries(meetingAudioSources).filter(([, stream]) => stream.getAudioTracks().length);
    if (useNemo) {
      for (const [channel, stream] of audioEntries) {
        const processor = meetingAudioContext.createScriptProcessor(4096, 2, 1);
        meetingPcmBySource[channel] = [];
        processor.onaudioprocess = event => {
          if (!meetingRunning || meetingPaused) return;
          const input = event.inputBuffer;
          if (!Object.prototype.hasOwnProperty.call(meetingNemoClockOffsets, channel)) {
            const contextTimeMs = meetingAudioContext.currentTime * 1000;
            const playbackTimeMs = Number.isFinite(event.playbackTime) ? event.playbackTime * 1000 : contextTimeMs;
            const firstSampleWallTime = Date.now() - contextTimeMs + playbackTimeMs - input.duration * 1000;
            meetingNemoClockOffsets[channel] = Math.round(firstSampleWallTime - meetingStartedAt);
          }
          const left = input.getChannelData(0);
          const right = input.numberOfChannels > 1 ? input.getChannelData(1) : left;
          for (let i = 0; i < left.length; i++) meetingPcmBySource[channel].push((left[i] + right[i]) / 2);
        };
        const node = meetingAudioContext.createMediaStreamSource(stream);
        node.connect(processor);
        processor.connect(mute);
        meetingSources.push(node);
        meetingProcessors.push(processor);
      }
    } else {
      const processor = meetingAudioContext.createScriptProcessor(4096, 2, 1);
      processor.onaudioprocess = event => {
        if (!meetingRunning || meetingPaused) return;
        const input = event.inputBuffer;
        const left = input.getChannelData(0);
        const right = input.numberOfChannels > 1 ? input.getChannelData(1) : left;
        for (let i = 0; i < left.length; i++) meetingPcmSamples.push((left[i] + right[i]) / 2);
      };
      for (const [, stream] of audioEntries) {
        const node = meetingAudioContext.createMediaStreamSource(stream);
        node.connect(processor);
        meetingSources.push(node);
      }
      processor.connect(mute);
      meetingProcessors.push(processor);
    }
    mute.connect(meetingAudioContext.destination);
    if (videoKind) await prepareMeetingVideo(videoKind, display, meetingAudioContext);
    meetingStreams.filter(stream => stream.getVideoTracks().length).forEach(stream => {
      stream.getVideoTracks()[0].addEventListener('ended', () => {
        if (meetingRunning) {
          setMeetingStatus('Die Bildschirm- bzw. Kamerafreigabe wurde beendet. Das Meeting wird gestoppt.', true);
          $('meetingStop').click();
        }
      }, {once:true});
    });
    meetingStartedAt = Date.now(); meetingEndedAt = 0;
    setAiTranscript(transcriptAiMeeting, '', 'meeting', `meeting:${meetingStartedAt}`, false);
    if (source === 'mic' || source === 'both') meetingSpeakerLabels.set('mic', 'Ich');
    meetingRunning = true;
    meetingVideo?.recorder.start(1000);
    if (useNemo) {
      const frameSamples = Math.floor(meetingAudioContext.sampleRate * 0.16);
      meetingFlushTimer = setInterval(() => {
        if (meetingPaused) return;
        for (const [channel, socket] of Object.entries(meetingNemoSockets)) {
          if (socket.readyState !== WebSocket.OPEN) continue;
          const samples = meetingPcmBySource[channel];
          while (samples.length >= frameSamples) {
            socket.send(floatSamplesToPcm(samples.splice(0, frameSamples), meetingAudioContext.sampleRate));
            meetingNemoSentAudio[channel] = true;
          }
        }
      }, 40);
    } else {
      meetingFlushTimer = setInterval(async () => {
        if (meetingPaused || meetingPcmSamples.length < meetingAudioContext.sampleRate * 3) return;
        const samples = meetingPcmSamples;
        meetingPcmSamples = [];
        await transcribeMeetingChunk(samples);
      }, 4000);
    }
    $('meetingPause').disabled = false; $('meetingStop').disabled = false;
    setMeetingStatus(useNemo
      ? needsDiarization ? 'Läuft · getrennte Mikrofon-/Systemaudio-Spuren mit Live-Sprechertrennung'
        : source === 'mic' ? 'Läuft · NVIDIA Nemotron transkribiert live · Sprecher: Ich'
          : 'Läuft · NVIDIA Nemotron live · Sprechertrennung ausgeschaltet'
      : `Läuft · ${chunkEngineName()} wird abschnittsweise lokal transkribiert`);
  } catch (e) {
    meetingRunning = false;
    await abortMeetingVideo().catch(error => console.error(error));
    releaseMeetingCapture();
    meetingNemoClosing = true;
    Object.values(meetingNemoSockets).forEach(socket => socket.close());
    meetingNemoSockets = {};
    meetingNemoPartials = {};
    meetingNemoPartialStartedAt = {};
    meetingNemoClosing = false;
    if (useNemo) {
      try { await invoke('nemo_live_stop'); }
      catch (stopError) { console.error('NeMo-Server konnte nach dem Startfehler nicht beendet werden:', stopError); }
    }
    meetingRunning = false;
    $('meetingStart').disabled = false;
    $('meetingPause').disabled = true;
    $('meetingStop').disabled = true;
    setMeetingStatus(meetingErrorMessage(e, source), true);
  }
};
$('meetingPause').onclick = () => {
  if (!meetingRunning || !meetingAudioContext) return;
  meetingPaused = !meetingPaused;
  if (meetingPaused) {
    meetingAudioPauses.push({ from: Date.now() - meetingStartedAt, length: null });
    // Der Rest bis zum Klick fehlt nur im Live-Text, nicht in der Erkennung nach dem Meeting.
    if (meetingPcmSamples.length) meetingFullPcm.push(floatSamplesToPcm(meetingPcmSamples, meetingAudioContext.sampleRate));
    meetingSamples += meetingPcmSamples.length;
    meetingTail = [];
    meetingPcmSamples = [];
    for (const source of Object.keys(meetingPcmBySource)) meetingPcmBySource[source] = [];
  }
  else closeMeetingAudioPause();
  if (!meetingPaused) meetingAudioContext.resume().catch(error => setMeetingStatus('Audio konnte nicht fortgesetzt werden: ' + error, true));
  $('meetingPause').textContent = meetingPaused ? 'Fortsetzen' : 'Pause';
  pauseMeetingVideo(meetingPaused);
  setMeetingStatus(meetingPaused ? 'Pausiert' : ($('meetingEngine').value === 'nemotron-3.5'
    ? ($('meetingSource').value === 'mic' ? 'Läuft · NVIDIA Nemotron live · Sprecher: Ich'
      : $('meetingDiarizationModel').value === 'nemotron-3-diarization' && nemoDiarizationInstalled
        ? 'Läuft · NVIDIA Nemotron live mit Sprechertrennung'
        : 'Läuft · NVIDIA Nemotron live · Sprechertrennung ausgeschaltet')
    : `Läuft · ${chunkEngineName()} wird abschnittsweise lokal transkribiert`));
};
let meetingStopping = null;
function stopMeeting() {
  meetingStopping ||= runMeetingStop().finally(() => { meetingStopping = null; });
  return meetingStopping;
}
$('meetingStop').onclick = () => stopMeeting();
async function runMeetingStop() {
  if (!meetingRunning && !meetingStreams.length) return;
  meetingRunning = false; meetingEndedAt = Date.now();
  $('meetingStart').disabled = true; $('meetingPause').disabled = true; $('meetingStop').disabled = true;
  setMeetingStatus('Meeting wird abgeschlossen …');
  // Das Video endet mit dem Klick; die restliche Erkennung darf länger dauern.
  const videoSaved = finishMeetingVideo().then(file => ({ file }), error => ({ error }));
  clearInterval(meetingFlushTimer);
  meetingFlushTimer = null;
  // Beim Beenden der App bleiben nur Sekunden: schon erkannten Text sofort neben das Video legen.
  if (quitting) {
    const early = await videoSaved;
    if (early.file && meetingText.trim()) {
      meetingVideoPath = early.file.path;
      meetingVideoPauses = Object.keys(meetingNemoClockOffsets).length ? [] : meetingVideo.pauses;
      await storeMeeting().catch(error => console.error(error));
    }
  }
  const pending = meetingPcmSamples;
  meetingPcmSamples = [];
  let stopError = '';
  if (Object.keys(meetingNemoSockets).length) {
    const pendingCommits = [];
    for (const [source, socket] of Object.entries(meetingNemoSockets)) {
      pendingCommits.push(commitMeetingNemo(source, socket).catch(error => {
        stopError = stopError ? `${stopError}; ${error.message}` : error.message;
      }));
    }
    await Promise.all(pendingCommits);
    meetingNemoClosing = true;
    Object.values(meetingNemoSockets).forEach(socket => socket.close());
    meetingNemoSockets = {};
    meetingNemoClosing = false;
    meetingNemoPartials = {};
    meetingNemoPartialStartedAt = {};
    renderMeetingTranscript();
    try { await invoke('nemo_live_stop'); }
    catch (error) { stopError = stopError ? `${stopError}; ${error?.message || String(error)}` : String(error?.message || error); }
  } else {
    if (!meetingPaused && pending.length && meetingAudioContext) {
      const endOffsetMs = Math.max(0, Date.now() - meetingStartedAt);
      const startOffsetMs = Math.max(0, endOffsetMs - pending.length / meetingAudioContext.sampleRate * 1000);
      await transcribeMeetingChunk(pending, {start:startOffsetMs, end:endOffsetMs}, true);
    }
    await meetingQueue;
    restoreMeetingPeriod();
  }
  const video = await videoSaved;
  releaseMeetingCapture();
  renderMeetingTranscript(); // gibt die Fragen frei, auch wenn zuletzt kein neuer Text mehr kam
  let videoNote = '';
  if (video.file) {
    meetingVideoPath = video.file.path;
    // Nemotron zählt nur gesendetes Audio, seine Zeiten enthalten die Pausen nicht.
    meetingVideoPauses = Object.keys(meetingNemoClockOffsets).length ? [] : meetingVideo.pauses;
    videoNote = ' Video gespeichert.';
    if (meetingText.trim()) {
      try { await storeMeeting(); videoNote = ' Video und Transkript gespeichert.'; }
      catch (error) { stopError = `Transkript nicht gespeichert: ${error}`; }
    } else await renderLib();
  } else if (video.error) stopError = `${stopError ? stopError + '; ' : ''}Video nicht gespeichert: ${video.error?.message || video.error}`;
  meetingVideo = null;
  $('meetingStart').disabled = false; $('meetingPause').disabled = true; $('meetingStop').disabled = true;
  $('meetingPause').textContent = 'Pause';
  setMeetingStatus(stopError ? `Meeting beendet, aber nicht alles konnte abgeschlossen werden: ${stopError}` : `Meeting beendet.${videoNote}`, Boolean(stopError));
  // Läuft absichtlich weiter, nachdem das Meeting beendet ist; beim Schließen der App bleibt der Live-Text.
  if (!quitting && !stopError) refineMeetingTranscript(videoNote).catch(error => console.error(error));
}
$('meetingSetupNemo').onclick = () => nemoRuntimeInstalled
  ? installNemoModel($('meetingSetupNemo'), 'nemotron-3.5')
  : installNemo($('meetingSetupNemo'));
$('meetingSetupDiarization').onclick = () => installNemoModel($('meetingSetupDiarization'), 'nemotron-3-diarization');
$('meetingSetupWhisper').onclick = async () => {
  $('meetingSetupWhisper').disabled = true;
  setMeetingStatus('Whisper Small wird heruntergeladen und installiert …');
  try {
    await invoke('whisper_setup');
    await refreshWhisper();
    $('meetingSetupWhisper').hidden = true;
    setMeetingStatus('Whisper Small ist eingerichtet. Du kannst jetzt das Meeting starten.');
  } catch (error) {
    setMeetingStatus(`Whisper-Installation fehlgeschlagen: ${error?.message || String(error)}`, true);
  } finally { $('meetingSetupWhisper').disabled = false; }
};
$('meetingCopy').onclick = async () => { await navigator.clipboard.writeText(meetingText); toast('Meeting-Transkript kopiert'); };
$('meetingText').addEventListener('click', event => {
  const badge = event.target.closest('button[data-speaker-id]');
  if (!badge) return;
  const speakerId = badge.dataset.speakerId;
  $('speakerRenameInput').value = meetingSpeakerLabels.get(speakerId) || badge.textContent;
  $('speakerRenameDialog').dataset.speakerId = speakerId;
  $('speakerRenameDialog').showModal();
  $('speakerRenameInput').focus();
});
$('speakerRenameCancel').onclick = () => $('speakerRenameDialog').close();
$('speakerRenameForm').addEventListener('submit', event => {
  event.preventDefault();
  const speakerId = $('speakerRenameDialog').dataset.speakerId;
  const label = $('speakerRenameInput').value.trim();
  if (!label || !speakerId) return;
  meetingSpeakerLabels.set(speakerId, label);
  for (const segment of meetingSegments) if (segment.speakerId === speakerId) segment.speakerLabel = label;
  $('speakerRenameDialog').close();
  renderMeetingTranscript();
});
async function storeMeeting() {
  let srt = '';
  orderedMeetingSegments().forEach((s, i) => {
    const speaker = s.speakerLabel ? `${s.speakerLabel}: ` : '';
    const at = ms => meetingVideoPath ? videoOffset(ms, meetingVideoPauses) : ms;
    srt += `${i+1}\n${meetingStamp(at(s.startOffsetMs))} --> ${meetingStamp(at(s.endOffsetMs))}\n${speaker}${s.text}\n\n`;
  });
  const startedAt = meetingFilenameStem(meetingStartedAt);
  const saved = await invoke('save_meeting', { title: $('meetingTitle').value, startedAt, txt: meetingText, srt, videoPath: meetingVideoPath, model: meetingTextModel });
  await renderLib();
  return saved;
}
$('meetingSave').onclick = async () => {
  if (!meetingText.trim()) return toast('Noch kein Meeting-Text vorhanden.');
  if (!meetingStartedAt) return toast('Meeting-Startzeit fehlt; der Dateiname konnte nicht erstellt werden.');
  try { await storeMeeting(); toast('Meeting als TXT und SRT gespeichert'); }
  catch (e) { toast('Speichern fehlgeschlagen: ' + e); }
};

(async () => {
  await listDevices();
  loadSettings();
  if (!isSettingsWindow) await invoke('bubble_set', { show: false, aspect: SHAPES[shape] });
  syncMode({persist:!isSettingsWindow, updatePreview:!isSettingsWindow});
  await refreshDir();
  await refreshWhisper();
  await refreshModels();
  renderLib();
  await Promise.all([refreshAiStatus(transcriptAiMain), refreshAiStatus(transcriptAiMeeting)]);
  if (!isSettingsWindow) {
    const st = await invoke('selftest_mode');
    if (st) selftest(st);
  }
})().catch(error => { console.error(error); setStatus('QuickRec konnte nicht vollständig gestartet werden: ' + (error?.message || error), 'err'); });

/* ---------- Selbsttest (nur wenn QR_SELFTEST gesetzt ist) ---------- */
/* ---------- Meeting: genaue Erkennung der ganzen Aufnahme nach dem Ende ---------- */
// Nur ohne Sprechertrennung: Nemotron kennt die Sprecher, die ginge dabei verloren.
let meetingRefining = false;

function closeMeetingAudioPause() {
  const open = meetingAudioPauses.at(-1);
  if (open && open.length === null) open.length = Date.now() - meetingStartedAt - open.from;
}
/** Zeit im Ton (ohne Pausen) → Zeit seit Meeting-Beginn. */
function meetingWallOffset(audioMs) {
  return meetingAudioPauses.reduce((ms, pause) => ms >= pause.from ? ms + (pause.length || 0) : ms, audioMs);
}
function parseSrtCues(srt) {
  const ms = (h, m, s, rest) => ((+h * 60 + +m) * 60 + +s) * 1000 + +rest;
  return [...srt.matchAll(/(\d+):(\d+):(\d+),(\d+) --> (\d+):(\d+):(\d+),(\d+)\r?\n(.+)/g)]
    .map(c => ({ start: ms(c[1], c[2], c[3], c[4]), end: ms(c[5], c[6], c[7], c[8]), text: c[9].trim() }));
}
function joinPcm(parts) {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((at, part) => { all.set(part, at); return at + part.length; }, 0);
  return all;
}
async function refineMeetingTranscript(videoNote) {
  const model = $('normalModel').value, startedAt = meetingStartedAt, videoPath = meetingVideoPath;
  if (!meetingFullPcm.length || $('meetingEngine').value === 'nemotron-3.5' || !whisperReady || !meetingText.trim()) return;
  if (trBusy) return setMeetingStatus(`Meeting beendet.${videoNote} Es läuft gerade eine andere Transkription, deshalb bleibt der Live-Text.`);
  const pcm = joinPcm(meetingFullPcm);
  meetingFullPcm = [];
  meetingRefining = true; trBusy = 'meeting';
  // Ein neues Meeting würde Text und Zeiten überschreiben, die hier noch gebraucht werden.
  $('meetingStart').disabled = true; $('meetingRefineCancel').hidden = false;
  setMeetingStatus(`Meeting beendet.${videoNote} Genaue Transkription läuft … Bis sie fertig ist, siehst du den Live-Text.`);
  try {
    const srt = await invoke('transcribe_meeting', pcm, { headers: { 'x-lang': $('langSel').value, 'x-model': model } });
    const cues = parseSrtCues(srt);
    if (!cues.length) throw new Error('Keine Sprache erkannt.');
    meetingSegments = cues.map(cue => {
      const startOffsetMs = meetingWallOffset(cue.start), endOffsetMs = meetingWallOffset(cue.end);
      return { speakerId:'final', speakerLabel:'', text:cue.text, startOffsetMs, endOffsetMs,
        startTime:startedAt + startOffsetMs, endTime:startedAt + endOffsetMs, final:true };
    });
    meetingTextModel = model;
    renderMeetingTranscript();
    if (videoPath) {
      const saved = await storeMeeting();
      await invoke('meeting_words', pcm, { headers: { 'x-path': encodeURIComponent(saved.path) } });
      await renderLib();
      if (current?.path === saved.path) await showResult(saved);
    }
    setMeetingStatus(`Meeting beendet.${videoNote} Genaues Transkript ${videoPath ? 'gespeichert' : 'fertig'}.`);
  } catch (error) {
    const reason = String(error?.message || error);
    setMeetingStatus(reason === 'abgebrochen'
      ? `Meeting beendet.${videoNote} Abgebrochen, der Live-Text bleibt.`
      : `Meeting beendet.${videoNote} Genaue Transkription fehlgeschlagen, der Live-Text bleibt: ${reason}`, reason !== 'abgebrochen');
  } finally {
    meetingRefining = false; trBusy = null;
    $('meetingStart').disabled = false; $('meetingRefineCancel').hidden = true;
  }
}
$('meetingRefineCancel').onclick = () => invoke('transcribe_cancel');

/* ---------- Live-Vorschau mit überlappenden Abschnitten (Cohere Nano) ---------- */
// Jeder Abschnitt ersetzt alles ab 1 s vor seinem Beginn: So verschwinden falsche Wörter und Punkte an den Grenzen.
async function transcribeOverlapped(samples, pcm, final) {
  const rate = meetingAudioContext.sampleRate;
  const context = meetingTail;
  const sectionStart = meetingSamples / rate * 1000, sectionEnd = sectionStart + samples.length / rate * 1000;
  const contextMs = context.length / rate * 1000;
  meetingSamples += samples.length;
  meetingTail = samples.slice(-Math.round(rate * 2));
  const audio = joinPcm([floatSamplesToPcm(context, rate), pcm]);
  if (audio.byteLength < 32000) return;
  meetingQueue = meetingQueue.then(async () => {
    try {
      setMeetingStatus('Audio wird lokal verarbeitet …');
      const words = JSON.parse(await invoke('transcribe_live_chunk', audio, { headers: { 'x-lang': $('langSel').value, 'x-model': $('meetingEngine').value, 'x-words': '1' } }) || '[]')
        .map(([start, end, word]) => ({ start: start + sectionStart - contextMs, end: end + sectionStart - contextMs, word }));
      if (words.length) replaceMeetingTail(words, contextMs ? sectionStart - 1000 : sectionStart, sectionEnd, final);
      if (meetingRunning) setMeetingStatus(meetingPaused ? 'Pausiert' : `Läuft · ${chunkEngineName()}, abschnittsweise`);
    } catch (error) {
      setMeetingStatus(`Live-Transkription fehlgeschlagen: ${error?.message || String(error)}`, true);
    }
  });
  await meetingQueue;
}
function replaceMeetingTail(words, cut, sectionEnd, final) {
  const later = word => (word.start + word.end) / 2 >= cut;
  const added = words.filter(later), last = added.at(-1);
  // Ein Punkt am Abschnittsende ist meist nur die Schnittkante; der nächste Abschnitt entscheidet.
  meetingPeriodHeld = !final && Boolean(last) && sectionEnd - last.end < 350 && last.word.endsWith('.');
  if (meetingPeriodHeld) last.word = last.word.slice(0, -1);
  meetingLiveWords = [...meetingLiveWords.filter(word => !later(word)), ...added];
  showMeetingLiveWords();
}
function showMeetingLiveWords() {
  const speaker = meetingSpeaker('mixed', {});
  meetingSegments = [];
  for (const { start, end, word } of meetingLiveWords) {
    const startOffsetMs = Math.max(0, meetingWallOffset(start)), endOffsetMs = Math.max(startOffsetMs, meetingWallOffset(end));
    const open = meetingSegments.at(-1);
    if (open && startOffsetMs <= open.endOffsetMs + 800) {
      open.text = joinMeetingText(open.text, word);
      open.endOffsetMs = Math.max(open.endOffsetMs, endOffsetMs);
      open.endTime = meetingStartedAt + open.endOffsetMs;
    } else {
      meetingSegments.push({ speakerId: speaker.id, speakerLabel: speaker.label, text: word, startOffsetMs, endOffsetMs,
        startTime: meetingStartedAt + startOffsetMs, endTime: meetingStartedAt + endOffsetMs, approximate: true });
    }
  }
  renderMeetingTranscript();
}
/** Endet das Meeting ohne letzten Abschnitt, gehört der zurückgehaltene Punkt wieder hin. */
function restoreMeetingPeriod() {
  if (!meetingPeriodHeld || !meetingLiveWords.length) return;
  meetingPeriodHeld = false;
  meetingLiveWords.at(-1).word += '.';
  showMeetingLiveWords();
}
/** Geöffnetes Video abspielen: gesprochenes Wort markiert, Untertitel sichtbar und abschaltbar? */
async function selftestPlayback(sleep) {
  for (let i = 0; i < 50 && !syncData; i++) await sleep(100);
  const p = $('player'), out = { woerter:syncData?.words.flat().length || 0, gemessen:Boolean(syncData?.measured) };
  if (!out.woerter) return out;
  const spoken = () => [...CSS.highlights.get('spoken') || []].map(range => range.toString()).join('');
  const before = $('trText').textContent, wasOn = captionsOn;
  const words = syncData.words.flatMap((times, c) => times.map((t, w) => [...t, syncData.cues[c].text.trim().split(/\s+/)[w]]));
  p.muted = true; p.currentTime = 0;
  await p.play();
  out.proben = [];
  for (let i = 0; i < 8; i++) {
    await sleep(450);
    // Unabhängig von der Markierung nachrechnen, welches Wort jetzt dran ist (ein Bild Toleranz).
    const now = p.currentTime * 1000 + 50, shown = spoken();
    const at = ms => { const word = words.findLast(([start]) => start <= ms); return !word || ms > word[1] + 700 ? '' : word[2]; };
    out.proben.push({ ms:Math.round(now), markiert:shown, erwartet:at(now), ok:[at(now), at(now - 40)].includes(shown) });
  }
  p.pause();
  p.currentTime = words[0][0] / 1000 + 0.05; await sleep(400);
  if (!captionsOn) $('captionsBtn').click();
  await sleep(100);
  out.untertitel = { modus:captionTrack.mode, zeigt:captionTrack.activeCues?.[0]?.text, anzahl:captionTrack.cues.length };
  $('captionsBtn').click(); await sleep(100);
  out.aus = { modus:captionTrack.mode, gemerkt:localStorage.getItem('quickrecCaptions'), knopf:$('captionsBtn').getAttribute('aria-pressed') };
  // Umschalten im Untertitelmenü des Players
  captionTrack.mode = 'showing'; await sleep(100);
  out.menue = captionsOn && $('captionsBtn').getAttribute('aria-pressed') === 'true';
  if (captionsOn !== wasOn) setCaptions(wasOn);
  out.valid = out.gemessen && out.proben.every(x => x.ok) && out.proben.some(x => x.markiert) && $('trText').textContent === before
    && out.untertitel.modus === 'showing' && Boolean(out.untertitel.zeigt) && out.aus.modus !== 'showing' && out.aus.gemerkt === 'off'
    && out.aus.knopf === 'false' && out.menue;
  return out;
}
async function selftest(m) {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const out = { modus: m };
  if (m === 'transcribe' || m.startsWith('dir|')) return selftestExtra(m, out, sleep);
  if (m.startsWith('import|')) {
    const previousUi = localStorage.getItem('quickrec');
    try {
      $('autoTr').checked = false;
      out.dateien = {};
      for (const path of m.split('|').slice(1)) {
        const name = path.split('\\').pop();
        const response = await fetch(convertFileSrc(path));
        await importFile(new File([await response.arrayBuffer()], name));
        if (current?.ext !== 'txt') { out.videos ??= {}; out.videos[name] = await selftestPlayback(sleep); }
        out.dateien[name] = { eintrag: current?.name, ext: current?.ext, status: $('trState').textContent, text: $('trText').textContent, fragenBereit: aiContext(transcriptAiMain).transcript.length > 0 };
      }
      // Dieselbe Datei ohne neue Auswahl mit einem anderen installierten Modell transkribieren
      const otherModel = [...$('trModel').options].find(option => option.value !== $('normalModel').value);
      if (otherModel) {
        const entry = current.path, before = $('trState').textContent;
        $('trModel').value = otherModel.value; $('trModel').dispatchEvent(new Event('change'));
        $('trBtn').click(); await sleep(500);
        while (trBusy) await sleep(300);
        const listed = (await invoke('list')).find(file => file.path === entry);
        out.neuTranskribiert = { modell: otherModel.text, vorher: before, status: $('trState').textContent, inMediathek: listed?.model, text: $('trText').textContent };
        out.neuTranskribiert.valid = out.neuTranskribiert.status !== before && listed?.model && out.neuTranskribiert.status.includes(listed.model) && out.neuTranskribiert.text.length > 10;
      }
      // Video aufnehmen (simulierte Kamera, kein Bildschirm) und anschließend transkribieren
      $('newBtn').click();
      document.querySelector('.mode[data-mode="cam"]').click();
      $('useCd').checked = false; $('useMic').checked = true;
      await sleep(1500);
      await start(); await sleep(9000); stop(); await sleep(3500);
      await transcribeFile(current);
      out.video = { name: current?.name, ext: current?.ext, text: $('trText').textContent, status: $('trState').textContent };
      await showResult(current); await sleep(1500);
      const cue = $('trText').querySelector('.cue:last-of-type'); cue?.click(); await sleep(800);
      out.video.sync = Boolean(cue) && cue.classList.contains('now') && $('player').currentTime > 0;
      out.eintraege = (await invoke('list')).map(file => `${file.name}.${file.ext}`);
      const isVideo = name => /\.(mp4|mov|mkv|webm|m4v)$/.test(name);
      out.eintragsartStimmt = Object.entries(out.dateien).every(([name, d]) => d.ext === (isVideo(name) ? name.split('.').pop() : 'txt'));
      out.valid = out.eintragsartStimmt && Object.values(out.videos || {}).every(v => v.valid) && Object.values(out.dateien).every(d => d.text.length > 10 && d.fragenBereit)
        && (out.neuTranskribiert?.valid ?? true) && out.video.ext !== 'txt' && out.video.text.length > 10 && out.video.sync;
    } catch (error) { out.FEHLER = String(error?.message || error); }
    finally { if (previousUi === null) localStorage.removeItem('quickrec'); else localStorage.setItem('quickrec', previousUi); }
    await invoke('selftest_done', {result:JSON.stringify(out, null, 1)});
    return;
  }
  if (m === 'edit') {
    let previousModel = null;
    try {
      const saved = await invoke('save_meeting', { title:'Planung', startedAt:'20260512_1435_Aufnahme',
        txt:'12:30:01.000  Ich: Wir starten am Montag.\n12:30:05.000  Ich: Das Update geht am Freitag raus.',
        srt:'1\n00:00:00,000 --> 00:00:02,000\nIch: Wir starten am Montag.\n\n2\n00:00:04,000 --> 00:00:06,000\nIch: Das Update geht am Freitag raus.\n\n', videoPath:null });
      await renderLib(); current = saved; await showResult(saved);
      const original = await invoke('read_transcript', { path:saved.path });
      $('trEdit').click(); await sleep(500);
      out.editorOffen = !$('trEditor').hidden && $('trEditor').value === original;
      const edited = original.replace('Montag', 'Dienstag');
      $('trEditor').value = edited; $('trEditor').dispatchEvent(new Event('input'));
      $('newBtn').click(); current = saved; await showResult(saved);
      out.entwurfBleibt = !$('trEditor').hidden && $('trEditor').value === edited;
      $('trSave').click(); await sleep(800);
      out.gespeichert = await invoke('read_transcript', { path:saved.path }) === edited && $('trText').textContent === edited;
      out.kiSiehtNeuenText = aiContext(transcriptAiMain).transcript === edited;
      out.alsBearbeitetErkannt = await invoke('transcript_edited', { path:saved.path });
      // Chat: zwei Fragen mit dem installierten Standardmodell, Verlauf beim Wechsel behalten
      const ai = await invoke('transcript_ai_status');
      previousModel = ai.selected;
      if (ai.model_installed && ai.cpu_runtime_installed) {
        for (const question of ['Wann starten wir?', 'Und wann geht das Update raus?']) await runTranscriptAi(transcriptAiMain, question);
        const bubbles = () => transcriptAiMain.querySelectorAll('.ai-message').length;
        out.blasen = bubbles();
        $('newBtn').click(); out.blasenOhneEintrag = bubbles();
        current = saved; await showResult(saved); out.blasenZurueck = bubbles();
        out.antworten = [...transcriptAiMain.querySelectorAll('.ai-message.assistant .ai-content')].map(e => e.textContent.slice(0, 120));
      }
      const otherAi = ai.models.find(entry => entry.id !== ai.selected);
      await invoke('set_transcript_ai_model', { model:otherAi.id }); await sleep(800);
      out.anderesModell = { installiert:otherAi.installed, auswahl:transcriptAiMain.querySelector('[data-ai-model]').value,
        ladenAngeboten:!transcriptAiMain.querySelector('[data-ai-install]').hidden, fragenAusgeblendet:transcriptAiMain.querySelector('[data-ai-body]').hidden };
      await invoke('set_transcript_ai_model', { model:previousModel }); await sleep(500);
      // Offener Entwurf muss das Schließen des Fensters überleben
      $('trEdit').click(); await sleep(500);
      $('trEditor').value = edited.replace('Freitag', 'Donnerstag'); $('trEditor').dispatchEvent(new Event('input'));
      out.valid = out.editorOffen && out.entwurfBleibt && out.gespeichert && out.kiSiehtNeuenText && out.alsBearbeitetErkannt
        && out.anderesModell.auswahl === otherAi.id
        && out.anderesModell.ladenAngeboten === !out.anderesModell.installiert
        && (out.blasen === undefined || (out.blasen === 4 && out.blasenOhneEintrag === 0 && out.blasenZurueck === 4));
    } catch (error) { out.FEHLER = String(error?.message || error); }
    finally { if (previousModel) await invoke('set_transcript_ai_model', { model:previousModel }); }
    await invoke('selftest_done', { result:JSON.stringify(out, null, 1) });
    return;
  }
  if (m === 'meetingvideo') {
    const realDisplay = navigator.mediaDevices.getDisplayMedia;
    const realQuickrec = localStorage.getItem('quickrec');
    try {
      // Ersatzbild statt Bildschirmaufnahme
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360;
      const paint = canvas.getContext('2d'); let frame = 0;
      setInterval(() => { paint.fillStyle = `hsl(${frame++ % 360} 60% 40%)`; paint.fillRect(0, 0, 640, 360); }, 50);
      navigator.mediaDevices.getDisplayMedia = async () => canvas.captureStream(30);
      $('meetingOpen').click(); await refreshWhisper();
      $('meetingSource').value = 'mic'; $('meetingEngine').value = 'whisper-small';
      const run = async kind => {
        $('meetingRecord').value = kind;
        $('meetingStart').click();
        const deadline = Date.now() + 20000;
        while (!meetingRunning && !$('meetingStatus').classList.contains('error') && Date.now() < deadline) await sleep(200);
        if (!meetingRunning) throw new Error($('meetingStatus').textContent);
        await sleep(9000);
        $('meetingPause').click(); await sleep(3000); $('meetingPause').click();
        await sleep(5000);
        const zwischenstandGesperrt = $('meetingSave').disabled;
        await stopMeeting();
        while (meetingRefining) await sleep(200);
        const files = await invoke('list');
        const entry = files.find(f => f.path === meetingVideoPath);
        return { status:$('meetingStatus').textContent, ext:entry?.ext, transkriptAmVideo:entry?.transcript, eintraege:files.length, zwischenstandGesperrt,
          text:entry ? await invoke('read_transcript', { path:entry.path }) : '' };
      };
      out.bildschirm = await run('screen');
      // Sync: Beitrag anklicken springt im Video, der laufende Beitrag ist in Anzeige und Editor markiert
      const entry = (await invoke('list')).find(f => f.path === meetingVideoPath);
      current = entry; await showResult(entry); await sleep(1500);
      const cues = () => [...$('trText').querySelectorAll('.cue')];
      const last = cues().length - 1;
      cues()[last]?.click(); await sleep(800);
      const marked = $('trText').querySelector('.cue.now');
      out.sync = { beitraege:last + 1, sekunde:$('player').currentTime, markiert:marked === cues()[last],
        textUnveraendert:$('trText').textContent === await invoke('read_transcript', { path:entry.path }) };
      $('trEdit').click(); await sleep(1500);
      out.sync.editorMarkiert = $('trMirror').querySelector('.cue.now')?.textContent === marked?.textContent;
      $('trDiscard').click(); await sleep(800);
      $('meetingOpen').click(); await sleep(500);
      out.kamera = await run('cam');
      // Beides zusammen, dabei Fenster minimiert: das Video muss trotzdem weiterlaufen
      const hidden = sleep(2000).then(() => invoke('set_phase', { phase:'countdown' })).then(() => sleep(8000)).then(() => invoke('set_phase', { phase:'idle' }));
      out.beides = await run('both');
      await hidden;
      navigator.mediaDevices.getDisplayMedia = async () => { throw new DOMException('abgebrochen', 'NotAllowedError'); };
      $('meetingRecord').value = 'screen'; $('meetingStart').click(); await sleep(2000);
      out.abbruch = { laeuft:meetingRunning, video:Boolean(meetingVideo), status:$('meetingStatus').textContent };
      out.nurTranskript = await (async () => {
        $('meetingRecord').value = ''; $('meetingStart').click(); await sleep(11000); await stopMeeting();
        while (meetingRefining) await sleep(200);
        return { videoPfad:meetingVideoPath, eintraege:(await invoke('list')).length };
      })();
      out.valid = out.sync.beitraege > 0 && out.sync.markiert && out.sync.textUnveraendert && out.sync.editorMarkiert
        && [out.bildschirm, out.kamera, out.beides].every(r => r.ext && r.ext !== 'txt' && r.transkriptAmVideo && r.text.length > 10 && r.zwischenstandGesperrt)
        && !out.abbruch.laeuft && !out.abbruch.video && out.nurTranskript.videoPfad === null && out.nurTranskript.eintraege === 3;
      // Laufendes Video offen lassen: Fenster schließen muss es speichern
      navigator.mediaDevices.getDisplayMedia = async () => canvas.captureStream(30);
      $('meetingRecord').value = 'screen'; $('meetingStart').click(); await sleep(24000);
      out.textVorSchliessen = meetingText.trim().length > 0;
      out.laeuftBeimSchliessen = meetingRunning && Boolean(meetingVideo);
    } catch (error) { out.FEHLER = String(error?.message || error); navigator.mediaDevices.getDisplayMedia = realDisplay; }
    if (realQuickrec !== null) localStorage.setItem('quickrec', realQuickrec);
    await invoke('selftest_done', { result:JSON.stringify(out, null, 1) });
    return;
  }
  if (m === 'meetingnemo') {
    $('meetingPanel').classList.add('show');
    $('meetingSource').value = 'mic';
    $('meetingEngine').value = 'nemotron-3.5';
    $('meetingStart').click();
    const deadline = Date.now() + 210000;
    while (Date.now() < deadline && !meetingRunning && !$('meetingStatus').classList.contains('error')) await sleep(500);
    out.started = meetingRunning;
    out.startStatus = $('meetingStatus').textContent;
    if (meetingRunning) {
      await sleep(10000);
      out.liveTranscriptBeforeStop = $('meetingText').textContent;
      out.liveTimestampBeforeStop = /\d\d:\d\d:\d\d\.\d{3}/.test(out.liveTranscriptBeforeStop);
      out.livePartialBeforeStop = Object.values(meetingNemoPartials).some(Boolean);
      await $('meetingStop').onclick();
      out.transcript = meetingText;
      out.transcriptReceived = meetingText.trim().length > 0;
      out.structuredSegmentCount = meetingSegments.length;
      out.firstSegment = meetingSegments[0] ? {
        speakerId:meetingSegments[0].speakerId,
        startOffsetMs:meetingSegments[0].startOffsetMs,
        endOffsetMs:meetingSegments[0].endOffsetMs
      } : null;
      out.stopStatus = $('meetingStatus').textContent;
    }
    await invoke('selftest_done', {result:JSON.stringify(out, null, 1)});
    return;
  }
  if (m === 'meetingipc') {
    try {
      await invoke('transcribe_live_chunk', new Uint8Array(32000), {headers:{'x-lang':'de'}});
      out.ipcReachedCommand = true;
    } catch (error) {
      const message = String(error?.message || error);
      out.ipcReachedCommand = message.includes('Whisper Small ist nicht eingerichtet.')
        || message.includes('Tonsegment fehlt')
        || message.includes('Live-Segment konnte nicht erkannt werden.');
      out.error = message;
    }
    out.rawPcmIpcAccepted = out.ipcReachedCommand;
    await invoke('selftest_done', {result:JSON.stringify(out, null, 1)});
    return;
  }
  if (m === 'meetingblocked') {
    $('meetingPanel').classList.add('show');
    nemoRuntimeInstalled = false;
    $('meetingModel').value = 'nemotron-3.5';
    updateMeetingEngine();
    const selectableNemo = [...$('meetingEngine').options].find(option => option.value === 'nemotron-3.5');
    const selectableDiarization = [...$('meetingDiarizationModel').options].find(option => option.value === 'nemotron-3-diarization');
    out.uninstalledNemoSelectable = Boolean(selectableNemo && !selectableNemo.disabled);
    out.diarizationSelectable = Boolean(selectableDiarization && !selectableDiarization.disabled);
    $('meetingStart').click();
    out.missingNemoRuntimeMessage = $('meetingStatus').textContent;
    out.missingNemoRuntimeVisible = $('meetingStatus').classList.contains('error');
    out.nemoSetupOffered = !$('meetingSetupNemo').hidden;
    nemoRuntimeInstalled = true;
    nemoModelInstalled = true;
    nemoDiarizationInstalled = false;
    $('meetingModel').value = 'nemotron-3.5';
    $('meetingSource').value = 'system';
    $('meetingDiarizationModel').value = 'nemotron-3-diarization';
    updateMeetingEngine();
    $('meetingEngine').value = 'nemotron-3.5';
    nemoDiarizationInstalled = true;
    updateMeetingEngine();
    const installedDiarization = [...$('meetingDiarizationModel').options].find(option => option.value === 'nemotron-3-diarization');
    out.installedDiarizationSelectable = Boolean(installedDiarization && !installedDiarization.disabled);
    nemoDiarizationInstalled = false;
    updateMeetingEngine();
    $('meetingDiarizationModel').value = 'nemotron-3-diarization';
    updateMeetingModelControls();
    $('meetingStart').click();
    out.missingDiarizationMessage = $('meetingStatus').textContent;
    out.diarizationSetupOffered = !$('meetingSetupDiarization').hidden;
    $('meetingSource').value = 'mic';
    $('meetingModel').value = 'whisper-small';
    updateMeetingEngine();
    whisperReady = false; whisperSmallReady = false;
    $('meetingStart').click();
    out.missingModelMessage = $('meetingStatus').textContent;
    out.setupOffered = !$('meetingSetupWhisper').hidden;
    await invoke('selftest_done', {result:JSON.stringify(out, null, 1)});
    return;
  }
  if (m === 'meetingsegments') {
    meetingStartedAt = 1700000000000;
    meetingSegments = [];
    meetingSpeakerLabels = new Map();
    meetingSpeakerOrder = [];
    meetingNemoPartials = {};
    appendMeetingWords('system', [
      {word:'Hello', start:0.123, end:0.3, speaker_id:'speaker_0'},
      {word:'there.', start:0.31, end:0.55, speaker_id:'speaker_0'},
      {word:'Bonjour', start:0.56, end:0.82, speaker_id:'speaker_1'}
    ]);
    const segments = orderedMeetingSegments();
    out.segmentCount = segments.length;
    out.firstSpeaker = segments[0]?.speakerId;
    out.firstLabel = segments[0]?.speakerLabel;
    out.firstStartMs = segments[0]?.startOffsetMs;
    out.secondSpeaker = segments[1]?.speakerId;
    out.millisecondSrt = meetingStamp(1234);
    $('speakerRenameDialog').dataset.speakerId = 'system:speaker_0';
    $('speakerRenameInput').value = 'Anna';
    $('speakerRenameDialog').showModal();
    $('speakerRenameForm').dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
    out.renamedLabel = orderedMeetingSegments()[0]?.speakerLabel;
    out.transcript = meetingText;
    meetingNemoPartials = {};
    meetingNemoPartialStartedAt = {};
    meetingNemoMessage({data:JSON.stringify({type:'conversation.item.input_audio_transcription.delta', delta:'Live words'})}, {_quickrecSource:'mic'});
    out.livePartialHasTimestamp = /~\d\d:\d\d:\d\d\.\d{3}\s+Ich \(live\): Live words/.test($('meetingText').textContent);
    meetingSegments = [];
    meetingSpeakerLabels = new Map();
    meetingSpeakerOrder = [];
    meetingNemoClockOffsets = {mic:800, system:1000};
    appendMeetingWords('mic', [{word:'First', start:0.5, end:0.7}]);
    appendMeetingWords('system', [{word:'Reply', start:0.6, end:0.8, speaker_id:'speaker_0'}]);
    appendMeetingWords('mic', [{word:'Again', start:1.2, end:1.4}]);
    out.crossStreamOrder = orderedMeetingSegments().map(segment => segment.speakerLabel);
    out.crossStreamAligned = out.crossStreamOrder.join('|') === 'Ich|Sprecher 1|Ich';
    out.valid = out.segmentCount === 2 && out.firstSpeaker === 'system:speaker_0'
      && out.firstLabel === 'Sprecher 1' && out.firstStartMs === 123
      && out.secondSpeaker === 'system:speaker_1' && out.millisecondSrt === '00:00:01,234'
      && out.renamedLabel === 'Anna' && out.transcript.includes('Anna: Hello there.')
      && out.livePartialHasTimestamp && out.crossStreamAligned;
    const savedMeeting = await invoke('save_meeting', {
      title:'Demo Meeting', startedAt:meetingFilenameStem(meetingStartedAt), txt:meetingText, srt:'1\n00:00:00,123 --> 00:00:00,550\nAnna: Hello there.\n'
    });
    const duplicateMeeting = await invoke('save_meeting', {
      title:'Demo Meeting', startedAt:meetingFilenameStem(meetingStartedAt), txt:meetingText, srt:''
    });
    const listedMeeting = (await invoke('list')).find(file => file.path === savedMeeting.path);
    current = savedMeeting;
    await renderLib();
    await showResult(savedMeeting);
    out.meetingFilenameHasTimestamp = /^\d{8}_\d{4}_Aufnahme$/.test(savedMeeting.name);
    out.meetingFilenameCollisionHandled = duplicateMeeting.name === `${savedMeeting.name} (2)`;
    out.standaloneMeetingListed = listedMeeting?.ext === 'txt' && listedMeeting.transcript;
    out.savedMeetingCanReopen = $('trText').textContent.includes('Ich: First')
      && $('trBtn').hidden && aiContext(transcriptAiMain).transcript.includes('Ich: First');
    out.transcriptAiActions = transcriptAiMain.querySelectorAll('[data-ai-action]').length === 4
      && transcriptAiMeeting.querySelectorAll('[data-ai-action]').length === 4;
    out.valid = out.valid && out.meetingFilenameHasTimestamp && out.meetingFilenameCollisionHandled
      && out.standaloneMeetingListed && out.savedMeetingCanReopen && out.transcriptAiActions;
    await invoke('selftest_done', {result:JSON.stringify(out, null, 1)});
    return;
  }
  if (m === 'settingswindow') {
    await $('settingsToggle').onclick();
    out.gearOpened = true;
    await invoke('close_settings');
    const summary = $('settingsDisclosure').querySelector('summary');
    await summary.onclick({preventDefault(){}});
    out.settingsButtonOpened = true;
    await invoke('close_settings');
    out.closed = true;
    await invoke('selftest_done', {result:JSON.stringify(out, null, 1)});
    return;
  }
  if (m === 'docs') return docsScreens(out, sleep);
  try {
    document.querySelector(`.mode[data-mode="${m === 'recclose' ? 'screencam' : m}"]`).click();
    $('useCd').checked = true;
    await sleep(2500);
    out.vorStart = await invoke('selftest_window_state');
    start();
    await sleep(5500);
    out.waehrend = await invoke('selftest_window_state');
    out.recorder = recorder?.state;
    await invoke('selftest_move_bubble', { dx: 300, dy: -200 });
    await sleep(300);
    out.nachVerschieben = (await invoke('selftest_window_state')).bubble?.pos;
    await emitTo('main', 'cmd', 'pause'); await sleep(1000); out.pausiert = recorder?.state;
    await emitTo('main', 'cmd', 'pause'); await sleep(2500);
    await emitTo('main', 'cmd', 'stop'); await sleep(3500);
    out.nachStopp = await invoke('selftest_window_state');
    const files = await invoke('list');
    const f = files[0];
    if (!f) out.datei = 'KEINE DATEI';
    else {
      const v = document.createElement('video'); v.muted = true; v.src = convertFileSrc(f.path);
      await new Promise(r => { v.onloadedmetadata = r; v.onerror = r; setTimeout(r, 5000); });
      let peak;
      try { const buf = await new AudioContext().decodeAudioData(await (await fetch(convertFileSrc(f.path))).arrayBuffer()); peak = buf.getChannelData(0).reduce((a, x) => Math.max(a, Math.abs(x)), 0).toFixed(3); }
      catch (e) { peak = 'keine Tonspur (' + e.name + ')'; }
      out.datei = { name: f.name, ext: f.ext, kb: Math.round(f.size / 1024), dauer: v.duration, aufl: v.videoWidth + 'x' + v.videoHeight, tonPegel: peak, fehler: v.error?.message || null };
      out.anzeige = { player: $('player').style.display, result: $('result').className, bibliothek: document.querySelectorAll('.item').length };
    }
    out.status = $('status').textContent;
    out.formen = {};
    for (const s of ['wide', 'rect', 'rounded', 'circle']) {
      setShape(s); await sleep(600);
      out.formen[s] = (await invoke('selftest_window_state')).bubble.groesse;
    }
    if (m === 'recclose') { // Aufnahme läuft, während das Fenster geschlossen wird
      start(); await sleep(5000); out.laeuftVorSchliessen = recorder?.state;
    }
  } catch (e) { out.FEHLER = String(e?.message || e); }
  await invoke('selftest_done', { result: JSON.stringify(out, null, 1) });
}

/* ---------- Neue Version: melden, erst auf Klick installieren ---------- */
const updateEnabled = () => localStorage.getItem('quickrecUpdateCheck') !== 'off';
let updateInfo = null, updateRunning = false;

// Ein Update beendet die App. Das darf nichts Laufendes und nichts Ungespeichertes treffen.
async function updateBlocker() {
  if (recorder || finishing) return 'eine Aufnahme läuft';
  if (trBusy) return 'eine Transkription läuft';
  if (meetingRunning || meetingRefining || meetingVideo) return 'ein Meeting läuft';
  if (meetingText.trim()) return 'ein Meeting-Transkript ist noch offen';
  const downloads = await invoke('link_downloads');
  if (downloads.some(item => ['preparing', 'waiting', 'running', 'finishing'].includes(item.state))) return 'ein Download läuft';
  return '';
}
function showUpdate(text, action) {
  $('updateText').textContent = text;
  $('updateInstall').hidden = !action;
  $('updateBar').hidden = false;
}
async function installUpdate() {
  if (updateRunning) return;
  updateRunning = true;
  $('updateInstall').disabled = $('updateLater').disabled = true;
  try {
    let blocker = await updateBlocker();
    if (blocker) throw `Gerade nicht möglich: ${blocker}.`;
    showUpdate(`QuickRec ${updateInfo.version} wird geladen …`, true);
    const version = await invoke('update_download');
    // Während des Downloads blieb die App bedienbar.
    blocker = await updateBlocker();
    if (blocker) throw `Geladen, aber gerade nicht installierbar: ${blocker}.`;
    await saveDrafts();
    showUpdate('QuickRec wird aktualisiert und neu gestartet …', true);
    await invoke('update_install', { version });
  } catch (error) {
    showUpdate(String(error?.message || error), true);
    $('updateInstall').disabled = $('updateLater').disabled = false;
    updateRunning = false;
  }
}
$('updateInstall').onclick = installUpdate;
$('updateLater').onclick = () => { $('updateBar').hidden = true; };
$('updateCheck').checked = updateEnabled();
$('updateCheck').onchange = () => localStorage.setItem('quickrecUpdateCheck', $('updateCheck').checked ? 'on' : 'off');

if (!isSettingsWindow) {
  listen('update-progress', ({ payload }) => { if (updateRunning) $('updateText').textContent = `QuickRec ${updateInfo.version} wird geladen … ${payload} %`; });
  // Ohne Netz bleibt die Suche still; QuickRec arbeitet vollständig offline.
  if (updateEnabled()) invoke('update_check').then(info => {
    if (!info) return;
    updateInfo = info;
    showUpdate(info.installable ? `QuickRec ${info.version} ist verfügbar.`
      : `QuickRec ${info.version} ist verfügbar. Lade das Setup von der GitHub-Release-Seite.`, info.installable);
  }).catch(error => console.error('Suche nach neuen Versionen:', error));
}
// Doku-Modus: erzeugt Demo-Aufnahmen und stellt Fenster für Screenshots (tools/screenshots.ps1) hin
async function docsScreens(out, sleep) {
  const previousUi = localStorage.getItem('quickrec');
  const step = (name) => invoke('selftest_step', { name });
  const M = { x: 40, y: 12, w: 1280, h: 940 };
  try {
    await invoke('selftest_set_bounds', { label: 'main', ...M });
    $('useCd').checked = false; $('useMic').checked = true; $('langSel').value = 'de'; $('autoTr').checked = false;
    document.querySelector('.mode[data-mode="cam"]').click(); await sleep(1500);
    // Demo-Aufnahmen (Testbild-Kamera + gesprochener Satz)
    const rec = async (sec, name) => { start(); await sleep(sec * 1000); stop(); await sleep(2500); return invoke('rename', { path: current.path, name }); };
    await rec(5, 'Wochen-Update fürs Team');
    await rec(6, 'Bug-Report Login-Seite');
    const demo = await rec(15, 'Produkt-Demo QuickRec');
    current = demo; await transcribeFile(demo);
    const entry = current = (await invoke('list')).find(file => file.path === demo.path); // mit Modellangabe
    await invoke('selftest_set_bounds', { label: 'main', ...M });
    document.querySelector('.mode[data-mode="screencam"]').click(); setShape('circle'); await sleep(1000);
    bubbleWanted = false; await invoke('bubble_set', { show: false });
    await renderLib(); $('newBtn').click(); setView('studio'); window.scrollTo(0, 0);
    await sleep(800); await step('main-window');
    current = entry; await showResult(entry); window.scrollTo(0, 0); $('player').currentTime = 2;
    await sleep(1200); await step('result');
    // Echte lokale Antwort zeigen, sofern das gewählte Modell installiert ist
    if (aiContext(transcriptAiMain).installed) {
      transcriptAiMain.querySelector('[data-ai-action="summary"]').click();
      const started = Date.now(); await sleep(500);
      while (aiContext(transcriptAiMain).busy && Date.now() - started < 180000) await sleep(300);
      out.answer = transcriptAiMain.querySelector('.ai-message.assistant')?.textContent;
    }
    $('trPanel').scrollIntoView(); await sleep(500); await step('analysis'); window.scrollTo(0, 0);
    setView('library'); $('newBtn').click(); setView('library'); await sleep(1000); await step('library');
    setView('studio'); current = entry; await showResult(entry);
    await invoke('open_settings');
    await invoke('selftest_set_bounds',{label:'settings',x:200,y:40,w:960,h:800});
    for (const category of ['models']) {
      await emitTo('settings','settings:section',category); await sleep(500); await step('settings-' + category);
    }
    await invoke('selftest_set_bounds', { label:'main', ...M });

    $('meetingModel').value = 'whisper-small';
    updateMeetingEngine();
    $('meetingPanel').classList.add('show');
    await sleep(700); await step('meeting');
    $('meetingPanel').classList.remove('show');
    // Formen der Kamera-Blase – über dem App-Fenster (kein privater Desktop im Bild)
    bubbleWanted = true; await updateBubble(true);
    for (const s of ['circle', 'rounded', 'rect', 'wide']) {
      setShape(s); await sleep(500);
      await invoke('selftest_set_bounds', { label: 'bubble', x: M.x + 760, y: M.y + 120 });
      await sleep(900); await step('bubble-' + s);
    }
    setShape('circle'); await sleep(400);
    // Während der Aufnahme: Blase + Steuerleiste über dem App-Fenster
    document.querySelector('.mode[data-mode="cam"]').click(); await sleep(800);
    start(); await sleep(2500);
    await invoke('selftest_set_bounds', { label: 'main', ...M });
    await invoke('selftest_set_bounds', { label: 'bubble', x: M.x + M.w - 300, y: M.y + M.h - 330 });
    await invoke('selftest_set_bounds', { label: 'bar', x: M.x + M.w / 2 - 250, y: M.y + M.h - 110 });
    await sleep(1500); await step('toolbar'); await step('recording');
    cancel(); await sleep(2000);
    out.ok = true;
  } catch (e) { out.FEHLER = String(e?.message || e); }
  finally { if(previousUi===null)localStorage.removeItem('quickrec');else localStorage.setItem('quickrec',previousUi); }
  await invoke('selftest_done', { result: JSON.stringify(out, null, 1) });
}

// Speicherort wechseln + Transkript (echte Sprache über simuliertes Mikrofon)
async function selftestExtra(m, out, sleep) {
  let orig = null;
  try {
    document.querySelector('.mode[data-mode="cam"]').click();
    $('useCd').checked = false; $('useMic').checked = true; $('autoTr').checked = true; $('langSel').value = 'de';
    await sleep(1500);
    if (m.startsWith('dir|')) {
      orig = await invoke('get_dir');
      out.vorher = orig.path;
      out.nachher = (await invoke('set_dir', { path: m.slice(4) })).path;
      out.anzeige = $('dirPath').textContent = (await refreshDir()).path;
      out.standardKnopfSichtbar = $('dirReset').style.display !== 'none';
      $('autoTr').checked = false;
      start(); await sleep(4000); stop(); await sleep(3000);
      const l = await invoke('list');
      out.dateiImNeuenOrdner = l[0]?.path || 'KEINE';
    } else {
      if (!whisperReady) {
        const t = Date.now();
        await invoke('whisper_setup'); await refreshWhisper();
        out.einrichtungSekunden = Math.round((Date.now() - t) / 1000);
      }
      out.whisperBereit = whisperReady;
      start(); await sleep(13000); stop();
      await sleep(2000);
      const t = Date.now();
      while ((trBusy || $('trProg').hidden === false) && Date.now() - t < 240000) await sleep(500);
      out.transkriptSekunden = Math.round((Date.now() - t) / 1000);
      out.transkript = $('trText').textContent;
      out.panelStatus = $('trState').textContent;
      const l = await invoke('list');
      out.dateiMitBadge = l[0]?.transcript;
      out.bibliothekBadge = !!document.querySelector('.item .badge');
    }
  } catch (e) { out.FEHLER = String(e?.message || e); }
  if (orig) { await invoke('set_dir', { path: orig.is_default ? null : orig.path }); out.zurueckgesetzt = (await invoke('get_dir')).path; }
  await invoke('selftest_done', { result: JSON.stringify(out, null, 1) });
}
