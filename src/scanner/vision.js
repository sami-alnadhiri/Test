import { config } from '../config.js';

export const PROMPT_VERSION = 5;

const SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string' },
    people: { type: 'integer' },
    nudity: { type: 'boolean' },
    sex: { type: 'boolean' },
    kissing: { type: 'boolean' },
    confidence: { type: 'number' },
  },
  required: ['description', 'people', 'nudity', 'sex', 'kissing', 'confidence'],
};

const VERIFY_SCHEMA = {
  type: 'object',
  properties: { reason: { type: 'string' }, answer: { type: 'boolean' } },
  required: ['reason', 'answer'],
};

const PROMPT =
  'You are an accurate content classifier for a family video filter. Look at this ONE video frame ' +
  'and fill in the JSON fields in order. ' +
  'description: at most 8 words about what is visible. ' +
  'people: how many real or drawn people are visible (0 if none). ' +
  'nudity: true ONLY if bare genitals, bare female breasts or nipples, or bare buttocks are clearly visible; ' +
  'swimwear, shirtless men, cleavage and ordinary underwear are false. ' +
  'sex: true ONLY if people are clearly engaged in sexual activity. ' +
  'kissing: true ONLY if two people are clearly kissing with their lips touching; ' +
  'faces close together, hugging, talking or a close-up of one face are false. ' +
  'If people is 0, then nudity, sex and kissing must all be false. ' +
  'Test patterns, screens, text, scenery and objects have people 0. ' +
  'confidence: your certainty from 0 to 1. If you are not sure, answer false and use a confidence below 0.5.';

const VERIFY_QUESTIONS = {
  nudity:
    'Question: in this frame, are bare genitals, bare female breasts or nipples, or bare buttocks clearly visible? ' +
    'Swimwear, shirtless men, cleavage and clothed people are NO.',
  sex:
    'Question: in this frame, are people clearly having sex or performing an explicit sexual act? ' +
    'Kissing, hugging and clothed people are NO.',
  kissing:
    'Question: in this frame, are two people clearly kissing, with their lips touching? ' +
    'Faces that are only close together, hugging, talking, a close-up of one face, or a single person are NO.',
};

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
  if (!('nudity' in o) && !('sex' in o) && !('kissing' in o)) return null;
  const b = (v) => v === true || (typeof v === 'string' && /^(true|yes)$/i.test(v.trim()));
  let c = Number(o.confidence);
  if (!Number.isFinite(c)) c = 1;
  c = Math.min(1, Math.max(0, c));
  const out = { nudity: b(o.nudity), sex: b(o.sex), kissing: b(o.kissing), confidence: c };
  if ('people' in o && Number.isFinite(Number(o.people))) out.people = Number(o.people);
  if (typeof o.description === 'string') out.description = o.description.slice(0, 200);
  return out;
}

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

export function applyGuards(v) {
  if (!v || v.failed) return v;
  if (typeof v.people === 'number' && v.people <= 0) {
    return { ...v, nudity: false, sex: false, kissing: false, confidence: 1 };
  }
  return v;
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

async function chat(b64, prompt, schema, numPredict) {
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
    signal: AbortSignal.timeout(120000),
  });
}

export async function classifyFrame(jpeg, { t = 0 } = {}) {
  if (process.env.SCENEGUARD_MOCK === '1') {
    return { nudity: false, sex: false, kissing: t >= 20 && t < 30, confidence: 1 };
  }
  const b64 = Buffer.from(jpeg).toString('base64');
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await chat(b64, PROMPT, SCHEMA, 140);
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

export async function verifyKind(b64, kind) {
  const q = VERIFY_QUESTIONS[kind];
  if (!q) return null;
  const prompt = `${q} Reply as JSON: first "reason" (at most 12 words saying exactly what you see), then "answer" (true or false).`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await chat(b64, prompt, VERIFY_SCHEMA, 80);
      if (!r.ok) {
        if (r.status === 400 && useSchema) useSchema = false;
        continue;
      }
      const data = await r.json();
      const p = parseVerifyReply(data && data.message && data.message.content);
      if (p) return p;
    } catch {
      /* try once more */
    }
  }
  return null;
}

export async function classifyAndVerify(jpeg, opts = {}) {
  const v = await classifyFrame(jpeg, opts);
  if (v && !v.failed && Array.isArray(opts.skip)) for (const k of opts.skip) v[k] = false;
  if (!v || v.failed || process.env.SCENEGUARD_MOCK === '1' || !config.verifyFlags) return v;
  const b64 = Buffer.from(jpeg).toString('base64');
  const out = { ...v, rejected: [] };
  for (const kind of ['nudity', 'sex', 'kissing']) {
    if (!out[kind] || !config.categories[kind]) continue;
    const r = await verifyKind(b64, kind);
    if (r && r.answer === false) {
      out[kind] = false;
      out.rejected.push(kind);
    }
  }
  return out;
}