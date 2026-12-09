import * as jose from 'jose';

// Neon Managed Better Auth — 独立検証用クライアント。
// 公式 SDK は @neon/auth（npm install が必要）。本ファイルは既存依存
// (jose / fetch) のみで Better Auth REST API を直接呼び出し、
// 依存追加なしで staging 検証を可能にする。
//
// 注意: エンドポイントパスは Better Auth の規約 (/sign-up/email 等) に
// 基づく。NEON_AUTH_BASE_URL は ".../auth" で終わるベース URL。
// 実機検証でパスが異なる場合は ENDPOINTS を調整すること（未確認）。

export interface NeonAuthConfig {
  baseUrl: string;                    // 例: https://ep-xxx.neonauth.<region>.aws.neon.build/neondb/auth
  fetchImpl?: typeof fetch;           // テスト注入用
}

// Better Auth のエンドポイントパス（実機検証で要確認）
const ENDPOINTS = {
  signUpEmail: '/sign-up/email',
  signInEmail: '/sign-in/email',
  getSession: '/get-session',
  signOut: '/sign-out',
  jwks: '/.well-known/jwks.json',
} as const;

export interface NeonSessionUser {
  id: string;
  email?: string;
  name?: string;
  [key: string]: unknown;
}

export interface NeonSession {
  user: NeonSessionUser;
  session: {
    id?: string;
    token?: string;      // JWT (EdDSA, 15min)
    expiresAt?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface AuthResult<T> {
  data: T | null;
  error: { message?: string; status?: number; [key: string]: unknown } | null;
  // Set-Cookie を個別配列で保持（外部に出さない・ログ禁止）
  _setCookies?: string[];
}

/** Set-Cookie 配列から Cookie ヘッダ用の "name=value; name2=value2" を生成 */
export function cookiePairs(setCookies: string[] | undefined): string | undefined {
  if (!setCookies?.length) return undefined;
  const pairs = setCookies
    .map((c) => c.split(';')[0].trim())
    .filter(Boolean);
  return pairs.length ? pairs.join('; ') : undefined;
}

/**
 * 既存の Cookie ヘッダ文字列に Set-Cookie の更新をマージする。
 * - name=value のみを扱い、Path/HttpOnly 等の属性は送らない
 * - Max-Age=0 / Expires が過去 / 値が空 の Cookie は削除として扱う
 *   （sign-out の Cookie 無効化指示に対応）
 * - prev にない名前は末尾に追加、既存名は値を上書き（順序は初出順を維持）
 */
export function mergeCookies(
  prev: string | undefined,
  setCookies: string[] | undefined,
): string | undefined {
  const map = new Map<string, string>();
  const order: string[] = [];
  const put = (name: string, value: string) => {
    if (!map.has(name)) order.push(name);
    map.set(name, value);
  };
  const del = (name: string) => {
    map.delete(name);
    const idx = order.indexOf(name);
    if (idx >= 0) order.splice(idx, 1);
  };

  for (const p of (prev ?? '').split(';')) {
    const t = p.trim();
    if (!t) continue;
    const i = t.indexOf('=');
    if (i < 0) continue;
    put(t.slice(0, i).trim(), t.slice(i + 1).trim());
  }

  for (const sc of setCookies ?? []) {
    const parts = sc.split(';').map((s) => s.trim());
    const pair = parts[0] ?? '';
    const i = pair.indexOf('=');
    if (i < 0) continue;
    const name = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    const attrs = parts.slice(1).join(';');
    const maxAge = /max-age=(\d+)/i.exec(attrs);
    const exp = /expires=([^;]+)/i.exec(attrs);
    const expired =
      (maxAge !== null && Number(maxAge[1]) <= 0) ||
      (exp !== null && !Number.isNaN(Date.parse(exp[1])) && Date.parse(exp[1]) <= Date.now());
    if (expired || value === '') del(name);
    else put(name, value);
  }

  const out = order
    .filter((n) => map.has(n))
    .map((n) => `${n}=${map.get(n)}`)
    .join('; ');
  return out || undefined;
}

// Set-Cookie を個別取得。getSetCookie() 非対応環境では get() にフォールバック
// （フォールバック時は複数 cookie がカンマ結合されるため分割を試みる）
function readSetCookies(res: Response): string[] {
  const h = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof h.getSetCookie === 'function') return h.getSetCookie();
  const combined = res.headers.get('set-cookie');
  if (!combined) return [];
  // カンマ結合された複数 Set-Cookie を "Expires=..., " 等で誤分割しないよう
  // セミコロン属性を持つ先頭トークンで分割する簡易処理
  return combined.split(/,(?=[^;]*=)/).map((s) => s.trim()).filter(Boolean);
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}

export function createNeonAuthClient(cfg: NeonAuthConfig) {
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const base = cfg.baseUrl.replace(/\/+$/, '');

  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    cookie?: string,
  ): Promise<AuthResult<T>> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    let res: Response;
    try {
      res = await fetchImpl(joinUrl(base, path), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
    } catch (e) {
      return { data: null, error: { message: `network error: ${(e as Error).message}` } };
    }
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    const setCookies = readSetCookies(res);
    if (!res.ok) {
      const err = (json as { error?: { message?: string } } | null)?.error;
      return {
        data: null,
        error: { message: err?.message ?? `HTTP ${res.status}`, status: res.status },
        _setCookies: setCookies,
      };
    }
    return { data: json as T, error: null, _setCookies: setCookies };
  }

