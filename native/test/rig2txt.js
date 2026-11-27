// Flattens an app rig (p<i>.json from the parity dump) into "key value..." lines the C++ harness reads.
const fs = require('fs');
const hex = h => { const n = parseInt((h || '#ffffff').slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255].join(' '); };
const TYPES = { point: 0, sun: 1, spot: 2, area: 3 };
const { rig } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), g = rig.global, d = (v, x) => (v === undefined ? x : v);
const out = [
  `g ${g.keepLook ? 1 : 0} ${g.original} ${g.ambient} ${hex(g.ambientColor)} ${g.exposure} ${d(g.contrast, 1)} ${d(g.saturation, 1)} ${g.depth} ${g.parallax} ${g.camYaw} ${g.camPitch} ${g.normal} ${d(g.rim, 1)} ${g.shadows ? 1 : 0} ${g.useAlpha ? 1 : 0} ${g.fog || 0} ${d(g.fogStart, 0.3)} ${hex(g.fogColor || '#1b2433')}`,
];
rig.lights.filter(l => l.on !== false).slice(0, 8).forEach(l => out.push(
  `l ${TYPES[l.type] || 0} ${l.x} ${l.y} ${l.z} ${d(l.tx, 0.5)} ${d(l.ty, 0.5)} ${l.tz || 0} ${l.az || 0} ${l.el || 0} ${hex(l.color)} ${l.kelvin || 6500} ${l.intensity} ${l.radius} ${l.cone || 30} ${d(l.softness, 0.3)} ${l.glow || 0} ${l.shadows === false ? 0 : 1}`));
process.stdout.write(out.join('\n') + '\n');
