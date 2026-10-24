import { config } from '../config.js';
import { hashUrl } from '../store/cache.js';
import { fetchUpstreamStreams } from './upstream.js';
import { registerSubtitles } from './subtitles.js';
import { registerPlay } from './play.js';
import { prefetchNext, autoPrepare, pickStream, jobForTitle } from './prepare.js';

export { fetchUpstreamStreams, upstreamBase } from './upstream.js';

const known = new Map();
function remember(hash, info) {
  if (known.size >= 500) known.delete(known.keys().next().value);
  known.set(hash, info);
}

export function stateLabel(job) {
  if (!job) return 'Not scanned - starts when you press play';
  switch (job.state) {
    case 'ready':
      return 'Ready';
    case 'scanning': {
      const eta = job.etaSec > 0 ? ` (~${Math.max(1, Math.round(job.etaSec / 60))} min left)` : '';
      return `Scanning ${Math.round(job.progress || 0)}%${eta}`;
    }
    case 'packaging':
      return 'Preparing';
    case 'failed':
      return 'Failed';
    default:
      return 'Queued';
  }
}

const clean = (v, max = 80) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);

export async function wrapStreams(upstream, { cache, base, id, bestUrl = null }) {
  const usable = (upstream || []).filter((s) => s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url));
  const ordered = bestUrl
    ? [...usable.filter((s) => s.url === bestUrl), ...usable.filter((s) => s.url !== bestUrl)]
    : usable;
  const out = [];
  const seen = new Set();
  for (const s of ordered) {
    if (out.length >= 15) break;
    if (seen.has(s.url)) continue;
    seen.add(s.url);
    const hash = hashUrl(s.url);
    const orig = clean(s.name, 40) || 'Stream';
    const detail = clean(s.title || s.description);
    remember(hash, { title: detail || orig, sourceUrl: s.url, titleId: id });
    out.push({
      name: s.url === bestUrl ? 'SceneGuard \u2605' : 'SceneGuard',
      title: `SceneGuard | ${orig}${detail ? ' | ' + detail : ''} | ${stateLabel(cache.getJob(hash))}`,
      url: `${base}/play/${hash}/index.m3u8`,
    });
  }
  return out;
}

export function registerStreams(app, cache, { onNewJob, onPrepare } = {}) {
  app.get('/stream/:type/:id', async (req, res) => {
    try {
      if (req.get('x-sceneguard')) return res.json({ streams: [] });
      const type = req.params.type;
      const id = String(req.params.id).replace(/\.json$/i, '');
      const lists = await Promise.all(
        config.upstreamAddons.map((u) => fetchUpstreamStreams(u, type, id)),
      );
      const all = lists.flat();
      const existing = jobForTitle(cache, id);
      const best = existing
        ? all.find((s) => s && typeof s.url === 'string' && hashUrl(s.url) === existing.hash) || null
        : pickStream(all, config.maxPrepareGB, id);
      autoPrepare(cache, all, id, onPrepare);
      const base = `${req.protocol}://${req.get('host')}`;
      res.json({ streams: await wrapStreams(all, { cache, base, id, bestUrl: best ? best.url : null }) });
      if (config.prefetchNext) prefetchNext(cache, type, id, onPrepare);
    } catch (err) {
      console.error('[streams] handler error:', err);
      if (!res.headersSent) res.json({ streams: [] });
    }
  });

  registerSubtitles(app, cache);
  registerPlay(app, cache, { onNewJob, known, stateLabel });
}