  return {
    baseUrl: base,

    /** POST /sign-up/email — テストユーザー登録（応答形状は実機で要確認のため緩い型） */
    signUpEmail(input: { email: string; password: string; name?: string }) {
      return call<Record<string, unknown>>('POST', ENDPOINTS.signUpEmail, {
        email: input.email,
        password: input.password,
        name: input.name,
      });
    },

    /** POST /sign-in/email — ログイン。Set-Cookie を保持して返す */
    async signInEmail(input: { email: string; password: string }) {
      const r = await call<NeonSession>('POST', ENDPOINTS.signInEmail, input);
      return r;
    },

    /** GET /get-session — Cookie または Bearer でセッション取得 */
    getSession(opts: { cookie?: string; bearerToken?: string } = {}) {
      const headers: Record<string, string> = {};
      // call() は cookie のみ対応のため、Bearer は fetch を直接使う
      return (async (): Promise<AuthResult<NeonSession | null>> => {
        if (opts.bearerToken) headers.authorization = `Bearer ${opts.bearerToken}`;
        const cookie = opts.cookie;
        if (cookie) headers.cookie = cookie;
        let res: Response;
        try {
          res = await fetchImpl(joinUrl(base, ENDPOINTS.getSession), {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(15000),
          });
        } catch (e) {
          return { data: null, error: { message: `network error: ${(e as Error).message}` } };
        }
        const text = await res.text();
        let json: unknown = null;
        try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
        const setCookies = readSetCookies(res);
        if (!res.ok) {
          return {
            data: null,
            error: { message: `HTTP ${res.status}`, status: res.status },
            _setCookies: setCookies,
          };
        }
        return {
          data: (json as NeonSession | null) ?? null,
          error: null,
          _setCookies: setCookies,
        };
      })();
    },

    /** POST /sign-out — ログアウト */
    signOut(opts: { cookie?: string } = {}) {
      return call<unknown>('POST', ENDPOINTS.signOut, {}, opts.cookie);
    },
  };
}

export type NeonAuthClient = ReturnType<typeof createNeonAuthClient>;

// ---------- JWT (EdDSA) 検証 — 既存 RS256 認証と完全分離 ----------
// 既存 craftmate-auth: RS256 / iss=craftmate-auth / aud=craftmate-desktop / PEM 鍵
// Neon Managed Auth : EdDSA / iss=aud=<NEON_AUTH_BASE_URL origin> / リモート JWKS
// アルゴリズム・issuer・audience・鍵ソースが全て異なるため相互受理は構造的に不可。

export function neonAuthJwksUrl(baseUrl: string): string {
  return joinUrl(baseUrl, ENDPOINTS.jwks);
}

export function neonAuthOrigin(baseUrl: string): string {
  return new URL(baseUrl).origin;
}

let cachedJwks: { url: string; jwks: ReturnType<typeof jose.createRemoteJWKSet> } | null = null;

function getJwks(baseUrl: string) {
  const url = neonAuthJwksUrl(baseUrl);
  if (!cachedJwks || cachedJwks.url !== url) {
    cachedJwks = { url, jwks: jose.createRemoteJWKSet(new URL(url)) };
  }
  return cachedJwks.jwks;
}

/**
 * Neon Managed Better Auth の JWT を検証する。
 * 既存 verifyAccessToken (RS256) とは別関数・別鍵・別 issuer/audience。
 * 戻り値: payload.sub = auth user id。失敗時は throw。
 */
export async function verifyNeonJwt(
  token: string,
  baseUrl: string,
  jwksOverride?: jose.JWTVerifyGetKey,
): Promise<jose.JWTPayload> {
  const origin = neonAuthOrigin(baseUrl);
  const jwks = jwksOverride ?? getJwks(baseUrl);
  const { payload } = await jose.jwtVerify(token, jwks, {
    algorithms: ['EdDSA'],
    issuer: origin,
    audience: origin,
  });
  return payload;
}
