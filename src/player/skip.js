export function findSkip(ranges, t, tail = 0.3) {
  for (const r of ranges || []) {
    if (t >= r.start && t < r.end - tail) return r;
  }
  return null;
}

export function addInterval(intervals, start, end) {
  const base = intervals.map(([a, b]) => [a, b]);
  if (!(end > start)) return base;
  const all = [...base, [start, end]].sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const iv of all) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1] + 0.001) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}

export function coveredUntil(intervals, t) {
  for (const [a, b] of intervals) {
    if (t >= a - 0.001 && t < b) return b;
  }
  return t;
}

export function playDecision({ ahead, holding, done, minAhead, resumeAhead }) {
  if (done) return holding ? 'resume' : 'none';
  if (!holding && ahead < minAhead) return 'pause';
  if (holding && ahead >= resumeAhead) return 'resume';
  return 'none';
}