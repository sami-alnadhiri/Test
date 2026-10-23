import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { hashUrl } from '../store/cache.js';
import { probeDuration, extractRange } from '../scanner/frames.js';
import { checkModel, PROMPT_VERSION } from '../scanner/vision.js';
import { buildRanges } from '../scanner/timeline.js';
import { analyzeFrame } from '../scanner/detect.js';
import { nudityEngine } from '../scanner/nudenet.js';
import { findSkip, addInterval, coveredUntil, playDecision } from './skip.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (n) => Math.round(n * 10) / 10;
const WINDOW = 60;
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export class PlaySession extends EventEmitter {
  constructor({ cache, source, title = '', player, cfg = config, idleMs = 500 }) {
    super();
    this.cache = cache;
    this.source = source;
    this.title = title;
    this.player = player;
    this.cfg = cfg;
    this.idleMs = idleMs;
    this.hash = hashUrl(source);
    this.sample = cfg.sampleEverySec;
    this.parallel = Math.max(1, cfg.aiParallel || 1);
    const margin = cfg.padBeforeSec + cfg.mergeGapSec + 2 * this.sample;
    this.minAhead = Math.max(25, margin + 5);
    this.resumeAhead = this.minAhead + 15;
    this.firstLen = this.resumeAhead + 5;
    this.pos = 0;
    this.duration = 0;
    this.intervals = [];
    this.results = [];
    this.ranges = [];
    this.holding = false;
    this.mpvPaused = null;
    this.skips = 0;
    this.lastSkipAt = 0;
    this.lastForce = 0;
    this.closed = false;
    this.error = '';
    this.statusText = 'starting';
    this.engine = { engine: 'vlm', note: '' };
    this.modelId = '';
    this.loopDone = Promise.resolve();
    this.stopping = null;
  }

  setStatus(text) {
    this.statusText = text;
    this.emit('status');
  }

  status() {
    const frontier = coveredUntil(this.intervals, this.pos);
    return {
      title: this.title,
      hash: this.hash,
      engine: this.engine.engine,
      engineNote: this.engine.note || '',
      position: r1(this.pos),
      duration: Math.round(this.duration),
      scannedAhead: Math.max(0, Math.round(frontier - this.pos)),
      holding: this.holding,
      skips: this.skips,
      ranges: this.ranges,
      unchecked: Math.round(this.results.filter((x) => x.f).length * this.sample),
      status: this.statusText,
      error: this.error,
      closed: this.closed,
    };
  }

  async start() {
    const mock = process.env.SCENEGUARD_MOCK === '1';
    this.setStatus('checking the AI');
    if (!mock) {
      const chk = await checkModel();
      if (!chk.ok) throw new Error(chk.message);
    }
    this.engine = mock ? { engine: 'vlm', note: '' } : await nudityEngine();
    if (this.engine.engine === 'none') {
      throw new Error(`Nudity detection is set to NudeNet only, but: ${this.engine.error}`);
    }
    this.modelId = `${mock ? 'mock' : this.cfg.model}+${this.engine.engine}`;
    this.duration = await probeDuration(this.source);
    await this.load();
    this.player.on('time', (t) => this.onTime(t));
    this.player.on('pause', (p) => { this.mpvPaused = p; });
    this.player.on('close', () => { this.stop('the player was closed'); });
    try {
      await this.player.start(this.source, { startPaused: true, title: this.title });
    } catch (e) {
      this.closed = true;
      throw e;
    }
    this.holding = true;
    this.setStatus('scanning the first part');
    this.loopDone = this.scanLoop();
    return this;
  }

  async load() {
    this.dir = this.cache.dir(this.hash);
    let scan = null;
    try {
      scan = JSON.parse(await fs.readFile(path.join(this.dir, 'scan.json'), 'utf8'));
    } catch {
      scan = null;
    }
    const same = scan
      && scan.sampleEverySec === this.sample
      && scan.model === this.modelId
      && scan.promptVersion === PROMPT_VERSION
      && Math.abs((scan.duration || 0) - this.duration) <= 2;
    if (same) {
      this.results = Array.isArray(scan.results) ? scan.results : [];
      this.intervals = Array.isArray(scan.intervals)
        ? scan.intervals
        : scan.nextStart > 0 ? [[0, scan.nextStart]] : [];
    } else {
      this.results = [];
      this.intervals = [];
      await fs.rm(path.join(this.dir, 'flags'), { recursive: true, force: true });
    }
    this.rebuild();
  }

  rebuild() {
    this.ranges = buildRanges(this.results, this.cfg, this.duration);
  }

  async persist() {
    if (!this.dir) return;
    this.results.sort((a, b) => a.t - b.t);
    const scan = {
      sampleEverySec: this.sample,
      model: this.modelId,
      promptVersion: PROMPT_VERSION,
      duration: this.duration,
      nextStart: coveredUntil(this.intervals, 0),
      intervals: this.intervals,
      results: this.results,
    };
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, 'scan.json'), JSON.stringify(scan));
    const scanned = this.intervals.reduce((a, [s, e]) => a + (e - s), 0);
    await fs.writeFile(path.join(this.dir, 'meta.json'), JSON.stringify({
      title: this.title,
      sourceUrl: this.source,
      duration: this.duration,
      scannedSec: Math.round(scanned),
      ranges: this.ranges,
      updatedAt: Date.now(),
    }));
  }

  onTime(t) {
    this.pos = t;
    const r = findSkip(this.ranges, t);
    if (r && Date.now() - this.lastSkipAt > 700) {
      this.lastSkipAt = Date.now();
      this.skips += 1;
      this.player.seek(Math.min(r.end, this.duration));
      this.player.showText(`SceneGuard skipped ${Math.round(r.end - r.start)} s`, 2000);
      this.emit('skip', r);
    }
    this.checkBuffer();
  }

  checkBuffer() {
    if (this.closed) return;
    const frontier = coveredUntil(this.intervals, this.pos);
    const ahead = frontier - this.pos;
    const done = frontier >= this.duration - 0.5;
    const d = playDecision({
      ahead, holding: this.holding, done, minAhead: this.minAhead, resumeAhead: this.resumeAhead,
    });
    if (d === 'pause') {
      this.holding = true;
      this.player.setPause(true);
      this.player.showText('SceneGuard: scanning ahead...', 60000);
    } else if (d === 'resume') {
      this.holding = false;
      this.player.setPause(false);
      this.player.showText(' ', 100);
    } else if (this.holding && this.mpvPaused === false && ahead < this.minAhead && Date.now() - this.lastForce > 1000) {
      this.lastForce = Date.now();
      this.player.setPause(true);
    }
  }

  async saveFlag(rec, buf) {
    try {
      const kinds = [rec.n ? 'nudity' : '', rec.s ? 'sex' : '', rec.k ? 'kissing' : ''].filter(Boolean);
      const dir = path.join(this.dir, 'flags');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, `${String(Math.round(rec.t)).padStart(5, '0')}s-${kinds.join('+')}.jpg`), buf);
    } catch {
      /* the pictures are only for checking */
    }
  }

  async scanWindow(start, len) {
    this.setStatus(`scanning ${fmt(start)}`);
    let part = [];
    let handle = null;
    try {
      handle = await extractRange(this.source, start, len, {
        sampleEverySec: this.sample, frameWidth: this.cfg.frameWidth,
      });
    } catch (e) {
      if (/not found/i.test(e.message)) throw e;
      console.warn(`[play] could not read the video at ${fmt(start)} (${e.message}); this part is unchecked`);
    }
    if (handle) {
      try {
        const frames = handle.frames;
        for (let i = 0; i < frames.length && !this.closed; i += this.parallel) {
          const group = frames.slice(i, i + this.parallel);
          const res = await Promise.all(group.map(async (fr) => {
            const t = r1(start + fr.i * this.sample);
            const buf = await fs.readFile(fr.path);
            const rec = await analyzeFrame({ path: fr.path, buf, t, engine: this.engine.engine });
            if (rec.n || rec.s || rec.k) await this.saveFlag(rec, buf);
            return rec;
          }));
          part.push(...res);
        }
      } finally {
        await handle.cleanup();
      }
    } else {
      for (let t = start; t < start + len; t += this.sample) part.push({ t: r1(t), f: true });
    }
    if (this.closed) return;
    const end = start + len;
    this.results = this.results.filter((r) => r.t < start || r.t >= end);
    this.results.push(...part);
    this.intervals = addInterval(this.intervals, start, end);
    this.rebuild();
    await this.persist();
    this.checkBuffer();
  }

  async scanLoop() {
    while (!this.closed) {
      try {
        const frontier = coveredUntil(this.intervals, this.pos);
        const target = Math.min(this.duration, this.pos + this.cfg.aheadSec);
        if (frontier >= target - 0.01) {
          this.checkBuffer();
          this.setStatus(frontier >= this.duration - 0.5 ? 'everything ahead is scanned' : 'scanned ahead');
          await sleep(this.idleMs);
          continue;
        }
        const len = Math.min(this.holding ? this.firstLen : WINDOW, this.duration - frontier);
        await this.scanWindow(frontier, len);
      } catch (err) {
        if (this.closed) break;
        if (/not found|ffmpeg/i.test(String(err.message))) {
          this.error = String(err.message);
          this.stop('error');
          break;
        }
        console.warn('[play] scan problem:', err.message);
        await sleep(1000);
      }
    }
  }

  stop(reason = 'stopped') {
    if (this.closed) return this.stopping || Promise.resolve();
    this.closed = true;
    this.statusText = reason;
    this.emit('status');
    try { this.player.close(); } catch { /* already closed */ }
    this.stopping = this.persist()
      .catch(() => {})
      .then(() => { this.emit('closed', reason); });
    return this.stopping;
  }
}