/* ---------- Neue Version: melden, erst auf Klick installieren ---------- */
const updateEnabled = () => localStorage.getItem('quickrecUpdateCheck') !== 'off';
let updateInfo = null, updateRunning = false;

// Ein Update beendet die App. Das darf nichts Laufendes und nichts Ungespeichertes treffen.
async function updateBlocker() {
  if (recorder || finishing) return 'eine Aufnahme läuft';
  if (trBusy) return 'eine Transkription läuft';
  if (meetingRunning || meetingRefining || meetingVideo) return 'ein Meeting läuft';
  if (meetingText.trim()) return 'ein Meeting-Transkript ist noch offen';
  const downloads = await invoke('link_downloads');
  if (downloads.some(item => ['preparing', 'waiting', 'running', 'finishing'].includes(item.state))) return 'ein Download läuft';
  return '';
}
function showUpdate(text, action) {
  $('updateText').textContent = text;
  $('updateInstall').hidden = !action;
  $('updateBar').hidden = false;
}
async function installUpdate() {
  if (updateRunning) return;
  updateRunning = true;
  $('updateInstall').disabled = $('updateLater').disabled = true;
  try {
    let blocker = await updateBlocker();
    if (blocker) throw `Gerade nicht möglich: ${blocker}.`;
    showUpdate(`QuickRec ${updateInfo.version} wird geladen …`, true);
    const version = await invoke('update_download');
    // Während des Downloads blieb die App bedienbar.
    blocker = await updateBlocker();
    if (blocker) throw `Geladen, aber gerade nicht installierbar: ${blocker}.`;
    await saveDrafts();
    showUpdate('QuickRec wird aktualisiert und neu gestartet …', true);
    await invoke('update_install', { version });
  } catch (error) {
    showUpdate(String(error?.message || error), true);
    $('updateInstall').disabled = $('updateLater').disabled = false;
    updateRunning = false;
  }
}
$('updateInstall').onclick = installUpdate;
$('updateLater').onclick = () => { $('updateBar').hidden = true; };
$('updateCheck').checked = updateEnabled();
$('updateCheck').onchange = () => localStorage.setItem('quickrecUpdateCheck', $('updateCheck').checked ? 'on' : 'off');

if (!isSettingsWindow) {
  listen('update-progress', ({ payload }) => { if (updateRunning) $('updateText').textContent = `QuickRec ${updateInfo.version} wird geladen … ${payload} %`; });
  // Ohne Netz bleibt die Suche still; QuickRec arbeitet vollständig offline.
  if (updateEnabled()) invoke('update_check').then(info => {
    if (!info) return;
    updateInfo = info;
    showUpdate(info.installable ? `QuickRec ${info.version} ist verfügbar.`
      : `QuickRec ${info.version} ist verfügbar. Lade das Setup von der GitHub-Release-Seite.`, info.installable);
  }).catch(error => console.error('Suche nach neuen Versionen:', error));
}
