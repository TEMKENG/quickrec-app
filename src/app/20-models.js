function syncMode({ persist = true, updatePreview = true } = {}) {
  for (const button of document.querySelectorAll('.mode')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  window.dispatchEvent(new Event('quickrec:configuration'));
  $('camRow').style.display = mode === 'screen' ? 'none' : '';
  $('shapeRow').style.display = mode === 'screen' ? 'none' : '';
  $('sysRow').style.display = mode === 'cam' ? 'none' : '';
  if (updatePreview) updateBubble();
  if (persist) saveSettings();
}

/* ---------- Kamera-Blase: Form ---------- */
const SHAPES = { circle: 1, rounded: 1, rect: 4 / 3, wide: 16 / 9 };
const SHAPE_ORDER = Object.keys(SHAPES);
let shape = 'circle';
function setShape(s) {
  if (!SHAPES[s]) return;
  shape = s;
  document.querySelectorAll('.shape').forEach(b => { b.classList.toggle('active', b.dataset.shape === s); b.setAttribute('aria-pressed', String(b.dataset.shape === s)); });
  updateBubble(true);
  saveSettings();
}
document.querySelectorAll('.shape').forEach(b => b.onclick = () => setShape(b.dataset.shape));
listen('shapeCycle', () => { if (!isSettingsWindow) setShape(SHAPE_ORDER[(SHAPE_ORDER.indexOf(shape) + 1) % SHAPE_ORDER.length]); });

// Kamera-Blase zeigen, sobald ein Modus mit Kamera gewählt ist (wie bei Loom: man sieht sich schon vorher)
let bubbleWanted = true;
async function updateBubble(withShape = false) {
  if (isSettingsWindow) return;
  const on = mode !== 'screen' && bubbleWanted;
  await invoke('bubble_set', { show: on, aspect: withShape ? SHAPES[shape] : null });
  emitTo('bubble', 'bubble:cfg', { on, deviceId: $('camSel').value, shape });
}
$('camSel').onchange = () => { updateBubble(); saveSettings(); };
listen('bubbleHidden', () => { bubbleWanted = false; toast('Kamera-Blase ausgeblendet – Modus neu wählen, um sie wieder zu zeigen.'); });
document.querySelectorAll('.mode').forEach(b => b.addEventListener('click', () => { bubbleWanted = true; updateBubble(); }));

/* ---------- Einstellungen merken ---------- */
const SETTINGS = ['useMic', 'micSel', 'camSel', 'useSys', 'useCd', 'fmtSel', 'langSel', 'autoTr'];
function saveSettings() {
  const s = { mode, shape };
  for (const id of SETTINGS) s[id] = $(id).type === 'checkbox' ? $(id).checked : $(id).value;
  localStorage.setItem('quickrec', JSON.stringify(s));
  window.dispatchEvent(new Event('quickrec:configuration'));
}
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('quickrec') || '{}');
    for (const id of SETTINGS) if (id in s) {
      if ($(id).type === 'checkbox') $(id).checked = s[id];
      else if ([...$(id).options].some(o => o.value === s[id])) $(id).value = s[id];
    }
    if (s.mode) { mode = s.mode; document.querySelectorAll('.mode').forEach(b => b.classList.toggle('active', b.dataset.mode === mode)); }
    if (SHAPES[s.shape]) { shape = s.shape; document.querySelectorAll('.shape').forEach(b => {b.classList.toggle('active', b.dataset.shape === shape);b.setAttribute('aria-pressed',String(b.dataset.shape===shape));}); }
  } catch {}
}
for (const id of SETTINGS) $(id).addEventListener('change', saveSettings);

