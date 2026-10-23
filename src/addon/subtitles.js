import { config } from '../config.js';
import { hashUrl, isValidHash } from '../store/cache.js';
import { cutsFor } from '../cleaner/hls.js';
import { parseSubs, shiftCues, toVtt } from '../cleaner/subs.js';

const subMap = new Map();
const MAX_BYTES = 3 * 1024 * 1024;

function remember(sid, url) {
  if (subMap.size >= 2000) subMap.delete(subMap.keys().next().value);
  subMap.set(sid, url);
}

async function fetchUpstreamSubtitles(manifestUrl, type, id) {
  const base = String(manifestUrl).replace(/\/manifest\.json(\?.*)?$/i, '').replace(/\/+$/, '');
  try {
    const r = await fetch(`${base}/subtitles/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`, {
      signal: AbortSignal.timeout(10000),
      headers: { 'x-sceneguard': '1' },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    return Array.isArray(data.subtitles) ? data.subtitles : [];
  } catch (err) {
    console.warn(`[subtitles] upstream failed: ${err.message}`);
    return [];
  }
}

export function registerSubtitles(app, cache) {
  const list = async (req, res) => {
    try {
      if (req.get('x-sceneguard')) return res.json({ subtitles: [] });
      const type = req.params.type;
      const id = String(req.params.id).replace(/\.json$/i, '');
      const job = cache
        .listJobs()
        .filter((j) => j.state === 'ready' && j.titleId === id)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (!job) return res.json({ subtitles: [] });
      const cuts = await cutsFor(cache, job.hash);
      if (!cuts.length) return res.json({ subtitles: [] });
      const lists = await Promise.all(config.upstreamAddons.map((u) => fetchUpstreamSubtitles(u, type, id)));
      const base = `${req.protocol}://${req.get('host')}`;
      const out = [];
      for (const s of lists.flat()) {
        if (out.length >= 40) break;
        if (!s || typeof s.url !== 'string' || !/^https?:\/\//i.test(s.url)) continue;
        const sid = hashUrl(s.url);
        remember(sid, s.url);
        out.push({
          id: `sg-${job.hash}-${sid}`,
          url: `${base}/sub/${job.hash}/${sid}.vtt`,
          lang: `${s.lang || 'und'} (SceneGuard)`,
        });
      }
      res.json({ subtitles: out });
    } catch (err) {
      console.warn('[subtitles] list error:', err.message);
      res.json({ subtitles: [] });
    }
  };
  app.get('/subtitles/:type/:id', list);
  app.get('/subtitles/:type/:id/:extra', list);

  app.get('/sub/:hash/:sid', async (req, res) => {
    try {
      const hash = req.params.hash;
      const sid = String(req.params.sid).replace(/\.vtt$/i, '');
      if (!isValidHash(hash) || !isValidHash(sid)) return res.status(400).send('Bad id');
      const url = subMap.get(sid);
      const job = cache.getJob(hash);
      if (!url || !job || job.state !== 'ready') return res.status(404).send('Not found');
      const cuts = await cutsFor(cache, hash);
      const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) return res.status(502).send('Subtitle source failed');
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_BYTES) return res.status(413).send('Subtitle file too large');
      const vtt = toVtt(shiftCues(parseSubs(buf.toString('utf8')), cuts));
      res.type('text/vtt; charset=utf-8').send(vtt);
    } catch (err) {
      console.warn('[subtitles] file error:', err.message);
      res.status(500).send('Subtitle error');
    }
  });
}