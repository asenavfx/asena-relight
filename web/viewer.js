/* Asena Relight application: shared by the Electron app and the After Effects panel.
   Written for Chromium 74 / Node 12 (AE 2021+): no ?. or ?? here. */
/* global PassGenRelight, AsenaAnim, AsenaUI, AsenaTimeline */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const HERE = path.dirname(decodeURIComponent(new URL(location.href).pathname).replace(/^\/([A-Za-z]:)/, '$1'));
const ENGINE = window.PG_ENGINE_DIR || path.join(HERE, '..', 'engine');
const IS_AE = typeof window.__adobe_cep__ !== 'undefined';
const FFMPEG = path.join(ENGINE, 'node_modules', 'ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const PREVIEW_MAX = 1600;
const roto = require(path.join(ENGINE, 'lib', 'roto.js'));
const RL = PassGenRelight, A = AsenaAnim, U = AsenaUI;
const $ = id => document.getElementById(id);
const h = U.h, clamp = U.clamp, esc = U.esc;
const icon = id => `<svg><use href="#i-${esc(id)}"/></svg>`;
const safeColor = c => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#ffffff');

// ------------------------------------------------------------------ host adapter
const host = IS_AE ? {
  open(o) { const r = window.cep.fs.showOpenDialogEx(false, !!o.dir, o.title, '', o.exts || []); return Promise.resolve(r.data && r.data[0]); },
  save(o) { const r = window.cep.fs.showSaveDialogEx(o.title, '', o.exts || [], o.name); return Promise.resolve(r.data); },
  node() {
    const bundled = path.join(HERE, '..', 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
    return { cmd: fs.existsSync(bundled) ? bundled : 'node', env: {} };
  },
  jsx(code) { return new Promise(res => window.__adobe_cep__.evalScript(code, res)); },
} : {
  open(o) { return require('electron').ipcRenderer.invoke('open', o); },
  save(o) { return require('electron').ipcRenderer.invoke('save', o); },
  node() { return { cmd: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }; },
  reveal(p) { require('electron').ipcRenderer.invoke('reveal', p); },
  pathOf(file) { const e = require('electron'); return e.webUtils ? e.webUtils.getPathForFile(file) : file.path; },
};

// ------------------------------------------------------------------ state
const S = {
  dir: null, man: null, frame: 1, playing: false, rig: RL.defaultRig(), anim: {}, selected: null,
  view: 'camera', pass: 0, tool: 'light', tab: 'light', view3d: null, collapsed: { scene: true },
  cache: { f: 0, imgs: null }, busy: false, aeLayer: null, source: '', project: null,
  bgMode: null, strokes: {}, strokesDirty: false, low: [0, 0], brush: 24, preview: null,
};
let R = null;
try { R = new RL.Relighter($('gl')); } catch (e) { status('WebGL2 is not available: ' + e.message, 'err'); }

function status(msg, kind) { $('status').textContent = msg; $('status').title = msg; $('status').className = kind || ''; }
function setBusy(b) { S.busy = b; $('btnExport').disabled = b || !S.man; }

// ------------------------------------------------------------------ undo / redo
const undoStack = [], redoStack = [];
let editOpen = false;
function snapshot() { return JSON.stringify({ rig: S.rig, anim: S.anim, selected: S.selected }); }
function beginEdit() { if (editOpen) return; editOpen = true; undoStack.push(snapshot()); if (undoStack.length > 200) undoStack.shift(); redoStack.length = 0; syncUndo(); }
function endEdit() { editOpen = false; }
function edit(fn) { beginEdit(); fn(); endEdit(); changed(); }
function restore(json) {
  const s = JSON.parse(json);
  S.rig = s.rig; S.anim = s.anim; S.selected = s.selected;
  if (TL) TL.clearSelection();
  refreshAll();
}
function undo() { if (!undoStack.length) return; redoStack.push(snapshot()); restore(undoStack.pop()); syncUndo(); status('Undo', 'ok'); }
function redo() { if (!redoStack.length) return; undoStack.push(snapshot()); restore(redoStack.pop()); syncUndo(); status('Redo', 'ok'); }
function syncUndo() { $('btnUndo').disabled = !undoStack.length; $('btnRedo').disabled = !redoStack.length; }
$('btnUndo').onclick = undo; $('btnRedo').onclick = redo;

// ------------------------------------------------------------------ properties + animation
// [prop, label, min, max, softLo, softHi, digits, unit]
const P = {
  x: ['x', 'X', -2, 3, 0, 1, 3], y: ['y', 'Y', -2, 3, 0, 1, 3], z: ['z', 'Z', -3, 5, -1, 2, 3],
  tx: ['tx', 'X', -2, 3, 0, 1, 3], ty: ['ty', 'Y', -2, 3, 0, 1, 3], tz: ['tz', 'Z', -3, 5, -1, 2, 3],
  intensity: ['intensity', 'Intensity', 0, 50, 0, 8, 2], kelvin: ['kelvin', 'Temperature', 1000, 15000, 1500, 12000, 0, ' K'],
  radius: ['radius', 'Falloff', 0.02, 10, 0.05, 3, 2], glow: ['glow', 'Glow', 0, 3, 0, 1.5, 2],
  cone: ['cone', 'Cone Angle', 2, 89, 5, 80, 1, '\u00b0'], softness: ['softness', 'Edge Softness', 0, 1, 0, 1, 2],
  az: ['az', 'Azimuth', -360, 360, -180, 180, 1, '\u00b0'], el: ['el', 'Elevation', -90, 90, -90, 90, 1, '\u00b0'],
  original: ['original', 'Original', 0, 3, 0, 2, 2], ambient: ['ambient', 'Ambient', 0, 2, 0, 1, 2],
  exposure: ['exposure', 'Exposure', -6, 6, -3, 3, 2], contrast: ['contrast', 'Contrast', 0, 3, 0.5, 1.5, 2],
  saturation: ['saturation', 'Saturation', 0, 3, 0, 2, 2], depth: ['depth', 'Depth', 0, 2, 0, 1, 2],
  normal: ['normal', 'Normal Strength', 0, 3, 0, 2, 2], rim: ['rim', 'Rim Wrap', 0, 3, 0, 2, 2],
  camYaw: ['camYaw', 'Orbit X', -1, 1, -1, 1, 2], camPitch: ['camPitch', 'Orbit Y', -1, 1, -1, 1, 2],
  parallax: ['parallax', 'Parallax', 0, 0.5, 0, 0.3, 3], fog: ['fog', 'Fog Amount', 0, 1, 0, 1, 2],
  fogStart: ['fogStart', 'Fog Start', 0, 1, 0, 1, 2], dof: ['dof', 'Blur Amount', 0, 10, 0, 5, 2], focus: ['focus', 'Focus Depth', 0, 1, 0, 1, 2],
};
const TYPE_PROPS = {
  point: ['x', 'y', 'z', 'intensity', 'kelvin', 'radius', 'glow'],
  spot: ['x', 'y', 'z', 'tx', 'ty', 'tz', 'intensity', 'kelvin', 'radius', 'cone', 'softness', 'glow'],
  area: ['x', 'y', 'z', 'tx', 'ty', 'tz', 'intensity', 'kelvin', 'radius'],
  sun: ['az', 'el', 'intensity', 'kelvin'],
};
const SCENE_PROPS = ['original', 'ambient', 'exposure', 'contrast', 'saturation', 'depth', 'normal', 'rim', 'camYaw', 'camPitch', 'parallax', 'fog', 'fogStart', 'dof', 'focus'];
const AXIS_LABEL = { x: 'Position X', y: 'Position Y', z: 'Position Z', tx: 'Target X', ty: 'Target Y', tz: 'Target Z' };

const lightById = id => S.rig.lights.find(l => l.id === id);
function parsePath(p) { const [owner, prop] = p.split('.'); return owner === 'G' ? { obj: S.rig.global, prop } : { obj: lightById(+owner.slice(1)), prop }; }
function base(p) { const t = parsePath(p); return t.obj ? t.obj[t.prop] : 0; }
function setBase(p, v) { const t = parsePath(p); if (t.obj) t.obj[t.prop] = v; }
function keysOf(p) { return S.anim[p]; }
function valueAt(p, f) { const k = keysOf(p); return k && k.length ? A.evaluate(k, f, base(p)) : base(p); }
function setValue(p, v) { // auto-key when the property is animated (After Effects behaviour)
  const k = keysOf(p);
  if (k && k.length) A.setKey(k, S.frame, v); else setBase(p, v);
}
function evalRig(f) {
  const r = { global: Object.assign({}, S.rig.global), lights: S.rig.lights.map(l => Object.assign({}, l)) };
  Object.keys(S.anim).forEach(p => {
    const ks = S.anim[p]; if (!ks || !ks.length) return;
    const [owner, prop] = p.split('.');
    const obj = owner === 'G' ? r.global : r.lights.find(l => l.id === +owner.slice(1));
    if (obj) obj[prop] = A.evaluate(ks, f, obj[prop]);
  });
  return r;
}
function toggleStopwatch(p) {
  edit(() => {
    if (keysOf(p) && keysOf(p).length) { setBase(p, valueAt(p, S.frame)); delete S.anim[p]; }
    else { S.anim[p] = []; A.setKey(S.anim[p], S.frame, base(p)); }
  });
}
function toggleKey(p) {
  edit(() => {
    const k = keysOf(p);
    if (!k || !k.length) { S.anim[p] = []; A.setKey(S.anim[p], S.frame, base(p)); return; }
    const i = k.findIndex(x => x.f === S.frame);
    if (i >= 0) { const v = valueAt(p, S.frame); k.splice(i, 1); if (!k.length) { delete S.anim[p]; setBase(p, v); } }
    else A.setKey(k, S.frame, valueAt(p, S.frame));
  });
}
function keyState(p) { const k = keysOf(p); if (!k || !k.length) return 'none-on'; return k.some(x => x.f === S.frame) ? 'onkey' : 'animated'; }

// ------------------------------------------------------------------ passgen process
function runPassgen(args, onMsg) {
  return new Promise((resolve, reject) => {
    const n = host.node();
    const p = spawn(n.cmd, [path.join(ENGINE, 'passgen.js')].concat(args), { env: Object.assign({}, process.env, n.env), windowsHide: true });
    let buf = '', last = {}, err = '';
    p.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try { last = JSON.parse(line); onMsg(last); } catch (e) { /* not a progress line */ }
      }
    });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => reject(new Error(`Could not start Node (${n.cmd}): ${e.message}`)));
    p.on('close', code => (code || last.stage === 'error') ? reject(new Error(last.message || err.trim() || `Engine exited with code ${code}`)) : resolve(last));
  });
}
function jobShow(t) { $('jobTitle').textContent = t; jobUpdate(0, '', '', ''); $('job').hidden = false; }
function jobUpdate(frac, count, detail, rate) { $('jobBar').style.width = Math.round(frac * 100) + '%'; $('jobCount').textContent = count; $('jobDetail').textContent = detail; $('jobRate').textContent = rate; }
function jobHide() { $('job').hidden = true; }

async function generate(video, outDir, extraArgs) {
  setBusy(true); jobShow('Generating passes');
  S.source = path.basename(video);
  try {
    await runPassgen(['generate', video, '-o', outDir].concat(extraArgs || []), m => {
      if (m.stage === 'load') jobUpdate(0, '', `${m.width} \u00d7 ${m.height} \u00b7 ${fpsLabel(m.fps)} fps \u00b7 loading models`, '');
      if (m.stage === 'roto') jobUpdate(m.frame / m.of * 0.3, `Matte ${m.frame} / ${m.of}`, 'Propagating matte', '');
      if (m.stage === 'frame') jobUpdate(m.frame / m.of, `${m.frame} / ${m.of}`, 'Depth, normals, materials', `${m.fps} fps`);
    });
    jobHide();
    await openPasses(outDir);
  } catch (e) { jobHide(); status(e.message, 'err'); }
  setBusy(false);
}

// ------------------------------------------------------------------ loading
const VIEWS = [['Lit', 0], null, ['Source', 1], ['Base Color', 2], ['Normal', 3], ['Depth', 4], ['Roughness', 5], ['Specular', 6], ['Metallic', 7], ['Alpha', 8]];
function fpsLabel(f) { return Math.abs(f - Math.round(f)) < 0.01 ? String(Math.round(f)) : f.toFixed(3); }

async function openPasses(p) {
  const dir = fs.statSync(p).isDirectory() ? p : path.dirname(p);
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  if (man.format !== 'passgen/1') throw new Error('Not an Asena Relight pass folder (manifest.json missing or unknown format).');
  Object.keys(man.passes || {}).forEach(k => { // every pass path must stay inside the pass folder
    const p = man.passes[k], rel = typeof p === 'string' ? path.relative(dir, path.resolve(dir, p)) : '';
    if (!rel || rel.split(/[\\/]/)[0] === '..' || path.isAbsolute(rel)) throw new Error(`Unsafe pass path in manifest.json: ${k}`);
  });
  if (S.dir !== dir) { S.strokes = {}; S.strokesDirty = false; }
  S.dir = dir; S.man = man; S.frame = Math.min(S.frame, man.frames) || 1; S.cache = { f: 0, imgs: null };
  S.rig.global.useAlpha = !!man.has_alpha;
  S.bgMode = man.alpha_source || (man.has_alpha ? 'keep' : 'ignore');
  S.low = roto.lowSize(man.width, man.height); S.preview = null;
  S.view3d = { yaw: 0.55, pitch: 0.28, dist: 2.6, target: [man.width / man.height / 2, 0.5, 0.1] };
  $('app').classList.remove('idle');
  $('empty').hidden = true; $('wrap').hidden = false; $('passbar').hidden = false; $('hud').hidden = false;
  ['btnPlay', 'btnPrev', 'btnNext', 'btnExport'].forEach(id => { $(id).disabled = false; });
  const name = man.source || S.source || path.basename(dir);
  $('crumb').innerHTML = '';
  $('crumb').append(h('span', 'file', esc(name)), h('span', 'tag', esc(`${man.width}\u00d7${man.height}`)), h('span', 'tag', esc(`${fpsLabel(man.fps)} fps`)), h('span', 'tag', esc(`${man.frames} fr`)));
  if (man.has_alpha) $('crumb').append(h('span', 'tag hot', 'ALPHA'));
  if (!S.rig.lights.length && !IS_AE) addLight('point', true); // in AE the lights are AE light layers
  buildPassbar(); layout(); syncBrushTools(); refreshAll();
  await showFrame(S.frame);
  status(`Loaded ${name} \u00b7 ${man.frames} frames`, 'ok');
}

function buildPassbar() {
  const bar = $('passbar'); bar.innerHTML = '';
  VIEWS.forEach(v => {
    if (!v) { bar.append(h('span', 'sep')); return; }
    const b = h('button', S.pass === v[1] ? 'on' : '', v[0]);
    b.setAttribute('role', 'tab');
    b.onclick = () => { S.pass = v[1]; buildPassbar(); draw(); };
    bar.append(b);
  });
}
function framePath(pass, f) { return path.join(S.dir, S.man.passes[pass].replace('%05d', String(f).padStart(5, '0'))); }

