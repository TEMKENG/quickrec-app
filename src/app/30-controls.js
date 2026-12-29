function updateMeetingEngine() {
  const model = $('meetingModel').value || 'whisper-small';
  const engine = $('meetingEngine');
  engine.replaceChildren();
  engine.add(new Option(`Whisper Small · ${whisperSmallReady ? 'installiert' : 'Installation erforderlich'}`, 'whisper-small'));
  for (const [id, name] of Object.entries(COHERE_LIVE)) engine.add(new Option(`${name} · ${cohereLiveReady(id) ? 'installiert' : 'Installation erforderlich'}`, id));
  engine.add(new Option(`NVIDIA Nemotron · ${meetingModelStatus({id:'nemotron-3.5'})}`, 'nemotron-3.5'));
  engine.value = [...engine.options].some(option => option.value === model) ? model : 'whisper-small';
  const diarization = $('meetingDiarizationModel');
  const selectedDiarization = localStorage.getItem('quickrecMeetingDiarizationModel') || diarization.value || 'nemotron-3-diarization';
  diarization.replaceChildren(
    new Option('Keine Sprechertrennung', 'none'),
    new Option(`Nemotron 3 Diarization · ${nemoDiarizationInstalled ? 'installiert' : 'Installation erforderlich'}`, 'nemotron-3-diarization')
  );
  diarization.value = [...diarization.options].some(option => option.value === selectedDiarization) ? selectedDiarization : 'nemotron-3-diarization';
  updateMeetingModelControls();
}
function updateMeetingModelControls() {
  const useNemo = $('meetingEngine').value === 'nemotron-3.5';
  const hasSystemAudio = $('meetingSource').value !== 'mic';
  const diarizationSelected = $('meetingDiarizationModel').value === 'nemotron-3-diarization';
  const needsDiarization = useNemo && hasSystemAudio && diarizationSelected;
  const setupNemo = $('meetingSetupNemo');
  setupNemo.hidden = !useNemo || (nemoRuntimeInstalled && nemoModelInstalled);
  setupNemo.textContent = nemoRuntimeInstalled ? 'Nemotron-ASR installieren' : 'NeMo-Speech.cpp installieren';
  const setupDiarization = $('meetingSetupDiarization');
  setupDiarization.hidden = !needsDiarization || !nemoRuntimeInstalled || nemoDiarizationInstalled;
  setupDiarization.textContent = 'Nemotron 3 Diarization installieren';
  const status = $('meetingModelStatus');
  if (!useNemo) {
    status.textContent = diarizationSelected
      ? 'Für die Live-Sprechertrennung Nemotron als Transkriptionsmodell wählen.'
      : `${COHERE_LIVE[$('meetingEngine').value] || 'Whisper Small'} transkribiert abschnittsweise.`;
  } else if (!nemoRuntimeInstalled) {
    status.textContent = 'Die NVIDIA-Runtime fehlt. Installiere sie hier, um ASR- und Diarisierungsmodelle zu verwenden.';
  } else if (!nemoModelInstalled) {
    status.textContent = 'Nemotron-ASR fehlt noch. Die Auswahl bleibt aktiv; installiere das Modell hier.';
  } else if (!hasSystemAudio) {
    status.textContent = 'Sprechertrennung benötigt Systemaudio. Das Mikrofon wird als „Ich“ dargestellt.';
  } else if (!diarizationSelected) {
    status.textContent = 'Sprechertrennung ist ausgeschaltet. Wähle Nemotron 3 Diarization, um Sprecher im Systemaudio zu trennen.';
  } else if (!nemoDiarizationInstalled) {
    status.textContent = 'Nemotron 3 Diarization ist ausgewählt, aber noch nicht installiert. Installiere es hier.';
  } else {
    status.textContent = 'Nemotron-ASR und Sprechertrennung sind installiert und für dieses Meeting ausgewählt.';
  }
  const needsInstall = (useNemo && (!nemoRuntimeInstalled || !nemoModelInstalled))
    || (hasSystemAudio && diarizationSelected && (!useNemo || !nemoDiarizationInstalled));
  if ($('meetingPanel').classList.contains('show') && needsInstall) $('meetingModelSettings').open = true;
}
function openSettingsWindow() {
  return invoke('open_settings').catch(error => toast('Einstellungen konnten nicht geöffnet werden: ' + error));
}
function updateSelectedModel() {
  modelPickerSelection = $('modelChoice').value;
  renderModelDetails();
}
$('modelChoice').onchange = updateSelectedModel;
async function saveAsrSettings() {
  try {
    const old = await invoke('get_asr_settings');
    await invoke('set_asr_settings', { settings: {
      dir: old.dir,
      default_transcription_model: $('normalModel').value,
      default_meeting_model: $('meetingModel').value,
      language: $('langSel').value,
      preferred_compute_backend: 'auto',
      model_download_directory: old.model_download_directory
    }});
  } catch (error) {
    toast(`ASR-Einstellungen konnten nicht gespeichert oder synchronisiert werden: ${error?.message || String(error)}`);
    throw error;
  }
}
$('normalModel').onchange = async () => { await saveAsrSettings(); await refreshModels(); toast('Modell für normale Aufnahmen gewählt'); };
$('meetingModel').onchange = async () => { await saveAsrSettings(); updateMeetingEngine(); await refreshModels(); toast('Meeting-Modell-Auswahl gespeichert'); };
$('meetingEngine').onchange = async () => {
  $('meetingModel').value = $('meetingEngine').value;
  await saveAsrSettings();
  updateMeetingModelControls();
  modelPickerSelection = $('meetingEngine').value;
  await refreshModels();
};
$('meetingSource').onchange = updateMeetingModelControls;
$('meetingDiarizationModel').onchange = () => {
  localStorage.setItem('quickrecMeetingDiarizationModel', $('meetingDiarizationModel').value);
  updateMeetingModelControls();
};
$('langSel').onchange = async () => {
  await saveAsrSettings();
  $('languageHint').textContent = $('langSel').value === 'auto'
    ? 'Automatische Spracherkennung ist aktiv. Bei Sprachwechseln bleibt der gesprochene Wortlaut erhalten; QuickRec übersetzt nicht.'
    : 'Für Gespräche mit Sprachwechsel „Automatisch / mehrere Sprachen“ wählen. QuickRec transkribiert im Original und übersetzt nicht.';
};
$('modelList').onclick = async (e) => {
  if (e.target.closest('[data-nemo-install]')) {
    await installNemo(e.target.closest('[data-nemo-install]'));
    return;
  }
  if (e.target.closest('[data-use-diarization]')) {
    $('meetingModel').value = 'nemotron-3.5';
    $('meetingEngine').value = 'nemotron-3.5';
    $('meetingDiarizationModel').value = 'nemotron-3-diarization';
    localStorage.setItem('quickrecMeetingDiarizationModel', 'nemotron-3-diarization');
    await saveAsrSettings();
    updateMeetingModelControls();
    await refreshModels();
    toast('Nemotron-Sprechertrennung für Meetings ausgewählt');
    return;
  }
  const modelButton = e.target.closest('[data-nemo-model]');
  if (modelButton) {
    await installNemoModel(modelButton, modelButton.dataset.nemoModel);
    return;
  }
  const whisperButton = e.target.closest('[data-whisper-install]');
  if (whisperButton) {
    await installWhisperModel(whisperButton, whisperButton.dataset.whisperInstall);
    return;
  }
  const btn = e.target.closest('[data-model]');
  if (!btn) return;
  if (btn.dataset.use === 'normal') $('normalModel').value = btn.dataset.model;
  if (btn.dataset.use === 'meeting') $('meetingModel').value = btn.dataset.model;
  await saveAsrSettings();
  await refreshModels();
  toast('Modell-Auswahl gespeichert');
};
async function installNemo(button) {
  button.disabled = true;
  setMeetingStatus('NeMo-Speech.cpp wird installiert …');
  try {
    await invoke('nemo_install');
    await refreshModels();
    if (button.id === 'meetingSetupNemo') {
      button.textContent = 'Nemotron-Modell herunterladen';
      button.hidden = false;
    }
    setMeetingStatus('NeMo-Speech.cpp ist installiert. Lade jetzt das Nemotron-Modell herunter.');
    toast('NeMo-Speech.cpp installiert');
  } catch (error) {
    setMeetingStatus(`NeMo-Speech.cpp Installation fehlgeschlagen: ${error?.message || String(error)}`, true);
    toast('NeMo-Speech.cpp Installation fehlgeschlagen: ' + error);
  } finally { button.disabled = false; }
}
async function installNemoModel(button, model) {
  button.disabled = true;
  setMeetingStatus('NVIDIA Nemotron wird heruntergeladen und die Prüfsumme geprüft …');
  try {
    await invoke('nemo_model_install', {model});
    await refreshModels();
    if (button.id === 'meetingSetupNemo' || button.id === 'meetingSetupDiarization') button.hidden = true;
    setMeetingStatus(model === 'nemotron-3-diarization'
      ? 'Nemotron-Sprechererkennung ist installiert. Systemaudio-Meetings können jetzt Sprecher trennen.'
      : 'NVIDIA Nemotron ist lokal installiert und bereit für Live-Meetings.');
    toast(model === 'nemotron-3-diarization' ? 'Sprechererkennung installiert' : 'NVIDIA Nemotron installiert');
  } catch (error) {
    setMeetingStatus(`NVIDIA-Modell konnte nicht installiert werden: ${error?.message || String(error)}`, true);
    toast('NVIDIA-Modellinstallation fehlgeschlagen: ' + error);
  } finally { button.disabled = false; }
}
async function installWhisperModel(button, model) {
  button.disabled = true;
  $('setupProg').hidden = false;
  $('whisperText').textContent = `${model} wird heruntergeladen und die Prüfsumme geprüft …`;
  try {
    await invoke('whisper_model_install', {model});
    toast('Modell installiert');
    await refreshModels();
  } catch (error) {
    setStatus(`Modell konnte nicht installiert werden: ${error?.message || String(error)}`, 'err');
    toast('Modellinstallation fehlgeschlagen: ' + (error?.message || error));
  } finally {
    $('setupProg').hidden = true;
    button.disabled = false;
    await refreshWhisper();
  }
}
$('settingsToggle').onclick = openSettingsWindow;
$('settingsDisclosure').querySelector('summary').onclick = event => {
  if (isSettingsWindow) return;
  event.preventDefault();
  return openSettingsWindow();
};
$('settingsWindowClose').onclick = () => invoke('close_settings').catch(error => toast('Einstellungen konnten nicht geschlossen werden: ' + error));
window.addEventListener('storage', event => {
  if (event.key !== 'quickrec') return;
  loadSettings();
  syncMode({ persist:false, updatePreview:false });
  updateBubble(true);
});
listen('asr-settings-changed', () => refreshModels()).catch(error => console.error('ASR-Einstellungen konnten nicht synchronisiert werden:', error));
listen('models-changed', () => refreshModels()).catch(error => console.error('Modellstatus konnte nicht synchronisiert werden:', error));

async function listDevices() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    window.quickrecDevices = devs;
    for (const [sel, kind, label] of [[$('micSel'), 'audioinput', 'Mikrofon'], [$('camSel'), 'videoinput', 'Kamera']]) {
      const cur = sel.value; sel.length = 1;
      devs.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
          .forEach((d, i) => sel.add(new Option(d.label || `${label} ${i + 1}`, d.deviceId)));
      sel.value = [...sel.options].some(o => o.value === cur) ? cur : '';
    }
  } catch {}
  window.dispatchEvent(new Event('quickrec:configuration'));
}
navigator.mediaDevices.addEventListener('devicechange', listDevices);


/* ---------- Version und Installationstag in den Einstellungen ---------- */
async function showAppVersion() {
  const { version, installed_ms: installed } = await invoke('app_info');
  const date = installed ? new Date(installed).toLocaleDateString('de-DE', { day:'2-digit', month:'2-digit', year:'numeric' }) : '';
  $('appVersion').textContent = date ? `Version ${version} · installiert am ${date}` : `Version ${version}`;
  $('appVersion').hidden = false;
}
showAppVersion().catch(error => console.error('Version konnte nicht gelesen werden:', error));
