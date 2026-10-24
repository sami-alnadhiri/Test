import fs from 'node:fs';
import path from 'node:path';

export const CONFIG_PATH = process.env.SCENEGUARD_CONFIG
  ? path.resolve(process.env.SCENEGUARD_CONFIG)
  : path.resolve(process.cwd(), 'config.json');

export const DEFAULTS = Object.freeze({
  port: 7000,
  host: '0.0.0.0',
  ollamaUrl: 'http://127.0.0.1:11434',
  model: 'qwen2.5vl:3b',
  verifyModel: 'gemma4:12b',
  upstreamAddons: [],
  sampleEverySec: 4,
  frameWidth: 384,
  categories: { nudity: true, sex: true, kissing: true, toilet: true },
  minConfidence: 0.5,
  padBeforeSec: 4,
  padAfterSec: 3,
  mergeGapSec: 9,
  keepTitles: 3,
  confirmFrames: 1,
  aiParallel: 4,
  liveMode: false,
  autoPrepare: true,
  verifyFlags: true,
  cutUnchecked: true,
  prefetchNext: true,
  maxPrepareGB: 6,
  mpvPath: '',
  pythonPath: 'python',
  nudityEngine: 'auto',
  nudenetThreshold: 0.35,
  aheadSec: 150,
});

const isBlank = (v) => v === undefined || v === null || v === '';
function num(v, def, min, max) {
  if (isBlank(v)) return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return def;
  return n;
}
const int = (v, def, min, max) => Math.round(num(v, def, min, max));
const str = (v, def) => (typeof v === 'string' && v.trim() ? v.trim() : def);
const bool = (v, def) => (typeof v === 'boolean' ? v : def);

export function sanitize(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const c = r.categories && typeof r.categories === 'object' ? r.categories : {};
  const d = DEFAULTS;
  return {
    port: int(r.port, d.port, 1, 65535),
    host: str(r.host, d.host),
    ollamaUrl: str(r.ollamaUrl, d.ollamaUrl).replace(/\/+$/, ''),
    model: str(r.model, d.model),
    verifyModel: str(r.verifyModel, d.verifyModel),
    upstreamAddons: Array.isArray(r.upstreamAddons)
      ? r.upstreamAddons
          .filter((u) => typeof u === 'string')
          .map((u) => u.trim())
          .filter((u) => /^https?:\/\//i.test(u))
      : [],
    sampleEverySec: num(r.sampleEverySec, d.sampleEverySec, 0.5, 60),
    frameWidth: int(r.frameWidth, d.frameWidth, 128, 1920),
    categories: {
      nudity: bool(c.nudity, true),
      sex: bool(c.sex, true),
      kissing: bool(c.kissing, true),
      toilet: bool(c.toilet, true),
    },
    minConfidence: num(r.minConfidence, d.minConfidence, 0, 1),
    padBeforeSec: num(r.padBeforeSec, d.padBeforeSec, 0, 60),
    padAfterSec: num(r.padAfterSec, d.padAfterSec, 0, 60),
    mergeGapSec: num(r.mergeGapSec, d.mergeGapSec, 0, 120),
    keepTitles: int(r.keepTitles, d.keepTitles, 1, 50),
    confirmFrames: int(r.confirmFrames, d.confirmFrames, 1, 2),
    aiParallel: int(r.aiParallel, d.aiParallel, 1, 4),
    liveMode: bool(r.liveMode, d.liveMode),
    autoPrepare: bool(r.autoPrepare, d.autoPrepare),
    verifyFlags: bool(r.verifyFlags, d.verifyFlags),
    cutUnchecked: bool(r.cutUnchecked, d.cutUnchecked),
    prefetchNext: bool(r.prefetchNext, d.prefetchNext),
    maxPrepareGB: num(r.maxPrepareGB, d.maxPrepareGB, 0.5, 100),
    mpvPath: typeof r.mpvPath === 'string' ? r.mpvPath.trim() : d.mpvPath,
    pythonPath: str(r.pythonPath, d.pythonPath),
    nudityEngine: ['auto', 'nudenet', 'vlm'].includes(r.nudityEngine) ? r.nudityEngine : d.nudityEngine,
    nudenetThreshold: num(r.nudenetThreshold, d.nudenetThreshold, 0.05, 0.95),
    aheadSec: num(r.aheadSec, d.aheadSec, 30, 1800),
  };
}

function readFile() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

function writeFile(cfg) {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  } catch (err) {
    console.warn('[config] could not save config.json:', err.message);
  }
}

export const config = sanitize(readFile());
if (!fs.existsSync(CONFIG_PATH)) writeFile(config);

export function saveConfig(partial = {}) {
  const p = partial && typeof partial === 'object' ? partial : {};
  const cats = p.categories && typeof p.categories === 'object' ? p.categories : {};
  const merged = { ...config, ...p, categories: { ...config.categories, ...cats } };
  Object.assign(config, sanitize(merged));
  writeFile(config);
  return config;
}