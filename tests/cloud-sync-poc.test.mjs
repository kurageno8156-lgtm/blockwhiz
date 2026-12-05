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
