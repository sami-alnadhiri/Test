import { EventEmitter } from 'node:events';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export function pipePath(name) {
  return process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
}

export function findMpv(custom) {
  const file = (p) => (p && fs.existsSync(p) ? p : null);
  const direct = file(custom) || file(process.env.MPV_PATH);
  if (direct) return direct;
  try {
    const w = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['mpv'], { encoding: 'utf8' });
    if (w.status === 0 && w.stdout) {
      const first = w.stdout.split(/\r?\n/)[0].trim();
      if (first) return first;
    }
  } catch {
    /* fall through to the usual folders */
  }
  const candidates = [
    'C:\\MPV Player\\mpv.exe',
    'C:\\mpv\\mpv.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'mpv', 'mpv.exe'),
    'C:\\Program Files\\mpv\\mpv.exe',
    'C:\\Program Files (x86)\\mpv\\mpv.exe',
    '/usr/bin/mpv',
    '/usr/local/bin/mpv',
    '/opt/homebrew/bin/mpv',
  ];
  return candidates.find((c) => c && fs.existsSync(c)) || null;
}

export class MpvPlayer extends EventEmitter {
  constructor({ mpvPath = '', pipe, connectOnly = false } = {}) {
    super();
    this.mpvPath = mpvPath;
    this.pipe = pipe || pipePath(`sceneguard-${process.pid}-${Date.now()}`);
    this.connectOnly = connectOnly;
    this.child = null;
    this.sock = null;
    this.closed = false;
    this.buf = '';
  }

  async start(source, { startPaused = true, title = '' } = {}) {
    if (!this.connectOnly) {
      if (!source || String(source).startsWith('-')) throw new Error('Bad video address');
      const exe = findMpv(this.mpvPath);
      if (!exe) throw new Error('mpv was not found. Install it, or set "mpvPath" in config.json.');
      const args = [
        '--force-window=yes', '--keep-open=yes', '--hwdec=auto-safe',
        `--pause=${startPaused ? 'yes' : 'no'}`, `--input-ipc-server=${this.pipe}`,
      ];
      if (title) args.push(`--force-media-title=${title}`);
      args.push(String(source));
      this.child = spawn(exe, args, { stdio: 'ignore' });
      this.child.on('error', (e) => this._end(`Could not start mpv: ${e.message}`));
      this.child.on('exit', () => this._end());
    }
    const sock = await this._connect();
    if (!sock) {
      this.close();
      throw new Error('Could not talk to mpv.');
    }
    this.sock = sock;
    sock.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        if (!line.trim()) continue;
        try { this._onMsg(JSON.parse(line)); } catch { /* not a message we need */ }
      }
    });
    sock.on('close', () => this._end());
    sock.on('error', () => {});
    this._send(['observe_property', 1, 'time-pos']);
    this._send(['observe_property', 2, 'duration']);
    this._send(['observe_property', 3, 'pause']);
  }

  async _connect() {
    for (let i = 0; i < 80; i++) {
      if (this.closed) return null;
      const sock = await new Promise((resolve) => {
        const s = net.connect(this.pipe);
        s.once('connect', () => resolve(s));
        s.once('error', () => { s.destroy(); resolve(null); });
      });
      if (sock) return sock;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  }

  _onMsg(m) {
    if (m.event !== 'property-change') return;
    if (m.name === 'time-pos' && typeof m.data === 'number') this.emit('time', m.data);
    else if (m.name === 'duration' && typeof m.data === 'number') this.emit('duration', m.data);
    else if (m.name === 'pause' && typeof m.data === 'boolean') this.emit('pause', m.data);
  }

  _send(command) {
    if (!this.sock || this.sock.destroyed) return false;
    try {
      this.sock.write(JSON.stringify({ command }) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  seek(t) { return this._send(['seek', Math.max(0, t), 'absolute+exact']); }
  setPause(p) { return this._send(['set_property', 'pause', Boolean(p)]); }
  showText(msg, ms = 2000) { return this._send(['show-text', String(msg), ms]); }

  _end(message) {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', message);
  }

  close() {
    this._send(['quit']);
    this._end();
    const timer = setTimeout(() => {
      try { if (this.child && !this.child.killed) this.child.kill(); } catch { /* gone */ }
      try { if (this.sock) this.sock.destroy(); } catch { /* gone */ }
    }, 500);
    if (timer.unref) timer.unref();
  }
}