// OIDC: Authorization Code + PKCE, state/nonce, ID Token 検証 (JWKS, iss/aud/exp/nonce),
// Discovery 対応の汎用プロバイダー。公開クライアント前提（client_secret なし）。
// トークンやシークレットはログに出力しない。
import crypto from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, decodeJwt, decodeProtectedHeader } from 'jose';

const DISCOVERY_TIMEOUT_MS = 15000;
const TOKEN_TIMEOUT_MS = 20000;

async function fetchJson(url, opts = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs || DISCOVERY_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...opts, signal: ctl.signal, redirect: 'error' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

// issuer の末尾スラッシュを正規化して discovery を取得し検証する
export async function discover(issuer) {
  const base = String(issuer || '').replace(/\/+$/, '');
  const isHttps = base.startsWith('https://');
  // http は localhost / 127.0.0.1 のみに限定（ホスト境界を厳密に判定）
  const isLocalHttp = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(base);
  if (!isHttps && !isLocalHttp) {
    throw new Error('issuer must be https (http allowed only for localhost)');
  }
  const meta = await fetchJson(`${base}/.well-known/openid-configuration`);
  if (!meta.authorization_endpoint || !meta.token_endpoint || !meta.jwks_uri) {
    throw new Error('discovery document missing required endpoints');
  }
  // RFC 8414/oidc: issuer claim は discovery URL と一致すべき
  if (meta.issuer && String(meta.issuer).replace(/\/+$/, '') !== base) {
    throw new Error('issuer mismatch in discovery document');
  }
  // エンドポイントは同一 issuer 配下のみ許可（サブドメイン・類似ドメインを排除）
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'end_session_endpoint']) {
    if (meta[k]) {
      const e = String(meta[k]);
      if (e !== base && !e.startsWith(base + '/')) {
        throw new Error(`endpoint ${k} is outside issuer`);
      }
    }
  }
  return { ...meta, issuer: base };
}

export function generatePkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function randomToken(bytes = 32) { return crypto.randomBytes(bytes).toString('base64url'); }

export function buildAuthUrl(meta, { clientId, redirectUri, state, nonce, challenge, scope }) {
  const u = new URL(meta.authorization_endpoint);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', scope || 'openid profile email');
  u.searchParams.set('state', state);
  u.searchParams.set('nonce', nonce);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

// redirect_uri の厳格検証: 設定値と完全一致のみ許可
export function assertRedirectUri(redirectUri, allowed) {
  if (!redirectUri || redirectUri !== allowed) throw new Error('redirect_uri mismatch');
  const u = new URL(redirectUri);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad redirect scheme');
  if (u.username || u.password || u.hash) throw new Error('bad redirect uri');
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
    throw new Error('redirect must be loopback');
  }
  return true;
}

export async function exchangeCode(meta, { code, verifier, redirectUri, clientId, clientSecret }) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code, redirect_uri: redirectUri,
    client_id: clientId, code_verifier: verifier,
  });
  // Confidential client 用。設定されている場合のみ送信（公開クライアントでは不要）。
  if (clientSecret) body.set('client_secret', clientSecret);
  const res = await fetch(meta.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: body.toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`token endpoint HTTP ${res.status}`);
  return res.json(); // {access_token,id_token,refresh_token,...} — 呼び出し側で安全に扱う
}

const jwksCache = new Map(); // issuer -> JWKS
export function jwksFor(meta) {
  const key = meta.issuer;
  if (!jwksCache.has(key)) jwksCache.set(key, createRemoteJWKSet(new URL(meta.jwks_uri)));
  return jwksCache.get(key);
}

// ID Token 検証: 署名(JWKS) / iss / aud / exp / nonce
export async function verifyIdToken(meta, idToken, { clientId, nonce }) {
  if (!idToken || typeof idToken !== 'string') throw new Error('missing id_token');
  const header = decodeProtectedHeader(idToken); // alg/ kid — 署名検証で拒否される
  const { payload } = await jwtVerify(idToken, jwksFor(meta), {
    issuer: meta.issuer,
    audience: clientId,
    algorithms: ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'ES512', 'PS256', 'PS384', 'PS512'],
    clockTolerance: 60,
  });
  if (payload.nonce !== nonce) throw new Error('nonce mismatch');
  return payload;
}

// デバッグ用（UI 表示のみ、トークン本体は出さない）
export function idTokenClaims(idToken) {
  try { return decodeJwt(idToken); } catch { return null; }
}
