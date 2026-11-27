#!/usr/bin/env node
// passgen: footage -> PBR/depth/alpha passes (+ relit bake). Progress = JSON lines on stdout.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { probe, readFrames, pngWriter } = require('./lib/video');
const { DepthModel } = require('./lib/depth');
const { makePasses } = require('./lib/passes');
const { MatteModel } = require('./lib/matte');
const roto = require('./lib/roto');
const { lumOf } = require('./lib/img');

const PASSES = { // name -> [raw input fmt, png output fmt]
  alpha: ['gray', 'gray'], depth: ['gray16le', 'gray16be'], normal: ['rgb24', 'rgb24'],
  basecolor: ['rgb24', 'rgb24'], roughness: ['gray', 'gray'], specular: ['gray', 'gray'], metallic: ['gray', 'gray'],
};

const log = o => process.stdout.write(JSON.stringify(o) + '\n');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2), v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) out[k] = true; else { out[k] = v; i++; }
    } else if (a === '-o') out.o = argv[++i];
    else out._.push(a);
  }
  return out;
}

async function generate(input, output, args) {
  const info = probe(input);
  const { width: w, height: h } = info;
  const alphaMode = args.alpha || (info.has_alpha ? 'keep' : 'ignore');
  if (!['keep', 'ignore', 'auto', 'roto'].includes(alphaMode)) throw new Error(`--alpha must be keep, ignore, auto or roto`);
  if (alphaMode === 'roto' && !args.roto) throw new Error('--alpha roto needs --roto strokes.json');
  const maxFrames = args['max-frames'] ? Number(args['max-frames']) : 0;
  const opt = {
    alpha: alphaMode,
    temporal: args.temporal !== undefined ? Number(args.temporal) : 0.5,
    normalStrength: args['normal-strength'] !== undefined ? Number(args['normal-strength']) : 1,
    normalDetail: args['normal-detail'] !== undefined ? Number(args['normal-detail']) : 0.6,
    delight: args.delight !== undefined ? Number(args.delight) : 0.6,
  };

  const zip = output.toLowerCase().endsWith('.zip');
  const dir = zip ? fs.mkdtempSync(path.join(os.tmpdir(), 'passgen-')) : output;
  fs.mkdirSync(dir, { recursive: true });

  log({ stage: 'load', ...info, alpha: alphaMode });
  const model = await DepthModel.create(args['depth-model'] || undefined, Number(args['depth-size']) || 518);
  const matteModel = alphaMode === 'auto' ? await MatteModel.create(args['matte-model'] || undefined) : null;
  const rotoRes = alphaMode === 'roto' ? await rotoMasks(input, info, args.roto, maxFrames) : null;

  const writers = { source: pngWriter(path.join(dir, 'source'), 'source', w, h, 'rgba', info.has_alpha ? 'rgba' : 'rgb24') };
  for (const [k, [inF, outF]] of Object.entries(PASSES)) writers[k] = pngWriter(path.join(dir, k), k, w, h, inF, outF);

  const total = maxFrames ? Math.min(maxFrames, info.frames) : info.frames;
  const state = {};
  let frame = 0;
  const t0 = Date.now();
  for await (const rgba of readFrames(input, w, h, maxFrames)) {
    const raw = await model.run(rgba, w, h);
    let matte = null;
    if (matteModel) matte = await matteModel.run(rgba, w, h, state);
    else if (rotoRes) matte = roto.refine(rotoRes.masks[frame], rotoRes.lw, rotoRes.lh, lumOf(rgba, w, h), w, h, state);
    const p = makePasses(rgba, w, h, raw, state, opt, matte);
    await Promise.all([writers.source.write(rgba), ...Object.keys(PASSES).map(k => writers[k].write(p[k]))]);
    frame++;
    log({ stage: 'frame', frame, of: total, fps: +(frame / ((Date.now() - t0) / 1000)).toFixed(2) });
  }
  await Promise.all(Object.values(writers).map(x => x.end()));
  if (!frame) throw new Error('No frames decoded');

  const manifest = {
    format: 'passgen/1', source: path.basename(input), source_path: path.basename(input), source_has_alpha: info.has_alpha,
    width: w, height: h,
    fps: info.fps, fps_rational: info.fps_rational, frames: frame, start_frame: 1,
    has_alpha: alphaMode !== 'ignore', alpha_source: alphaMode, depth: 'white=near, 0..1 within foreground', normal: 'OpenGL (+Y up), camera space',
    passes: Object.fromEntries(['source', ...Object.keys(PASSES)].map(k => [k, `${k}/${k}_%05d.png`])),
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  if (zip) {
    fs.rmSync(output, { force: true });
    // Windows' own bsdtar: a GNU tar earlier on PATH (Git) reads "C:" as a remote host
    execFileSync(process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-a', '-c', '-f', path.resolve(output), '-C', dir, '.']); // bsdtar on Win10+/macOS writes zip
    fs.rmSync(dir, { recursive: true, force: true });
  }
  log({ stage: 'done', output: path.resolve(output), frames: frame, seconds: +((Date.now() - t0) / 1000).toFixed(1) });
}

// Roto brush: strokes.json = { "keyframes": [{ "frame": 1, "strokes": "key_00001.png" }] }
// (strokes PNG: green = keep, red = remove, transparent = let it decide). Solved at low res, refined per frame.
async function rotoMasks(input, info, rotoFile, maxFrames) {
  const spec = JSON.parse(fs.readFileSync(rotoFile, 'utf8'));
  const [lw, lh] = roto.lowSize(info.width, info.height);
  const frames = [];
  for await (const f of readFrames(input, lw, lh, maxFrames, true)) frames.push(f);
  const keys = {};
  for (const k of spec.keyframes || []) {
    const idx = k.frame - 1;
    if (idx < 0 || idx >= frames.length) continue;
    for await (const s of readFrames(path.resolve(path.dirname(rotoFile), k.strokes), lw, lh, 1, true)) keys[idx] = roto.strokesFromRgba(s, lw * lh);
  }
  const masks = roto.solveClip(frames, lw, lh, keys, (d, n) => { if (d % 10 === 0 || d === n) log({ stage: 'roto', frame: d, of: n }); });
  return { masks, lw, lh };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [cmd, input] = args._;
  if (cmd === 'info' && input) return log(probe(input));
  if (cmd === 'generate' && input && args.o) return generate(input, args.o, args);
  process.stderr.write(`usage:
  passgen info <video>
  passgen generate <video> -o <out.zip|outdir> [--alpha keep|ignore|auto|roto] [--roto strokes.json]
                   [--max-frames N] [--depth-model file.onnx] [--matte-model file.onnx]
                   [--temporal 0..1] [--normal-strength 1] [--normal-detail 0.6] [--delight 0.6]\n`);
  process.exitCode = 2;
}

main().catch(e => { log({ stage: 'error', message: e.message }); process.exitCode = 1; });
