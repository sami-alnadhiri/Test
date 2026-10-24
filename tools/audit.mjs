import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import { buildRanges } from '../src/scanner/timeline.js';

const dataDir = path.resolve(process.cwd(), 'data');
const f = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};
const NAMES = { n: 'nudity', s: 'sex', k: 'kissing', o: 'toilet' };
const kindsOf = (r) => Object.keys(NAMES).filter((k) => r[k]).map((k) => NAMES[k]);

const hashes = fs.existsSync(dataDir) ? fs.readdirSync(dataDir) : [];
let shown = 0;
for (const h of hashes) {
  const scan = readJson(path.join(dataDir, h, 'scan.json'));
  if (!scan || !Array.isArray(scan.results) || !scan.duration) continue;
  const job = readJson(path.join(dataDir, h, 'job.json')) || {};
  shown++;
  const res = scan.results;
  const flagged = res.filter((r) => !r.f && kindsOf(r).length);
  const failed = res.filter((r) => r.f).length;
  const rejected = res.filter((r) => r.x).length;
  const ranges = buildRanges(res, config, scan.duration);
  const cutSec = ranges.reduce((a, r) => a + (r.end - r.start), 0);
  const pct = (100 * cutSec) / scan.duration;
  console.log('');
  console.log(`=== ${job.title || h}  [${h}]`);
  console.log(`length ${f(scan.duration)} | ${res.length} frames checked | ${flagged.length} flagged | ${rejected} flagged but rejected by the second check | ${failed} could not be checked`);
  console.log(`cuts: ${ranges.length} | removed ${f(cutSec)} (${pct.toFixed(1)}% of the video)`);
  if (pct > 8) console.log('WARNING: more than 8% removed. That is probably too much for normal TV or film.');
  if (failed > res.length * 0.05) console.log('WARNING: many frames could not be checked. Look at the server window for errors.');
  for (const r of ranges.slice(0, 25)) {
    const inside = flagged.filter((x) => x.t >= r.start - 0.01 && x.t <= r.end + 0.01);
    const why = inside.slice(0, 3).map((x) => `${f(x.t)} ${kindsOf(x).join('+')}${x.d ? ' "' + x.d + '"' : ''}`).join('; ');
    console.log(`  ${f(r.start)}-${f(r.end)}  ${why || '(no flagged frame inside)'}`);
  }
  if (ranges.length > 25) console.log(`  ... and ${ranges.length - 25} more`);
  const dir = path.join(dataDir, h, 'flags');
  if (fs.existsSync(dir)) console.log(`pictures of the flagged frames: ${dir}`);
}
if (!shown) console.log('No scanned titles found yet.');