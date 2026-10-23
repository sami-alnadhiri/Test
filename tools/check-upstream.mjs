import { config } from '../src/config.js';
import { fetchUpstreamStreams } from '../src/addon/streams.js';

const id = process.argv[2] || 'tt0111161';
if (!config.upstreamAddons.length) {
  console.log('No normal addon is set yet. Open http://localhost:7000, paste its link, press Save settings, then run this again.');
  process.exit(0);
}
for (const u of config.upstreamAddons) {
  let host = 'addon';
  try { host = new URL(u).host; } catch {}
  const streams = await fetchUpstreamStreams(u, 'movie', id, 30000);
  const direct = streams.filter((s) => s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url));
  const torrents = streams.filter((s) => s && s.infoHash && !s.url);
  const special = direct.filter((s) => s.behaviorHints && (s.behaviorHints.proxyHeaders || s.behaviorHints.notWebReady));
  console.log(`${host}: ${streams.length} streams for ${id}: ${direct.length} direct links, ${torrents.length} torrents (cannot be used), ${special.length} direct links needing special headers`);
  for (const s of direct.slice(0, 3)) {
    console.log('   -', String(s.name || '').replace(/\s+/g, ' ').slice(0, 40), '|', String(s.title || s.description || '').replace(/\s+/g, ' ').slice(0, 60));
  }
}