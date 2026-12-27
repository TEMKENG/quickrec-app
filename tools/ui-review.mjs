/** Genuine Windows WebView2 regression + rendered screenshot review. No npm dependencies.
 * Start tools/ui-review.ps1, then: node tools/ui-review.mjs [port] [output-directory]
 * The launcher uses an isolated demo folder and fake media devices, never user recordings.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const port=process.argv[2]||'9338';
const destination=process.argv[3]||path.join(os.tmpdir(),'quickrec-ui-review');
await fs.mkdir(destination,{recursive:true});
let pages=[];
for(let attempt=0;attempt<30;attempt++){try{pages=await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();}catch{}if(pages.some(p=>p.title==='QuickRec'&&!p.url.includes('?settings')))break;await new Promise(r=>setTimeout(r,500));}
const errors=[];const assertions=[];let savedPreferences=null,savedAsr=null;
class Page {
  static async connect(target){const p=new Page();p.pending=new Map();p.id=0;p.socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise((ok,no)=>{p.socket.onopen=ok;p.socket.onerror=no;});p.socket.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const pending=p.pending.get(m.id);if(!pending)return;p.pending.delete(m.id);m.error?pending.reject(new Error(m.error.message)):pending.resolve(m.result);}else if(m.method==='Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text+' '+(m.params.exceptionDetails.exception?.description||''));};await p.send('Runtime.enable');return p;}
  send(method,params={}){return new Promise((resolve,reject)=>{const id=++this.id;this.pending.set(id,{resolve,reject});this.socket.send(JSON.stringify({id,method,params}));});}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression:/\bawait\s/.test(expression)?`(async()=>{${expression}})()`:expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
  async shot(name){await sleep(250);const r=await this.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await fs.writeFile(path.join(destination,`${name}.png`),Buffer.from(r.data,'base64'));}
  async viewport(width,height,scale=1){await this.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:scale,mobile:false});}
  close(){this.socket.close();}
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const main=await Page.connect(pages.find(p=>p.url.endsWith('/index.html')||p.url.endsWith('index.html/'))||pages.find(p=>p.title==='QuickRec'&&!p.url.includes('?settings')));
const settingsTarget=pages.find(p=>p.url.includes('?settings'));
const settings=settingsTarget?await Page.connect(settingsTarget):null;
async function check(name,expression,page=main){const result=await page.eval(expression);assertions.push({name,passed:!!result});console.log(`${result?'PASS':'FAIL'} ${name}`);}
try {
 savedPreferences=await main.eval(`JSON.stringify(Object.fromEntries(['quickrec','quickrecAppearance','quickrecMeetingDiarizationModel'].map(key=>[key,localStorage.getItem(key)])))`);
 savedAsr=await main.eval(`invoke('get_asr_settings')`);
 await main.viewport(1056,860);
 await check('All DOM IDs are unique',`(()=>{const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);return new Set(ids).size===ids.length})()`);
 await check('Startup has recording formats',`FORMATS.length>0`);
 await main.eval(`document.querySelector('[data-mode="screencam"]').click()`);await sleep(600);
 await check('Essential setup is visible',`['micSel','camSel','useMic','useSys','startBtn'].every(id=>$(id).getClientRects().length)`);
 await check('Start action fits standard viewport',`$('startBtn').getBoundingClientRect().bottom<innerHeight`);
 await main.shot('hauptfenster');
 for(const mode of ['screencam','screen','cam']){
  await main.eval(`document.querySelector('[data-mode="${mode}"]').click()`);await sleep(600);
  await check(`Mode ${mode} selected and accessible`,`mode==='${mode}' && document.querySelector('[data-mode="${mode}"]').getAttribute('aria-pressed')==='true'`);
  await main.shot(`modus-${mode}`);
 }
 await main.eval(`document.querySelector('.advanced').open=true`);await main.shot('geraete-auswahl');await main.eval(`document.querySelector('.advanced').open=false`);
 for(const [w,h,scale]of[[720,620,1],[640,540,1.25],[1280,860,1.5]]){
  await main.viewport(w,h,scale);
  await check(`No horizontal overflow ${w} @${scale}`,`document.documentElement.scrollWidth<=innerWidth`);
  await main.shot(`layout-${w}-${scale}`);
 }
 await main.viewport(1056,860);
 if(settings){
  await main.eval(`openSettingsWindow()`);await sleep(400);await settings.viewport(776,760);
  for(const section of ['recording','storage','transcription','models','appearance']){
   await settings.eval(`selectSettings('${section}')`);
   await check(`Settings group ${section} is exclusive`,`document.querySelectorAll('.settings-group.active').length===1 && document.querySelector('[data-settings-group="${section}"]').getClientRects().length`,settings);
   await settings.shot(`einstellungen-${section}`);
  }
  await settings.eval(`$('highContrast').click();$('reduceMotion').click()`);await sleep(400);
  await check('Appearance synchronizes across windows',`document.documentElement.dataset.contrast==='high'&&document.documentElement.dataset.motion==='reduced'`);
  await settings.eval(`$('highContrast').click();$('reduceMotion').click();selectSettings('models')`);
  await settings.eval(`$('modelsMeeting').click()`);await sleep(800);await settings.shot('ki-modelle-meeting');
  await settings.eval(`$('modelsAfterRecording').click()`);await sleep(800);await settings.shot('ki-modelle');
  await settings.eval(`$('modelChoice').value='whisper-large-v3';$('modelChoice').dispatchEvent(new Event('change'))`);
  await check('Model choice reveals real capabilities',`$('modelList').textContent.includes('Whisper Large V3') && $('modelList').textContent.includes('Batch')`,settings);
  await settings.shot('ki-modell-details');
  await settings.eval(`$('modelChoice').value='whisper-small';$('modelChoice').dispatchEvent(new Event('change'))`);

  await settings.eval(`invoke('close_settings')`);
 }
 await main.eval(`$('meetingOpen').click()`);await sleep(400);
 await check('Meeting traps focus with inert background',`$('workspace').inert && $('meetingPanel').contains(document.activeElement)`);
 await main.shot('meeting-setup');
 await main.eval(`$('meetingSource').value='mic';$('meetingEngine').value='whisper-small';$('meetingDiarizationModel').value='none';`);
 await main.eval(`$('meetingStart').onclick()`);await sleep(9000);
 const running=await main.eval('meetingRunning');
 assertions.push({name:'Real Whisper meeting starts',passed:running});
 await main.shot('meeting-live');
 if(running && await main.eval(`meetingText.trim().length>0`)) {
  const before=await main.eval(`invoke('list').then(files=>files.length)`);
  await main.eval(`$('meetingSave').onclick()`);
  await check('Live snapshot saves without ending meeting',`meetingRunning && libraryFiles.length>${before}`);
 }

 if(running){await main.eval(`$('meetingPause').click()`);await check('Meeting pause works','meetingPaused');await main.shot('meeting-pausiert');await main.eval(`$('meetingPause').click()`);await main.eval(`$('meetingStop').onclick()`);await sleep(500);await main.shot('meeting-abgeschlossen');await main.eval(`$('meetingSave').onclick()`);}
 await main.eval(`$('meetingClose').click()`);await sleep(300);
 await check('Meeting releases focus and inert state',`!$('workspace').inert`);
 // A real camera recording, real MediaRecorder/IPC/file save, synthetic media only.
 await main.eval(`document.querySelector('[data-mode="cam"]').click();$('useCd').checked=false;$('autoTr').checked=false;start()`);await sleep(4000);
 await check('Real camera recording starts',`recorder?.state==='recording'`);
 const barTarget=pages.find(p=>p.url.includes('toolbar.html'));
 const bar=barTarget?await Page.connect(barTarget):null;
 if(bar){await bar.shot('steuerleiste');bar.close();}
 await main.eval(`togglePause()`);await check('Recording pause works',`recorder?.state==='paused'`);await main.shot('aufnahme-pausiert');
 await main.eval(`togglePause()`);await sleep(1200);await main.eval(`stop()`);await sleep(2200);
 await check('Recording saves and opens result',`!!current && $('result').classList.contains('show')`);
 await main.shot('aufnahme-ergebnis');
 const bubbleTarget=pages.find(p=>p.url.includes('bubble.html'));const bubble=bubbleTarget?await Page.connect(bubbleTarget):null;
 if(bubble){await main.eval(`setShape('circle')`);await sleep(400);await bubble.eval(`document.getElementById('shape').click()`);await sleep(500);await check('Camera shape cycle advances once',`shape==='rounded'`);for(const shape of ['circle','rounded','rect','wide']){await main.eval(`setShape('${shape}')`);await sleep(500);await bubble.shot(`kamera-${shape}`);}bubble.close();}
 await main.eval(`await transcribeFile(current);$('trPanel').scrollIntoView({block:'start'});`);await main.shot('transkript-analyse');
 await check('Transcript sidecar opens',`$('trText').textContent.length>0`);
 if(await main.eval('aiContext(transcriptAiMain).installed')){
  await main.eval(`void(window.aiReviewPromise=runTranscriptAi(transcriptAiMain,'Fasse das Transkript kurz zusammen.'))`);await sleep(1500);await main.eval(`transcriptAiMain.scrollIntoView({block:'start'})`);await main.shot('transkript-ki-streaming');
  await main.eval(`await window.aiReviewPromise`);
  await check('Local AI generates a real answer',`transcriptAiMain.querySelector('.ai-message.assistant .ai-content')?.textContent.length>0 && !transcriptAiMain.querySelector('.ai-message.assistant').textContent.startsWith('Fehler:')`);
  await main.eval(`transcriptAiMain.scrollIntoView({block:'start'})`);await main.shot('transkript-ki-ergebnis');
 }

 // Rename, search/filter, and trash dialog cancel against demo data.
 await main.eval(`$('nameInput').value='Studio UI Regression';await $('nameInput').onchange()`);
 await check('Recording rename persists',`current.name==='Studio UI Regression'`);
 await main.eval(`setView('library');$('librarySearch').value='Studio UI';paintLibrary()`);
 await check('Library search works',`document.querySelectorAll('.item').length===1`);
 await main.shot('mediathek-suche');
 await main.eval(`$('librarySearch').value='nothing-matches-this';paintLibrary()`);await check('Search empty state is visible',`document.querySelectorAll('.item').length===0 && $('libEmpty').getClientRects().length>0`);await main.shot('mediathek-keine-treffer');
 await main.eval(`$('librarySearch').value='';$('libraryFilter').value='meeting';paintLibrary()`);await check('Meeting filter excludes videos',`[...document.querySelectorAll('.item-type')].every(e=>e.textContent.includes('MEETING'))`);
 await main.eval(`$('libraryFilter').value='all';paintLibrary();$('newBtn').click()`);await main.shot('mediathek');
 await main.eval(`confirmTrash('Studio UI Regression')` .replace('confirmTrash(', 'void confirmTrash('));await main.shot('dialog-papierkorb');await main.eval(`$('confirmDialog').close('cancel')`);
 await main.eval(`toast('Aufnahme gespeichert. Alles bleibt auf deinem PC.')`);await main.shot('benachrichtigung');
 await main.eval(`setView('studio');document.querySelector('[data-mode="cam"]').click();start()`);await sleep(1800);await main.eval(`cancel()`);await sleep(1800);
 await check('Discard leaves no active recorder',`recorder===null && !busy`);
 await check('All rendered buttons have accessible text or label',`[...document.querySelectorAll('button')].every(b=>b.textContent.trim()||b.getAttribute('aria-label')||b.title)`);
 await check('No horizontal overflow final',`document.documentElement.scrollWidth<=innerWidth`);
} catch(error){errors.push(error.stack);console.error(error);}
finally {
 if(savedPreferences) await main.eval(`for(const [key,value]of Object.entries(${savedPreferences})){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);}`);
 if(savedAsr) await main.eval(`invoke('set_asr_settings',{settings:${JSON.stringify(savedAsr)}})`);
 await fs.writeFile(path.join(destination,'ui-review-results.json'),JSON.stringify({date:new Date().toISOString(),assertions,errors},null,2));
 if(!process.argv.includes('--keep-open')) await main.eval(`void quitApp();true`).catch(()=>{});
 main.close();settings?.close();
}
if(errors.length||assertions.some(a=>!a.passed))process.exitCode=1;
