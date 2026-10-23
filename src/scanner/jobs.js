import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { probeDuration, extractBatch } from './frames.js';
import { classifyAndVerify, checkModel, PROMPT_VERSION } from './vision.js';
import { buildRanges } from './timeline.js';
import {
  startPackaging, stopPackaging, readSegments, hlsDir, pruneTitles,
} from '../cleaner/hls.js';

const FIRST_BATCH_SEC = 30;
const BATCH_SEC = 60;
const IDLE_LIMIT = 600;
const KINDS = ['nudity', 'sex', 'kissing'];

const aborted = new Set();
const preempted = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (n) => Math.round(n * 10) / 10;

export function abortScan(hash) {
  aborted.add(hash);
  stopPackaging(hash);
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

const flaggedKinds = (v) => KINDS.filter((k) => config.categories[k] && v[k]);

async function saveFlag(cache, hash, t, kinds, buf) {
  try {
    const dir = path.join(cache.dir(hash), 'flags');
    await fs.mkdir(dir, { recursive: true });
    const name = `${String(Math.round(t)).padStart(5, '0')}s-${kinds.join('+')}.jpg`;
    await fs.writeFile(path.join(dir, name), buf);
  } catch {
    /* the pictures are only for checking */
  }
}

async function scanBatch(cache, hash, batch, t0, sample, parallel) {
  const { frames, cleanup } = await extractBatch(
    hlsDir(cache, hash),
    batch.map((s) => s.uri),
    { sampleEverySec: sample, frameWidth: config.frameWidth },
  );
  const part = [];
  try {
    for (let i = 0; i < frames.length; i += parallel) {
      if (aborted.has(hash)) return null;
      const group = frames.slice(i, i + parallel);
      const res = await Promise.all(
        group.map(async (fr) => {
          const t = r1(t0 + fr.i * sample);
          const buf = await fs.readFile(fr.path);
          const v = await classifyAndVerify(buf, { t });
          if (v.failed) return { t, f: true };
          const rec = { t, n: v.nudity, s: v.sex, k: v.kissing, c: v.confidence };
          const kinds = flaggedKinds(v);
          if (kinds.length) {
            rec.d = String(v.description || '').slice(0, 80);
            await saveFlag(cache, hash, t, kinds, buf);
          }
          if (v.rejected && v.rejected.length) rec.x = v.rejected.join('+');
          return rec;
        }),
      );
      part.push(...res);
    }
  } finally {
    await cleanup();
  }
  return part;
}

export async function scanJob(cache, hash) {
  const job = cache.getJob(hash);
  if (!job) return;
  aborted.delete(hash);
  const mock = process.env.SCENEGUARD_MOCK === '1';
  const park = () => cache.updateJob(hash, { state: 'queued' });
  try {
    if (!mock) {
      const chk = await checkModel();
      if (!chk.ok) throw new Error(chk.message);
    }
    const rec = startPackaging(cache, hash);
    await cache.updateJob(hash, { state: 'scanning', progress: 0, error: null, etaSec: 0 });
    const duration = await probeDuration(job.sourceUrl);
    const sample = config.sampleEverySec;
    const parallel = mock ? 4 : config.aiParallel;
    const modelId = mock ? 'mock' : config.model;
    const scanFile = path.join(cache.dir(hash), 'scan.json');
    let scan = await readJson(scanFile);
    const fresh = !scan || scan.sampleEverySec !== sample || scan.model !== modelId
      || Math.abs((scan.duration || 0) - duration) > 2 || scan.promptVersion !== PROMPT_VERSION;
    if (fresh) {
      await fs.rm(path.join(cache.dir(hash), 'flags'), { recursive: true, force: true });
      scan = { sampleEverySec: sample, model: modelId, promptVersion: PROMPT_VERSION, duration, nextStart: 0, results: [] };
    }
    const startDone = Math.min(scan.nextStart, duration);
    const startedAt = Date.now();
    await cache.updateJob(hash, {
      duration,
      scannedUntil: startDone,
      ranges: buildRanges(scan.results, config, duration),
      progress: Math.min(99, Math.round((startDone / duration) * 100)),
    });

    let idle = 0;
    for (;;) {
      if (aborted.has(hash)) return void (await park());
      if (!cache.getJob(hash)) return;
      const segs = await readSegments(cache, hash);
      const next = segs.findIndex((s) => s.start >= scan.nextStart - 0.5);
      if (next < 0) {
        if (rec.state === 'done') break;
        if (rec.state === 'failed') throw new Error(rec.error || 'Cutting failed');
        idle += 1;
        if (idle > IDLE_LIMIT) throw new Error('The video stopped downloading.');
        await sleep(500);
        continue;
      }
      idle = 0;
      const limit = scan.nextStart === 0 ? FIRST_BATCH_SEC : BATCH_SEC;
      const batch = [];
      let sum = 0;
      for (let i = next; i < segs.length && sum < limit; i++) {
        batch.push(segs[i]);
        sum += segs[i].dur;
      }
      const t0 = batch[0].start;
      let part;
      try {
        part = await scanBatch(cache, hash, batch, t0, sample, parallel);
      } catch (e) {
        if (/not found/i.test(e.message)) throw e;
        console.warn(`[scan ${hash}] could not read the video at ${Math.round(t0)}s (${e.message}); this part is unchecked`);
        part = [];
        for (let t = t0; t < t0 + sum; t += sample) part.push({ t: r1(t), f: true });
      }
      if (part === null || aborted.has(hash)) return void (await park());
      if (!cache.getJob(hash)) return;
      scan.results.push(...part);
      scan.nextStart = batch[batch.length - 1].end;
      await fs.mkdir(cache.dir(hash), { recursive: true });
      await fs.writeFile(scanFile, JSON.stringify(scan));
      const done = Math.min(scan.nextStart, duration);
      const elapsed = (Date.now() - startedAt) / 1000;
      const gained = done - startDone;
      const etaSec = gained > 20 && elapsed > 5 ? Math.round(((duration - done) * elapsed) / gained) : 0;
      await cache.updateJob(hash, {
        progress: Math.min(99, Math.round((done / duration) * 100)),
        scannedUntil: done,
        ranges: buildRanges(scan.results, config, duration),
        unchecked: Math.round(scan.results.filter((x) => x.f).length * sample),
        etaSec,
      });
    }

    if (aborted.has(hash)) return void (await park());
    if (!cache.getJob(hash)) return;
    const ranges = buildRanges(scan.results, config, duration);
    await fs.writeFile(path.join(cache.dir(hash), 'ranges.json'), JSON.stringify(ranges));
    await cache.updateJob(hash, {
      state: 'packaging', progress: 100, ranges, duration, scannedUntil: duration, etaSec: 0, error: null,
    });
    await rec.done;
    if (rec.state !== 'done') throw new Error(rec.error || 'Cutting failed');
    if (!cache.getJob(hash)) return;
    await pruneTitles(cache, hash);
    await cache.updateJob(hash, { state: 'ready', progress: 100 });
  } catch (err) {
    stopPackaging(hash);
    if (aborted.has(hash)) {
      await park().catch(() => {});
      return;
    }
    console.error(`[scan ${hash}] failed:`, err.message);
    await cache.updateJob(hash, { state: 'failed', error: String(err.message || err).slice(0, 300) });
  }
}

export async function resetScan(cache, hash) {
  await fs.rm(path.join(cache.dir(hash), 'scan.json'), { force: true });
  await fs.rm(path.join(cache.dir(hash), 'ranges.json'), { force: true });
  await fs.rm(path.join(cache.dir(hash), 'flags'), { recursive: true, force: true });
  await cache.updateJob(hash, {
    state: 'queued', progress: 0, scannedUntil: 0, etaSec: 0, unchecked: 0, ranges: [], error: null,
  });
}

const queue = [];
const queued = new Set();
let running = false;
let current = null;

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const item = queue.shift();
      current = item;
      try {
        await scanJob(item.cache, item.hash);
      } catch (err) {
        console.error('[queue] unexpected error:', err);
      } finally {
        current = null;
        queued.delete(item.hash);
        if (preempted.delete(item.hash)) {
          queued.add(item.hash);
          queue.splice(Math.min(1, queue.length), 0, { cache: item.cache, hash: item.hash, live: false });
        }
      }
    }
  } finally {
    running = false;
  }
}

export function enqueue(cache, hash, opts = {}) {
  const live = Boolean(opts.live);
  if (live && current && current.hash !== hash) {
    preempted.add(current.hash);
    abortScan(current.hash);
  }
  if (queued.has(hash)) {
    if (live) {
      const i = queue.findIndex((q) => q.hash === hash);
      if (i > 0) {
        const [it] = queue.splice(i, 1);
        it.live = true;
        queue.unshift(it);
      } else if (i === 0) {
        queue[0].live = true;
      }
    }
    return;
  }
  queued.add(hash);
  const item = { cache, hash, live };
  if (live) queue.unshift(item);
  else queue.push(item);
  setImmediate(pump);
}