// クラウド設定同期 PoC（ローカルモック）のテスト
// 実行: npm run build && node --test tests/cloud-sync-poc.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const {
  createCloudSyncClient,
  pickSyncable,
  mergeRemoteSettings,
} = await import('../dist/server/cloudSync.js');

/**
 * インメモリのローカルモッククラウドサーバーを起動する。
 * 実際の Supabase / 外部 OAuth / 本番 DB は一切使用しない。
 */
async function startMockCloudServer() {
  const users = new Map([
    ['mock-user@example.invalid', { password: 'mock-password-only', userId: 'u-mock-1' }],
    ['mock-user-b@example.invalid', { password: 'mock-password-b', userId: 'u-mock-2' }],
  ]);
  const tokens = new Map(); // token -> userId
  const store = new Map();  // userId -> { revision, updatedAt, deviceId, settings }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = null;
    if (raw) {
      try { body = JSON.parse(raw); } catch { return send(400, { error: 'invalid json' }); }
    }

    if (req.method === 'POST' && url.pathname === '/auth/login') {
      const user = users.get(body?.email);
      if (!user || user.password !== body?.password) {
        return send(401, { error: 'invalid credentials' });
      }
      const token = `mock-tok-${user.userId}-${Date.now()}`;
      tokens.set(token, user.userId);
      return send(200, { accessToken: token, userId: user.userId });
    }

    // 以降は Bearer トークン必須
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const userId = tokens.get(token);
    if (!userId) return send(401, { error: 'unauthorized' });

    if (req.method === 'GET' && url.pathname === '/sync/settings') {
      const doc = store.get(userId);
      if (!doc) return send(404, { error: 'not found' });
      return send(200, doc);
    }

    if (req.method === 'PUT' && url.pathname === '/sync/settings') {
      const current = store.get(userId) || null;
      const currentRev = current ? current.revision : null;
      if ((body?.baseRevision ?? null) !== currentRev) {
        return send(409, { error: 'conflict', doc: current });
      }
      const next = {
        revision: (currentRev || 0) + 1,
        updatedAt: Date.now(),
        deviceId: body?.deviceId || null,
        settings: body?.settings || {},
      };
      store.set(userId, next);
      return send(200, next);
    }

    return send(404, { error: 'unknown route' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function makeTransport(baseUrl) {
  return async (method, path, body, accessToken) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    return { status: res.status, data };
  };
}

test('クラウド同期PoC: 仮ログイン・保存/取得・2端末同期・競合検出・オフライン動作', async (t) => {
  const mock = await startMockCloudServer();
  t.after(() => mock.close());

  // 1. 仮アカウントでログイン（モック）
  const loginRes = await fetch(`${mock.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'mock-user@example.invalid', password: 'mock-password-only' }),
  });
  assert.equal(loginRes.status, 200);
  const { accessToken } = await loginRes.json();
  assert.ok(accessToken);

  const transport = makeTransport(mock.baseUrl);
  const getAccessToken = async () => accessToken;

  const clientA = createCloudSyncClient({ deviceId: 'device-A', transport, getAccessToken });
  const clientB = createCloudSyncClient({ deviceId: 'device-B', transport, getAccessToken });

  // 2. 秘密情報が SYNCABLE_KEYS で除外されること
  const localA = {
    mcPort: 25565,
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    geminiApiKey: 'SECRET_SHOULD_NOT_SYNC',
    password: 'SECRET_PASSWORD',
  };
  const syncPayload = pickSyncable(localA);
  assert.equal('geminiApiKey' in syncPayload, false);
  assert.equal('password' in syncPayload, false);

  // 3. 端末A: 設定を保存 (baseRevision: null -> revision: 1)
  const push1 = await clientA.push(localA, null);
  assert.equal(push1.ok, true);
  assert.equal(push1.doc?.revision, 1);
  assert.equal('geminiApiKey' in (push1.doc?.settings || {}), false);

  // 4. 端末B: 同じ設定を取得してローカルへマージ（2端末間同期）
  const pullB = await clientB.pull();
  assert.equal(pullB.ok, true);
  assert.equal(pullB.doc?.revision, 1);
  const localB = mergeRemoteSettings({ mcPort: 19132, localSecret: 'keep-me' }, pullB.doc?.settings);
  assert.equal(localB.mcPort, 25565);
  assert.equal(localB.provider, 'gemini');
  assert.equal(localB.localSecret, 'keep-me');

  // 5. 競合検出: 端末A・端末B ともに revision=1 を前提に更新し、後の更新が conflict=true になる
  const pushA2 = await clientA.push({ ...localA, model: 'gemini-2.5-pro' }, 1);
  assert.equal(pushA2.ok, true);
  assert.equal(pushA2.doc?.revision, 2);

  const pushB2 = await clientB.push({ ...localB, model: 'gpt-4o' }, 1);
  assert.equal(pushB2.ok, false);
  assert.equal(pushB2.conflict, true);
  assert.equal(pushB2.doc?.revision, 2);
  assert.equal(pushB2.doc?.settings.model, 'gemini-2.5-pro');

  // 6. オフライン時は offline: true を返し、ローカル設定で継続できる
  const offlineClient = createCloudSyncClient({
    deviceId: 'device-offline',
    getAccessToken,
    transport: async () => { throw new Error('ECONNREFUSED'); },
  });
  const offlinePull = await offlineClient.pull();
  assert.equal(offlinePull.ok, false);
  assert.equal(offlinePull.offline, true);
  const offlinePush = await offlineClient.push(localA, 2);
  assert.equal(offlinePush.ok, false);
  assert.equal(offlinePush.offline, true);
  assert.equal(localA.mcPort, 25565);
});

test('クラウド同期PoC: revision競合時にサーバー・ローカル双方のデータが消失しない', async (t) => {
  const mock = await startMockCloudServer();
  t.after(() => mock.close());

  const loginRes = await fetch(`${mock.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'mock-user@example.invalid', password: 'mock-password-only' }),
  });
  const { accessToken } = await loginRes.json();
  const transport = makeTransport(mock.baseUrl);
  const getAccessToken = async () => accessToken;

  const clientA = createCloudSyncClient({ deviceId: 'dev-A', transport, getAccessToken });
  const clientB = createCloudSyncClient({ deviceId: 'dev-B', transport, getAccessToken });

  // 初期設定 (rev 1)
  await clientA.push({ mcPort: 25565, provider: 'gemini', model: 'gemini-2.5-flash', animationsEnabled: true }, null);

  // 端末Aが先に更新 (rev 1 -> rev 2): provider / model を変更
  const resA = await clientA.push({
    mcPort: 25565,
    provider: 'groq',
    model: 'llama-3.3-70b',
    animationsEnabled: true,
    mcHost: 'secret.example.invalid',
    rconPassword: 'SECRET_RCON_PASSWORD',
    refreshToken: 'SECRET_REFRESH_TOKEN',
  }, 1);
  assert.equal(resA.ok, true);
  assert.equal(resA.doc?.revision, 2);
  // サーバー接続先や秘密情報は同期されない
  assert.equal('mcHost' in (resA.doc?.settings || {}), false);
  assert.equal('rconPassword' in (resA.doc?.settings || {}), false);
  assert.equal('refreshToken' in (resA.doc?.settings || {}), false);

  // 端末Bが古い rev 1 のままローカル変更 (reducedMotion=true) を push → 競合検出
  const localB = { mcPort: 25565, provider: 'gemini', model: 'gemini-2.5-flash', animationsEnabled: true, reducedMotion: true };
  const conflictRes = await clientB.push(localB, 1);
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.conflict, true);
  assert.equal(conflictRes.doc?.revision, 2);

  // サーバー側データ(rev 2)は上書き・消失していないこと
  const serverLatest = await clientA.pull();
  assert.equal(serverLatest.doc?.revision, 2);
  assert.equal(serverLatest.doc?.settings.provider, 'groq');
  assert.equal(serverLatest.doc?.settings.model, 'llama-3.3-70b');

  // 端末Bのローカル未同期変更(reducedMotion=true)も破壊されず保持されていること
  assert.equal(localB.reducedMotion, true);

  // サーバー最新設定を取り込んだ上で端末Bの変更を合成し、baseRevision=2 で再送できること
  const merged = mergeRemoteSettings(localB, conflictRes.doc?.settings);
  merged.reducedMotion = true;
  const resolvedRes = await clientB.push(merged, conflictRes.doc?.revision ?? 2);
  assert.equal(resolvedRes.ok, true);
  assert.equal(resolvedRes.doc?.revision, 3);
  assert.equal(resolvedRes.doc?.settings.provider, 'groq');
  assert.equal(resolvedRes.doc?.settings.reducedMotion, true);
});

