import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, sanitize } from '../src/config.js';
import { Cache, hashUrl } from '../src/store/cache.js';
import { buildRanges } from '../src/scanner/timeline.js';
import { parseVerifyReply, PROMPT_VERSION } from '../src/scanner/vision.js';
import { autoPrepare } from '../src/addon/prepare.js';
import { createApp } from '../src/app.js';

const base = {
  sampleEverySec: 3, padBeforeSec: 4, padAfterSec: 3, mergeGapSec: 9, minConfidence: 0.5,
  categories: { nudity: true, sex: true, kissing: true },
};

test('unreadable frames do not cut by default, but do when cutUnchecked is on', () => {
  const frames = [{ t: 30, f: true }, { t: 33, f: true }];
  assert.deepEqual(buildRanges(frames, base, 60), []);
  assert.equal(buildRanges(frames, { ...base, cutUnchecked: true }, 60).length, 1);
});

test('verify reply parsing', () => {
  assert.deepEqual(parseVerifyReply('{"reason":"two people talking","answer":false}'), { answer: false, reason: 'two people talking' });
  assert.equal(parseVerifyReply('{"reason":"kiss","answer":"true"}').answer, true);
  assert.equal(parseVerifyReply('nonsense'), null);
  assert.equal(parseVerifyReply('{"reason":"x"}'), null);
});

test('config: safer defaults', () => {
  const c = sanitize({});
  assert.equal(c.liveMode, false);
  assert.equal(c.autoPrepare, true);
  assert.equal(c.verifyFlags, true);
  assert.equal(c.cutUnchecked, false);
  assert.ok(PROMPT_VERSION >= 5);
});

const streams = [
  { name: 'b', title: 'Show 2160p DV HDR 💾 14 GB', url: 'http://x/b.mp4' },
  { name: 'a', title: 'Show S01E01 1080p WEB h264 💾 2 GB', url: 'http://x/a.mp4' },
];

test('autoPrepare picks the best stream once and respects the busy limit', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sg8-'));
  try {
    const cache = await new Cache(path.join(tmp, 'c1')).init();
    const calls = [];
    const h = autoPrepare(cache, streams, 'tt1:1:1', (job) => calls.push(job.title));
    assert.equal(h, hashUrl('http://x/a.mp4'));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(calls.length, 1);
    assert.match(calls[0], /1080p/);
    autoPrepare(cache, streams, 'tt1:1:1', (job) => calls.push(job.title));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(calls.length, 1);

    const busy = await new Cache(path.join(tmp, 'c2')).init();
    for (const n of [1, 2, 3]) await busy.createJob(hashUrl(`http://q/${n}.mp4`), { title: 'q' });
    const more = [];
    autoPrepare(busy, streams, 'tt1:1:2', (job) => more.push(job.title));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(more.length, 0);
    assert.equal(autoPrepare(busy, streams, 'tt1:1:2', null), null);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('stream list: best stream first with a star, and it starts preparing', async () => {
  const saved = config.upstreamAddons;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sg8b-'));
  const mock = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ streams }));
  });
  const app = http.createServer(createApp({
    cache: await new Cache(path.join(tmp, 'c')).init(),
    onPrepare: (job) => prepared.push(job.title),
  }));
  const prepared = [];
  const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  const close = (s) => new Promise((r) => { if (s.closeAllConnections) s.closeAllConnections(); s.close(() => r()); });
  try {
    const mp = await listen(mock);
    const ap = await listen(app);
    config.upstreamAddons = [`http://127.0.0.1:${mp}/manifest.json`];
    const data = await (await fetch(`http://127.0.0.1:${ap}/stream/series/tt1:1:1.json`)).json();
    assert.equal(data.streams.length, 2);
    assert.match(data.streams[0].name, /\u2605/);
    assert.match(data.streams[0].title, /1080p/);
    assert.ok(!/\u2605/.test(data.streams[1].name));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(prepared.length, 1);
  } finally {
    config.upstreamAddons = saved;
    await close(mock);
    await close(app);
    await fs.rm(tmp, { recursive: true, force: true });
  }
});