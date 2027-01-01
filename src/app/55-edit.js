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