test('クラウド同期PoC: ユーザーAとユーザーBで設定が完全に分離されている', async (t) => {
  const mock = await startMockCloudServer();
  t.after(() => mock.close());

  const login = async (email, password) => {
    const res = await fetch(`${mock.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    return (await res.json()).accessToken;
  };
  const tokenA = await login('mock-user@example.invalid', 'mock-password-only');
  const tokenB = await login('mock-user-b@example.invalid', 'mock-password-b');
  const transport = makeTransport(mock.baseUrl);

  const clientA = createCloudSyncClient({ deviceId: 'uA-dev', transport, getAccessToken: async () => tokenA });
  const clientB = createCloudSyncClient({ deviceId: 'uB-dev', transport, getAccessToken: async () => tokenB });

  // ユーザーAが設定を保存
  const saveA = await clientA.push({ mcPort: 25565, username: 'PlayerA' }, null);
  assert.equal(saveA.ok, true);

  // ユーザーBが取得してもユーザーAの設定は見えない（未作成扱い）
  const pullB = await clientB.pull();
  assert.equal(pullB.ok, true);
  assert.equal(pullB.doc, null);

  // ユーザーBが保存してもユーザーAの設定は上書きされない
  const saveB = await clientB.push({ mcPort: 25577, username: 'PlayerB' }, null);
  assert.equal(saveB.ok, true);

  const pullAAfter = await clientA.pull();
  assert.equal(pullAAfter.doc?.settings.username, 'PlayerA');
  assert.equal(pullAAfter.doc?.settings.mcPort, 25565);
});
