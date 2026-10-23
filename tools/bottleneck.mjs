import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';

const API = `http://localhost:${config.port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJobs = async () => (await fetch(`${API}/api/jobs`)).json();

let jobs;
try {
  jobs = await getJobs();
} catch {
  console.log('The server is not running. Start it with start.bat first.');
  process.exit(1);
}
const job = jobs.find((j) => j.state === 'scanning');
if (!job) {
  console.log('Nothing is being scanned right now. Start a scan first, then run this again.');
  process.exit(0);
}

function snap(hash) {
  const dir = path.join(process.cwd(), 'data', hash, 'hls');
  let bytes = 0;
  let secs = 0;
  try {
    for (const n of fs.readdirSync(dir)) if (n.endsWith('.ts')) bytes += fs.statSync(path.join(dir, n)).size;
  } catch { /* folder not created yet */ }
  try {
    for (const m of fs.readFileSync(path.join(dir, 'full.m3u8'), 'utf8').matchAll(/#EXTINF:([\d.]+)/g)) secs += parseFloat(m[1]);
  } catch { /* playlist not written yet */ }
  return { bytes, secs };
}
const mine = async () => (await getJobs()).find((j) => j.hash === job.hash) || job;
const f = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const a = snap(job.hash);
const sa = await mine();
const t0 = Date.now();
console.log(`Measuring "${job.title}" for 30 seconds ...`);
await sleep(30000);
const b = snap(job.hash);
const sb = await mine();
const dt = (Date.now() - t0) / 1000;

const mbps = (b.bytes - a.bytes) / 1048576 / dt;
const dlRate = (b.secs - a.secs) / dt;
const scanRate = ((sb.scannedUntil || 0) - (sa.scannedUntil || 0)) / dt;
const ahead = b.secs - (sb.scannedUntil || 0);
const dur = sb.duration || job.duration || 0;

console.log('');
console.log(`Download speed:        ${mbps.toFixed(1)} MB/s  (${dlRate.toFixed(1)} s of video per second)`);
console.log(`AI scanning speed:     ${scanRate.toFixed(1)} s of video per second`);
console.log(`Downloaded so far:     ${f(b.secs)} of ${f(dur)}    Scanned so far: ${f(sb.scannedUntil || 0)}`);
if (dlRate > 0.05 && dur) console.log(`Download alone would need ${f((dur - b.secs) / dlRate)} more.`);
if (scanRate > 0.05 && dur) console.log(`Scanning alone would need ${f((dur - (sb.scannedUntil || 0)) / scanRate)} more.`);
console.log('');
if (!(dlRate > 0.05) && ahead < 30) {
  console.log('RESULT: the download is slow or stalled. Check your internet speed and AllDebrid.');
} else if (ahead > 150) {
  console.log('RESULT: the AI is the slow part. The video is already downloaded further than it has been scanned.');
  console.log('Fix: in the dashboard set "Check a frame every" to 6 (about 1.5x faster), and try "AI requests at once" 2 or 3.');
} else {
  console.log('RESULT: the download is the slow part. The scanner keeps waiting for the video to arrive.');
  console.log('A faster AI would not help. A smaller (720p) stream would.');
}