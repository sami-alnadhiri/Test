import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBreaker } from '../src/scanner/breaker.js';
import { combine } from '../src/scanner/detect.js';
import { mergeDetail } from '../src/scanner/guards.js';
import { updatePacing, clearNotice } from '../src/player/pacing.js';

const base = {
  nudity: false, sex: false, kissing: false, toilet: false,
  people: 1, confidence: 0.9, description: '',
};

test('the second-check circuit opens after two failures and resets on success', () => {
  let now = 0;
  const b = createBreaker({ maxFails: 2, cooldownMs: 1000, now: () => now });
  b.fail('timed out');
  assert.equal(b.isOpen(), false);
  b.fail('timed out');
  assert.equal(b.isOpen(), true);
  assert.equal(b.status().reason, 'timed out');
  b.succeed();
  assert.equal(b.isOpen(), false);
  assert.equal(b.status().fails, 0);
  b.fail('timed out');
  b.fail('timed out');
  now = 1000;
  assert.equal(b.isOpen(), false, 'the circuit closes again after the cooldown');
  assert.equal(b.status().fails, 0);
  b.fail('timed out');
  assert.equal(b.isOpen(), false, 'a fresh failure after the cooldown is only the first');
});

test('without the second check, unsupported AI nudity is ignored', () => {
  const whiteLotus = {
    ...base, nudity: true, description: 'A woman in a yellow cardigan is holding her head.',
  };
  const off = combine({ t: 26, v: whiteLotus, nude: { hits: [] }, useNude: true, verifyOff: true });
  assert.equal(off.n, false);
  const checked = combine({ t: 26, v: whiteLotus, nude: { hits: [] }, useNude: true, verifyOff: false });
  assert.equal(checked.n, true, 'when the second check is healthy it keeps the final say');
  const hit = combine({
    t: 26, v: whiteLotus, nude: { hits: [['FEMALE_BREAST_EXPOSED', 0.8]] }, useNude: true, verifyOff: true,
  });
  assert.equal(hit.n, true, 'a NudeNet hit still cuts');
  const explicit = combine({
    t: 26, v: { ...whiteLotus, description: 'A nude woman is standing in a dark room.' }, nude: { hits: [] }, useNude: true, verifyOff: true,
  });
  assert.equal(explicit.n, true, 'a description that names nudity is evidence');
  const detail = combine({
    t: 26, v: { ...whiteLotus, detail: true }, nude: { hits: [] }, useNude: true, verifyOff: true,
  });
  assert.equal(detail.n, true, 'a zoomed crop flag is not thrown away');
  const unchecked = combine({ t: 26, v: whiteLotus, nude: null, useNude: true, verifyOff: true });
  assert.equal(unchecked.n, true, 'a NudeNet timeout is not treated as a clear answer');
});

test('without the second check, toilet and kissing need matching evidence', () => {
  const toilet = { ...base, toilet: true, description: 'A man is working at a grindstone.' };
  assert.equal(combine({ t: 5, v: toilet, nude: null, useNude: false, verifyOff: true }).o, false);
  assert.equal(combine({ t: 5, v: toilet, nude: null, useNude: false, verifyOff: false }).o, true);
  const real = {
    ...base, toilet: true, description: 'A man is squatting with his trousers down, defecating behind a tree.',
  };
  assert.equal(combine({ t: 5, v: real, nude: null, useNude: false, verifyOff: true }).o, true);

  const loneKiss = { ...base, kissing: true, people: 1, description: 'Two people are kissing in a dark room.' };
  assert.equal(combine({ t: 5, v: loneKiss, nude: null, useNude: false, verifyOff: true }).k, false);
  const couple = { ...base, kissing: true, people: 2, description: 'Two people are kissing in a dark room.' };
  assert.equal(combine({ t: 5, v: couple, nude: null, useNude: false, verifyOff: true }).k, true);
  const vague = { ...base, kissing: true, people: 2, description: 'A close embrace in a dim room.' };
  assert.equal(combine({ t: 5, v: vague, nude: null, useNude: false, verifyOff: true }).k, false);
});

test('the detail look carries the unverified marker', () => {
  const clean = { ...base, description: 'A person is climbing a tree.' };
  const merged = mergeDetail(clean, { ...base, nudity: true, unverified: true, description: 'A nude woman.' });
  assert.equal(merged.unverified, true);
  assert.equal(merged.nudity, true);
});

function fakeSession(overrides = {}) {
  const player = {
    pauses: [],
    texts: [],
    setPause(p) { this.pauses.push(p); },
    showText(t) { this.texts.push(t); },
  };
  return {
    closed: false,
    intervals: [[0, 30]],
    pos: 0,
    duration: 100,
    holding: false,
    firstStart: false,
    minAhead: 20,
    resumeAhead: 40,
    mpvPaused: null,
    lastForce: 0,
    noticeTimer: null,
    player,
    ...overrides,
  };
}

test('playback holds only under 20 s and resumes only after 40 s', () => {
  const s = fakeSession({ intervals: [[0, 19]] });
  updatePacing(s);
  assert.equal(s.holding, true);
  assert.deepEqual(s.player.pauses, [true]);
  assert.deepEqual(s.player.texts, [], 'the overlay must not appear immediately');
  clearNotice(s);
  s.intervals = [[0, 39]];
  updatePacing(s);
  assert.equal(s.holding, true, '39 s is not enough to resume');
  s.intervals = [[0, 40]];
  updatePacing(s);
  assert.equal(s.holding, false);
  assert.equal(s.player.pauses.at(-1), false);
  assert.equal(s.player.texts.at(-1), ' ');
});

test('the first start uses a shorter target than later holds', () => {
  const s = fakeSession({ holding: true, firstStart: true, intervals: [[0, 23]] });
  updatePacing(s);
  assert.equal(s.holding, true);
  s.intervals = [[0, 24]];
  updatePacing(s);
  assert.equal(s.holding, false);
  assert.equal(s.firstStart, false);
});
