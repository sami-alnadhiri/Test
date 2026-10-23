import path from 'node:path';
import { config } from '../src/config.js';
import { cache, hashUrl } from '../src/store/cache.js';
import { scanJob } from '../src/scanner/jobs.js';

const src = process.argv[2];
if (!src) {
  console.log('Usage: node tools/scan-file.mjs "C:\\path\\to\\clip.mp4"');
  process.exit(1);
}
await cache.init();
const hash = hashUrl(src);
await cache.createJob(hash, { sourceUrl: src, title: path.basename(src), titleId: 'local' });
console.log(`Scanning with ${config.model}, one frame every ${config.sampleEverySec}s ...`);
const timer = setInterval(() => {
  const j = cache.getJob(hash);
  if (j) console.log(`  ${j.state} ${Math.round(j.progress || 0)}%`);
}, 10000);
await scanJob(cache, hash);
clearInterval(timer);
const j = cache.getJob(hash);
console.log('State:', j.state, j.error || '');
const f = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
console.log('Cuts:', j.ranges.length ? j.ranges.map((r) => `${f(r.start)}-${f(r.end)}`).join(', ') : 'none');
console.log('');
console.log('Now run "npm start", then open this in VLC (Media > Open Network Stream):');
console.log(`  http://localhost:${config.port}/play/${hash}/index.m3u8`);