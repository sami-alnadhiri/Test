import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../src/config.js';
import { Cache, hashUrl } from '../src/store/cache.js';
import { buildRanges } from '../src/scanner/timeline.js';
import { parseVisionReply, classifyFrame } from '../src/scanner/vision.js';
import { scanJob } from '../src/scanner/jobs.js';

const base = {
  sampleEverySec: 3, padBeforeSec: 4, padAfterSec: 3, mergeGapSec: 9, minConfidence: 0.5,
  cutUnchecked: false, categories: { nudity: true, sex: true, kissing: true },
};
const k = (t, extra = {}) => ({ t, k: true, c: 0.9, ...extra });

test('timeline: one scene gets padded', () => {
  assert.deepEqual(buildRanges([k(21), k(24), k(27)], base, 60), [{ start: 17, end: 33 }]);
});

test('timeline: close scenes merge, far scenes stay separate', () => {
  assert.equal(buildRanges([k(10), k(20)], base, 60).length, 1);
  assert.deepEqual(buildRanges([k(10), k(40)], base, 60), [
    { start: 6, end: 16 }, { start: 36, end: 46 },
  ]);
});

test('timeline: a short clean gap between two skips is merged after padding', () => {
  assert.deepEqual(buildRanges([k(20), k(36)], base, 60), [{ start: 16, end: 42 }]);
  assert.deepEqual(buildRanges([k(20), k(50)], base, 60), [
    { start: 16, end: 26 }, { start: 46, end: 56 },
  ]);
});

test('timeline: ranges are clamped to the video', () => {
  assert.deepEqual(buildRanges([k(0), k(58)], base, 60), [
    { start: 0, end: 6 }, { start: 54, end: 60 },
  ]);
});

test('timeline: a frame that failed to analyze counts as unsafe', () => {
  assert.deepEqual(buildRanges([{ t: 30, f: true }], { ...base, cutUnchecked: true }, 60), [{ start: 26, end: 36 }]);
});

test('timeline: disabled categories and low confidence are ignored', () => {
  const noKiss = { ...base, categories: { nudity: true, sex: true, kissing: false } };
  assert.deepEqual(buildRanges([k(10)], noKiss, 60), []);
  assert.deepEqual(buildRanges([{ t: 10, n: true, c: 0.3 }], base, 60), []);
});

test('vision: parses clean, fenced and string replies', () => {
  assert.deepEqual(
    parseVisionReply('{"nudity":false,"sex":false,"kissing":true,"confidence":0.8}'),
    { nudity: false, sex: false, kissing: true, toilet: false, confidence: 0.8 },
  );
  const fenced = parseVisionReply('```json\n{"nudity":"true","sex":false,"kissing":false}\n```');
  assert.equal(fenced.nudity, true);
  assert.equal(fenced.confidence, 1);
});

test('vision: garbage gives null', () => {
  assert.equal(parseVisionReply('I cannot help'), null);
  assert.equal(parseVisionReply('{"foo":1}'), null);
  assert.equal(parseVisionReply(undefined), null);
});

test('vision: mock mode flags 20-30 s', async () => {
  process.env.SCENEGUARD_MOCK = '1';
  try {
    assert.equal((await classifyFrame(Buffer.from(''), { t: 25 })).kissing, true);
    assert.equal((await classifyFrame(Buffer.from(''), { t: 5 })).kissing, false);
  } finally {
    delete process.env.SCENEGUARD_MOCK;
  }
});

const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error && !spawnSync('ffprobe', ['-version']).error;

test('mock scan end to end finds the 20-30 s scene and can resume',
  { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sg2-'));
    const saved = JSON.parse(JSON.stringify(config));
    process.env.SCENEGUARD_MOCK = '1';
    Object.assign(config, base);
    try {
      const video = path.join(tmp, 't.mp4');
      const gen = spawnSync('ffmpeg', [
        '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=60:size=320x240:rate=10',
        '-pix_fmt', 'yuv420p', '-y', video,
      ]);
      assert.equal(gen.status, 0, 'could not generate the test video');
      const cache = await new Cache(path.join(tmp, 'data')).init();
      const hash = hashUrl(video);
      await cache.createJob(hash, { sourceUrl: video, title: 'test' });
      await scanJob(cache, hash);
      let job = cache.getJob(hash);
      assert.equal(job.state, 'ready', job.error || '');
      assert.equal(job.progress, 100);
      assert.equal(job.ranges.length, 1);
      assert.ok(job.ranges[0].start >= 16 && job.ranges[0].start <= 18.5, `start ${job.ranges[0].start}`);
      assert.ok(job.ranges[0].end >= 32 && job.ranges[0].end <= 34.5, `end ${job.ranges[0].end}`);
      const first = JSON.stringify(job.ranges);
      await scanJob(cache, hash);
      job = cache.getJob(hash);
      assert.equal(job.state, 'ready');
      assert.equal(JSON.stringify(job.ranges), first);
    } finally {
      delete process.env.SCENEGUARD_MOCK;
      Object.assign(config, saved);
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });