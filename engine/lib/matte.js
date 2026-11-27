// Automatic foreground matte from a small salient-object model (U²-Net family, Apache-2.0).
// Model output is coarse (320 px), so edges are snapped to the image with a guided filter
// and smoothed over time to stop flicker.
const ort = require('onnxruntime-node');
const path = require('path');
const { guidedFilter, resizeBilinear, lumOf } = require('./img');

const DEFAULT_MATTE = path.join(__dirname, '..', 'models', 'u2netp.onnx');
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
const SIZE = 320;

class MatteModel {
  static async create(modelPath = DEFAULT_MATTE) {
    const m = new MatteModel();
    const base = { logSeverityLevel: 3 };
    const providers = process.platform === 'win32' ? ['dml', 'cpu'] : ['cpu'];
    try { m.session = await ort.InferenceSession.create(modelPath, { ...base, executionProviders: providers }); }
    catch { m.session = await ort.InferenceSession.create(modelPath, { ...base, executionProviders: ['cpu'] }); }
    m.input = m.session.inputNames[0];
    m.output = m.session.outputNames[0];
    return m;
  }

  // rgba Buffer -> Float32Array alpha 0..1 at full res. state carries the previous matte.
  async run(rgba, w, h, state, temporal = 0.35) {
    const lum = lumOf(rgba, w, h);
    const plane = SIZE * SIZE, x = new Float32Array(plane * 3);
    let mx = 1e-6;
    for (let i = 0; i < w * h * 4; i += 4) mx = Math.max(mx, rgba[i], rgba[i + 1], rgba[i + 2]);
    for (let c = 0; c < 3; c++) {
      const ch = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) ch[i] = rgba[i * 4 + c] / mx;
      const small = resizeBilinear(ch, w, h, SIZE, SIZE);
      for (let i = 0; i < plane; i++) x[c * plane + i] = (small[i] - MEAN[c]) / STD[c];
    }
    const out = (await this.session.run({ [this.input]: new ort.Tensor('float32', x, [1, 3, SIZE, SIZE]) }))[this.output].data;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < plane; i++) { lo = Math.min(lo, out[i]); hi = Math.max(hi, out[i]); }
    const norm = new Float32Array(plane);
    for (let i = 0; i < plane; i++) norm[i] = (out[i] - lo) / Math.max(hi - lo, 1e-6);

    const up = resizeBilinear(norm, SIZE, SIZE, w, h);
    const r = Math.max(4, Math.round(Math.max(w, h) / 200));
    const a = guidedFilter(lum, up, w, h, r, 1e-4);
    for (let i = 0; i < a.length; i++) {
      let v = (a[i] - 0.5) * 1.6 + 0.5; // firm up the soft middle, keep a thin soft edge
      v = v < 0 ? 0 : v > 1 ? 1 : v;
      if (state.prevMatte && temporal > 0) v = v * (1 - temporal) + state.prevMatte[i] * temporal;
      a[i] = v;
    }
    state.prevMatte = a;
    return a;
  }
}

module.exports = { MatteModel, DEFAULT_MATTE };
