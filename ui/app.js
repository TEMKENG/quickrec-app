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
  panel.querySelector('[data-ai-messages]').setAttribute('aria-live', context.busy ? 'off' : 'polite');
  panel.querySelector('[data-ai-install]').hidden = context.installed;
}
async function refreshAiStatus(panel) {
  try {
    const status = await invoke('transcript_ai_status');
    const context = aiContext(panel);
    context.installed = status.model_installed && status.cpu_runtime_installed;
    panel.querySelector('[data-ai-progress]').hidden = context.installed;
    const message = context.installed
      ? 'Modell und CPU-Fallback sind lokal bereit. NVIDIA-CUDA wird bei vorhandener NVIDIA-GPU automatisch genutzt.'
      : `Lokales Modell benötigt ca. ${Math.round(status.model_size / 1e6)} MB; CPU-Fallback und optionale NVIDIA-Runtime werden automatisch eingerichtet.`;
    panel.querySelector('[data-ai-status]').textContent = message;
    syncAiPanel(panel);
  } catch (error) {
    panel.querySelector('[data-ai-status]').textContent = `Status der lokalen KI konnte nicht gelesen werden: ${error?.message || String(error)}`;
  }
}
function setAiTranscript(panel, transcript, source, path = '', ready = true) {
  const context = aiContext(panel);
  if (context.source !== source || context.path !== path) {
    context.history = [];
    panel.querySelector('[data-ai-messages]').replaceChildren();
    context.source = source;
    context.path = path;
  }
  context.transcript = transcript || '';
  context.ready = ready;
  syncAiPanel(panel);
}
function appendAiMessage(panel, role, content = '') {
  const message = document.createElement('div');
  message.className = `ai-message ${role}`;
  message.textContent = content;
  panel.querySelector('[data-ai-messages]').appendChild(message);
  return message;
}
async function runTranscriptAi(panel, question, cleanup = false) {
  const context = aiContext(panel);
  if (!context.installed) {
    panel.querySelector('[data-ai-status]').textContent = 'Lade zuerst das lokale Mini-Modell herunter.';
    return;
  }
  if (!context.transcript.trim() || context.busy) return;
  context.busy = true;
  panel.setAttribute('aria-busy','true');
  panel.querySelector('[data-ai-status]').textContent = cleanup ? 'Separate bereinigte Fassung wird erzeugt …' : 'Antwort wird lokal erzeugt …';
  syncAiPanel(panel);
  const requestId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  if (!cleanup) appendAiMessage(panel, 'user', question);
  const answer = appendAiMessage(panel, 'assistant', '');
  answer.classList.add('streaming');
  const output = document.createElement('span');
  output.className = 'ai-content';
  answer.appendChild(output);
  const copy = document.createElement('button');
  copy.className = 'btn small ai-copy';
  copy.textContent = '📋 Antwort kopieren';
  copy.hidden = true;
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(output.textContent); toast('KI-Antwort kopiert ✓'); }
    catch (error) { toast(`Kopieren fehlgeschlagen: ${error?.message || String(error)}`); }
  };
  transcriptAiRequests.set(requestId, { answer:output, content:'' });
  try {
    if (cleanup) {
      await invoke('cleanup_transcript', { requestId, transcript:context.transcript });
    } else {
      await invoke('ask_transcript_ai', { requestId, transcript:context.transcript, question, history:context.history });
    }
    const request = transcriptAiRequests.get(requestId);
    const response = request?.content.trim() || '';
    output.textContent = response || 'Die lokale KI hat keine Antwort zurückgegeben.';
    answer.appendChild(copy);
    copy.hidden = !response;
    if (!cleanup && response) context.history.push({ role:'user', content:question }, { role:'assistant', content:response });
    if (cleanup && response) answer.dataset.cleanedTranscript = response;
    panel.querySelector('[data-ai-messages]').scrollTop = panel.querySelector('[data-ai-messages]').scrollHeight;
  } catch (error) {
    answer.textContent = `Fehler: ${error?.message || String(error)}`;
    panel.querySelector('[data-ai-status]').textContent = 'Die lokale KI-Anfrage ist fehlgeschlagen.';
  } finally {
    transcriptAiRequests.delete(requestId);
    context.busy = false;
    panel.setAttribute('aria-busy','false');
    answer.classList.remove('streaming');
    if (!answer.textContent.startsWith('Fehler:')) panel.querySelector('[data-ai-status]').textContent = 'Fertig · Lokal erzeugt. Bitte prüfe wichtige Aussagen am Original.';
    syncAiPanel(panel);
  }
}
document.addEventListener('click', async event => {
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
      toast('Lokale Transkript-KI ist bereit ✓');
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
    await runTranscriptAi(panel, actions[action] || '', action === 'cleanup');
    return;
  }
  const input = panel.querySelector('[data-ai-question]');
  const question = input.value.trim();
  if (!question) return;
  input.value = '';
  await runTranscriptAi(panel, question);
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !event.ctrlKey || !event.target.matches('[data-ai-question]')) return;
  event.preventDefault();
  event.target.closest('.ai-panel').querySelector('[data-ai-ask]').click();
});
listen('transcript-ai-token', ({ payload }) => {
  const request = transcriptAiRequests.get(payload.request_id);
  if (!request) return;
  request.content += payload.token;
  request.answer.textContent = request.content;
});
listen('transcript-ai-progress', ({ payload }) => {
  const kind = payload.kind === 'model' ? 'Modell' : payload.kind === 'runtime-cuda' ? 'NVIDIA-Runtime' : 'CPU-Runtime';
  const percent = payload.total ? Math.min(100, Math.round(payload.done / payload.total * 100)) : 0;
  for (const panel of [transcriptAiMain, transcriptAiMeeting]) {
    panel.querySelector('[data-ai-progress]').hidden = false;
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
function modelsForScope() {
  return modelCatalogCache.filter(model => modelScope === 'normal'
    ? model.id.startsWith('whisper-')
    : ['whisper-small', 'nemotron-3.5', 'nemotron-3-diarization'].includes(model.id));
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
  const installedWhisper = model.id.startsWith('whisper-') && model.status.startsWith('installiert');
  const selected = modelScope === 'normal' ? model.selected_normal : model.selected_meeting;
  if (model.id === 'nemotron-3-diarization') {
    if (!nemoRuntimeInstalled) addButton('NeMo-Speech.cpp installieren', {'nemo-install':''});
    else if (!nemoDiarizationInstalled) addButton('Diarisierungsmodell installieren', {'nemo-model':model.id});
    else addButton('Für ein Meeting auswählen', {'use-diarization':''});
  } else if (model.id === 'nemotron-3.5') {
    if (!nemoRuntimeInstalled) addButton('NeMo-Speech.cpp installieren', {'nemo-install':''});
    else if (!nemoModelInstalled) addButton('Nemotron-ASR installieren', {'nemo-model':model.id});
    else addButton(selected ? 'Ausgewählt ✓' : 'Als Meeting-Modell wählen', {model:model.id, use:'meeting'}, selected);
  } else if (!installedWhisper) {
    addButton('Modell installieren', {'whisper-install':model.id});
  } else {
    addButton(selected ? 'Ausgewählt ✓' : 'Als Standard wählen', {model:model.id, use:modelScope}, selected);
  }
  details.append(title, status, description, facts, metadata, actions);
  root.appendChild(details);
}
async function refreshModels() {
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
    modelCatalogCache = catalog;
    const normal = $('normalModel'), meeting = $('meetingModel');
    normal.innerHTML = ''; meeting.innerHTML = '';
    for (const m of catalog) {
      if (m.provider.includes('NeMo-Speech.cpp')) {
        m.status = meetingModelStatus(m);
      }
      if (m.id.startsWith('whisper-')) {
        const installed = m.status.startsWith('installiert');
        normal.add(new Option(`${m.name} · ${installed ? 'installiert' : 'Download erforderlich'}`, m.id));
      }
    }
    meeting.add(new Option('Whisper Small · abschnittsweise Live', 'whisper-small'));
    meeting.add(new Option('NVIDIA Nemotron · Live-Streaming', 'nemotron-3.5'));
    const settings = await invoke('get_asr_settings');
    const savedNormal = settings.default_transcription_model || 'whisper-small';
    const savedMeeting = settings.default_meeting_model || 'whisper-small';
    normal.value = [...normal.options].some(o => o.value === savedNormal) ? savedNormal : 'whisper-small';
    meeting.value = [...meeting.options].some(o => o.value === savedMeeting) ? savedMeeting : 'whisper-small';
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
      : 'Whisper Small transkribiert abschnittsweise.';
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
$('normalModel').onchange = async () => { await saveAsrSettings(); await refreshModels(); toast('Modell für normale Aufnahmen gewählt ✓'); };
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
    toast('Nemotron-Sprechertrennung für Meetings ausgewählt ✓');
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
  toast('Modell-Auswahl gespeichert ✓');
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
    toast('NeMo-Speech.cpp installiert ✓');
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
    toast(model === 'nemotron-3-diarization' ? 'Sprechererkennung installiert ✓' : 'NVIDIA Nemotron installiert ✓');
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
    toast('Whisper-Modell installiert ✓');
    await refreshModels();
  } catch (error) {
    setStatus(`Whisper-Modell konnte nicht installiert werden: ${error?.message || String(error)}`, 'err');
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

/* ---------- Aufnahme ---------- */
const getCam = () => navigator.mediaDevices.getUserMedia({ video: { deviceId: $('camSel').value ? { exact: $('camSel').value } : undefined, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
const getMic = () => navigator.mediaDevices.getUserMedia({ audio: { deviceId: $('micSel').value ? { exact: $('micSel').value } : undefined, echoCancellation: true, noiseSuppression: true } });

async function start() {
  if (busy || recorder) return;
  if (meetingRunning) return toast('Beende zuerst das laufende Meeting.');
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
    toast('Gespeichert ✓');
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
  try { await invoke('set_dir', { path: sel }); await refreshDir(); $('newBtn').click(); renderLib(); toast('Neuer Speicherort ✓ – neue Aufnahmen landen dort.'); }
  catch (e) { setStatus(String(e), 'err'); }
};
$('dirReset').onclick = async () => { await invoke('set_dir', { path: null }); await refreshDir(); $('newBtn').click(); renderLib(); toast('Speicherort: Videos\\QuickRec'); };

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
    ? `✓ ${selectedModel} bereit – Transkription läuft offline auf deinem PC.`
    : !selected.cli_installed
      ? 'whisper.cpp und das gewählte Sprachmodell werden einmalig heruntergeladen.'
      : `Das gewählte Modell ${selectedModel} ist noch nicht installiert. Lade es einmalig über „Whisper-Modell installieren“ herunter.`;
  $('setupBtn').textContent = selectedModel === 'whisper-small'
    ? '⬇ Transkription einrichten (whisper.cpp + Whisper Small)'
    : `⬇ ${selectedModel} installieren`;
  $('setupBtn').hidden = whisperReady;
}
$('setupBtn').onclick = async () => {
  $('setupBtn').disabled = true; $('setupProg').hidden = false;
  try {
    const model = $('normalModel').value || 'whisper-small';
    if (model === 'whisper-small') await invoke('whisper_setup');
    else await invoke('whisper_model_install', {model});
    toast('Transkription eingerichtet ✓');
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
  if (!current || p.path !== current.path) return;
  $('trState').textContent = p.phase === 'audio' ? 'Ton wird gelesen …' : p.phase === 'text' ? `Sprache wird erkannt … ${p.pct}%` : 'Fertig';
  $('trBar').style.width = (p.phase === 'audio' ? 3 : p.pct) + '%';
});

function trUi(state, text) {
  // state: none | busy | done | error | other
  $('trPanel').hidden = false;
  $('trBtn').hidden = state === 'busy' || state === 'other';
  $('trBtn').textContent = state === 'done' ? '↻ Neu erstellen' : 'Transkript erstellen';
  $('trCopy').hidden = $('trOpen').hidden = state !== 'done';
  $('trCancel').hidden = state !== 'busy';
  $('trProg').hidden = state !== 'busy';
  if (state === 'busy') $('trBar').style.width = '0%';
  $('trText').textContent = state === 'done' ? text : '';
  $('trState').textContent = {
    none: whisperReady ? 'Noch kein Transkript.' : 'Einrichtung unter Einstellungen → Transkription.',
    busy: 'Wird vorbereitet …', done: '', error: text, other: 'Eine andere Aufnahme wird gerade transkribiert …',
  }[state];
}

// Ton der Aufnahme lesen und direkt auf 16 kHz Mono umrechnen (das braucht Whisper) → 16-Bit-PCM
async function decodePcm16k(path) {
  if (current?.path === path) { $('trState').textContent = 'Ton wird gelesen …'; $('trBar').style.width = '3%'; }
  const data = await (await fetch(convertFileSrc(path))).arrayBuffer();
  const ctx = new OfflineAudioContext(1, 16000, 16000);
  let buf;
  try { buf = await ctx.decodeAudioData(data); }
  catch { throw 'Die Aufnahme hat keine lesbare Tonspur.'; }
  const n = buf.length, ch = buf.numberOfChannels, out = new Int16Array(n);
  const chans = Array.from({ length: ch }, (_, i) => buf.getChannelData(i));
  for (let i = 0; i < n; i++) {
    let s = 0; for (let c = 0; c < ch; c++) s += chans[c][i];
    s = Math.max(-1, Math.min(1, s / ch));
    out[i] = s * 32767;
  }
  return new Uint8Array(out.buffer);
}

async function transcribeFile(f) {
  if (f.ext?.toLowerCase() === 'txt') return;
  if (!whisperReady) {
    trUi('error', `Das ausgewählte Modell ${$('normalModel').value} ist noch nicht installiert. Öffne Einstellungen → KI-Modelle und installiere es zuerst.`);
    return;
  }
  if (trBusy) return;
  trBusy = f.path;
  if (current?.path === f.path) trUi('busy');
  try {
    const pcm = await decodePcm16k(f.path);
    const text = await invoke('transcribe', pcm, { headers: { 'x-path': encodeURIComponent(f.path), 'x-lang': $('langSel').value, 'x-model': $('normalModel').value } });
    if (current?.path === f.path) {
      trUi('done', text || '(Keine Sprache erkannt)');
      setAiTranscript(transcriptAiMain, text || '', 'recording', f.path);
    }
    toast('Transkript fertig ✓');
  } catch (e) {
    if (current?.path === f.path) trUi(String(e) === 'abgebrochen' ? 'none' : 'error', 'Fehler: ' + e);
  }
  trBusy = null;
  renderLib();
}
$('trBtn').onclick = () => current && transcribeFile(current);
$('trCancel').onclick = () => invoke('transcribe_cancel');
$('trCopy').onclick = async () => { await navigator.clipboard.writeText($('trText').textContent); toast('Transkript kopiert ✓'); };
$('trOpen').onclick = () => current && invoke('open_transcript', { path: current.path });

/* ---------- Beenden: laufende Aufnahme erst speichern, dann App inkl. Kamera-Blase schließen ---------- */
let quitting = false;
let finishing = false;
async function quitApp() {
  if (quitting) return;
  quitting = true;
  try { await invoke('transcribe_cancel'); } catch {}
  // An inactive recorder can still have a queued stop event; never exit before its save handler.
  if (recorder) { if (recorder.state !== 'inactive') recorder.stop(); return; }
  if (finishing) return; // finish() owns shutdown while queued chunks are being saved
  try { await invoke('bubble_set', { show: false }); } catch {}
  invoke('quit');
}

async function showResult(f) {
  document.body.classList.add('has-result');
  const isTranscriptOnly = f.ext?.toLowerCase() === 'txt';
  const p = $('player');
  if (isTranscriptOnly) {
    p.pause(); p.removeAttribute('src'); p.load(); p.style.display = 'none';
    $('emptyMsg').textContent = 'Gespeichertes Meeting-Transkript · lokale KI-Auswertung verfügbar';
    $('emptyMsg').style.display = '';
  } else {
    p.src = convertFileSrc(f.path); p.style.display = ''; $('emptyMsg').style.display = 'none';
  }
  $('nameInput').value = f.name; $('result').classList.add('show');
  if (trBusy) {
    trUi(trBusy === f.path ? 'busy' : 'other');
    $('trBtn').hidden = isTranscriptOnly;
    setAiTranscript(transcriptAiMain, '', 'recording', f.path, false);
    return;
  }
  const text = await invoke('read_transcript', { path: f.path });
  trUi(text != null ? 'done' : 'none', text);
  $('trBtn').hidden = isTranscriptOnly;
  setAiTranscript(transcriptAiMain, text || '', 'recording', f.path);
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
    type.textContent = transcriptOnly ? 'MEETING / TXT' : f.ext.toUpperCase(); preview.appendChild(type);
    el.appendChild(preview);
    const meta = document.createElement('div'); meta.className = 'meta';
    const title = document.createElement('b'); title.textContent = f.name; title.title = f.name;
    const small = document.createElement('small');
    small.textContent = `${new Date(f.mtime).toLocaleString('de-DE', {dateStyle:'short',timeStyle:'short'})} · ${fmtSize(f.size)}`;
    if (f.transcript) {
      const badge = document.createElement('span'); badge.className = 'badge'; badge.textContent = 'Transkript'; small.appendChild(badge);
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
        await invoke('trash_file',{path:f.path}); await renderLib(); toast('In den Papierkorb verschoben.');
      } catch(error) { toast(`Löschen fehlgeschlagen: ${error}`); }
    };
    lib.appendChild(el);
  }
}
function confirmTrash(name) {
  const dialog = $('confirmDialog');
  $('confirmMessage').textContent = `„${name}“ entfernen?`;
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
  try { current = await invoke('rename', { path: current.path, name: $('nameInput').value }); toast('Umbenannt ✓'); }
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

/* ---------- Meeting-Modus: getrennte Audiostreams und strukturierte Live-Transkription ---------- */
let meetingStreams = [], meetingAudioSources = {}, meetingAudioContext = null, meetingProcessors = [], meetingSources = [];
let meetingFlushTimer = null, meetingQueue = Promise.resolve(), meetingPcmSamples = [], meetingPcmBySource = {};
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
    return 'Aufnahme wurde nicht freigegeben. Bitte erlaube den Mikrofonzugriff bzw. bestätige die Windows-Audiofreigabe.';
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
  const colors = ['#b2a7ff','#63d7e8','#ffbd69','#7bed9f','#ff7b86','#ffd080','#80aaff','#cf88ff'];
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
    meetingSpeakerLabels.set('mixed', 'Sprecher (nicht erkannt)');
    return { id:'mixed', label:'Sprecher (nicht erkannt)' };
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
    if (previous && previous.speakerId === segment.speakerId && segment.startOffsetMs <= previous.endOffsetMs + 800) {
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
  meetingText = segments.map(segment => `${segment.approximate ? '~' : ''}${meetingClock(segment.startTime)}  ${segment.speakerLabel}: ${segment.text}`).join('\n');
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
    head.append(time, badge);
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
async function transcribeMeetingChunk(samples, fallbackRange = null) {
  const pcm = floatSamplesToPcm(samples, meetingAudioContext.sampleRate);
  if (pcm.byteLength < 32000) return;
  const endOffsetMs = fallbackRange?.end ?? Math.max(0, Date.now() - meetingStartedAt);
  const startOffsetMs = fallbackRange?.start ?? Math.max(0, endOffsetMs - samples.length / meetingAudioContext.sampleRate * 1000);
  meetingQueue = meetingQueue.then(async () => {
    try {
      setMeetingStatus('Audio wird lokal verarbeitet …');
      const text = await invoke('transcribe_live_chunk', pcm, {headers:{'x-lang': $('langSel').value}});
      if (text?.trim()) appendMeetingWords('mixed', [], text.trim(), {start:startOffsetMs, end:endOffsetMs});
      if (meetingRunning) setMeetingStatus(meetingPaused ? 'Pausiert' : 'Läuft · Whisper Small, abschnittsweise');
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
  if (meetingRunning || recorder || busy) return;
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
  if (selectedModel !== 'whisper-small' && !useNemo) {
    setMeetingStatus('Dieses Modell kann nicht für Live-Meetings verwendet werden. Wähle Whisper Small oder NVIDIA Nemotron.', true);
    return;
  }
  if (selectedModel === 'whisper-small' && !whisperSmallReady) {
    setMeetingStatus('Whisper Small ist noch nicht eingerichtet. Ohne das installierte Modell kann QuickRec das Meeting nicht transkribieren.', true);
    $('meetingSetupWhisper').hidden = false;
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
  $('meetingText').replaceChildren(); $('meetingActions').textContent = 'Noch keine Aktionspunkte erkannt.';
  setMeetingStatus('Audioquellen werden geöffnet …');
  $('meetingStart').disabled = true;
  try {
    let mic = null, system = null;
    meetingStreams = [];
    meetingAudioSources = {};
    if (source === 'system' || source === 'both') system = await navigator.mediaDevices.getDisplayMedia({video:true, audio:true, systemAudio:'include'});
    if (system) meetingStreams.push(system);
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
    meetingStreams.filter(stream => stream.getVideoTracks().length).forEach(stream => {
      stream.getVideoTracks()[0].addEventListener('ended', () => {
        if (meetingRunning) {
          setMeetingStatus('Die Windows-Systemaudiofreigabe wurde beendet. Das Meeting wird gestoppt.', true);
          $('meetingStop').click();
        }
      }, {once:true});
    });
    meetingStartedAt = Date.now(); meetingEndedAt = 0;
    setAiTranscript(transcriptAiMeeting, '', 'meeting', `meeting:${meetingStartedAt}`, false);
    if (source === 'mic' || source === 'both') meetingSpeakerLabels.set('mic', 'Ich');
    meetingRunning = true;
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
      : 'Läuft · Whisper Small wird abschnittsweise lokal transkribiert');
  } catch (e) {
    meetingRunning = false;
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
    meetingPcmSamples = [];
    for (const source of Object.keys(meetingPcmBySource)) meetingPcmBySource[source] = [];
  }
  else meetingAudioContext.resume().catch(error => setMeetingStatus('Audio konnte nicht fortgesetzt werden: ' + error, true));
  $('meetingPause').textContent = meetingPaused ? 'Fortsetzen' : 'Pause';
  setMeetingStatus(meetingPaused ? 'Pausiert' : ($('meetingEngine').value === 'nemotron-3.5'
    ? ($('meetingSource').value === 'mic' ? 'Läuft · NVIDIA Nemotron live · Sprecher: Ich'
      : $('meetingDiarizationModel').value === 'nemotron-3-diarization' && nemoDiarizationInstalled
        ? 'Läuft · NVIDIA Nemotron live mit Sprechertrennung'
        : 'Läuft · NVIDIA Nemotron live · Sprechertrennung ausgeschaltet')
    : 'Läuft · Whisper Small wird abschnittsweise lokal transkribiert'));
};
$('meetingStop').onclick = async () => {
  if (!meetingRunning && !meetingStreams.length) return;
  meetingRunning = false; meetingEndedAt = Date.now();
  $('meetingStart').disabled = true; $('meetingPause').disabled = true; $('meetingStop').disabled = true;
  setMeetingStatus('Meeting wird abgeschlossen …');
  clearInterval(meetingFlushTimer);
  meetingFlushTimer = null;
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
      await transcribeMeetingChunk(pending, {start:startOffsetMs, end:endOffsetMs});
    }
    await meetingQueue;
  }
  releaseMeetingCapture();
  $('meetingStart').disabled = false; $('meetingPause').disabled = true; $('meetingStop').disabled = true;
  $('meetingPause').textContent = 'Pause';
  setMeetingStatus(stopError ? `Meeting beendet, aber nicht alles konnte abgeschlossen werden: ${stopError}` : 'Meeting beendet.', Boolean(stopError));
};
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
$('meetingCopy').onclick = async () => { await navigator.clipboard.writeText(meetingText); toast('Meeting-Transkript kopiert ✓'); };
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
$('meetingSave').onclick = async () => {
  if (!meetingText.trim()) return toast('Noch kein Meeting-Text vorhanden.');
  if (!meetingStartedAt) return toast('Meeting-Startzeit fehlt; der Dateiname konnte nicht erstellt werden.');
  let srt = '';
  orderedMeetingSegments().forEach((s, i) => {
    const speaker = s.speakerLabel ? `${s.speakerLabel}: ` : '';
    srt += `${i+1}\n${meetingStamp(s.startOffsetMs)} --> ${meetingStamp(s.endOffsetMs)}\n${speaker}${s.text}\n\n`;
  });
  try {
    const startedAt = meetingFilenameStem(meetingStartedAt);
    await invoke('save_meeting', { title: $('meetingTitle').value, startedAt, txt: meetingText, srt });
    await renderLib();
    toast('Meeting als TXT und SRT gespeichert ✓');
  } catch (e) { toast('Speichern fehlgeschlagen: ' + e); }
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
async function selftest(m) {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const out = { modus: m };
  if (m === 'transcribe' || m.startsWith('dir|')) return selftestExtra(m, out, sleep);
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
    await invoke('selftest_set_bounds', { label: 'main', ...M });
    document.querySelector('.mode[data-mode="screencam"]').click(); setShape('circle'); await sleep(1000);
    bubbleWanted = false; await invoke('bubble_set', { show: false });
    await renderLib(); await showResult(demo); window.scrollTo(0, 0); $('player').currentTime = 2;
    await sleep(1500); await step('main');
    // Genuine working UI states, captured by the native-window screenshot tool.
    $('newBtn').click();
    for (const selectedMode of ['screencam','screen','cam']) {
      document.querySelector(`[data-mode="${selectedMode}"]`).click();
      bubbleWanted = false; await invoke('bubble_set',{show:false});
      await sleep(350); await step('review-mode-' + selectedMode);
    }
    document.querySelector('.advanced').open = true;
    await step('review-devices'); document.querySelector('.advanced').open = false;
    current = demo; await showResult(demo);
    $('trPanel').scrollIntoView(); await step('review-analysis'); window.scrollTo(0,0);
    setView('library'); $('newBtn').click(); await step('review-library');
    void confirmTrash(demo.name); await step('review-dialog'); $('confirmDialog').close('cancel');
    toast('Deine Aufnahme ist lokal gespeichert.'); await step('review-notification');
    setView('studio'); current = demo; await showResult(demo);
    await invoke('open_settings');
    await invoke('selftest_set_bounds',{label:'settings',x:200,y:40,w:960,h:800});
    for (const category of ['recording','storage','transcription','models','appearance']) {
      await emitTo('settings','settings:section',category); await sleep(500); await step('settings-' + category);
    }
    await invoke('close_settings');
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
    await sleep(1500); await step('bar'); await step('overview');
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
