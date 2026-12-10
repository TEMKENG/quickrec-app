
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
