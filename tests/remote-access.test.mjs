// リモートアクセス（CRAFTMATE_WEB_BIND / CRAFTMATE_REMOTE_TOKEN）結合テスト
// 実行: npm run build && node tests/remote-access.test.mjs
// 実LAN公開は行わない。0.0.0.0 バインドはこのマシン自身のLAN IPへの
// ループバック接続でのみ検証する（外部には一切公開しない）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'craftmate-remote-test-'));
process.env.LOCALAPPDATA = tmp;
process.env.CRAFTMATE_WEB_BIND = '0.0.0.0';
process.env.CRAFTMATE_REMOTE_TOKEN = 'test-remote-token-0123456789abcdef';

const PORT = 39991;
const TOKEN = process.env.CRAFTMATE_REMOTE_TOKEN;
const logFile = path.join(os.tmpdir(), 'CraftMate_server.log');

const { WebServer } = await import('../dist/server/webServer.js');

// WebServer のコンストラクタが要求する最小スタブ
const agent = new EventEmitter();
agent.getCurrentTask = () => null;
agent.isBusy = () => false;
agent.handleInstruction = () => {};
agent.cancelTask = async () => {};
const botWrapper = new EventEmitter();
botWrapper.config = { mcHost: 'localhost', mcPort: 25565, mcUsername: 'test' };
botWrapper.isConnected = false;
botWrapper.getStatus = () => 'offline';

const ws = new WebServer(botWrapper, agent, PORT, path.join(tmp, 'nonexistent.env'));
ws.start();

// 起動待ち
await new Promise(r => setTimeout(r, 800));

// このマシンの LAN IP（非 loopback アドレス）を取得
function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) return ni.address;
    }
  }
  return null;
}
const ip = lanIp();
assert.ok(ip, 'LAN IP が見つからないためリモート経路を検証できない');
const base = `http://${ip}:${PORT}`;
const loop = `http://127.0.0.1:${PORT}`;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message}`); }
}

console.log(`== remote access (bind=0.0.0.0 via ${ip}:${PORT}) ==`);

await test('loopback はトークン無しで 200', async () => {
  const r = await fetch(`${loop}/api/version`);
  assert.equal(r.status, 200);
});

await test('非loopback: トークン無し → 403', async () => {
  const r = await fetch(`${base}/api/version`);
  assert.equal(r.status, 403);
});

await test('非loopback: 不正トークン → 403', async () => {
  const r = await fetch(`${base}/api/version?token=wrong-token-0000000000`);
  assert.equal(r.status, 403);
});

await test('GET /?token= → 303 でトークン除去URLへ + HttpOnly Cookie', async () => {
  const r = await fetch(`${base}/?token=${TOKEN}&foo=bar`, { redirect: 'manual' });
  assert.equal(r.status, 303);
  const loc = r.headers.get('location');
  assert.ok(loc && !loc.includes(TOKEN) && !loc.includes('token='), `Location must not contain token: ${loc}`);
  assert.ok(loc.includes('foo=bar'), `other params preserved: ${loc}`);
  const sc = r.headers.get('set-cookie') || '';
  assert.ok(sc.includes('bw_remote='), 'bw_remote cookie set');
  assert.ok(sc.includes('HttpOnly'), 'HttpOnly present');
  assert.ok(sc.includes('SameSite=Strict'), 'SameSite=Strict present');
});

await test('303先をCookieで GET / → 200', async () => {
  const r = await fetch(`${base}/`, { headers: { cookie: `bw_remote=${TOKEN}` } });
  assert.equal(r.status, 200);
});

await test('/api/* の ?token= はリダイレクトせず 200', async () => {
  const r = await fetch(`${base}/api/version?token=${TOKEN}`, { redirect: 'manual' });
  assert.equal(r.status, 200);
});

await test('Authorization Bearer → 200', async () => {
  const r = await fetch(`${base}/api/version`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(r.status, 200);
});

await test('不正Cookie → 403', async () => {
  const r = await fetch(`${base}/api/version`, { headers: { cookie: 'bw_remote=bad' } });
  assert.equal(r.status, 403);
});

await test('ログにトークンが残らない（isLocalUpdateRequest拒否経路）', async () => {
  // Origin/sec-fetch-site 無しの POST は isLocalUpdateRequest で拒否され debugLog される
  await fetch(`${base}/api/launch-updater?token=${TOKEN}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  await new Promise(r => setTimeout(r, 300));
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  assert.ok(!log.includes(TOKEN), 'CraftMate_server.log にトークンが含まれている');
});

