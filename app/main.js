// Asena Relight desktop app: a window around the shared interface (web/viewer.html).
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');

function filters(exts) { return exts && exts.length ? [{ name: exts.join(', '), extensions: exts }] : []; }

ipcMain.handle('open', async (e, o) => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: o.title, properties: [o.dir ? 'openDirectory' : 'openFile'], filters: filters(o.exts) });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('save', async (e, o) => {
  const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), { title: o.title, defaultPath: o.name, filters: filters(o.exts) });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('reveal', (e, p) => shell.showItemInFolder(p));

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1500, height: 920, backgroundColor: '#07080a', title: 'Asena Relight',
    // local-only app that loads only its own files; node access is needed for ffmpeg/passgen and file I/O
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: !(process.env.PG_SHOTS || process.env.PG_AE_MOCK), // tests run behind other windows
      preload: process.env.PG_AE_MOCK ? path.join(__dirname, 'test', 'ae-mock.js') : undefined },
  });
  if (process.env.PG_AE_MOCK) aeMockTest(win, process.env.PG_AE_MOCK, process.env.PG_SHOTS_PASSES);
  win.setMenuBarVisibility(false);
  win.webContents.on('will-navigate', e => e.preventDefault()); // never leave the bundled page
  win.loadFile(path.join(ROOT, 'web', 'viewer.html'));
  if (app.isPackaged) checkForUpdates(win);
  if (process.env.PG_SHOTS) selfTest(win, process.env.PG_SHOTS, process.env.PG_SHOTS_PASSES);
  if (process.env.PG_TEST) exportTest(win);
  if (process.env.PG_PARITY) parityDump(win);
});
app.on('window-all-closed', () => app.quit());

