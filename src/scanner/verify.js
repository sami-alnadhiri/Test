import { config } from '../config.js';
import { createBreaker } from './breaker.js';
import { corroborated } from './guards.js';

// The second check must never hold up the scan. A healthy local model answers in
// a few seconds; if it needs longer it cannot keep up with live playback anyway.
const VERIFY_TIMEOUT_MS = 8000;
const breaker = createBreaker({ maxFails: 2, cooldownMs: 10 * 60 * 1000 });

export function verifierStatus() {
  return breaker.status();
}

const VERIFY_SCHEMA = {
  type: 'object',
  properties: { reason: { type: 'string' }, answer: { type: 'boolean' } },
  required: ['reason', 'answer'],
};

const BIG_SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string' },
    nudity: { type: 'boolean' },
    sex: { type: 'boolean' },
    kissing: { type: 'boolean' },
    toilet: { type: 'boolean' },
  },
  required: ['description', 'nudity', 'sex', 'kissing', 'toilet'],
};

const BIG_PROMPT =
  'You are a content classifier for a family video filter. Look at this video frame and fill in the fields. ' +
  'description: at most 8 words about what is visible, including the clothing. ' +
  'nudity: true if bare genitals, bare buttocks, or bare female breasts or nipples are clearly visible, ' +
  'or if anyone wears swimwear or underwear such as a swimsuit, bikini, swim trunks, boxer shorts, briefs, ' +
  'a bra, knickers, panties or lingerie. A shirtless man in trousers, cleavage and ordinary outer clothing are false. ' +
  'sex: true if people are clearly engaged in sexual activity or foreplay: intercourse, oral sex, masturbation, ' +
  'a naked or partly naked couple with their bodies pressed together, one person lying on top of another, ' +
  'hands on bare breasts or genitals, spanking, an ass slap, or groping. Kissing or hugging while fully clothed is false. ' +
  'kissing: true if two people are kissing with their lips touching. One person, faces close but not touching, ' +
  'hugging or talking are false. ' +
  'toilet: true if someone is using a toilet, privy or latrine, or squatting outdoors with trousers down to relieve themselves. ' +
  'Working, sitting on a chair, standing, or fully clothed are false.';

// These questions are deliberately concrete and non-leading. The small classifier
// model often puts "kissing" or "using a toilet" in its description when the frame
// only shows a dark room, so a second model has to look at the picture itself.
const VERIFY_QUESTIONS = {
  nudity:
    'Look at this video frame. Are bare genitals, bare buttocks, or bare female breasts or nipples clearly visible, ' +
    'or is anyone wearing swimwear or underwear such as a swimsuit, bikini, swim trunks, boxer shorts, briefs, ' +
    'a bra, knickers or panties? Answer false for a shirtless man in trousers, cleavage only, or ordinary outer clothing.',
  sex:
    'Look at this video frame. Are people clearly engaged in sexual activity, such as intercourse, oral sex, or masturbation, ' +
    'or sexual touching such as spanking, an ass slap, or groping? Kissing, hugging, and clothed people are false.',
  kissing:
    'Look at this video frame. Are two people kissing? Answer true if two people have their faces together in a kiss, ' +
    'even if the room is dark. One person, no people, text, hugging, or faces apart means false.',
  toilet:
    'Look at this video frame. Is someone using a toilet, privy or latrine, or squatting outdoors with their trousers down ' +
    'to relieve themselves? Answer false if the person is working, sitting on a chair, standing, or fully clothed.',
};

export function parseVerifyReply(text) {
  if (typeof text !== 'string') return null;
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o;
  try {
    o = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object' || !('answer' in o)) return null;
  const a = o.answer === true || (typeof o.answer === 'string' && /^(true|yes)$/i.test(o.answer.trim()));
  return { answer: a, reason: typeof o.reason === 'string' ? o.reason.slice(0, 120) : '' };
}

let picked = null;
let pickedWant = '';
async function pickVerifier() {
  const want = config.verifyModel || config.model;
  if (picked && pickedWant === want) return picked;
  if (want === config.model) {
    picked = want;
    pickedWant = want;
    return picked;
  }
  try {
    const r = await fetch(`${config.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
    const data = await r.json();
    const names = (data.models || []).map((m) => m.name || m.model || '');
    const has = names.some((n) => n === want || n.replace(/:latest$/, '') === want);
    if (!has) console.warn(`[vision] second-check model "${want}" is not installed; using "${config.model}"`);
    picked = has ? want : config.model;
  } catch {
    picked = config.model;
  }
  pickedWant = want;
  return picked;
}

// Unload the verifier when it opens the circuit, so a model that does not fit in
// VRAM cannot keep slowing down the fast model that is actually doing the work.
async function unloadVerifier() {
  try {
    const model = await pickVerifier();
    if (model === config.model) return;
    await fetch(`${config.ollamaUrl}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, keep_alive: 0 }),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    /* the model will fall out of memory on its own keep-alive */
  }
}

