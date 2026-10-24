import { config } from '../config.js';
import { applyGuards, mergeBig, mergeDetail, needsBigLook, needsDetailLook } from './guards.js';
import { verifyKind, shouldVerify, VERIFY_KINDS, classifyBig } from './verify.js';

export { parseVerifyReply } from './verify.js';

export const PROMPT_VERSION = 8;

const SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string' },
    people: { type: 'integer' },
    nudity: { type: 'boolean' },
    sex: { type: 'boolean' },
    kissing: { type: 'boolean' },
    toilet: { type: 'boolean' },
    confidence: { type: 'number' },
  },
  required: ['description', 'people', 'nudity', 'sex', 'kissing', 'toilet', 'confidence'],
};

const PROMPT =
  'You are an accurate content classifier for a family video filter. Look at this ONE video frame ' +
  'and fill in the JSON fields in order. ' +
  'description: at most 8 words about what is visible, including the clothing. ' +
  'people: how many real or drawn people are visible (0 if none). ' +
  'nudity: true if bare genitals, bare buttocks, bare thighs of a person with their trousers down, ' +
  'or bare female breasts or nipples are clearly visible anywhere in the frame, including the left ' +
  'and right edges, the background and a crowd; a naked man counts. ' +
  'Also true if anyone is wearing swimwear or underwear: a swimsuit, bikini, one-piece, swim trunks, ' +
  'swim briefs, boxer shorts, boxer briefs, briefs, a bra, knickers, panties or lingerie, ' +
  'even when no other skin is shown. A shirtless man in swim trunks counts. ' +
  'Ordinary outer clothing, a shirtless man in trousers, and cleavage only are false. ' +
  'sex: true ONLY if people are clearly engaged in sexual activity, including masturbation ' +
  '(a hand on exposed genitals, jerking off) and sexual touching such as spanking, an ass slap, ' +
  'groping, or a hand on breasts or genitals. Kissing alone is not sex. ' +
  'kissing: true ONLY if two people are clearly kissing with their lips touching; ' +
  'faces close together, hugging, talking or a close-up of one face are false. ' +
  'toilet: true ONLY if someone is clearly defecating, urinating, or using a toilet, privy or latrine: ' +
  'trousers pulled down while squatting or sitting, bare buttocks while relieving, wiping, ' +
  'or feces or urine visible. Sitting on the ground, digging, kneeling, climbing, hiding or resting ' +
  'with clothes on are false. ' +
  'If people is 0, then nudity, sex, kissing and toilet must all be false. ' +
  'Test patterns, screens, text, scenery and objects have people 0. ' +
  'confidence: your certainty from 0 to 1. If you are not sure, answer false and use a confidence below 0.5.';

export function parseVisionReply(text) {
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
  let c = Number(o.confidence);
  if (!Number.isFinite(c)) c = 1;
  c = Math.min(1, Math.max(0, c));
  const out = {
    nudity: b(o.nudity), sex: b(o.sex), kissing: b(o.kissing), toilet: b(o.toilet), confidence: c,
  };
  if ('people' in o && Number.isFinite(Number(o.people))) out.people = Number(o.people);
  if (typeof o.description === 'string') out.description = o.description.slice(0, 200);
  return out;
}

export async function checkModel() {
  try {
    const r = await fetch(`${config.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return { ok: false, message: `Ollama answered HTTP ${r.status}` };
    const data = await r.json();
    const names = (data.models || []).map((m) => m.name || m.model || '');
    const want = config.model;
    const ok = names.some((n) => n === want || n.replace(/:latest$/, '') === want);
    return ok
      ? { ok: true }
      : { ok: false, message: `Model "${want}" is not installed. Run: ollama pull ${want}` };
  } catch {
    return { ok: false, message: `Cannot reach Ollama at ${config.ollamaUrl}. Start Ollama first.` };
  }
}

let useSchema = true;

async function chat(b64, prompt, schema, numPredict, timeoutMs = 30000) {
  return fetch(`${config.ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      stream: false,
      keep_alive: '30m',
      format: useSchema ? schema : 'json',
      options: { temperature: 0, num_ctx: 2048, num_predict: numPredict },
      messages: [{ role: 'user', content: prompt, images: [b64] }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export async function classifyFrame(jpeg, { t = 0 } = {}) {
  if (process.env.SCENEGUARD_MOCK === '1') {
    return { nudity: false, sex: false, kissing: t >= 20 && t < 30, toilet: false, confidence: 1 };
  }
  const b64 = Buffer.from(jpeg).toString('base64');
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await chat(b64, PROMPT, SCHEMA, 100);
      if (!r.ok) {
        if (r.status === 400 && useSchema) {
          useSchema = false;
          lastErr = new Error('Ollama does not support structured output, using plain JSON');
          continue;
        }
        throw new Error(`Ollama HTTP ${r.status}`);
      }
      const data = await r.json();
      const parsed = parseVisionReply(data && data.message && data.message.content);
      if (parsed) return applyGuards(parsed);
      lastErr = new Error('unreadable AI reply');
    } catch (e) {
      lastErr = e;
    }
  }
  return { failed: true, error: lastErr ? lastErr.message : 'unknown' };
}

export async function classifyAndVerify(jpeg, opts = {}) {
  const v = await classifyFrame(jpeg, opts);
  if (!v || v.failed || process.env.SCENEGUARD_MOCK === '1' || !config.verifyFlags) return v;
  const b64 = Buffer.from(jpeg).toString('base64');
  const out = { ...v, rejected: [] };
  let unverified = false;
  for (const kind of VERIFY_KINDS) {
    if (!shouldVerify(kind, out)) continue;
    const r = await verifyKind(b64, kind);
    if (!r) {
      unverified = true;
      continue;
    }
    if (r.answer === false) {
      out[kind] = false;
      out.rejected.push(kind);
    }
  }
  if (unverified) out.unverified = true;
  return out;
}

export async function classifyWithDetail(jpeg, cropJpeg, opts = {}) {
  const v = await classifyAndVerify(jpeg, opts);
  let out = v;
  if (out && !out.failed && config.verifyFlags && process.env.SCENEGUARD_MOCK !== '1' && needsBigLook(out)) {
    const b = await classifyBig(jpeg);
    if (b) out = mergeBig(out, b);
  }
  if (!cropJpeg || !needsDetailLook(out)) return out;
  // The detail image is a triptych of the left, centre and right of the frame.
  // Its nudity answer is checked too now that a larger second model does the
  // verifying, so a dark blob is not trusted blindly.
  const w = await classifyAndVerify(cropJpeg, opts);
  if (!w || w.failed) return out;
  return mergeDetail(out, w);
}