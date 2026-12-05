// OIDC / セッション / API の統合テスト。モックプロバイダーのみ使用（外部接続なし）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.mjs';
import { startMockProvider, doLoginFlow } from './mock-oidc.mjs';
import { createSafeStorageTokenStore } from '../src/tokens.mjs';

const CLIENT_ID = 'test-client';

async function setup(t, providerOpts = {}, appOpts = {}) {
  const provider = await startMockProvider(providerOpts);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-test-'));
  const app = await createApp({
    dataDir,
    tokenStore: createSafeStorageTokenStore(null, dataDir),
    appVersion: '0.1.0-test',
    ...appOpts,
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  // OIDC 設定を注入
  app.setConfig({ ...app.getConfig(), oidcIssuer: provider.issuer, oidcClientId: CLIENT_ID, port });
  t.after(async () => { await app.close(); await provider.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { app, provider, base, port };
}

const authed = (cookie, opts = {}) => ({ headers: { cookie, ...(opts.headers || {}) }, ...opts });

test('OIDC 正常系: ログイン→セッション→API→ログアウト', async (t) => {
  const { base } = await setup(t);
  const { cookie, finalStatus } = await doLoginFlow(base, (await import('./mock-oidc.mjs'), null) || {});
  assert.equal(finalStatus, 302);
  assert.ok(cookie, 'session cookie set');
  const me = await fetch(`${base}/api/me`, authed(cookie));
  assert.equal(me.status, 200);
  const meJson = await me.json();
  assert.equal(meJson.user.sub, 'user-123');
  // 未認証は 401
  const noAuth = await fetch(`${base}/api/status`);
  assert.equal(noAuth.status, 401);
  // ログアウト
  const out = await fetch(`${base}/auth/logout`, { method: 'POST', headers: { cookie, origin: `http://127.0.0.1` } });
  assert.equal(out.status, 200);
  const me2 = await fetch(`${base}/api/me`, authed(cookie));
  assert.equal(me2.status, 401);
});

test('OIDC 未設定時は login が 400', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-test-'));
  const app = await createApp({ dataDir });
  const { port } = await app.listen(0, '127.0.0.1');
  t.after(async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const r = await fetch(`http://127.0.0.1:${port}/auth/login`, { redirect: 'manual' });
  assert.equal(r.status, 400);
});

test('不正 state は拒否される', async (t) => {
  const { base, provider } = await setup(t);
  // authorize へ直接アクセスして callback に偽 state を送る
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authUrl = r.headers.get('location');
  const r2 = await fetch(authUrl, { redirect: 'manual' });
  const cb = r2.headers.get('location');
  const bad = cb.replace(/state=[^&]+/, 'state=forged-state-value');
  const r3 = await fetch(bad, { redirect: 'manual' });
  assert.equal(r3.status, 401);
  assert.equal(r3.headers.get('set-cookie'), null);
});

test('nonce 不一致の ID Token は拒否', async (t) => {
  const { base } = await setup(t, { wrongNonce: 'attacker-nonce' });
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authUrl = r.headers.get('location');
  const r2 = await fetch(authUrl, { redirect: 'manual' });
  const r3 = await fetch(r2.headers.get('location'), { redirect: 'manual' });
  assert.equal(r3.status, 401);
});

test('署名不正（別鍵）の ID Token は拒否', async (t) => {
  const { base } = await setup(t, { badSignature: true });
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authUrl = r.headers.get('location');
  const r2 = await fetch(authUrl, { redirect: 'manual' });
  const r3 = await fetch(r2.headers.get('location'), { redirect: 'manual' });
  assert.equal(r3.status, 401);
});

test('期限切れ ID Token は拒否', async (t) => {
  const { base } = await setup(t, { expired: true });
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authUrl = r.headers.get('location');
  const r2 = await fetch(authUrl, { redirect: 'manual' });
  const r3 = await fetch(r2.headers.get('location'), { redirect: 'manual' });
  assert.equal(r3.status, 401);
});

test('discovery issuer 不一致は拒否', async (t) => {
  const { base } = await setup(t, { discoveryIssuerMismatch: true });
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  assert.equal(r.status, 502);
});

test('CSRF: クロスオリジン POST は拒否', async (t) => {
  const { base } = await setup(t);
  const { cookie } = await doLoginFlow(base, null);
  const r = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', origin: 'https://evil.example.com', 'sec-fetch-site': 'cross-site' },
    body: '{}',
  });
  assert.equal(r.status, 403);
});

test('ログにトークン・秘密情報が混入しない', async (t) => {
  const { base, app } = await setup(t);
  const { cookie } = await doLoginFlow(base, null);
  const logs = app.bds.logs.map(l => l.text).join('\n');
  assert.ok(!logs.includes('mock-access-token'), 'access token leaked');
  assert.ok(!logs.includes('mock-refresh-token'), 'refresh token leaked');
  assert.ok(!logs.includes('code='), 'auth code leaked');
});

test('設定 API は許可キーのみ反映・内部情報を返さない', async (t) => {
  const { base } = await setup(t);
  const { cookie } = await doLoginFlow(base, null);
  const r0 = await fetch(`${base}/api/settings`, { headers: { cookie } });
  const j0 = await r0.json();
  assert.ok('config' in j0 && 'dataDir' in j0);
  assert.ok(!('rconPassword' in j0.config) && !('tokenStore' in j0.config));
  // 未許可キーは無視される
  await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', origin: 'http://127.0.0.1' },
    body: JSON.stringify({ evilKey: 'x', port: 'notaport' }),
  });
  const r = await fetch(`${base}/api/settings`, { headers: { cookie } });
  const j = await r.json();
  assert.ok(!('evilKey' in j.config));
});

test('BDS コマンド: 未起動時は拒否、許可外コマンドは拒否', async (t) => {
  const { base } = await setup(t);
  const { cookie } = await doLoginFlow(base, null);
  const r1 = await fetch(`${base}/api/bds`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: 'http://127.0.0.1' },
    body: JSON.stringify({ action: 'cmd', cmd: 'list' }),
  });
  const j1 = await r1.json();
  assert.equal(j1.ok, false);
  // allowRawCommands=false で SAFE 以外は拒否
  const { isSafeCommand } = await import('../src/bds.mjs');
  assert.equal(isSafeCommand('say hi'), true);
  assert.equal(isSafeCommand('op Steve'), true);
  assert.equal(isSafeCommand('eval evil()'), false);
});
