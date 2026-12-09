// neon-auth.ts のオフライン単体テスト。
// 実 Neon / 実ユーザー / 外部メール不使用。
// Ed25519 鍵ペアをローカル生成し、JWKS 検証ロジックのみを検証する。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as jose from 'jose';
import {
  createNeonAuthClient,
  verifyNeonJwt,
  neonAuthJwksUrl,
  neonAuthOrigin,
  cookiePairs,
  mergeCookies,
} from '../dist/neon-auth.js';

const BASE_URL = 'https://ep-test.neonauth.us-east-2.aws.neon.build/neondb/auth';
const ORIGIN = 'https://ep-test.neonauth.us-east-2.aws.neon.build';

// ---- JWT 検証テスト ----

async function makeKeys() {
  const { publicKey, privateKey } = await jose.generateKeyPair('EdDSA', { extractable: true });
  const jwk = await jose.exportJWK(publicKey);
  jwk.kid = 'test-key-1';
  jwk.alg = 'EdDSA';
  jwk.use = 'sig';
  const jwks = jose.createLocalJWKSet({ keys: [jwk] });
  return { privateKey, jwks };
}

async function signJwt(privateKey, claims = {}) {
  return new jose.SignJWT({ sub: 'user-test-1', email: 't@example.com', ...claims })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'test-key-1' })
    .setIssuer(ORIGIN)
    .setAudience(ORIGIN)
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(privateKey);
}

test('verifyNeonJwt: 正しい EdDSA JWT を検証できる', async () => {
  const { privateKey, jwks } = await makeKeys();
  const token = await signJwt(privateKey);
  const payload = await verifyNeonJwt(token, BASE_URL, jwks);
  assert.equal(payload.sub, 'user-test-1');
  assert.equal(payload.iss, ORIGIN);
  assert.equal(payload.aud, ORIGIN);
});

test('verifyNeonJwt: issuer 不一致を拒否', async () => {
  const { privateKey, jwks } = await makeKeys();
  const token = await new jose.SignJWT({ sub: 'u' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'test-key-1' })
    .setIssuer('https://evil.example.com')
    .setAudience(ORIGIN)
    .setExpirationTime('15m')
    .sign(privateKey);
  await assert.rejects(() => verifyNeonJwt(token, BASE_URL, jwks));
});

test('verifyNeonJwt: audience 不一致を拒否', async () => {
  const { privateKey, jwks } = await makeKeys();
  const token = await new jose.SignJWT({ sub: 'u' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'test-key-1' })
    .setIssuer(ORIGIN)
    .setAudience('https://other.example.com')
    .setExpirationTime('15m')
    .sign(privateKey);
  await assert.rejects(() => verifyNeonJwt(token, BASE_URL, jwks));
});

test('verifyNeonJwt: 期限切れを拒否', async () => {
  const { privateKey, jwks } = await makeKeys();
  const token = await new jose.SignJWT({ sub: 'u' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'test-key-1' })
    .setIssuer(ORIGIN)
    .setAudience(ORIGIN)
    .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
    .setExpirationTime(Math.floor(Date.now() / 1000) - 1800)
    .sign(privateKey);
  await assert.rejects(() => verifyNeonJwt(token, BASE_URL, jwks));
});

test('verifyNeonJwt: RS256 トークンを拒否（alg 分離）', async () => {
  // 既存 craftmate-auth の RS256 JWT を Neon 検証に通そうとしても拒否されることを確認
  const { publicKey, privateKey } = await jose.generateKeyPair('RS256', { extractable: true });
  const jwk = await jose.exportJWK(publicKey);
  jwk.kid = 'rsa-1';
  jwk.alg = 'RS256';
  jwk.use = 'sig';
  const jwks = jose.createLocalJWKSet({ keys: [jwk] });
  const token = await new jose.SignJWT({ sub: 'u' })
    .setProtectedHeader({ alg: 'RS256', kid: 'rsa-1' })
    .setIssuer(ORIGIN)
    .setAudience(ORIGIN)
    .setExpirationTime('15m')
    .sign(privateKey);
  await assert.rejects(() => verifyNeonJwt(token, BASE_URL, jwks));
});

// ---- URL ヘルパー ----

