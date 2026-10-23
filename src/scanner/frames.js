import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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
  const r = await run('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration',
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
  const fps = (1 / sampleEverySec).toFixed(6);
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
        '-vf', `fps=${fps},scale=${frameWidth}:-2`, '-q:v', '5', path.join(out, 'f_%05d.jpg'),
      ];
      const r = await run('ffmpeg', args, 10 * 60 * 1000);
      const files = (await fs.readdir(out)).filter((n) => n.endsWith('.jpg')).sort();
      if (r.code !== 0 && !(files.length && hw.length === 0)) {
        throw new Error(`ffmpeg failed: ${r.err.trim().split('\n').pop() || 'unknown error'}`);
      }
      return { frames: files.map((n, i) => ({ i, path: path.join(out, n) })), cleanup };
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
  const fps = (1 / sampleEverySec).toFixed(6);
  const input = 'concat:' + names.join('|');
  const tiers = [['-hwaccel', 'auto'], []];
  let lastErr = new Error('could not read the video pieces');
  for (const hw of tiers) {
    try {
      for (const n of await fs.readdir(out).catch(() => [])) await fs.rm(path.join(out, n), { force: true });
      const args = [
        '-v', 'error', '-nostdin', '-y', ...hw, '-i', input, '-an', '-sn', '-dn',
        '-vf', `fps=${fps},scale=${frameWidth}:-2`, '-q:v', '5', path.join(out, 'f_%05d.jpg'),
      ];
      const r = await run('ffmpeg', args, 10 * 60 * 1000, { cwd: dir });
      const files = (await fs.readdir(out)).filter((n) => n.endsWith('.jpg')).sort();
      if (r.code !== 0 && !(files.length && hw.length === 0)) {
        throw new Error(`ffmpeg failed: ${r.err.trim().split('\n').pop() || 'unknown error'}`);
      }
      return { frames: files.map((n, i) => ({ i, path: path.join(out, n) })), cleanup };
    } catch (e) {
      lastErr = e;
      if (/not found/i.test(e.message)) break;
    }
  }
  await cleanup();
  throw lastErr;
}