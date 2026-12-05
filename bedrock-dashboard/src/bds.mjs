// ローカル BDS 管理: spawn/stdin コマンド/ログ捕捉/server.properties/JSON一覧/バックアップ。
// BDS の stdout/stderr をログバッファに蓄積し、購読者へ配信する。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const MAX_LOG = 2000;
export const CHAT_RE = /^<([^>]+)>\s?(.*)$/;

// 許可する安全なコマンドプリセット（自由入力は allowRawCommands 時のみ）
export const SAFE_COMMANDS = new Set([
  'list', 'save', 'stop', 'version', 'help', 'seed', 'difficulty',
  'say', 'me', 'tell', 'kick', 'op', 'deop', 'ban', 'ban-ip', 'pardon', 'pardon-ip',
  'gamemode', 'gamerule', 'time', 'weather', 'xp', 'effect', 'kill', 'tp', 'give',
  'title', 'tellraw', 'setblock', 'fill', 'summon', 'tp', 'transfer',
]);

export function isSafeCommand(cmd) {
  const c = String(cmd || '').trim();
  if (!c) return false;
  const head = c.split(/\s+/)[0].toLowerCase().replace(/^\//, '');
  return SAFE_COMMANDS.has(head);
}

export class BdsManager {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.backupsDir = path.join(dataDir, 'backups');
    this.proc = null;
    this.logs = [];            // {ts, level, text, kind}
    this.subs = new Set();
    this.players = new Map();  // name -> {ping?}
    this.status = 'stopped';
    this.startedAt = null;
    this.lastListOutput = '';
    this.onChange = null;      // status 変化通知
  }

  _push(level, text, kind = 'system') {
    const entry = { ts: Date.now(), level, text: String(text).replace(/\r$/, ''), kind };
    this.logs.push(entry);
    if (this.logs.length > MAX_LOG) this.logs.splice(0, this.logs.length - MAX_LOG);
    for (const fn of this.subs) { try { fn(entry); } catch (_) {} }
    // チャット行検出
    const cm = entry.text.match(CHAT_RE);
    if (cm) {
      const chat = { ts: entry.ts, kind: 'chat', player: cm[1], message: cm[2], level: 'info' };
      for (const fn of this.subs) { try { fn(chat); } catch (_) {} }
    }
    return entry;
  }

  subscribe(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
  logsSince(since = 0) { return this.logs.filter(l => l.ts > since); }

  exeCandidates(dir) {
    const names = process.platform === 'win32'
      ? ['bedrock_server.exe', 'bedrock_server']
      : ['bedrock_server'];
    return names.map(n => path.join(dir, n));
  }
  findExe(dir) {
    for (const p of this.exeCandidates(dir)) { try { if (fs.statSync(p).isFile()) return p; } catch (_) {} }
    return null;
  }

  worldDir(dir) { return path.join(dir, 'worlds'); }

  async start(dir) {
    if (this.proc) return { ok: false, error: 'already running' };
    const exe = this.findExe(dir);
    if (!exe) return { ok: false, error: 'bedrock_server not found' };
    this.status = 'starting';
    this._emitStatus();
    const proc = spawn(exe, [], { cwd: dir, windowsHide: true });
    this.proc = proc;
    this.startedAt = Date.now();
    proc.stdout.on('data', (d) => this._onData(d));
    proc.stderr.on('data', (d) => this._onData(d, 'error'));
    proc.on('exit', (code) => {
      this.proc = null;
      this.status = 'stopped';
      this.startedAt = null;
      this._push('info', `server exited code=${code}`, 'system');
      this._emitStatus();
    });
    proc.on('error', (e) => {
      this.proc = null; this.status = 'error';
      this._push('error', `spawn error: ${e.message}`, 'system');
      this._emitStatus();
    });
    this.status = 'running';
    this._push('info', 'server process started', 'system');
    this._emitStatus();
    return { ok: true };
  }

  _onData(d, level = 'info') {
    for (const line of String(d).split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      this._push(level, t);
      this._parseListLine(t);
    }
  }

  _parseListLine(line) {
    const m = line.match(/There are (\d+) of a max of (\d+) players online:\s*(.*)/i);
    if (!m) return;
    this.lastListOutput = line;
    const names = m[3].split(',').map(s => s.trim()).filter(Boolean);
    this.players = new Map(names.map(n => [n, {}]));
  }

  async stop(dir, force = false) {
    if (!this.proc) return { ok: false, error: 'not running' };
    try {
      this.proc.stdin.write('stop\n');
      this._push('info', 'stop command sent', 'system');
      this.status = 'stopping';
      this._emitStatus();
      // graceful 待ち → force kill
      setTimeout(() => {
        if (this.proc) { try { this.proc.kill(force ? 'SIGKILL' : 'SIGTERM'); } catch (_) {} }
      }, force ? 0 : 8000);
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  async command(dir, cmd) {
    const c = String(cmd || '').trim();
    if (!c) return { ok: false, error: 'empty' };
    if (!this.proc) return { ok: false, error: 'not running' };
    try {
      this.proc.stdin.write(c + '\n');
      this._push('info', `> ${c}`, 'system');
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  // アプリ終了時: 起動中の BDS を停止し、孤児プロセスを残さない
  async shutdown() {
    const proc = this.proc;
    if (!proc) return;
    try { proc.stdin.write('stop\n'); } catch (_) {}
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch (_) {}
        resolve();
      }, 5000);
      proc.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    this.proc = null;
    this.status = 'stopped';
    this.startedAt = null;
  }

  _emitStatus() { try { this.onChange?.(this.statusInfo()); } catch (_) {} }

  statusInfo(dir) {
    const exe = dir ? this.findExe(dir) : null;
    return {
      status: this.status,
      running: !!this.proc,
      pid: this.proc?.pid || null,
      exeExists: !!exe,
      exePath: exe,
      worldDir: dir ? this.worldDir(dir) : null,
      startedAt: this.startedAt,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt : null,
      players: [...this.players.keys()],
      playerCount: this.players.size,
    };
  }

  // ---------- server.properties ----------
  readProperties(dir) {
    const file = path.join(dir, 'server.properties');
    const out = {};
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return { ok: false, error: 'not found', props: out }; }
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#') || t.startsWith('!')) continue;
      const i = t.indexOf('=');
      if (i < 0) continue;
      out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
    }
    return { ok: true, props: out, raw };
  }

  writeProperties(dir, props) {
    const file = path.join(dir, 'server.properties');
    const cur = this.readProperties(dir);
    const merged = { ...(cur.props || {}), ...props };
    // キー/値の改行を除去（properties インジェクション防止）
    const clean = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
    const lines = Object.entries(merged)
      .filter(([k]) => clean(k) && !clean(k).startsWith('#') && !clean(k).startsWith('!'))
      .map(([k, v]) => `${clean(k)}=${clean(v)}`);
    try {
      fs.writeFileSync(file, lines.join('\n') + '\n');
    } catch (e) {
      return { ok: false, error: e.message };
    }
    return { ok: true };
  }

  // ---------- allowlist / ops / permissions ----------
  static JSON_FILES = ['allowlist.json', 'permissions.json', 'ops.json'];
  _jsonPath(dir, name) {
    if (!BdsManager.JSON_FILES.includes(name)) return null;
    return path.join(dir, name);
  }

  readJson(dir, name) {
    const file = this._jsonPath(dir, name);
    if (!file) return { ok: false, error: 'not allowed', name };
    try { return { ok: true, data: JSON.parse(fs.readFileSync(file, 'utf8')), name }; }
    catch (e) { return { ok: false, error: e.message, name }; }
  }

  writeJson(dir, name, data) {
    const file = this._jsonPath(dir, name);
    if (!file) return { ok: false, error: 'not allowed' };
    try {
      fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  // ---------- backups ----------
  listBackups() {
    try {
      return fs.readdirSync(this.backupsDir)
        .filter(n => n.endsWith('.zip'))
        .map(n => {
          const st = fs.statSync(path.join(this.backupsDir, n));
          return { name: n, size: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
    } catch { return []; }
  }

  async backup(dir, worldName) {
    const worlds = this.worldDir(dir);
    let candidates;
    if (worldName) {
      // worlds/ 配下のディレクトリ名のみ許可（パストラバーサル防止）
      if (!/^[\w.\-一-龯ぁ-んァ-ヶー]+$/.test(worldName) || worldName.includes('..')) {
        return { ok: false, error: 'bad world name' };
      }
      const target = path.join(worlds, worldName);
      candidates = fs.existsSync(target) ? [target] : [];
    } else {
      candidates = fs.existsSync(worlds) ? fs.readdirSync(worlds).map(n => path.join(worlds, n)) : [];
    }
    if (!candidates.length) return { ok: false, error: 'no world found' };
    fs.mkdirSync(this.backupsDir, { recursive: true });
    const results = [];
    const { execFile } = await import('node:child_process');
    for (const w of candidates) {
      const base = path.basename(w);
      const out = path.join(this.backupsDir, `${base}-${Date.now()}.zip`);
      await new Promise((resolve) => {
        // zip が無い環境でも tar 代替。Windows は PowerShell Compress-Archive。
        if (process.platform === 'win32') {
          execFile('powershell', ['-NoProfile', '-Command',
            `Compress-Archive -Path '${w.replace(/'/g, "''")}' -DestinationPath '${out.replace(/'/g, "''")}' -Force`],
            { timeout: 120000 }, (e) => resolve(e ? { ok: false, error: e.message } : { ok: true, name: path.basename(out) }));
        } else {
          execFile('zip', ['-qr', out, w], { timeout: 120000 }, (e) => resolve(e ? { ok: false, error: e.message } : { ok: true, name: path.basename(out) }));
        }
      }).then(r => { if (r.ok) results.push(r); });
    }
    this._push('info', `backup done: ${results.map(r => r.name).join(', ') || 'none'}`, 'system');
    return { ok: results.length > 0, backups: results };
  }

  async restore(dir, backupName) {
    // 安全のため worlds ディレクトリ外へのパスを拒否
    if (!/^[\w.\-一-龯ぁ-んァ-ヶー]+\.zip$/.test(backupName || '')) return { ok: false, error: 'bad name' };
    const src = path.join(this.backupsDir, backupName);
    if (!fs.existsSync(src)) return { ok: false, error: 'not found' };
    const worlds = this.worldDir(dir);
    fs.mkdirSync(worlds, { recursive: true });
    const { execFile } = await import('node:child_process');
    const dest = path.join(worlds, backupName.replace(/\.zip$/, ''));
    await new Promise((resolve) => {
      if (process.platform === 'win32') {
        execFile('powershell', ['-NoProfile', '-Command',
          `Expand-Archive -Path '${src.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`],
          { timeout: 120000 }, (e) => resolve(e ? { ok: false, error: e.message } : { ok: true }));
      } else {
        execFile('unzip', ['-oq', src, '-d', dest], { timeout: 120000 }, (e) => resolve(e ? { ok: false, error: e.message } : { ok: true }));
      }
    });
    this._push('info', `restore done: ${backupName}`, 'system');
    return { ok: true };
  }
}

export function worldNameFromDir(dir) {
  const worlds = path.join(dir, 'worlds');
  try {
    const list = fs.readdirSync(worlds).filter(n => fs.statSync(path.join(worlds, n)).isDirectory());
    return list[0] || null;
  } catch { return null; }
}
