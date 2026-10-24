import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { applyGuards, corroborated, needsDetailLook } from '../src/scanner/guards.js';
import { combine } from '../src/scanner/detect.js';
import { shouldVerify } from '../src/scanner/verify.js';
import { PROMPT_VERSION } from '../src/scanner/vision.js';
import { PLAYER_DETECTOR } from '../src/player/session.js';
import { buildRanges } from '../src/scanner/timeline.js';
import { extractRange, twoViewFilter } from '../src/scanner/frames.js';

const base = {
  nudity: false, sex: false, kissing: false, toilet: false,
  people: 1, confidence: 0.9, description: '',
};

test('swimwear and underwear are nudity, even with no other skin shown', () => {
  const words = [
    'A man in black swim trunks is dancing.',
    'A woman is wearing a bikini on the beach.',
    'A woman in a white bra and knickers is standing.',
    'A man in boxer shorts is walking.',
    'A man wearing boxers is sitting on the bed.',
    'A woman in a one-piece swimsuit is running.',
  ];
  for (const description of words) {
    assert.equal(corroborated('nudity', { description }), true, description);
    const clean = applyGuards({ ...base, description });
    assert.equal(clean.nudity, true, `promoted: ${description}`);
  }
  const plain = applyGuards({ ...base, description: 'A man in a black tank top is holding beer bottles.' });
  assert.equal(plain.nudity, false);
  const clothed = applyGuards({ ...base, description: 'A shirtless man in trousers is standing.' });
  assert.equal(clothed.nudity, false);
});

test('a shirtless man in swim trunks is nudity, a shirtless man in trousers is not', () => {
  const trunks = 'A shirtless man in swim trunks is standing by the pool.';
  assert.equal(applyGuards({ ...base, nudity: true, description: trunks }).nudity, true);
  assert.equal(applyGuards({ ...base, description: trunks }).nudity, true);
  const trousers = applyGuards({
    ...base, nudity: true, description: 'A shirtless man in trousers is standing in a dark room.',
  });
  assert.equal(trousers.nudity, false);
  const hallway = applyGuards({
    ...base, nudity: true,
    description: 'Two men are in a dimly lit room, one is shirtless and the other is wearing a striped shirt.',
  });
  assert.equal(hallway.nudity, false, 'a shirtless man in a hallway is not nudity');
  const woman = applyGuards({
    ...base, nudity: true, description: 'A shirtless woman is standing in the room.',
  });
  assert.equal(woman.nudity, true);
  const toplessMan = applyGuards({
    ...base, nudity: true, description: 'A topless man is standing on a balcony.',
  });
  assert.equal(toplessMan.nudity, false);
});

test('sexual touching counts as sex, kissing alone does not', () => {
  assert.equal(corroborated('sex', { description: 'A man slaps her ass.' }), true);
  assert.equal(corroborated('sex', { description: 'He is spanking her.' }), true);
  assert.equal(corroborated('sex', { description: 'He is groping her in the crowd.' }), true);
  assert.equal(corroborated('sex', { description: 'Two people are kissing.' }), false);
  const slap = applyGuards({ ...base, description: 'A man slaps her ass.' });
  assert.equal(slap.sex, true);
  assert.equal(shouldVerify('sex', { ...base, sex: true, description: 'A man spanks her.' }), false);
});

test('swimwear evidence keeps a nudity flag when the second check is down', () => {
  const swim = { ...base, nudity: true, description: 'A man in black swim trunks is dancing.' };
  assert.equal(
    combine({ t: 290, v: swim, nude: { hits: [] }, useNude: true, verifyOff: true }).n,
    true,
  );
  const bra = { ...base, nudity: true, description: 'A woman wearing a white bra is standing.' };
  assert.equal(
    combine({ t: 26, v: bra, nude: { hits: [] }, useNude: true, verifyOff: true }).n,
    true,
    'a bra is nudity under the new policy',
  );
  const generic = { ...base, nudity: true, description: 'People are watching in a dark room.' };
  assert.equal(
    combine({ t: 26, v: generic, nude: { hits: [] }, useNude: true, verifyOff: true }).n,
    false,
    'a vague description still cannot invent a cut',
  );
  assert.equal(shouldVerify('nudity', swim), false, 'the verifier cannot undo a swimwear cut');
});

test('uncorroborated nudity gets the detail look', () => {
  const flag = { ...base, nudity: true, description: 'A man in a black tank top.' };
  assert.equal(needsDetailLook(flag), true);
  assert.equal(needsDetailLook({ ...flag, description: 'A man in black swim trunks.' }), false);
  assert.equal(needsDetailLook({ ...flag, detail: true }), false);
});

test('the detail view is a left, centre and right triptych', () => {
  const f = twoViewFilter(2, 384);
  assert.match(f, /split=4/);
  assert.match(f, /crop=iw\*2\/5:ih:0:0/);
  assert.match(f, /crop=iw\*2\/5:ih:iw\*3\/10:0/);
  assert.match(f, /crop=iw\*2\/5:ih:iw\*3\/5:0/);
  assert.match(f, /hstack=inputs=3,scale=960:450/);
  assert.match(f, /scale=384:-2\[full\]/);
});

test('the triptych is actually written at a size the model accepts',
  { skip: spawnSync('ffmpeg', ['-version']).error && 'ffmpeg not installed' },
  async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sg17f-'));
    try {
      const video = path.join(dir, 'v.mp4');
      const gen = spawnSync('ffmpeg', [
        '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=10',
        '-c:v', 'libx264', '-g', '10', '-pix_fmt', 'yuv420p', '-y', video,
      ]);
      assert.equal(gen.status, 0, 'could not generate the test video');
      const h = await extractRange(video, 0, 2, { sampleEverySec: 2, frameWidth: 160 });
      try {
        assert.equal(h.frames.length, 1);
        assert.ok(h.frames[0].cropPath, 'the triptych must be paired with the full frame');
        const probe = spawnSync('ffprobe', [
          '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
          '-of', 'csv=p=0', h.frames[0].cropPath,
        ]);
        assert.equal(probe.stdout.toString().trim(), '960,450');
      } finally {
        await h.cleanup();
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

test('the party and hallway flags become one cut that covers both scenes', () => {
  const cfg = {
    sampleEverySec: 2, padBeforeSec: 4, padAfterSec: 3, mergeGapSec: 9, minConfidence: 0.5,
    categories: { nudity: true, sex: true, kissing: true, toilet: true },
  };
  const ranges = buildRanges([{ t: 290, n: true, c: 0.9 }, { t: 304, n: true, c: 0.9 }], cfg, 5216);
  assert.deepEqual(ranges, [{ start: 286, end: 309 }]);
});

test('the policy and player detector versions invalidate old scans', () => {
  assert.ok(PROMPT_VERSION >= 8);
  assert.ok(PLAYER_DETECTOR >= 6);
});
