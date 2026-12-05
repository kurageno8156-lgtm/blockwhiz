// 認証プロバイダー機能のテスト。モックプロバイダーのみ使用（外部接続なし）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.mjs';
import { startMockProvider, startMockGithub, doLoginFlow } from './mock-oidc.mjs';
import { createSafeStorageTokenStore } from '../src/tokens.mjs';
import { createUnavailableSecretStore } from '../src/secrets.mjs';

const CLIENT_ID = 'test-client';
const SECRET = 'unit-test-secret-9f8e7d';

async function setupOidc(t, providerOpts = {}, appOpts = {}) {
  const provider = await startMockProvider(providerOpts);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-prov-'));
  const app = await createApp({
    dataDir,
    tokenStore: createSafeStorageTokenStore(null, dataDir),
    appVersion: '0.1.0-test',
    ...appOpts,
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  app.setConfig({ ...app.getConfig(), authProvider: 'custom', oidcIssuer: provider.issuer, oidcClientId: CLIENT_ID, port });
  t.after(async () => { await app.close(); await provider.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { app, provider, base, port, dataDir };
}

async function setupGithub(t, ghOpts = {}, appOpts = {}) {
  const gh = await startMockGithub(ghOpts);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-gh-'));
  const app = await createApp({
    dataDir,
    tokenStore: createSafeStorageTokenStore(null, dataDir),
    appVersion: '0.1.0-test',
    providerOverrides: { github: gh.endpoints },
    ...appOpts,
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  app.setConfig({ ...app.getConfig(), authProvider: 'github', oidcClientId: CLIENT_ID, port });
  t.after(async () => { await app.close(); await gh.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { app, gh, base, port, dataDir };
}

const post = (base, path, body, headers = {}) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const authed = (cookie, opts = {}) => ({ headers: { cookie, ...(opts.headers || {}) }, ...opts });

test('GitHub: OAuth フローでログインできる（PKCE + state）', async (t) => {
  const { base, gh } = await setupGithub(t);
  const { cookie, finalStatus } = await doLoginFlow(base, null);
  assert.equal(finalStatus, 302);
  assert.ok(cookie);
  const me = await fetch(`${base}/api/me`, authed(cookie));
  assert.equal(me.status, 200);
  const j = await me.json();
  assert.equal(j.user.sub, '42');
  assert.equal(j.user.preferred_username, 'mockuser');
  // authorize に PKCE S256 と scope が付いている
  assert.equal(gh.state.lastAuthParams.code_challenge_method, 'S256');
  assert.ok(gh.state.lastAuthParams.code_challenge);
  assert.equal(gh.state.lastAuthParams.scope, 'read:user user:email');
  // token リクエストに code_verifier が含まれる
  assert.ok(gh.state.tokenRequests[0].code_verifier);
});

test('GitHub: Client Secret が token リクエストに含まれる', async (t) => {
  const { base, gh } = await setupGithub(t, { expectedSecret: SECRET });
  // /api/setup（未認証）で provider+secret を登録
  await post(base, '/api/setup', { provider: 'github', clientId: CLIENT_ID, clientSecret: SECRET });
  const { cookie, finalStatus } = await doLoginFlow(base, null);
  assert.equal(finalStatus, 302);
  assert.ok(cookie);
  assert.equal(gh.state.tokenRequests[0].client_secret, SECRET);
});

test('GitHub: 不正な Client Secret ではログイン失敗', async (t) => {
  const { base } = await setupGithub(t, { expectedSecret: SECRET });
  // シークレット未設定 or 誤った値 → token endpoint が拒否
  await post(base, '/api/setup', { provider: 'github', clientId: CLIENT_ID });
  let r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const cb1 = (await fetch(r.headers.get('location'), { redirect: 'manual' })).headers.get('location');
  const r3 = await fetch(cb1, { redirect: 'manual' });
  assert.equal(r3.status, 401);
  assert.equal(r3.headers.get('set-cookie'), null);
});

test('OIDC confidential client: 正しい Secret でログイン成功・誤りで失敗', async (t) => {
  const { base, provider } = await setupOidc(t, { expectedSecret: SECRET });
  // まずシークレット無しで失敗を確認
  await post(base, '/api/setup', { provider: 'custom', oidcIssuer: provider.issuer, oidcClientId: CLIENT_ID });
  let r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  let cb = (await fetch(r.headers.get('location'), { redirect: 'manual' })).headers.get('location');
  let r3 = await fetch(cb, { redirect: 'manual' });
  assert.equal(r3.status, 401);
  // 正しいシークレットを設定して再試行
  await post(base, '/api/setup', { provider: 'custom', oidcIssuer: provider.issuer, oidcClientId: CLIENT_ID, clientSecret: SECRET });
  const { cookie, finalStatus } = await doLoginFlow(base, null);
  assert.equal(finalStatus, 302);
  assert.ok(cookie);
  const me = await fetch(`${base}/api/me`, authed(cookie));
  assert.equal(me.status, 200);
});

test('シークレットは config.json・API・ログに平文で出ない', async (t) => {
  const { base, app, dataDir } = await setupOidc(t);
  const { cookie } = await doLoginFlow(base, null);
  await post(base, '/api/auth/config', { provider: 'custom', clientId: CLIENT_ID, clientSecret: SECRET }, { cookie, origin: 'http://127.0.0.1' });
  // config.json に平文なし
  const cfgRaw = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8');
  assert.ok(!cfgRaw.includes(SECRET), 'plaintext secret in config.json');
  // secrets.enc.json にも平文なし（暗号化されている）
  const secFile = path.join(dataDir, 'secrets.enc.json');
  assert.ok(fs.existsSync(secFile));
  const secRaw = fs.readFileSync(secFile, 'utf8');
  assert.ok(!secRaw.includes(SECRET), 'plaintext secret in secrets.enc.json');
  // API レスポンスにシークレットなし
  for (const p of ['/api/config/public', '/api/settings', '/api/auth/config']) {
    const j = await (await fetch(`${base}${p}`, authed(cookie))).json();
    assert.ok(!JSON.stringify(j).includes(SECRET), `secret leaked in ${p}`);
  }
  // ログにシークレットなし
  const logs = app.bds.logs.map((l) => l.text).join('\n');
  assert.ok(!logs.includes(SECRET), 'secret leaked in logs');
});

test('シークレットは再起動後も復号されて使える・hasSecret は true', async (t) => {
  const provider = await startMockProvider({ expectedSecret: SECRET });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-sec-'));
  const tokenStore = createSafeStorageTokenStore(null, dataDir);
  const app1 = await createApp({ dataDir, tokenStore, appVersion: 't' });
  const { port } = await app1.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  // 未認証 setup で secret 登録
  await post(base, '/api/setup', { provider: 'custom', issuer: provider.issuer, clientId: CLIENT_ID, clientSecret: SECRET });
  await app1.close();
  // 再起動（同じ dataDir + tokenStore）
  const app2 = await createApp({ dataDir, tokenStore, appVersion: 't' });
  const { port: port2 } = await app2.listen(0, '127.0.0.1');
  // redirect_uri は cfg.port を使うため実ポートに合わせる
  app2.setConfig({ ...app2.getConfig(), port: port2 });
  const base2 = `http://127.0.0.1:${port2}`;
  t.after(async () => { await app2.close(); await provider.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  // public config で hasSecret=true（値は見えない）
  const pub = await (await fetch(`${base2}/api/config/public`)).json();
  assert.equal(pub.auth.hasSecret, true);
  assert.ok(!JSON.stringify(pub).includes(SECRET));
  // ログインで secret が実際に使われる
  const { cookie, finalStatus } = await doLoginFlow(base2, null);
  assert.equal(finalStatus, 302);
  assert.ok(cookie);
});

test('プロバイダープリセット: issuer 解決と tenant 検証', async (t) => {
  const { base, app } = await setupOidc(t);
  // 認証設定の変更は既存セッションを破棄するため、未認証の /api/setup 経由で検証する
  const save = (body) => post(base, '/api/setup', body);
  // Google: issuer は固定値
  await save({ provider: 'google', clientId: 'g-client' });
  assert.equal(app.getConfig().authProvider, 'google');
  const pub1 = await (await fetch(`${base}/api/config/public`)).json();
  assert.equal(pub1.config.oidcIssuer, 'https://accounts.google.com');
  // Microsoft: tenant から issuer を構築、不正 tenant は拒否
  await save({ provider: 'microsoft', clientId: 'ms-client', tenant: 'my-tenant.onmicrosoft.com' });
  const pub2 = await (await fetch(`${base}/api/config/public`)).json();
  assert.equal(pub2.config.oidcIssuer, 'https://login.microsoftonline.com/my-tenant.onmicrosoft.com/v2.0');
  await save({ provider: 'microsoft', clientId: 'ms-client', tenant: 'evil.com/path?x=1' });
  assert.equal(app.getConfig().oidcTenant, 'my-tenant.onmicrosoft.com'); // 不正値は維持
  // GitHub: issuer 不要で configured
  await save({ provider: 'github', clientId: 'gh-client' });
  const pub3 = await (await fetch(`${base}/api/config/public`)).json();
  assert.equal(pub3.config.oidcConfigured, true);
  assert.equal(pub3.auth.kind, 'oauth');
  // 不正プロバイダーは拒否
  const bad = await save({ provider: 'evilcorp' });
  assert.equal(bad.status, 400);
});

test('認証設定削除: DELETE で設定とシークレットが消えセッションも破棄', async (t) => {
  const { base, app } = await setupOidc(t);
  // 未認証 setup で secret 登録（設定変更はセッションを破棄するため先に行う）
  await post(base, '/api/setup', { provider: 'custom', clientId: CLIENT_ID, clientSecret: SECRET });
  const { cookie } = await doLoginFlow(base, null);
  const del = await fetch(`${base}/api/auth/config`, { method: 'DELETE', headers: { cookie, origin: 'http://127.0.0.1' } });
  assert.equal(del.status, 200);
  const j = await del.json();
  assert.equal(j.auth.hasSecret, false);
  assert.equal(j.auth.configured, false);
  // 既存セッションは破棄される
  const me = await fetch(`${base}/api/me`, authed(cookie));
  assert.equal(me.status, 401);
  // secrets.enc.json のキーも消えている
  const secFile = path.join(app.dataDir, 'secrets.enc.json');
  if (fs.existsSync(secFile)) assert.ok(!fs.readFileSync(secFile, 'utf8').includes('oidcClientSecret'));
});

test('接続テスト: OIDC discovery と OAuth 到達性', async (t) => {
  const { base } = await setupOidc(t);
  const { cookie } = await doLoginFlow(base, null);
  const r1 = await post(base, '/api/auth/test', {}, { cookie, origin: 'http://127.0.0.1' });
  const j1 = await r1.json();
  assert.equal(j1.ok, true);
  assert.equal(j1.provider, 'custom');
});

test('シークレット保存: ストレージ利用不可なら安全に失敗（503）', async (t) => {
  const { base } = await setupOidc(t, {}, { secretStore: createUnavailableSecretStore() });
  // 未認証 setup でも secret 保存は拒否される
  const r = await post(base, '/api/setup', { provider: 'custom', clientId: CLIENT_ID, clientSecret: SECRET });
  assert.equal(r.status, 503);
  const j = await r.json();
  assert.equal(j.code, 'secretUnavailable');
});

test('GitHub: state 不一致は拒否', async (t) => {
  const { base } = await setupGithub(t);
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authUrl = r.headers.get('location');
  const r2 = await fetch(authUrl, { redirect: 'manual' });
  const cb = r2.headers.get('location');
  const bad = cb.replace(/state=[^&]+/, 'state=forged');
  const r3 = await fetch(bad, { redirect: 'manual' });
  assert.equal(r3.status, 401);
});
