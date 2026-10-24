import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import { buildRanges } from '../src/scanner/timeline.js';

const dataDir = path.resolve(process.cwd(), 'data');
const hashes = fs.existsSync(dataDir)
  ? fs.readdirSync(dataDir).filter((h) => fs.existsSync(path.join(dataDir, h, 'scan.json')))
  : [];
const f = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
for (const h of hashes) {
  const scan = JSON.parse(fs.readFileSync(path.join(dataDir, h, 'scan.json'), 'utf8'));
  if (!Array.isArray(scan.results)) {
    console.log(h, 'skipped: old scan without results');
    continue;
  }
  const ranges = buildRanges(scan.results, config, scan.duration);
  fs.writeFileSync(path.join(dataDir, h, 'ranges.json'), JSON.stringify(ranges));
  const jobFile = path.join(dataDir, h, 'job.json');
  if (fs.existsSync(jobFile)) {
    const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
    job.ranges = ranges;
    fs.writeFileSync(jobFile, JSON.stringify(job, null, 2));
  }
  const metaFile = path.join(dataDir, h, 'meta.json');
  if (fs.existsSync(metaFile)) {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    meta.ranges = ranges;
    fs.writeFileSync(metaFile, JSON.stringify(meta));
  }
  console.log(h, ranges.length ? ranges.map((r) => `${f(r.start)}-${f(r.end)}`).join(', ') : 'no cuts');
}
if (!hashes.length) console.log('No scanned titles found.');
else console.log('Done. Restart the server to use the new cuts.');