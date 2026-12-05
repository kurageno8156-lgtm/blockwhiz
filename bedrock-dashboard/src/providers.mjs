// 認証プロバイダープリセットと解決ロジック。
// issuer / endpoint は各社公式仕様に基づく固定値（推測値なし）。
// OIDC 系は既存の Discovery + PKCE + ID Token 検証を利用。
// GitHub は OIDC 非対応のため OAuth2 Web フロー + userinfo で代替する。
// シークレットやトークンはこのモジュールでは保持・出力しない。

export const PROVIDERS = {
  custom: {
    id: 'custom', kind: 'oidc', name: 'Generic OIDC (Discovery)',
    issuerEditable: true, tenant: false,
  },
  google: {
    id: 'google', kind: 'oidc', name: 'Google',
    issuer: 'https://accounts.google.com',
    scopes: 'openid profile email',
    issuerEditable: false, tenant: false,
    docs: 'https://developers.google.com/identity/openid-connect/openid-connect',
  },
  microsoft: {
    id: 'microsoft', kind: 'oidc', name: 'Microsoft Entra ID',
    issuerTemplate: 'https://login.microsoftonline.com/{tenant}/v2.0',
    defaultTenant: 'organizations',
    scopes: 'openid profile email offline_access',
    issuerEditable: false, tenant: true,
    tenantHint: 'common / organizations / consumers / テナント ID・ドメイン',
    docs: 'https://learn.microsoft.com/entra/identity-platform/v2-protocols-oidc',
  },
  github: {
    id: 'github', kind: 'oauth', name: 'GitHub',
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    userinfo: 'https://api.github.com/user',
    scope: 'read:user user:email',
    issuerEditable: false, tenant: false,
    docs: 'https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps',
  },
};

export const PROVIDER_IDS = Object.keys(PROVIDERS);

const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9.\-]{0,127}$/;

export function isValidTenant(v) {
  return typeof v === 'string' && TENANT_RE.test(v);
}

// cfg + providerOverrides(テスト用) から実行時の認証パラメータを解決する。
// clientSecret はここには含めない（secrets store から別途取得）。
export function resolveAuth(cfg, providerOverrides = {}) {
  const id = PROVIDERS[cfg.authProvider] ? cfg.authProvider : 'custom';
  const preset = { ...PROVIDERS[id], ...(providerOverrides[id] || {}) };
  const clientId = String(cfg.oidcClientId || '');
  if (preset.kind === 'oauth') {
    return {
      provider: id, kind: 'oauth', preset,
      clientId,
      endpoints: {
        authorize: preset.authorize, token: preset.token, userinfo: preset.userinfo,
      },
      scope: preset.scope || 'read:user',
    };
  }
  let issuer = '';
  if (preset.issuerTemplate) {
    const tenant = isValidTenant(cfg.oidcTenant) ? cfg.oidcTenant : (preset.defaultTenant || 'common');
    issuer = preset.issuerTemplate.replace('{tenant}', tenant);
  } else if (preset.issuer) {
    issuer = preset.issuer;
  } else {
    issuer = String(cfg.oidcIssuer || '');
  }
  return {
    provider: id, kind: 'oidc', preset,
    clientId, issuer,
    scopes: preset.scopes || 'openid profile email',
  };
}

// publicConfig / API 表示用の実効 Issuer
export function effectiveIssuer(cfg, providerOverrides = {}) {
  const a = resolveAuth(cfg, providerOverrides);
  return a.kind === 'oidc' ? a.issuer : '';
}

function assertEndpointUrl(raw, what) {
  let u;
  try { u = new URL(raw); } catch { throw new Error(`bad ${what} url`); }
  const isHttps = u.protocol === 'https:';
  const isLocalHttp = u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (!isHttps && !isLocalHttp) throw new Error(`${what} must be https (http allowed only for localhost)`);
  if (u.username || u.password || u.hash) throw new Error(`bad ${what} url`);
  return u;
}

// --- GitHub (OAuth2 Web フロー + PKCE S256 + userinfo) ---

export function buildGithubAuthUrl(auth, { redirectUri, state, challenge }) {
  const u = assertEndpointUrl(auth.endpoints.authorize, 'authorize');
  u.searchParams.set('client_id', auth.clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', auth.scope);
  u.searchParams.set('state', state);
  if (challenge) {
    u.searchParams.set('code_challenge', challenge);
    u.searchParams.set('code_challenge_method', 'S256');
  }
  return u.toString();
}

const OAUTH_TIMEOUT_MS = 20000;

export async function exchangeGithubCode(auth, { code, verifier, redirectUri, clientSecret }) {
  assertEndpointUrl(auth.endpoints.token, 'token');
  const body = new URLSearchParams({
    client_id: auth.clientId,
    code,
    redirect_uri: redirectUri,
  });
  if (clientSecret) body.set('client_secret', clientSecret);
  if (verifier) body.set('code_verifier', verifier);
  const res = await fetch(auth.endpoints.token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': 'bedrock-dashboard' },
    body: body.toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`token endpoint HTTP ${res.status}`);
  const j = await res.json();
  if (!j.access_token || typeof j.access_token !== 'string') throw new Error('token exchange failed');
  return j; // {access_token, token_type, scope}
}

// userinfo からセッション用クレームへ正規化。トークンは返さない。
export async function fetchGithubUser(auth, { accessToken }) {
  const u = assertEndpointUrl(auth.endpoints.userinfo, 'userinfo');
  const res = await fetch(u, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/vnd.github+json', 'user-agent': 'bedrock-dashboard' },
    redirect: 'error',
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`userinfo HTTP ${res.status}`);
  const j = await res.json();
  if (j.id === undefined && j.sub === undefined) throw new Error('userinfo missing id');
  return {
    sub: String(j.sub ?? j.id),
    name: j.name || j.login || null,
    email: j.email || null,
    preferred_username: j.login || j.preferred_username || null,
  };
}

// 接続テスト用: OAuth 系は authorize エンドポイントへの到達性のみ確認（資格情報は送らない）
export async function testOAuthReachability(auth) {
  const u = assertEndpointUrl(auth.endpoints.authorize, 'authorize');
  const res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
  // プロバイダーはパラメータなしで 200/302/4xx を返しうる。5xx/到達不能のみ失敗。
  if (res.status >= 500) throw new Error(`authorize HTTP ${res.status}`);
  return { status: res.status };
}
