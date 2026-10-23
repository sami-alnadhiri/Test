import fs from 'node:fs';
import { config } from '../src/config.js';
import { checkModel, classifyFrame } from '../src/scanner/vision.js';

const file = process.argv[2];
if (!file) {
  console.log('Usage: node tools/speed-test.mjs "C:\\path\\to\\any-frame.jpg"');
  process.exit(1);
}
const chk = await checkModel();
if (!chk.ok) {
  console.log('PROBLEM:', chk.message);
  process.exit(1);
}
const img = fs.readFileSync(file);
console.log('Warming up the AI model...');
await classifyFrame(img);
const N = 8;
let best = { p: 1, fps: 0 };
for (const p of [1, 2, 3]) {
  const t0 = Date.now();
  for (let i = 0; i < N; i += p) {
    await Promise.all(Array.from({ length: Math.min(p, N - i) }, () => classifyFrame(img)));
  }
  const fps = N / ((Date.now() - t0) / 1000);
  console.log(`  ${p} at a time: ${fps.toFixed(2)} frames per second`);
  if (fps > best.fps * 1.1) best = { p, fps };
}
const x = config.sampleEverySec;
console.log('');
console.log(`Best setting: AI requests at once = ${best.p}`);
console.log(`With one frame every ${x} s, scanning runs about ${(best.fps * x).toFixed(1)} times faster than playback.`);
console.log('If "2 at a time" or "3 at a time" is not clearly faster, Ollama is handling one request at a time.');
console.log('To allow more, run: setx OLLAMA_NUM_PARALLEL 2   then quit Ollama from the tray and start it again.');