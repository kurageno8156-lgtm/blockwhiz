// セッション永続化・鍵ファイルの安全性テスト。モックプロバイダーのみ使用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.mjs';
import { startMockProvider, doLoginFlow } from './mock-oidc.mjs';
import { createSafeStorageTokenStore } from '../src/tokens.mjs';
import { createUnavailableSecretStore } from '../src/secrets.mjs';

const CLIENT_ID = 'test-client';
const post = (base, p, body, headers = {}) => fetch(`${base}${p}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});

async function boot(t, { persistSessions, secretStore, providerOpts = {} } = {}) {
  const provider = await startMockProvider(providerOpts);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-sess-'));
  const tokenStore = createSafeStorageTokenStore(null, dataDir);
  const app = await createApp({
    dataDir, tokenStore, appVersion: 't',
    ...(persistSessions !== undefined ? { persistSessions } : {}),
    ...(secretStore ? { secretStore } : {}),
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  app.setConfig({ ...app.getConfig(), port });
  // 未設定状態で初期設定（clientId+issuer のみ、secret なし）
  const s = await post(base, '/api/setup', { provider: 'custom', issuer: provider.issuer, clientId: CLIENT_ID });
  assert.equal(s.status, 200);
  t.after(async () => { await app.close(); await provider.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { app, provider, base, dataDir, tokenStore };
}

test('セッションは暗号化されて保存され、再起動後も復号される', async (t) => {
  const { base, app, dataDir, tokenStore, provider } = await boot(t);
  const { cookie } = await doLoginFlow(base, null);
  assert.ok(cookie);
  const sessFile = path.join(dataDir, 'sessions.enc.json');
  assert.ok(fs.existsSync(sessFile), 'sessions.enc.json should exist');
  const raw = fs.readFileSync(sessFile, 'utf8');
  // bearer 資格情報・クレームが平文で残らない
  assert.ok(!raw.includes('mock-access-token'), 'access token leaked');
  assert.ok(!raw.includes('mock-refresh-token'), 'refresh token leaked');
  assert.ok(!raw.includes('user-123'), 'sub claim leaked');
  await app.close();
  // 再起動（同じ dataDir + 同じ鍵ファイル）
  const app2 = await createApp({ dataDir, tokenStore: createSafeStorageTokenStore(null, dataDir), appVersion: 't' });
  const { port: p2 } = await app2.listen(0, '127.0.0.1');
  const base2 = `http://127.0.0.1:${p2}`;
  t.after(async () => { await app2.close(); });
  const me = await fetch(`${base2}/api/me`, { headers: { cookie } });
  assert.equal(me.status, 200, 'session should survive restart');
  const j = await me.json();
  assert.equal(j.user.sub, 'user-123');
  void provider;
});

test('persistSessions:false ではセッションをディスクに残さない', async (t) => {
  const { base, app, dataDir } = await boot(t, { persistSessions: false });
  const { cookie } = await doLoginFlow(base, null);
  assert.ok(cookie);
  assert.ok(!fs.existsSync(path.join(dataDir, 'sessions.enc.json')), 'sessions.enc.json must not be created');
  // tokens.key も遅延生成のため未使用なら作られない
  await app.close();
  const app2 = await createApp({ dataDir, tokenStore: createSafeStorageTokenStore(null, dataDir), appVersion: 't', persistSessions: false });
  const { port: p2 } = await app2.listen(0, '127.0.0.1');
  const base2 = `http://127.0.0.1:${p2}`;
  t.after(async () => { await app2.close(); });
  const me = await fetch(`${base2}/api/me`, { headers: { cookie } });
  assert.equal(me.status, 401, 'session must not survive when persistence disabled');
});

test('safeStorage 相当が無い場合の安全側動作: secret 不可・session 非永続', async (t) => {
  // Electron で暗号化不可 → persistSessions:false + unavailable secretStore を再現
  const { base, dataDir } = await boot(t, { persistSessions: false, secretStore: createUnavailableSecretStore() });
  const pub = await (await fetch(`${base}/api/config/public`)).json();
  assert.equal(pub.auth.secretStorageAvailable, false);
  // secret 保存は認証済み API で 503（安全に失敗）
  const { cookie } = await doLoginFlow(base, null);
  const r = await post(base, '/api/auth/config', { clientSecret: 's' }, { cookie, origin: 'http://127.0.0.1' });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, 'secretUnavailable');
  assert.ok(!fs.existsSync(path.join(dataDir, 'sessions.enc.json')));
  assert.ok(!fs.existsSync(path.join(dataDir, 'secrets.enc.json')));
  assert.ok(cookie);
});

