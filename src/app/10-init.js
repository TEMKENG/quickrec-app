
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
