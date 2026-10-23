import { cache } from '../src/store/cache.js';
import { startSession } from '../src/player/manager.js';
import { stopNudeNet } from '../src/scanner/nudenet.js';

const source = process.argv[2];
if (!source) {
  console.log('Usage: node tools/play.mjs "<video link or file path>" ["title"]');
  process.exit(1);
}
await cache.init();
let session;
try {
  session = await startSession(cache, { source, title: process.argv[3] || '' });
} catch (e) {
  console.log('Could not start:', e.message);
  stopNudeNet();
  process.exit(1);
}
console.log(`Nudity detection: ${session.engine.engine}${session.engine.note ? ' - ' + session.engine.note : ''}`);
const timer = setInterval(() => {
  const s = session.status();
  console.log(`${s.status} | position ${Math.round(s.position)}s | scanned ahead ${s.scannedAhead}s | cuts ${s.ranges.length} | skipped ${s.skips}x | unchecked ${s.unchecked}s`);
}, 10000);
session.on('skip', (r) => console.log(`skipped ${Math.round(r.start)}s -> ${Math.round(r.end)}s`));
session.once('closed', () => {
  clearInterval(timer);
  stopNudeNet();
  process.exit(0);
});
process.on('SIGINT', () => session.stop('stopped'));