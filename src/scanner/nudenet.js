import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.resolve(here, '..', '..', 'tools', 'nudenet_worker.py');

let worker = null;
let starting = null;

export function nudeNetAlive() {
  return Boolean(worker && !worker.dead);
}

function failAll(state, message) {
  state.dead = true;
  for (const p of state.pending.splice(0)) p({ error: message });
}

export function startNudeNet() {
  if (starting) return starting;
  starting = new Promise((resolve) => {
    let child;
    try {
      child = spawn(config.pythonPath || 'python', [WORKER, String(config.nudenetThreshold)], { windowsHide: true });
    } catch (e) {
      return resolve({ ok: false, message: e.message });
    }
    const state = { child, pending: [], dead: false };
    let settled = false;
    let timer = null;
    const settle = (r) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(r);
    };
    timer = setTimeout(() => {
      failAll(state, 'timeout');
      try { child.kill(); } catch { /* already gone */ }
      settle({ ok: false, message: 'NudeNet did not start within 90 seconds' });
    }, 90000);
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.ready) {
        worker = state;
        settle({ ok: true });
        return;
      }
      if (m.error && !settled) {
        state.dead = true;
        settle({ ok: false, message: m.error });
        return;
      }
      const p = state.pending.shift();
      if (p) p(m);
    });
    child.stderr.on('data', () => {});
    child.on('error', (e) => {
      failAll(state, e.message);
      settle({ ok: false, message: e.code === 'ENOENT' ? 'Python was not found' : e.message });
    });
    child.on('exit', () => {
      failAll(state, 'NudeNet stopped');
      settle({ ok: false, message: 'NudeNet stopped while starting (is it installed? run: python -m pip install nudenet)' });
    });
  });
  starting.then((r) => { if (!r.ok) starting = null; });
  return starting;
}

export function detectNudity(imagePath) {
  const w = worker;
  if (!w || w.dead) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    let t = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (t) clearTimeout(t);
      resolve(v);
    };
    t = setTimeout(() => {
      failAll(w, 'timeout');
      try { w.child.kill(); } catch { /* already gone */ }
      finish(null);
    }, 20000);
    w.pending.push((m) => finish(m && !m.error ? m : null));
    try {
      w.child.stdin.write(imagePath + '\n');
    } catch {
      finish(null);
    }
  });
}

export function stopNudeNet() {
  if (worker) {
    worker.dead = true;
    try { worker.child.kill(); } catch { /* already gone */ }
  }
  worker = null;
  starting = null;
}

export async function nudityEngine() {
  const mode = config.nudityEngine;
  if (mode === 'vlm') return { engine: 'vlm', note: 'Using the AI model for nudity (NudeNet is switched off).' };
  const r = await startNudeNet();
  if (r.ok) return { engine: 'nudenet', note: '' };
  if (mode === 'nudenet') return { engine: 'none', error: r.message };
  return {
    engine: 'vlm',
    note: `NudeNet is not available (${r.message}). Using the AI model for nudity, which makes more false alarms.`,
  };
}