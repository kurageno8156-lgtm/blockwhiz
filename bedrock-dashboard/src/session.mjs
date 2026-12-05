// セッション管理。メモリ内セッション + 任意の永続化（tokenStore 経由で暗号化）。
// Cookie は HttpOnly / SameSite=Lax。CSRF は SameSite + Origin/Referer 検証で担保。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12h
const PENDING_TTL_MS = 10 * 60 * 1000;      // auth request 保留 10min

export class SessionStore {
  constructor({ tokenStore = null, persistFile = null, now = () => Date.now() } = {}) {
    this.sessions = new Map();   // sid -> {claims, tokens, createdAt, expiresAt}
    this.pending = new Map();    // state -> {nonce, verifier, challenge, redirectUri, createdAt}
    this.tokenStore = tokenStore;
    this.persistFile = persistFile;
    this.now = now;
    if (persistFile) this._load();
  }

  _load() {
    let hasLegacy = false;
    try {
      const raw = JSON.parse(fs.readFileSync(this.persistFile, 'utf8'));
      for (const [sid, s] of Object.entries(raw.sessions || {})) {
        if (!this.tokenStore) continue; // 永続化は tokenStore 必須
        try {
          const dec = JSON.parse(this.tokenStore.decrypt(JSON.parse(s.enc)));
          if (dec && typeof dec === 'object' && 'claims' in dec) {
            // 新形式: claims+tokens をまとめて暗号化
            this.sessions.set(sid, { ...s, claims: dec.claims ?? s.claims, tokens: dec.tokens || {}, enc: undefined });
          } else {
            // 旧形式: enc は tokens のみ、claims は平文フィールド（既存データを保持）
            this.sessions.set(sid, { ...s, tokens: dec, enc: undefined });
            hasLegacy = true;
          }
        } catch (_) { /* 復号失敗は破棄 */ }
      }
    } catch (_) { /* first run */ }
    // 旧形式が1件でもあれば、メモリ上の全セッションを新形式で原子的に書き戻す。
    // _save は tmp+rename のため、クラッシュしても旧ファイルは rename 完了まで無傷。
    // 書き込み失敗時は旧ファイルがそのまま残り、次回起動で再試行される。
    if (hasLegacy) this._save();
  }

  _save() {
    if (!this.persistFile || !this.tokenStore) return;
    try {
      const sessions = {};
      for (const [sid, s] of this.sessions) {
        // claims(PII) と tokens(bearer資格情報) をまとめて暗号化し、
        // ファイルには sid/期限などの非機密メタデータのみ残す
        sessions[sid] = {
          ...s, claims: undefined, tokens: undefined,
          enc: JSON.stringify(this.tokenStore.encrypt(JSON.stringify({ claims: s.claims, tokens: s.tokens || {} }))),
        };
      }
      fs.mkdirSync(path.dirname(this.persistFile), { recursive: true });
      const tmp = this.persistFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ sessions }), { mode: 0o600 });
      fs.renameSync(tmp, this.persistFile);
    } catch (_) { /* 永続化失敗は致命的でない */ }
  }

  beginAuth({ nonce, verifier, challenge, redirectUri, provider }) {
    const state = crypto.randomBytes(24).toString('base64url');
    this.pending.set(state, { nonce, verifier, challenge, redirectUri, provider, createdAt: this.now() });
    this._sweepPending();
    return state;
  }

  consumeAuth(state) {
    const p = this.pending.get(state);
    if (!p) return null;
    this.pending.delete(state);
    if (this.now() - p.createdAt > PENDING_TTL_MS) return null;
    return p;
  }

  createSession(claims, tokens) {
    const sid = crypto.randomBytes(32).toString('base64url');
    const s = {
      sid,
      claims: { sub: claims.sub, name: claims.name, email: claims.email, preferred_username: claims.preferred_username },
      tokens: tokens || {},
      createdAt: this.now(),
      expiresAt: this.now() + SESSION_TTL_MS,
    };
    this.sessions.set(sid, s);
    this._save();
    return sid;
  }

  get(sid) {
    const s = this.sessions.get(sid);
    if (!s) return null;
    if (this.now() > s.expiresAt) { this.sessions.delete(sid); this._save(); return null; }
    return s;
  }

  destroy(sid) {
    const existed = this.sessions.delete(sid);
    if (existed) this._save();
    return existed;
  }

  destroyAll() { this.sessions.clear(); this.pending.clear(); this._save(); }

  _sweepPending() {
    const cutoff = this.now() - PENDING_TTL_MS;
    for (const [k, v] of this.pending) if (v.createdAt < cutoff) this.pending.delete(k);
  }

  cookieName = 'bd_session';
  cookieFor(sid, secure) {
    const parts = [`${this.cookieName}=${sid}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }
  clearCookie() { return `${this.cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`; }
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// CSRF: 変更系リクエストは Sec-Fetch-Site / Origin / Referer を検査する。
// localhost サーバー + SameSite=Lax Cookie との二重防御。
export function checkCsrf(req, allowedOrigins) {
  const method = req.method || 'GET';
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return true;
  const origin = req.headers.origin || req.headers.referer || '';
  if (!origin) {
    // Origin なしの POST はブラウザ外（テスト等）。Electron の fetch は Origin を付ける。
    return true;
  }
  try {
    const host = new URL(origin).host;
    const allowed = allowedOrigins.some(a => a === host || a === origin);
    const sfs = req.headers['sec-fetch-site'];
    if (sfs === 'cross-site') return false;
    return allowed;
  } catch { return false; }
}
