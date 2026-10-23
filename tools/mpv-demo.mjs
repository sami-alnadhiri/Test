import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';

const PIPE = '\\\\.\\pipe\\sceneguard-demo';
const args = process.argv.slice(2);
const usage = () => {
  console.log('Usage:');
  console.log('  node tools/mpv-demo.mjs --job <id>                  play a scanned title and skip its cuts');
  console.log('  node tools/mpv-demo.mjs "<url or file>" 0:10-0:45   play any video and skip these times');
  process.exit(1);
};
const toSec = (s) => String(s).split(':').map(Number).reduce((a, b) => a * 60 + b, 0);
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

let source = null;
let ranges = [];
if (args[0] === '--job') {
  if (!args[1]) usage();
  try {
    const job = JSON.parse(fs.readFileSync(path.join('data', args[1], 'job.json'), 'utf8'));
    source = job.sourceUrl;
    ranges = job.ranges || [];
  } catch {
    console.log('Could not read data/' + args[1] + '/job.json');
    process.exit(1);
  }
  args.splice(0, 2);
} else {
  source = args.shift();
}
if (!source || source.startsWith('-')) usage();
const manual = [];
for (const a of args) {
  const [x, y] = a.split('-');
  const start = toSec(x);
  const end = toSec(y);
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) manual.push({ start, end });
}
if (manual.length) ranges = manual;

function findMpv() {
  if (process.env.MPV_PATH && fs.existsSync(process.env.MPV_PATH)) return process.env.MPV_PATH;
  const w = spawnSync('where', ['mpv'], { encoding: 'utf8' });
  if (w.status === 0 && w.stdout) {
    const first = w.stdout.split(/\r?\n/)[0].trim();
    if (first) return first;
  }
  const cands = [
    'C:\\mpv\\mpv.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'mpv', 'mpv.exe'),
    'C:\\Program Files\\mpv\\mpv.exe',
    'C:\\Program Files (x86)\\mpv\\mpv.exe',
  ];
  return cands.find((c) => c && fs.existsSync(c)) || null;
}

const mpv = findMpv();
if (!mpv) {
  console.log('mpv was not found. Download it from https://mpv.io/installation/, unzip it to C:\\mpv, and run this again.');
  process.exit(1);
}
console.log('Using', mpv);
console.log('Will skip:', ranges.length ? ranges.map((r) => `${fmt(r.start)}-${fmt(r.end)}`).join(', ') : 'nothing');

const child = spawn(mpv, [
  '--force-window=yes', '--keep-open=yes', '--hwdec=auto-safe', `--input-ipc-server=${PIPE}`, source,
], { stdio: 'ignore', windowsHide: false });
child.on('exit', () => {
  console.log('Player closed.');
  process.exit(0);
});

async function connect() {
  for (let i = 0; i < 60; i++) {
    const sock = await new Promise((resolve) => {
      const s = net.connect(PIPE);
      s.once('connect', () => resolve(s));
      s.once('error', () => { s.destroy(); resolve(null); });
    });
    if (sock) return sock;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

const sock = await connect();
if (!sock) {
  console.log('Could not talk to mpv.');
  child.kill();
  process.exit(1);
}
const send = (command) => sock.write(JSON.stringify({ command }) + '\n');
let lastSkip = 0;
let skipped = 0;

function onMsg(m) {
  if (m.event !== 'property-change' || m.name !== 'time-pos' || typeof m.data !== 'number') return;
  const t = m.data;
  const r = ranges.find((x) => t >= x.start && t < x.end - 0.3);
  if (r && Date.now() - lastSkip > 800) {
    lastSkip = Date.now();
    skipped += 1;
    send(['seek', r.end, 'absolute+exact']);
    send(['show-text', `SceneGuard skipped ${fmt(r.end - r.start)}`, 2000]);
    console.log(`skipped ${fmt(r.start)} -> ${fmt(r.end)} (jump ${skipped})`);
  }
}

let buf = '';
sock.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    try { onMsg(JSON.parse(line)); } catch { /* not a message we need */ }
  }
});
sock.on('error', () => {});
send(['observe_property', 1, 'time-pos']);
console.log('Playing. Close the mpv window to stop.');