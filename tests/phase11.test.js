import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import { createReadStream, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Cache, hashUrl } from '../src/store/cache.js';
import { fillMissingFrames, extractRange } from '../src/scanner/frames.js';
import { buildRanges } from '../src/scanner/timeline.js';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sg11-'));
process.env.SCENEGUARD_CONFIG = path.join(tmp, 'config.json');

const { config } = await import('../src/config.js');
const { createApp } = await import('../src/app.js');
const { enqueue } = await import('../src/scanner/jobs.js');
const { killAllPackaging, forgetPackaging } = await import('../src/cleaner/hls.js');

const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error && !spawnSync('ffprobe', ['-version']).error;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 90000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await wait(250);
  }
  throw new Error('timed out');
}

test('frames ffmpeg never produced are reported as unchecked, not as safe', () => {
  const part = [{ t: 10, n: false, c: 1 }, { t: 12, n: false, c: 1 }];
  const out = fillMissingFrames(part, 10, 8, 2);
  assert.deepEqual(out.map((r) => r.t), [10, 12, 14, 16]);
  assert.equal(out[0].n, false);
  assert.equal(out[2].f, true);
  assert.equal(out[3].f, true);
  const cfg = {
    sampleEverySec: 2, categories: { nudity: true, sex: true, kissing: true }, minConfidence: 0.5,
    padBeforeSec: 4, padAfterSec: 3, mergeGapSec: 9, confirmFrames: 1, cutUnchecked: true,
  };
  assert.deepEqual(buildRanges(out, cfg, 30), [{ start: 10, end: 21 }]);
  assert.deepEqual(buildRanges(out, { ...cfg, cutUnchecked: false }, 30), []);
});

test('frames outside the window are dropped so batches cannot double-count', () => {
  const out = fillMissingFrames([{ t: 8, n: true }, { t: 10, n: false }, { t: 26, n: true }], 10, 8, 2);
  assert.deepEqual(out.map((r) => r.t), [10, 12, 14, 16]);
});

