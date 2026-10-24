import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVisionReply, PROMPT_VERSION } from '../src/scanner/vision.js';
import { applyGuards, corroborated } from '../src/scanner/guards.js';

test('vision v3: reads description and people', () => {
  const r = parseVisionReply('{"description":"A test pattern","people":0,"nudity":true,"sex":true,"kissing":true,"confidence":0.95}');
  assert.equal(r.people, 0);
  assert.equal(r.description, 'A test pattern');
  assert.equal(r.kissing, true);
});

test('guard: no people means everything is false', () => {
  const g = applyGuards({ people: 0, nudity: true, sex: true, kissing: true, toilet: true, confidence: 0.95 });
  assert.deepEqual([g.nudity, g.sex, g.kissing, g.toilet, g.confidence], [false, false, false, false, 1]);
});

test('guard: people present keeps the answer, failed frames pass through', () => {
  const v = { people: 2, nudity: false, sex: false, kissing: true, confidence: 0.9 };
  assert.deepEqual(applyGuards(v), v);
  assert.deepEqual(applyGuards({ failed: true }), { failed: true });
  assert.equal(applyGuards({ nudity: true, sex: false, kissing: false, confidence: 0.8 }).nudity, true);
});

test('explicit description rescues a missed flag; a shirtless man stays clean', () => {
  const nude = applyGuards({
    description: 'A naked man standing outside a hut.', people: 1,
    nudity: false, sex: false, kissing: false, confidence: 0.4,
  });
  assert.equal(nude.nudity, true);
  assert.ok(nude.confidence >= 0.8);
  assert.equal(corroborated('nudity', nude), true);

  const shirtless = applyGuards({
    description: 'A shirtless man standing by a fire.', people: 1,
    nudity: false, sex: false, kissing: false, confidence: 0.9,
  });
  assert.equal(shirtless.nudity, false);
  assert.equal(corroborated('nudity', shirtless), false);

  const kiss = applyGuards({
    description: 'A couple kissing in a field.', people: 2,
    nudity: false, sex: false, kissing: false, confidence: 0.7,
  });
  assert.equal(kiss.kissing, true);
  assert.equal(corroborated('kissing', kiss), true);
});

test('prompt version was bumped so old scans are redone', () => {
  assert.ok(PROMPT_VERSION >= 7);
});