async function loadFrame(f) {
  if (S.cache.f === f) return S.cache.imgs;
  const imgs = {};
  await Promise.all(RL.PASSES.map(async p => {
    if (!S.man.passes[p]) return;
    const buf = await fs.promises.readFile(framePath(p, f));
    // WebGL ignores UNPACK_FLIP_Y for ImageBitmaps, so flip at decode (uv.y = 0 is the bottom row)
    imgs[p] = await createImageBitmap(new Blob([buf], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'flipY' });
  }));
  if (S.cache.imgs) Object.values(S.cache.imgs).forEach(b => b.close());
  S.cache = { f, imgs };
  return imgs;
}

function timecode(f) {
  const fps = Math.round(S.man.fps) || 24, i = f - 1, ff = i % fps, s = Math.floor(i / fps), p2 = n => String(n).padStart(2, '0');
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}:${p2(ff)}`;
}

let frameReq = 0;
async function showFrame(f) {
  f = clamp(Math.round(f), 1, S.man.frames);
  S.frame = f;
  const req = ++frameReq;
  $('tc').textContent = timecode(f);
  $('frameLbl').textContent = `${f} / ${S.man.frames}`;
  refreshFields(); if (TL) TL.render();
  const imgs = await loadFrame(f);
  if (req !== frameReq) return; // a newer frame was requested while decoding
  R.setFrame(imgs);
  S.preview = null;
  if (isBrushing()) await updateRotoPreview();
  draw();
}

// ------------------------------------------------------------------ render + layout
let raf = 0, lastMvp = null;
function previewSize() { const s = Math.min(1, PREVIEW_MAX / Math.max(S.man.width, S.man.height)); return [Math.round(S.man.width * s), Math.round(S.man.height * s)]; }
function draw() {
  if (raf || !S.man || !R) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const rig = evalRig(S.frame);
    const [pw, ph] = previewSize();
    R.renderShot(rig, pw, ph, isBrushing() ? 1 : S.pass); // brush paints over the clean, uncut source
    const wrap = $('wrap'), d = devicePixelRatio;
    if (S.view === '3d') {
      lastMvp = R.present3D(rig, Math.round(wrap.clientWidth * d), Math.round(wrap.clientHeight * d), S.view3d);
    } else { R.present(pw, ph); lastMvp = null; }
    drawOverlay(rig);
  });
}
function layout() {
  if (!S.man) return;
  const st = $('stage').getBoundingClientRect(), wrap = $('wrap');
  const insp = $('inspector').getBoundingClientRect();
  const narrow = st.width < 900;
  const left = 72, right = narrow ? 12 : insp.width + 28, top = 54, bottom = 50;
  if (S.view === '3d') {
    Object.assign(wrap.style, { left: '0px', top: '0px', width: st.width + 'px', height: st.height + 'px' });
    wrap.classList.remove('shot');
  } else {
    const aw = st.width - left - right, ah = (narrow ? st.height * 0.54 : st.height) - top - bottom, a = S.man.width / S.man.height;
    let w = aw, ht = w / a;
    if (ht > ah) { ht = ah; w = ht * a; }
    Object.assign(wrap.style, { left: (left + (aw - w) / 2) + 'px', top: (top + (ah - ht) / 2) + 'px', width: w + 'px', height: ht + 'px' });
    wrap.classList.add('shot');
  }
  $('ov').width = Math.round(wrap.clientWidth * devicePixelRatio); $('ov').height = Math.round(wrap.clientHeight * devicePixelRatio);
  draw();
}
new ResizeObserver(layout).observe($('stage'));

// ------------------------------------------------------------------ gizmos
let hits = [];
function projector() {
  const c = $('ov'), W = c.width, H = c.height, aspect = S.man.width / S.man.height;
  if (lastMvp) return p => RL.project(lastMvp, p, W, H);
  return p => [p[0] / aspect * W, (1 - p[1]) * H, 1]; // camera view: orthographic front
}
function basis(dir) { // two unit vectors perpendicular to dir
  const up = Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  let u = [dir[1] * up[2] - dir[2] * up[1], dir[2] * up[0] - dir[0] * up[2], dir[0] * up[1] - dir[1] * up[0]];
  let m = Math.hypot(u[0], u[1], u[2]); u = u.map(x => x / m);
  const v = [dir[1] * u[2] - dir[2] * u[1], dir[2] * u[0] - dir[0] * u[2], dir[0] * u[1] - dir[1] * u[0]];
  return [u, v];
}
const add3 = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];

function drawOverlay(rig) {
  const c = $('ov'), g = c.getContext('2d'), d = devicePixelRatio;
  g.clearRect(0, 0, c.width, c.height); hits = [];
  if (!S.man || S.pass !== 0) return;
  if (isBrushing()) { drawRotoOverlay(g, c); return; }
  rig = rig || evalRig(S.frame);
  const pr = projector(), aspect = S.man.width / S.man.height, center = [aspect / 2, 0.5, 0];
  const line = (a, b, col, w, dash) => {
    const A1 = pr(a), B1 = pr(b); if (!A1 || !B1) return;
    g.beginPath(); g.setLineDash(dash || []); g.moveTo(A1[0], A1[1]); g.lineTo(B1[0], B1[1]);
    g.strokeStyle = col; g.lineWidth = (w || 1.2) * d; g.stroke(); g.setLineDash([]);
  };
  const poly = (pts, col, w, fill) => {
    const s = pts.map(pr); if (s.some(x => !x)) return;
    g.beginPath(); s.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath();
    if (fill) { g.fillStyle = fill; g.fill(); }
    g.strokeStyle = col; g.lineWidth = (w || 1.2) * d; g.stroke();
  };
  if (lastMvp) { // 3D view: frame outline + ground grid for orientation
    poly([[0, 0, 0], [aspect, 0, 0], [aspect, 1, 0], [0, 1, 0]], 'rgba(255,255,255,.18)', 1);
    for (let i = 1; i < 8; i++) {
      line([-0.6, -0.02, -1 + i * 0.25], [aspect + 0.6, -0.02, -1 + i * 0.25], 'rgba(255,255,255,.05)', 1);
      line([-0.6 + i * (aspect + 1.2) / 8, -0.02, -1], [-0.6 + i * (aspect + 1.2) / 8, -0.02, 1], 'rgba(255,255,255,.05)', 1);
    }
  }
  rig.lights.forEach(l => {
    const sel = l.id === S.selected, off = l.on === false;
    const wl = RL.lightWorld(l, aspect), rgb = RL.lightRGB(l), glowCol = `rgba(${rgb.map(v => Math.round(Math.min(1, v) * 255)).join(',')},`;
    const col = glowCol + (off ? '.35)' : '1)'); // dot shows colour x temperature
    const edge = sel ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.55)';
    g.globalAlpha = off ? 0.45 : 1;
    if (l.type === 'sun') {
      const hp = add3(center, wl.dir, lastMvp ? 1.1 : 0.42);
      if (!lastMvp) hp[2] = 0;
      for (let i = -2; i <= 2; i++) { // parallel rays toward the shot
        const [u] = basis(wl.dir), o = add3(hp, u, i * 0.06);
        line(o, add3(o, wl.dir, -0.35), glowCol + '.5)', 1.2, [4 * d, 4 * d]);
      }
      const s = pr(hp);
      if (s) {
        halo(g, s, glowCol, 30 * d);
        g.beginPath(); g.arc(s[0], s[1], 9 * d, 0, Math.PI * 2); g.fillStyle = col; g.fill(); g.lineWidth = 2 * d; g.strokeStyle = edge; g.stroke();
        for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; g.beginPath(); g.moveTo(s[0] + Math.cos(a) * 12 * d, s[1] + Math.sin(a) * 12 * d); g.lineTo(s[0] + Math.cos(a) * 16 * d, s[1] + Math.sin(a) * 16 * d); g.stroke(); }
        if (wl.dir[2] < 0 && !lastMvp) { g.setLineDash([2 * d, 2 * d]); g.beginPath(); g.arc(s[0], s[1], 20 * d, 0, Math.PI * 2); g.stroke(); g.setLineDash([]); } // behind the subject
        hits.push({ x: s[0], y: s[1], kind: 'sun', l, r: 18 * d });
        if (sel) label(g, s, l.name + (wl.dir[2] < 0 ? '  (behind)' : ''), d);
      }
      g.globalAlpha = 1;
      return;
    }
    if (lastMvp) { // drop line to the ground plane shows height in space
      line(wl.pos, [wl.pos[0], -0.02, wl.pos[2]], 'rgba(255,255,255,.22)', 1, [3 * d, 3 * d]);
      const gp = pr([wl.pos[0], -0.02, wl.pos[2]]);
      if (gp) { g.beginPath(); g.ellipse(gp[0], gp[1], 7 * d, 3 * d, 0, 0, Math.PI * 2); g.strokeStyle = 'rgba(255,255,255,.3)'; g.lineWidth = 1 * d; g.stroke(); }
    }
    if ((l.type === 'spot' || l.type === 'area') && (sel || lastMvp)) { // camera view: cone only on the selected light
      line(wl.pos, wl.tgt, glowCol + '.75)', 1.3, [5 * d, 4 * d]);
      const dist = Math.hypot(wl.tgt[0] - wl.pos[0], wl.tgt[1] - wl.pos[1], wl.tgt[2] - wl.pos[2]);
      const [u, v] = basis(wl.dir);
      if (l.type === 'spot') { // the actual cone: rim circle at the target distance + four edges
        const r = dist * Math.tan((l.cone || 30) * Math.PI / 180), rimC = add3(wl.pos, wl.dir, dist), pts = [];
        for (let i = 0; i < 40; i++) { const a = i / 40 * Math.PI * 2; pts.push(add3(add3(rimC, u, Math.cos(a) * r), v, Math.sin(a) * r)); }
        poly(pts, glowCol + '.9)', 1.4, glowCol + '.07)');
        [0, 10, 20, 30].forEach(i => line(wl.pos, pts[i], glowCol + '.6)', 1.1));
        const ir = dist * Math.tan((l.cone || 30) * (1 - (l.softness === undefined ? 0.3 : l.softness)) * Math.PI / 180), inner = [];
        for (let i = 0; i < 40; i++) { const a = i / 40 * Math.PI * 2; inner.push(add3(add3(rimC, u, Math.cos(a) * ir), v, Math.sin(a) * ir)); }
        poly(inner, glowCol + '.35)', 1);
      } else { // area: oriented rectangle facing its target
        const s = Math.max(0.05, l.radius * 0.25);
        poly([add3(add3(wl.pos, u, -s), v, -s * 0.6), add3(add3(wl.pos, u, s), v, -s * 0.6), add3(add3(wl.pos, u, s), v, s * 0.6), add3(add3(wl.pos, u, -s), v, s * 0.6)],
          glowCol + '.95)', 1.6, glowCol + '.18)');
        line(wl.pos, add3(wl.pos, wl.dir, 0.15), glowCol + '.9)', 2);
      }
      const ts = pr(wl.tgt);
      if (ts) {
        g.fillStyle = '#0d0f13'; g.strokeStyle = sel ? '#ffffff' : 'rgba(255,255,255,.8)'; g.lineWidth = 1.5 * d;
        g.beginPath(); g.moveTo(ts[0], ts[1] - 6 * d); g.lineTo(ts[0] + 6 * d, ts[1]); g.lineTo(ts[0], ts[1] + 6 * d); g.lineTo(ts[0] - 6 * d, ts[1]); g.closePath(); g.fill(); g.stroke();
        g.beginPath(); g.moveTo(ts[0] - 10 * d, ts[1]); g.lineTo(ts[0] - 7 * d, ts[1]); g.moveTo(ts[0] + 7 * d, ts[1]); g.lineTo(ts[0] + 10 * d, ts[1]); g.stroke();
        hits.push({ x: ts[0], y: ts[1], kind: 'target', l, r: 10 * d });
      }
    }
    const s = pr(wl.pos);
    if (!s) { g.globalAlpha = 1; return; }
    const scale = lastMvp ? clamp(2.2 / s[2], 0.6, 1.8) : 1;
    halo(g, s, glowCol, 34 * d * scale);
    g.beginPath(); g.arc(s[0], s[1], 7.5 * d * scale, 0, Math.PI * 2); g.fillStyle = col; g.fill(); g.lineWidth = 2 * d; g.strokeStyle = edge; g.stroke();
    if (sel) { g.beginPath(); g.arc(s[0], s[1], 13 * d * scale, 0, Math.PI * 2); g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = 1.2 * d; g.stroke(); }
    if (!lastMvp && l.z < 0) { g.setLineDash([2 * d, 3 * d]); g.beginPath(); g.arc(s[0], s[1], 18 * d, 0, Math.PI * 2); g.strokeStyle = 'rgba(255,255,255,.6)'; g.stroke(); g.setLineDash([]); }
    hits.push({ x: s[0], y: s[1], kind: 'light', l, r: 16 * d });
    if (sel) label(g, s, `${l.name}  ${l.z < 0 ? 'behind' : 'z ' + l.z.toFixed(2)}`, d);
    g.globalAlpha = 1;
  });
}
function halo(g, s, glowCol, r) {
  const gr = g.createRadialGradient(s[0], s[1], 0, s[0], s[1], r);
  gr.addColorStop(0, glowCol + '.45)'); gr.addColorStop(1, glowCol + '0)');
  g.fillStyle = gr; g.beginPath(); g.arc(s[0], s[1], r, 0, Math.PI * 2); g.fill();
}
function label(g, s, text, d) {
  g.font = `600 ${11 * d}px Inter, sans-serif`;
  const tw = g.measureText(text).width + 14 * d, lx = s[0] + 18 * d, ly = s[1] - 10 * d;
  g.fillStyle = 'rgba(12,14,18,.92)'; roundRect(g, lx, ly, tw, 20 * d, 6 * d); g.fill();
  g.strokeStyle = 'rgba(255,255,255,.45)'; g.lineWidth = 1 * d; g.stroke();
  g.fillStyle = '#eceef2'; g.textBaseline = 'middle'; g.fillText(text, lx + 7 * d, ly + 10 * d);
}
function roundRect(g, x, y, w, ht, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + ht, r); g.arcTo(x + w, y + ht, x, y + ht, r); g.arcTo(x, y + ht, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function hexA(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; }

// ------------------------------------------------------------------ viewport interaction
let drag = null;
function local(e) { const r = $('ov').getBoundingClientRect(), d = devicePixelRatio; return { x: (e.clientX - r.left) * d, y: (e.clientY - r.top) * d, w: r.width * d, h: r.height * d }; }
function viewBasis() {
  const v = S.view3d, cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), cp = Math.cos(v.pitch), sp = Math.sin(v.pitch);
  return { right: [cy, 0, -sy], up: [-sp * sy, cp, -sp * cy] };
}
function pxPerUnit(p, axis) { const pr = projector(), a = pr(p), b = pr(add3(p, axis, 0.05)); return a && b ? Math.max(1e-3, Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.05) : 500; }

$('ov').addEventListener('pointerdown', e => {
  if (!S.man) return;
  const p = local(e);
  $('ov').setPointerCapture(e.pointerId);
  if (isBrushing()) { drag = { brush: true, last: null }; beginStroke(); paint(p, e.altKey); return; }
  const navOrbit = e.button === 1 || (e.altKey && e.button === 0) || S.tool === 'orbit';
  if (S.view === '3d' && navOrbit) { drag = { nav: e.shiftKey || e.button === 1 && e.shiftKey ? 'pan' : 'orbit', x: e.clientX, y: e.clientY, v: Object.assign({}, S.view3d, { target: S.view3d.target.slice() }) }; return; }
  if (S.view === 'camera' && S.tool === 'orbit') { beginEdit(); drag = { camOrbit: true, x: e.clientX, y: e.clientY, yaw: valueAt('G.camYaw', S.frame), pitch: valueAt('G.camPitch', S.frame) }; return; }
  const hit = hits.slice().reverse().find(hk => Math.hypot(hk.x - p.x, hk.y - p.y) < hk.r);
  if (!hit) {
    if (S.view === '3d') { drag = { nav: 'orbit', x: e.clientX, y: e.clientY, v: Object.assign({}, S.view3d, { target: S.view3d.target.slice() }) }; return; }
    return;
  }
  if (S.selected !== hit.l.id) { S.selected = hit.l.id; refreshInspector(); if (TL) TL.render(); }
  beginEdit();
  drag = { gizmo: hit.kind, id: hit.l.id, x: p.x, y: p.y, start: evalRig(S.frame).lights.find(l => l.id === hit.l.id) };
});
$('ov').addEventListener('pointermove', e => {
  if (!drag) return;
  if (drag.brush) { paint(local(e), e.altKey); return; }
  if (drag.nav) {
    const v = S.view3d, dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (drag.nav === 'orbit') { v.yaw = drag.v.yaw - dx * 0.008; v.pitch = clamp(drag.v.pitch + dy * 0.008, -1.45, 1.45); }
    else { const b = viewBasis(), k = v.dist * 0.0016; v.target = add3(add3(drag.v.target, b.right, -dx * k), b.up, dy * k); }
    draw(); return;
  }
  if (drag.camOrbit) {
    const r = $('ov').getBoundingClientRect();
    setValue('G.camYaw', clamp(drag.yaw + (e.clientX - drag.x) / r.width * 2, -1, 1));
    setValue('G.camPitch', clamp(drag.pitch - (e.clientY - drag.y) / r.height * 2, -1, 1));
    changed(); return;
  }
  if (drag.gizmo) moveGizmo(drag, local(e));
});
$('ov').addEventListener('pointerup', () => {
  const d = drag; drag = null;
  if (!d) return;
  if (d.brush) { renderKeys(); refreshInspector(); updateRotoPreview().then(draw); }
  if (d.gizmo || d.camOrbit) { endEdit(); changed(); }
});
$('ov').addEventListener('wheel', e => {
  e.preventDefault();
  if (S.view === '3d' && !(e.ctrlKey && S.selected)) { S.view3d.dist = clamp(S.view3d.dist * (e.deltaY > 0 ? 1.1 : 0.9), 0.4, 12); draw(); return; }
  const l = lightById(S.selected); if (!l || l.type === 'sun') return;
  edit(() => setValue(`L${l.id}.z`, clamp(valueAt(`L${l.id}.z`, S.frame) + (e.deltaY < 0 ? 0.05 : -0.05), -3, 5)));
}, { passive: false });

function moveGizmo(d, p) {
  const l = lightById(d.id), aspect = S.man.width / S.man.height, s = d.start, pre = `L${l.id}.`;
  const dx = p.x - d.x, dy = p.y - d.y;
  if (d.gizmo === 'sun') {
    let dir;
    if (S.view === '3d') {
      const b = viewBasis(), start = RL.lightWorld(s, aspect).dir, k = pxPerUnit([aspect / 2, 0.5, 0], b.right);
      dir = add3(add3(add3([0, 0, 0], start, 1.1), b.right, dx / k), b.up, -dy / k);
    } else { // front trackball: screen offset sets x/y, z keeps its hemisphere
      const r = 0.42 * Math.min(p.w, p.h), cx = p.w / 2, cy = p.h / 2;
      let x = (p.x - cx) / r, y = -(p.y - cy) / r; const m = Math.hypot(x, y);
      if (m > 1) { x /= m; y /= m; }
      const back = RL.lightWorld(s, aspect).dir[2] < 0;
      dir = [x, y, (back ? -1 : 1) * Math.sqrt(Math.max(0, 1 - x * x - y * y))];
    }
    const m = Math.hypot(dir[0], dir[1], dir[2]) || 1; dir = dir.map(v => v / m);
    setValue(pre + 'el', Math.asin(clamp(dir[1], -1, 1)) * 180 / Math.PI);
    setValue(pre + 'az', Math.atan2(dir[0], dir[2]) * 180 / Math.PI);
  } else {
    const tgt = d.gizmo === 'target', kx = tgt ? 'tx' : 'x', ky = tgt ? 'ty' : 'y', kz = tgt ? 'tz' : 'z';
    if (S.view === '3d') {
      const b = viewBasis(), wp = tgt ? RL.lightWorld(s, aspect).tgt : RL.lightWorld(s, aspect).pos, k = pxPerUnit(wp, b.right);
      const w = add3(add3([0, 0, 0], b.right, dx / k), b.up, -dy / k);
      setValue(pre + kx, (s[kx] === undefined ? 0.5 : s[kx]) + w[0] / aspect);
      setValue(pre + ky, (s[ky] === undefined ? 0.5 : s[ky]) + w[1]);
      setValue(pre + kz, (s[kz] || 0) + w[2]);
    } else {
      setValue(pre + kx, clamp(p.x / p.w, -1, 2));
      setValue(pre + ky, clamp(1 - p.y / p.h, -1, 2));
    }
  }
  changed();
}

// ------------------------------------------------------------------ tools + view
const TOOL_INFO = {
  light: ['Select', 'Drag lights and target handles \u00b7 Scroll: light depth'],
  orbit: ['Orbit', 'Drag to orbit \u00b7 F to reset'],
  brush: ['Matte Brush \u00b7 Keep', 'Paint areas to keep \u00b7 Alt: remove'],
  erase: ['Matte Brush \u00b7 Remove', 'Paint areas to remove \u00b7 Alt: keep'],
};
function setTool(t) {
  if ((t === 'brush' || t === 'erase') && S.man) {
    if (S.bgMode !== 'roto') { S.bgMode = 'roto'; syncBrushTools(); }
    if (S.view !== 'camera') setView('camera');
    if (S.pass) { S.pass = 0; buildPassbar(); }
    S.tab = 'matte'; refreshInspector();
  }
  S.tool = t;
  document.querySelectorAll('.tool[data-tool]').forEach(x => x.classList.toggle('sel', x.dataset.tool === t));
  const info = TOOL_INFO[t];
  $('hudTool').textContent = info[0];
  $('hudHint').textContent = S.view === '3d' && t === 'light' ? 'Drag gizmos \u00b7 Drag empty space to orbit \u00b7 Shift+drag to pan \u00b7 Scroll to zoom' : info[1];
  $('ov').style.cursor = t === 'orbit' ? 'grab' : (t === 'brush' || t === 'erase') ? 'crosshair' : 'default';
  if (isBrushing() && !S.preview) updateRotoPreview().then(draw);
  draw();
}
document.querySelectorAll('.tool[data-tool]').forEach(b => { b.onclick = () => setTool(b.dataset.tool); });
document.querySelectorAll('.tool[data-add]').forEach(b => { b.onclick = () => addLight(b.dataset.add); });
function setView(v) {
  S.view = v;
  document.querySelectorAll('#viewSeg button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  if (v === '3d' && (S.tool === 'brush' || S.tool === 'erase')) S.tool = 'light';
  setTool(S.tool); layout();
}
document.querySelectorAll('#viewSeg button').forEach(b => { b.onclick = () => setView(b.dataset.view); });
function frameView() {
  if (!S.man) return;
  if (S.view === '3d') S.view3d = { yaw: 0.55, pitch: 0.28, dist: 2.6, target: [S.man.width / S.man.height / 2, 0.5, 0.1] };
  else edit(() => { setValue('G.camYaw', 0); setValue('G.camPitch', 0); });
  draw();
}
$('btnFrame').onclick = frameView;

// ------------------------------------------------------------------ lights
const NAMES = ['Key', 'Fill', 'Rim', 'Kicker', 'Accent'];
let nextId = 1;
function newLight(type, o) {
  const n = S.rig.lights.length;
  const l = Object.assign({ id: nextId++, name: NAMES[n] || `Light ${n + 1}`, type, x: 0.22, y: 0.78, z: 0.6, tx: 0.5, ty: 0.5, tz: 0,
    az: -35, el: 30, color: '#ffffff', kelvin: 5200, intensity: type === 'sun' ? 1.2 : 2, radius: type === 'area' ? 1.2 : 0.8,
    cone: 28, softness: 0.35, glow: 0, shadows: true, on: true }, o || {});
  return l;
}
function addLight(type, silent) {
  if (!S.man && !silent) return;
  if (S.rig.lights.length >= RL.MAX_LIGHTS) return status(`A shot holds up to ${RL.MAX_LIGHTS} lights.`, 'err');
  const fn = () => { const l = newLight(type); S.rig.lights.push(l); S.selected = l.id; S.tab = 'light'; };
  if (silent) fn(); else { edit(fn); status(`Added ${type} light`, 'ok'); }
}
function deleteLight(id) {
  edit(() => {
    S.rig.lights = S.rig.lights.filter(l => l.id !== id);
    Object.keys(S.anim).forEach(p => { if (p.indexOf(`L${id}.`) === 0) delete S.anim[p]; });
    if (S.selected === id) S.selected = S.rig.lights.length ? S.rig.lights[0].id : null;
  });
}
function duplicateLight(id) {
  const src = lightById(id); if (!src || S.rig.lights.length >= RL.MAX_LIGHTS) return;
  edit(() => {
    const l = Object.assign({}, src, { id: nextId++, name: src.name + ' Copy', x: src.x + 0.05 });
    S.rig.lights.push(l); S.selected = l.id;
    Object.keys(S.anim).forEach(p => { if (p.indexOf(`L${id}.`) === 0) S.anim[`L${l.id}.` + p.split('.')[1]] = A.clone(S.anim[p]); });
  });
}

const PRESETS = [
  { name: 'Three-Point', bg: 'radial-gradient(circle at 25% 30%, #ffb070, transparent 55%), radial-gradient(circle at 85% 60%, #7fa8ff, transparent 50%)',
    global: { original: 0.65 },
    lights: () => [newLight('point', { name: 'Key', x: 0.18, y: 0.78, z: 0.7, kelvin: 4300, intensity: 2.4 }),
      newLight('point', { name: 'Fill', x: 0.86, y: 0.55, z: 0.6, kelvin: 8000, intensity: 0.9 }),
      newLight('spot', { name: 'Rim', x: 0.55, y: 0.95, z: -0.35, tx: 0.5, ty: 0.55, kelvin: 6500, intensity: 3.5, cone: 45 })] },
  { name: 'Rim Only', bg: 'radial-gradient(circle at 10% 50%, #9fc0ff, transparent 45%), radial-gradient(circle at 90% 50%, #ffc48a, transparent 45%)',
    global: { original: 0.55 },
    lights: () => [newLight('point', { name: 'Rim Left', x: 0.05, y: 0.6, z: -0.4, kelvin: 9000, intensity: 4 }),
      newLight('point', { name: 'Rim Right', x: 0.95, y: 0.6, z: -0.4, kelvin: 3800, intensity: 4 })] },
  { name: 'Golden Hour', bg: 'linear-gradient(160deg, #ffcf7a, #ff7a3d 45%, #2a1a3a)',
    global: { original: 0.5, ambient: 0.12, ambientColor: '#6f86c8' },
    lights: () => [newLight('sun', { name: 'Sun', az: -62, el: 12, kelvin: 2900, intensity: 1.6 })] },
  { name: 'Neon Night', bg: 'linear-gradient(120deg, #ff3fb4, #2a1240 50%, #22e1ff)',
    global: { original: 0.4, exposure: -0.1 },
    lights: () => [newLight('point', { name: 'Magenta', x: 0.08, y: 0.55, z: 0.35, color: '#ff4fc8', kelvin: 6500, intensity: 4, glow: 0.6 }),
      newLight('point', { name: 'Cyan', x: 0.92, y: 0.45, z: 0.35, color: '#3fe3ff', kelvin: 6500, intensity: 4, glow: 0.6 })] },
  { name: 'Moonlight', bg: 'radial-gradient(circle at 70% 20%, #cfe0ff, #3a4f80 40%, #0b1020)',
    global: { original: 0.6, exposure: -0.5, ambient: 0.1, ambientColor: '#5872b8', saturation: 0.75 },
    lights: () => [newLight('sun', { name: 'Moon', az: 30, el: 42, kelvin: 9500, intensity: 1.1 })] },
  { name: 'Overhead', bg: 'radial-gradient(ellipse at 50% 0%, #fff3dc, transparent 60%)',
    global: { original: 0.55 },
    lights: () => [newLight('spot', { name: 'Top', x: 0.5, y: 1.1, z: 0.4, tx: 0.5, ty: 0.45, kelvin: 5600, intensity: 4, cone: 34, softness: 0.5 })] },
];
function applyPreset(pr) {
  edit(() => {
    Object.keys(S.anim).forEach(p => { if (p[0] === 'L') delete S.anim[p]; });
    S.rig.lights = pr.lights();
    Object.assign(S.rig.global, { original: 1, ambient: 0, ambientColor: '#ffffff', exposure: 0, saturation: 1 }, pr.global || {});
    S.selected = S.rig.lights[0].id;
  });
  status(`Applied ${pr.name}`, 'ok');
}

// ------------------------------------------------------------------ inspector
let fields = [];
function refreshFields() { fields.forEach(f => f.refresh()); }
function field(parent, p, opts) {
  const d = P[p.split('.')[1]];
  const sf = U.ScrubField(Object.assign({
    label: d[1], min: d[2], max: d[3], soft: [d[4], d[5]], digits: d[6], unit: d[7],
    get: () => valueAt(p, S.frame),
    set: v => { setValue(p, v); changed(true); },
    onStart: beginEdit, onEnd: () => { endEdit(); changed(); },
    key: { state: () => keyState(p), toggle: () => toggleStopwatch(p) },
  }, opts || {}));
  sf.el.querySelector('.kf').addEventListener('click', e => { if (e.shiftKey) { e.stopPropagation(); toggleKey(p); } });
  fields.push(sf); parent.append(sf.el);
  return sf;
}
function xyz(parent, pre, keys, title) {
  parent.append(h('div', 'group-title', title));
  const row = h('div', 'row3');
  keys.forEach(k => field(row, pre + k, { label: k.slice(-1).toUpperCase() }));
  parent.append(row);
}
function switchRow(parent, label, get, set, tip) {
  const row = h('div', 'switch-row', `<span>${label}</span>`);
  const sw = h('button', 'switch'); sw.setAttribute('role', 'switch'); sw.setAttribute('aria-label', label);
  if (tip) row.dataset.tip = tip;
  const refresh = () => sw.setAttribute('aria-checked', String(!!get()));
  sw.onclick = () => { edit(() => set(!get())); refresh(); };
  refresh(); fields.push({ refresh }); row.append(sw); parent.append(row);
}
function group(parent, title, extra) { const g = h('div', 'group'); const t = h('div', 'group-title', `<span>${title}</span>`); if (extra) t.append(extra); g.append(t); parent.append(g); return g; }
// Color row with the wheel picker. Live preview while dragging; one undo step per drag; inspector rebuilt on release.
function colorField(parent, label, get, set) {
  const cf = U.ColorField({ label, get, set: v => { set(v); draw(); if (TL) TL.render(); }, onStart: beginEdit, onEnd: () => { endEdit(); refreshFields(); draw(); }, onClose: refreshInspector });
  fields.push(cf); parent.append(cf.el);
  return cf;
}

let lastTab = null;
function refreshInspector() {
  fields = [];
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
  const el = $('tabBody');
  // rebuilding must not move the panel: keep every scroll position (and the height, so nothing collapses mid-rebuild)
  const scrollers = [];
  for (let n = el; n; n = n.parentElement) if (n.scrollTop) scrollers.push([n, n.scrollTop]);
  const same = lastTab === S.tab; lastTab = S.tab;
  if (same) el.style.minHeight = el.offsetHeight + 'px';
  el.innerHTML = '';
  ({ light: tabLight, live: tabLive, scene: tabScene, effects: tabEffects, matte: tabMatte })[S.tab](el);
  if (same) { scrollers.forEach(([n, t]) => { n.scrollTop = t; }); requestAnimationFrame(() => { el.style.minHeight = ''; }); }
}
document.querySelectorAll('.tabs button').forEach(b => { b.onclick = () => { S.tab = b.dataset.tab; refreshInspector(); }; });

function tabLight(el) {
  const ol = h('div', 'outliner');
  if (!S.rig.lights.length) ol.append(h('div', 'ol-empty', 'No lights in the shot. Add one from the toolbar (1\u20134).'));
  S.rig.lights.forEach(l => {
    const row = h('div', 'ol-row' + (l.id === S.selected ? ' sel' : '') + (l.on === false ? ' off' : ''));
    row.innerHTML = `<span class="kind" style="color:${safeColor(l.color)}">${icon(l.type)}</span><span class="name">${esc(l.name)}</span>
      <button class="mini" data-tip="${l.on === false ? 'Enable' : 'Disable'} Light|H">${icon(l.on === false ? 'eye-off' : 'eye')}</button>
      <button class="mini" data-tip="Delete Light|Del">${icon('trash')}</button>`;
    row.onclick = () => { S.selected = l.id; refreshInspector(); if (TL) TL.render(); draw(); };
    row.oncontextmenu = e => { e.preventDefault(); U.contextMenu(e.clientX, e.clientY, [
      { label: 'Duplicate', keys: 'Ctrl+D', run: () => duplicateLight(l.id) },
      { label: l.on === false ? 'Enable' : 'Disable', keys: 'H', run: () => edit(() => { l.on = l.on === false; }) },
      '-', { label: 'Delete', keys: 'Del', run: () => deleteLight(l.id) }]); };
    const [eye, del] = row.querySelectorAll('.mini');
    eye.onclick = e => { e.stopPropagation(); edit(() => { l.on = l.on === false; }); };
    del.onclick = e => { e.stopPropagation(); deleteLight(l.id); };
    ol.append(row);
  });
  el.append(ol);
  const l = lightById(S.selected); if (!l) return;
  const pre = `L${l.id}.`;
  const g1 = group(el, 'Light');
  const name = h('input', 'sf-input'); name.value = l.name; name.setAttribute('aria-label', 'Light name'); name.style.textAlign = 'left'; name.style.marginBottom = '6px';
  name.onchange = () => edit(() => { l.name = name.value.trim() || l.name; });
  name.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') name.blur(); };
  g1.append(name);
  const seg = h('div', 'seg'); seg.style.marginBottom = '8px';
  ['point', 'spot', 'area', 'sun'].forEach(t => {
    const b = h('button', l.type === t ? 'on' : '', icon(t) + t[0].toUpperCase() + t.slice(1));
    b.onclick = () => edit(() => { l.type = t; });
    seg.append(b);
  });
  g1.append(seg);
  colorField(g1, 'Color', () => l.color, v => { l.color = v; });
  const st = h('div', 'stack');
  field(st, pre + 'intensity'); field(st, pre + 'kelvin');
  if (l.type !== 'sun') field(st, pre + 'radius');
  if (l.type === 'point' || l.type === 'spot') field(st, pre + 'glow');
  g1.append(st);
  switchRow(g1, 'Cast Shadows', () => l.shadows !== false, v => { l.shadows = v; }, 'Cast Shadows||Screen-space shadows from the depth pass.');
  if (l.type === 'sun') {
    const g2 = group(el, 'Direction');
    const wrap = h('div', 'ball-wrap'), ball = h('div', 'ball'), dot = h('i'), info = h('div', 'ball-info');
    ball.dataset.tip = 'Sun Direction||Drag to aim. The centre faces the camera; the edge is side light. Alt+drag aims from behind.';
    ball.append(dot); wrap.append(ball, info); g2.append(wrap);
    const place = () => {
      const r = RL.lightWorld(evalRig(S.frame).lights.find(x => x.id === l.id), 1).dir;
      dot.style.left = (50 + r[0] * 42) + '%'; dot.style.top = (50 - r[1] * 42) + '%'; dot.className = r[2] < 0 ? 'back' : '';
      info.innerHTML = `${r[2] < 0 ? 'Back light' : r[2] > 0.7 ? 'Front light' : 'Side light'}<br><span class="mono">${valueAt(pre + 'az', S.frame).toFixed(0)}\u00b0 / ${valueAt(pre + 'el', S.frame).toFixed(0)}\u00b0</span>`;
    };
    fields.push({ refresh: place }); place();
    let bd = false;
    const setFrom = e => {
      const r = ball.getBoundingClientRect();
      let x = (e.clientX - r.left) / r.width * 2 - 1, y = -((e.clientY - r.top) / r.height * 2 - 1); const m = Math.hypot(x, y);
      if (m > 1) { x /= m; y /= m; }
      const z = (e.altKey ? -1 : 1) * Math.sqrt(Math.max(0, 1 - x * x - y * y));
      setValue(pre + 'el', Math.asin(clamp(y, -1, 1)) * 180 / Math.PI); setValue(pre + 'az', Math.atan2(x, z) * 180 / Math.PI);
      changed(true);
    };
    ball.onpointerdown = e => { bd = true; ball.setPointerCapture(e.pointerId); beginEdit(); setFrom(e); };
    ball.onpointermove = e => { if (bd) setFrom(e); };
    ball.onpointerup = () => { bd = false; endEdit(); changed(); };
    const r2 = h('div', 'row2'); field(r2, pre + 'az'); field(r2, pre + 'el'); g2.append(r2);
  } else {
    xyz(el, pre, ['x', 'y', 'z'], 'Position');
    if (l.type !== 'point') xyz(el, pre, ['tx', 'ty', 'tz'], 'Target');
    if (l.type === 'spot') { const g3 = group(el, 'Beam'); const s3 = h('div', 'stack'); field(s3, pre + 'cone'); field(s3, pre + 'softness'); g3.append(s3); }
    el.append(h('p', 'note', 'Position Z below 0 places the light behind the subject for rim light.'));
  }
}

function tabScene(el) {
  const gp = group(el, 'Presets'), grid = h('div', 'preset-grid');
  PRESETS.forEach(pr => {
    const b = h('button', 'preset', `<i class="pv" style="background:${pr.bg}"></i><span>${pr.name}</span>`);
    b.dataset.tip = `${pr.name}||Replaces the current lights.`;
    b.onclick = () => applyPreset(pr);
    grid.append(b);
  });
  gp.append(grid);
  const g = S.rig.global, gl = group(el, 'Shading'), seg = h('div', 'seg');
  [['keep', 'Original Look', 'Original Look||The source image is the base. Lights add to it.'], ['pbr', 'Full Relight', 'Full Relight||Rebuilt from base color. Only scene lights and ambient contribute.']].forEach(([k, lab, tip]) => {
    const b = h('button', (k === 'keep') === g.keepLook ? 'on' : '', lab); b.dataset.tip = tip;
    b.onclick = () => edit(() => { g.keepLook = k === 'keep'; });
    seg.append(b);
  });
  seg.style.marginBottom = '8px'; gl.append(seg);
  const s1 = h('div', 'stack');
  if (g.keepLook) field(s1, 'G.original');
  field(s1, 'G.ambient'); gl.append(s1);
  colorField(gl, 'Ambient Color', () => g.ambientColor || '#ffffff', v => { g.ambientColor = v; });
  const gs = group(el, 'Surface'), s2 = h('div', 'stack');
  field(s2, 'G.depth'); field(s2, 'G.normal'); field(s2, 'G.rim'); gs.append(s2);
  switchRow(gs, 'Contact Shadows', () => g.shadows, v => { g.shadows = v; }, 'Contact Shadows||Master switch for depth-based shadows.');
  const gc = group(el, 'Camera'), s3 = h('div', 'stack');
  field(s3, 'G.camYaw'); field(s3, 'G.camPitch'); field(s3, 'G.parallax'); gc.append(s3);
}

function tabEffects(el) {
  const g = S.rig.global;
  const g1 = group(el, 'Grade'), s1 = h('div', 'stack');
  field(s1, 'G.exposure'); field(s1, 'G.contrast'); field(s1, 'G.saturation'); g1.append(s1);
  const g2 = group(el, 'Depth Fog'), s2 = h('div', 'stack');
  field(s2, 'G.fog'); field(s2, 'G.fogStart'); g2.append(s2);
  colorField(g2, 'Fog Color', () => g.fogColor || '#1b2433', v => { g.fogColor = v; });
  const g3 = group(el, 'Depth of Field'), s3 = h('div', 'stack');
  field(s3, 'G.dof'); field(s3, 'G.focus'); g3.append(s3);
  g3.append(h('p', 'note', 'Focus Depth 1 is the nearest point, 0 the farthest.'));
}

const BG_MODES = [['keep', 'Footage'], ['auto', 'Auto'], ['roto', 'Brush'], ['ignore', 'Off']];
const BG_NOTES = {
  keep: 'Alpha channel from the source: ProRes 4444, PNG, or a rotoscoped layer.',
  auto: 'Subject matte from a 4 MB segmentation model. Suited to one clear person or character.',
  roto: 'Keep (B) and Remove (E) strokes on one or more frames. The matte follows the subject between them. Add strokes where it drifts.',
  ignore: 'Full frame. No matte.',
};
function tabMatte(el) {
  const g = S.rig.global, m = S.man, cur = m ? (m.alpha_source || (m.has_alpha ? 'keep' : 'ignore')) : 'ignore', mode = S.bgMode || cur;
  const gm = group(el, 'Matte Source'), seg = h('div', 'seg');
  BG_MODES.forEach(([k, label]) => {
    const b = h('button', mode === k ? 'on' : '', label);
    if (k === 'keep' && m && m.source_has_alpha === false) { b.disabled = true; b.dataset.tip = 'Footage||The source has no alpha channel.'; }
    b.onclick = () => { S.bgMode = k; syncBrushTools(); if (k === 'roto') setTool('brush'); else if (S.tool === 'brush' || S.tool === 'erase') setTool('light'); refreshInspector(); renderKeys(); draw(); };
    seg.append(b);
  });
  gm.append(seg, h('p', 'note', BG_NOTES[mode]));
  if (mode === 'roto') {
    const gb = group(el, 'Brush');
    const sizeRow = h('div', 'stack');
    const sf = U.ScrubField({ label: 'Size', min: 2, max: 200, soft: [4, 120], digits: 0, unit: ' px', get: () => S.brush, set: v => { S.brush = v; } });
    fields.push(sf); sizeRow.append(sf.el); gb.append(sizeRow);
    const tools = h('div', 'seg'); tools.style.marginTop = '6px';
    [['brush', 'Keep', 'B'], ['erase', 'Remove', 'E']].forEach(([t, lab, k]) => {
      const b = h('button', S.tool === t ? 'on' : '', `${icon(t)}${lab}`); b.dataset.tip = `${lab}|${k}`;
      b.onclick = () => { setTool(t); refreshInspector(); };
      tools.append(b);
    });
    gb.append(tools);
    const n = Object.keys(S.strokes).length;
    const ra = h('div', 'switch-row', `<span class="mono">${n} keyframe${n === 1 ? '' : 's'} painted</span>`);
    if (S.strokes[S.frame]) {
      const clr = h('button', 'btn ghost', 'Clear Frame');
      clr.onclick = () => { delete S.strokes[S.frame]; S.preview = null; S.strokesDirty = true; renderKeys(); refreshInspector(); draw(); };
      ra.append(clr);
    }
    gb.append(ra);
  }
  if (m && (mode !== cur || (mode === 'roto' && S.strokesDirty))) {
    const label = mode === cur ? 'Update Matte' : mode === 'ignore' ? 'Remove Matte' : 'Build Matte';
    const b = h('button', 'btn primary block', label); b.style.marginTop = '8px';
    b.dataset.tip = `${label}||Regenerates the passes with the new matte. Lights and keyframes are kept.`;
    b.onclick = () => applyBackground().catch(e => status(e.message, 'err'));
    el.append(b);
  }
  if (m && mode === cur && mode !== 'ignore') switchRow(el, 'Apply Matte', () => g.useAlpha, v => { g.useAlpha = v; }, 'Apply Matte||Show the subject on transparency. Off shows the full frame.');
}

// ------------------------------------------------------------------ matte brush
function isBrushing() { return !!S.man && S.bgMode === 'roto' && (S.tool === 'brush' || S.tool === 'erase') && S.view === 'camera'; }
function syncBrushTools() { /* brush tools are always available; choosing one switches the matte source to Brush */ }
function strokeCanvas(f, create) {
  if (!S.strokes[f] && create) { const c = document.createElement('canvas'); c.width = S.low[0]; c.height = S.low[1]; S.strokes[f] = c; }
  return S.strokes[f];
}
function seedsOf(f) { const c = S.strokes[f]; return c ? roto.strokesFromRgba(c.getContext('2d').getImageData(0, 0, c.width, c.height).data, c.width * c.height) : null; }
function hasBothKinds(f) {
  const s = seedsOf(f); if (!s) return false;
  let k = false, r = false;
  for (let i = 0; i < s.length && !(k && r); i++) { if (s[i] === 1) k = true; else if (s[i] === -1) r = true; }
  return k && r;
}
function beginStroke() { strokeCanvas(S.frame, true); }
function paint(p, altKey) {
  const c = strokeCanvas(S.frame, true), g = c.getContext('2d');
  const remove = (S.tool === 'erase') !== !!altKey;
  const x = p.x / p.w * c.width, y = p.y / p.h * c.height;
  const rad = Math.max(1, S.brush / 2 * devicePixelRatio * (c.width / p.w));
  g.strokeStyle = g.fillStyle = remove ? '#ff0000' : '#00ff00';
  g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = rad * 2;
  g.beginPath();
  if (drag.last) { g.moveTo(drag.last.x, drag.last.y); g.lineTo(x, y); g.stroke(); }
  else { g.arc(x, y, rad, 0, Math.PI * 2); g.fill(); }
  drag.last = { x, y };
  S.strokesDirty = true;
  drawOverlay();
}
let lowCache = { f: 0, px: null };
async function lowSource(f) {
  if (lowCache.f === f && lowCache.dir === S.dir) return lowCache.px;
  const buf = await fs.promises.readFile(framePath('source', f));
  const bmp = await createImageBitmap(new Blob([buf], { type: 'image/png' }), { resizeWidth: S.low[0], resizeHeight: S.low[1], resizeQuality: 'medium' });
  const c = document.createElement('canvas'); c.width = S.low[0]; c.height = S.low[1];
  const g = c.getContext('2d'); g.drawImage(bmp, 0, 0); bmp.close();
  lowCache = { f, dir: S.dir, px: g.getImageData(0, 0, c.width, c.height).data };
  return lowCache.px;
}
async function updateRotoPreview() {
  S.preview = null;
  if (!hasBothKinds(S.frame)) return;
  const [w, ht] = S.low, r = roto.segment(await lowSource(S.frame), w, ht, seedsOf(S.frame), null);
  if (!r) return;
  const img = new ImageData(w, ht);
  for (let y = 0; y < ht; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, m = r.mask[i], edge = (x > 0 && r.mask[i - 1] !== m) || (y > 0 && r.mask[i - w] !== m);
    if (edge) { img.data[i * 4] = 255; img.data[i * 4 + 1] = 255; img.data[i * 4 + 2] = 255; img.data[i * 4 + 3] = 255; }
    else if (!m) { img.data[i * 4] = 6; img.data[i * 4 + 1] = 7; img.data[i * 4 + 2] = 9; img.data[i * 4 + 3] = 170; }
  }
  const pc = document.createElement('canvas'); pc.width = w; pc.height = ht; pc.getContext('2d').putImageData(img, 0, 0);
  S.preview = pc;
}
function drawRotoOverlay(g, c) {
  if (S.preview) g.drawImage(S.preview, 0, 0, c.width, c.height);
  const s = S.strokes[S.frame];
  if (s) { g.globalAlpha = 0.55; g.drawImage(s, 0, 0, c.width, c.height); g.globalAlpha = 1; }
}
function renderKeys() { if (TL) TL.draw(); }
function writeRotoSpec() {
  const dir = path.join(S.dir, 'roto'); fs.mkdirSync(dir, { recursive: true });
  const keyframes = Object.keys(S.strokes).map(Number).sort((a, b) => a - b).map(f => {
    const name = `key_${String(f).padStart(5, '0')}.png`;
    fs.writeFileSync(path.join(dir, name), Buffer.from(S.strokes[f].toDataURL('image/png').split(',')[1], 'base64'));
    return { frame: f, strokes: name };
  });
  const file = path.join(dir, 'roto.json'); fs.writeFileSync(file, JSON.stringify({ keyframes }, null, 2));
  return file;
}
async function applyBackground() {
  // the manifest stores only the file name; both the app and AE put the source next to the pass folder
  const src = path.join(path.dirname(S.dir), path.basename(String(S.man.source_path || S.man.source || '')));
  if (!src || !fs.existsSync(src)) throw new Error('Source video not found. Reopen the video to rebuild the matte.');
  const args = ['--alpha', S.bgMode];
  if (S.bgMode === 'roto') {
    if (!Object.keys(S.strokes).some(f => hasBothKinds(f))) throw new Error('The Brush matte needs at least one Keep and one Remove stroke on the same frame.');
    args.push('--roto', writeRotoSpec());
  }
  const frame = S.frame;
  S.strokesDirty = false;
  await generate(src, S.dir, args);
  if (IS_AE && S.aeLayer) await aeApplyFx(); // the effect layer reads the matte pass, so re-apply with the new one
  if (S.man) await showFrame(Math.min(frame, S.man.frames));
}

// ------------------------------------------------------------------ timeline
let TL = null;
function timelineRows() {
  const rows = [];
  S.rig.lights.forEach(l => {
    const gid = 'L' + l.id, props = TYPE_PROPS[l.type], kids = props.map(p => `${gid}.${p}`);
    const collapsed = S.collapsed[gid] === undefined ? l.id !== S.selected : S.collapsed[gid];
    rows.push({ group: true, id: gid, label: l.name, color: l.color, depth: 0, children: kids, collapsed, visible: true });
    props.forEach(p => rows.push({ path: `${gid}.${p}`, prop: p, label: AXIS_LABEL[p] || P[p][1], fullLabel: `${l.name} \u00b7 ${AXIS_LABEL[p] || P[p][1]}`, depth: 1, visible: !collapsed }));
  });
  const kids = SCENE_PROPS.map(p => 'G.' + p), collapsed = !!S.collapsed.scene;
  rows.push({ group: true, id: 'scene', label: 'Scene', depth: 0, children: kids, collapsed, visible: true });
  SCENE_PROPS.forEach(p => rows.push({ path: 'G.' + p, prop: p, label: P[p][1], fullLabel: 'Scene \u00b7 ' + P[p][1], depth: 1, visible: !collapsed }));
  return rows;
}
const timelineApi = {
  frames: () => (S.man ? S.man.frames : 0),
  frame: () => S.frame,
  setFrame: f => { if (S.man) showFrame(f); },
  rows: timelineRows,
  keys: keysOf,
  allPaths: () => Object.keys(S.anim),
  format: p => { const d = P[p.split('.')[1]]; return (+valueAt(p, S.frame)).toFixed(Math.min(2, d[6])); },
  toggleGroup: id => { const row = timelineRows().find(r => r.id === id); S.collapsed[id] = !row.collapsed; TL.render(); },
  toggleStopwatch, toggleKey,
  get: p => valueAt(p, S.frame),
  set: (p, v) => { const d = P[p.split('.')[1]]; setValue(p, clamp(v, d[2], d[3])); draw(); refreshFields(); },
  range: p => { const d = P[p.split('.')[1]]; return [d[4], d[5]]; },
  addKeyAt: (p, f) => edit(() => { const v = valueAt(p, f); if (!keysOf(p)) S.anim[p] = []; A.setKey(S.anim[p], f, v); }),
  defaultGraphPaths: () => {
    const all = Object.keys(S.anim).filter(p => S.anim[p].length > 1);
    const mine = all.filter(p => p.indexOf(`L${S.selected}.`) === 0);
    return mine.length ? mine : all;
  },
  beginEdit, endEdit: () => { endEdit(); },
  changed: () => changed(true),
  selectionChanged: () => {},
  resolveKeys: moved => {
    Object.keys(S.anim).forEach(p => {
      const ks = S.anim[p], byF = {};
      ks.forEach(k => { const o = byF[k.f]; if (!o || moved.has(k)) byF[k.f] = k; });
      S.anim[p] = A.sortKeys(Object.keys(byF).map(f => byF[f]));
    });
  },
  deleteKeys: set => {
    Object.keys(S.anim).forEach(p => {
      const before = S.anim[p], v = valueAt(p, S.frame);
      S.anim[p] = before.filter(k => !set.has(k));
      if (!S.anim[p].length) { delete S.anim[p]; setBase(p, v); }
    });
  },
};

// ------------------------------------------------------------------ change propagation
let tlRaf = 0;
function changed(light) {
  draw();
  if (!light) { refreshInspector(); }
  refreshFields();
  if (TL && !tlRaf) tlRaf = requestAnimationFrame(() => { tlRaf = 0; TL.render(); });
}
function refreshAll() { refreshInspector(); if (TL) TL.render(); draw(); syncUndo(); }

// ------------------------------------------------------------------ playback
$('btnPrev').onclick = () => S.man && showFrame(S.frame - 1);
$('btnNext').onclick = () => S.man && showFrame(S.frame + 1);
$('btnPlay').onclick = togglePlay;
async function togglePlay() {
  if (!S.man) return;
  S.playing = !S.playing;
  $('playIcon').innerHTML = `<use href="#i-${S.playing ? 'pause' : 'play'}"/>`;
  const dt = 1000 / S.man.fps;
  while (S.playing) {
    const t = performance.now();
    await showFrame(S.frame >= S.man.frames ? 1 : S.frame + 1);
    await new Promise(r => setTimeout(r, Math.max(0, dt - (performance.now() - t))));
  }
}
document.querySelectorAll('#tlMode button').forEach(b => { b.onclick = () => setTlMode(b.dataset.mode); });
function setTlMode(m) { document.querySelectorAll('#tlMode button').forEach(x => x.classList.toggle('on', x.dataset.mode === m)); TL.setMode(m); }
$('kEase').onclick = () => TL.ease() || status('Select keyframes first.', 'err');
$('kLinear').onclick = () => TL.linear() || status('Select keyframes first.', 'err');
$('kHold').onclick = () => TL.hold() || status('Select keyframes first.', 'err');

// dock resize
(function () {
  let d = null;
  $('dockResize').addEventListener('pointerdown', e => { d = { y: e.clientY, h: $('dock').getBoundingClientRect().height }; $('dockResize').setPointerCapture(e.pointerId); });
  $('dockResize').addEventListener('pointermove', e => {
    if (!d) return;
    const hgt = clamp(d.h - (e.clientY - d.y), 120, innerHeight * 0.65);
    document.documentElement.style.setProperty('--dock-h', hgt + 'px');
  });
  $('dockResize').addEventListener('pointerup', () => { d = null; });
})();

// ------------------------------------------------------------------ export (full res, exact fps)
function videoWriter(file, w, ht, fpsRational, alpha) {
  const mov = file.toLowerCase().endsWith('.mov');
  const codec = mov ? ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', alpha ? 'yuva444p10le' : 'yuv444p10le']
    : ['-c:v', 'libx264', '-crf', '14', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  const p = spawn(FFMPEG, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${ht}`, '-framerate', fpsRational, '-i', '-'].concat(codec, [file]), { windowsHide: true });
  let err = '';
  p.stderr.on('data', d => { err += d; });
  const closed = new Promise((res, rej) => p.on('close', c => (c ? rej(new Error('ffmpeg: ' + err.trim())) : res())));
  closed.catch(() => {});
  return { write: buf => new Promise(r => (p.stdin.write(Buffer.from(buf.buffer)) ? r() : p.stdin.once('drain', r))), end: () => { p.stdin.end(); return closed; } };
}
async function exportVideo(file, rigAt) {
  rigAt = rigAt || evalRig;
  const m = S.man, alpha = S.rig.global.useAlpha && m.has_alpha;
  S.playing = false; setBusy(true); jobShow('Exporting');
  const out = videoWriter(file, m.width, m.height, m.fps_rational, alpha);
  try {
    const t0 = performance.now();
    for (let f = 1; f <= m.frames; f++) {
      R.setFrame(await loadFrame(f));
      R.renderShot(rigAt(f), m.width, m.height, 0);
      await out.write(R.readPixels());
      jobUpdate(f / m.frames, `${f} / ${m.frames}`, `${m.width} \u00d7 ${m.height} \u00b7 ${path.basename(file)}`, `${(f / ((performance.now() - t0) / 1000)).toFixed(1)} fps`);
    }
    await out.end();
    fs.writeFileSync(file.replace(/\.[^.]+$/, '') + '.asena', projectJson());
    status(`Exported ${path.basename(file)} \u00b7 ${m.frames} frames` + (!alpha && m.has_alpha && file.toLowerCase().endsWith('.mp4') ? ' \u00b7 MP4 carries no alpha; export MOV to keep it' : ''), 'ok');
  } catch (e) { status(e.message, 'err'); throw e; } finally { jobHide(); setBusy(false); S.cache.f = 0; showFrame(S.frame); }
  return file;
}
async function exportDialog() {
  if (!S.man) return;
  if (IS_AE) return status('In After Effects, render the comp with the Render Queue.', 'ok');
  const b = path.join(path.dirname(S.dir), path.basename(S.dir).replace(/_passes$/, '') + '_relit');
  const file = await host.save({ title: 'Export Video', name: b + (S.man.has_alpha ? '.mov' : '.mp4'), exts: ['mp4', 'mov'] });
  if (!file) return;
  await exportVideo(file);
  if (host.reveal) host.reveal(file);
}
$('btnExport').onclick = () => exportDialog().catch(e => status(e.message, 'err'));

