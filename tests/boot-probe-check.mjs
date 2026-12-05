// 起動時サーバー検出（probeDashboardState）の実コード検証
// electron/main.js から実際の関数定義を抽出して評価し、
// ポート3000の各状態（ours/foreign/unknown/down）を実サーバーで検証する。
// 実行: node tests/boot-probe-check.mjs
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';

const src = fs.readFileSync(new URL('../electron/main.js', import.meta.url), 'utf8');

function extract(name) {
  const re = new RegExp(`(?:async\\s+)?function ${name}\\s*\\([^)]*\\)\\s*\\{`);
  const m = src.match(re);
  if (!m) throw new Error(`function ${name} not found`);
  let i = m.index + m[0].length - 1, depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(m.index, i + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}
const consts = `const DASHBOARD_URL = 'http://127.0.0.1:3000';
const DASHBOARD_HOST = '127.0.0.1';
const DASHBOARD_PORT = 3000;`;
const code = [
  consts,
  extract('tcpProbe'),
  extract('isOurDashboard'),
  extract('fetchDashboardVersion'),
  extract('probeDashboardState'),
  'return { probeDashboardState, isOurDashboard };',
].join('\n');
const { probeDashboardState, isOurDashboard } = new Function('net', 'fetch', 'AbortSignal', 'setTimeout', code)(
  net, fetch, AbortSignal, setTimeout);

let failures = 0;
const check = (name, cond, extra = '') => {
  if (cond) console.log(`PASS ${name}`);
  else { failures++; console.log(`FAIL ${name} ${extra}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function portFree() {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: 3000, timeout: 500 }, () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(true));
    s.on('timeout', () => { s.destroy(); resolve(true); });
  });
}
if (!(await portFree())) { console.log('SKIP: port 3000 already in use'); process.exit(0); }

// A. down: 何も listen していない
{
  const t = Date.now();
  const r = await probeDashboardState(2500);
  check('down: no listener -> down', r === 'down', `got ${r} in ${Date.now() - t}ms`);
}

// B. foreign: 別アプリが JSON を返す
{
  const srv = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); });
  await new Promise(r => srv.listen(3000, '127.0.0.1', r));
  const r = await probeDashboardState(2500);
  check('foreign: non-dashboard JSON -> foreign', r === 'foreign', `got ${r}`);
  srv.close();
  await sleep(300);
}

// C. ours: 新形式 (app マーカー) と旧形式 (version/platform/arch) の両方
for (const [label, body] of [
  ['new app marker', { app: 'blockwhiz', version: '1.9.1', platform: 'win32', arch: 'x64' }],
  ['legacy fields', { version: '1.9.0', platform: 'linux', arch: 'x64' }],
]) {
  const srv = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); });
  await new Promise(r => srv.listen(3000, '127.0.0.1', r));
  const r = await probeDashboardState(2500);
  check(`ours: ${label} -> ours`, r === 'ours', `got ${r}`);
  srv.close();
  await sleep(300);
}

// D. foreign: HTML を返す別アプリ
{
  const srv = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<html>other app</html>'); });
  await new Promise(r => srv.listen(3000, '127.0.0.1', r));
  const r = await probeDashboardState(2500);
  check('foreign: HTML response -> foreign', r === 'foreign', `got ${r}`);
  srv.close();
  await sleep(300);
}

// E. unknown: TCP は開くが HTTP が応答しない（起動途中/wedged）
{
  const srv = net.createServer(() => { /* accept and never respond */ });
  await new Promise(r => srv.listen(3000, '127.0.0.1', r));
  const t = Date.now();
  const r = await probeDashboardState(2500);
  check('unknown: TCP open, no HTTP -> unknown', r === 'unknown', `got ${r} in ${Date.now() - t}ms`);
  srv.close();
}

// isOurDashboard 単体の境界
check('isOurDashboard rejects null/string', !isOurDashboard(null) && !isOurDashboard('x'));
check('isOurDashboard rejects {}', !isOurDashboard({}));
check('isOurDashboard accepts craftmate marker', isOurDashboard({ app: 'craftmate' }));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures ? 1 : 0);
