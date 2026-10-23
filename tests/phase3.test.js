import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from '../src/config.js';
import { Cache, hashUrl } from '../src/store/cache.js';
import { parsePlaylist, buildPlaylist, effectiveCuts } from '../src/cleaner/playlist.js';
import { parseSubs, shiftCues, toVtt, mapTime } from '../src/cleaner/subs.js';
import { scanJob } from '../src/scanner/jobs.js';
import { createApp } from '../src/app.js';

const execFileP = promisify(execFile);

function sample(n = 10) {
  let t = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n';
  for (let i = 0; i < n; i++) t += `#EXTINF:2.000000,\nseg_${String(i).padStart(5, '0')}.ts\n`;
  return t + '#EXT-X-ENDLIST\n';
}

test('playlist: parse', () => {
  const segs = parsePlaylist(sample());
  assert.equal(segs.length, 10);
  assert.equal(segs[9].end, 20);
});

test('playlist: cut removes overlapping segments and marks the jump', () => {
  const segs = parsePlaylist(sample());
  const out = buildPlaylist(segs, [{ start: 5, end: 9 }]);
  assert.equal((out.match(/#EXTINF/g) || []).length, 7);
  assert.equal((out.match(/#EXT-X-DISCONTINUITY/g) || []).length, 1);
  for (const n of ['00002', '00003', '00004']) assert.ok(!out.includes(`seg_${n}.ts`));
  assert.deepEqual(effectiveCuts(segs, [{ start: 5, end: 9 }]), [{ start: 4, end: 10 }]);
});

test('playlist: no ranges keeps everything', () => {
  const out = buildPlaylist(parsePlaylist(sample()), []);
  assert.equal((out.match(/#EXTINF/g) || []).length, 10);
  assert.ok(!out.includes('DISCONTINUITY'));
});

test('playlist: a cut at the very start needs no jump marker', () => {
  const out = buildPlaylist(parsePlaylist(sample()), [{ start: 0, end: 3 }]);
  assert.ok(!out.includes('DISCONTINUITY'));
  assert.ok(!out.includes('seg_00000.ts'));
});

test('playlist: cutting everything throws', () => {
  assert.throws(() => buildPlaylist(parsePlaylist(sample()), [{ start: 0, end: 100 }]));
});

const SRT = `1
00:00:05,000 --> 00:00:07,000
Hello

2
00:00:25,000 --> 00:00:27,000
Hidden

3
00:00:40,000 --> 00:00:42,000
After
`;

test('subtitles: parse SRT and VTT', () => {
  assert.equal(parseSubs(SRT).length, 3);
  const v = parseSubs('WEBVTT\n\n00:01.000 --> 00:02.500\nHi');
  assert.equal(v[0].start, 1);
  assert.equal(v[0].end, 2.5);
});

test('subtitles: cues inside a cut vanish and later ones shift', () => {
  const cuts = [{ start: 16, end: 34 }];
  assert.equal(mapTime(10, cuts), 10);
  assert.equal(mapTime(20, cuts), 16);
  assert.equal(mapTime(50, cuts), 32);
  const shifted = shiftCues(parseSubs(SRT), cuts);
  assert.equal(shifted.length, 2);
  assert.equal(shifted[0].start, 5);
  assert.equal(shifted[1].start, 22);
  assert.ok(toVtt(shifted).includes('00:00:22.000 --> 00:00:24.000'));
});

const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error && !spawnSync('ffprobe', ['-version']).error;
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const close = (s) => new Promise((r) => { if (s.closeAllConnections) s.closeAllConnections(); s.close(() => r()); });

describe('end to end: scan, cut, serve', { skip: !hasFfmpeg && 'ffmpeg not installed' }, () => {
  let tmp, cache, hash, mock, mockPort, appServer, appPort, saved;

  before(async () => {
    saved = JSON.parse(JSON.stringify(config));
    process.env.SCENEGUARD_MOCK = '1';
    Object.assign(config, {
      sampleEverySec: 3, padBeforeSec: 4, padAfterSec: 3, mergeGapSec: 9, minConfidence: 0.5,
      categories: { nudity: true, sex: true, kissing: true },
    });
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sg3-'));
    const video = path.join(tmp, 't.mp4');
    const gen = spawnSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=60:size=320x240:rate=10',
      '-c:v', 'libx264', '-g', '10', '-keyint_min', '10', '-sc_threshold', '0',
      '-pix_fmt', 'yuv420p', '-y', video,
    ]);
    assert.equal(gen.status, 0, 'could not generate the test video');
    mock = http.createServer((req, res) => {
      if (req.url.startsWith('/subtitles/movie/tt1')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ subtitles: [{ id: '1', url: `http://127.0.0.1:${mockPort}/s.srt`, lang: 'eng' }] }));
      } else if (req.url === '/s.srt') {
        res.end(SRT);
      } else {
        res.statusCode = 404;
        res.end('x');
      }
    });
    mockPort = await listen(mock);
    config.upstreamAddons = [`http://127.0.0.1:${mockPort}/manifest.json`];
    cache = await new Cache(path.join(tmp, 'data')).init();
    hash = hashUrl(video);
    await cache.createJob(hash, { sourceUrl: video, title: 'test', titleId: 'tt1' });
    await scanJob(cache, hash);
    appServer = http.createServer(createApp({ cache }));
    appPort = await listen(appServer);
  });

  after(async () => {
    delete process.env.SCENEGUARD_MOCK;
    Object.assign(config, saved);
    if (appServer) await close(appServer);
    if (mock) await close(mock);
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const get = (p) => fetch(`http://127.0.0.1:${appPort}${p}`);

  test('the scan finished and packaged', () => {
    const job = cache.getJob(hash);
    assert.equal(job.state, 'ready', job.error || '');
    assert.equal(job.ranges.length, 1);
  });

  test('playlist is shorter, has a jump marker, segments download', async () => {
    const r = await get(`/play/${hash}/index.m3u8`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /mpegurl/);
    const text = await r.text();
    const segs = parsePlaylist(text);
    const total = segs.reduce((a, s) => a + s.dur, 0);
    assert.ok(total >= 36 && total <= 46, `total ${total}`);
    assert.ok(text.includes('#EXT-X-DISCONTINUITY'));
    const seg = await get(`/play/${hash}/${segs[0].uri}`);
    assert.equal(seg.status, 200);
    assert.ok((await seg.arrayBuffer()).byteLength > 1000);
  });

  test('ffprobe can read the cleaned stream', async () => {
    const { stdout } = await execFileP('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1',
      `http://127.0.0.1:${appPort}/play/${hash}/index.m3u8`,
    ], { timeout: 60000 });
    const d = parseFloat(stdout.trim());
    assert.ok(d > 20 && d < 60, `duration ${d}`);
  });

  test('subtitles are cut and shifted', async () => {
    const list = await (await get('/subtitles/movie/tt1.json')).json();
    assert.equal(list.subtitles.length, 1);
    assert.equal(list.subtitles[0].lang, 'eng (SceneGuard)');
    const vtt = await (await fetch(list.subtitles[0].url)).text();
    assert.ok(vtt.startsWith('WEBVTT'));
    assert.ok(vtt.includes('Hello'));
    assert.ok(!vtt.includes('Hidden'));
    const after = parseSubs(vtt).find((c) => c.text === 'After');
    assert.ok(after && after.start >= 20 && after.start <= 24, `after ${after && after.start}`);
  });

  test('titles without cuts get no subtitles; bad segment names are refused', async () => {
    assert.deepEqual(await (await get('/subtitles/movie/tt999.json')).json(), { subtitles: [] });
    assert.equal((await get(`/play/${hash}/evil.txt`)).status, 400);
  });
});