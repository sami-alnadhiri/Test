export const LIVE_MIN_SEGS = 3;

export function parsePlaylist(text) {
  const segs = [];
  let dur = null;
  let t = 0;
  for (const raw of String(text).replace(/\r/g, '').split('\n')) {
    const l = raw.trim();
    if (l.startsWith('#EXTINF:')) {
      dur = parseFloat(l.slice(8));
    } else if (l && !l.startsWith('#') && dur !== null && Number.isFinite(dur)) {
      segs.push({ uri: l, dur, start: t, end: t + dur });
      t += dur;
      dur = null;
    }
  }
  return segs;
}

export function markCuts(segs, ranges) {
  return segs.map((s) => ({ ...s, cut: (ranges || []).some((r) => s.start < r.end && s.end > r.start) }));
}

export function effectiveCuts(segs, ranges) {
  const out = [];
  for (const s of markCuts(segs, ranges)) {
    if (!s.cut) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last.end - s.start) < 0.001) last.end = s.end;
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

export function buildPlaylist(segs, ranges) {
  const marked = markCuts(segs, ranges);
  const kept = marked.filter((s) => !s.cut);
  if (!kept.length) throw new Error('every part of the video was flagged');
  const target = Math.ceil(Math.max(...kept.map((s) => s.dur)));
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${target}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
  ];
  let afterCut = false;
  let emitted = false;
  for (const s of marked) {
    if (s.cut) {
      afterCut = true;
      continue;
    }
    if (afterCut && emitted) lines.push('#EXT-X-DISCONTINUITY');
    afterCut = false;
    emitted = true;
    lines.push(`#EXTINF:${s.dur.toFixed(6)},`, s.uri);
  }
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n') + '\n';
}

export function liveSafeUntil(scannedUntil, cfg) {
  return scannedUntil - (cfg.mergeGapSec + cfg.padBeforeSec + 2 * cfg.sampleEverySec);
}

export function releaseKeptSec(elapsedSec, { first = 10, rate = 1.5 } = {}) {
  return first + Math.max(0, Number(elapsedSec) || 0) * rate;
}

export function buildLive(segs, ranges, { safeUntil = Infinity, ended = false, maxKept = Infinity } = {}) {
  const marked = markCuts(segs, ranges).filter((s) => s.end <= safeUntil);
  const target = Math.max(2, Math.ceil(Math.max(0, ...segs.map((s) => s.dur))));
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${target}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:EVENT',
    '#EXT-X-START:TIME-OFFSET=0,PRECISE=YES',
  ];
  let afterCut = false;
  let emitted = false;
  let keptDur = 0;
  let count = 0;
  let broke = false;
  for (const s of marked) {
    if (s.cut) {
      afterCut = true;
      continue;
    }
    if (keptDur >= maxKept && count >= LIVE_MIN_SEGS) {
      broke = true;
      break;
    }
    if (afterCut && emitted) lines.push('#EXT-X-DISCONTINUITY');
    afterCut = false;
    emitted = true;
    lines.push(`#EXTINF:${s.dur.toFixed(6)},`, s.uri);
    keptDur += s.dur;
    count += 1;
  }
  const complete = ended && !broke;
  if (complete) lines.push('#EXT-X-ENDLIST');
  return { text: lines.join('\n') + '\n', keptDur, complete };
}