// ------------------------------------------------------------------ projects (.asena)
function projectJson() { return JSON.stringify({ format: 'asena/1', passes: S.dir, rig: S.rig, anim: S.anim, nextId }, null, 2); }
async function saveProject() {
  if (!S.man) return;
  const f = S.project || await host.save({ title: 'Save Project', name: path.join(path.dirname(S.dir), path.basename(S.dir).replace(/_passes$/, '') + '.asena'), exts: ['asena'] });
  if (!f) return;
  fs.writeFileSync(f, projectJson()); S.project = f;
  status('Saved ' + path.basename(f), 'ok');
}
async function openProject(f) {
  f = f || await host.open({ title: 'Open Project', exts: ['asena'] });
  if (!f) return;
  const pj = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (pj.format !== 'asena/1') throw new Error('Not an Asena Relight project.');
  pj.rig.lights.forEach(l => { l.name = String(l.name); l.color = safeColor(l.color); }); // project files may come from anyone
  S.rig = pj.rig; S.anim = pj.anim || {}; nextId = pj.nextId || 100; S.selected = S.rig.lights.length ? S.rig.lights[0].id : null;
  undoStack.length = 0; redoStack.length = 0;
  S.project = f;
  await openPasses(pj.passes);
}

// ------------------------------------------------------------------ keyboard
const SHORTCUTS = [
  ['Tools', [['V', 'Select'], ['O', 'Orbit'], ['B', 'Matte brush: keep'], ['E', 'Matte brush: remove'], ['F', 'Frame shot / reset view'], ['Tab', 'Camera / 3D view']]],
  ['Lights', [['1', 'Add point light'], ['2', 'Add spot light'], ['3', 'Add area light'], ['4', 'Add sun'], ['H', 'Enable / disable selected'], ['Ctrl+D', 'Duplicate selected'], ['Del', 'Delete keys, else selected light'], ['Scroll', 'Move selected light in depth']]],
  ['Time', [['Space', 'Play / pause'], ['\u2190 \u2192', 'Previous / next frame'], ['Shift+\u2190 \u2192', '10 frames'], ['Home End', 'First / last frame'], ['J K', 'Previous / next keyframe']]],
  ['Keyframes', [['Alt+P', 'Key position'], ['Alt+T', 'Key intensity'], ['Alt+A', 'Key target / sun direction'], ['F9', 'Easy Ease'], ['Shift+F9', 'Easy Ease In'], ['Ctrl+Shift+F9', 'Easy Ease Out'], ['Ctrl+Alt+L', 'Linear'], ['Ctrl+Alt+H', 'Toggle hold'], ['Ctrl+A', 'Select all keys'], ['Shift+F3', 'Dope sheet / graph editor']]],
  ['File', [['Ctrl+O', 'Open project'], ['Ctrl+S', 'Save project'], ['Ctrl+E', 'Export'], ['Ctrl+Z', 'Undo'], ['Ctrl+Shift+Z', 'Redo'], ['?', 'This sheet']]],
];
function openSheet() {
  const g = $('sheetGrid'); g.innerHTML = '';
  SHORTCUTS.forEach(([t, rows]) => {
    const s = h('div', 'sheet-sec', `<h4>${t}</h4>`);
    rows.forEach(([k, d]) => s.append(h('div', 'sheet-row', `<span>${d}</span><span>${U.kbd(k)}</span>`)));
    g.append(s);
  });
  $('sheet').hidden = false;
}
$('btnKeys').onclick = openSheet; $('sheetClose').onclick = () => { $('sheet').hidden = true; };
$('sheet').onclick = e => { if (e.target === $('sheet')) $('sheet').hidden = true; };

