import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { hashUrl } from '../store/cache.js';
import { probeDuration } from '../scanner/frames.js';
import { checkModel, PROMPT_VERSION } from '../scanner/vision.js';
import { buildRanges } from '../scanner/timeline.js';
import { nudityEngine } from '../scanner/nudenet.js';
import { verifierStatus } from '../scanner/verify.js';
import { findSkip, coveredUntil } from './skip.js';
import { FLAGS_DIR, runScanLoop } from './scan.js';
import { updatePacing, clearNotice } from './pacing.js';

const r1 = (n) => Math.round(n * 10) / 10;
// Bump this when the player's detection rules change, so its old results are redone.
// It is separate from the job prompt version: a background scan can keep its progress.
export const PLAYER_DETECTOR = 6;
// The player scans with its own engine and model id, so it must not share scan.json
// with the Nuvio background jobs - each would otherwise invalidate the other.
const SCAN_FILE = 'scan-play.json';

export class PlaySession extends EventEmitter {
  constructor({ cache, source, title = '', player, cfg = config, idleMs = 500 }) {
    super();
    this.cache = cache;
    this.source = source;
    this.title = title;
    this.player = player;
    // In the player, a moment the scanner could not read is skipped, not played.
    // The jobs pipeline keeps its own cutUnchecked setting for the cut playlist.
    this.cfg = { ...cfg, cutUnchecked: true };
    this.idleMs = idleMs;
    this.hash = hashUrl(source);
    this.sample = this.cfg.sampleEverySec;
    this.parallel = Math.max(1, this.cfg.aiParallel || 1);
    const margin = this.cfg.padBeforeSec + this.cfg.mergeGapSec + this.sample;
    // Hold only when the checked lead is genuinely short, then refill well past
    // that point before starting again. The wide gap absorbs a slow AI moment
    // instead of pausing playback every few seconds.
    this.minAhead = Math.max(20, margin);
    this.resumeAhead = Math.max(40, this.minAhead + 20);
    this.firstStart = true;
    this.noticeTimer = null;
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
    const verify = verifierStatus();
    return {
      title: this.title,
      hash: this.hash,
      engine: this.engine.engine,
      engineNote: this.engine.note || '',
      verifyOpen: verify.open,
      verifyNote: verify.reason,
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
    this.modelId = mock ? 'mock' : this.cfg.model;
    if (mock) {
      this.engine = { engine: 'vlm', note: '' };
    } else {
      // NudeNet loads in the background. Until it is ready the AI model still
      // checks nudity, so waiting for NudeNet would only delay the first frame.
      this.engine = { engine: 'vlm', note: this.cfg.nudityEngine === 'vlm' ? '' : 'NudeNet is starting' };
      nudityEngine()
        .then((e) => {
          if (this.closed) return;
          if (e.engine === 'none') {
            this.error = `Nudity detection is set to NudeNet only, but: ${e.error}`;
            this.setStatus('error');
            this.stop('error');
            return;
          }
          this.engine = e;
          this.emit('status');
        })
        .catch((err) => {
          if (!this.closed) console.warn('[play] detector problem:', err.message);
        });
    }
    const check = mock ? Promise.resolve({ ok: true }) : checkModel();
    try {
      this.duration = await probeDuration(this.source);
      const chk = await check;
      if (!chk.ok) throw new Error(chk.message);
    } catch (e) {
      this.closed = true;
      throw e;
    }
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
    if (this.closed) throw new Error(this.error || 'Could not start playback');
    this.holding = true;
    this.setStatus('scanning the first part');
    this.loopDone = runScanLoop(this);
    return this;
  }

  async load() {
    this.dir = this.cache.dir(this.hash);
    let scan = null;
    try {
      scan = JSON.parse(await fs.readFile(path.join(this.dir, SCAN_FILE), 'utf8'));
    } catch {
      scan = null;
    }
    const same = scan
      && scan.detector === PLAYER_DETECTOR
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
      await fs.rm(path.join(this.dir, FLAGS_DIR), { recursive: true, force: true });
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
      detector: PLAYER_DETECTOR,
      sampleEverySec: this.sample,
      model: this.modelId,
      promptVersion: PROMPT_VERSION,
      duration: this.duration,
      nextStart: coveredUntil(this.intervals, 0),
      intervals: this.intervals,
      results: this.results,
    };
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, SCAN_FILE), JSON.stringify(scan));
    const scanned = this.intervals.reduce((a, [s, e]) => a + (e - s), 0);
    await fs.writeFile(path.join(this.dir, 'meta.json'), JSON.stringify({
      hash: this.hash,
      title: this.title,
      sourceUrl: this.source,
      duration: this.duration,
      scannedSec: Math.round(scanned),
      ranges: this.ranges,
      updatedAt: Date.now(),
      pipeline: 'player',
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
    updatePacing(this);
  }

  stop(reason = 'stopped') {
    if (this.closed) return this.stopping || Promise.resolve();
    this.closed = true;
    clearNotice(this);
    this.statusText = reason;
    this.emit('status');
    try { this.player.close(); } catch { /* already closed */ }
    this.stopping = this.persist()
      .catch(() => {})
      .then(() => { this.emit('closed', reason); });
    return this.stopping;
  }
}