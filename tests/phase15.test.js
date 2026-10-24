import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, sanitize } from '../src/config.js';
import { applyGuards, mergeBig, mergeDetail, needsBigLook } from '../src/scanner/guards.js';
import { shouldVerify, parseBigReply, parseVerifyReply } from '../src/scanner/verify.js';

const base = {
  nudity: false, sex: false, kissing: false, toilet: false,
  people: 1, confidence: 0.9, description: '',
};

test('a shirtless man is not nudity, but a nude woman next to him is', () => {
  const shirtless = applyGuards({ ...base, nudity: true, description: 'A shirtless man is standing in a dark room.' });
  assert.equal(shirtless.nudity, false);
  const both = applyGuards({
    ...base, nudity: true, description: 'A shirtless man and a nude woman are lying on a bed.',
  });
  assert.equal(both.nudity, true);
  const buttocks = applyGuards({
    ...base, nudity: true, description: 'A person is squatting with bare buttocks behind a tree.',
  });
  assert.equal(buttocks.nudity, true);
  const chest = applyGuards({ ...base, nudity: true, description: 'A man with a bare chest is sitting.' });
  assert.equal(chest.nudity, false);
});

test('kissing and toilet are always checked by the second model', () => {
  const kiss = { ...base, kissing: true, description: 'Two people are kissing in a dark room.' };
  assert.equal(shouldVerify('kissing', kiss), true);
  const toilet = { ...base, toilet: true, description: 'A person is using a toilet in a dimly lit room.' };
  assert.equal(shouldVerify('toilet', toilet), true);
  assert.equal(shouldVerify('kissing', { ...base, kissing: false }), false);
});

test('nudity and sex skip the second check when the description is explicit', () => {
  const nude = { ...base, nudity: true, description: 'A nude woman is standing in the room.' };
  assert.equal(shouldVerify('nudity', nude), false);
  const sex = { ...base, sex: true, description: 'Two people are having sex on a bed.' };
  assert.equal(shouldVerify('sex', sex), false);
  const shirtless = { ...base, nudity: true, description: 'A shirtless man is standing.' };
  assert.equal(shouldVerify('nudity', shirtless), true);
});

test('nudity is not checked separately when sex already cuts the frame', () => {
  const both = { ...base, nudity: true, sex: true, description: 'Two people on a bed.' };
  assert.equal(shouldVerify('nudity', both), false);
  assert.equal(shouldVerify('sex', both), true);
});

test('the second-check model is configurable', () => {
  assert.equal(sanitize({}).verifyModel, 'gemma4:12b');
  assert.equal(sanitize({ verifyModel: 'qwen3.8:27b' }).verifyModel, 'qwen3.8:27b');
  assert.equal(sanitize({ verifyModel: '' }).verifyModel, 'gemma4:12b');
  assert.equal(typeof config.categories.toilet, 'boolean');
});

test('a rejected detail look cannot turn a clean frame into a cut', () => {
  const clean = { ...base, description: 'A person is climbing a tree.' };
  const crop = {
    ...base, nudity: false, rejected: ['nudity'],
  };
  const merged = mergeDetail(clean, crop);
  assert.equal(merged.nudity, false);
  assert.deepEqual(merged.rejected, ['nudity']);
});

test('verify replies are parsed strictly', () => {
  assert.equal(parseVerifyReply('{"reason":"one person","answer":false}').answer, false);
  assert.equal(parseVerifyReply('{"reason":"kiss","answer":"yes"}').answer, true);
  assert.equal(parseVerifyReply('{"reason":"no answer"}'), null);
});

test('an intimate description with no flags gets the larger model', () => {
  assert.equal(needsBigLook({ ...base, description: 'A couple lying on a bed, kissing and caressing each other.' }), true);
  assert.equal(needsBigLook({ ...base, description: 'Two people in a close embrace.' }), true);
  assert.equal(needsBigLook({ ...base, kissing: true, description: 'Two people are kissing.' }), false);
  assert.equal(needsBigLook({ ...base, people: 0, description: 'A naked person in a painting.' }), false);
  assert.equal(needsBigLook({ ...base, description: 'A man is digging in the ground.' }), false);
});

test('larger-model flags merge without losing the original flags', () => {
  const v = { ...base, kissing: true, description: 'A close embrace on a bed.' };
  const merged = mergeBig(v, {
    description: 'Two people having sex.', nudity: true, sex: true, kissing: false, toilet: false,
  });
  assert.equal(merged.nudity, true);
  assert.equal(merged.sex, true);
  assert.equal(merged.kissing, true);
  assert.equal(merged.big, 1);
  assert.equal(merged.description, 'Two people having sex.');
  assert.equal(mergeBig(v, { description: '', nudity: false, sex: false, kissing: false, toilet: false }), v);
});

test('larger-model replies are parsed strictly', () => {
  const p = parseBigReply('{"description":"sex on a bed","nudity":"yes","sex":"true","kissing":false,"toilet":false}');
  assert.deepEqual(p, { description: 'sex on a bed', nudity: true, sex: true, kissing: false, toilet: false });
  assert.equal(parseBigReply('{"reason":"nothing"}'), null);
  assert.equal(parseBigReply('not json'), null);
});
