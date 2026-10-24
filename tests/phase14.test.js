import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitize } from '../src/config.js';
import { buildRanges } from '../src/scanner/timeline.js';
import { parseVisionReply } from '../src/scanner/vision.js';
import { applyGuards, corroborated, mergeDetail, needsDetailLook } from '../src/scanner/guards.js';

const base = {
  sampleEverySec: 2, padBeforeSec: 4, padAfterSec: 3, mergeGapSec: 9, minConfidence: 0.5,
  cutUnchecked: false,
  categories: { nudity: true, sex: true, kissing: true, toilet: true },
};

test('toilet: parsed, promoted, guarded and cut by default', () => {
  const v = parseVisionReply(
    '{"description":"A man squatting behind a tree","people":1,"nudity":false,"sex":false,"kissing":false,"toilet":true,"confidence":0.9}',
  );
  assert.equal(v.toilet, true);
  assert.equal(corroborated('toilet', { description: 'A man pooping behind a tree.' }), true);

  const promoted = applyGuards({
    description: 'A man is pooping behind a tree.', people: 1,
    nudity: false, sex: false, kissing: false, toilet: false, confidence: 0.4,
  });
  assert.equal(promoted.toilet, true);
  assert.ok(promoted.confidence >= 0.8);

  const empty = applyGuards({ people: 0, nudity: true, sex: true, kissing: true, toilet: true });
  assert.deepEqual([empty.nudity, empty.sex, empty.kissing, empty.toilet], [false, false, false, false]);

  assert.deepEqual(buildRanges([{ t: 20, o: true, c: 0.9 }], base, 60), [{ start: 16, end: 25 }]);
  const off = { ...base, categories: { ...base.categories, toilet: false } };
  assert.deepEqual(buildRanges([{ t: 20, o: true, c: 0.9 }], off, 60), []);
});

test('masturbation counts as sex', () => {
  const v = applyGuards({
    description: 'A man is jerking off.', people: 1,
    nudity: false, sex: false, kissing: false, toilet: false, confidence: 0.4,
  });
  assert.equal(v.sex, true);
  assert.equal(corroborated('sex', { description: 'He is masturbating.' }), true);
});

test('config: toilet is on unless explicitly turned off', () => {
  assert.equal(sanitize({}).categories.toilet, true);
  assert.equal(sanitize({ categories: { toilet: false } }).categories.toilet, false);
});

test('detail look: a low or hidden pose, or an uncorroborated nudity flag, gets a closer look', () => {
  const v = (extra = {}) => ({
    people: 1, nudity: false, sex: false, kissing: false, toilet: false,
    confidence: 0.9, description: 'A person sitting under a tree in a grassy field', ...extra,
  });
  assert.equal(needsDetailLook(v()), true);
  assert.equal(needsDetailLook(v({ description: 'A man is digging in the ground.' })), true);
  assert.equal(needsDetailLook(v({ description: 'A person is hiding behind a rock.' })), true);
  assert.equal(needsDetailLook(v({ nudity: true })), true, 'an unsupported nudity flag gets the triptych');
  assert.equal(needsDetailLook(v({ nudity: true, description: 'A woman is wearing a bikini.' })), false);
  assert.equal(needsDetailLook(v({ nudity: true, detail: true })), false);
  assert.equal(needsDetailLook(v({ people: 0 })), false);
  assert.equal(needsDetailLook(v({ description: 'A man in a green shirt standing outdoors.' })), false);
  assert.equal(needsDetailLook({ failed: true }), false);
});

test('detail look: a zoomed crop can flag what the full frame missed', () => {
  const full = {
    people: 1, nudity: false, sex: false, kissing: false, toilet: false,
    confidence: 0.9, description: 'A person sitting under a tree', rejected: ['nudity'],
  };
  const crop = {
    people: 1, nudity: true, sex: false, kissing: false, toilet: false,
    confidence: 0.9, description: 'A person sitting on a tree trunk',
  };
  const m = mergeDetail(full, crop);
  assert.equal(m.nudity, true);
  assert.equal(m.detail, true);
  assert.equal(m.description, crop.description);
  assert.deepEqual(m.rejected, ['nudity']);

  const clean = mergeDetail(full, { ...crop, nudity: false });
  assert.equal(clean.nudity, false);
  assert.equal(clean.detail, undefined);
  assert.equal(clean.description, full.description);
});
