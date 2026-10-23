import os from 'node:os';
import { config } from './config.js';
import { cache } from './store/cache.js';
import { createApp } from './app.js';
import { enqueue } from './scanner/jobs.js';
import { killAllPackaging } from './cleaner/hls.js';
import { shutdownPlayers } from './player/manager.js';

await cache.init();
const app = createApp({
  cache,
  onNewJob: (job) => enqueue(cache, job.hash, { live: true }),
  onPrepare: (job) => enqueue(cache, job.hash),
});

for (const j of cache.listJobs()) {
  if (j.state === 'queued') enqueue(cache, j.hash);
}

const server = app.listen(config.port, config.host, () => {
  console.log('SceneGuard is running.');
  console.log(`  Player page: http://localhost:${config.port}/player.html`);
  console.log(`  Dashboard:   http://localhost:${config.port}/`);
  console.log(`  Nuvio addon: http://localhost:${config.port}/manifest.json`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) {
        console.log(`  Phone / TV:  http://${i.address}:${config.port}/manifest.json`);
      }
    }
  }
});

server.on('error', (err) => {
  console.error(`Could not start the server: ${err.message}`);
  process.exit(1);
});

function shutdown() {
  killAllPackaging();
  shutdownPlayers();
  server.close();
  setTimeout(() => process.exit(0), 800);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);