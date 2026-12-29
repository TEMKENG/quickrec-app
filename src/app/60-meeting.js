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
