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

