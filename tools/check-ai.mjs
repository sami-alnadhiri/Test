import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { config } from '../src/config.js';
import { checkModel, classifyFrame } from '../src/scanner/vision.js';

for (const c of ['ffmpeg', 'ffprobe']) {
  const r = spawnSync(c, ['-version']);
  console.log(r.error ? `PROBLEM: ${c} not found` : `OK: ${c} found`);
}
const chk = await checkModel();
console.log(chk.ok ? `OK: Ollama is running and "${config.model}" is installed.` : `PROBLEM: ${chk.message}`);
const file = process.argv[2];
if (chk.ok && file) {
  const t0 = Date.now();
  const r = await classifyFrame(fs.readFileSync(file));
  console.log('AI answer:', JSON.stringify(r), `(${Date.now() - t0} ms)`);
}