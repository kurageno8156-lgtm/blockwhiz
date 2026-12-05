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

test('旧形式 sessions.enc.json は読み込み時に新形式へ原子的に移行される', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-mig-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const tokenStore = createSafeStorageTokenStore(null, dataDir);
  const persistFile = path.join(dataDir, 'sessions.enc.json');
  const now = Date.now();
  const mkLegacy = (sid, sub, name, at, rt) => ({
    sid,
    claims: { sub, name, email: `${sub}@example.com`, preferred_username: sub },
    tokens: undefined, createdAt: now, expiresAt: now + 3600e3,
    enc: JSON.stringify(tokenStore.encrypt(JSON.stringify({ access_token: at, refresh_token: rt, expires_in: 3600 }))),
  });
  // 旧形式2件 + 新形式1件の混在ファイルを用意
  const { SessionStore } = await import('../src/session.mjs');
  const seed = new SessionStore({ tokenStore, persistFile: path.join(dataDir, 'seed.enc.json') });
  seed.createSession({ sub: 'newfmt-user' }, { access_token: 'new-at' });
  const newFmtRaw = JSON.parse(fs.readFileSync(path.join(dataDir, 'seed.enc.json'), 'utf8')).sessions;
  const newFmtEntry = Object.values(newFmtRaw)[0];
  fs.writeFileSync(persistFile, JSON.stringify({
    sessions: {
      'legacy-1': mkLegacy('legacy-1', 'legacy-user', 'Legacy One', 'old-at-1', 'old-rt-1'),
      'legacy-2': mkLegacy('legacy-2', 'legacy-user2', 'Legacy Two', 'old-at-2', 'old-rt-2'),
      [newFmtEntry.sid]: newFmtEntry,
    },
  }), { mode: 0o600 });

  // 読み込み → 旧形式を検出して新形式へ原子的に書き戻す
  const ss = new SessionStore({ tokenStore, persistFile });
  assert.equal(ss.sessions.size, 3, 'all sessions preserved');
  // 移行後のファイルに平文の機密情報が残らない
  const migrated = fs.readFileSync(persistFile, 'utf8');
  for (const leak of ['legacy-user', 'Legacy One', 'legacy-user2', 'Legacy Two', 'old-at-1', 'old-rt-1', 'old-at-2', 'old-rt-2', 'newfmt-user', 'new-at']) {
    assert.ok(!migrated.includes(leak), `plaintext leaked after migration: ${leak}`);
  }
  // tmp ファイルが残っていない（アトミック完了）
  assert.deepEqual(fs.readdirSync(dataDir).filter((f) => f.includes('sessions.enc.json.tmp')), []);
  // セッションは有効なまま（sid で取得可能・claims/tokens 復元済み）
  const s1 = ss.sessions.get('legacy-1');
  assert.equal(s1.claims.sub, 'legacy-user');
  assert.equal(s1.tokens.access_token, 'old-at-1');
  // 再読み込みしても新形式として読める
  const ss2 = new SessionStore({ tokenStore, persistFile });
  assert.equal(ss2.sessions.get('legacy-1').claims.name, 'Legacy One');
  assert.equal(ss2.sessions.get('legacy-2').tokens.refresh_token, 'old-rt-2');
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
