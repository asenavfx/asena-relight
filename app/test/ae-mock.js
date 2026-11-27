// Dev-only preload: a fake After Effects CEP host so the panel can be exercised without AE.
// Records every evalScript call in window.__aeCalls; the effect's values live in window.__fx.
window.__aeCalls = [];
const LIGHT0 = 20, LCOUNT = 17, L = { ON: 1, TYPE: 2, POS: 3, Z: 4, TARGET: 5, AZ: 6, EL: 7, COLOR: 8, KELVIN: 9, INTENSITY: 10, RADIUS: 11, CONE: 12, SOFT: 13, GLOW: 14, SHADOWS: 15 };
window.__fx = null; // { values: {id: value} } once applied
function fxDefaults() {
  const v = { 1: 0, 3: 1, 4: 1, 5: 0, 6: [1, 1, 1, 1], 7: 0, 8: 1, 9: 1, 10: 0.25, 11: 1, 12: 1, 13: 1, 14: 1, 15: 1, 16: 0, 17: 0.3, 18: [0.1, 0.14, 0.2, 1] };
  for (let s = 0; s < 4; s++) {
    const b = LIGHT0 + s * LCOUNT;
    Object.assign(v, { [b + L.ON]: s === 0 ? 1 : 0, [b + L.TYPE]: 1, [b + L.POS]: [237.6, 237.6], [b + L.Z]: 0.6, [b + L.TARGET]: [540, 540], [b + L.AZ]: -35,
      [b + L.EL]: 30, [b + L.COLOR]: [1, 1, 1, 1], [b + L.KELVIN]: 5200, [b + L.INTENSITY]: 2, [b + L.RADIUS]: 0.8, [b + L.CONE]: 28, [b + L.SOFT]: 0.35,
      [b + L.GLOW]: 0, [b + L.SHADOWS]: 1 });
  }
  return { values: v };
}
function args(code, name) { return JSON.parse('[' + code.slice(name.length + 1, -1) + ']'); }
window.__adobe_cep__ = {
  evalScript(code, cb) {
    try { return this._eval(code, cb); } catch (e) { window.__aeMockError = e.stack; setTimeout(() => cb(JSON.stringify({ ok: false, error: 'mock: ' + e.message })), 5); }
  },
  _eval(code, cb) {
    window.__aeCalls.push(code);
    const name = code.split('(')[0];
    const ok = o => setTimeout(() => cb(JSON.stringify(Object.assign({ ok: true }, o))), 5);
    if (name === 'pg_fxState') {
      if (!window.__fx) return ok({ fx: false });
      const v = window.__fx.values, look = {};
      [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].forEach(id => { look[id] = v[id]; });
      const lights = [0, 1, 2, 3].map(s => { const l = { keyed: {} }; Object.keys(L).forEach(k => { l[k] = v[LIGHT0 + s * LCOUNT + L[k]]; l.keyed[k] = false; }); return l; });
      return ok({ fx: true, compId: 1, comp: 'Shot 010', layerId: 5, layer: 'bebe1.mp4', width: 1080, height: 1080, look, lights, link: v[1], time: 0 });
    }
    if (name === 'pg_applyEffect') { const a = args(code, name); window.__fx = window.__fx || fxDefaults(); window.__fx.values[1] = a[2]; return ok({}); }
    if (name === 'pg_fxSet') { const a = args(code, name), o = JSON.parse(a[2]); o.values.forEach(([id, val]) => { window.__fx.values[id] = val; }); return ok({}); }
    return ok({});
  },
};
window.cep = { fs: { showOpenDialogEx: () => ({ data: window.__openPath ? [window.__openPath] : [] }), showSaveDialogEx: () => ({ data: window.__savePath || '' }) } };
