import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { config } from '../src/config.js';
import { Cache, hashUrl } from '../src/store/cache.js';
import { parsePlaylist, buildLive, liveSafeUntil, releaseKeptSec } from '../src/cleaner/playlist.js';
import { enqueue } from '../src/scanner/jobs.js';
import { createApp } from '../src/app.js';

process.env.SCENEGUARD_PLAY_WAIT_MS = '40000';
process.env.SCENEGUARD_LIVE_RATE = '1000';

function sample(n, dur = 2) {
  let t = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n';
  for (let i = 0; i < n; i++) t += `#EXTINF:${dur}.000000,\nseg_${String(i).padStart(5, '0')}.ts\n`;
  return t + '#EXT-X-ENDLIST\n';
}

test('live playlist: event type, only checked segments, ends with ENDLIST when finished', () => {
  const segs = parsePlaylist(sample(20));
  const open = buildLive(segs, [], { safeUntil: 20 });
  assert.ok(open.text.includes('#EXT-X-PLAYLIST-TYPE:EVENT'));
  assert.ok(!open.text.includes('#EXT-X-ENDLIST'));
  assert.equal((open.text.match(/#EXTINF/g) || []).length, 10);
  assert.equal(open.keptDur, 20);
  const done = buildLive(segs, [], { ended: true });
  assert.ok(done.text.includes('#EXT-X-ENDLIST'));
  assert.equal(done.keptDur, 40);
  assert.equal(done.complete, true);
});

test('live playlist only ever grows at the end', () => {
  const segs = parsePlaylist(sample(30));
  const r1 = [{ start: 10, end: 14 }];
  const r2 = [...r1, { start: 36, end: 40 }];
  const body = (t) => t.split('\n').filter((l) => l.startsWith('#EXTINF') || l.startsWith('seg_') || l === '#EXT-X-DISCONTINUITY');
  const a = body(buildLive(segs, r1, { safeUntil: 30 }).text);
  const b = body(buildLive(segs, r2, { safeUntil: 50 }).text);
  assert.ok(a.includes('#EXT-X-DISCONTINUITY'));
  assert.deepEqual(b.slice(0, a.length), a);
  assert.ok(b.length > a.length);
});

test('live safety margin = merge gap + padding before + two frames', () => {
  assert.equal(liveSafeUntil(100, { mergeGapSec: 9, padBeforeSec: 4, sampleEverySec: 3 }), 81);
});

test('release pacing starts small and grows faster than real time', () => {
  assert.equal(releaseKeptSec(0), 10);
  assert.equal(releaseKeptSec(20), 40);
  assert.ok(releaseKeptSec(30) > releaseKeptSec(10));
});

test('live pacing: at least 3 pieces, then stops at the cap, and is never complete early', () => {
  const big = parsePlaylist(sample(6, 10));
  const r = buildLive(big, [], { maxKept: 10, ended: true });
  assert.equal((r.text.match(/#EXTINF/g) || []).length, 3);
  assert.equal(r.complete, false);
  assert.ok(!r.text.includes('#EXT-X-ENDLIST'));
  const small = buildLive(parsePlaylist(sample(20)), [], { maxKept: 10 });
  assert.equal((small.text.match(/#EXTINF/g) || []).length, 5);
});

const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error && !spawnSync('ffprobe', ['-version']).error;
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const close = (s) => new Promise((r) => { if (s.closeAllConnections) s.closeAllConnections(); s.close(() => r()); });

test('live play: the player gets a playlist while the scan runs, and it ends cleanly',
  { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
    const saved = JSON.parse(JSON.stringify(config));
    process.env.SCENEGUARD_MOCK = '1';
    Object.assign(config, {
      sampleEverySec: 3, padBeforeSec: 4, padAfterSec: 3, mergeGapSec: 9, minConfidence: 0.5,
      liveMode: true, categories: { nudity: true, sex: true, kissing: true },
    });
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sg6-'));
    let server;
    try {
      const video = path.join(tmp, 't.mp4');
      const gen = spawnSync('ffmpeg', [
        '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=60:size=320x240:rate=10',
        '-c:v', 'libx264', '-g', '10', '-keyint_min', '10', '-sc_threshold', '0',
        '-pix_fmt', 'yuv420p', '-y', video,
      ]);
      assert.equal(gen.status, 0, 'could not generate the test video');
      const cache = await new Cache(path.join(tmp, 'data')).init();
      const hash = hashUrl(video);
      await cache.createJob(hash, { sourceUrl: video, title: 'live', titleId: 'tt9' });
      server = http.createServer(createApp({ cache, onNewJob: (job) => enqueue(cache, job.hash, { live: true }) }));
      const port = await listen(server);
      const url = `http://127.0.0.1:${port}/play/${hash}/index.m3u8`;
      const r = await fetch(url);
      assert.equal(r.status, 200);
      const first = await r.text();
      assert.ok(first.startsWith('#EXTM3U'));
      assert.ok(first.includes('seg_'));
      assert.ok(first.includes('#EXT-X-PLAYLIST-TYPE'));
      for (let i = 0; i < 150 && cache.getJob(hash).state !== 'ready'; i++) {
        await new Promise((res) => setTimeout(res, 200));
      }
      const job = cache.getJob(hash);
      assert.equal(job.state, 'ready', job.error || '');
      const final = await (await fetch(url)).text();
      assert.ok(final.includes('#EXT-X-ENDLIST'));
      const total = parsePlaylist(final).reduce((a, s) => a + s.dur, 0);
      assert.ok(total >= 36 && total <= 46, `total ${total}`);
    } finally {
      delete process.env.SCENEGUARD_MOCK;
      Object.assign(config, saved);
      if (server) await close(server);
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });