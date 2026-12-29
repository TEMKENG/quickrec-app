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
