/* UI-only workspace interactions (views, viewfinder HUD, settings navigation, meeting modal).
   The media, IPC and file lifecycle lives in app.js; this file only reads its globals. */
const viewNames={studio:'Aufnehmen',library:'Mediathek'};
function setView(view) {
  if (!viewNames[view] || isSettingsWindow) return;
  document.body.dataset.view=view;
  $('viewBreadcrumb').textContent=viewNames[view];
  for (const button of document.querySelectorAll('[data-view-target]')) {
    const active=button.dataset.viewTarget===view;
    button.classList.toggle('active',active);
    if(active) button.setAttribute('aria-current','page'); else button.removeAttribute('aria-current');
  }
  window.scrollTo({top:0,behavior:'instant'});
}
// "Aufnehmen" always leads to a ready camera: a reviewed take is closed, never lost (it stays in the library).
function goRecord() {
  const reviewing=document.body.classList.contains('has-result') && studioPhase==='idle';
  setView('studio');
  if(reviewing) $('newBtn').click();
}
for (const button of document.querySelectorAll('[data-view-target]')) button.onclick=()=>button.dataset.viewTarget==='studio'?goRecord():setView(button.dataset.viewTarget);
$('libraryAll').onclick=()=>setView('library');
document.querySelector('.brand').onclick=event=>{event.preventDefault(); if(isSettingsWindow) selectSettings('recording'); else goRecord();};

const settingsCopy={recording:['Aufnahme & Geräte','Szene, Quellen und Feinschliff für deinen nächsten Take.'],storage:['Speicherort','Deine Dateien bleiben dort, wo du sie brauchst.'],transcription:['Transkription','Vom gesprochenen Wort zum durchsuchbaren Text.'],models:['KI-Modelle','Lokale Modelle für Aufnahmen und Live-Meetings.'],appearance:['Darstellung & Kürzel','Ein Studio, das zu deiner Arbeitsweise passt.']};
function selectSettings(section) {
  if(!settingsCopy[section]) return;
  const [title,description]=settingsCopy[section];
  $('viewTitle').textContent=title; $('viewDescription').textContent=description; $('viewBreadcrumb').textContent='Einstellungen';
  for(const group of document.querySelectorAll('[data-settings-group]')) group.classList.toggle('active',group.dataset.settingsGroup===section);
  for(const button of document.querySelectorAll('[data-settings-target]')) {
    const active=button.dataset.settingsTarget===section;
    button.classList.toggle('active',active);
    if(active) button.setAttribute('aria-current','page'); else button.removeAttribute('aria-current');
  }
  window.scrollTo(0,0);
}
for(const button of document.querySelectorAll('[data-settings-target]')) button.onclick=()=>selectSettings(button.dataset.settingsTarget);
if(isSettingsWindow) selectSettings('recording');
for(const button of document.querySelectorAll('.shape')) button.setAttribute('aria-label',button.title);
for(const button of document.querySelectorAll('.mode')) button.setAttribute('aria-pressed',String(button.classList.contains('active')));
for(const button of document.querySelectorAll('.nav-item')) if(!button.title) button.title=button.textContent.replace(/\d+$/,'').trim();
$('fmtSel').setAttribute('aria-label','Aufnahmeformat'); $('nameInput').setAttribute('aria-label','Titel der Aufnahme ändern');

