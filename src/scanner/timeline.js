const r1 = (n) => Math.round(n * 10) / 10;

export function isFlagged(f, cfg) {
  if (f.f) return Boolean(cfg.cutUnchecked);
  const c = cfg.categories || {};
  const hit = (c.nudity && f.n) || (c.sex && f.s) || (c.kissing && f.k) || (c.toilet && f.o);
  if (!hit) return false;
  const conf = typeof f.c === 'number' ? f.c : 1;
  return conf >= cfg.minConfidence;
}

export function mergeRanges(ranges, gap = 0) {
  const sorted = ranges
    .map((r) => ({ start: r.start, end: r.end }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start - last.end <= gap) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

export function buildRanges(results, cfg, duration) {
  const flags = results.map((f) => isFlagged(f, cfg));
  const needNeighbour = cfg.confirmFrames >= 2;
  const raw = [];
  results.forEach((f, i) => {
    if (!flags[i]) return;
    if (needNeighbour && !(flags[i - 1] || flags[i + 1])) return;
    raw.push({ start: f.t, end: f.t + cfg.sampleEverySec });
  });
  const joined = mergeRanges(raw, cfg.mergeGapSec);
  const padded = joined.map((r) => ({
    start: Math.max(0, r.start - cfg.padBeforeSec),
    end: Math.min(duration, r.end + cfg.padAfterSec),
  }));
  // Padding can shrink the hole between two scenes below mergeGapSec. Playing that
  // hole shows a piece of the scene and forces another seek right after the skip,
  // so merge again after padding.
  return mergeRanges(padded, cfg.mergeGapSec).map((r) => ({ start: r1(r.start), end: r1(r.end) }));
}