/* ---------- Flexible Modellverwaltung ---------- */
let nemoRuntimeInstalled = false;
let nemoModelInstalled = false;
let nemoDiarizationInstalled = false;
let modelScope = 'normal';
let modelCatalogCache = [];
let modelPickerSelection = null;
let trModelTouched = false;
$('trModel').onchange = () => { trModelTouched = true; };
function updateModelScope() {
  for (const button of document.querySelectorAll('[data-model-scope]')) {
    const active = button.dataset.modelScope === modelScope;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  $('modelScopeHint').textContent = modelScope === 'normal'
    ? 'Modelle für Transkripte aus gespeicherten Bildschirm- und Kameraaufnahmen.'
    : 'Modelle, die während eines Meetings live transkribieren können.';
}
function meetingModelStatus(model) {
  if (model.id === 'nemotron-3.5') {
    if (!nemoRuntimeInstalled) return 'NeMo-Speech.cpp Runtime nicht installiert';
    return nemoModelInstalled ? 'Runtime und Nemotron-ASR installiert' : 'Nemotron-ASR nicht installiert';
  }
  if (model.id === 'nemotron-3-diarization') {
    if (!nemoRuntimeInstalled) return 'NeMo-Speech.cpp Runtime nicht installiert';
    return nemoDiarizationInstalled ? 'Diarisierungsmodell installiert' : 'Diarisierungsmodell nicht installiert';
  }
  return model.status;
}
// Engines für gespeicherte Aufnahmen und Dateien (Batch); Meetings kennen Whisper Small, Cohere und Nemotron.
const COHERE_LIVE = { 'cohere-transcribe-2-nano':'Cohere Transcribe 2 Nano', 'cohere-transcribe-2':'Cohere Transcribe 2' };
const cohereLiveReady = id => modelCatalogCache.some(model => model.id === id && model.status.startsWith('installiert'));
const isBatchModel = id => id.startsWith('whisper-') || id.startsWith('cohere-') || id === 'sherpa-parakeet-v3' || id === 'tinyasr';
function modelsForScope() {
  return modelCatalogCache.filter(model => modelScope === 'normal'
    ? isBatchModel(model.id)
    : ['whisper-small', ...Object.keys(COHERE_LIVE), 'nemotron-3.5', 'nemotron-3-diarization'].includes(model.id));
}
function renderModelDetails() {
  const model = modelCatalogCache.find(item => item.id === $('modelChoice').value);
  const root = $('modelList');
  root.replaceChildren();
  if (!model) return;
  const details = document.createElement('article');
  details.className = 'model-detail';
  const title = document.createElement('h3');
  title.textContent = model.name;
  const status = document.createElement('p');
  status.textContent = `${model.provider} · ${meetingModelStatus(model)}`;
  const description = document.createElement('p');
  description.textContent = model.description;
  const metadata = document.createElement('p');
  metadata.textContent = `Lizenz: ${model.license}`;
  const facts = document.createElement('dl'); facts.className = 'model-facts';
  for (const [label,value] of [['Verarbeitung',model.execution],['Arbeitsweise',model.streaming ? 'Natives Live-Streaming' : model.id === 'nemotron-3-diarization' ? 'Sprechertrennung / Add-on' : modelScope === 'meeting' ? 'Abschnittsweise / kein Streaming' : 'Datei / Batch'],['Sprachen',model.languages],['Hardware',model.hardware]]) {
    const item=document.createElement('div'), term=document.createElement('dt'), detail=document.createElement('dd');
    term.textContent=label; detail.textContent=value; item.append(term,detail); facts.appendChild(item);
  }
  status.className = meetingModelStatus(model).includes('nicht installiert') || meetingModelStatus(model).includes('Runtime nicht') ? 'model-status missing' : 'model-status';
  const actions = document.createElement('div');
  actions.className = 'model-actions';
  const addButton = (text, dataset, disabled = false) => {
    const button = document.createElement('button');
    button.className = 'btn small accent';
    button.textContent = text;
    button.disabled = disabled;
    for (const [key, value] of Object.entries(dataset)) button.setAttribute(`data-${key}`, value);
    actions.appendChild(button);
  };
  const installedBatch = isBatchModel(model.id) && model.status.startsWith('installiert');
  const selected = modelScope === 'normal' ? model.selected_normal : model.selected_meeting;
  if (model.id === 'nemotron-3-diarization') {
    if (!nemoRuntimeInstalled) addButton('NeMo-Speech.cpp installieren', {'nemo-install':''});
    else if (!nemoDiarizationInstalled) addButton('Diarisierungsmodell installieren', {'nemo-model':model.id});
    else addButton('Für ein Meeting auswählen', {'use-diarization':''});
  } else if (model.id === 'nemotron-3.5') {
    if (!nemoRuntimeInstalled) addButton('NeMo-Speech.cpp installieren', {'nemo-install':''});
    else if (!nemoModelInstalled) addButton('Nemotron-ASR installieren', {'nemo-model':model.id});
    else addButton(selected ? 'Ausgewählt' : 'Als Meeting-Modell wählen', {model:model.id, use:'meeting'}, selected);
  } else if (!installedBatch) {
    addButton('Modell installieren', {'whisper-install':model.id});
  } else {
    addButton(selected ? 'Ausgewählt' : modelScope === 'meeting' ? 'Als Meeting-Modell wählen' : 'Als Standard wählen', {model:model.id, use:modelScope}, selected);
  }
  details.append(title, status, description, facts, metadata, actions);
  root.appendChild(details);
}
async function refreshModels() {
  $('modelProgress').hidden = false;
  $('modelList').setAttribute('aria-busy', 'true');
  try {
    const catalog = await invoke('model_catalog');
    const nemoStatus = await invoke('nemo_status');
    nemoRuntimeInstalled = nemoStatus.installed;
    nemoModelInstalled = false;
    nemoDiarizationInstalled = false;
    if (nemoRuntimeInstalled) {
      try {
        nemoModelInstalled = (await invoke('nemo_model_status', {model:'nemotron-3.5'})).installed;
      } catch (error) { console.error('NVIDIA-Modellstatus konnte nicht ermittelt werden:', error); }
      try {
        nemoDiarizationInstalled = (await invoke('nemo_model_status', {model:'nemotron-3-diarization'})).installed;
      } catch (error) { console.error('NVIDIA-Diarisierungsmodellstatus konnte nicht ermittelt werden:', error); }
    }
    // Zwischen Leeren und Neuwählen der Listen darf nicht gewartet werden: Sonst gilt kurz Whisper Small als Auswahl.
    const settings = await invoke('get_asr_settings');
    modelCatalogCache = catalog;
    const normal = $('normalModel'), meeting = $('meetingModel');
    const once = $('trModel').value;
    normal.innerHTML = ''; meeting.innerHTML = '';
    for (const m of catalog) {
      if (m.provider.includes('NeMo-Speech.cpp')) {
        m.status = meetingModelStatus(m);
      }
      if (isBatchModel(m.id)) {
        const installed = m.status.startsWith('installiert');
        normal.add(new Option(`${m.name} · ${installed ? 'installiert' : 'Download erforderlich'}${m.status.endsWith('empfohlen') ? ' · empfohlen' : ''}`, m.id));
      }
    }
    meeting.add(new Option('Whisper Small · abschnittsweise Live', 'whisper-small'));
    for (const [id, name] of Object.entries(COHERE_LIVE)) meeting.add(new Option(`${name} · abschnittsweise Live`, id));
    meeting.add(new Option('NVIDIA Nemotron · Live-Streaming', 'nemotron-3.5'));
    const savedNormal = settings.default_transcription_model || 'whisper-small';
    const savedMeeting = settings.default_meeting_model || 'whisper-small';
    normal.value = [...normal.options].some(o => o.value === savedNormal) ? savedNormal : 'whisper-small';
    meeting.value = [...meeting.options].some(o => o.value === savedMeeting) ? savedMeeting : 'whisper-small';
    // Auswahl am Transkript: nur installierte Modelle, gilt für diesen einen Lauf und ändert den Standard nicht.
    $('trModel').replaceChildren(...catalog.filter(m => isBatchModel(m.id) && m.status.startsWith('installiert')).map(m => new Option(m.name, m.id)));
    $('trModel').value = [...$('trModel').options].some(o => o.value === once) && trModelTouched ? once : normal.value;
    const picker = $('modelChoice');
    picker.replaceChildren();
    const scopeModels = modelsForScope();
    for (const model of scopeModels) {
      picker.add(new Option(`${model.name} · ${meetingModelStatus(model)}`, model.id));
    }
    const preferred = modelScope === 'normal' ? normal.value : meeting.value;
    const choice = modelPickerSelection && scopeModels.some(model => model.id === modelPickerSelection)
      ? modelPickerSelection
      : preferred;
    picker.value = scopeModels.some(model => model.id === choice) ? choice : scopeModels[0]?.id || '';
    modelPickerSelection = picker.value;
    renderModelDetails();
    await refreshWhisper();
    updateMeetingEngine();
  } catch (e) { console.error(e); }
  finally { $('modelProgress').hidden = true; $('modelList').removeAttribute('aria-busy'); }
}
document.querySelectorAll('[data-model-scope]').forEach(button => {
  button.onclick = async () => {
    modelScope = button.dataset.modelScope;
    modelPickerSelection = null;
    updateModelScope();
    await refreshModels();
  };
});
