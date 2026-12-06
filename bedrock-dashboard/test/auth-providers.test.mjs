// 認証プロバイダー機能のテスト。モックプロバイダーのみ使用（外部接続なし）。
// ファイル AES ストアは allowFileSecretStore で明示有効化（本番 Electron は safeStorage）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.mjs';
import { startMockProvider, startMockGithub, doLoginFlow } from './mock-oidc.mjs';
import { createSafeStorageTokenStore } from '../src/tokens.mjs';
import { createUnavailableSecretStore } from '../src/secrets.mjs';
import { resolveAuth, effectiveIssuer } from '../src/providers.mjs';
import { applyConfigPatch, DEFAULT_CONFIG } from '../src/config.mjs';

const CLIENT_ID = 'test-client';
const SECRET = 'unit-test-secret-9f8e7d';

// OIDC モック + アプリ。setupBody を /api/setup で初期設定する（未設定時のみ許可）。
async function setupOidc(t, providerOpts = {}, appOpts = {}, setupBody = null) {
  const provider = await startMockProvider(providerOpts);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-prov-'));
  const tokenStore = createSafeStorageTokenStore(null, dataDir);
  const app = await createApp({
    dataDir,
    tokenStore,
    allowFileSecretStore: true,
    appVersion: '0.1.0-test',
    ...appOpts,
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  app.setConfig({ ...app.getConfig(), port }); // redirect_uri は cfg.port を使う
  if (setupBody !== null) {
    const r = await post(base, '/api/setup', { provider: 'custom', issuer: provider.issuer, clientId: CLIENT_ID, ...setupBody });
    assert.equal(r.status, 200, `setup failed: ${r.status}`);
  }
  t.after(async () => { await app.close(); await provider.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { app, provider, base, port, dataDir };
}

async function setupGithub(t, ghOpts = {}, appOpts = {}, setupBody = null) {
  const gh = await startMockGithub(ghOpts);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-gh-'));
  const tokenStore = createSafeStorageTokenStore(null, dataDir);
  const app = await createApp({
    dataDir,
    tokenStore,
    allowFileSecretStore: true,
    appVersion: '0.1.0-test',
    providerOverrides: { github: gh.endpoints },
    ...appOpts,
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  app.setConfig({ ...app.getConfig(), port });
  if (setupBody !== null) {
    const r = await post(base, '/api/setup', { provider: 'github', clientId: CLIENT_ID, ...setupBody });
    assert.equal(r.status, 200, `setup failed: ${r.status}`);
  }
  t.after(async () => { await app.close(); await gh.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { app, gh, base, port, dataDir };
}

const post = (base, path, body, headers = {}) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const authed = (cookie, opts = {}) => ({ headers: { cookie, ...(opts.headers || {}) }, ...opts });

test('GitHub: OAuth フローでログインできる（PKCE + state）', async (t) => {
  const { base, gh } = await setupGithub(t, {}, {}, {});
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
  const { base, gh } = await setupGithub(t, { expectedSecret: SECRET }, {}, { clientSecret: SECRET });
  const { cookie, finalStatus } = await doLoginFlow(base, null);
  assert.equal(finalStatus, 302);
  assert.ok(cookie);
  assert.equal(gh.state.tokenRequests[0].client_secret, SECRET);
});

test('GitHub: 不正な Client Secret ではログイン失敗', async (t) => {
  const { base } = await setupGithub(t, { expectedSecret: SECRET }, {}, {});
  // シークレット未設定 → token endpoint が拒否
  let r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const cb1 = (await fetch(r.headers.get('location'), { redirect: 'manual' })).headers.get('location');
  const r3 = await fetch(cb1, { redirect: 'manual' });
  // ブラウザ向けにログイン画面へリダイレクトし、ステージ別エラーコードを返す
  assert.equal(r3.status, 302);
  assert.match(r3.headers.get('location') || '', /\/\?login_error=tokenExchangeFailed/);
  assert.equal(r3.headers.get('set-cookie'), null);
});

test('OIDC confidential client: 誤った Secret は拒否・正しい Secret は初期設定で成功', async (t) => {
  const provider = await startMockProvider({ expectedSecret: SECRET });
  const mk = async (secret) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-conf-'));
    const tokenStore = createSafeStorageTokenStore(null, dataDir);
    const app = await createApp({ dataDir, tokenStore, allowFileSecretStore: true, appVersion: 't' });
    const { port } = await app.listen(0, '127.0.0.1');
    app.setConfig({ ...app.getConfig(), port });
    const base = `http://127.0.0.1:${port}`;
    await post(base, '/api/setup', { provider: 'custom', issuer: provider.issuer, clientId: CLIENT_ID, clientSecret: secret });
    return { app, base, dataDir };
  };
  t.after(() => provider.close());
  // 誤ったシークレット → token endpoint が拒否
  const bad = await mk('wrong-secret-value');
  t.after(async () => { await bad.app.close(); fs.rmSync(bad.dataDir, { recursive: true, force: true }); });
  let r = await fetch(`${bad.base}/auth/login`, { redirect: 'manual' });
  let cb = (await fetch(r.headers.get('location'), { redirect: 'manual' })).headers.get('location');
  let r3 = await fetch(cb, { redirect: 'manual' });
  assert.equal(r3.status, 302);
  assert.match(r3.headers.get('location') || '', /login_error=tokenExchangeFailed/);
  // 正しいシークレットを初期設定に含める → 成功
  const good = await mk(SECRET);
  t.after(async () => { await good.app.close(); fs.rmSync(good.dataDir, { recursive: true, force: true }); });
  const { cookie, finalStatus } = await doLoginFlow(good.base, null);
  assert.equal(finalStatus, 302);
  assert.ok(cookie);
  const me = await fetch(`${good.base}/api/me`, authed(cookie));
  assert.equal(me.status, 200);
});

test('シークレットは config.json・API・ログに平文で出ない', async (t) => {
  const { base, app, dataDir } = await setupOidc(t, {}, {}, {});
  const { cookie } = await doLoginFlow(base, null);
  // 認証設定の変更はセッションを破棄するため、変更後に再ログインする
  const ch = await post(base, '/api/auth/config', { clientSecret: SECRET }, { cookie, origin: 'http://127.0.0.1' });
  assert.equal(ch.status, 200);
  const { cookie: cookie2 } = await doLoginFlow(base, null);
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
    const r = await fetch(`${base}${p}`, authed(cookie2));
    assert.equal(r.status, 200, `${p} should be 200`);
    const j = await r.json();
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
  const mkApp = () => createApp({ dataDir, tokenStore, allowFileSecretStore: true, appVersion: 't' });
  const app1 = await mkApp();
  const { port } = await app1.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  // 未認証 setup で secret 登録（未設定状態なので許可される）
  const s = await post(base, '/api/setup', { provider: 'custom', issuer: provider.issuer, clientId: CLIENT_ID, clientSecret: SECRET });
  assert.equal(s.status, 200);
  await app1.close();
  // 再起動（同じ dataDir。tokenStore は同じ鍵ファイルを読む）
  const app2 = await mkApp();
  const { port: port2 } = await app2.listen(0, '127.0.0.1');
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

test('プロバイダープリセット: issuer 解決と tenant 検証（単体）', () => {
  const base = { ...DEFAULT_CONFIG, oidcClientId: 'cid' };
  // Google: issuer 固定
  let a = resolveAuth({ ...base, authProvider: 'google' });
  assert.equal(a.kind, 'oidc');
  assert.equal(a.issuer, 'https://accounts.google.com');
  assert.equal(effectiveIssuer({ ...base, authProvider: 'google' }), 'https://accounts.google.com');
  // Microsoft: tenant → issuer。既定は organizations
  a = resolveAuth({ ...base, authProvider: 'microsoft' });
  assert.equal(a.issuer, 'https://login.microsoftonline.com/organizations/v2.0');
  a = resolveAuth({ ...base, authProvider: 'microsoft', oidcTenant: 'my-tenant.onmicrosoft.com' });
  assert.equal(a.issuer, 'https://login.microsoftonline.com/my-tenant.onmicrosoft.com/v2.0');
  // 不正 tenant は既定値にフォールバック（URL インジェクション不可）
  a = resolveAuth({ ...base, authProvider: 'microsoft', oidcTenant: 'evil.com/path?x=1' });
  assert.equal(a.issuer, 'https://login.microsoftonline.com/organizations/v2.0');
  // GitHub: OAuth kind、issuer なし
  a = resolveAuth({ ...base, authProvider: 'github' });
  assert.equal(a.kind, 'oauth');
  assert.equal(effectiveIssuer({ ...base, authProvider: 'github' }), '');
  // custom: cfg.oidcIssuer をそのまま使う
  a = resolveAuth({ ...base, authProvider: 'custom', oidcIssuer: 'https://idp.example.com' });
  assert.equal(a.issuer, 'https://idp.example.com');
  // 未知プロバイダーは custom にフォールバック
  a = resolveAuth({ ...base, authProvider: 'evilcorp' });
  assert.equal(a.provider, 'custom');
  // applyConfigPatch: 不正 tenant は既存値を維持
  const patched = applyConfigPatch({ ...base, authProvider: 'microsoft', oidcTenant: 'organizations' }, { oidcTenant: 'evil.com/path' });
  assert.equal(patched.oidcTenant, 'organizations');
});

test('/api/setup: 未設定時のみ初期設定可・設定済みは 401・プリセット解決', async (t) => {
  const { base, app } = await setupOidc(t, {}, {}, null); // 自動 setup なし
  const save = (body) => post(base, '/api/setup', body);
  // 未設定: Google プリセットを初期設定できる
  let r = await save({ provider: 'google', clientId: 'g-client' });
  assert.equal(r.status, 200);
  assert.equal(app.getConfig().authProvider, 'google');
  let pub = await (await fetch(`${base}/api/config/public`)).json();
  assert.equal(pub.config.oidcIssuer, 'https://accounts.google.com');
  // 設定済み: 無認証の /api/setup POST は拒否（issuer 差し替え防止）
  r = await save({ provider: 'custom', issuer: 'https://evil.example.com', clientId: 'x' });
  assert.equal(r.status, 401);
  assert.equal(app.getConfig().authProvider, 'google'); // 変更されていない
});

test('認証設定削除: DELETE で設定とシークレットが消えセッションも破棄', async (t) => {
  const { base, app } = await setupOidc(t, {}, {}, { clientSecret: SECRET });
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
  const { base } = await setupOidc(t, {}, {}, {});
  const { cookie } = await doLoginFlow(base, null);
  const r1 = await post(base, '/api/auth/test', {}, { cookie, origin: 'http://127.0.0.1' });
  const j1 = await r1.json();
  assert.equal(j1.ok, true);
  assert.equal(j1.provider, 'custom');
});

test('シークレット保存: ストレージ利用不可なら安全に失敗（503）', async (t) => {
  const provider = await startMockProvider();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-nostore-'));
  const app = await createApp({ dataDir, secretStore: createUnavailableSecretStore(), appVersion: 't' });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => { await app.close(); await provider.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const r = await post(base, '/api/setup', { provider: 'custom', issuer: provider.issuer, clientId: CLIENT_ID, clientSecret: SECRET });
  assert.equal(r.status, 503);
  const j = await r.json();
  assert.equal(j.code, 'secretUnavailable');
});

test('シークレット保存: 既定（allowFileSecretStore なし）は利用不可でフェイルクローズ', async (t) => {
  // node src/run.mjs と同じ既定経路。OS 暗号化相当が無い環境では Secret を保存しない。
  const provider = await startMockProvider();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-default-'));
  const app = await createApp({ dataDir, appVersion: 't' });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => { await app.close(); await provider.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const pub = await (await fetch(`${base}/api/config/public`)).json();
  assert.equal(pub.auth.secretStorageAvailable, false);
  const r = await post(base, '/api/setup', { provider: 'custom', issuer: provider.issuer, clientId: CLIENT_ID, clientSecret: SECRET });
  assert.equal(r.status, 503);
  assert.ok(!fs.existsSync(path.join(dataDir, 'secrets.enc.json')), 'secret file must not be created');
});

test('鍵欠損・暗号文破損時は hasSecret=false でログインが安全に失敗', async (t) => {
  const provider = await startMockProvider({ expectedSecret: SECRET });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-keyloss-'));
  const tokenStore = createSafeStorageTokenStore(null, dataDir);
  const app = await createApp({ dataDir, tokenStore, allowFileSecretStore: true, appVersion: 't' });
  const { port } = await app.listen(0, '127.0.0.1');
  app.setConfig({ ...app.getConfig(), port });
  const base = `http://127.0.0.1:${port}`;
  await post(base, '/api/setup', { provider: 'custom', issuer: provider.issuer, clientId: CLIENT_ID, clientSecret: SECRET });
  // tokens.key を削除 → 既存暗号文は復号不可
  fs.rmSync(path.join(dataDir, 'tokens.key'));
  // 新しい tokenStore（新鍵）で再起動を模倣
  await app.close();
  const app2 = await createApp({ dataDir, tokenStore: createSafeStorageTokenStore(null, dataDir), allowFileSecretStore: true, appVersion: 't' });
  const { port: p2 } = await app2.listen(0, '127.0.0.1');
  app2.setConfig({ ...app2.getConfig(), port: p2 });
  const base2 = `http://127.0.0.1:${p2}`;
  t.after(async () => { await app2.close(); await provider.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const pub = await (await fetch(`${base2}/api/config/public`)).json();
  assert.equal(pub.auth.hasSecret, false, 'undecryptable secret must not report hasSecret');
  // ログインは token endpoint で拒否され安全に失敗（セッションは発行されない）
  const r = await fetch(`${base2}/auth/login`, { redirect: 'manual' });
  const cb = (await fetch(r.headers.get('location'), { redirect: 'manual' })).headers.get('location');
  const r3 = await fetch(cb, { redirect: 'manual' });
  assert.equal(r3.status, 302);
  assert.match(r3.headers.get('location') || '', /login_error=tokenExchangeFailed/);
  assert.equal(r3.headers.get('set-cookie'), null);
});

test('認証設定変更で既存セッションが無効化される', async (t) => {
  const { base } = await setupOidc(t, { expectedSecret: SECRET }, {}, { clientSecret: SECRET });
  const { cookie } = await doLoginFlow(base, null);
  assert.equal((await fetch(`${base}/api/me`, authed(cookie))).status, 200);
  // ログイン済みで clientId を変更 → セッション破棄
  const ch = await post(base, '/api/auth/config', { clientId: 'other-client' }, { cookie, origin: 'http://127.0.0.1' });
  assert.equal(ch.status, 200);
  assert.equal((await fetch(`${base}/api/me`, authed(cookie))).status, 401);
});

test('ログイン失敗時も Secret はログに漏れない', async (t) => {
  const WRONG = 'definitely-wrong-secret';
  const { base, app } = await setupOidc(t, { expectedSecret: SECRET }, {}, { clientSecret: WRONG });
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const cb = (await fetch(r.headers.get('location'), { redirect: 'manual' })).headers.get('location');
  const r3 = await fetch(cb, { redirect: 'manual' });
  assert.equal(r3.status, 302);
  assert.match(r3.headers.get('location') || '', /login_error=tokenExchangeFailed/);
  const logs = app.bds.logs.map((l) => l.text).join('\n');
  assert.ok(!logs.includes(WRONG), 'wrong secret leaked in logs');
  assert.ok(!logs.includes(SECRET), 'expected secret leaked in logs');
  // ステージ情報はログに残る（診断用・シークレットは含まない）
  assert.ok(logs.includes('stage=exchange'), 'stage info missing in logs');
});

test('GitHub: state 不一致は拒否', async (t) => {
  const { base } = await setupGithub(t, {}, {}, {});
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authUrl = r.headers.get('location');
  const r2 = await fetch(authUrl, { redirect: 'manual' });
  const cb = r2.headers.get('location');
  const bad = cb.replace(/state=[^&]+/, 'state=forged');
  const r3 = await fetch(bad, { redirect: 'manual' });
  assert.equal(r3.status, 302);
  assert.match(r3.headers.get('location') || '', /login_error=invalidState/);
});

test('ログイン失敗: ステージ別エラーコード（nonce 不一致→verify, provider error→providerDenied）', async (t) => {
  // nonce 不一致 → verify ステージで失敗
  const { base: base1 } = await setupOidc(t, { wrongNonce: true }, {}, {});
  const r1 = await fetch(`${base1}/auth/login`, { redirect: 'manual' });
  const cb1 = (await fetch(r1.headers.get('location'), { redirect: 'manual' })).headers.get('location');
  const r3 = await fetch(cb1, { redirect: 'manual' });
  assert.equal(r3.status, 302);
  assert.match(r3.headers.get('location') || '', /login_error=tokenVerifyFailed/);
  // プロバイダーからの error パラメータ → providerDenied
  const { base: base2 } = await setupOidc(t, {}, {}, {});
  const r4 = await fetch(`${base2}/auth/login`, { redirect: 'manual' });
  const authUrl = new URL(r4.headers.get('location'));
  const state = authUrl.searchParams.get('state');
  const r5 = await fetch(`${base2}/auth/callback?error=access_denied&state=${state}`, { redirect: 'manual' });
  assert.equal(r5.status, 302);
  assert.match(r5.headers.get('location') || '', /login_error=providerDenied/);
});

test('言語設定: /api/settings で lang を保存・取得できる', async (t) => {
  const { base } = await setupOidc(t, {}, {}, {});
  const { cookie } = await doLoginFlow(base, null);
  const save = await post(base, '/api/settings', { lang: 'en' }, { cookie, origin: 'http://127.0.0.1' });
  assert.equal(save.status, 200);
  const j = await save.json();
  assert.equal(j.config.lang, 'en');
  // 部分 PATCH: lang のみ送っても他設定は保持される
  const save2 = await post(base, '/api/settings', { lang: 'ja' }, { cookie, origin: 'http://127.0.0.1' });
  assert.equal((await save2.json()).config.lang, 'ja');
  // 不正値は ja にフォールバック
  const bad = await post(base, '/api/settings', { lang: 'fr' }, { cookie, origin: 'http://127.0.0.1' });
  assert.equal((await bad.json()).config.lang, 'ja');
});

test('GitHub: OIDC Discovery を呼ばず authorize へ直接リダイレクトする', async (t) => {
  const { base, gh } = await setupGithub(t, {}, {}, {});
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  const loc = r.headers.get('location') || '';
  // GitHub の authorize エンドポイントへ直接遷移（/.well-known/ への要求はない）
  assert.ok(loc.startsWith(gh.endpoints.authorize), `unexpected redirect: ${loc}`);
  assert.ok(!gh.state.requests.some(p => p.includes('well-known')),
    `discovery was called: ${gh.state.requests.join(',')}`);
});
