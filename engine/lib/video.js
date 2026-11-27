// ffmpeg/ffprobe streaming I/O. Frames are straight-alpha RGBA buffers.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// When packaged (Electron asar / standalone), binaries can be overridden by env.
const FFMPEG = process.env.PASSGEN_FFMPEG || require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');

const ALPHA_FMT = /^(yuva|gbrap|ya)|rgba|bgra|argb|abgr|pal8/;
// shortcut: ffmpeg prints fps rounded to 2 decimals; map the broadcast rates back to exact rationals.
const NTSC = { '23.98': '24000/1001', '29.97': '30000/1001', '47.95': '48000/1001', '59.94': '60000/1001', '119.88': '120000/1001' };

function run(args) { // ffmpeg reports stream info and frame stats on stderr (and exits 1 for a bare "-i")
  const r = spawnSync(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  if (r.error) throw r.error;
  return String(r.stderr || '');
}

// Uses ffmpeg itself (no ffprobe) to keep the install small.
function probe(file) {
  if (!fs.existsSync(file)) throw new Error(`Input not found: ${file}`);
  const info = run(['-hide_banner', '-i', file]);
  const raw = (info.match(/Stream #\S+.*?: Video: .*/) || [])[0];
  if (!raw) throw new Error(`No video stream in ${file}`);
  const line = raw.replace(/\([^()]*\)/g, ''); // "Video: h264 , yuv420p, 1920x1080 [SAR 1:1], 30 fps"
  const size = line.match(/, (\d{2,5})x(\d{2,5})/);
  if (!size) throw new Error(`Could not read frame size of ${file}`);
  let width = +size[1], height = +size[2];
  const rot = info.match(/rotation of (-?[\d.]+) degrees/) || info.match(/rotate\s*:\s*(-?\d+)/);
  if (rot && Math.abs(Math.round(+rot[1])) % 180 === 90) [width, height] = [height, width]; // ffmpeg autorotates frames
  const pix = (line.split(',')[1] || '').trim();
  // tbr = the stream's real frame rate; "fps" is an average that drifts on variable-rate screen captures
  const fpsTxt = (line.match(/([\d.]+) tbr/) || line.match(/([\d.]+) fps/) || [, '24'])[1];
  const fps_rational = NTSC[fpsTxt] || (Number.isInteger(+fpsTxt) ? `${+fpsTxt}/1` : `${Math.round(+fpsTxt * 1000)}/1000`);
  const [n, d] = fps_rational.split('/').map(Number);
  const counted = run(['-hide_banner', '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-']).match(/frame=\s*(\d+)/g);
  const frames = counted ? +counted[counted.length - 1].replace(/\D/g, '') : 1;
  return { width, height, fps: n / d, fps_rational, frames: frames || 1, pix_fmt: pix, has_alpha: ALPHA_FMT.test(pix) };
}

// w,h = size of the frames you get back; pass a different size than the source to have ffmpeg scale.
async function* readFrames(file, w, h, maxFrames, scale) {
  const args = ['-v', 'error', '-i', file, '-fps_mode', 'passthrough'];
  if (scale) args.push('-vf', `scale=${w}:${h}:flags=area`);
  args.push('-f', 'rawvideo', '-pix_fmt', 'rgba');
  if (maxFrames) args.push('-frames:v', String(maxFrames));
  args.push('-');
  const p = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  p.stderr.on('data', d => { err += d; });
  const done = new Promise(res => p.on('close', res));
  const size = w * h * 4;
  let buf = Buffer.alloc(size), off = 0;
  for await (const chunk of p.stdout) {
    let i = 0;
    while (i < chunk.length) {
      const n = Math.min(size - off, chunk.length - i);
      chunk.copy(buf, off, i, i + n);
      off += n; i += n;
      if (off === size) { yield buf; buf = Buffer.alloc(size); off = 0; }
    }
  }
  const code = await done;
  if (code) throw new Error(`ffmpeg decode failed: ${err.trim()}`);
}

// PNG sequence writer fed with raw frames.
function pngWriter(dir, name, w, h, inFmt, outFmt) {
  fs.mkdirSync(dir, { recursive: true });
  const p = spawn(FFMPEG, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', inFmt, '-s', `${w}x${h}`,
    '-i', '-', '-pix_fmt', outFmt, '-start_number', '1', path.join(dir, `${name}_%05d.png`)],
    { stdio: ['pipe', 'ignore', 'pipe'] });
  return streamWriter(p, name);
}

function streamWriter(p, name) {
  let err = '';
  p.stderr.on('data', d => { err += d; });
  const closed = new Promise((res, rej) => p.on('close', c => c ? rej(new Error(`${name} encode failed: ${err.trim()}`)) : res()));
  closed.catch(() => {}); // surfaced in end()
  return {
    write: buf => new Promise(r => (p.stdin.write(buf) ? r() : p.stdin.once('drain', r))),
    end: () => { p.stdin.end(); return closed; },
  };
}

module.exports = { probe, readFrames, pngWriter, FFMPEG };
