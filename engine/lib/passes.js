// Turns one RGBA frame + raw model depth into the 8 passes. Code-only except depth.
const { boxBlur, guidedFilter, resizeBilinear } = require('./img');

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

function percentile(values, q) {
  if (!values.length) return 0;
  const s = Float32Array.from(values).sort();
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))];
}

// state carries temporal info between frames: { prev, lo, hi }
// matte: optional Float32Array alpha (auto model or roto brush) that replaces the footage alpha.
function makePasses(rgba, w, h, rawDepth, state, opt, matte) {
  const n = w * h;
  const lum = new Float32Array(n), alpha = new Float32Array(n), sat = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = rgba[j] / 255, g = rgba[j + 1] / 255, b = rgba[j + 2] / 255;
    lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    sat[i] = mx > 0 ? (mx - mn) / mx : 0;
    alpha[i] = matte ? matte[i] : opt.alpha === 'keep' ? rgba[j + 3] / 255 : 1;
  }

  // --- depth: temporal alignment at model res, then edge-aware upsample ---
  const { data: d, w: dw, h: dh } = rawDepth;
  const dn = d.length;
  let cur = d;
  if (state.prev && state.prev.length === dn && opt.temporal > 0) {
    // least-squares scale/shift so this frame's depth matches the last one (kills flicker)
    let md = 0, mp = 0;
    for (let i = 0; i < dn; i++) { md += d[i]; mp += state.prev[i]; }
    md /= dn; mp /= dn;
    let cov = 0, va = 0;
    for (let i = 0; i < dn; i++) { const a = d[i] - md; cov += a * (state.prev[i] - mp); va += a * a; }
    const sc = va > 1e-9 ? cov / va : 1, sh = mp - sc * md;
    const k = opt.temporal;
    cur = new Float32Array(dn);
    for (let i = 0; i < dn; i++) cur[i] = (sc * d[i] + sh) * (1 - k) + state.prev[i] * k;
  }
  state.prev = cur;

  const aLow = resizeBilinear(alpha, w, h, dw, dh);
  const fg = [];
  for (let i = 0; i < dn; i += 3) if (aLow[i] > 0.5) fg.push(cur[i]);
  if (fg.length < 16) for (let i = 0; i < dn; i += 3) fg.push(cur[i]);
  let lo = percentile(fg, 0.01), hi = percentile(fg, 0.99);
  if (state.hi !== undefined && opt.temporal > 0) { // smooth the range too
    lo = state.lo * 0.8 + lo * 0.2; hi = state.hi * 0.8 + hi * 0.2;
  }
  state.lo = lo; state.hi = hi;
  const span = Math.max(hi - lo, 1e-6);
  const norm = new Float32Array(dn);
  for (let i = 0; i < dn; i++) norm[i] = clamp01((cur[i] - lo) / span);

  const up = resizeBilinear(norm, dw, dh, w, h);
  const gr = Math.max(4, Math.round(Math.max(w, h) / 240));
  const depth = guidedFilter(lum, up, w, h, gr, 1e-3);
  for (let i = 0; i < n; i++) depth[i] = clamp01(depth[i]);

  // --- normal (OpenGL, +Y up) from depth shape + fine image detail ---
  const shape = new Float32Array(n);
  for (let i = 0; i < n; i++) shape[i] = depth[i] * alpha[i];
  const sd = boxBlur(shape, w, h, Math.max(1, Math.round(w / 640)));
  const detailSrc = boxBlur(lum, w, h, 1);
  const S = w * opt.normalStrength, D = opt.normalDetail;
  const normal = Buffer.alloc(n * 3);
  for (let y = 0; y < h; y++) {
    const yu = Math.max(y - 1, 0), yd = Math.min(y + 1, h - 1);
    for (let x = 0; x < w; x++) {
      const i = y * w + x, xl = y * w + Math.max(x - 1, 0), xr = y * w + Math.min(x + 1, w - 1);
      const gx = (sd[xr] - sd[xl]) * 0.5 * S + (detailSrc[xr] - detailSrc[xl]) * 0.5 * D;
      const gy = (sd[yd * w + x] - sd[yu * w + x]) * 0.5 * S + (detailSrc[yd * w + x] - detailSrc[yu * w + x]) * 0.5 * D;
      let nx = -gx, ny = gy, nz = 1; // image y points down, OpenGL y points up
      const l = Math.hypot(nx, ny, nz);
      nx /= l; ny /= l; nz /= l;
      if (alpha[i] < 0.01) { nx = 0; ny = 0; nz = 1; }
      normal[i * 3] = Math.round((nx * 0.5 + 0.5) * 255);
      normal[i * 3 + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normal[i * 3 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
    }
  }

  // --- base colour: divide out the low-frequency shading (retinex-style, partial strength) ---
  const shade = boxBlur(lum, w, h, Math.max(2, Math.round(w / 60)));
  let mean = 0, cnt = 0;
  for (let i = 0; i < n; i++) if (alpha[i] > 0.5) { mean += lum[i]; cnt++; }
  mean = cnt ? mean / cnt : 0.5;
  // --- material heuristics: small bright desaturated spots read as glossy ---
  const local = boxBlur(lum, w, h, Math.max(2, Math.round(w / 200)));

  const basecolor = Buffer.alloc(n * 3), rough = Buffer.alloc(n), spec = Buffer.alloc(n), metal = Buffer.alloc(n);
  const alpha8 = Buffer.alloc(n), depth16 = Buffer.alloc(n * 2);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    let f = mean / Math.max(shade[i], 0.04);
    f = 1 + (Math.min(Math.max(f, 0.5), 2) - 1) * opt.delight;
    basecolor[i * 3] = Math.min(255, rgba[j] * f);
    basecolor[i * 3 + 1] = Math.min(255, rgba[j + 1] * f);
    basecolor[i * 3 + 2] = Math.min(255, rgba[j + 2] * f);
    const hl = clamp01((lum[i] - local[i]) * 5) * (1 - sat[i]);
    rough[i] = Math.round(clamp01(0.8 - 0.5 * hl) * 255);
    spec[i] = Math.round(clamp01(0.5 + 0.3 * hl) * 255);
    metal[i] = Math.round(clamp01((hl * sat[i] * lum[i] - 0.15) * 4) * 255); // near zero except saturated glints
    alpha8[i] = Math.round(alpha[i] * 255);
    depth16.writeUInt16LE(Math.round(depth[i] * 65535), i * 2);
  }
  return { alpha: alpha8, depth: depth16, normal, basecolor, roughness: rough, specular: spec, metallic: metal };
}

module.exports = { makePasses };