function keyProps(props) { // Alt+P style: key the listed props of the selected light at the current frame
  const l = lightById(S.selected); if (!l) return;
  const list = props.filter(p => TYPE_PROPS[l.type].indexOf(p) >= 0);
  if (!list.length) return;
  edit(() => list.forEach(p => { const path2 = `L${l.id}.${p}`; if (!keysOf(path2)) S.anim[path2] = []; A.setKey(S.anim[path2], S.frame, valueAt(path2, S.frame)); }));
  status(`Keyed ${list.map(p => AXIS_LABEL[p] || P[p][1]).join(', ')} at frame ${S.frame}`, 'ok');
}
document.addEventListener('keydown', e => {
  const t = e.target;
  if (t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'color') return;
  if (e.key === 'Escape') { $('sheet').hidden = true; U.closeMenu(); return; }
  const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (ctrl && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (ctrl && k === 'y') { e.preventDefault(); redo(); return; }
  if (ctrl && k === 's') { e.preventDefault(); saveProject().catch(x => status(x.message, 'err')); return; }
  if (ctrl && k === 'o') { e.preventDefault(); openProject().catch(x => status(x.message, 'err')); return; }
  if (ctrl && k === 'e') { e.preventDefault(); exportDialog().catch(x => status(x.message, 'err')); return; }
  if (e.key === '?') { openSheet(); return; }
  if (!S.man) return;
  if (ctrl && k === 'a') { e.preventDefault(); TL.selectAll(); return; }
  if (ctrl && k === 'd') { e.preventDefault(); duplicateLight(S.selected); return; }
  if (ctrl && e.altKey && k === 'l') { e.preventDefault(); TL.linear(); return; }
  if (ctrl && e.altKey && k === 'h') { e.preventDefault(); TL.hold(); return; }
  if (e.key === 'F9') { e.preventDefault(); TL.ease(ctrl && e.shiftKey ? 'out' : e.shiftKey ? 'in' : undefined); return; }
  if (e.key === 'F3' && e.shiftKey) { e.preventDefault(); setTlMode(TL.mode() === 'dope' ? 'graph' : 'dope'); return; }
  if (e.altKey && k === 'p') { e.preventDefault(); keyProps(['x', 'y', 'z']); return; }
  if (e.altKey && k === 't') { e.preventDefault(); keyProps(['intensity']); return; }
  if (e.altKey && k === 'a') { e.preventDefault(); keyProps(['tx', 'ty', 'tz', 'az', 'el']); return; }
  if (ctrl || e.altKey) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); showFrame(S.frame - (e.shiftKey ? 10 : 1)); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); showFrame(S.frame + (e.shiftKey ? 10 : 1)); }
  else if (e.key === 'Home') showFrame(1);
  else if (e.key === 'End') showFrame(S.man.frames);
  else if (k === 'j') TL.jumpKey(-1);
  else if (k === 'k') TL.jumpKey(1);
  else if (k === 'v') setTool('light');
  else if (k === 'o') setTool('orbit');
  else if (k === 'b') setTool('brush');
  else if (k === 'e') setTool('erase');
  else if (k === 'f') frameView();
  else if (e.key === 'Tab') { e.preventDefault(); setView(S.view === 'camera' ? '3d' : 'camera'); }
  else if (e.key === '1') addLight('point'); else if (e.key === '2') addLight('spot'); else if (e.key === '3') addLight('area'); else if (e.key === '4') addLight('sun');
  else if (k === 'h') { const l = lightById(S.selected); if (l) edit(() => { l.on = l.on === false; }); }
  else if (e.key === 'Delete' || e.key === 'Backspace') { if (!TL.deleteSelected() && S.selected) deleteLight(S.selected); }
});