test('neonAuthJwksUrl / neonAuthOrigin', () => {
  assert.equal(neonAuthJwksUrl(BASE_URL), `${ORIGIN}/neondb/auth/.well-known/jwks.json`);
  assert.equal(neonAuthOrigin(BASE_URL), ORIGIN);
});

// ---- HTTP クライアント（fetch モック・実通信なし）----

test('createNeonAuthClient: signInEmail が fetch を正しく呼ぶ', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ user: { id: 'u1' }, session: { token: 'jwt' } }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'set-cookie': 'session=abc; HttpOnly' },
    });
  };
  const client = createNeonAuthClient({ baseUrl: BASE_URL, fetchImpl: fakeFetch });
  const r = await client.signInEmail({ email: 't@example.com', password: 'pw' });
  assert.equal(r.error, null);
  assert.equal(r.data.session.token, 'jwt');
  assert.equal(calls[0].url, `${BASE_URL}/sign-in/email`);
  assert.equal(calls[0].init.method, 'POST');
  assert.ok(r._setCookies?.some((c) => c.includes('session=abc')));
});

test('createNeonAuthClient: getSession が Bearer を送る', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ user: { id: 'u1' }, session: { token: 'jwt' } }), { status: 200 });
  };
  const client = createNeonAuthClient({ baseUrl: BASE_URL, fetchImpl: fakeFetch });
  await client.getSession({ bearerToken: 'tok123' });
  assert.equal(calls[0].init.headers.authorization, 'Bearer tok123');
});

test('createNeonAuthClient: HTTP エラーを error として返す', async () => {
  const fakeFetch = async () =>
    new Response(JSON.stringify({ error: { message: 'invalid credentials' } }), { status: 401 });
  const client = createNeonAuthClient({ baseUrl: BASE_URL, fetchImpl: fakeFetch });
  const r = await client.signInEmail({ email: 't@example.com', password: 'wrong' });
  assert.equal(r.data, null);
  assert.equal(r.error.message, 'invalid credentials');
});

// ---- 複数 Set-Cookie 対応 ----

test('複数 Set-Cookie を個別取得し cookiePairs で結合できる', async () => {
  const fakeFetch = async () =>
    new Response(JSON.stringify({ user: { id: 'u1' } }), {
      status: 200,
      headers: [
        ['set-cookie', 'session_token=abc123; Path=/; HttpOnly; SameSite=Lax'],
        ['set-cookie', 'session_data=xyz789; Path=/; HttpOnly; Max-Age=300'],
        ['content-type', 'application/json'],
      ],
    });
  const client = createNeonAuthClient({ baseUrl: BASE_URL, fetchImpl: fakeFetch });
  const r = await client.signInEmail({ email: 't@example.com', password: 'pw' });
  assert.equal(r.error, null);
  assert.equal(r._setCookies?.length, 2);
  const cookie = cookiePairs(r._setCookies);
  assert.equal(cookie, 'session_token=abc123; session_data=xyz789');
});

test('cookiePairs: undefined/空配列は undefined を返す', () => {
  assert.equal(cookiePairs(undefined), undefined);
  assert.equal(cookiePairs([]), undefined);
});

test('Set-Cookie 属性（Path/HttpOnly/Expires）を保持したまま name=value のみ抽出', async () => {
  const fakeFetch = async () =>
    new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: [['set-cookie', 'tok=v1; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Path=/; Secure']],
    });
  const client = createNeonAuthClient({ baseUrl: BASE_URL, fetchImpl: fakeFetch });
  const so = await client.signOut();
  assert.equal(cookiePairs(so._setCookies), 'tok=v1');
});

// ---- getSession の Set-Cookie 伝播（C-7 修正） ----

test('T-A: getSession が応答の Set-Cookie を _setCookies として返す', async () => {
  const fakeFetch = async () =>
    new Response(JSON.stringify({ user: { id: 'u1' }, session: { token: 'jwt' } }), {
      status: 200,
      headers: [
        ['set-cookie', 'session_token=rotated; Path=/; HttpOnly'],
        ['set-cookie', 'session_data=cache1; Path=/; HttpOnly'],
      ],
    });
  const client = createNeonAuthClient({ baseUrl: BASE_URL, fetchImpl: fakeFetch });
  const gs = await client.getSession({ cookie: 'session_token=old' });
  assert.equal(gs.error, null);
  assert.equal(gs._setCookies?.length, 2);
  assert.equal(cookiePairs(gs._setCookies), 'session_token=rotated; session_data=cache1');
});

