// Monocular depth via ONNX (Depth Anything V2 Small by default). Output: relative inverse depth, higher = nearer.
const ort = require('onnxruntime-node');
const path = require('path');

const DEFAULT_MODEL = path.join(__dirname, '..', 'models', 'depth_anything_v2_small_fp16.onnx');
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

class DepthModel {
  static async create(modelPath = DEFAULT_MODEL, size = 518) {
    const m = new DepthModel();
    m.size = size;
    const providers = process.platform === 'win32' ? ['dml', 'cpu'] : ['cpu'];
    const base = { logSeverityLevel: 3 };
    try { m.session = await ort.InferenceSession.create(modelPath, { ...base, executionProviders: providers }); }
    catch { m.session = await ort.InferenceSession.create(modelPath, { ...base, executionProviders: ['cpu'] }); }
    m.input = m.session.inputNames[0];
    m.output = m.session.outputNames[0];
    return m;
  }

  // rgba: Buffer (w*h*4). Returns { data: Float32Array, w, h } at model resolution.
  async run(rgba, w, h) {
    const s = this.size / Math.max(w, h);
    const mw = Math.max(14, Math.round(w * s / 14) * 14), mh = Math.max(14, Math.round(h * s / 14) * 14);
    const plane = mw * mh, x = new Float32Array(plane * 3);
    const sx = w / mw, sy = h / mh;
    for (let y = 0; y < mh; y++) {
      const fy = Math.min(Math.max((y + 0.5) * sy - 0.5, 0), h - 1), y0 = fy | 0, y1 = Math.min(y0 + 1, h - 1), ty = fy - y0;
      for (let xx = 0; xx < mw; xx++) {
        const fx = Math.min(Math.max((xx + 0.5) * sx - 0.5, 0), w - 1), x0 = fx | 0, x1 = Math.min(x0 + 1, w - 1), tx = fx - x0;
        for (let c = 0; c < 3; c++) {
          const p = (a, b) => rgba[(a * w + b) * 4 + c];
          const top = p(y0, x0) + (p(y0, x1) - p(y0, x0)) * tx, bot = p(y1, x0) + (p(y1, x1) - p(y1, x0)) * tx;
          x[c * plane + y * mw + xx] = ((top + (bot - top) * ty) / 255 - MEAN[c]) / STD[c];
        }
      }
    }
    const res = await this.session.run({ [this.input]: new ort.Tensor('float32', x, [1, 3, mh, mw]) });
    const out = res[this.output];
    const dims = out.dims, oh = dims[dims.length - 2], ow = dims[dims.length - 1];
    return { data: Float32Array.from(out.data), w: ow, h: oh };
  }
}

module.exports = { DepthModel, DEFAULT_MODEL };
