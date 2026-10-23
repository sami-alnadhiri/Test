export function upstreamBase(manifestUrl) {
  return String(manifestUrl).replace(/\/manifest\.json(\?.*)?$/i, '').replace(/\/+$/, '');
}

function safeHost(u) {
  try {
    return new URL(u).host;
  } catch {
    return 'unknown';
  }
}

export async function fetchUpstreamStreams(manifestUrl, type, id, timeoutMs = 10000) {
  const base = upstreamBase(manifestUrl);
  const url = `${base}/stream/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'x-sceneguard': '1' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    return Array.isArray(data.streams) ? data.streams : [];
  } catch (err) {
    console.warn(`[streams] upstream ${safeHost(base)} failed: ${err.message}`);
    return [];
  } finally {
    clearTimeout(timer);
  }
}