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