// Updates from asenatools.com/relight/app/ (feed written by tools/release.ps1). Downloads in the background,
// then offers a restart; never interrupts work. Offline or no feed: silently nothing.
function checkForUpdates(win) {
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', () => {});
  autoUpdater.on('update-downloaded', async info => {
    const r = await dialog.showMessageBox(win, { type: 'info', title: 'Asena Relight', buttons: ['Restart Now', 'Later'], defaultId: 0, cancelId: 1,
      message: `Asena Relight ${info.version} is ready to install.`, detail: 'Restart now, or it installs the next time you close the app.' });
    if (r.response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.checkForUpdates().catch(() => {});
}

// ---------------------------------------------------------------- scripted checks (dev only)
const wait = ms => new Promise(r => setTimeout(r, ms));

function exportTest(win) {
  win.webContents.on('did-finish-load', async () => {
    const js = `(async () => {
      await PG.openPasses(${JSON.stringify(process.env.PG_TEST)});
      PG.applyPreset(PG.PRESETS[0]);
      const p = 'L' + PG.S.rig.lights[0].id + '.x';
      await PG.showFrame(1); PG.toggleStopwatch(p); PG.setValue(p, 0.05);
      await PG.showFrame(PG.S.man.frames); PG.setValue(p, 0.95);
      await PG.exportVideo(${JSON.stringify(process.env.PG_TEST_OUT)});
      return 'ok';
    })()`;
    try { console.log('PG_TEST', await win.webContents.executeJavaScript(js)); app.exit(0); }
    catch (err) { console.error('PG_TEST_FAIL', err); app.exit(1); }
  });
}

// Reference frames for the native effect's parity test: frame 1 under every preset, raw RGBA + the evaluated rig.
function parityDump(win) {
  const out = process.env.PG_PARITY_OUT; fs.mkdirSync(out, { recursive: true });
  win.webContents.on('did-finish-load', async () => {
    try {
      const n = await win.webContents.executeJavaScript(`(async () => { await PG.openPasses(${JSON.stringify(process.env.PG_PARITY)}); return PG.PRESETS.length; })()`);
      for (let i = 0; i < n; i++) {
        const r = await win.webContents.executeJavaScript(`(async () => {
          PG.applyPreset(PG.PRESETS[${i}]); const m = PG.S.man, rig = PG.evalRig(1);
          R.setFrame(await loadFrame(1)); R.renderShot(rig, m.width, m.height, 0);
          return { rig, w: m.width, h: m.height, px: Array.from(R.readPixels()) };
        })()`);
        fs.writeFileSync(path.join(out, `p${i}.rgba`), Buffer.from(r.px));
        fs.writeFileSync(path.join(out, `p${i}.json`), JSON.stringify({ w: r.w, h: r.h, rig: r.rig }));
      }
      console.log('PG_PARITY ok', n); app.exit(0);
    } catch (err) { console.error('PG_PARITY_FAIL', err); app.exit(1); }
  });
}

// After Effects panel at a narrow docked size, against the mock host: Live Link must write a preview and hand it to AE.
function aeMockTest(win, out, passes) {
  win.setContentSize(470, 900);
  fs.mkdirSync(out, { recursive: true });
  const js = code => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
  const shot = async name => { await wait(300); win.webContents.invalidate(); await wait(400); fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const calls = () => js('return window.__aeCalls');
  const v = id => js(`return window.__fx.values[${id}]`);
  const lid = (s, k) => 20 + s * 17 + { ON: 1, TYPE: 2, POS: 3, Z: 4, TARGET: 5, INTENSITY: 10 }[k];
  const center = sel => js(`const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]`);
  win.webContents.on('did-finish-load', async () => {
    let linkFile = null;
    try {
      await js('await document.fonts.ready'); await shot('11_ae_panel_start');
      if ((await calls()).join('\n').indexOf('effect.jsx') < 0) throw new Error('panel did not load effect.jsx');
      console.log('ok - panel loads effect.jsx into After Effects');

      // passes exist, effect not applied yet -> Apply writes a link file and puts the effect on the layer
      await js(`PG.S.aeLayer = { compId: 1, layerId: 5, layerName: 'bebe1.mp4', compName: 'Shot 010', safeName: 'ASENA_bebe1' }; await PG.openPasses(${JSON.stringify(passes)});
        PG.S.tab = 'live'; PG.refreshInspector()`);
      await js(`[...document.querySelectorAll('.tab-body .btn.primary')].find(b => /Apply ASENA Relight/.test(b.textContent)).click()`); await wait(1200);
      const apply = (await calls()).find(c => c.indexOf('pg_applyEffect') === 0);
      if (!apply) throw new Error('Apply did not call pg_applyEffect');
      const linkId = JSON.parse('[' + apply.slice('pg_applyEffect('.length, -1) + ']')[2];
      linkFile = path.join(process.env.APPDATA, 'ASENA', 'links', linkId + '.txt');
      const link = fs.readFileSync(linkFile, 'utf8');
      if (!/^dir=.*kitsune_passes$/m.test(link) || !/^normal=normal\/normal_%05d\.png$/m.test(link) || !/^frames=48$/m.test(link)) throw new Error('bad link file:\n' + link);
      if ((await calls()).some(c => /pg_(importSeq|addLight)/.test(c))) throw new Error('panel added layers');
      console.log('ok - Apply writes the pass link and puts the effect on the layer; no layers added');
      await wait(1000); await shot('12_ae_panel_fx');

      // look: one pg_fxSet
      await js(`window.__aeCalls.length = 0; [...document.querySelectorAll('.preset')].find(b => /Rim Only/.test(b.textContent)).click()`); await wait(500);
      if ((await calls()).filter(c => c.indexOf('pg_fxSet') === 0).length !== 1) throw new Error('a look must be one pg_fxSet');
      if ((await v(lid(0, 'ON'))) !== 1 || (await v(lid(1, 'ON'))) !== 1 || (await v(lid(2, 'ON'))) !== 0) throw new Error('Rim Only lights wrong');
      console.log('ok - a look is one undo step and replaces the previous lights');

      // add a spot light -> next free slot (3rd)
      await js(`[...document.querySelectorAll('.tab-body .btn')].find(b => b.textContent.trim() === 'Spot').click()`); await wait(500);
      if ((await v(lid(2, 'ON'))) !== 1 || (await v(lid(2, 'TYPE'))) !== 3) throw new Error('Add Spot did not enable light 3 as a spot');
      await wait(900);
      const rows = await js(`return [...document.querySelectorAll('.ol-row .name')].map(e => e.textContent).filter(t => /^Light/.test(t))`);
      if (rows.length !== 3) throw new Error('light list shows ' + rows.join(','));
      console.log('ok - Add Spot enables the next light slot and it shows in the list');

      // drag light 3 on the map with real mouse input: wrapped in one undo group, and the light moves
      const dbg = win.webContents.debugger; dbg.attach('1.3');
      let held = false;
      const mouse = (type, x, y) => {
        if (type === 'mousePressed') held = true;
        const p = dbg.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !held ? 'none' : 'left', buttons: held ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 });
        if (type === 'mouseReleased') held = false;
        return p;
      };
      await js(`window.__aeCalls.length = 0; document.querySelector('.pad').scrollIntoView({ block: 'center' })`); await wait(400);
      const before = await v(lid(2, 'POS'));
      const dot = await js(`const c = document.querySelector('.pad canvas'), r = c.getBoundingClientRect(), d = devicePixelRatio, M = 14 * d, p = ${JSON.stringify(before)};
        return [r.left + (M + p[0] / 1080 * (c.width - 2 * M)) / d, r.top + (M + p[1] / 1080 * (c.height - 2 * M)) / d]`);
      await mouse('mousePressed', dot[0], dot[1]);
      for (let i = 1; i <= 10; i++) { await mouse('mouseMoved', dot[0] - i * 8, dot[1] + i * 5); await wait(16); }
      await mouse('mouseReleased', dot[0] - 80, dot[1] + 50); await wait(900);
      const after = await v(lid(2, 'POS'));
      if (!(after[0] < before[0] - 100 && after[1] > before[1] + 60)) throw new Error('drag did not move light 3: ' + JSON.stringify([before, after]));
      const seq = (await calls()).filter(c => /^pg_fx(Begin|Set|End)/.test(c)).map(c => c.slice(0, 10));
      if (seq[0] !== 'pg_fxBegin' || seq[seq.length - 1] !== 'pg_fxEnd()' || seq.filter(c => c === 'pg_fxBegin').length !== 1) throw new Error('drag must be one undo group: ' + seq.join(' '));
      if ((await calls()).some((c, i, a) => c.indexOf('pg_fxState') === 0 && a.slice(0, i).some(x => x.indexOf('pg_fxBegin') === 0) && !a.slice(0, i).some(x => x.indexOf('pg_fxEnd') === 0))) throw new Error('panel polled AE mid-drag');
      console.log(`ok - dragging light 3 moves it (${before.map(Math.round)} -> ${after.map(Math.round)}) as ONE undo step (${seq.length - 2} updates)`);

      // scrub intensity: also one undo group
      await js(`window.__aeCalls.length = 0`);
      const fi = await js(`const s = [...document.querySelectorAll('.sf')].find(s => s.querySelector('.sf-lbl') && s.querySelector('.sf-lbl').textContent === 'Intensity'); s.scrollIntoView({ block: 'center' }); const b = s.querySelector('.sf-body').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]`);
      await wait(200);
      const i0 = await v(lid(2, 'INTENSITY'));
      await mouse('mousePressed', fi[0], fi[1]);
      for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', fi[0] + i * 6, fi[1]); await wait(16); }
      await mouse('mouseReleased', fi[0] + 48, fi[1]); await wait(900);
      const i1 = await v(lid(2, 'INTENSITY'));
      const seq2 = (await calls()).filter(c => /^pg_fx(Begin|Set|End)/.test(c)).map(c => c.slice(0, 10));
      if (!(i1 > i0) || seq2[0] !== 'pg_fxBegin' || seq2[seq2.length - 1] !== 'pg_fxEnd()') throw new Error(`intensity scrub: ${i0} -> ${i1}, ${seq2.join(' ')}`);
      console.log(`ok - scrubbing intensity reaches AE (${i0} -> ${i1.toFixed(2)}) as one undo step`);

      // a change made in AE (Effect Controls / undo) shows in the panel
      await js(`window.__fx.values[${lid(2, 'INTENSITY')}] = 7.25`); await wait(1800);
      const shown = await js(`return [...document.querySelectorAll('.sf')].find(s => s.querySelector('.sf-lbl') && s.querySelector('.sf-lbl').textContent === 'Intensity').querySelector('input, .sf-val').value || [...document.querySelectorAll('.sf')].find(s => s.querySelector('.sf-lbl') && s.querySelector('.sf-lbl').textContent === 'Intensity').textContent`);
      if (String(shown).indexOf('7.25') < 0) throw new Error('panel did not pick up the AE change: ' + shown);
      console.log('ok - edits made in After Effects show in the panel');
      await shot('13_ae_panel_lights');

      // stuck-slider repro: press a slider, let AE report changed values (a resync) before moving, then drag
      const ki = await js(`const s = [...document.querySelectorAll('.sf')].find(s => s.querySelector('.sf-lbl') && s.querySelector('.sf-lbl').textContent === 'Temperature'); s.scrollIntoView({ block: 'center' }); window.__probeEl = s; const b = s.querySelector('.sf-body').getBoundingClientRect(); return [b.left + b.width * 0.3, b.top + b.height / 2]`);
      await wait(300);
      const k0 = await v(lid(2, 'ON') + 8); // Temperature of light 3
      await mouse('mousePressed', ki[0], ki[1]);
      await js(`window.__fx.values[${lid(2, 'ON') + 9}] = 3.33`); await wait(1800); // AE-side change arrives while pressed
      for (let i = 1; i <= 10; i++) { await mouse('mouseMoved', ki[0] + i * 10, ki[1]); await wait(16); }
      await mouse('mouseReleased', ki[0] + 100, ki[1]); await wait(1800);
      const k1 = await v(lid(2, 'ON') + 8);
      if (!(k1 > k0 + 500)) throw new Error(`slider stuck: Temperature ${k0} -> ${k1}`);
      if (!(await js('return window.__probeEl.isConnected'))) throw new Error('panel rebuilt under the cursor');
      const shownI = await js(`return [...document.querySelectorAll('.sf')].find(s => s.querySelector('.sf-lbl') && s.querySelector('.sf-lbl').textContent === 'Intensity').textContent`);
      if (shownI.indexOf('3.33') < 0) throw new Error('AE change not shown after the drag: ' + shownI);
      console.log(`ok - a slider pressed during an AE resync still drags (Temperature ${k0} -> ${Math.round(k1)}), no rebuild under the cursor, AE value shown after`);

      // Look: sliders stop at their range, the panel does not jump on toggles, Keep Original Look resets + locks
      const sfBody = lab => `[...document.querySelectorAll('.sf')].find(s => s.querySelector('.sf-lbl') && s.querySelector('.sf-lbl').textContent === ${JSON.stringify(lab)}).querySelector('.sf-body')`;
      await js(`const sw = [...document.querySelectorAll('.switch-row')].find(r => /Keep Original Look/.test(r.textContent)).querySelector('.switch'); if (sw.getAttribute('aria-checked') === 'true') sw.click()`); await wait(300);
      const fe = await js(`const b = ${sfBody('Exposure')}; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width]`);
      await wait(200);
      await mouse('mousePressed', fe[0], fe[1]);
      for (let i = 1; i <= 12; i++) { await mouse('mouseMoved', fe[0] + i * 60, fe[1]); await wait(16); } // far past the right end
      await mouse('mouseReleased', fe[0] + 720, fe[1]); await wait(900);
      const ex = await v(7); // Exposure
      if (ex !== 4) throw new Error('Exposure drag should stop at the slider end (4), got ' + ex);
      console.log('ok - dragging past a slider end stops at the end (Exposure 4.00), it does not run away');
      const scroller = `(() => { for (let n = document.getElementById('tabBody'); n; n = n.parentElement) if (n.scrollHeight > n.clientHeight + 4 && getComputedStyle(n).overflowY !== 'visible') return n; return document.scrollingElement; })()`;
      const top0 = await js(`return ${scroller}.scrollTop`);
      await js(`window.__aeCalls.length = 0; [...document.querySelectorAll('.switch-row')].find(r => /Keep Original Look/.test(r.textContent)).querySelector('.switch').click()`); await wait(1500);
      const top1 = await js(`return ${scroller}.scrollTop`);
      if (Math.abs(top1 - top0) > 2) throw new Error(`panel scrolled on toggle: ${top0} -> ${top1}`);
      const neutral = [await v(4), await v(5), await v(7), await v(8), await v(9)];
      if (JSON.stringify(neutral) !== '[1,0,0,1,1]') throw new Error('Keep Original Look did not reset the look: ' + neutral);
      const locked = await js(`return getComputedStyle(${sfBody('Exposure')}.closest('.stack')).pointerEvents`);
      if (locked !== 'none') throw new Error('look sliders not locked');
      if ((await calls()).filter(c => c.indexOf('pg_fxSet') === 0).length !== 1) throw new Error('reset must be one undo step');
      console.log(`ok - Keep Original Look resets the look in one undo step and locks the sliders; panel stays put (scroll ${top0} -> ${top1})`);
      await shot('13b_ae_keep_look');
      await js(`[...document.querySelectorAll('.switch-row')].find(r => /Keep Original Look/.test(r.textContent)).querySelector('.switch').click()`); await wait(600);
      await js(`window.__aeCalls.length = 0; const b = ${sfBody('Exposure')}; b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`); await wait(800);
      const ks = (await calls()).filter(c => /^pg_fx(Begin|End)/.test(c)).map(c => c.slice(0, 10));
      if (ks.filter(c => c === 'pg_fxBegin').length !== ks.filter(c => c === 'pg_fxEnd()').length || !ks.length) throw new Error('arrow keys left an edit open: ' + ks.join(' '));
      console.log('ok - arrow keys on a slider close every edit they open');

      // Ctrl+Z / Ctrl+Shift+Z in the panel = After Effects' own Undo / Redo, after pending edits, then a fresh read
      await js(`window.__aeCalls.length = 0; document.body.focus();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true }));
        document.getElementById('btnUndo').click()`); await wait(1200);
      const uc = (await calls()).filter(c => /^pg_(aeUndo|fxState)/.test(c)).map(c => c.slice(0, 16));
      const undos = uc.filter(c => c.indexOf('pg_aeUndo') === 0);
      if (undos.join() !== 'pg_aeUndo(false),pg_aeUndo(true),pg_aeUndo(false)') throw new Error('undo keys/buttons not sent to AE: ' + uc.join(' '));
      if (uc.lastIndexOf('pg_fxState(1, 5)') < uc.lastIndexOf(undos[2])) throw new Error('no fresh read after undo: ' + uc.join(' '));
      console.log("ok - Ctrl+Z, Ctrl+Shift+Z and the undo button run After Effects' own Undo / Redo, then re-read the effect");

      // passes: right-click menu, MP4 of one pass, ZIP of all
      const row = await center('.group .ol-row[data-tip^="Depth"]');
      await js(`document.querySelector('.group .ol-row[data-tip^="Depth"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: ${row[0]}, clientY: ${row[1]} }))`); await wait(300);
      const items = await js(`return [...document.querySelectorAll('.menu-item')].map(b => b.textContent)`);
      if (items.length !== 4) throw new Error('pass menu: ' + items.join(' | '));
      await shot('14_ae_pass_menu');
      const mp4 = path.join(out, 'depth.mp4'), zip = path.join(out, 'passes.zip');
      [mp4, zip].forEach(f => { if (fs.existsSync(f)) fs.unlinkSync(f); });
      await js(`window.__savePath = ${JSON.stringify(mp4)}; [...document.querySelectorAll('.menu-item')].find(b => /MP4/.test(b.textContent)).click()`);
      for (let i = 0; i < 100 && !fs.existsSync(mp4); i++) await wait(200);
      await wait(1500);
      if (!fs.existsSync(mp4) || fs.statSync(mp4).size < 10000) throw new Error('MP4 export missing');
      await js(`window.__savePath = ${JSON.stringify(zip)}; [...document.querySelectorAll('.tab-body .btn')].find(b => /ZIP/.test(b.textContent)).click()`);
      for (let i = 0; i < 150 && !/Saved .*passes.zip/.test(await js("return document.getElementById('status').textContent")); i++) await wait(200); // done = the panel says so
      await wait(1000);
      if (!fs.existsSync(zip)) throw new Error('ZIP export missing');
      console.log(`ok - pass menu has 4 actions; depth saved as MP4 (${(fs.statSync(mp4).size / 1e6).toFixed(1)} MB) and all passes as ZIP (${(fs.statSync(zip).size / 1e6).toFixed(1)} MB)`);
      // updates: a local "website" serving the real release bundle as version 9.9.9 (and a tampered one)
      const rel = path.join(__dirname, '..', 'dist', 'release', 'relight', 'ae');
      const feed = JSON.parse(fs.readFileSync(path.join(rel, 'latest.json'), 'utf8'));
      const srv = require('http').createServer((q, s) => {
        if (q.url.endsWith('/latest.json')) { s.setHeader('Content-Type', 'application/json'); return s.end(JSON.stringify(Object.assign({}, feed, { version: '9.9.9', notes: 'Test update' }, q.url.indexOf('/bad/') >= 0 ? { sha256: '0'.repeat(64) } : {}))); }
        const f = path.join(rel, path.basename(q.url));
        if (!fs.existsSync(f)) { s.statusCode = 404; return s.end(); }
        s.setHeader('Content-Length', fs.statSync(f).size); fs.createReadStream(f).pipe(s);
      });
      await new Promise(r => srv.listen(0, '127.0.0.1', r));
      const base = `http://127.0.0.1:${srv.address().port}`;
      try {
        await js(`window.PG_NO_ELEVATE = true; window.PG_TEST_UPDATES = true; PG.FX.update = null; await PG.aeCheckUpdate('${base}/bad/latest.json'); document.getElementById('tabBody').scrollTop = 0`); await wait(500);
        if (!(await js(`return /ASENA Relight 9\\.9\\.9/.test(document.getElementById('tabBody').textContent)`))) throw new Error('update card not shown');
        await js(`[...document.querySelectorAll('.tab-body .btn')].find(b => /Update Now/.test(b.textContent)).click()`);
        for (let i = 0; i < 150 && !/Update failed|ready/.test(await js(`return document.getElementById('status').textContent`)); i++) await wait(200);
        const bad = await js(`return document.getElementById('status').textContent`);
        if (!/damaged/.test(bad)) throw new Error('tampered download was not rejected: ' + bad);
        console.log('ok - a download whose checksum does not match the feed is rejected');
        await js(`PG.FX.update = null; await PG.aeCheckUpdate('${base}/good/latest.json')`); await wait(400);
        await shot('15_ae_update_card');
        await js(`[...document.querySelectorAll('.tab-body .btn')].find(b => /Update Now/.test(b.textContent)).click()`);
        for (let i = 0; i < 150 && !(await js('return !!(PG.FX.update && PG.FX.update.ready)')); i++) await wait(200);
        const dir = await js('return PG.FX.update && PG.FX.update.ready');
        if (!dir) throw new Error('update did not finish: ' + (await js(`return document.getElementById('status').textContent`)));
        const got = fs.statSync(dir).size, sum = require("crypto").createHash("sha256").update(fs.readFileSync(dir)).digest("hex");
        if (!/AsenaRelight-AE-Setup-9.9.9.exe$/.test(dir) || got !== feed.size || sum !== feed.sha256) throw new Error(`bad download: ${dir} ${got}`);
        console.log(`ok - the panel finds 9.9.9 on the feed, downloads the ${(got / 1e6).toFixed(0)} MB installer and verifies its SHA-256`);
        await shot('16_ae_update_ready');
      } finally { srv.close(); await js('window.PG_TEST_UPDATES = false'); }
      console.log('AE mock checks passed');
      app.exit(0);
    } catch (err) { console.error('AE_MOCK_FAIL', err.message); await shot('99_ae_fail').catch(() => {}); app.exit(1); }
    finally { try { if (linkFile) fs.unlinkSync(linkFile); } catch (e) {} }
  });
}

function selfTest(win, out, passes) {
  win.setContentSize(1600, 1000);
  fs.mkdirSync(out, { recursive: true });
  const js = code => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
  // a covered window stops painting; force a fresh paint so captures match the current state
  const shot = async name => { await wait(300); win.webContents.invalidate(); await wait(400); fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const check = (cond, msg) => { if (!cond) throw new Error('CHECK FAILED: ' + msg); console.log('ok -', msg); };
  // Real mouse input through the DevTools protocol (what Puppeteer uses): moves while held carry buttons=1, so drags are drags.
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  let held = false;
  const CDP = { mouseDown: 'mousePressed', mouseUp: 'mouseReleased', mouseMove: 'mouseMoved' };
  const mouse = (type, x, y, extra) => {
    if (type === 'mouseDown') held = true;
    const mods = ((extra && extra.modifiers) || []).reduce((m, k) => m | ({ alt: 1, ctrl: 2, meta: 4, shift: 8 }[k] || 0), 0);
    const p = dbg.sendCommand('Input.dispatchMouseEvent', { type: CDP[type], x, y, modifiers: mods,
      button: type === 'mouseMove' && !held ? 'none' : 'left', buttons: held ? 1 : 0, clickCount: type === 'mouseMove' ? 0 : 1 });
    if (type === 'mouseUp') held = false;
    return p;
  };
  async function dragPath(points, modifiers) {
    mouse('mouseDown', points[0][0], points[0][1], { modifiers });
    for (const p of points.slice(1)) { mouse('mouseMove', p[0], p[1], { modifiers }); await wait(16); }
    const l = points[points.length - 1]; mouse('mouseUp', l[0], l[1], { modifiers });
    await wait(300);
  }
  win.webContents.on('did-finish-load', async () => {
    try {
      await js('await document.fonts.ready'); await shot('01_start');

      await js(`await PG.openPasses(${JSON.stringify(passes)}); await PG.showFrame(20); PG.applyPreset(PG.PRESETS[0]);
        PG.S.selected = PG.S.rig.lights[2].id; PG.refreshAll()`);
      check(await js('return PG.S.rig.lights.length') === 3, 'three-point preset adds 3 lights');
      await shot('02_camera_three_point_spot_cone');

      await js('PG.undo()');
      check(await js('return PG.S.rig.lights.length') === 1, 'undo restores the previous rig');
      await js('PG.redo()');
      check(await js('return PG.S.rig.lights.length') === 3, 'redo re-applies the preset');

      await js(`PG.setView('3d'); PG.S.view3d.yaw = 0.75; PG.S.view3d.pitch = 0.32; PG.S.view3d.dist = 2.8; PG.draw()`);
      await shot('03_3d_view_gizmos');

      // keyframes: animate the key light across the shot, ease it, open the graph editor
      await js(`PG.setView('camera'); const id = PG.S.rig.lights[0].id; PG.S.selected = id;
        await PG.showFrame(1); PG.toggleStopwatch('L'+id+'.x'); PG.toggleStopwatch('L'+id+'.z'); PG.setValue('L'+id+'.x', 0.05); PG.setValue('L'+id+'.z', 0.2);
        await PG.showFrame(30); PG.setValue('L'+id+'.x', 0.9); PG.setValue('L'+id+'.z', 0.9);
        await PG.showFrame(48); PG.setValue('L'+id+'.x', 0.5); PG.setValue('L'+id+'.z', -0.3);
        PG.TL().selectAll(); PG.TL().ease(); PG.setTlMode('graph'); await PG.showFrame(18); PG.refreshAll()`);
      const mid = await js(`return PG.evalRig(15).lights[0].x`);
      check(mid > 0.05 && mid < 0.9, 'animated light interpolates between keys (x at f15 = ' + mid.toFixed(3) + ')');
      check(await js(`return PG.S.anim['L'+PG.S.rig.lights[0].id+'.x'].every(k => k.in === 'bezier')`), 'Easy Ease applied to all keys');
      await shot('04_keyframes_graph_editor');
      // graph editor: drag a key with the real mouse; the view must stay put so the key follows the cursor
      const before = await js(`const p = 'L'+PG.S.rig.lights[0].id+'.x'; const k = PG.S.anim[p][1];
        const hk = PG.TL().hits().find(h => h.key === k && !h.handle); const r = document.getElementById('tlCanvas').getBoundingClientRect();
        return { x: r.left + hk.x, y: r.top + hk.y, v: k.v }`);
      mouse('mouseDown', before.x, before.y);
      for (let i = 1; i <= 8; i++) { await mouse('mouseMove', before.x, before.y - i * 5); await wait(16); }
      await wait(120);
      const mid2 = await js(`const k = PG.S.anim['L'+PG.S.rig.lights[0].id+'.x'][1]; const hk = PG.TL().hits().find(h => h.key === k && !h.handle);
        const r = document.getElementById('tlCanvas').getBoundingClientRect(); return { y: r.top + hk.y, v: k.v }`);
      mouse('mouseUp', before.x, before.y - 40); await wait(200);
      check(mid2.v > before.v, `graph drag raises the key value (${before.v.toFixed(3)} -> ${mid2.v.toFixed(3)})`);
      check(Math.abs(mid2.y - (before.y - 40)) < 4, `key stays under the cursor while dragging (off by ${Math.abs(mid2.y - (before.y - 40)).toFixed(1)} px)`);
      const cv = await js(`const c = document.getElementById('tlCanvas'), b = c.parentElement.getBoundingClientRect(), r = c.getBoundingClientRect(); return [r.bottom, b.bottom]`);
      check(cv[0] <= cv[1] + 0.5, `graph canvas fits its panel (canvas bottom ${cv[0].toFixed(0)} vs panel ${cv[1].toFixed(0)})`);
      await shot('04b_graph_after_drag');

      await js(`PG.setTlMode('dope'); PG.refreshAll()`);
      await shot('05_keyframes_dope_sheet');

      // AE-style value scrub in the timeline: drag the number; animated property gets a key at the playhead
      await js(`await PG.showFrame(40)`);
      const vs = await js(`const p = 'L'+PG.S.rig.lights[0].id+'.intensity'; const el = document.querySelector('.tl-val[data-path="'+p+'"]');
        const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, v: PG.evalRig(40).lights[0].intensity }`);
      mouse('mouseDown', vs.x, vs.y);
      for (let i = 1; i <= 10; i++) { mouse('mouseMove', vs.x + i * 6, vs.y); await wait(16); }
      mouse('mouseUp', vs.x + 60, vs.y); await wait(250);
      const after = await js(`return PG.evalRig(40).lights[0].intensity`);
      check(after > vs.v + 0.3, `dragging the timeline value right raises it (${vs.v.toFixed(2)} -> ${after.toFixed(2)})`);
      const xs = await js(`const p = 'L'+PG.S.rig.lights[0].id+'.x'; const el = document.querySelector('.tl-val[data-path="'+p+'"]');
        const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`);
      mouse('mouseDown', xs.x, xs.y);
      for (let i = 1; i <= 6; i++) { mouse('mouseMove', xs.x - i * 5, xs.y); await wait(16); }
      mouse('mouseUp', xs.x - 30, xs.y); await wait(250);
      check(await js(`return PG.S.anim['L'+PG.S.rig.lights[0].id+'.x'].some(k => k.f === 40)`), 'scrubbing an animated value adds a keyframe at the playhead');
      await js('PG.undo()');
      check(await js(`return !PG.S.anim['L'+PG.S.rig.lights[0].id+'.x'].some(k => k.f === 40)`), 'one undo removes the scrub key');

      // color wheel: open from the light color field, drag on the wheel
      await js(`PG.S.selected = PG.S.rig.lights[0].id; PG.S.tab = 'light'; PG.refreshInspector()`);
      const cf = await js(`const b = document.querySelector('.cfield').getBoundingClientRect(); return [b.left + 20, b.top + b.height / 2]`);
      mouse('mouseDown', cf[0], cf[1]); mouse('mouseUp', cf[0], cf[1]); await wait(300);
      check(await js(`return !!document.querySelector('.cpick')`), 'clicking the color field opens the wheel');
      const colBefore = await js(`return PG.S.rig.lights[0].color`);
      const wr = await js(`const r = document.querySelector('.cpick-wheel').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width / 2]`);
      mouse('mouseDown', wr[0], wr[1]);
      for (let i = 1; i <= 10; i++) { mouse('mouseMove', wr[0] + wr[2] * 0.08 * i * Math.cos(2.2), wr[1] - wr[2] * 0.08 * i * Math.sin(2.2)); await wait(16); }
      mouse('mouseUp', wr[0] + wr[2] * 0.8 * Math.cos(2.2), wr[1] - wr[2] * 0.8 * Math.sin(2.2)); await wait(250);
      const colAfter = await js(`return PG.S.rig.lights[0].color`);
      check(colAfter !== colBefore, `dragging on the wheel changes the light color (${colBefore} -> ${colAfter})`);
      const vb = await js(`const r = document.querySelector('.cpick-val').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.4]`);
      mouse('mouseDown', vb[0], vb[1]); mouse('mouseUp', vb[0], vb[1]); await wait(200);
      check(await js(`const h = AsenaUI.hexToHsv(PG.S.rig.lights[0].color); return h.v > 0.55 && h.v < 0.65`), 'brightness bar sets V');
      await shot('05b_color_wheel');
      mouse('mouseDown', 700, 400); mouse('mouseUp', 700, 400); await wait(200);
      check(await js(`return !document.querySelector('.cpick')`), 'clicking outside closes the picker');

      await js(`PG.applyPreset(PG.PRESETS[2]); PG.S.tab = 'light'; PG.refreshAll()`);
      await shot('06_sun_trackball_golden_hour');

      await js(`PG.applyPreset(PG.PRESETS[3]); PG.setValue('G.fog', 0.35); PG.setValue('G.dof', 2.2); PG.setValue('G.focus', 0.85); PG.S.tab = 'effects'; PG.refreshAll()`);
      await shot('07_neon_fog_depth_of_field');

      // tooltip on a rail tool (real hover)
      const r = await js(`const b = document.querySelector('.tool[data-add=spot]').getBoundingClientRect(); return [b.left + b.width/2, b.top + b.height/2]`);
      await js(`window.__ev = []; ['pointerover','pointermove','mouseover'].forEach(t => document.addEventListener(t, e => { if (__ev.length < 12) __ev.push(t + ':' + (e.target.className && e.target.className.baseVal !== undefined ? 'svg' : e.target.className)); }, true))`);
      await mouse('mouseMove', r[0] - 30, r[1]); await wait(60);
      await mouse('mouseMove', r[0], r[1]);
      for (let i = 0; i < 30 && await js(`return document.querySelector('.tip').hidden`); i++) await wait(100); // heavy frames can delay the 420 ms timer
      const under = await js(`const e = document.elementFromPoint(${r[0]}, ${r[1]}); return (e && (e.closest('[data-tip]') || e).outerHTML.slice(0, 60)) + ' | tip hidden=' + document.querySelector('.tip').hidden + ' | events ' + __ev.join(',')`);
      check(await js(`return !document.querySelector('.tip').hidden`), 'tooltip appears on hover (' + under + ')');
      await shot('08_tooltip');
      mouse('mouseMove', 800, 500); await wait(100);

      await js('PG.openSheet()'); await shot('09_shortcut_sheet'); await js(`document.getElementById('sheet').hidden = true`);

      // matte brush with real mouse input
      await js(`PG.setTool('brush')`);
      check(await js(`return PG.S.bgMode`) === 'roto', 'choosing the brush switches the matte source to Brush');
      const ov = await js(`const b = document.getElementById('ov').getBoundingClientRect(); return [b.left, b.top, b.width, b.height]`);
      const X = f => ov[0] + ov[2] * f, Y = f => ov[1] + ov[3] * f;
      const keep = []; for (let i = 0; i <= 20; i++) keep.push([X(0.5), Y(0.2 + i * 0.03)]);
      await dragPath(keep);
      await js(`PG.setTool('erase')`);
      const rem = []; for (let i = 0; i <= 20; i++) rem.push([X(0.06), Y(0.05 + i * 0.03)]);
      await dragPath(rem);
      const rem2 = []; for (let i = 0; i <= 20; i++) rem2.push([X(0.94), Y(0.05 + i * 0.03)]);
      await dragPath(rem2);
      await wait(400);
      check(await js(`return !!PG.S.strokes[PG.S.frame]`), 'real mouse strokes land on the current frame');
      const painted = await js(`const c = PG.S.strokes[PG.S.frame], d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let keep = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 128 && d[i] < 100) keep++; return { keep, dab: Math.PI * Math.pow(PG.S.brush / 2 * devicePixelRatio * c.width / document.getElementById('ov').width, 2) }`);
      check(painted.keep > painted.dab * 6, `dragging paints a full stroke, not one dab (${painted.keep} px vs dab ${Math.round(painted.dab)} px)`);
      check(await js(`return !!PG.S.preview`), 'live matte preview appears after keep + remove strokes');
      await shot('10_matte_brush_live');

      console.log('PG_SHOTS_OK');
      app.exit(0);
    } catch (err) { console.error('PG_SHOTS_FAIL', err && err.stack || err); app.exit(1); }
  });
}
