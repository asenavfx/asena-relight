// Compares After Effects renders (test/ae_fx/p<i>_*.png) with the app's (native/test/ref/p<i>.rgba).
// AE composites over its transparent comp, so pixels are compared premultiplied (what you see over black).
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const FFMPEG = require(path.join(__dirname, '..', '..', 'engine', 'node_modules', 'ffmpeg-static'));
const [refDir, aeDir] = process.argv.slice(2);
let fail = 0;
for (const f of fs.readdirSync(refDir).filter(f => /^p\d+\.json$/.test(f)).sort()) {
  const name = f.replace('.json', ''), { w, h } = JSON.parse(fs.readFileSync(path.join(refDir, f), 'utf8'));
  const png = fs.readdirSync(aeDir).find(x => x.startsWith(name + '_') && x.endsWith('.png'));
  if (!png) { console.log(name + ': no AE render'); fail++; continue; }
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', path.join(aeDir, png), '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 28 });
  const ae = r.stdout, ref = fs.readFileSync(path.join(refDir, name + '.rgba'));
  if (ae.length !== ref.length) { console.log(`${name}: size ${ae.length} vs ${ref.length}`); fail++; continue; }
  const hist = new Array(256).fill(0); let n = 0, sum = 0;
  for (let i = 0; i < ref.length; i += 4) for (let c = 0; c < 3; c++) {
    const e = Math.abs(Math.round(ae[i + c] * ae[i + 3] / 255) - Math.round(ref[i + c] * ref[i + 3] / 255)); hist[e]++; sum += e; n++;
  }
  let acc = 0, p99 = 0; for (let e = 0; e < 256; e++) { acc += hist[e]; if (acc >= n * 0.99) { p99 = e; break; } }
  const ok = p99 <= 3;
  console.log(`${name}: mean ${(sum / n).toFixed(3)}  p99 ${p99}  ${ok ? 'match' : 'DIFFERS'}`);
  if (!ok) fail++;
}
console.log(fail ? `${fail} look(s) differ` : 'all looks match the app');
process.exit(fail ? 1 : 0);
