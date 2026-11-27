/* Asena Relight keyframes. After Effects model: per key, incoming/outgoing interpolation
   (linear | bezier | hold) and temporal ease as { speed (value/frame), influence (0..1 of segment) }.
   Pure functions; works in the browser (window.AsenaAnim) and Node (require). Chromium 74 / Node 12 syntax. */
(function (global) {
  const EASE_INF = 1 / 3;

  function makeKey(f, v) {
    return { f: Math.round(f), v, in: 'linear', out: 'linear',
      easeIn: { speed: 0, influence: EASE_INF }, easeOut: { speed: 0, influence: EASE_INF }, cont: true };
  }

  function sortKeys(keys) { keys.sort((a, b) => a.f - b.f); return keys; }

  // Insert or replace the key at frame f. Returns the key.
  function setKey(keys, f, v) {
    f = Math.round(f);
    let k = keys.find(x => x.f === f);
    if (k) k.v = v; else { k = makeKey(f, v); keys.push(k); sortKeys(keys); }
    return k;
  }

  // Bezier control points of the segment a -> b in (frame, value) space.
  function segmentPoints(a, b) {
    const dt = b.f - a.f, dv = b.v - a.v, lin = dt ? dv / dt : 0;
    const oi = a.out === 'bezier' ? a.easeOut.influence : EASE_INF, os = a.out === 'bezier' ? a.easeOut.speed : lin;
    const ii = b.in === 'bezier' ? b.easeIn.influence : EASE_INF, is = b.in === 'bezier' ? b.easeIn.speed : lin;
    return [a.f, a.v, a.f + oi * dt, a.v + os * oi * dt, b.f - ii * dt, b.v - is * ii * dt, b.f, b.v];
  }

  function bez(p0, p1, p2, p3, t) { const u = 1 - t; return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3; }

  function evalSegment(a, b, f) {
    if (a.out === 'hold') return a.v;
    if (a.out === 'linear' && b.in === 'linear') return a.v + (b.v - a.v) * (f - a.f) / (b.f - a.f);
    const p = segmentPoints(a, b);
    // x(t) is monotonic because influences stay in (0, 1]; bisection is exact enough and branch-free
    let lo = 0, hi = 1, t = 0.5;
    for (let i = 0; i < 40; i++) {
      t = (lo + hi) / 2;
      if (bez(p[0], p[2], p[4], p[6], t) < f) lo = t; else hi = t;
    }
    return bez(p[1], p[3], p[5], p[7], t);
  }

  function evaluate(keys, f, fallback) {
    if (!keys || !keys.length) return fallback;
    if (f <= keys[0].f) return keys[0].v;
    const last = keys[keys.length - 1];
    if (f >= last.f) return last.v;
    for (let i = 0; i < keys.length - 1; i++) if (f < keys[i + 1].f) return evalSegment(keys[i], keys[i + 1], f);
    return last.v;
  }

  // F9: zero speed, 33% influence both sides (first/last key ease only their inner side too, like AE).
  function easyEase(k, side) {
    if (side !== 'in') { k.out = 'bezier'; k.easeOut = { speed: 0, influence: EASE_INF }; }
    if (side !== 'out') { k.in = 'bezier'; k.easeIn = { speed: 0, influence: EASE_INF }; }
  }
  function makeLinear(k) { k.in = 'linear'; k.out = 'linear'; }
  function toggleHold(k) { const h = k.out !== 'hold'; k.out = h ? 'hold' : 'linear'; }

  // Graph-editor handle drag: handle at (df frames, dv value) relative to its key, on segment of length dt.
  function setHandle(k, side, df, dv, dt) {
    const inf = Math.min(1, Math.max(0.01, Math.abs(df) / Math.max(dt, 1e-6)));
    const speed = Math.abs(df) > 1e-6 ? dv / df : 0;
    if (side === 'out') { k.out = 'bezier'; k.easeOut = { speed, influence: inf }; if (k.cont && k.in === 'bezier') k.easeIn.speed = speed; }
    else { k.in = 'bezier'; k.easeIn = { speed, influence: inf }; if (k.cont && k.out === 'bezier') k.easeOut.speed = speed; }
  }

  // Neighbouring key frames, for drawing handles at the right length.
  function segLen(keys, i, side) {
    const j = side === 'out' ? i + 1 : i - 1;
    return keys[j] ? Math.abs(keys[j].f - keys[i].f) : 10;
  }

  // Handle positions (frame, value) for graph drawing.
  function handlePos(keys, i, side) {
    const k = keys[i], dt = segLen(keys, i, side);
    const e = side === 'out' ? k.easeOut : k.easeIn, s = side === 'out' ? 1 : -1;
    const interp = side === 'out' ? k.out : k.in;
    if (interp !== 'bezier') {
      const nb = keys[side === 'out' ? i + 1 : i - 1];
      const lin = nb ? (nb.v - k.v) / (nb.f - k.f) : 0;
      return { f: k.f + s * dt / 3, v: k.v + lin * s * dt / 3 };
    }
    return { f: k.f + s * e.influence * dt, v: k.v + e.speed * s * e.influence * dt };
  }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  global.AsenaAnim = { makeKey, setKey, sortKeys, evaluate, easyEase, makeLinear, toggleHold, setHandle, handlePos, segLen, clone, EASE_INF };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.AsenaAnim;
})(typeof window !== 'undefined' ? window : globalThis);
