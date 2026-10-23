import { classifyAndVerify } from './vision.js';
import { detectNudity, nudeNetAlive } from './nudenet.js';

const hitNames = (nude) => (nude && Array.isArray(nude.hits) ? nude.hits.map((h) => h[0]) : []);

export function combine({ t, v, nude, useNude }) {
  const vlmOk = Boolean(v) && !v.failed;
  const nudeHit = Boolean(useNude && nude && Array.isArray(nude.hits) && nude.hits.length);
  if (!vlmOk && !nudeHit) return { t, f: true };
  const rec = {
    t,
    n: nudeHit || (!useNude && vlmOk && Boolean(v.nudity)),
    s: vlmOk && Boolean(v.sex),
    k: vlmOk && Boolean(v.kissing),
    c: nudeHit ? 1 : vlmOk && typeof v.confidence === 'number' ? v.confidence : 1,
  };
  if (nudeHit) rec.d = `NudeNet: ${hitNames(nude).join(', ')}`.slice(0, 80);
  else if (vlmOk && v.description) rec.d = String(v.description).slice(0, 80);
  if (vlmOk && v.rejected && v.rejected.length) rec.x = v.rejected.join('+');
  return rec;
}

export async function analyzeFrame({ path, buf, t, engine }) {
  const useNude = engine === 'nudenet' && nudeNetAlive();
  const [v, nude] = await Promise.all([
    classifyAndVerify(buf, { t, skip: useNude ? ['nudity'] : [] }),
    useNude ? detectNudity(path) : Promise.resolve(null),
  ]);
  if (useNude && nude === null) return { t, f: true };
  return combine({ t, v, nude, useNude });
}