import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const r1 = (n) => Math.round(n * 10) / 10;

// ffmpeg can stop early on a damaged piece and still exit 0. Time that produced no
// frame must be reported as unchecked, never silently treated as safe.
export function fillMissingFrames(part, start, len, sample) {
  const want = Math.max(1, Math.ceil(len / sample - 1e-6));
  const byIndex = new Map();
  for (const rec of part || []) {
    const i = Math.round((rec.t - start) / sample);
    if (i >= 0 && i < want && !byIndex.has(i)) byIndex.set(i, rec);
  }
  const out = [];
  for (let i = 0; i < want; i++) {
    out.push(byIndex.get(i) || { t: r1(start + i * sample), f: true });
  }
  return out;
}

// The fps filter drops the last sample of some window lengths (0.333333 fps on a
// 10 s window yields 3 frames, not 4), which would mark real time as unchecked.
// Selecting by timestamps always keeps a frame for every sample slot.
function selectExpr(sample) {
  return `select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,${(sample - 0.01).toFixed(3)})'`;
}

// Every sample is written twice: the normal frame and a detail triptych with the
// left, centre and right 40% of the frame side by side. A centre-only crop missed
// nudity at the edges of a party crowd or a corridor.
export function twoViewFilter(sample, width) {
  const sel = selectExpr(sample);
  const panel = 'scale=448:630:force_original_aspect_ratio=decrease:force_divisible_by=2,'
    + 'pad=448:630:(ow-iw)/2:(oh-ih)/2:color=black';
  return `[0:v]split=4[fullin][leftin][midin][rightin];`
    + `[fullin]${sel},scale=${width}:-2[full];`
    + `[leftin]${sel},crop=iw*2/5:ih:0:0,${panel}[left];`
    + `[midin]${sel},crop=iw*2/5:ih:iw*3/10:0,${panel}[mid];`
    + `[rightin]${sel},crop=iw*2/5:ih:iw*3/5:0,${panel}[right];`
    + `[left][mid][right]hstack=inputs=3,scale=960:450[detail]`;
}

function pairViews(files, out) {
  const full = files.filter((n) => n.startsWith('f_')).sort();
  const crop = files.filter((n) => n.startsWith('c_')).sort();
  const paired = crop.length === full.length;
  if (crop.length && !paired) {
    console.warn('[frames] detail crops did not match the frames; scanning without them');
  }
  return full.map((n, i) => ({
    i,
    path: path.join(out, n),
    cropPath: paired ? path.join(out, crop[i]) : undefined,
  }));
}

function viewArgs(sample, width, out) {
  return [
    '-filter_complex', twoViewFilter(sample, width),
    '-map', '[full]', '-fps_mode', 'vfr', '-q:v', '5', path.join(out, 'f_%05d.jpg'),
    '-map', '[detail]', '-fps_mode', 'vfr', '-q:v', '5', path.join(out, 'c_%05d.jpg'),
  ];
}

export function run(cmd, args, timeoutMs, opts = {}) {
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, cwd: opts.cwd });
    } catch (e) {
      return reject(e);
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${cmd} timed out`));
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e.code === 'ENOENT' ? new Error(`${cmd} was not found. Install FFmpeg and restart.`) : e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}

export async function probeDuration(src) {
  // Small probing limits keep a network source from being buffered before playback starts.
  const r = await run('ffprobe', [
    '-v', 'error', '-probesize', '8M', '-analyzeduration', '2000000',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', src,
  ], 60000);
  const d = parseFloat(r.out.trim());
  if (r.code !== 0 || !Number.isFinite(d) || d <= 0) {
    const why = r.err.trim().split('\n')[0] || '';
    throw new Error(`Could not read the video length. ${why}`.trim());
  }
  return d;
}

export async function extractRange(src, start, len, { sampleEverySec, frameWidth }) {
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'sg-range-'));
  const cleanup = () => fs.rm(out, { recursive: true, force: true });
  const net = /^https?:\/\//i.test(src)
    ? ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5']
    : [];
  let lastErr = new Error('could not read the video');
  for (const hw of [['-hwaccel', 'auto'], []]) {
    try {
      for (const n of await fs.readdir(out).catch(() => [])) await fs.rm(path.join(out, n), { force: true });
      const args = [
        '-v', 'error', '-nostdin', '-y', ...hw, '-ss', String(start), '-t', String(len), ...net,
        '-i', src, '-an', '-sn', '-dn',
        ...viewArgs(sampleEverySec, frameWidth, out),
      ];
      const r = await run('ffmpeg', args, 10 * 60 * 1000);
      const files = (await fs.readdir(out)).filter((n) => n.endsWith('.jpg')).sort();
      if (r.code !== 0 && !(files.length && hw.length === 0)) {
        throw new Error(`ffmpeg failed: ${r.err.trim().split('\n').pop() || 'unknown error'}`);
      }
      return { frames: pairViews(files, out), cleanup };
    } catch (e) {
      lastErr = e;
      if (/not found/i.test(e.message)) break;
    }
  }
  await cleanup();
  throw lastErr;
}

export async function extractBatch(dir, names, { sampleEverySec, frameWidth }) {
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'sg-frames-'));
  const cleanup = () => fs.rm(out, { recursive: true, force: true });
  const input = 'concat:' + names.join('|');
  const tiers = [['-hwaccel', 'auto'], []];
  let lastErr = new Error('could not read the video pieces');
  for (const hw of tiers) {
    try {
      for (const n of await fs.readdir(out).catch(() => [])) await fs.rm(path.join(out, n), { force: true });
      const args = [
        '-v', 'error', '-nostdin', '-y', ...hw, '-i', input, '-an', '-sn', '-dn',
        ...viewArgs(sampleEverySec, frameWidth, out),
      ];
      const r = await run('ffmpeg', args, 10 * 60 * 1000, { cwd: dir });
      const files = (await fs.readdir(out)).filter((n) => n.endsWith('.jpg')).sort();
      if (r.code !== 0 && !(files.length && hw.length === 0)) {
        throw new Error(`ffmpeg failed: ${r.err.trim().split('\n').pop() || 'unknown error'}`);
      }
      return { frames: pairViews(files, out), cleanup };
    } catch (e) {
      lastErr = e;
      if (/not found/i.test(e.message)) break;
    }
  }
  await cleanup();
  throw lastErr;
}