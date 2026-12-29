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