test('sampling keeps the last slot of a 10 s window instead of losing it',
  { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sg11f-'));
    try {
      const video = path.join(dir, 'v.mp4');
      const gen = spawnSync('ffmpeg', [
        '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=12:size=160x120:rate=10',
        '-c:v', 'libx264', '-g', '10', '-pix_fmt', 'yuv420p', '-y', video,
      ]);
      assert.equal(gen.status, 0, 'could not generate the test video');
      const h = await extractRange(video, 0, 10, { sampleEverySec: 3, frameWidth: 160 });
      try {
        assert.equal(h.frames.length, 4, 'a 10 s window at one frame per 3 s needs 4 frames');
      } finally {
        await h.cleanup();
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

function rawGet(port, host) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/config', headers: { host } }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  return { server, port: server.address().port };
}

test('API controls reject other websites and DNS rebinding, addon routes stay open', async () => {
  const cache = await new Cache(path.join(tmp, 'guard')).init();
  const { server, port } = await listen(createApp({ cache }));
  const base = `http://127.0.0.1:${port}`;
  const post = (origin) => fetch(`${base}/api/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
    body: JSON.stringify({ model: 'hijacked' }),
  });
  try {
    assert.equal((await fetch(`${base}/api/config`, { headers: { origin: 'http://evil.example' } })).status, 403);
    assert.equal((await post('http://evil.example')).status, 403);
    assert.equal((await rawGet(port, 'evil.example')).status, 403);
    assert.equal((await rawGet(port, `[::1]:${port}`)).status, 200);
    assert.equal((await fetch(`${base}/api/config`)).status, 200);
    assert.equal((await post(base)).status, 200);
    assert.equal(config.model, 'hijacked');
    assert.equal((await fetch(`${base}/manifest.json`, { headers: { origin: 'http://evil.example' } })).status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

const srt = '1\n00:00:05,000 --> 00:00:09,000\nHello\n\n2\n00:00:18,000 --> 00:00:22,000\nCut scene\n\n3\n00:00:40,000 --> 00:00:44,000\nAfter\n';

test('Nuvio path: one wrapped stream, a cut playlist, and shifted subtitles',
  { skip: !hasFfmpeg && 'ffmpeg not installed', timeout: 120000 }, async () => {
    process.env.SCENEGUARD_MOCK = '1';
    const video = path.join(tmp, 'v.mp4');
    const gen = spawnSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=70:size=240x180:rate=10',
      '-c:v', 'libx264', '-g', '20', '-pix_fmt', 'yuv420p', '-y', video,
    ]);
    assert.equal(gen.status, 0, 'could not generate the test video');

    let origin = '';
    const media = http.createServer((req, res) => {
      if (req.url === '/stream/movie/tt7000001.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ streams: [
          { name: 'SG Test', title: 'Test 1080p x264 \u{1F4BE} 1 GB', url: `${origin}/v.mp4` },
          { name: 'SG Test duplicate', title: 'same url', url: `${origin}/v.mp4` },
          { name: 'Torrent', infoHash: 'abc' },
        ] }));
      }
      if (req.url === '/subtitles/movie/tt7000001.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ subtitles: [{ id: 'en', url: `${origin}/v.srt`, lang: 'eng' }] }));
      }
      if (req.url === '/v.srt') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end(srt);
      }
      const file = req.url === '/v.mp4' ? video : null;
      if (!file) return res.writeHead(404).end();
      const total = statSync(file).size;
      const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      const start = range ? Number(range[1]) : 0;
      const end = range && range[2] ? Number(range[2]) : total - 1;
      res.writeHead(range ? 206 : 200, {
        'content-type': 'application/octet-stream', 'accept-ranges': 'bytes',
        'content-length': end - start + 1,
        ...(range ? { 'content-range': `bytes ${start}-${end}/${total}` } : {}),
      });
      return createReadStream(file, { start, end }).pipe(res);
    });
    await new Promise((r) => media.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${media.address().port}`;

    Object.assign(config, {
      upstreamAddons: [`${origin}/manifest.json`],
      sampleEverySec: 2, frameWidth: 192, liveMode: false, autoPrepare: true, verifyFlags: false,
      prefetchNext: false, cutUnchecked: false, keepTitles: 3, maxPrepareGB: 6,
      categories: { nudity: true, sex: true, kissing: true },
      padBeforeSec: 4, padAfterSec: 3, mergeGapSec: 9, minConfidence: 0.5, confirmFrames: 1,
    });

    const cache = await new Cache(path.join(tmp, 'data')).init();
    const app = createApp({
      cache,
      onNewJob: (job) => enqueue(cache, job.hash, { live: true }),
      onPrepare: (job) => enqueue(cache, job.hash),
    });
    const { server, port } = await listen(app);
    const base = `http://127.0.0.1:${port}`;
    try {
      const list = await (await fetch(`${base}/stream/movie/tt7000001.json`)).json();
      assert.equal(list.streams.length, 1, 'the duplicate url must be dropped');
      const hash = hashUrl(`${origin}/v.mp4`);
      assert.equal(list.streams[0].url, `${base}/play/${hash}/index.m3u8`);

      const job = await until(() => {
        const j = cache.getJob(hash);
        return j && (j.state === 'ready' || j.state === 'failed') ? j : null;
      });
      assert.equal(job.state, 'ready', job.error || '');
      assert.equal(job.ranges.length, 1);
      assert.ok(job.ranges[0].start <= 18 && job.ranges[0].end >= 30, JSON.stringify(job.ranges));

      const playlistRes = await fetch(`${base}/play/${hash}/index.m3u8`);
      assert.equal(playlistRes.status, 200);
      const playlist = await playlistRes.text();
      assert.match(playlist, /#EXT-X-DISCONTINUITY/);
      const kept = [...playlist.matchAll(/#EXTINF:([\d.]+),/g)].reduce((a, m) => a + Number(m[1]), 0);
      const cut = job.ranges[0].end - job.ranges[0].start;
      assert.ok(Math.abs(kept - (70 - cut)) < 7, `kept ${kept} cut ${cut}`);

      const seg = playlist.split('\n').find((l) => l.endsWith('.ts'));
      const segRes = await fetch(`${base}/play/${hash}/${seg}`);
      assert.equal(segRes.status, 200);
      assert.equal(segRes.headers.get('cache-control'), 'no-store');
      assert.ok((await segRes.arrayBuffer()).byteLength > 1000);

      const subs = await (await fetch(`${base}/subtitles/movie/tt7000001.json`)).json();
      assert.equal(subs.subtitles.length, 1);
      assert.match(subs.subtitles[0].lang, /SceneGuard/);
      const vtt = await (await fetch(subs.subtitles[0].url)).text();
      assert.match(vtt, /Hello/);
      assert.match(vtt, /After/);
      assert.doesNotMatch(vtt, /Cut scene/);
      assert.doesNotMatch(vtt, /00:00:40\.000 --> 00:00:44\.000/);

      const scans = await (await fetch(`${base}/api/scans`)).json();
      assert.ok(scans.some((s) => s.hash === hash && s.cuts === 1), 'the player list must see this title');
    } finally {
      await new Promise((r) => server.close(r));
      await new Promise((r) => media.close(r));
      killAllPackaging();
      for (const j of cache.listJobs()) forgetPackaging(j.hash);
      delete process.env.SCENEGUARD_MOCK;
      // Windows can still hold freshly killed ffmpeg files for a moment.
      await fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
