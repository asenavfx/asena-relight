// node engine/test/roto.test.js : a disc moves across noise; 2 strokes on frame 1 must track it on every frame.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { readFrames, FFMPEG } = require('../lib/video');
const roto = require('../lib/roto');

const W = 480, H = 270, N = 24, R = 40, SPEED = 5; // px per frame
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgroto-'));
const clip = path.join(dir, 'disc.mp4'), strokes = path.join(dir, 'strokes.png');
execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i',
  `color=c=0x2a3a5a:s=${W}x${H}:r=24:d=1,noise=alls=25:allf=t,format=rgba[bg];` +
  `color=c=0xff8a1c:s=${2 * R}x${2 * R}:r=24:d=1,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(hypot(X-${R},Y-${R}),${R}),255,0)'[fg];` +
  `[bg][fg]overlay=x='60+n*${SPEED}':y=${H / 2 - R}:shortest=1`, '-frames:v', String(N), '-pix_fmt', 'yuv444p', '-crf', '8', clip]);
execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i',
  `color=c=black@0.0:s=${W}x${H},format=rgba,drawbox=x=${60 + R - 8}:y=${H / 2 - 8}:w=16:h=16:color=0x00ff00@1:t=fill,` +
  'drawbox=x=8:y=8:w=40:h=40:color=0xff0000@1:t=fill', '-frames:v', '1', strokes]);

(async () => {
  const [lw, lh] = roto.lowSize(W, H);
  const frames = [];
  for await (const f of readFrames(clip, lw, lh, 0, true)) frames.push(f);
  let key;
  for await (const f of readFrames(strokes, lw, lh, 1, true)) key = roto.strokesFromRgba(f, lw * lh);
  const t = Date.now();
  const masks = roto.solveClip(frames, lw, lh, { 0: key });
  const ms = (Date.now() - t) / frames.length;
  let worst = 1;
  masks.forEach((m, f) => {
    const px = frames[f];
    let inter = 0, uni = 0, tA = 0, gA = 0;
    for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
      const i = (y * lw + x) * 4; // truth = the disc's own orange pixels (background is dark blue noise)
      const truth = px[i] > 160 && px[i + 2] < 120, got = m[y * lw + x] > 127;
      if (truth && got) inter++; if (truth || got) uni++; if (truth) tA++; if (got) gA++;
    }
    worst = Math.min(worst, inter / uni);
    if (process.env.VERBOSE) console.log(f + 1, (inter / uni).toFixed(3), 'truth', tA, 'got', gA);
  });
  console.log(`frames ${frames.length}, worst IoU ${worst.toFixed(3)}, ${ms.toFixed(0)} ms/frame at ${lw}x${lh}`);
  assert.strictEqual(frames.length, N);
  assert(worst > 0.9, 'mask should track the disc on every frame');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('ROTO_OK');
})().catch(e => { console.error(e); process.exit(1); });
