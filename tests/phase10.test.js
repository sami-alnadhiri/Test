import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { config } from '../src/config.js';
import { Cache, hashUrl } from '../src/store/cache.js';
import { findSkip, addInterval, coveredUntil, playDecision } from '../src/player/skip.js';
import { combine } from '../src/scanner/detect.js';
import { MpvPlayer, pipePath } from '../src/player/mpv.js';
import { PlaySession } from '../src/player/session.js';
import { startNudeNet, detectNudity, stopNudeNet } from '../src/scanner/nudenet.js';

async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out waiting');
}

test('findSkip: inside, before, and the last moments of a range', () => {
  const ranges = [{ start: 10, end: 20 }];
  assert.equal(findSkip(ranges, 9.9), null);
  assert.deepEqual(findSkip(ranges, 10), ranges[0]);
  assert.deepEqual(findSkip(ranges, 15), ranges[0]);
  assert.equal(findSkip(ranges, 19.8), null);
  assert.equal(findSkip(ranges, 20), null);
  assert.equal(findSkip([], 5), null);
});

test('scanned intervals merge and report how far the scan reaches', () => {
  let iv = addInterval([], 0, 45);
  iv = addInterval(iv, 45, 105);
  assert.deepEqual(iv, [[0, 105]]);
  iv = addInterval(iv, 200, 260);
  assert.deepEqual(iv, [[0, 105], [200, 260]]);
  assert.equal(coveredUntil(iv, 10), 105);
  assert.equal(coveredUntil(iv, 105), 105);
  assert.equal(coveredUntil(iv, 150), 150);
  assert.equal(coveredUntil(iv, 210), 260);
  iv = addInterval(iv, 100, 210);
  assert.deepEqual(iv, [[0, 260]]);
  assert.deepEqual(addInterval([[0, 10]], 5, 5), [[0, 10]]);
});

test('playDecision: pause when the scan is too close, resume when far enough', () => {
  const base = { minAhead: 25, resumeAhead: 40 };
  assert.equal(playDecision({ ...base, ahead: 10, holding: false, done: false }), 'pause');
  assert.equal(playDecision({ ...base, ahead: 30, holding: false, done: false }), 'none');
  assert.equal(playDecision({ ...base, ahead: 30, holding: true, done: false }), 'none');
  assert.equal(playDecision({ ...base, ahead: 41, holding: true, done: false }), 'resume');
  assert.equal(playDecision({ ...base, ahead: 0, holding: true, done: true }), 'resume');
  assert.equal(playDecision({ ...base, ahead: 0, holding: false, done: true }), 'none');
});

test('combine: NudeNet and the AI both count for nudity; the AI supplies sex and kissing', () => {
  const vlm = { nudity: true, sex: false, kissing: true, confidence: 0.8, description: 'two people' };
  const a = combine({ t: 3, v: vlm, nude: { hits: [] }, useNude: true });
  assert.equal(a.n, true, 'a missed NudeNet hit must not hide nudity the AI saw');
  assert.equal(a.k, true);
  const b = combine({ t: 3, v: { ...vlm, nudity: false }, nude: { hits: [['FEMALE_BREAST_EXPOSED', 0.7]] }, useNude: true });
  assert.equal(b.n, true);
  assert.equal(b.c, 1);
  assert.match(b.d, /NudeNet/);
  assert.equal(combine({ t: 3, v: vlm, nude: null, useNude: false }).n, true);
  assert.deepEqual(combine({ t: 3, v: { failed: true }, nude: null, useNude: false }), { t: 3, f: true });
  assert.equal(combine({ t: 3, v: { failed: true }, nude: { hits: [['BUTTOCKS_EXPOSED', 0.5]] }, useNude: true }).n, true);
  const aiOnly = combine({ t: 3, v: { nudity: false, sex: false, kissing: true, confidence: 0.9 }, nude: null, useNude: true });
  assert.equal(aiOnly.f, undefined, 'a dead NudeNet worker must not discard a good AI answer');
  assert.equal(aiOnly.k, true);
});

