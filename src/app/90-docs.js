// Doku-Modus: erzeugt Demo-Aufnahmen und stellt Fenster für Screenshots (tools/screenshots.ps1) hin
async function docsScreens(out, sleep) {
  const previousUi = localStorage.getItem('quickrec');
  const step = (name) => invoke('selftest_step', { name });
  const M = { x: 40, y: 12, w: 1280, h: 940 };
  try {
    await invoke('selftest_set_bounds', { label: 'main', ...M });
    $('useCd').checked = false; $('useMic').checked = true; $('langSel').value = 'de'; $('autoTr').checked = false;
    document.querySelector('.mode[data-mode="cam"]').click(); await sleep(1500);
    // Demo-Aufnahmen (Testbild-Kamera + gesprochener Satz)
    const rec = async (sec, name) => { start(); await sleep(sec * 1000); stop(); await sleep(2500); return invoke('rename', { path: current.path, name }); };
    await rec(5, 'Wochen-Update fürs Team');
    await rec(6, 'Bug-Report Login-Seite');
    const demo = await rec(15, 'Produkt-Demo QuickRec');
    current = demo; await transcribeFile(demo);
    await invoke('selftest_set_bounds', { label: 'main', ...M });
    document.querySelector('.mode[data-mode="screencam"]').click(); setShape('circle'); await sleep(1000);
    bubbleWanted = false; await invoke('bubble_set', { show: false });
    await renderLib(); await showResult(demo); window.scrollTo(0, 0); $('player').currentTime = 2;
    await sleep(1500); await step('main');
    // Genuine working UI states, captured by the native-window screenshot tool.
    $('newBtn').click();
    for (const selectedMode of ['screencam','screen','cam']) {
      document.querySelector(`[data-mode="${selectedMode}"]`).click();
      bubbleWanted = false; await invoke('bubble_set',{show:false});
      await sleep(350); await step('review-mode-' + selectedMode);
    }
    document.querySelector('.advanced').open = true;
    await step('review-devices'); document.querySelector('.advanced').open = false;
    current = demo; await showResult(demo);
    $('trPanel').scrollIntoView(); await step('review-analysis'); window.scrollTo(0,0);
    setView('library'); $('newBtn').click(); await step('review-library');
    void confirmTrash(demo.name); await step('review-dialog'); $('confirmDialog').close('cancel');
    toast('Deine Aufnahme ist lokal gespeichert.'); await step('review-notification');
    setView('studio'); current = demo; await showResult(demo);
    await invoke('open_settings');
    await invoke('selftest_set_bounds',{label:'settings',x:200,y:40,w:960,h:800});
    for (const category of ['recording','storage','transcription','models','appearance']) {
      await emitTo('settings','settings:section',category); await sleep(500); await step('settings-' + category);
    }
    await invoke('close_settings');
    await invoke('selftest_set_bounds', { label:'main', ...M });

    $('meetingModel').value = 'whisper-small';
    updateMeetingEngine();
    $('meetingPanel').classList.add('show');
    await sleep(700); await step('meeting');
    $('meetingPanel').classList.remove('show');
    // Formen der Kamera-Blase – über dem App-Fenster (kein privater Desktop im Bild)
    bubbleWanted = true; await updateBubble(true);
    for (const s of ['circle', 'rounded', 'rect', 'wide']) {
      setShape(s); await sleep(500);
      await invoke('selftest_set_bounds', { label: 'bubble', x: M.x + 760, y: M.y + 120 });
      await sleep(900); await step('bubble-' + s);
    }
    setShape('circle'); await sleep(400);
    // Während der Aufnahme: Blase + Steuerleiste über dem App-Fenster
    document.querySelector('.mode[data-mode="cam"]').click(); await sleep(800);
    start(); await sleep(2500);
    await invoke('selftest_set_bounds', { label: 'main', ...M });
    await invoke('selftest_set_bounds', { label: 'bubble', x: M.x + M.w - 300, y: M.y + M.h - 330 });
    await invoke('selftest_set_bounds', { label: 'bar', x: M.x + M.w / 2 - 250, y: M.y + M.h - 110 });
    await sleep(1500); await step('bar'); await step('overview');
    cancel(); await sleep(2000);
    out.ok = true;
  } catch (e) { out.FEHLER = String(e?.message || e); }
  finally { if(previousUi===null)localStorage.removeItem('quickrec');else localStorage.setItem('quickrec',previousUi); }
  await invoke('selftest_done', { result: JSON.stringify(out, null, 1) });
}

// Speicherort wechseln + Transkript (echte Sprache über simuliertes Mikrofon)
async function selftestExtra(m, out, sleep) {
  let orig = null;
  try {
    document.querySelector('.mode[data-mode="cam"]').click();
    $('useCd').checked = false; $('useMic').checked = true; $('autoTr').checked = true; $('langSel').value = 'de';
    await sleep(1500);
    if (m.startsWith('dir|')) {
      orig = await invoke('get_dir');
      out.vorher = orig.path;
      out.nachher = (await invoke('set_dir', { path: m.slice(4) })).path;
      out.anzeige = $('dirPath').textContent = (await refreshDir()).path;
      out.standardKnopfSichtbar = $('dirReset').style.display !== 'none';
      $('autoTr').checked = false;
      start(); await sleep(4000); stop(); await sleep(3000);
      const l = await invoke('list');
      out.dateiImNeuenOrdner = l[0]?.path || 'KEINE';
    } else {
      if (!whisperReady) {
        const t = Date.now();
        await invoke('whisper_setup'); await refreshWhisper();
        out.einrichtungSekunden = Math.round((Date.now() - t) / 1000);
      }
      out.whisperBereit = whisperReady;
      start(); await sleep(13000); stop();
      await sleep(2000);
      const t = Date.now();
      while ((trBusy || $('trProg').hidden === false) && Date.now() - t < 240000) await sleep(500);
      out.transkriptSekunden = Math.round((Date.now() - t) / 1000);
      out.transkript = $('trText').textContent;
      out.panelStatus = $('trState').textContent;
      const l = await invoke('list');
      out.dateiMitBadge = l[0]?.transcript;
      out.bibliothekBadge = !!document.querySelector('.item .badge');
    }
  } catch (e) { out.FEHLER = String(e?.message || e); }
  if (orig) { await invoke('set_dir', { path: orig.is_default ? null : orig.path }); out.zurueckgesetzt = (await invoke('get_dir')).path; }
  await invoke('selftest_done', { result: JSON.stringify(out, null, 1) });
}
