// Roto brush: strokes on keyframes -> mask -> carried through the clip. Code only, no model.
// Method: geodesic segmentation (Bai & Sapiro 2007) on a colour-likelihood map, propagated frame to
// frame SnapCut-style (Bai et al. 2009) with a shrunk shape prior instead of local classifiers + flow.
// Shared by the engine and the viewer's live preview, so: Node 12 / Chromium 74 syntax only.
const { boxBlur, guidedFilter, resizeBilinear } = require('./img');

const LOW = 360; // working resolution (long side)
// Tuned on test/roto.test.js (grainy synthetic, IoU 0.98) and an anime frame (hair spikes kept).
const EDGE = 4;          // weight of image edges in the geodesic cost (0 = colour only: cuts go blobby)
const EDGE_FLOOR = 0.03; // contrast below this is grain, not an edge (0.1 already turns blobby)

function lowSize(w, h) {
  const s = LOW / Math.max(w, h);
  return [Math.max(8, Math.round(w * s)), Math.max(8, Math.round(h * s))];
}

// rgb: Uint8 RGBA (4 ch). 16 levels per channel -> 4096-bin colour histogram.
function bin(px, i) { return ((px[i * 4] >> 4) << 8) | ((px[i * 4 + 1] >> 4) << 4) | (px[i * 4 + 2] >> 4); }

function colourModel(px, n, seeds, want) {
  const hst = new Float32Array(4096);
  let c = 0;
  for (let i = 0; i < n; i++) if (seeds[i] === want) { hst[bin(px, i)]++; c++; }
  if (!c) return null;
  // smooth across neighbouring bins so unseen-but-similar colours still score
  const out = new Float32Array(4096);
  for (let r = 0; r < 16; r++) for (let g = 0; g < 16; g++) for (let b = 0; b < 16; b++) {
    let s = 0;
    for (let dr = -1; dr <= 1; dr++) for (let dg = -1; dg <= 1; dg++) for (let db = -1; db <= 1; db++) {
      const R = r + dr, G = g + dg, B = b + db;
      if (R < 0 || G < 0 || B < 0 || R > 15 || G > 15 || B > 15) continue;
      s += hst[(R << 8) | (G << 4) | B] * (dr || dg || db ? 0.35 : 1);
    }
    out[(r << 8) | (g << 4) | b] = (s + 0.01) / c;
  }
  return out;
}

function blendModels(a, b, t) {
  if (!a) return b; if (!b) return a;
  const o = new Float32Array(4096);
  for (let i = 0; i < 4096; i++) o[i] = a[i] * (1 - t) + b[i] * t;
  return o;
}

// Lightly smoothed colour (0..1, 3 per pixel) so film grain / sensor noise doesn't read as edges.
function smoothRgb(px, w, h) {
  const n = w * h, out = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) {
    const ch = new Float32Array(n);
    for (let i = 0; i < n; i++) ch[i] = px[i * 4 + c] / 255;
    const b = boxBlur(ch, w, h, 1);
    for (let i = 0; i < n; i++) out[i * 3 + c] = b[i];
  }
  return out;
}

// Edge strength between neighbours: small contrast (grain) costs nothing, real outlines cost a lot.
function edgeCost(sm, i, j) {
  const dr = sm[i * 3] - sm[j * 3], dg = sm[i * 3 + 1] - sm[j * 3 + 1], db = sm[i * 3 + 2] - sm[j * 3 + 2];
  const d = Math.sqrt((dr * dr + dg * dg + db * db) / 3);
  const e = (d - EDGE_FLOOR) / 0.2;
  return e <= 0 ? 0 : e >= 1 ? 1 : e;
}

// Dijkstra on the 4-connected grid. Step cost = colour-likelihood change + image edge strength
// (so cuts snap to outlines, which anime line art makes very strong) + a small spatial term.
function geodesic(p, sm, w, h, seeds, want) {
  // Float64 everywhere: Float32 storage rounds up past the Float64 comparison and re-queues nodes forever.
  const n = w * h, dist = new Float64Array(n).fill(Infinity), done = new Uint8Array(n);
  const heapI = new Int32Array(n * 4 + 16), heapD = new Float64Array(n * 4 + 16);
  let size = 0;
  const push = (i, d) => {
    let k = size++;
    while (k > 0) { const par = (k - 1) >> 1; if (heapD[par] <= d) break; heapI[k] = heapI[par]; heapD[k] = heapD[par]; k = par; }
    heapI[k] = i; heapD[k] = d;
  };
  const pop = () => {
    const top = heapI[0], last = heapI[--size], ld = heapD[size];
    let k = 0;
    for (;;) {
      let c = 2 * k + 1; if (c >= size) break;
      if (c + 1 < size && heapD[c + 1] < heapD[c]) c++;
      if (heapD[c] >= ld) break;
      heapI[k] = heapI[c]; heapD[k] = heapD[c]; k = c;
    }
    heapI[k] = last; heapD[k] = ld;
    return top;
  };
  for (let i = 0; i < n; i++) if (seeds[i] === want) { dist[i] = 0; push(i, 0); }
  const step = 0.004;
  while (size > 0) {
    const d0 = heapD[0], i = pop();
    if (done[i] || d0 > dist[i]) continue;
    done[i] = 1;
    const x = i % w, y = (i - x) / w;
    for (let k = 0; k < 4; k++) {
      const j = k === 0 ? (x > 0 ? i - 1 : -1) : k === 1 ? (x < w - 1 ? i + 1 : -1) : k === 2 ? (y > 0 ? i - w : -1) : (y < h - 1 ? i + w : -1);
      if (j < 0 || done[j] || seeds[j] === -want) continue; // the other side's seeds are walls
      const nd = d0 + Math.abs(p[i] - p[j]) + EDGE * edgeCost(sm, i, j) + step;
      if (nd < dist[j]) { dist[j] = nd; if (size < heapI.length) push(j, nd); }
    }
  }
  return dist;
}