function noteFailure(why) {
  const wasOpen = breaker.isOpen();
  breaker.fail(why);
  const s = breaker.status();
  if (!wasOpen && s.open) {
    const mins = Math.max(1, Math.round(s.retryInSec / 60));
    console.warn(`[vision] second check paused for ${mins} min (${why}); the fast model and NudeNet keep scanning`);
    void unloadVerifier();
  }
}

async function chatModel(b64, prompt, schema, numPredict = 200) {
  const model = await pickVerifier();
  return fetch(`${config.ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      keep_alive: '10m',
      // Gemma/Qwen thinking models spend the token budget on hidden reasoning and
      // return an empty answer unless thinking is turned off.
      think: false,
      format: schema,
      options: { temperature: 0, num_ctx: 2048, num_predict: numPredict },
      messages: [{ role: 'user', content: prompt, images: [b64] }],
    }),
    signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
  });
}

export async function verifyKind(b64, kind) {
  const q = VERIFY_QUESTIONS[kind];
  if (!q || breaker.isOpen()) return null;
  try {
    const r = await chatModel(b64, q, VERIFY_SCHEMA, 120);
    if (!r.ok) {
      noteFailure(`HTTP ${r.status}`);
      return null;
    }
    const data = await r.json();
    const p = parseVerifyReply(data && data.message && data.message.content);
    if (!p) {
      noteFailure('unreadable reply');
      return null;
    }
    breaker.succeed();
    return p;
  } catch (e) {
    noteFailure(e && e.name === 'TimeoutError' ? 'timed out' : e.message || 'request failed');
    return null;
  }
}

export function parseBigReply(text) {
  if (typeof text !== 'string') return null;
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o;
  try {
    o = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  if (!('nudity' in o) && !('sex' in o) && !('kissing' in o) && !('toilet' in o)) return null;
  const b = (v) => v === true || (typeof v === 'string' && /^(true|yes)$/i.test(v.trim()));
  return {
    description: typeof o.description === 'string' ? o.description.slice(0, 200) : '',
    nudity: b(o.nudity),
    sex: b(o.sex),
    kissing: b(o.kissing),
    toilet: b(o.toilet),
  };
}

// A second classifier for frames the small model described as intimate but did
// not flag. The 3B model often writes "lying on a bed, kissing and caressing"
// and still answers false; the larger model sees the scene and flags it.
export async function classifyBig(jpeg) {
  if (breaker.isOpen()) return null;
  const b64 = Buffer.from(jpeg).toString('base64');
  try {
    const r = await chatModel(b64, BIG_PROMPT, BIG_SCHEMA, 220);
    if (!r.ok) {
      noteFailure(`HTTP ${r.status}`);
      return null;
    }
    const data = await r.json();
    const p = parseBigReply(data && data.message && data.message.content);
    if (!p) {
      noteFailure('unreadable reply');
      return null;
    }
    breaker.succeed();
    return p;
  } catch (e) {
    noteFailure(e && e.name === 'TimeoutError' ? 'timed out' : e.message || 'request failed');
    return null;
  }
}

export const VERIFY_KINDS = ['nudity', 'sex', 'kissing', 'toilet'];

// A description that names the act is enough for nudity/sex, but NOT for kissing
// and toilet: the small model writes "two people kissing" on a frame with one
// person, and "using a toilet" on a man at a grindstone. Those two always get a
// picture check. Nudity is skipped when sex already cuts the frame, so a strict
// second opinion cannot undo a real sex scene.
export function shouldVerify(kind, v) {
  if (!v || !v[kind] || !config.categories[kind]) return false;
  if (kind === 'sex' || kind === 'nudity') {
    if (v.sex && kind === 'nudity') return false;
    if (corroborated(kind, v)) return false;
  }
  return true;
}
