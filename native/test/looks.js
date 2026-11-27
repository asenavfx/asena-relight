// The app's preset renders (ref/p<i>.json, fully evaluated rigs) as effect values for ae/test/fx_test.jsx.
// Same mapping as presetValues() in web/viewer.js, plus every Look value so AE renders exactly the app's rig.
const fs = require('fs'), path = require('path');
const [refDir, outFile] = process.argv.slice(2);
const hex = h => { const n = parseInt((h || '#ffffff').slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255, 1]; };
const T = { point: 1, sun: 2, spot: 3, area: 4 };
const looks = fs.readdirSync(refDir).filter(f => /^p\d+\.json$/.test(f)).sort().map(f => {
  const { w, h, rig } = JSON.parse(fs.readFileSync(path.join(refDir, f), 'utf8')), g = rig.global;
  const v = [[3, g.keepLook ? 1 : 0], [4, g.original], [5, g.ambient], [6, hex(g.ambientColor)], [7, g.exposure], [8, g.contrast],
    [9, g.saturation], [10, g.depth], [11, g.normal], [12, g.rim], [13, g.shadows ? 1 : 0], [14, g.useAlpha ? 1 : 0], [15, 2], [16, g.fog || 0],
    [17, g.fogStart], [18, hex(g.fogColor)]];
  const ls = rig.lights.filter(l => l.on !== false);
  for (let i = 0; i < 4; i++) {
    const b = 20 + i * 17, l = ls[i];
    v.push([b + 1, l ? 1 : 0]);
    if (l) v.push([b + 2, T[l.type]], [b + 3, [l.x * w, (1 - l.y) * h]], [b + 4, l.z], [b + 5, [l.tx * w, (1 - l.ty) * h]], [b + 6, l.az],
      [b + 7, l.el], [b + 8, hex(l.color)], [b + 9, l.kelvin], [b + 10, l.intensity], [b + 11, l.radius], [b + 12, l.cone],
      [b + 13, l.softness], [b + 14, l.glow], [b + 15, l.shadows === false ? 0 : 1]);
  }
  return { name: f.replace('.json', ''), values: v };
});
fs.writeFileSync(outFile, JSON.stringify(looks));
console.log('looks:', looks.map(l => l.name).join(' '));
