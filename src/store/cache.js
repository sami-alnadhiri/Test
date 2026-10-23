import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export function hashUrl(url) {
  return crypto.createHash('sha1').update(String(url)).digest('hex').slice(0, 16);
}

export const isValidHash = (h) => typeof h === 'string' && /^[a-f0-9]{16}$/.test(h);

export class Cache {
  constructor(baseDir = path.resolve(process.cwd(), 'data')) {
    this.baseDir = baseDir;
    this.jobs = new Map();
  }

  dir(hash) {
    return path.join(this.baseDir, hash);
  }

  async init() {
    await fs.mkdir(this.baseDir, { recursive: true });
    let entries = [];
    try {
      entries = await fs.readdir(this.baseDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const e of entries) {
      if (!e.isDirectory() || !isValidHash(e.name)) continue;
      try {
        const job = JSON.parse(await fs.readFile(path.join(this.baseDir, e.name, 'job.json'), 'utf8'));
        if (job && job.hash === e.name) {
          if (job.state === 'scanning' || job.state === 'packaging') job.state = 'queued';
          this.jobs.set(job.hash, job);
        }
      } catch {
        /* ignore folders without a valid job.json */
      }
    }
    return this;
  }

  async save(job) {
    await fs.mkdir(this.dir(job.hash), { recursive: true });
    await fs.writeFile(path.join(this.dir(job.hash), 'job.json'), JSON.stringify(job, null, 2));
  }

  getJob(hash) {
    return this.jobs.get(hash) || null;
  }

  async createJob(hash, info = {}) {
    if (!isValidHash(hash)) throw new Error('invalid job hash');
    const existing = this.jobs.get(hash);
    if (existing) return existing;
    const now = Date.now();
    const job = {
      hash,
      title: info.title || '',
      sourceUrl: info.sourceUrl || '',
      titleId: info.titleId || '',
      state: 'queued',
      progress: 0,
      ranges: [],
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(hash, job);
    await this.save(job);
    return job;
  }

  async updateJob(hash, patch = {}) {
    const job = this.jobs.get(hash);
    if (!job) return null;
    Object.assign(job, patch, { hash, updatedAt: Date.now() });
    await this.save(job);
    return job;
  }

  listJobs() {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  async deleteJob(hash) {
    if (!isValidHash(hash)) return false;
    const had = this.jobs.delete(hash);
    await fs.rm(this.dir(hash), { recursive: true, force: true });
    return had;
  }
}

export const cache = new Cache();