let studioPhase='idle', bubbleError='';
$('deckPause').onclick=()=>{if(recorder) togglePause();};
$('deckStop').onclick=()=>{if(recorder) stop();};
const modeNames={screencam:'Bildschirm + Kamera',screen:'Nur Bildschirm',cam:'Nur Kamera'};
function updateViewfinder() {
  document.body.dataset.scene=mode; document.body.dataset.shape=shape;
  const sources=[];
  if($('useMic').checked) sources.push('Mikrofon');
  if(mode!=='cam' && $('useSys').checked) sources.push('Systemton');
  if(mode!=='screen') sources.push('Kamera');
  $('vfSources').textContent=sources.length?sources.join(' · '):'Ohne Ton';
  const format=($('fmtSel').selectedOptions[0]?.textContent||'').replace(/\s*\(.*\)/,'');
  $('vfFormat').textContent=[format,$('useCd').checked?'3 s Countdown':''].filter(Boolean).join(' · ');
  if(studioPhase==='idle') $('vfHint').textContent=mode==='cam'?'Die Kamera startet direkt nach dem Countdown':'Fenster oder Bildschirm wählst du nach dem Start';
}
function updatePreflight() {
  const devices=window.quickrecDevices;
  const noCamera=devices && !devices.some(device=>device.kind==='videoinput');
  const noMic=devices && !devices.some(device=>device.kind==='audioinput');
  let message=mode==='cam'?'Quellen bereit · die Kamera startet direkt':'Quellen bereit · Bildschirm oder Fenster wählst du im Windows-Dialog';
  let warning=false;
  if(mode!=='screen' && (noCamera || bubbleError)) {message=bubbleError || 'Keine Kamera gefunden · Quelle prüfen';warning=true;}
  else if($('useMic').checked && noMic) {message='Kein Mikrofon gefunden · Aufnahme ohne Mikrofon';warning=true;}
  else if(!$('useMic').checked && (mode==='cam' || !$('useSys').checked)) message='Ohne Ton · nur Bild wird aufgenommen';
  $('preflight').textContent=message; $('preflight').classList.toggle('warning',warning);
  $('startCaption').textContent=modeNames[mode];
  $('startBtn').title=`${modeNames[mode]} aufnehmen (Alt+Shift+R)`;
  if(studioPhase==='idle' && !busy && !recorder) $('startBtn').disabled=mode==='cam' && Boolean(noCamera);
  updateViewfinder();
}
window.addEventListener('quickrec:configuration',updatePreflight);
for(const id of ['useCd','fmtSel']) $(id).addEventListener('change',updateViewfinder);
listen('bubble:status',({payload})=>{bubbleError=payload.error || '';updatePreflight();});

function timecode(ms) {
  const total=Math.max(0,Math.floor(ms/1000));
  return [Math.floor(total/3600),Math.floor(total/60)%60,total%60].map(value=>String(value).padStart(2,'0')).join(':');
}
const phaseLabels={idle:'Bereit zum Aufnehmen',preparing:'Aufnahme wird vorbereitet …',recording:'Aufnahme läuft',paused:'Aufnahme pausiert',saving:'Wird gespeichert …'};
const tallyLabels={idle:'Bereit',preparing:'Gleich geht’s los',recording:'Rec',paused:'Pause',saving:'Speichert'};
window.addEventListener('quickrec:phase',event=>{
  const changed=studioPhase!==event.detail;
  studioPhase=event.detail;
  document.body.dataset.phase=studioPhase;
  $('appReadiness').lastChild.textContent=' '+(phaseLabels[studioPhase]||phaseLabels.idle);
  $('vfState').textContent=tallyLabels[studioPhase]||tallyLabels.idle;
  $('vfTime').textContent=studioPhase==='recording'||studioPhase==='paused'?timecode(elapsed()):'00:00:00';
  if(!changed) return;
  $('startBtn').disabled=studioPhase!=='idle';
  for(const input of document.querySelectorAll('.recording-group button,.recording-group input,.recording-group select')) input.disabled=studioPhase!=='idle';
  if(studioPhase==='recording'||studioPhase==='paused') $('vfHint').textContent='Hier oder über die schwebende Leiste steuern · Alt+Shift+R stoppt';
  const paused=studioPhase==='paused';
  $('deckPause').innerHTML=icon(paused?'play':'pause')+`<span>${paused?'Fortsetzen':'Pause'}</span>`;
  $('deckPause').title=paused?'Aufnahme fortsetzen (Alt+Shift+P)':'Aufnahme pausieren (Alt+Shift+P)';
  $('deckStop').title='Aufnahme beenden und speichern (Alt+Shift+R)';
  if(studioPhase==='saving') setStatus('Aufnahme wird gespeichert …');
  else if(studioPhase==='idle' && /Aufnahme wird gespeichert|Aufnahme läuft|Aufnahme pausiert/.test($('status').textContent)) setStatus('');
  if(studioPhase!=='idle') setView('studio');
  if(studioPhase==='recording'&&document.activeElement===$('startBtn')) $('deckStop').focus({preventScroll:true});
  if(studioPhase==='idle') updatePreflight();
});