// ------------------------------------------------------------------ host-specific actions
function btn(label, ic, cls, fn, tip) {
  const b = h('button', 'btn ' + (cls || ''), (ic ? icon(ic) : '') + `<span>${label}</span>`);
  if (tip) b.dataset.tip = tip;
  b.onclick = () => fn().catch(e => { status(e.message, 'err'); setBusy(false); jobHide(); });
  return b;
}
async function openVideo() {
  const v = await host.open({ title: 'Open Video', exts: ['mp4', 'mov', 'avi', 'mkv', 'webm', 'png'] });
  if (v) return openOrGenerate(v);
}
function openOrGenerate(v) {
  if (/\.asena$/i.test(v)) return openProject(v);
  const out = v.replace(/\.[^.\\/]+$/, '') + '_passes';
  S.source = path.basename(v);
  if (fs.existsSync(path.join(out, 'manifest.json'))) return openPasses(out);
  return generate(v, out);
}
async function openPassFolder() { const p = await host.open({ title: 'Open Pass Folder', dir: true }); if (p) await openPasses(p); }

if (!IS_AE) {
  $('hostButtons').append(
    btn('Open', 'film', 'ghost', openVideo, 'Open Video|Ctrl+O for projects|Generates passes on first open; reuses them after.'),
    btn('Save', 'save', 'ghost', saveProject, 'Save Project|Ctrl+S|Lights, keyframes and settings as an .asena file.'));
  $('emptyActions').append(btn('Open Video', 'film', 'primary lg', openVideo), btn('Open Pass Folder', 'folder', 'lg', openPassFolder), btn('Open Project', 'save', 'ghost lg', () => openProject()));
  $('exportLbl').textContent = 'Export';
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); if (ev === 'drop' || !e.relatedTarget) drop.classList.remove('over'); }));
  document.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f && !S.busy) openOrGenerate(host.pathOf(f)).catch(err => status(err.message, 'err')); });
} else {
  document.body.classList.add('ae');
  $('exportLbl').textContent = 'Render to Comp';
  $('btnExport').dataset.tip = 'Render to Comp||Renders every frame with the comp lights and places the result above the source layer.';
}
$('engineInfo').textContent = 'Local processing';

