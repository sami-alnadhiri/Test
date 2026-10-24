import { config } from '../config.js';
import { MpvPlayer } from './mpv.js';
import { PlaySession } from './session.js';
import { stopNudeNet } from '../scanner/nudenet.js';
import { pauseScanning, resumeScanning } from '../scanner/jobs.js';

let current = null;

export const currentSession = () => (current && !current.closed ? current : null);

export async function startSession(cache, { source, title = '' }, { makePlayer } = {}) {
  if (current) {
    await current.stop('replaced by a new video');
    current = null;
  }
  pauseScanning();
  const player = makePlayer ? makePlayer() : new MpvPlayer({ mpvPath: config.mpvPath });
  const s = new PlaySession({ cache, source, title, player });
  current = s;
  s.once('closed', () => {
    if (current === s) current = null;
    resumeScanning();
  });
  try {
    await s.start();
  } catch (e) {
    await s.stop('could not start');
    if (current === s) current = null;
    resumeScanning();
    throw e;
  }
  return s;
}

export function stopSession(reason = 'stopped by you') {
  if (current) return current.stop(reason);
  resumeScanning();
  return Promise.resolve();
}

export function shutdownPlayers() {
  stopSession('the server stopped');
  stopNudeNet();
}