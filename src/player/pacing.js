import { coveredUntil, playDecision } from './skip.js';

const NOTICE_MS = 2000;

function armNotice(session) {
  if (session.noticeTimer) return;
  session.noticeTimer = setTimeout(() => {
    session.noticeTimer = null;
    if (!session.closed && session.holding) {
      session.player.showText('SceneGuard: buffering...', 60000);
    }
  }, NOTICE_MS);
  if (session.noticeTimer.unref) session.noticeTimer.unref();
}

export function clearNotice(session) {
  if (!session.noticeTimer) return;
  clearTimeout(session.noticeTimer);
  session.noticeTimer = null;
}

// Hold playback only when the scanned lead is too small, and resume only after a
// much larger lead. The gap stops a short scan hiccup from turning into repeated
// pause/play flicker.
export function updatePacing(session) {
  if (session.closed) return;
  const frontier = coveredUntil(session.intervals, session.pos);
  const ahead = frontier - session.pos;
  const done = frontier >= session.duration - 0.5;
  // The very first start uses a smaller target so the viewer does not wait for a
  // full buffer; later holds need the larger one.
  const resumeAhead = session.firstStart ? session.minAhead + 4 : session.resumeAhead;
  const d = playDecision({
    ahead, holding: session.holding, done, minAhead: session.minAhead, resumeAhead,
  });
  if (d === 'pause') {
    session.holding = true;
    session.player.setPause(true);
    armNotice(session);
  } else if (d === 'resume') {
    session.holding = false;
    session.firstStart = false;
    clearNotice(session);
    session.player.setPause(false);
    session.player.showText(' ', 100);
  } else if (session.holding && session.mpvPaused === false && ahead < session.minAhead && Date.now() - session.lastForce > 1000) {
    session.lastForce = Date.now();
    session.player.setPause(true);
  }
}