// ------------------------------------------------------------------ After Effects: native effect
// Lighting runs inside AE as the native "ASENA Relight" effect (native/ae) on the user's own layer, the same render
// code as this app. Its passes stay on disk (a link file names them), so nothing is added to the timeline.
// The panel edits the effect's values: AE renders live, keys and undo are AE's own, and the effect's Position /
// Aim At handles move the same lights in the Composition panel.
const FX = { state: null, sel: 0, timer: 0, busy: false, editing: false, sending: false, q: [] };
// parameter ids: keep in sync with native/ae/AsenaRelight.cpp and ae/effect.jsx
const FXP = { LINK: 1, KEEPLOOK: 3, ORIGINAL: 4, AMBIENT: 5, AMBCOLOR: 6, EXPOSURE: 7, CONTRAST: 8, SATURATION: 9, DEPTHSCALE: 10,
  NORMALSTR: 11, RIM: 12, SHADOWS: 13, USEMATTE: 14, BACKGROUND: 15, FOG: 16, FOGSTART: 17, FOGCOLOR: 18, LIGHT0: 20, LCOUNT: 17 };
const FXL = { ON: 1, TYPE: 2, POS: 3, Z: 4, TARGET: 5, AZ: 6, EL: 7, COLOR: 8, KELVIN: 9, INTENSITY: 10, RADIUS: 11, CONE: 12, SOFT: 13, GLOW: 14, SHADOWS: 15 };
const FX_TYPES = ['point', 'sun', 'spot', 'area'];
const LOOK_NEUTRAL = [[FXP.ORIGINAL, 1], [FXP.AMBIENT, 0], [FXP.EXPOSURE, 0], [FXP.CONTRAST, 1], [FXP.SATURATION, 1], [FXP.DEPTHSCALE, 0.25], [FXP.RIM, 1]];
const lid = (slot, key) => FXP.LIGHT0 + slot * FXP.LCOUNT + FXL[key];
function hexRgb(hx) { const n = parseInt(hx.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; }
function rgbHex(c) { return '#' + c.slice(0, 3).map(v => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')).join(''); }
const LINKS = path.join(process.env.APPDATA || HERE, 'ASENA', 'links');

async function aeLoadFx() { // loaded by the panel so it does not depend on $.fileName in the host script
  await host.jsx(`$.evalFile(${JSON.stringify(path.join(HERE, '..', 'ae', 'effect.jsx').replace(/\\/g, '/'))})`);
}

// ---- reading AE: poll the effect so edits made in AE (Effect Controls, handles, undo) show here
// Never while the user is pressing or typing in the panel, and a reply that overlaps one of their edits is dropped,
// so a control can't be swapped out under the cursor or snap back to an old value.
const fxBusyUI = () => U.pressing() || FX.editing || FX.sending || FX.q.length ||
  (document.activeElement && document.activeElement.tagName === 'INPUT' && $('tabBody').contains(document.activeElement));
const fxShape = st => (st && st.fx ? [st.layerId, st.lights.map(l => (l.ON ? l.TYPE : 0)).join('')].join('|') : 'none');
async function aeState() {
  if (FX.busy || fxBusyUI()) return;
  FX.busy = true;
  const rev = FX.rev;
  try {
    const st = JSON.parse(await host.jsx(`pg_fxState(${S.aeLayer ? S.aeLayer.compId : 0}, ${S.aeLayer ? S.aeLayer.layerId : 0})`));
    if (!st.ok) throw new Error(st.error);
    if (rev !== FX.rev || fxBusyUI()) { FX.busy = false; return; } // an edit happened meanwhile: this reply is stale
    const rebuild = fxShape(st) !== fxShape(FX.state);
    if (FX.state && !rebuild) Object.assign(FX.state, st); else FX.state = st; // same object: built controls read live values
    if (st.fx) {
      S.aeLayer = Object.assign(S.aeLayer || {}, { compId: st.compId, layerId: st.layerId, compName: st.comp, layerName: st.layer });
      if (st.link !== FX.link) { FX.link = st.link; await aeOpenLink(st.link); }
      if (!st.lights[FX.sel] || !st.lights[FX.sel].ON) FX.sel = Math.max(0, st.lights.findIndex(l => l.ON));
    }
    if (S.tab === 'live') {
      if (rebuild) refreshInspector();
      else { refreshFields(); if (FX.padDraw) FX.padDraw(); } // values only: update in place, no rebuild
    }
  } catch (e) { status(e.message, 'err'); }
  FX.busy = false;
}
function aeWatch() { clearInterval(FX.timer); FX.timer = setInterval(aeState, 800); aeState(); }

// The pass set an effect points at (so a reopened panel still knows the passes, e.g. for export).
async function aeOpenLink(id) {
  try {
    const t = fs.readFileSync(path.join(LINKS, Math.round(id) + '.txt'), 'utf8');
    const dir = (t.match(/^dir=(.*)$/m) || [])[1];
    if (dir && fs.existsSync(path.join(dir, 'manifest.json')) && S.dir !== path.normalize(dir)) await openPasses(path.normalize(dir));
  } catch (e) { /* no link yet */ }
}
function writeLink(man, dir, offset) {
  fs.mkdirSync(LINKS, { recursive: true });
  const id = 1 + Math.floor(Math.random() * 9999998);
  const lines = [`dir=${dir.replace(/\\/g, '/')}`, `fps=${man.fps}`, `frames=${man.frames}`, `offset=${offset || 0}`];
  Object.keys(man.passes).forEach(k => lines.push(`${k}=${man.passes[k]}`));
  fs.writeFileSync(path.join(LINKS, id + '.txt'), lines.join('\n') + '\n');
  return id;
}

// ---- writing AE: ONE ordered queue of begin / set / end. Values set while a request is out merge into the
// newest queued set (latest value per parameter wins), so a fast drag sends few requests and never reorders.
function fxSend(values, undo) {
  FX.rev = (FX.rev || 0) + 1;
  if (FX.state) values.forEach(([id, v]) => fxLocal(id, v));
  const tail = FX.q[FX.q.length - 1];
  if (tail && tail.op === "set" && !tail.sent) { values.forEach(([id, v]) => tail.values.set(id, v)); tail.undo = undo; }
  else FX.q.push({ op: "set", values: new Map(values), undo });
  fxPump();
}
function fxLocal(id, v) { // optimistic: the panel shows the new value before AE answers
  const st = FX.state;
  if (id >= FXP.LIGHT0) { const s = Math.floor((id - FXP.LIGHT0) / FXP.LCOUNT), k = Object.keys(FXL).find(n => FXL[n] === (id - FXP.LIGHT0) % FXP.LCOUNT); if (k) st.lights[s][k] = v; }
  else st.look[id] = v;
}
async function fxPump() {
  if (FX.sending) return;
  FX.sending = true;
  while (FX.q.length) {
    const job = FX.q[0]; job.sent = true;
    try {
      const code = job.op === "begin" ? `pg_fxBegin(${JSON.stringify(job.name)})` : job.op === "end" ? "pg_fxEnd()"
        : `pg_fxSet(${S.aeLayer.compId}, ${S.aeLayer.layerId}, ${JSON.stringify(JSON.stringify({ values: [...job.values.entries()], undo: job.undo }))})`;
      const r = JSON.parse(await host.jsx(code));
      if (!r.ok) status(r.error, "err");
    } catch (e) { status(e.message, "err"); }
    FX.q.shift();
  }
  FX.sending = false;
}
// A drag (or a scrub) is ONE undo step in AE: an undo group opens on start and closes after its last value.
function fxDrag(on, name) {
  if (FX.editing === on) return;
  FX.editing = on;
  FX.q.push(on ? { op: "begin", name: "ASENA: " + (name || "Edit") } : { op: "end" });
  fxPump();
}

// ---- passes: make, link, apply
async function aeGenerate() {
  const info = JSON.parse(await host.jsx('pg_selectedLayer()'));
  if (!info.ok) throw new Error(info.error);
  await aeLoadFx();
  const work = path.join(info.projectDir, 'ASENA', info.safeName);
  fs.mkdirSync(work, { recursive: true });
  setBusy(true); jobShow('Rendering layer');
  const rendered = JSON.parse(await host.jsx(`pg_renderLayerSpace(${JSON.stringify(path.join(work, info.safeName + '.mov'))})`));
  jobHide(); setBusy(false);
  if (!rendered.ok) throw new Error(rendered.error);
  S.source = info.layerName;
  await generate(rendered.file, path.join(work, 'passes'));
  if (!S.man || path.normalize(S.dir) !== path.normalize(path.join(work, 'passes'))) return; // generate reported its error
  S.aeLayer = info; FX.offset = rendered.offset;
  await aeApplyFx();
}
async function aeApplyFx() {
  if (!S.aeLayer || !S.man) throw new Error('Generate passes from a layer first.');
  const id = writeLink(S.man, S.dir, FX.offset);
  const r = JSON.parse(await host.jsx(`pg_applyEffect(${S.aeLayer.compId}, ${S.aeLayer.layerId}, ${id})`));
  if (!r.ok) throw new Error(r.error);
  FX.link = id;
  status(`ASENA Relight applied to ${S.aeLayer.layerName || 'the layer'}. Drag the light handles in the Composition panel or edit them here.`, 'ok');
  S.tab = 'live'; await aeState(); refreshInspector();
}

// ---- looks
function presetValues(pr, W, H) {
  const g = Object.assign({ original: 1, ambient: 0, ambientColor: '#ffffff', exposure: 0, saturation: 1 }, pr.global || {});
  const v = [[FXP.ORIGINAL, g.original], [FXP.AMBIENT, g.ambient], [FXP.AMBCOLOR, hexRgb(g.ambientColor).concat(1)],
    [FXP.EXPOSURE, g.exposure], [FXP.SATURATION, g.saturation]];
  const ls = pr.lights();
  for (let i = 0; i < 4; i++) {
    const l = ls[i];
    v.push([lid(i, 'ON'), l ? 1 : 0]);
    if (l) v.push(...lightValues(i, l, W, H));
  }
  return v;
}
function lightValues(i, l, W, H) {
  return [[lid(i, 'TYPE'), FX_TYPES.indexOf(l.type) + 1], [lid(i, 'POS'), [l.x * W, (1 - l.y) * H]], [lid(i, 'Z'), l.z],
    [lid(i, 'TARGET'), [l.tx * W, (1 - l.ty) * H]], [lid(i, 'AZ'), l.az], [lid(i, 'EL'), l.el], [lid(i, 'COLOR'), hexRgb(l.color).concat(1)],
    [lid(i, 'KELVIN'), l.kelvin], [lid(i, 'INTENSITY'), l.intensity], [lid(i, 'RADIUS'), l.radius], [lid(i, 'CONE'), l.cone],
    [lid(i, 'SOFT'), l.softness], [lid(i, 'GLOW'), l.glow], [lid(i, 'SHADOWS'), l.shadows === false ? 0 : 1]];
}
function aeApplyPreset(pr) {
  const st = FX.state;
  fxSend(presetValues(pr, st.width, st.height), 'ASENA: ' + pr.name);
  FX.sel = 0;
  status(`Applied ${pr.name}. One Ctrl+Z undoes it.`, 'ok'); refreshInspector();
}
function aeAddLight(type) {
  const st = FX.state, slot = st.lights.findIndex(l => !l.ON);
  if (slot < 0) return status('The effect holds four lights. Delete one first.', 'err');
  const used = st.lights.filter(l => l.ON).length, spots = [[0.25, 0.72], [0.75, 0.68], [0.5, 0.92], [0.5, 0.3]];
  const l = Object.assign({ type, x: spots[used][0], y: spots[used][1], z: 0.6, tx: 0.5, ty: 0.5, az: -35, el: 30, color: '#ffffff', kelvin: 5200,
    intensity: type === 'sun' ? 1.2 : 2, radius: type === 'area' ? 1.2 : 0.8, cone: 28, softness: 0.35, glow: 0, shadows: true });
  fxSend([[lid(slot, 'ON'), 1]].concat(lightValues(slot, l, st.width, st.height)), `ASENA: Add ${type} light`);
  FX.sel = slot; status(`Added light ${slot + 1}`, 'ok'); refreshInspector();
}

// ---- UI
function fxField(parent, id, label, min, max, soft, digits, unit, slot, key) {
  const st = FX.state, get = () => (slot === undefined ? st.look[id] : st.lights[slot][key]);
  const sf = U.ScrubField({ label, min, max, soft, digits, unit, get, set: v => fxSend([[id, v]], 'ASENA: ' + label),
    onStart: () => fxDrag(true, label), onEnd: () => fxDrag(false),
    key: slot === undefined ? undefined : { state: () => (st.lights[slot].keyed[key] ? 'animated' : 'none-on'),
      toggle: () => host.jsx(`pg_fxKey(${S.aeLayer.compId}, ${S.aeLayer.layerId}, ${id})`).then(aeState) } });
  fields.push(sf); parent.append(sf.el);
}
function fxSwitch(parent, id, label, tip, slot, key) {
  const st = FX.state, get = () => !!(slot === undefined ? st.look[id] : st.lights[slot][key]);
  switchRow(parent, label, get, v => fxSend([[id, v ? 1 : 0]], 'ASENA: ' + label), tip);
}
function fxColor(parent, id, label, slot, key) {
  const st = FX.state, get = () => rgbHex(slot === undefined ? st.look[id] : st.lights[slot][key]);
  const cf = U.ColorField({ label, get, set: v => fxSend([[id, hexRgb(v).concat(1)]], 'ASENA: ' + label),
    onStart: () => fxDrag(true, label), onEnd: () => fxDrag(false), onClose: refreshInspector });
  fields.push(cf); parent.append(cf.el);
}

// Front view of the layer: drag a light, or the aim point of a spot / area light.
function lightPad(parent) {
  const st = FX.state, W = st.width, H = st.height, wrap = h('div', 'pad'), c = h('canvas');
  wrap.dataset.tip = 'Light Map||Front view of the layer. Drag a light or its aim point. Click empty space to move the selected light there.';
  wrap.append(c); parent.append(wrap);
  const d = devicePixelRatio, M = 14 * d;
  const toPx = (x, y) => [M + x / W * (c.width - 2 * M), M + y / H * (c.height - 2 * M)];
  const toLayer = (px, py) => [(px - M) / (c.width - 2 * M) * W, (py - M) / (c.height - 2 * M) * H];
  let hits = [];
  function draw() {
    const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height); hits = [];
    const [x0, y0] = toPx(0, 0), [x1, y1] = toPx(W, H);
    g.fillStyle = 'rgba(255,255,255,.04)'; g.fillRect(x0, y0, x1 - x0, y1 - y0);
    g.strokeStyle = 'rgba(255,255,255,.28)'; g.lineWidth = d; g.strokeRect(x0 + .5, y0 + .5, x1 - x0, y1 - y0);
    g.strokeStyle = 'rgba(255,255,255,.07)';
    for (let i = 1; i < 3; i++) {
      g.beginPath(); g.moveTo(x0 + (x1 - x0) * i / 3, y0); g.lineTo(x0 + (x1 - x0) * i / 3, y1); g.stroke();
      g.beginPath(); g.moveTo(x0, y0 + (y1 - y0) * i / 3); g.lineTo(x1, y0 + (y1 - y0) * i / 3); g.stroke();
    }
    st.lights.forEach((l, i) => {
      if (!l.ON) return;
      const type = FX_TYPES[l.TYPE - 1], sel = i === FX.sel, col = rgbHex(l.COLOR), p = toPx(l.POS[0], l.POS[1]);
      if (type === 'spot' || type === 'area') {
        const q = toPx(l.TARGET[0], l.TARGET[1]);
        g.setLineDash([4 * d, 3 * d]); g.strokeStyle = sel ? 'rgba(255,255,255,.8)' : 'rgba(255,255,255,.35)'; g.lineWidth = d;
        g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke(); g.setLineDash([]);
        g.beginPath(); g.moveTo(q[0], q[1] - 5 * d); g.lineTo(q[0] + 5 * d, q[1]); g.lineTo(q[0], q[1] + 5 * d); g.lineTo(q[0] - 5 * d, q[1]); g.closePath();
        g.fillStyle = '#0d0d0e'; g.fill(); g.stroke();
        hits.push({ x: q[0], y: q[1], i, key: 'TARGET' });
      }
      const gr = g.createRadialGradient(p[0], p[1], 0, p[0], p[1], 22 * d);
      gr.addColorStop(0, hexA(col, .55)); gr.addColorStop(1, hexA(col, 0));
      g.fillStyle = gr; g.beginPath(); g.arc(p[0], p[1], 22 * d, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(p[0], p[1], 6.5 * d, 0, Math.PI * 2); g.fillStyle = col; g.fill();
      g.lineWidth = 2 * d; g.strokeStyle = sel ? '#ffffff' : 'rgba(255,255,255,.5)'; g.stroke();
      g.font = `600 ${10.5 * d}px Inter, sans-serif`; g.fillStyle = sel ? '#ffffff' : 'rgba(255,255,255,.6)';
      g.fillText(`Light ${i + 1}`, p[0] + 10 * d, p[1] - 8 * d);
      hits.push({ x: p[0], y: p[1], i, key: 'POS' });
    });
  }
  function fit() {
    const w = wrap.clientWidth || 260, ht = Math.min(320, w * H / W + 28);
    c.style.width = w + 'px'; c.style.height = ht + 'px'; c.width = Math.round(w * d); c.height = Math.round(ht * d);
    draw();
  }
  let drag = null;
  c.addEventListener('pointerdown', e => {
    const r = c.getBoundingClientRect(), px = (e.clientX - r.left) * d, py = (e.clientY - r.top) * d;
    const hit = hits.slice().reverse().find(k => Math.hypot(k.x - px, k.y - py) < 12 * d);
    const i = hit ? hit.i : FX.sel;
    if (!st.lights[i] || !st.lights[i].ON) return;
    FX.sel = i; c.setPointerCapture(e.pointerId);
    drag = { i, key: hit ? hit.key : 'POS' };
    fxDrag(true, `Move Light ${i + 1}`);
    move(px, py);
  });
  function move(px, py) {
    const [x, y] = toLayer(px, py);
    fxSend([[lid(drag.i, drag.key), [Math.round(x * 10) / 10, Math.round(y * 10) / 10]]], `ASENA: Move Light ${drag.i + 1}`);
    draw(); refreshFields();
  }
  c.addEventListener('pointermove', e => { if (!drag) return; const r = c.getBoundingClientRect(); move((e.clientX - r.left) * d, (e.clientY - r.top) * d); });
  const end = () => { if (!drag) return; drag = null; fxDrag(false); refreshInspector(); };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end); c.addEventListener('lostpointercapture', end);
  FX.padDraw = draw;
  if (wrap.isConnected) fit(); else requestAnimationFrame(fit); // sized now, so the rebuilt panel never shifts a frame later
}

function lightEditor(el) {
  const st = FX.state, i = FX.sel, l = st.lights[i];
  if (!l || !l.ON) return;
  const type = FX_TYPES[l.TYPE - 1], W = st.width, H = st.height;
  const g = group(el, `Light ${i + 1}`);
  lightPad(g);
  const seg = h('div', 'seg');
  FX_TYPES.forEach((t, k) => {
    const b = h('button', t === type ? 'on' : '', t[0].toUpperCase() + t.slice(1));
    b.onclick = () => { fxSend([[lid(i, 'TYPE'), k + 1]], 'ASENA: Light Type'); refreshInspector(); };
    seg.append(b);
  });
  g.append(seg);
  fxColor(g, lid(i, 'COLOR'), 'Color', i, 'COLOR');
  const s = h('div', 'stack');
  fxField(s, lid(i, 'INTENSITY'), 'Intensity', 0, 100, [0, 10], 2, '', i, 'INTENSITY');
  fxField(s, lid(i, 'KELVIN'), 'Temperature', 1000, 20000, [1500, 12000], 0, 'K', i, 'KELVIN');
  if (type !== 'sun') {
    fxField(s, lid(i, 'Z'), 'Distance', -5, 5, [-1.5, 1.5], 2, '', i, 'Z');
    fxField(s, lid(i, 'RADIUS'), 'Falloff', 0.01, 10, [0.05, 3], 2, '', i, 'RADIUS');
  }
  if (type === 'spot') {
    fxField(s, lid(i, 'CONE'), 'Cone Angle', 1, 170, [1, 120], 1, '\u00b0', i, 'CONE');
    fxField(s, lid(i, 'SOFT'), 'Cone Softness', 0, 1, [0, 1], 2, '', i, 'SOFT');
  }
  if (type === 'sun') {
    fxField(s, lid(i, 'AZ'), 'Direction', -360, 360, [-180, 180], 1, '\u00b0', i, 'AZ');
    fxField(s, lid(i, 'EL'), 'Elevation', -90, 90, [-90, 90], 1, '\u00b0', i, 'EL');
  }
  if (type !== 'sun') fxField(s, lid(i, 'GLOW'), 'Glow', 0, 4, [0, 2], 2, '', i, 'GLOW');
  g.append(s);
  const pos = h('div', 'row2');
  pointFields(pos, i, 'POS', W, H);
  g.append(h('div', 'group-title', 'Position')); g.append(pos);
  fxSwitch(g, lid(i, 'SHADOWS'), 'Casts Shadows', 'Casts Shadows||Contact shadows from this light, traced over the depth pass.', i, 'SHADOWS');
  const ops = h('div', 'row2'); ops.style.marginTop = '6px';
  ops.append(btn('Show Handles', 'pointer', 'ghost', () => host.jsx(`pg_fxSelect(${S.aeLayer.compId}, ${S.aeLayer.layerId})`),
    'Show Handles||Selects the effect so its Position and Aim At handles appear in the Composition panel.'));
  ops.append(btn('Delete', 'trash', 'ghost', () => { fxSend([[lid(i, 'ON'), 0]], `ASENA: Delete Light ${i + 1}`); refreshInspector(); }, 'Delete Light||Switches this light slot off.'));
  g.append(ops);
}
function pointFields(parent, i, key, W, H) {
  const st = FX.state;
  [0, 1].forEach(axis => {
    const sf = U.ScrubField({ label: axis ? 'Y' : 'X', min: -(axis ? H : W) * 5, max: (axis ? H : W) * 6, soft: [-(axis ? H : W) * 0.25, (axis ? H : W) * 1.25], digits: 0,
      get: () => st.lights[i][key][axis],
      set: v => { const p = st.lights[i][key].slice(); p[axis] = v; fxSend([[lid(i, key), p]], `ASENA: Move Light ${i + 1}`); },
      onStart: () => fxDrag(true, `Move Light ${i + 1}`), onEnd: () => fxDrag(false),
      key: { state: () => (st.lights[i].keyed[key] ? 'animated' : 'none-on'), toggle: () => host.jsx(`pg_fxKey(${S.aeLayer.compId}, ${S.aeLayer.layerId}, ${lid(i, key)})`).then(aeState) } });
    fields.push(sf); parent.append(sf.el);
  });
}

// ---- pass export: one pass as PNG sequence / MP4 / MOV, or every pass as a ZIP
const PASS_LABELS = { source: 'Source', alpha: 'Alpha Matte', depth: 'Depth', normal: 'Normal', basecolor: 'Base Color', roughness: 'Roughness', specular: 'Specular', metallic: 'Metallic' };
function passFiles(key) {
  const pat = S.man.passes[key], dir = path.join(S.dir, path.dirname(pat)), re = new RegExp('^' + path.basename(pat).replace(/[.]/g, '\\.').replace('%05d', '\\d{5}') + '$');
  return fs.readdirSync(dir).filter(f => re.test(f)).sort().map(f => path.join(dir, f));
}
function ffmpeg(args) {
  return new Promise((res, rej) => {
    const p = require('child_process').spawn(FFMPEG, ['-v', 'error', '-y'].concat(args), { windowsHide: true });
    let err = ''; p.stderr.on('data', d => { err += d; });
    p.on('close', c => (c ? rej(new Error('ffmpeg: ' + err.trim())) : res()));
  });
}
async function exportPass(key, kind) {
  const base = `${(S.aeLayer && S.aeLayer.safeName) || 'ASENA'}_${key}`;
  const inArgs = ['-framerate', S.man.fps_rational || String(S.man.fps), '-start_number', '1', '-i', path.join(S.dir, S.man.passes[key])];
  jobShow('Saving ' + PASS_LABELS[key]);
  try {
    if (kind === 'png') {
      const dir = await host.open({ title: `Folder for the ${PASS_LABELS[key]} PNG sequence`, dir: true }); if (!dir) return;
      const out = path.join(dir, base); fs.mkdirSync(out, { recursive: true });
      passFiles(key).forEach(f => fs.copyFileSync(f, path.join(out, path.basename(f))));
      status(`Saved ${PASS_LABELS[key]} PNG sequence to ${out}`, 'ok');
    } else {
      const ext = kind === 'mp4' ? 'mp4' : 'mov';
      const file = await host.save({ title: `Save ${PASS_LABELS[key]}`, name: `${base}.${ext}`, exts: [ext] }); if (!file) return;
      const codec = kind === 'mp4' ? ['-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2']
        : ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', key === 'source' ? 'yuva444p10le' : 'yuv444p10le'];
      await ffmpeg(inArgs.concat(codec, [file]));
      status(`Saved ${path.basename(file)}`, 'ok');
    }
  } catch (e) { status(e.message, 'err'); } finally { jobHide(); }
}
async function exportAllZip() {
  const file = await host.save({ title: 'Save All Passes', name: `${(S.aeLayer && S.aeLayer.safeName) || 'ASENA'}_passes.zip`, exts: ['zip'] }); if (!file) return;
  jobShow('Zipping passes');
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    await new Promise((res, rej) => require('child_process').execFile(process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-a', '-c', '-f', file, '-C', S.dir, '.'], { windowsHide: true }, e => (e ? rej(e) : res())));
    status(`Saved ${path.basename(file)}`, 'ok');
  } catch (e) { status('Could not write the ZIP: ' + e.message, 'err'); } finally { jobHide(); }
}
function passMenu(key, x, y) {
  U.contextMenu(x, y, [
    { label: 'Save as PNG Sequence\u2026', run: () => exportPass(key, 'png') },
    { label: 'Save as MP4\u2026', run: () => exportPass(key, 'mp4') },
    { label: 'Save as MOV (ProRes 4444)\u2026', run: () => exportPass(key, 'mov') },
    '-',
    { label: 'Save All Passes as ZIP\u2026', run: exportAllZip },
  ]);
}
function passList(el) {
  const g = group(el, 'Passes');
  const ol = h('div', 'outliner');
  Object.keys(PASS_LABELS).filter(k => S.man.passes[k]).forEach(k => {
    const row = h('div', 'ol-row', `<span class="name">${PASS_LABELS[k]}</span><span class="mono muted">PNG \u00b7 ${esc(S.man.frames)} fr</span>`);
    row.dataset.tip = `${PASS_LABELS[k]}||Right-click to save this pass as a PNG sequence, MP4 or MOV.`;
    row.oncontextmenu = e => { e.preventDefault(); passMenu(k, e.clientX, e.clientY); };
    row.onclick = e => passMenu(k, e.clientX, e.clientY);
    ol.append(row);
  });
  g.append(ol);
  g.append(btn('Save All Passes as ZIP', 'export', 'block', exportAllZip, 'Save All Passes||Every pass and the manifest in one ZIP.'));
}

// ---- updates: asenatools.com/relight/ae/latest.json (written by tools/release.ps1). The panel downloads the bundle,
// checks its SHA-256, unpacks it and starts the installer, which finishes once After Effects closes.
const UPDATE_FEED = 'https://asenatools.com/relight/ae/latest.json';
function panelVersion() {
  try { return (fs.readFileSync(path.join(HERE, '..', 'CSXS', 'manifest.xml'), 'utf8').match(/ExtensionBundleVersion="([^"]+)"/) || [])[1] || '0.0.0'; }
  catch (e) { return '0.0.0'; }
}
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
// https only; plain http just for a loopback test server, and only when the test harness sets this (non-persisted) global
const insecureOk = url => window.PG_TEST_UPDATES === true && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url);
function fetchTo(url, file, onProgress, hops) { // https GET to a Buffer (file null) or a file; follows https redirects
  return new Promise((resolve, reject) => {
    if (!url.startsWith('https:') && !insecureOk(url)) return reject(new Error('Refusing insecure update URL: ' + url));
    const mod = url.startsWith('https:') ? require('https') : require('http');
    const req = mod.get(url, { headers: { 'User-Agent': 'AsenaRelight-Updater' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (hops || 0) < 5) {
        res.resume(); return resolve(fetchTo(new URL(res.headers.location, url).href, file, onProgress, (hops || 0) + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} for ${url}`)); }
      const total = +res.headers['content-length'] || 0, parts = []; let got = 0;
      const out = file ? fs.createWriteStream(file) : null;
      res.on('data', d => { got += d.length; if (out) out.write(d); else parts.push(d); if (onProgress && total) onProgress(got / total); });
      res.on('end', () => { if (out) out.end(() => resolve(file)); else resolve(Buffer.concat(parts)); });
      res.on('error', reject);
    });
    req.setTimeout(15000, () => req.destroy(new Error('Timed out reaching ' + new URL(url).host)));
    req.on('error', reject);
  });
}
async function aeCheckUpdate(feed) {
  try {
    feed = feed || UPDATE_FEED;
    const info = JSON.parse((await fetchTo(feed, null)).toString('utf8'));
    const url = new URL(info.url, feed).href;
    if (!/^\d+\.\d+\.\d+$/.test(info.version) || !/^[0-9a-f]{64}$/i.test(info.sha256) || !(url.startsWith('https:') || insecureOk(url))) return; // malformed feed: ignore
    if (newer(info.version, panelVersion())) {
      FX.update = Object.assign(info, { url });
      if (S.tab === 'live') refreshInspector();
    }
  } catch (e) { /* offline or no feed yet: say nothing */ }
}
async function aeInstallUpdate() {
  const u = FX.update, os = require("os"), crypto = require("crypto");
  jobShow("Downloading update");
  try {
    if (!/^\d+\.\d+\.\d+$/.test(u.version) || !/^[0-9a-f]{64}$/i.test(u.sha256)) throw new Error("The update feed is invalid.");
    const exe = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asena-update-")), "AsenaRelight-AE-Setup-" + u.version + ".exe");
    await fetchTo(u.url, exe, f => jobUpdate(f, `${Math.round(f * 100)}%`, `ASENA Relight ${u.version}`, ""));
    const sum = crypto.createHash("sha256").update(fs.readFileSync(exe)).digest("hex");
    if (sum !== u.sha256.toLowerCase()) { fs.unlinkSync(exe); throw new Error("The download is damaged (checksum mismatch). Try again."); }
    FX.update.ready = exe;
    // the installer asks Windows for permission, waits until After Effects is closed, then installs
    // Start-Process goes through the Windows shell, which shows the permission prompt (a direct spawn is refused: needs elevation);
    // the path travels in an env var so no shell ever parses it
    if (!window.PG_NO_ELEVATE) spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:ASENA_SETUP -ArgumentList '/WAITAE'"],
      { detached: true, stdio: "ignore", windowsHide: true, env: Object.assign({}, process.env, { ASENA_SETUP: exe }) }).unref(); // tests stop here
    status(`ASENA Relight ${u.version} downloaded. Approve the Windows prompt, then close After Effects to finish.`, "ok");
  } catch (e) { status("Update failed: " + e.message, "err"); }
  jobHide(); refreshInspector();
}
function updateCard(el) {
  const u = FX.update; if (!u) return;
  const g = group(el, 'Update');
  g.append(h('div', 'live-card', `<b>ASENA Relight ${esc(u.version)}</b><span class="mono muted">installed ${esc(panelVersion())}</span>${u.notes ? `<span class="muted">${esc(u.notes)}</span>` : ''}`));
  if (u.ready) g.append(h('p', 'note', 'Downloaded. Close After Effects to finish installing; it opens with the new version next time.'));
  else g.append(btn('Update Now', 'export', 'primary block', aeInstallUpdate, 'Update Now||Downloads the new panel and effect, then installs them when After Effects closes.'));
}

function tabLive(el) {
  updateCard(el);
  const st = FX.state, has = st && st.fx;
  const g1 = group(el, 'Source Layer');
  if (has) g1.append(h('div', 'live-card', `<b>${esc(st.layer)}</b><span class="mono muted">${esc(st.comp)} \u00b7 ${esc(st.width)}\u00d7${esc(st.height)}${S.man ? ` \u00b7 ${esc(S.man.frames)} fr` : ''}</span>`));
  else g1.append(h('p', 'note', 'Select the footage layer in the active composition. Masks, Roto Brush and effects on it are included.'));
  g1.append(btn(has ? 'Regenerate From Selected Layer' : 'Relight Selected Layer', 'film', has ? 'block' : 'primary block', aeGenerate,
    'Relight Selected Layer||Builds depth, normal and matte passes for the selected layer, then puts the ASENA Relight effect on it. Nothing is added to the timeline.'));
  if (!has) { if (S.man && S.aeLayer && S.aeLayer.layerId) g1.append(btn('Apply ASENA Relight', 'cube', 'primary block', aeApplyFx, 'Apply ASENA Relight||Puts the effect back on the layer using the existing passes.')); return; }

  const g = group(el, 'Looks');
  const grid = h('div', 'preset-grid');
  PRESETS.forEach(pr => {
    const b = h('button', 'preset', `<i class="pv" style="background:${pr.bg}"></i><span>${pr.name}</span>`);
    b.dataset.tip = `${pr.name}||Sets the lights and look. Replaces the previous look; one Ctrl+Z undoes it.`;
    b.onclick = () => aeApplyPreset(pr);
    grid.append(b);
  });
  g.append(grid);

  const g2 = group(el, 'Lights');
  const ol = h('div', 'outliner');
  st.lights.forEach((l, i) => {
    if (!l.ON) return;
    const type = FX_TYPES[l.TYPE - 1];
    const row = h('div', 'ol-row' + (i === FX.sel ? ' sel' : ''), `<span class="kind" style="color:${rgbHex(l.COLOR)}">${icon(type)}</span><span class="name">Light ${i + 1}</span><span class="mono muted">${type}</span>`);
    row.onclick = () => { FX.sel = i; refreshInspector(); };
    ol.append(row);
  });
  if (!ol.children.length) g2.append(h('p', 'note', 'No lights yet. Add one, or pick a look.'));
  else g2.append(ol);
  const add = h('div', 'row4');
  [['point', 'Point'], ['spot', 'Spot'], ['sun', 'Sun'], ['area', 'Area']].forEach(([k, lab]) => {
    add.append(btn(lab, k, '', () => aeAddLight(k), `Add ${lab} Light||Adds a ${lab.toLowerCase()} light (up to four).`));
  });
  g2.append(add);
  lightEditor(el);

  const g3 = group(el, 'Look');
  // Keep Original Look: the look sliders go back to neutral and stay locked until it is switched off again.
  if (FX.lockLook === undefined || FX.lockFor !== st.layerId) { FX.lockFor = st.layerId; FX.lockLook = LOOK_NEUTRAL.every(([id, v]) => Math.abs(st.look[id] - v) < 1e-4); }
  switchRow(g3, 'Keep Original Look', () => FX.lockLook, v => {
    FX.lockLook = v;
    if (v) fxSend(LOOK_NEUTRAL, 'ASENA: Keep Original Look');
    refreshInspector();
  }, 'Keep Original Look||Resets Original, Ambient, Exposure, Contrast, Saturation, Depth Scale and Rim Wrap and locks them. Switch off to adjust them.');
  const s = h('div', 'stack' + (FX.lockLook ? ' locked' : ''));
  fxField(s, FXP.ORIGINAL, 'Original', 0, 4, [0, 2], 2, '');
  fxField(s, FXP.AMBIENT, 'Ambient', 0, 4, [0, 1], 2, '');
  fxField(s, FXP.EXPOSURE, 'Exposure', -10, 10, [-4, 4], 2, '');
  fxField(s, FXP.CONTRAST, 'Contrast', 0, 4, [0, 2], 2, '');
  fxField(s, FXP.SATURATION, 'Saturation', 0, 4, [0, 2], 2, '');
  fxField(s, FXP.DEPTHSCALE, 'Depth Scale', 0, 4, [0, 1], 2, '');
  fxField(s, FXP.RIM, 'Rim Wrap', 0, 4, [0, 2], 2, '');
  g3.append(s);
  fxSwitch(g3, FXP.KEEPLOOK, 'Use Footage Colors', 'Use Footage Colors||Lights tint the footage\u2019s own colours, so line art and flat colours stay intact. Off: relights from the base colour pass.');
  fxSwitch(g3, FXP.USEMATTE, 'Use Matte', 'Use Matte||Relights only the subject inside the alpha pass.');
  const bg = h('div', 'seg'); bg.style.marginTop = '6px';
  [['Keep Background', 1], ['Transparent', 2]].forEach(([lab, val]) => {
    const b = h('button', st.look[FXP.BACKGROUND] === val ? 'on' : '', lab);
    b.dataset.tip = val === 1 ? 'Keep Background||The original footage stays behind the relit subject.' : 'Transparent||Only the relit subject; everything outside the matte is transparent.';
    b.onclick = () => { fxSend([[FXP.BACKGROUND, val]], 'ASENA: Background'); refreshInspector(); };
    bg.append(b);
  });
  g3.append(bg);
  fxSwitch(g3, FXP.SHADOWS, 'Contact Shadows', 'Contact Shadows||Shadows traced over the depth pass.');

  if (S.man) passList(el);
}

// ------------------------------------------------------------------ boot
U.initTooltips();
if (IS_AE) { // AE: Relight + Matte only; lighting controls live in AE itself (lights + Effect Controls)
  const t = document.querySelector('.tabs button[data-tab=light]'); t.dataset.tab = 'live'; t.textContent = 'Relight'; S.tab = 'live';
  document.querySelectorAll('.tabs button[data-tab=scene], .tabs button[data-tab=effects]').forEach(b => b.remove());
  aeCheckUpdate();
  aeLoadFx().then(aeWatch).catch(e => status('Could not load effect.jsx: ' + e.message, 'err'));
}
TL = new AsenaTimeline($('tlTree'), $('tlCanvas'), timelineApi);
refreshInspector(); syncUndo(); setTool('light');
window.PG = { S, openPasses, exportVideo, showFrame, addLight, setTool, setView, refreshAll, draw, jobShow, jobUpdate, jobHide, buildPassbar,
  applyPreset, PRESETS, setValue, toggleStopwatch, evalRig, TL: () => TL, setTlMode, undo, redo, strokeCanvas, updateRotoPreview, applyBackground,
  refreshInspector, openSheet, drawOverlay, hits: () => hits, saveProject, openProject, aeState, aeCheckUpdate, FX };
