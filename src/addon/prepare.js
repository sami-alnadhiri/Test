import { config } from '../config.js';
import { hashUrl } from '../store/cache.js';
import { fetchUpstreamStreams } from './upstream.js';

export function parseSizeGB(text) {
  const m = /(\d+(?:[.,]\d+)?)\s*(TB|GB|MB)\b/i.exec(String(text || ''));
  if (!m) return null;
  const n = parseFloat(m[1].replace(',', '.'));
  const u = m[2].toUpperCase();
  return u === 'TB' ? n * 1024 : u === 'GB' ? n : n / 1024;
}

export function matchesEpisode(text, id) {
  const m = /^tt\d+:(\d+):(\d+)$/.exec(String(id || ''));
  if (!m) return true;
  const t = String(text || '');
  const marked = /s\d{1,2}[\s._-]*e\d{1,3}|\b\d{1,2}x\d{2,3}\b/i.test(t);
  if (!marked) return true;
  const S = Number(m[1]);
  const E = Number(m[2]);
  return new RegExp(`s0*${S}[\\s._-]*e0*${E}(?!\\d)|\\b0*${S}x0*${E}(?!\\d)`, 'i').test(t);
}

export function scoreStream(s, maxGB = config.maxPrepareGB) {
  if (!s || typeof s.url !== 'string' || !/^https?:\/\//i.test(s.url)) return -Infinity;
  const text = `${s.name || ''} ${s.title || ''} ${s.description || ''}`;
  let score = 0;
  if (/2160p|\b4k\b|\buhd\b/i.test(text)) score -= 100;
  if (/\bdv\b|dolby.?vision|\bhdr/i.test(text)) score -= 30;
  if (/remux/i.test(text)) score -= 40;
  if (/1080p/i.test(text)) score += 40;
  else if (/720p/i.test(text)) score += 25;
  else if (/480p/i.test(text)) score += 5;
  if (/x264|h\.?264|\bavc\b/i.test(text)) score += 15;
  if (/x265|hevc|h\.?265/i.test(text)) score -= 5;
  const gb = parseSizeGB(text);
  if (gb === null) score -= 15;
  else score -= gb > maxGB ? 200 : gb * 2;
  return score;
}

export function pickStream(streams, maxGB = config.maxPrepareGB, id = null) {
  let best = null;
  let bestScore = -Infinity;
  for (const s of streams || []) {
    if (id && s) {
      const text = `${s.name || ''} ${s.title || ''} ${s.description || ''}`;
      if (!matchesEpisode(text, id)) continue;
    }
    const sc = scoreStream(s, maxGB);
    if (sc > bestScore) {
      best = s;
      bestScore = sc;
    }
  }
  return bestScore > -150 ? best : null;
}

export function nextEpisodeId(id) {
  const m = /^(tt\d+):(\d+):(\d+)$/.exec(String(id || ''));
  return m ? `${m[1]}:${m[2]}:${Number(m[3]) + 1}` : null;
}

export function buildTitleId({ imdb, season, episode } = {}) {
  const m = /tt\d{5,10}/.exec(String(imdb || ''));
  if (!m) return null;
  const s = parseInt(season, 10);
  const e = parseInt(episode, 10);
  if (Number.isInteger(s) && s >= 0) {
    if (Number.isInteger(e) && e >= 0) return { type: 'series', id: `${m[0]}:${s}:${e}` };
    return { type: 'season', imdb: m[0], season: s };
  }
  return { type: 'movie', id: m[0] };
}

const clean = (v, max = 100) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);

export function jobForTitle(cache, id) {
  return cache.listJobs().find((j) => j.titleId === id && j.state !== 'failed') || null;
}

export async function prepareTitle(cache, { type, id }, onPrepare) {
  const existing = jobForTitle(cache, id);
  if (existing) return { hash: existing.hash, title: existing.title, state: existing.state, id };
  const lists = await Promise.all(config.upstreamAddons.map((u) => fetchUpstreamStreams(u, type, id, 20000)));
  const pick = pickStream(lists.flat(), config.maxPrepareGB, id);
  if (!pick) return null;
  const hash = hashUrl(pick.url);
  let job = cache.getJob(hash);
  if (!job) {
    job = await cache.createJob(hash, {
      title: clean(pick.title || pick.name), sourceUrl: pick.url, titleId: id,
    });
    if (onPrepare) onPrepare(job);
  }
  return { hash, title: job.title, state: job.state, id };
}

export function prepareSeason(cache, { imdb, season }, onPrepare, { maxEpisodes = 15 } = {}) {
  const state = { queued: 0, running: true };
  (async () => {
    let misses = 0;
    for (let e = 1; e <= maxEpisodes && misses < 2; e++) {
      try {
        const r = await prepareTitle(cache, { type: 'series', id: `${imdb}:${season}:${e}` }, onPrepare);
        if (r) {
          misses = 0;
          state.queued += 1;
        } else {
          misses += 1;
        }
      } catch (err) {
        console.warn('[season]', err.message);
        misses += 1;
      }
    }
    state.running = false;
  })();
  return state;
}

export function autoPrepare(cache, streams, id, onPrepare) {
  if (!config.autoPrepare || !onPrepare) return null;
  const existing = jobForTitle(cache, id);
  if (existing) return existing.hash;
  const pick = pickStream(streams, config.maxPrepareGB, id);
  if (!pick) return null;
  const hash = hashUrl(pick.url);
  if (cache.getJob(hash)) return hash;
  const busy = cache
    .listJobs()
    .filter((j) => j.state === 'queued' || j.state === 'scanning' || j.state === 'packaging').length;
  if (busy >= 3) return hash;
  cache
    .createJob(hash, { title: clean(pick.title || pick.name), sourceUrl: pick.url, titleId: id })
    .then((job) => onPrepare(job))
    .catch((e) => console.warn('[autoPrepare]', e.message));
  return hash;
}

const prefetched = new Map();

export function prefetchNext(cache, type, id, onPrepare) {
  const nid = nextEpisodeId(id);
  if (!nid || !onPrepare) return;
  const last = prefetched.get(nid);
  if (last && Date.now() - last < 6 * 3600 * 1000) return;
  if (prefetched.size > 200) prefetched.delete(prefetched.keys().next().value);
  prefetched.set(nid, Date.now());
  setImmediate(() => {
    prepareTitle(cache, { type, id: nid }, onPrepare).catch((e) => console.warn('[prefetch]', e.message));
  });
}