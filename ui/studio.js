/* UI-only workspace interactions. Existing media and IPC lifecycle lives in app.js. */
const viewCopy = {
 studio:['DEIN MOMENT. KLAR FESTGEHALTEN.','Zeig, was du meinst<span>.</span>','Eine Idee, eine Demo, ein Update. Mach eine Aufnahme daraus.','Aufnahmestudio'],
 library:['DEIN WISSEN. GUT AUFGEHOBEN.','Alles an einem Ort<span>.</span>','Aufnahmen, Meetings und die Gedanken dahinter. Lokal auf deinem PC.','Mediathek']
};
function setView(view) {
  if (!viewCopy[view] || isSettingsWindow) return;
  document.body.dataset.view=view;
  const [eyebrow,title,description,breadcrumb]=viewCopy[view];
  $('viewEyebrow').textContent=eyebrow; $('viewTitle').innerHTML=title; $('viewDescription').textContent=description; $('viewBreadcrumb').textContent=breadcrumb;
  for (const button of document.querySelectorAll('[data-view-target]')) {
    const active=button.dataset.viewTarget===view;
    button.classList.toggle('active',active);
    if(active) button.setAttribute('aria-current','page'); else button.removeAttribute('aria-current');
  }
  window.scrollTo({top:0,behavior:'instant'});
}
for (const button of document.querySelectorAll('[data-view-target]')) button.onclick=()=>setView(button.dataset.viewTarget);
document.querySelector('.brand').onclick=event=>{event.preventDefault(); if(isSettingsWindow) selectSettings('recording'); else setView('studio');};
const settingsCopy={recording:['Aufnahme & Geräte','Alles bereit für deinen nächsten Take.'],storage:['Speicherort','Deine Dateien. Dort, wo du sie brauchst.'],transcription:['Transkription','Vom gesprochenen Wort zum durchsuchbaren Text.'],models:['KI-Modelle','Lokale Modelle. Klare Möglichkeiten.'],appearance:['Darstellung & Kürzel','Ein Studio, das zu deinem Workflow passt.']};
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
for(const button of document.querySelectorAll('.nav-item')) if(!button.title) button.title=button.textContent.trim();
$('fmtSel').setAttribute('aria-label','Aufnahmeformat'); $('nameInput').setAttribute('aria-label','Titel der Aufnahme ändern');
let studioPhase='idle', bubbleError='';
function updatePreflight() {
  const devices=window.quickrecDevices;
  const noCamera=devices && !devices.some(device=>device.kind==='videoinput');
  const noMic=devices && !devices.some(device=>device.kind==='audioinput');
  let message='Quellen gewählt · Freigabe beim Start';
  let warning=false;
  if(mode!=='screen' && (noCamera || bubbleError)) {message=bubbleError || 'Keine Kamera gefunden · Quelle prüfen';warning=true;}
  else if($('useMic').checked && noMic) {message='Kein Mikrofon gefunden · Aufnahme ohne Mikrofon';warning=true;}
  else if(!$('useMic').checked && (mode==='cam' || !$('useSys').checked)) message='Ohne Ton · nur Video wird aufgenommen';
  $('preflight').textContent=message; $('preflight').classList.toggle('warning',warning);
  const modeName={screencam:'Bildschirm + Kamera',screen:'Nur Bildschirm',cam:'Nur Kamera'}[mode];
  $('startCaption').textContent=modeName+(mode==='cam' ? ' · Kamera direkt aufnehmen' : ' · Auswahl im Windows-Dialog');
  $('startBtn').title=`${modeName} aufnehmen (Alt+Shift+R)`;
  if(studioPhase==='idle' && !busy && !recorder) $('startBtn').disabled=mode==='cam' && Boolean(noCamera);
}
window.addEventListener('quickrec:configuration',updatePreflight);
listen('bubble:status',({payload})=>{bubbleError=payload.error || '';updatePreflight();});
window.addEventListener('quickrec:phase',event=>{
  studioPhase=event.detail;
  const labels={idle:'Bereit zum Aufnehmen',preparing:'Aufnahme wird vorbereitet …',recording:'Aufnahme läuft',paused:'Aufnahme pausiert',saving:'Aufnahme wird gespeichert …'};
  $('appReadiness').lastChild.textContent=' '+(labels[studioPhase]||labels.idle);
  $('startBtn').disabled=studioPhase!=='idle';
  for(const input of document.querySelectorAll('.recording-group button,.recording-group input,.recording-group select')) input.disabled=studioPhase!=='idle';
  if(studioPhase==='saving') setStatus('Aufnahme wird gespeichert …');
  else if(studioPhase==='recording') setStatus('Aufnahme läuft. Steuere sie über die schwebende Leiste.');
  else if(studioPhase==='paused') setStatus('Aufnahme pausiert. Fortsetzen über die schwebende Leiste.','warn');
  else if(studioPhase==='idle' && /Aufnahme wird gespeichert|Aufnahme läuft|Aufnahme pausiert/.test($('status').textContent)) setStatus('');
  if(studioPhase==='idle') updatePreflight();
});
// Preferences are presentation-only and synchronize across every window.
function applyAppearance() {
  let preferences={};try{preferences=JSON.parse(localStorage.getItem('quickrecAppearance')||'{}');}catch{}
  document.documentElement.dataset.motion=preferences.reduceMotion?'reduced':'system';
  document.documentElement.dataset.contrast=preferences.highContrast?'high':'normal';
  $('reduceMotion').checked=Boolean(preferences.reduceMotion);$('highContrast').checked=Boolean(preferences.highContrast);
}
for(const id of ['reduceMotion','highContrast']) $(id).onchange=()=>{localStorage.setItem('quickrecAppearance',JSON.stringify({reduceMotion:$('reduceMotion').checked,highContrast:$('highContrast').checked}));applyAppearance();};
window.addEventListener('storage',event=>{if(event.key==='quickrecAppearance')applyAppearance();});applyAppearance();
// Make the existing meeting dialog a real keyboard modal without recreating it.
let meetingFocus=null, meetingUiTimer=null;
const inertShell=[document.querySelector('.app-sidebar'),document.querySelector('.app-header'),document.querySelector('.workspace-heading'),$('workspace'),document.querySelector('.workspace-footer')];
function syncMeetingUi() {
  const open=$('meetingPanel').classList.contains('show');
  $('meetingPanel').dataset.state=meetingRunning?(meetingPaused?'paused':'running'):'ready';
  for(const id of ['meetingSource','meetingEngine','meetingDiarizationModel']) $(id).disabled=meetingRunning || $('meetingStart').disabled;
  $('meetingMic').disabled=meetingRunning || $('meetingStart').disabled || $('meetingSource').value==='system';
  $('meetingSave').disabled=!meetingText.trim();
  $('meetingSave').textContent=meetingRunning?'Zwischenstand speichern':'TXT & SRT speichern';
  $('meetingSave').title=meetingRunning?'Speichert die bisher finalisierten Beiträge; die Sitzung läuft weiter.':'Finalisiertes Meeting als TXT und SRT speichern';
  $('meetingCopy').disabled=!meetingText.trim();
  if(meetingStartedAt) $('meetingDuration').textContent=fmtTime((meetingEndedAt||Date.now())-meetingStartedAt);
  if(open && !meetingUiTimer) {
    meetingFocus=document.activeElement;
    for(const element of inertShell)element.inert=true;
    $('meetingTitle').focus();
    meetingUiTimer=setInterval(syncMeetingUi,1000);
  } else if(!open && meetingUiTimer) {
    clearInterval(meetingUiTimer);meetingUiTimer=null;
    for(const element of inertShell)element.inert=false;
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