test('mpv controller: reads time updates and sends seek and pause commands', async () => {
  const p = pipePath(`sg-test-${process.pid}-${Date.now()}`);
  const received = [];
  let client = null;
  const server = net.createServer((sock) => {
    client = sock;
    let buf = '';
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.trim()) received.push(JSON.parse(line));
      }
    });
    sock.on('error', () => {});
  });
  await new Promise((r) => server.listen(p, r));
  const player = new MpvPlayer({ pipe: p, connectOnly: true });
  const times = [];
  const pauses = [];
  player.on('time', (t) => times.push(t));
  player.on('pause', (b) => pauses.push(b));
  try {
    await player.start('ignored');
    await waitFor(() => received.length >= 3);
    assert.deepEqual(received[0].command.slice(0, 3), ['observe_property', 1, 'time-pos']);
    client.write(JSON.stringify({ event: 'property-change', id: 1, name: 'time-pos', data: 12.5 }) + '\n');
    client.write(JSON.stringify({ event: 'property-change', id: 3, name: 'pause', data: true }) + '\n');
    await waitFor(() => times.length === 1 && pauses.length === 1);
    assert.equal(times[0], 12.5);
    assert.equal(pauses[0], true);
    player.seek(33);
    player.setPause(false);
    await waitFor(() => received.length >= 5);
    assert.deepEqual(received[3].command, ['seek', 33, 'absolute+exact']);
    assert.deepEqual(received[4].command, ['set_property', 'pause', false]);
  } finally {
    if (client) client.destroy();
    player.close();
    await new Promise((r) => server.close(() => r()));
  }
});

class FakePlayer extends EventEmitter {
  constructor() {
    super();
    this.seeks = [];
    this.pauses = [];
  }
  async start() {}
  seek(t) { this.seeks.push(t); return true; }
  setPause(p) { this.pauses.push(p); return true; }
  showText() { return true; }
  close() { this.emit('close'); }
}

const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error && !spawnSync('ffprobe', ['-version']).error;

test('play session: starts after the first part is scanned, skips the scene, remembers the scan',
  { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
    process.env.SCENEGUARD_MOCK = '1';
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sg10-'));
    try {
      const video = path.join(tmp, 't.mp4');
      const gen = spawnSync('ffmpeg', [
        '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=60:size=320x240:rate=10',
        '-c:v', 'libx264', '-g', '10', '-pix_fmt', 'yuv420p', '-y', video,
      ]);
      assert.equal(gen.status, 0, 'could not generate the test video');
      const cache = await new Cache(path.join(tmp, 'data')).init();
      const cfg = {
        ...JSON.parse(JSON.stringify(config)),
        sampleEverySec: 3, padBeforeSec: 4, padAfterSec: 3, mergeGapSec: 9, minConfidence: 0.5,
        confirmFrames: 1, cutUnchecked: false, categories: { nudity: true, sex: true, kissing: true },
        aheadSec: 120, frameWidth: 160, aiParallel: 2, nudityEngine: 'vlm',
      };
      const fake = new FakePlayer();
      const s = new PlaySession({ cache, source: video, title: 't', player: fake, cfg, idleMs: 30 });
      let s2;
      try {
        await s.start();
        await waitFor(() => fake.pauses.includes(false), 20000);
        assert.equal(s.holding, false);
        await waitFor(() => s.ranges.length === 1 && s.ranges[0].end >= 30, 20000);
        const r = s.ranges[0];
        assert.ok(r.start >= 14 && r.start <= 20, `start ${r.start}`);
        assert.ok(r.end >= 30 && r.end <= 38, `end ${r.end}`);
        fake.emit('time', 5);
        assert.equal(fake.seeks.length, 0);
        fake.emit('time', r.start + 0.2);
        assert.equal(fake.seeks.length, 1);
        assert.ok(Math.abs(fake.seeks[0] - r.end) < 0.01);
        fake.emit('time', r.start + 0.4);
        assert.equal(fake.seeks.length, 1, 'a second skip must not be sent right away');
      } finally {
        await s.stop('test');
        await s.loopDone;
      }
      const scan = JSON.parse(await fs.readFile(path.join(cache.dir(hashUrl(video)), 'scan-play.json'), 'utf8'));
      assert.ok(scan.intervals.length >= 1);
      assert.equal(scan.intervals[0][0], 0);

      const fake2 = new FakePlayer();
      s2 = new PlaySession({ cache, source: video, title: 't', player: fake2, cfg, idleMs: 30 });
      try {
        await s2.start();
        assert.equal(s2.ranges.length, 1, 'the earlier scan should be reused');
      } finally {
        await s2.stop('test');
        await s2.loopDone;
      }
    } finally {
      delete process.env.SCENEGUARD_MOCK;
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

const hasNude = spawnSync('python', ['-c', 'import nudenet'], { stdio: 'ignore' }).status === 0;

test('NudeNet worker: starts and finds nothing in a test pattern',
  { skip: !(hasNude && hasFfmpeg) && 'NudeNet or ffmpeg not installed', timeout: 180000 }, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sg10n-'));
    try {
      const img = path.join(tmp, 'f.jpg');
      const gen = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=1', '-frames:v', '1', '-y', img]);
      assert.equal(gen.status, 0);
      const r = await startNudeNet();
      assert.ok(r.ok, r.message);
      const d = await detectNudity(img);
      assert.ok(d, 'no answer from the detector');
      assert.deepEqual(d.hits, []);
    } finally {
      stopNudeNet();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });