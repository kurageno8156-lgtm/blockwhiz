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

test('OIDC 未設定時は login がエラー付きでログイン画面へリダイレクト', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-test-'));
  const app = await createApp({ dataDir });
  const { port } = await app.listen(0, '127.0.0.1');
  t.after(async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const r = await fetch(`http://127.0.0.1:${port}/auth/login`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location') || '', /login_error=oidcNotConfigured/);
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
  assert.equal(r3.status, 302);
  assert.match(r3.headers.get('location') || '', /login_error=invalidState/);
  assert.equal(r3.headers.get('set-cookie'), null);
});

test('nonce 不一致の ID Token は拒否', async (t) => {
  const { base } = await setup(t, { wrongNonce: 'attacker-nonce' });
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authUrl = r.headers.get('location');
  const r2 = await fetch(authUrl, { redirect: 'manual' });
  const r3 = await fetch(r2.headers.get('location'), { redirect: 'manual' });
  assert.equal(r3.status, 302);
  assert.match(r3.headers.get('location') || '', /login_error=tokenVerifyFailed/);
});

test('署名不正（別鍵）の ID Token は拒否', async (t) => {
  const { base } = await setup(t, { badSignature: true });
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authUrl = r.headers.get('location');
  const r2 = await fetch(authUrl, { redirect: 'manual' });
  const r3 = await fetch(r2.headers.get('location'), { redirect: 'manual' });
  assert.equal(r3.status, 302);
  assert.match(r3.headers.get('location') || '', /login_error=tokenVerifyFailed/);
});

test('期限切れ ID Token は拒否', async (t) => {
  const { base } = await setup(t, { expired: true });
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authUrl = r.headers.get('location');
  const r2 = await fetch(authUrl, { redirect: 'manual' });
  const r3 = await fetch(r2.headers.get('location'), { redirect: 'manual' });
  assert.equal(r3.status, 302);
  assert.match(r3.headers.get('location') || '', /login_error=tokenVerifyFailed/);
});

test('discovery issuer 不一致は拒否', async (t) => {
  const { base } = await setup(t, { discoveryIssuerMismatch: true });
  const r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location') || '', /login_error=discoveryFailed/);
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

test('JSON API: 許可外ファイル名の読み書きは拒否（パストラバーサル）', async (t) => {
  const { base } = await setup(t);
  const { cookie } = await doLoginFlow(base, null);
  for (const name of ['..%2F..%2Fconfig.json', 'config.json', 'server.properties', '..%2F']) {
    const r = await fetch(`${base}/api/json/${name}`, { headers: { cookie } });
    const j = await r.json();
    assert.equal(j.ok, false, `${name} should be rejected`);
  }
  const w = await fetch(`${base}/api/json/config.json`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: 'http://127.0.0.1' },
    body: JSON.stringify({ data: {} }),
  });
  assert.equal((await w.json()).ok, false);
});

test('バックアップ: worldName のパストラバーサルは拒否', async (t) => {
  const { base } = await setup(t);
  const { cookie } = await doLoginFlow(base, null);
  for (const wn of ['../../etc', '..', 'a/b', '']) {
    const r = await fetch(`${base}/api/backups`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: 'http://127.0.0.1' },
      body: JSON.stringify({ action: 'create', worldName: wn }),
    });
    const j = await r.json();
    if (wn === '') { assert.equal(j.ok, false); continue; } // no world found
    assert.equal(j.ok, false, `${wn} should be rejected`);
    assert.equal(j.error, 'bad world name');
  }
});

test('設定: host はループバック以外に変更できない', async (t) => {
  const { base, app } = await setup(t);
  const { cookie } = await doLoginFlow(base, null);
  await fetch(`${base}/api/settings`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: 'http://127.0.0.1' },
    body: JSON.stringify({ host: '0.0.0.0' }),
  });
  assert.equal(app.getConfig().host, '127.0.0.1');
});

test('静的ファイル: UI_DIR 外へのパストラバーサルは拒否', async (t) => {
  const { base } = await setup(t);
  for (const p of ['/../src/app.mjs', '/..%2F..%2Fpackage.json', '/%2e%2e/%2e%2e/src/app.mjs']) {
    const r = await fetch(`${base}${p}`);
    assert.ok([400, 403, 404].includes(r.status), `${p} -> ${r.status}`);
  }
});

test('server.properties: 改行を含むキー/値はサニタイズされる', async (t) => {
  const { app } = await setup(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-bds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'server.properties'), 'server-name=old\n');
  const r = app.bds.writeProperties(dir, { 'server-name': 'new\nallow-cheats=true', 'x=y\r\nz' : '1' });
  assert.equal(r.ok, true);
  const raw = fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
  assert.ok(!raw.includes('\nallow-cheats'), 'injected line present');
});

test('UI 設定: 有効値は保存・不正値は拒否・publicConfig に含まれる', async (t) => {
  const { base, app } = await setup(t);
  const { cookie } = await doLoginFlow(base, null);
  const post = (body) => fetch(`${base}/api/settings`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: 'http://127.0.0.1' },
    body: JSON.stringify(body),
  });
  // 有効値
  await post({ uiTheme: 'dark', uiMotion: false, uiMotionLevel: 'high', uiRadius: 'max', uiFontSize: 'large' });
  let cfg = app.getConfig();
  assert.equal(cfg.uiTheme, 'dark');
  assert.equal(cfg.uiMotion, false);
  assert.equal(cfg.uiMotionLevel, 'high');
  assert.equal(cfg.uiRadius, 'max');
  assert.equal(cfg.uiFontSize, 'large');
  // 不正値は拒否（既存値を維持）
  await post({ uiTheme: 'neon', uiMotionLevel: 'extreme', uiRadius: 'huge', uiFontSize: 'gigantic' });
  cfg = app.getConfig();
  assert.equal(cfg.uiTheme, 'dark');
  assert.equal(cfg.uiMotionLevel, 'high');
  assert.equal(cfg.uiRadius, 'max');
  assert.equal(cfg.uiFontSize, 'large');
  // publicConfig に UI 設定が含まれ、秘密情報は含まれない
  const pub = await (await fetch(`${base}/api/config/public`)).json();
  assert.equal(pub.config.uiTheme, 'dark');
  assert.ok(!('oidcClientSecret' in pub.config));
});

test('UI 設定: 再起動後も config.json から復元される', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdash-ui-'));
  const app1 = await createApp({ dataDir, persistSessions: false });
  const { port } = await app1.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  // ログイン不要: /api/setup は未認証で OIDC 設定のみ。UI 設定は認証必須なので
  // 直接 config を保存して再起動を模倣
  const { saveConfig } = await import('../src/config.mjs');
  const c1 = app1.getConfig();
  saveConfig(app1.configFile, { ...c1, uiTheme: 'light', uiRadius: 'large', uiMotion: false });
  await app1.close();
  const app2 = await createApp({ dataDir, persistSessions: false });
  const c2 = app2.getConfig();
  assert.equal(c2.uiTheme, 'light');
  assert.equal(c2.uiRadius, 'large');
  assert.equal(c2.uiMotion, false);
  await app2.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('discover: http localhost 偽装と issuer 外エンドポイントを拒否', async () => {
  const { discover } = await import('../src/oidc.mjs');
  await assert.rejects(() => discover('http://localhost.evil.example.com'), /https|localhost/);
  await assert.rejects(() => discover('http://evil.example.com'), /https|localhost/);
  await assert.rejects(() => discover('ftp://example.com'), /https|localhost/);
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
