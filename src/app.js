import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, saveConfig } from './config.js';
import { isValidHash } from './store/cache.js';
import { registerManifest } from './addon/manifest.js';
import { registerStreams } from './addon/streams.js';
import { fetchUpstreamStreams } from './addon/upstream.js';
import { buildTitleId, prepareTitle, prepareSeason, pickStream } from './addon/prepare.js';
import { resetScan, abortScan } from './scanner/jobs.js';
import { forgetPackaging } from './cleaner/hls.js';
import { startSession, currentSession, stopSession } from './player/manager.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, '..', 'public');

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const readJsonSync = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

const cleanTitle = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 100);

function sameOrigin(req) {
  const o = req.get('origin');
  if (!o) return true;
  try {
    return new URL(o).host === req.get('host');
  } catch {
    return false;
  }
}

// A browser cannot fake an IP literal Host header, so DNS rebinding cannot reach these routes.
function trustedHost(req) {
  const host = String(req.get('host') || '').trim().toLowerCase();
  if (!host) return false;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(host);
  const name = bracketed ? bracketed[1] : host.replace(/:\d+$/, '');
  return name === 'localhost' || net.isIP(name) !== 0;
}

function fromThisMachine(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function controlOnly(req, res, next) {
  if (sameOrigin(req) && trustedHost(req)) return next();
  return res.status(403).json({ error: 'This control only works from this PC or your own network.' });
}

function localOnly(req, res, next) {
  if (fromThisMachine(req) && sameOrigin(req) && trustedHost(req)) return next();
  return res.status(403).json({ error: 'This control only works from the PC that runs SceneGuard.' });
}

async function resolvePlay(cache, body) {
  const b = body || {};
  if (b.hash) {
    if (!isValidHash(b.hash)) throw httpError(400, 'Bad id');
    const dir = cache.dir(b.hash);
    const meta = readJsonSync(path.join(dir, 'meta.json')) || readJsonSync(path.join(dir, 'job.json'));
    if (!meta || !meta.sourceUrl) throw httpError(404, 'This title has no saved video address. Play it again from its link.');
    return { source: meta.sourceUrl, title: meta.title || '' };
  }
  const url = String(b.url || '').trim().replace(/^"(.*)"$/, '$1');
  if (url) {
    if (/^https?:\/\//i.test(url)) return { source: url, title: cleanTitle(b.title) || 'Video' };
    if (fs.existsSync(url) && fs.statSync(url).isFile()) return { source: url, title: path.basename(url) };
    throw httpError(400, 'That is not a web link or an existing file.');
  }
  const t = buildTitleId(b);
  if (!t || t.type === 'season') throw httpError(400, 'Enter an IMDb link or id, plus season and episode for a series.');
  if (!config.upstreamAddons.length) throw httpError(400, 'Add your normal addon link in the dashboard settings first.');
  const lists = await Promise.all(config.upstreamAddons.map((u) => fetchUpstreamStreams(u, t.type, t.id, 20000)));
  const pick = pickStream(lists.flat(), config.maxPrepareGB, t.id);
  if (!pick) throw httpError(404, 'No suitable stream found (1080p or lower, under the size limit).');
  return { source: pick.url, title: cleanTitle(pick.title || pick.name) };
}

export function createApp({ cache, onNewJob, onPrepare }) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '100kb' }));
  app.use('/api', controlOnly);

  registerManifest(app);
  registerStreams(app, cache, { onNewJob, onPrepare });

  app.get('/api/jobs', (req, res) => {
    res.json(cache.listJobs().map(({ sourceUrl, ...job }) => job));
  });

  app.delete('/api/jobs/:hash', async (req, res) => {
    try {
      const hash = req.params.hash;
      abortScan(hash);
      forgetPackaging(hash);
      const ok = await cache.deleteJob(hash);
      res.json({ deleted: ok });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/jobs/:hash/rescan', async (req, res) => {
    try {
      const job = cache.getJob(req.params.hash);
      if (!job) return res.status(404).json({ error: 'unknown title' });
      if (job.state === 'scanning') return res.status(409).json({ error: 'scan already running' });
      await resetScan(cache, job.hash);
      if (onNewJob) onNewJob(cache.getJob(job.hash));
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/prepare', async (req, res) => {
    try {
      const t = buildTitleId(req.body || {});
      if (!t) return res.status(400).json({ error: 'Enter an IMDb id such as tt0111161' });
      if (!config.upstreamAddons.length) {
        return res.status(400).json({ error: 'Add your normal addon link in Settings first' });
      }
      if (t.type === 'season') {
        prepareSeason(cache, t, onPrepare);
        return res.json({
          ok: true,
          message: `Preparing season ${t.season}, one episode after another (up to 15). Watch the list below.`,
        });
      }
      const r = await prepareTitle(cache, t, onPrepare);
      if (!r) {
        return res.status(404).json({
          error: `No suitable stream found (1080p or lower, under ${config.maxPrepareGB} GB). Pick one in Nuvio instead.`,
        });
      }
      res.json({ ok: true, ...r });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/play', localOnly, async (req, res) => {
    try {
      const { source, title } = await resolvePlay(cache, req.body);
      const s = await startSession(cache, { source, title });
      res.json({ ok: true, title: s.title });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  app.get('/api/session', localOnly, (req, res) => {
    const s = currentSession();
    res.json(s ? { active: true, ...s.status() } : { active: false });
  });

  app.post('/api/session/stop', localOnly, async (req, res) => {
    await stopSession();
    res.json({ ok: true });
  });

  app.get('/api/scans', localOnly, (req, res) => {
    const out = [];
    try {
      for (const name of fs.readdirSync(cache.baseDir)) {
        if (!isValidHash(name)) continue;
        const meta = readJsonSync(path.join(cache.baseDir, name, 'meta.json'));
        if (!meta || !meta.sourceUrl) continue;
        out.push({
          hash: name,
          title: meta.title || name,
          duration: meta.duration || 0,
          scannedSec: meta.scannedSec || 0,
          cuts: Array.isArray(meta.ranges) ? meta.ranges.length : 0,
          updatedAt: meta.updatedAt || 0,
        });
      }
    } catch {
      /* no data folder yet */
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    res.json(out.slice(0, 30));
  });

  app.get('/api/config', (req, res) => res.json(config));

  app.post('/api/config', (req, res) => {
    try {
      res.json(saveConfig(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/', (req, res) => res.sendFile(path.join(publicDir, 'dashboard.html')));
  app.use(express.static(publicDir));
  return app;
}