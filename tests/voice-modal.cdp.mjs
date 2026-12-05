// 音声録音モーダルの CDP 実機テスト
// 前提: BlockWhiz サーバーが起動済みでダッシュボードにログイン済み
//   例: WEB_PORT=3199 LLM_PROVIDER=ollama node dist/index.js
// 実行: node tests/voice-modal.cdp.mjs
// Chrome をヘッドレス + フェイクメディアで起動し、実際の app.js を動かして検証する。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEBUG_PORT = Number(process.env.CM_CDP_PORT || 9340);
const APP_URL = process.env.CM_TEST_URL || 'http://127.0.0.1:3199/';
const BROWSER = process.env.CM_TEST_BROWSER
  || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-voice-cdp-'));
const proc = spawn(BROWSER, [
  '--headless=new', `--remote-debugging-port=${DEBUG_PORT}`,
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  `--user-data-dir=${tmp}`, '--no-first-run', '--disable-extensions', APP_URL,
], { stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS ${name}`);
  else { failures++; console.log(`FAIL ${name} ${extra}`); }
}

async function getTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
      const list = await res.json();
      const page = list.find(t => t.type === 'page' && t.url.startsWith(new URL(APP_URL).origin));
      if (page) return page;
    } catch { }
    await sleep(300);
  }
  throw new Error('CDP target not found');
}

const target = await getTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let msgId = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
function cdp(method, params = {}) {
  return new Promise((resolve) => {
    const id = ++msgId;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evalJs(expression) {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error('page eval failed: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result?.result?.value;
}
async function waitFor(expr, timeoutMs = 10000, label = expr) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evalJs(expr)) return true;
    await sleep(250);
  }
  throw new Error('timeout waiting for: ' + label);
}

try {
  await cdp('Runtime.enable');
  await cdp('Page.enable');
  await waitFor(`!!document.getElementById('btn-mic')`, 20000, 'dashboard loaded');
  await sleep(800); // app.js 初期化・i18n 適用待ち

  // getUserMedia 呼び出し回数を計測するフックを仕込む
  await evalJs(`(() => {
    window.__gumCalls = 0;
    const md = navigator.mediaDevices;
    if (md && md.getUserMedia) {
      const orig = md.getUserMedia.bind(md);
      md.getUserMedia = (...a) => { window.__gumCalls++; return orig(...a); };
    }
    return true;
  })()`);

  // 1. モーダルを開いただけでは録音しない
  await evalJs(`document.getElementById('btn-mic').click()`);
  await sleep(400);
  check('modal opens on mic button', await evalJs(`!document.getElementById('voice-modal').hidden`));
  check('no recording on open (gumCalls=0)', (await evalJs(`window.__gumCalls`)) === 0);
  check('recording pane hidden initially', await evalJs(`document.getElementById('voice-recording').hidden`));
  check('permission status shown', (await evalJs(`document.getElementById('voice-perm').textContent.trim().length`)) > 0);

  // 2. マイク拒否時: エラー表示・録音状態に進まない
  await evalJs(`(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
    return true;
  })()`);
  await evalJs(`document.getElementById('btn-voice-start').click()`);
  await sleep(800);
  check('denied: still idle (no recording pane)', await evalJs(`document.getElementById('voice-recording').hidden`));
  check('denied: error message shown', (await evalJs(`document.getElementById('voice-msg').textContent.trim().length`)) > 0);

  // 3. フェイクデバイスで録音開始→停止→レビュー
  await evalJs(`(() => {
    // カウンタを維持しつつ本物の getUserMedia に戻す
    const md = navigator.mediaDevices;
    return true;
  })()`);
  await cdp('Page.reload');
  await waitFor(`!!document.getElementById('btn-mic')`, 20000, 'dashboard reload');
  await sleep(800);
  await evalJs(`(() => {
    window.__gumCalls = 0;
    const md = navigator.mediaDevices;
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = (...a) => { window.__gumCalls++; return orig(...a); };
    document.getElementById('btn-mic').click();
    return true;
  })()`);
  await sleep(400);
  await evalJs(`document.getElementById('btn-voice-start').click()`);
  await waitFor(`!document.getElementById('voice-recording').hidden`, 10000, 'recording starts');
  check('gum called once on start', (await evalJs(`window.__gumCalls`)) === 1);
  await sleep(2500); // 録音時間を稼ぐ
  await evalJs(`document.getElementById('btn-rec-stop').click()`);
  await waitFor(`!document.getElementById('voice-review').hidden`, 10000, 'review shown');
  check('preview audio has blob src', await evalJs(`(document.getElementById('voice-preview').src || '').startsWith('blob:')`));
  check('meta shows duration/size', (await evalJs(`document.getElementById('voice-meta').textContent.trim().length`)) > 0);

  // 4. 添付 → 送信失敗時にデータ保持
  await evalJs(`document.getElementById('btn-voice-attach').click()`);
  await sleep(500);
  check('modal closes after attach', await evalJs(`document.getElementById('voice-modal').hidden`));
  check('attachment chip appears', await evalJs(`document.querySelectorAll('#attachment-bar .attachment-chip').length`) === 1);

  // 送信を一度だけ失敗させる
  await evalJs(`(() => {
    const orig = window.fetch.bind(window);
    window.__origFetch = orig;
    window.fetch = (url, opts) => {
      if (String(url).includes('/api/chat')) return Promise.reject(new Error('simulated network failure'));
      return orig(url, opts);
    };
    const input = document.querySelector('#chat-form textarea, #chat-form input[type=text], form textarea');
    return !!input;
  })()`);
  await evalJs(`(() => {
    const ta = document.querySelector('textarea');
    if (ta) { ta.value = 'test voice attach'; ta.dispatchEvent(new Event('input', { bubbles: true })); }
    const form = document.querySelector('form');
    if (form) form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    return true;
  })()`);
  await sleep(1200);
  const ssClass = await evalJs(`document.getElementById('send-status').className`);
  check('send failure shown', /fail|error/i.test(ssClass) || (await evalJs(`document.getElementById('send-status').textContent`)).length > 0, ssClass);
  check('attachment kept after failure', (await evalJs(`document.querySelectorAll('#attachment-bar .attachment-chip').length`)) === 1);
  await evalJs(`(() => { window.fetch = window.__origFetch; return true; })()`);

  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
} finally {
  try { ws.close(); } catch { }
  try { proc.kill(); } catch { }
}
process.exit(failures === 0 ? 0 : 1);
