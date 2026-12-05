// テスト用モック OIDC プロバイダー。Discovery/JWKS/authorize/token をローカル HTTP で提供。
// RSA 鍵ペアを生成し、ID Token に任意のクレームを載せられる。
import http from 'node:http';
import { generateKeyPair, exportJWK, SignJWT, createLocalJWKSet } from 'jose';
import crypto from 'node:crypto';

export async function startMockProvider({ issuer = null, badSignature = false, wrongNonce = null, expired = false, discoveryIssuerMismatch = false, expectedSecret = null } = {}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'test-key-1'; jwk.alg = 'RS256'; jwk.use = 'sig';
  const wrongKey = badSignature ? (await generateKeyPair('RS256')).privateKey : privateKey;
  const state = { lastAuthParams: null, tokenRequests: [], code: null };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const base = issuer || `http://127.0.0.1:${server.address().port}`;
    const send = (code, obj, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return send(200, {
        issuer: discoveryIssuerMismatch ? 'http://evil.example.com' : base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        jwks_uri: `${base}/jwks`,
        end_session_endpoint: `${base}/logout`,
      });
    }
    if (url.pathname === '/jwks') return send(200, { keys: [jwk] });
    if (url.pathname === '/authorize') {
      state.lastAuthParams = Object.fromEntries(url.searchParams);
      const redirect = url.searchParams.get('redirect_uri');
      const st = url.searchParams.get('state');
      const nonce = url.searchParams.get('nonce');
      // code を発行して redirect
      state.code = crypto.randomBytes(16).toString('hex');
      state.expectedNonce = nonce;
      const loc = `${redirect}?code=${state.code}&state=${st}`;
      res.writeHead(302, { location: loc });
      return res.end();
    }
    if (url.pathname === '/token') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', async () => {
        const params = new URLSearchParams(body);
        state.tokenRequests.push(Object.fromEntries(params));
        // confidential client シミュレーション: 期待シークレットが設定されている場合は検証
        if (expectedSecret !== null && params.get('client_secret') !== expectedSecret) {
          return send(401, { error: 'invalid_client' });
        }
        const nonce = state.expectedNonce;
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          sub: 'user-123', iss: base, aud: params.get('client_id'),
          exp: expired ? now - 3600 : now + 3600, iat: now,
          nonce: wrongNonce !== null ? wrongNonce : nonce,
          name: 'Test User', email: 'test@example.com', preferred_username: 'tester',
        };
        let idToken;
        try {
          idToken = await new SignJWT(claims)
            .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
            .sign(wrongKey);
        } catch (e) { return send(500, { error: 'sign failed' }); }
        return send(200, {
          access_token: 'mock-access-token-xyz',
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: idToken,
          refresh_token: 'mock-refresh-token-abc',
        });
      });
      return;
    }
    if (url.pathname === '/logout') { res.writeHead(200); return res.end('ok'); }
    res.writeHead(404); res.end('not found');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const issuerUrl = `http://127.0.0.1:${port}`;
  return {
    issuer: issuerUrl, port, server, state,
    close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }),
  };
}

// GitHub OAuth モック。authorize/token/userinfo をローカル HTTP で提供。
// 実 GitHub と同じ Web フロー（code → access_token → userinfo）を模倣する。
export async function startMockGithub({ expectedSecret = null, userId = 42 } = {}) {
  const state = { lastAuthParams: null, tokenRequests: [], code: null, requests: [] };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    state.requests.push(url.pathname);
    const base = `http://127.0.0.1:${server.address().port}`;
    const send = (code, obj, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    if (url.pathname === '/login/oauth/authorize') {
      state.lastAuthParams = Object.fromEntries(url.searchParams);
      const redirect = url.searchParams.get('redirect_uri');
      const st = url.searchParams.get('state');
      state.code = crypto.randomBytes(16).toString('hex');
      res.writeHead(302, { location: `${redirect}?code=${state.code}&state=${st}` });
      return res.end();
    }
    if (url.pathname === '/login/oauth/access_token') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        const params = new URLSearchParams(body);
        state.tokenRequests.push(Object.fromEntries(params));
        if (expectedSecret !== null && params.get('client_secret') !== expectedSecret) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: 'bad_verification_code', error_description: 'secret mismatch' }));
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'gho_mock_token', token_type: 'bearer', scope: 'read:user user:email' }));
      });
      return;
    }
    if (url.pathname === '/user') {
      const auth = req.headers.authorization || '';
      if (!auth.startsWith('Bearer gho_mock_token')) return send(401, { message: 'Bad credentials' });
      return send(200, { id: userId, login: 'mockuser', name: 'Mock User', email: 'mock@example.com' });
    }
    res.writeHead(404); res.end('not found');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  return {
    base, port, server, state,
    endpoints: {
      authorize: `${base}/login/oauth/authorize`,
      token: `${base}/login/oauth/access_token`,
      userinfo: `${base}/user`,
    },
    close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }),
  };
}

// ログインフローを実行してセッション Cookie を返すヘルパー
export async function doLoginFlow(appBase, provider, clientId = 'test-client') {
  // /auth/login → 302 to provider authorize → follow → 302 back to callback → session cookie
  const r1 = await fetch(`${appBase}/auth/login`, { redirect: 'manual' });
  if (r1.status !== 302) throw new Error(`login redirect failed: ${r1.status}`);
  const authUrl = r1.headers.get('location');
  const r2 = await fetch(authUrl, { redirect: 'manual' });
  const cbUrl = r2.headers.get('location');
  const r3 = await fetch(cbUrl, { redirect: 'manual' });
  const cookie = r3.headers.get('set-cookie')?.split(';')[0];
  return { cookie, finalStatus: r3.status, r3 };
}