test('tokens.key が破損していても上書きせず安全に失敗する', async (t) => {
  const { base, app, dataDir, tokenStore } = await boot(t);
  await doLoginFlow(base, null);
  const keyFile = path.join(dataDir, 'tokens.key');
  assert.ok(fs.existsSync(keyFile));
  fs.writeFileSync(keyFile, 'not-a-valid-key');
  await app.close();
  // 新しい tokenStore で開く → 読み取り時に 'corrupt' で失敗（上書きしない）
  const ts2 = createSafeStorageTokenStore(null, dataDir);
  assert.throws(() => ts2.encrypt('x'), /corrupt/);
  // 鍵ファイルは破損したまま保持（既存データを更に失わない）
  assert.equal(fs.readFileSync(keyFile, 'utf8'), 'not-a-valid-key');
  // アプリは起動でき、セッションは復号失敗で破棄される（安全側）
  const app2 = await createApp({ dataDir, tokenStore: ts2, appVersion: 't' });
  const { port: p2 } = await app2.listen(0, '127.0.0.1');
  const base2 = `http://127.0.0.1:${p2}`;
  t.after(async () => { await app2.close(); });
  const pub = await (await fetch(`${base2}/api/config/public`)).json();
  assert.equal(pub.ok, true);
});

test('tokens.key はアトミックに生成され権限が制限される', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-key-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const ts = createSafeStorageTokenStore(null, dataDir);
  const enc = ts.encrypt('hello');
  const keyFile = path.join(dataDir, 'tokens.key');
  assert.ok(fs.existsSync(keyFile));
  assert.match(fs.readFileSync(keyFile, 'utf8').trim(), /^[0-9a-f]{64}$/);
  // tmp ファイルが残っていない
  assert.deepEqual(fs.readdirSync(dataDir).filter((f) => f.includes('.tmp')), []);
  // 復号できる
  assert.equal(ts.decrypt(enc), 'hello');
  if (process.platform !== 'win32') {
    const mode = fs.statSync(keyFile).mode & 0o777;
    assert.equal(mode, 0o600, `key file mode should be 0600, got ${mode.toString(8)}`);
  }
});

test('旧形式 sessions.enc.json（claims平文+tokens暗号化）を読める（移行互換）', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-mig-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const tokenStore = createSafeStorageTokenStore(null, dataDir);
  // 旧形式: enc は tokens のみ、claims は平文フィールド
  const sid = 'legacy-session-id';
  const now = Date.now();
  const enc = JSON.stringify(tokenStore.encrypt(JSON.stringify({ access_token: 'old-at', refresh_token: 'old-rt' })));
  fs.writeFileSync(path.join(dataDir, 'sessions.enc.json'), JSON.stringify({
    sessions: {
      [sid]: { sid, claims: { sub: 'legacy-user', name: 'Legacy' }, tokens: undefined, createdAt: now, expiresAt: now + 3600e3, enc },
    },
  }), { mode: 0o600 });
  const app = await createApp({ dataDir, tokenStore, appVersion: 't' });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => { await app.close(); });
  const me = await fetch(`${base}/api/me`, { headers: { cookie: `bd_session=${sid}` } });
  assert.equal(me.status, 200);
  const j = await me.json();
  assert.equal(j.user.sub, 'legacy-user');
  // 新規保存は新形式: claims も暗号化され平文で残らない
  const { SessionStore } = await import('../src/session.mjs');
  const ss = new SessionStore({ tokenStore, persistFile: path.join(dataDir, 'sessions2.enc.json') });
  ss.createSession({ sub: 'new-user', name: 'New' }, { access_token: 'at', refresh_token: 'rt' });
  const raw2 = fs.readFileSync(path.join(dataDir, 'sessions2.enc.json'), 'utf8');
  assert.ok(!raw2.includes('new-user'), 'claims leaked in new format');
  assert.ok(!raw2.includes('rt'), 'tokens leaked in new format');
  // 読み戻せる
  const ss2 = new SessionStore({ tokenStore, persistFile: path.join(dataDir, 'sessions2.enc.json') });
  const sids = [...ss2.sessions.keys()];
  assert.equal(ss2.sessions.get(sids[0]).claims.sub, 'new-user');
});

test('鍵欠損時は新鍵が生成され既存暗号文は復号不可（安全側）', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-keyloss-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const ts1 = createSafeStorageTokenStore(null, dataDir);
  const enc = ts1.encrypt('secret-data');
  fs.rmSync(path.join(dataDir, 'tokens.key'));
  const ts2 = createSafeStorageTokenStore(null, dataDir);
  // 新しい鍵が生成される
  assert.throws(() => ts2.decrypt(enc), /Unsupported state|unable to authenticate|decrypt/i);
  // 新しい平文は暗号化・復号できる
  assert.equal(ts2.decrypt(ts2.encrypt('new')), 'new');
});