test('T-B: signIn → getSession(Cookie更新) → signOut の Cookie 引き継ぎ', async () => {
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push({ url, cookie: init?.headers?.cookie });
    if (url.endsWith('/sign-in/email')) {
      return new Response(JSON.stringify({ user: { id: 'u1' } }), {
        status: 200,
        headers: [['set-cookie', 'session_token=t1; Path=/; HttpOnly']],
      });
    }
    if (url.endsWith('/get-session')) {
      return new Response(JSON.stringify({ user: { id: 'u1' }, session: { token: 'jwt' } }), {
        status: 200,
        headers: [['set-cookie', 'session_token=t2; Path=/; HttpOnly']],
      });
    }
    // sign-out
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const client = createNeonAuthClient({ baseUrl: BASE_URL, fetchImpl: fakeFetch });

  const si = await client.signInEmail({ email: 't@example.com', password: 'pw' });
  let cookie = mergeCookies(undefined, si._setCookies);
  assert.equal(cookie, 'session_token=t1');

  const gs = await client.getSession({ cookie });
  cookie = mergeCookies(cookie, gs._setCookies) ?? cookie;
  assert.equal(cookie, 'session_token=t2');

  const so = await client.signOut({ cookie });
  cookie = mergeCookies(cookie, so._setCookies) ?? null;
  assert.equal(cookie, 'session_token=t2'); // signOut が Set-Cookie を返さない場合は維持

  // 各リクエストに正しい Cookie が送られたことを確認
  const gsCall = seen.find((c) => c.url.endsWith('/get-session'));
  const soCall = seen.find((c) => c.url.endsWith('/sign-out'));
  assert.equal(gsCall.cookie, 'session_token=t1');
  assert.equal(soCall.cookie, 'session_token=t2');
});

test('T-C: signOut の Cookie 削除指示（Max-Age=0）を捕捉し Cookie を除去する', async () => {
  const fakeFetch = async (url) => {
    if (url.endsWith('/sign-out')) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: [['set-cookie', 'session_token=; Max-Age=0; Path=/; HttpOnly']],
      });
    }
    return new Response(JSON.stringify({ user: { id: 'u1' } }), { status: 200 });
  };
  const client = createNeonAuthClient({ baseUrl: BASE_URL, fetchImpl: fakeFetch });
  const so = await client.signOut({ cookie: 'session_token=t1' });
  assert.equal(so.error, null);
  assert.equal(so._setCookies?.length, 1);
  // Max-Age=0 の削除指示を mergeCookies で反映 → Cookie が空になる
  const merged = mergeCookies('session_token=t1', so._setCookies);
  assert.equal(merged, undefined);
});

// ---- mergeCookies 単体テスト ----

test('mergeCookies: 既存 Cookie を保持しつつ新規・更新・削除をマージ', () => {
  const prev = 'a=1; b=2';
  const setCookies = [
    'b=3; Path=/; HttpOnly',          // 更新
    'c=4; Path=/',                    // 新規
    'a=; Max-Age=0; Path=/',          // 削除
  ];
  assert.equal(mergeCookies(prev, setCookies), 'b=3; c=4');
});

test('mergeCookies: Expires が過去の Cookie を削除', () => {
  const merged = mergeCookies('tok=v1; other=x', [
    'tok=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/',
  ]);
  assert.equal(merged, 'other=x');
});

test('mergeCookies: setCookies が undefined なら prev をそのまま返す', () => {
  assert.equal(mergeCookies('a=1', undefined), 'a=1');
  assert.equal(mergeCookies(undefined, undefined), undefined);
});

test('mergeCookies: 属性（Path/HttpOnly/Expires）は Cookie ヘッダに混入しない', () => {
  const merged = mergeCookies(undefined, [
    'tok=v1; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=3600',
  ]);
  assert.equal(merged, 'tok=v1');
});

test('mergeCookies: 削除→再追加で同名 Cookie が重複出力されない（F-1）', () => {
  const merged = mergeCookies('a=1; b=2', [
    'a=; Max-Age=0; Path=/',   // 削除
    'a=new; Path=/',           // 再追加
  ]);
  assert.equal(merged, 'b=2; a=new');
  // 出力に a= が1回だけ現れることを確認
  assert.equal((merged.match(/a=/g) ?? []).length, 1);
});
