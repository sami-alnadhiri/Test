const TIME = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;

function toSec(m) {
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

export function parseSubs(text) {
  const norm = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const cues = [];
  for (const block of norm.split(/\n{2,}/)) {
    const lines = block.split('\n');
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx < 0) continue;
    const [a, b] = lines[idx].split('-->');
    const m1 = a.match(TIME);
    const m2 = (b || '').match(TIME);
    if (!m1 || !m2) continue;
    const body = lines.slice(idx + 1).join('\n').trim();
    if (!body) continue;
    cues.push({ start: toSec(m1), end: toSec(m2), text: body });
  }
  return cues;
}

export function mapTime(t, cuts) {
  let removed = 0;
  for (const c of cuts) {
    if (t <= c.start) break;
    removed += Math.min(t, c.end) - c.start;
  }
  return t - removed;
}

export function shiftCues(cues, cuts) {
  const out = [];
  for (const c of cues) {
    if (cuts.some((r) => c.start >= r.start && c.end <= r.end)) continue;
    const s = mapTime(c.start, cuts);
    const e = mapTime(c.end, cuts);
    if (e - s < 0.05) continue;
    out.push({ start: s, end: e, text: c.text });
  }
  return out;
}

function fmt(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}.${p(ms % 1000, 3)}`;
}

export function toVtt(cues) {
  return 'WEBVTT\n\n' + cues.map((c) => `${fmt(c.start)} --> ${fmt(c.end)}\n${c.text}\n`).join('\n');
}