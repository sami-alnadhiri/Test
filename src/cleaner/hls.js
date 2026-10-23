import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { config } from '../config.js';
import {
  parsePlaylist, buildPlaylist, buildLive, effectiveCuts, liveSafeUntil, releaseKeptSec,
} from './playlist.js';

export const hlsDir = (cache, hash) => path.join(cache.dir(hash), 'hls');

const procs = new Map();
const segCache = new Map();
const liveStart = new Map();
const liveDone = new Set();

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export function forgetPackaging(hash) {
  procs.delete(hash);
  segCache.delete(hash);
  liveStart.delete(hash);
  liveDone.delete(hash);
}

export function liveSessionActive(hash) {
  return liveStart.has(hash) && !liveDone.has(hash);
}

export function killAllPackaging() {
  for (const rec of procs.values()) {
    if (rec.state === 'running') {
      rec.stopped = true;
      try {
        if (rec.child) rec.child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }
}

export function packagingInfo(hash) {
  return procs.get(hash) || null;
}

export function stopPackaging(hash) {
  const rec = procs.get(hash);
  if (rec && rec.state === 'running') {
    rec.stopped = true;
    try {
      if (rec.child) rec.child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

export async function pruneTitles(cache, protect) {
  try {
    const others = cache
      .listJobs()
      .filter((j) => (j.state === 'ready' || j.state === 'failed') && j.hash !== protect)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const keep = Math.max(1, config.keepTitles) - 1;
    for (const j of others.slice(keep)) {
      stopPackaging(j.hash);
      forgetPackaging(j.hash);
      await cache.deleteJob(j.hash);
    }
  } catch (err) {
    console.warn('[prune]', err.message);
  }
}

function spawnWait(rec, args) {
  return new Promise((resolve) => {
    let err = '';
    let child;
    try {
      child = spawn('ffmpeg', args, { windowsHide: true });
    } catch (e) {
      return resolve({ code: -1, err: String(e.message || e) });
    }
    rec.child = child;
    child.stdout.on('data', () => {});
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) =>
      resolve({ code: -1, err: e.code === 'ENOENT' ? 'FFmpeg was not found.' : String(e.message || e) }));
    child.on('close', (code) => resolve({ code, err }));
  });
}

async function runPackaging(cache, hash, job, rec) {
  const dir = hlsDir(cache, hash);
  const full = path.join(dir, 'full.m3u8');
  if ((await exists(path.join(dir, 'done.json'))) && (await exists(full))) {
    rec.state = 'done';
    return;
  }
  const src = job.sourceUrl;
  const net = /^https?:\/\//i.test(src)
    ? ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5']
    : [];
  const attempts = [
    ['-c', 'copy'],
    ['-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k'],
  ];
  let lastErr = 'Cutting failed';
  for (const codec of attempts) {
    if (rec.stopped) break;
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    segCache.delete(hash);
    const args = [
      '-v', 'error', '-nostdin', '-y', ...net, '-i', src,
      '-map', '0:v:0', '-map', '0:a?', '-sn', '-dn', ...codec,
      '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_playlist_type', 'event',
      '-hls_flags', 'temp_file',
      '-hls_segment_filename', path.join(dir, 'seg_%05d.ts'), full,
    ];
    const r = await spawnWait(rec, args);
    if (rec.stopped) break;
    if (r.code === 0 && (await exists(full))) {
      await fs.writeFile(path.join(dir, 'done.json'), JSON.stringify({ at: Date.now() }));
      rec.state = 'done';
      return;
    }
    lastErr = `Cutting failed: ${r.err.trim().split('\n').pop() || 'unknown ffmpeg error'}`;
  }
  await fs.rm(dir, { recursive: true, force: true });
  segCache.delete(hash);
  rec.state = 'failed';
  rec.error = rec.stopped ? 'stopped' : lastErr;
}

export function startPackaging(cache, hash) {
  const old = procs.get(hash);
  if (old && (old.state === 'running' || old.state === 'done')) return old;
  const job = cache.getJob(hash);
  const rec = { state: 'running', error: null, child: null, stopped: false, done: null };
  procs.set(hash, rec);
  rec.done = runPackaging(cache, hash, job, rec).catch((err) => {
    rec.state = 'failed';
    rec.error = String((err && err.message) || err);
  });
  return rec;
}

export async function readSegments(cache, hash) {
  let text;
  try {
    text = await fs.readFile(path.join(hlsDir(cache, hash), 'full.m3u8'), 'utf8');
  } catch {
    return segCache.get(hash) || [];
  }
  const segs = parsePlaylist(text).filter((s) => /^seg_\d{5,6}\.ts$/.test(s.uri));
  const prev = segCache.get(hash) || [];
  if (segs.length < prev.length) return prev;
  segCache.set(hash, segs);
  return segs;
}

export async function buildCleanPlaylist(cache, hash) {
  const job = cache.getJob(hash);
  if (!job) throw new Error('unknown job');
  const segs = await readSegments(cache, hash);
  if (!segs.length) throw new Error('the cut files are missing - press Rescan on the dashboard');
  return buildPlaylist(segs, job.ranges || []);
}

export async function buildLivePlaylistFor(cache, hash) {
  const job = cache.getJob(hash);
  if (!job) return null;
  const segs = await readSegments(cache, hash);
  if (!segs.length) return null;
  const rec = procs.get(hash);
  const packagingDone = Boolean(rec && rec.state === 'done');
  const scanDone = job.state === 'ready' || job.state === 'packaging'
    || (job.duration > 0 && (job.scannedUntil || 0) >= job.duration - 0.01);
  const ended = scanDone && packagingDone;
  const safeUntil = scanDone ? Infinity : liveSafeUntil(job.scannedUntil || 0, config);
  const started = liveStart.get(hash);
  const elapsed = started ? (Date.now() - started) / 1000 : 0;
  const rate = Number(process.env.SCENEGUARD_LIVE_RATE) || 1.5;
  const r = buildLive(segs, job.ranges || [], {
    safeUntil, ended, maxKept: releaseKeptSec(elapsed, { rate }),
  });
  if (r.keptDur <= 0) return null;
  if (!started) liveStart.set(hash, Date.now());
  if (r.complete) liveDone.add(hash);
  return r;
}

export async function cutsFor(cache, hash) {
  const job = cache.getJob(hash);
  if (!job) return [];
  return effectiveCuts(await readSegments(cache, hash), job.ranges || []);
}