// Preferences are presentation-only and synchronize across every window.
function readAppearance() {
  try{return JSON.parse(localStorage.getItem('quickrecAppearance')||'{}');}catch{return {};}
}
function applyAppearance() {
  const preferences=readAppearance(), theme=preferences.theme==='light'?'light':'dark';
  document.documentElement.dataset.theme=theme;
  document.documentElement.dataset.motion=preferences.reduceMotion?'reduced':'system';
  document.documentElement.dataset.contrast=preferences.highContrast?'high':'normal';
  $('reduceMotion').checked=Boolean(preferences.reduceMotion);$('highContrast').checked=Boolean(preferences.highContrast);
  $('themeSel').value=theme;
  const label=theme==='light'?'Zum dunklen Modus wechseln':'Zum hellen Modus wechseln';
  $('themeToggle').innerHTML=icon(theme==='light'?'moon':'sun');
  $('themeToggle').title=label;$('themeToggle').setAttribute('aria-label',label);
}
function saveAppearance(theme) {
  localStorage.setItem('quickrecAppearance',JSON.stringify({theme,reduceMotion:$('reduceMotion').checked,highContrast:$('highContrast').checked}));
  applyAppearance();
}
for(const id of ['reduceMotion','highContrast','themeSel']) $(id).onchange=()=>saveAppearance($('themeSel').value);
$('themeToggle').onclick=()=>saveAppearance(document.documentElement.dataset.theme==='light'?'dark':'light');
window.addEventListener('storage',event=>{if(event.key==='quickrecAppearance')applyAppearance();});applyAppearance();

// The meeting studio is a real keyboard modal over the workspace.
let meetingFocus=null, meetingUiTimer=null;
const inertShell=[document.querySelector('.skip-link'),document.querySelector('.topbar'),document.querySelector('.settings-nav'),document.querySelector('.view-head'),$('workspace')];
function syncMeetingUi() {
  const open=$('meetingPanel').classList.contains('show');
  $('meetingPanel').dataset.state=meetingRunning?(meetingPaused?'paused':'running'):'ready';
  for(const id of ['meetingSource','meetingEngine','meetingDiarizationModel','meetingRecord']) $(id).disabled=meetingRunning || $('meetingStart').disabled;
  $('meetingMic').disabled=meetingRunning || $('meetingStart').disabled || $('meetingSource').value==='system';
  // Während des Videos gäbe ein Zwischenstand einen zweiten, losen Eintrag.
  $('meetingSave').disabled=!meetingText.trim()||Boolean(meetingVideo);
  $('meetingSave').lastChild.textContent=meetingRunning?'Zwischenstand speichern':'TXT & SRT speichern';
  $('meetingSave').title=meetingRunning?'Speichert die bisher finalisierten Beiträge; die Sitzung läuft weiter.':'Finalisiertes Meeting als TXT und SRT speichern';
  $('meetingCopy').disabled=!meetingText.trim();
  if(meetingStartedAt) $('meetingDuration').textContent=fmtTime((meetingEndedAt||Date.now())-meetingStartedAt);
  $('meetingOpen').classList.toggle('active',open);
  if(meetingRunning && document.activeElement===$('meetingStart')) $('meetingStop').focus();
  if(open && !meetingUiTimer) {
    meetingFocus=document.activeElement;
    for(const element of inertShell) if(element) element.inert=true;
    $('meetingTitle').focus();
    meetingUiTimer=setInterval(syncMeetingUi,1000);
  } else if(!open && meetingUiTimer) {
    clearInterval(meetingUiTimer);meetingUiTimer=null;
    for(const element of inertShell) if(element) element.inert=false;
    meetingFocus?.focus();
  }
}
new MutationObserver(syncMeetingUi).observe($('meetingPanel'),{attributes:true,attributeFilter:['class']});
window.addEventListener('quickrec:meeting',syncMeetingUi);
$('meetingPanel').addEventListener('keydown',event=>{
  if(event.key==='Escape') {event.preventDefault();$('meetingClose').click();return;}
  if(event.key!=='Tab')return;
  const controls=[...$('meetingPanel').querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary')].filter(element=>element.getClientRects().length);
  const first=controls[0],last=controls.at(-1);
  if(event.shiftKey && document.activeElement===first){event.preventDefault();last?.focus();}
  else if(!event.shiftKey && document.activeElement===last){event.preventDefault();first?.focus();}
});
updatePreflight();

function syncMeetingMic(){const select=$('meetingMic');select.replaceChildren(...[...$('micSel').options].map(option=>new Option(option.textContent,option.value)));select.value=$('micSel').value;}
window.addEventListener('quickrec:configuration',syncMeetingMic);$('meetingMic').onchange=()=>{$('micSel').value=$('meetingMic').value;saveSettings();};syncMeetingMic();

if(isSettingsWindow) listen('settings:section',({payload})=>selectSettings(payload));
