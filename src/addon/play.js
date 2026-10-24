import path from 'node:path';
import { config } from '../config.js';
import { isValidHash } from '../store/cache.js';
import {
  buildCleanPlaylist, buildLivePlaylistFor, hlsDir, packagingInfo, liveSessionActive,
} from '../cleaner/hls.js';

const MIME = 'application/vnd.apple.mpegurl';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function registerPlay(app, cache, { onNewJob, known, stateLabel }) {
  app.get('/play/:hash/index.m3u8', async (req, res) => {
    const { hash } = req.params;
    let closed = false;
    res.on('close', () => { closed = true; });
    const text503 = (msg) => res.status(503).type('text/plain').send(msg);
    try {
      if (!isValidHash(hash)) return res.status(400).type('text/plain').send('Bad id');
      if (!cache.getJob(hash)) {
        const k = known.get(hash);
        if (!k) return res.status(404).type('text/plain').send('Unknown stream. Open the title in Nuvio again.');
        await cache.createJob(hash, k);
        for (const other of cache.listJobs()) {
          if (other.titleId === k.titleId && other.hash !== hash && other.state === 'queued') {
            await cache.deleteJob(other.hash);
          }
        }
      }
      const waitMs = Number(process.env.SCENEGUARD_PLAY_WAIT_MS || 120000);
      const deadline = Date.now() + (config.liveMode ? waitMs : Math.min(waitMs, 3000));
      for (;;) {
        const job = cache.getJob(hash);
        if (!job) return res.status(404).type('text/plain').send('Stream was deleted');
        if (job.state === 'ready') {
          res.set('Cache-Control', 'no-store');
          if (config.liveMode && liveSessionActive(hash)) {
            const live = await buildLivePlaylistFor(cache, hash);
            if (live) return res.type(MIME).send(live.text);
          }
          return res.type(MIME).send(await buildCleanPlaylist(cache, hash));
        }
        if (job.state === 'failed') {
          return text503(`SceneGuard failed: ${job.error || 'unknown error'}. Open the dashboard and press Rescan.`);
        }
        if (job.state === 'queued' && onNewJob) onNewJob(job);
        if (config.liveMode && (job.state === 'scanning' || job.state === 'packaging')) {
          const rec = packagingInfo(hash);
          if (rec && rec.state === 'failed') {
            return text503(`SceneGuard could not cut this video: ${rec.error || 'unknown error'}`);
          }
          const live = await buildLivePlaylistFor(cache, hash);
          if (live) {
            res.set('Cache-Control', 'no-store');
            return res.type(MIME).send(live.text);
          }
        }
        if (closed || Date.now() >= deadline) break;
        await sleep(700);
      }
      if (closed) return;
      res.set('Retry-After', '5');
      return text503(`SceneGuard: ${stateLabel(cache.getJob(hash))} - not ready yet. Watch the progress on the SceneGuard dashboard and play it again when it says ready.`);
    } catch (err) {
      console.error('[play] error:', err);
      if (!res.headersSent) res.status(500).type('text/plain').send('SceneGuard error');
    }
  });

  app.get('/play/:hash/:file', (req, res) => {
    const { hash, file } = req.params;
    if (!isValidHash(hash) || !/^seg_\d{5,6}\.ts$/.test(file)) return res.status(400).end();
    res.sendFile(
      path.join(hlsDir(cache, hash), file),
      {
        dotfiles: 'allow',
        // A rescan rebuilds seg_00000.ts with different content, so a cached copy would break playback.
        headers: { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store' },
      },
      (err) => {
        if (err && !res.headersSent) res.status(404).end();
      },
    );
  });
}