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
