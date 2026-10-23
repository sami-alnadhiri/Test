import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildRanges } from '../src/scanner/timeline.js';
import { sanitize } from '../src/config.js';
import { PROMPT_VERSION } from '../src/scanner/vision.js';

const base = {
  sampleEverySec: 3, padBeforeSec: 4, padAfterSec: 3, mergeGapSec: 9, minConfidence: 0.5,
  categories: { nudity: true, sex: true, kissing: true },
};
const k = (t) => ({ t, k: true, c: 0.9 });
const none = (t) => ({ t, c: 0.9 });

test('confirmFrames 2: a lone flagged frame is ignored, a pair is cut', () => {
  const cfg = { ...base, confirmFrames: 2 };
  assert.deepEqual(buildRanges([none(0), k(3), none(6), none(9)], cfg, 30), []);
  assert.equal(buildRanges([none(0), k(3), k(6), none(9)], cfg, 30).length, 1);
});

test('confirmFrames 1 (default): a lone flagged frame is cut', () => {
  assert.equal(buildRanges([none(0), k(3), none(6)], base, 30).length, 1);
  assert.equal(buildRanges([none(0), k(3), none(6)], { ...base, confirmFrames: 1 }, 30).length, 1);
});

test('confirmFrames 2: a failed frame next to a flagged one counts', () => {
  const cfg = { ...base, confirmFrames: 2 };
  assert.equal(buildRanges([k(3), { t: 6, f: true }, none(9)], { ...cfg, cutUnchecked: true }, 30).length, 1);
});

test('config: confirmFrames is validated and prompt version exists', () => {
  assert.equal(sanitize({}).confirmFrames, 1);
  assert.equal(sanitize({ confirmFrames: 2 }).confirmFrames, 2);
  assert.equal(sanitize({ confirmFrames: 9 }).confirmFrames, 1);
  assert.ok(PROMPT_VERSION >= 2);
});

test('start.bat and README exist', () => {
  assert.ok(fs.readFileSync('start.bat', 'utf8').includes('src\\server.js'));
  assert.ok(fs.readFileSync('README.md', 'utf8').includes('Nuvio'));
});