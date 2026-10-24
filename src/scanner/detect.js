import { config } from '../config.js';
import { classifyWithDetail } from './vision.js';
import { corroborated } from './guards.js';
import { detectNudity, nudeNetAlive } from './nudenet.js';
import { verifierStatus } from './verify.js';

const hitNames = (nude) => (nude && Array.isArray(nude.hits) ? nude.hits.map((h) => h[0]) : []);

export function combine({ t, v, nude, useNude, verifyOff = false }) {
  const vlmOk = Boolean(v) && !v.failed;
  const nudeChecked = Boolean(useNude && nude && Array.isArray(nude.hits));
  const nudeHit = Boolean(nudeChecked && nude.hits.length);
  if (!vlmOk && !nudeHit) return { t, f: true };
  let nudity = vlmOk && Boolean(v.nudity);
  let kissing = vlmOk && Boolean(v.kissing);
  let toilet = vlmOk && Boolean(v.toilet);
  if (vlmOk && verifyOff) {
    // The second check is unavailable. Keep only flags that the frame itself
    // backs up, so a dark room or a sentence cannot invent a cut.
    if (nudity && nudeChecked && !nudeHit && !v.detail && !corroborated('nudity', v)) nudity = false;
    if (kissing && (!corroborated('kissing', v) || !(Number(v.people) >= 2))) kissing = false;
    if (toilet && !corroborated('toilet', v)) toilet = false;
  }
  const rec = {
    t,
    // NudeNet is a second opinion, not a replacement. Suppressing the AI's nudity
    // answer here made fully naked people play whenever NudeNet scored them low.
    n: nudeHit || nudity,
    s: vlmOk && Boolean(v.sex),
    k: kissing,
    o: toilet,
    c: nudeHit ? 1 : vlmOk && typeof v.confidence === 'number' ? v.confidence : 1,
  };
  if (vlmOk && v.detail) rec.dc = 1;
  if (nudeHit) rec.d = `NudeNet: ${hitNames(nude).join(', ')}`.slice(0, 80);
  else if (vlmOk && v.description) rec.d = String(v.description).slice(0, 80);
  if (vlmOk && v.rejected && v.rejected.length) rec.x = v.rejected.join('+');
  return rec;
}

export async function analyzeFrame({ path, buf, cropBuf, t, engine }) {
  const useNude = engine === 'nudenet' && nudeNetAlive();
  const [v, nude] = await Promise.all([
    classifyWithDetail(buf, cropBuf, { t }),
    useNude ? detectNudity(path) : Promise.resolve(null),
  ]);
  const verifyOff = !config.verifyFlags || verifierStatus().open || Boolean(v && v.unverified);
  return combine({ t, v, nude, useNude, verifyOff });
}