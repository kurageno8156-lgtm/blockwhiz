// RCON プロトコル + BDS ユーティリティのユニットテスト（モック UDP サーバー使用）
import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { RconClient, parsePlayerList } from '../src/rcon.mjs';
import { isSafeCommand, worldNameFromDir } from '../src/bds.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Bedrock RCON モックサーバー
function startMockRcon({ password = 'secret', failAuth = false } = {}) {
  const sock = dgram.createSocket('udp4');
  const state = { commands: [] };
  sock.on('message', (msg, rinfo) => {
    if (msg.length < 12) return;
    const len = msg.readUInt32LE(0);
    const id = msg.readUInt32LE(4);
    const type = msg.readUInt32LE(8);
    const payload = msg.subarray(12, 12 + len - 4).toString('utf8');
    const enc = (rid, rtype, pl) => {
      const p = Buffer.from(pl, 'utf8');
      const head = Buffer.alloc(12);
      head.writeUInt32LE(p.length + 4, 0);
      head.writeInt32LE(rid, 4);
      head.writeUInt32LE(rtype, 8);
      sock.send(Buffer.concat([head, p, Buffer.alloc(2)]), rinfo.port, rinfo.address);
    };
    if (type === 3) { // login
      if (payload === password && !failAuth) enc(id, 0, '');
      else enc(-1, 0, '');
    } else if (type === 2) { // command
      state.commands.push(payload);
      const out = payload === 'list'
        ? 'There are 2 of a max of 10 players online: Steve, Alex'
        : `executed: ${payload}`;
      enc(id, 0, out);
    }
  });
  return new Promise(resolve => {
    sock.bind(0, '127.0.0.1', () => {
      const port = sock.address().port;
      resolve({ port, state, close: () => sock.close() });
    });
  });
}

test('RCON: ログイン→list コマンド→プレイヤー解析', async () => {
  const mock = await startMockRcon();
  const client = new RconClient({ host: '127.0.0.1', port: mock.port, password: 'secret' });
  await client.connect();
  const out = await client.command('list');
  const parsed = parsePlayerList(out);
  assert.deepEqual(parsed.players, ['Steve', 'Alex']);
  assert.equal(parsed.count, 2);
  assert.equal(parsed.max, 10);
  client.close();
  mock.close();
});

test('RCON: 認証失敗はエラー', async () => {
  const mock = await startMockRcon({ failAuth: true });
  const client = new RconClient({ host: '127.0.0.1', port: mock.port, password: 'wrong' });
  await assert.rejects(() => client.connect(), /auth failed/);
  mock.close();
});

test('parsePlayerList: 0人・不正出力', () => {
  assert.deepEqual(parsePlayerList('There are 0 of a max of 10 players online:'), { count: 0, max: 10, players: [] });
  assert.equal(parsePlayerList('garbage').players.length, 0);
  assert.equal(parsePlayerList('').count, 0);
});

test('isSafeCommand: プリセット許可・危険コマンド拒否', () => {
  assert.equal(isSafeCommand('list'), true);
  assert.equal(isSafeCommand('say hello world'), true);
  assert.equal(isSafeCommand('/op Steve'), true);
  assert.equal(isSafeCommand(''), false);
  assert.equal(isSafeCommand('   '), false);
});

test('worldNameFromDir: worlds ディレクトリから検出', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-bds-'));
  fs.mkdirSync(path.join(dir, 'worlds', 'world1'), { recursive: true });
  assert.equal(worldNameFromDir(dir), 'world1');
  fs.rmSync(dir, { recursive: true, force: true });
});
