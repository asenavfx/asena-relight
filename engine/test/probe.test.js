// node engine/test/probe.test.js : makes tiny clips with ffmpeg and checks probe() reads them exactly.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { probe, FFMPEG } = require('../lib/video');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgprobe-'));
const make = (name, args) => { const f = path.join(dir, name); execFileSync(FFMPEG, ['-v', 'error', '-y', ...args, f]); return f; };

const cases = [
  [make('h264.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24:duration=1', '-pix_fmt', 'yuv420p']),
    { width: 1920, height: 1080, fps_rational: '24/1', frames: 24, has_alpha: false }],
  [make('ntsc.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30000/1001:duration=1', '-pix_fmt', 'yuv420p']),
    { width: 640, height: 360, fps_rational: '30000/1001', frames: 30, has_alpha: false }],
  [make('alpha.mov', ['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=0.4,format=yuva444p10le',
    '-c:v', 'prores_ks', '-profile:v', '4444']),
    { width: 320, height: 240, fps_rational: '25/1', frames: 10, has_alpha: true }],
];
// phone footage: rotation lives in the display matrix; decoded frames come out portrait
const flat = make('flat.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=0.2', '-pix_fmt', 'yuv420p']);
cases.push([make('rotated.mp4', ['-display_rotation', '90', '-i', flat, '-c', 'copy']),
  { width: 360, height: 640, fps_rational: '30/1', frames: 6, has_alpha: false }]);

for (const [file, want] of cases) {
  const got = probe(file);
  for (const k of Object.keys(want)) assert.strictEqual(got[k], want[k], `${path.basename(file)} ${k}: got ${got[k]}, want ${want[k]}`);
  console.log('ok', path.basename(file), got.width + 'x' + got.height, got.fps_rational, got.frames, got.pix_fmt);
}
fs.rmSync(dir, { recursive: true, force: true });
console.log('PROBE_OK');
