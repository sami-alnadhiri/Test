import fs from 'node:fs/promises';
import path from 'node:path';
import { analyzeFrame } from '../scanner/detect.js';
import { extractRange, fillMissingFrames } from '../scanner/frames.js';
import { addInterval, coveredUntil } from './skip.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (n) => Math.round(n * 10) / 10;
const WINDOW = 60;
// Frames are fetched in slices so the AI can start on the first slice while the
// next one is still downloading; a whole window up front made every start slow.
const SLICE = 20;
export const FLAGS_DIR = 'flags-play';
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

async function saveFlag(session, rec, buf) {
  try {
    const kinds = [
      rec.n ? 'nudity' : '', rec.s ? 'sex' : '', rec.k ? 'kissing' : '', rec.o ? 'toilet' : '',
    ].filter(Boolean);
    const dir = path.join(session.dir, FLAGS_DIR);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `${String(Math.round(rec.t)).padStart(5, '0')}s-${kinds.join('+')}.jpg`), buf);
  } catch {
    /* the pictures are only for checking */
  }
}

// Results are saved as each group finishes, so playback can start (and a scene
// can be skipped) before the whole 60-second window has been checked.
export async function commit(session, records, from, to) {
  if (session.closed) return;
  session.results = session.results.filter((r) => r.t < from || r.t >= to);
  session.results.push(...records.filter((r) => r.t >= from && r.t < to));
  session.intervals = addInterval(session.intervals, from, to);
  session.rebuild();
  await session.persist();
  session.checkBuffer();
}

async function extractSlice(session, start, len) {
  try {
    return await extractRange(session.source, start, len, {
      sampleEverySec: session.sample, frameWidth: session.cfg.frameWidth,
    });
  } catch (e) {
    if (/not found/i.test(e.message)) throw e;
    console.warn(`[play] could not read the video at ${fmt(start)} (${e.message}); this part is unchecked`);
    return null;
  }
}

async function classifySlice(session, handle, start, len) {
  let part = [];
  try {
    if (!handle) {
      await commit(session, fillMissingFrames([], start, len, session.sample), start, start + len);
      return;
    }
    // An empty result is not "all safe"; it means the file could not be read.
    if (!handle.frames.length) throw new Error(`could not read the video at ${fmt(start)}`);
    let fails = 0;
    for (let i = 0; i < handle.frames.length && !session.closed; i += session.parallel) {
      const group = handle.frames.slice(i, i + session.parallel);
      const res = await Promise.all(group.map(async (fr) => {
        const t = r1(start + fr.i * session.sample);
        const buf = await fs.readFile(fr.path);
        const cropBuf = fr.cropPath ? await fs.readFile(fr.cropPath) : null;
        const rec = await analyzeFrame({
          path: fr.path, buf, cropBuf, t, engine: session.engine.engine,
        });
        if (rec.n || rec.s || rec.k || rec.o) {
          await saveFlag(session, rec, rec.dc && cropBuf ? cropBuf : buf);
        }
        return rec;
      }));
      if (res.every((r) => r.f)) {
        fails += res.length;
        if (fails >= Math.max(4, session.parallel * 2)) {
          throw new Error('The AI is not answering, so playback was paused instead of playing unchecked video.');
        }
        // Leave this group unscanned; the player will hold before it and retry.
        continue;
      }
      fails = 0;
      session.error = '';
      part.push(...res);
      const gStart = start + i * session.sample;
      const gEnd = Math.min(start + (i + group.length) * session.sample, start + len);
      await commit(session, res, gStart, gEnd);
    }
    if (session.closed) return;
    part = fillMissingFrames(part, start, len, session.sample);
    await commit(session, part, start, start + len);
  } finally {
    if (handle) await handle.cleanup();
  }
}

async function scanWindow(session, start, len) {
  session.setStatus(`scanning ${fmt(start)}`);
  let pending = extractSlice(session, start, Math.min(SLICE, len));
  try {
    for (let off = 0; off < len && !session.closed; off += SLICE) {
      const sliceLen = Math.min(SLICE, len - off);
      const handle = await pending;
      pending = null;
      if (session.closed) {
        if (handle) await handle.cleanup();
        break;
      }
      const nextOff = off + SLICE;
      if (nextOff < len) pending = extractSlice(session, start + nextOff, Math.min(SLICE, len - nextOff));
      await classifySlice(session, handle, start + off, sliceLen);
    }
  } finally {
    if (pending) {
      const left = await pending.catch(() => null);
      if (left) await left.cleanup();
    }
  }
}

export async function runScanLoop(session) {
  while (!session.closed) {
    try {
      const frontier = coveredUntil(session.intervals, session.pos);
      const target = Math.min(session.duration, session.pos + session.cfg.aheadSec);
      if (frontier >= target - 0.01) {
        session.checkBuffer();
        session.setStatus(frontier >= session.duration - 0.5 ? 'everything ahead is scanned' : 'scanned ahead');
        await sleep(session.idleMs);
        continue;
      }
      const len = Math.min(WINDOW, session.duration - frontier);
      await scanWindow(session, frontier, len);
    } catch (err) {
      if (session.closed) break;
      if (/AI is not answering/i.test(String(err.message))) {
        session.error = String(err.message);
        session.holding = true;
        session.player.setPause(true);
        session.player.showText('SceneGuard paused: the AI is not answering. Retrying...', 60000);
        session.setStatus('waiting for the AI');
        await sleep(5000);
        continue;
      }
      if (/not found|ffmpeg|could not read the video/i.test(String(err.message))) {
        session.error = String(err.message);
        session.setStatus('error');
        session.stop('error');
        break;
      }
      console.warn('[play] scan problem:', err.message);
      await sleep(1000);
    }
  }
}