// --- Socket.IO (Engine.IO over WebSocket) の最小クライアント ---
function socketIoHandshake(url, { authPayload } = {}) {
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(url);
    const messages = [];
    const timer = setTimeout(() => { try { sock.close(); } catch {} reject(new Error('timeout')); }, 5000);
    sock.onmessage = ev => {
      const data = String(ev.data);
      messages.push(data);
      if (data === '2' || data.startsWith('41')) { /* ping/ack ignore */ }
      // Engine.IO open packet "0{...}" → socket.io connect を送る
      if (data.startsWith('0') && !data.startsWith('0{')) {
        // open packet may be '0' + JSON
      }
      if (data.startsWith('0{') || /^0\{"sid"/.test(data) || data === '0') {
        const payload = authPayload ? `40${JSON.stringify(authPayload)}` : '40';
        sock.send(payload);
      }
      // connect success: 40{...} (socket.io CONNECT) / connect error: 44{...}
      if (data.startsWith('40{') || data === '40') {
        clearTimeout(timer);
        sock.close();
        resolve({ ok: true, messages });
      }
      if (data.startsWith('44')) {
        clearTimeout(timer);
        sock.close();
        resolve({ ok: false, messages });
      }
    };
    sock.onerror = () => { clearTimeout(timer); reject(new Error('ws error')); };
    sock.onclose = ev => {
      // サーバー側拒否時は 44 の後に close される。44 未受信なら失敗扱い
      clearTimeout(timer);
      if (messages.some(m => m.startsWith('40'))) resolve({ ok: true, messages });
      else if (messages.some(m => m.startsWith('44'))) resolve({ ok: false, messages });
      else resolve({ ok: false, messages, closed: true });
    };
  });
}

await test('Socket.IO: トークン無し → 拒否', async () => {
  const r = await socketIoHandshake(`ws://${ip}:${PORT}/socket.io/?EIO=4&transport=websocket`);
  assert.equal(r.ok, false, `expected rejection, got ${JSON.stringify(r.messages)}`);
});

await test('Socket.IO: ?token= → 認証成功', async () => {
  const r = await socketIoHandshake(`ws://${ip}:${PORT}/socket.io/?EIO=4&transport=websocket&token=${TOKEN}`);
  assert.equal(r.ok, true, `expected accept, got ${JSON.stringify(r.messages)}`);
});

await test('Socket.IO: auth payload token → 認証成功', async () => {
  const r = await socketIoHandshake(`ws://${ip}:${PORT}/socket.io/?EIO=4&transport=websocket`, { authPayload: { token: TOKEN } });
  assert.equal(r.ok, true, `expected accept, got ${JSON.stringify(r.messages)}`);
});

await test('Socket.IO: 不正トークン → 拒否', async () => {
  const r = await socketIoHandshake(`ws://${ip}:${PORT}/socket.io/?EIO=4&transport=websocket&token=bad-token-000000000000`);
  assert.equal(r.ok, false, `expected rejection, got ${JSON.stringify(r.messages)}`);
});

await test('Socket.IO: loopback はトークン無しで認証成功', async () => {
  const r = await socketIoHandshake(`ws://127.0.0.1:${PORT}/socket.io/?EIO=4&transport=websocket`);
  assert.equal(r.ok, true, `expected accept, got ${JSON.stringify(r.messages)}`);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
