import { test, describe, before, after } from 'node:test';
process.env.SCENEGUARD_PLAY_WAIT_MS = '300';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, sanitize } from '../src/config.js';
import { Cache, hashUrl, isValidHash } from '../src/store/cache.js';
import { manifest } from '../src/addon/manifest.js';
import { createApp } from '../src/app.js';

const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = (server) =>
  new Promise((resolve) => {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close(() => resolve());
  });

describe('Phase 1', () => {
  let tmp, cache, mock, mockPort, appServer, appPort, savedUpstreams;

  before(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sg-'));
    cache = await new Cache(path.join(tmp, 'main')).init();
    mock = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url.startsWith('/stream/movie/tt1')) {
        res.end(JSON.stringify({
          streams: [
            { name: 'Mock', title: '1080p', url: 'http://example.com/video.mkv' },
            { name: 'Torrent', infoHash: 'abc123' },
          ],
        }));
      } else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
    mockPort = await listen(mock);
    appServer = http.createServer(createApp({ cache }));
    appPort = await listen(appServer);
    savedUpstreams = config.upstreamAddons;
  });

  after(async () => {
    config.upstreamAddons = savedUpstreams;
    await close(mock);
    await close(appServer);
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const get = (p, headers) => fetch(`http://127.0.0.1:${appPort}${p}`, { headers });

  test('manifest has correct id and resources', async () => {
    assert.equal(manifest.id, 'community.sceneguard');
    assert.deepEqual(manifest.resources, ['stream', 'subtitles']);
    const data = await (await get('/manifest.json')).json();
    assert.equal(data.id, 'community.sceneguard');
  });

  test('config defaults and validation', () => {
    const c = sanitize({ port: -5, sampleEverySec: 'abc', upstreamAddons: ['nope', 'http://a.b/manifest.json'] });
    assert.equal(c.port, 7000);
    assert.equal(c.sampleEverySec, 4);
    assert.deepEqual(c.upstreamAddons, ['http://a.b/manifest.json']);
    assert.deepEqual(c.categories, { nudity: true, sex: true, kissing: true, toilet: true });
    assert.equal(c.model, 'qwen2.5vl:3b');
  });

  test('cache create, update, list, persist, delete', async () => {
    const dir = path.join(tmp, 'c2');
    const c = await new Cache(dir).init();
    const h = hashUrl('http://x/y.mkv');
    assert.ok(isValidHash(h));
    const job = await c.createJob(h, { title: 'T' });
    assert.equal(job.state, 'queued');
    assert.equal(await c.createJob(h), job);
    await c.updateJob(h, { state: 'scanning', progress: 40 });
    assert.equal(c.getJob(h).progress, 40);
    assert.equal(c.listJobs().length, 1);
    const again = await new Cache(dir).init();
    assert.equal(again.getJob(h).state, 'queued');
    assert.equal(await c.deleteJob(h), true);
    assert.equal(c.getJob(h), null);
  });

  test('stream handler wraps direct links and skips torrents', async () => {
    config.upstreamAddons = [`http://127.0.0.1:${mockPort}/manifest.json`];
    const data = await (await get('/stream/movie/tt1.json')).json();
    assert.equal(data.streams.length, 1);
    const s = data.streams[0];
    assert.ok(s.title.startsWith('SceneGuard | Mock'));
    assert.match(s.title, /Not scanned/);
    assert.match(s.url, /\/play\/[a-f0-9]{16}\/index\.m3u8$/);
    const jobs = await (await get('/api/jobs')).json();
    assert.equal(jobs.length, 0, 'listing must not create scan jobs');
  });

  test('playing starts the job and answers 503; unknown 404; bad id 400', async () => {
    config.upstreamAddons = [`http://127.0.0.1:${mockPort}/manifest.json`];
    const data = await (await get('/stream/movie/tt1.json')).json();
    const r = await get(new URL(data.streams[0].url).pathname);
    assert.equal(r.status, 503);
    assert.match(await r.text(), /Queued/);
    const jobs = await (await get('/api/jobs')).json();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].sourceUrl, undefined);
    assert.equal((await get('/play/0000000000000000/index.m3u8')).status, 404);
    assert.equal((await get('/play/not-a-hash/index.m3u8')).status, 400);
  });

  test('a failing upstream never breaks the response', async () => {
    config.upstreamAddons = ['http://127.0.0.1:1/manifest.json'];
    const data = await (await get('/stream/movie/tt2.json')).json();
    assert.deepEqual(data, { streams: [] });
  });

  test('requests from SceneGuard itself return nothing (no loops)', async () => {
    config.upstreamAddons = [`http://127.0.0.1:${mockPort}/manifest.json`];
    const data = await (await get('/stream/movie/tt1.json', { 'x-sceneguard': '1' })).json();
    assert.deepEqual(data, { streams: [] });
  });
});