// seeds: Int8Array, 1 = keep, -1 = remove, 0 = unknown. Returns { mask: Uint8Array 0/255, model }.
function segment(px, w, h, seeds, prevModel) {
  const n = w * h;
  let hF = colourModel(px, n, seeds, 1), hB = colourModel(px, n, seeds, -1);
  if (prevModel) { hF = blendModels(prevModel.hF, hF, 0.5); hB = blendModels(prevModel.hB, hB, 0.5); }
  if (!hF || !hB) return null;
  const p = new Float32Array(n);
  for (let i = 0; i < n; i++) { const b = bin(px, i); p[i] = hF[b] / (hF[b] + hB[b]); }
  const sm = smoothRgb(px, w, h);
  const dF = geodesic(p, sm, w, h, seeds, 1), dB = geodesic(p, sm, w, h, seeds, -1);
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = seeds[i] === 1 ? 255 : seeds[i] === -1 ? 0 : (dF[i] <= dB[i] ? 255 : 0);
  return { mask, model: { hF, hB } };
}

// Shape prior from the previous frame: the shrunk mask is sure-keep, the shrunk outside is sure-remove,
// the band in between is re-decided by colour. Band width = how far the subject may move per frame.
function seedsFromMask(mask, w, h, band) {
  const f = new Float32Array(w * h);
  for (let i = 0; i < f.length; i++) f[i] = mask[i] / 255;
  const b = boxBlur(f, w, h, band);
  const seeds = new Int8Array(w * h);
  for (let i = 0; i < f.length; i++) seeds[i] = b[i] > 0.995 ? 1 : b[i] < 0.005 ? -1 : 0;
  return seeds;
}

function overlayStrokes(seeds, strokes) {
  if (!strokes) return seeds;
  for (let i = 0; i < seeds.length; i++) if (strokes[i]) seeds[i] = strokes[i];
  return seeds;
}

// strokes image (RGBA at low res): green = keep, red = remove, black/transparent = undecided.
// Decided by colour, not alpha, so any editor's export works.
function strokesFromRgba(px, n) {
  const s = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    const r = px[i * 4], g = px[i * 4 + 1];
    if (g > 128 && r < 100) s[i] = 1;
    else if (r > 128 && g < 100) s[i] = -1;
  }
  return s;
}

// frames: array of low-res RGBA buffers (0-based). keys: { frameIndex: Int8Array strokes }.
// shortcut: every low-res frame is kept in memory (~0.5 MB each); stream it if clips go past a few thousand frames.
function solveClip(frames, w, h, keys, onProgress) {
  const ks = Object.keys(keys).map(Number).sort((a, b) => a - b);
  if (!ks.length) throw new Error('Paint at least one keep stroke and one remove stroke');
  const band = Math.max(3, Math.round(Math.max(w, h) * 0.035));
  const masks = new Array(frames.length);
  const first = segment(frames[ks[0]], w, h, keys[ks[0]].slice(), null);
  if (!first) throw new Error(`Frame ${ks[0] + 1} needs both a keep stroke and a remove stroke`);
  masks[ks[0]] = first.mask;
  let done = 1;
  const walk = (from, to, dir, model) => {
    for (let f = from; dir > 0 ? f <= to : f >= to; f += dir) {
      const seeds = overlayStrokes(seedsFromMask(masks[f - dir], w, h, band), keys[f]);
      const r = segment(frames[f], w, h, seeds, model);
      masks[f] = r ? r.mask : masks[f - dir];
      if (r) model = r.model;
      if (onProgress) onProgress(++done, frames.length);
    }
  };
  walk(ks[0] + 1, frames.length - 1, 1, first.model);
  walk(ks[0] - 1, 0, -1, first.model);
  return masks;
}

// Low-res mask -> full-res soft alpha snapped to image edges.
function refine(maskLow, lw, lh, lum, w, h, state, temporal) {
  const f = new Float32Array(lw * lh);
  for (let i = 0; i < f.length; i++) f[i] = maskLow[i] / 255;
  const up = resizeBilinear(f, lw, lh, w, h);
  const a = guidedFilter(lum, up, w, h, Math.max(4, Math.round(Math.max(w, h) / 220)), 1e-4);
  const t = temporal === undefined ? 0.25 : temporal;
  for (let i = 0; i < a.length; i++) {
    let v = (a[i] - 0.5) * 1.5 + 0.5;
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    if (state && state.prevRoto && t > 0) v = v * (1 - t) + state.prevRoto[i] * t;
    a[i] = v;
  }
  if (state) state.prevRoto = a;
  return a;
}

module.exports = { LOW, lowSize, segment, seedsFromMask, strokesFromRgba, solveClip, refine };
