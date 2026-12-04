// CDP 経由でレンダラーの window.craftmateUpdate.apply(opts) を呼び出す。
// Node 22+ の組み込み WebSocket / fetch を使用（追加依存なし）。
// usage: node scripts/linux-update-cdp.mjs '<opts json>'

const opts = JSON.parse(process.argv[2] || '{}');
const CDP = `http://127.0.0.1:${process.env.CDP_PORT || 9222}`;

const targets = await (await fetch(`${CDP}/json/list`)).json();
const page = targets.find(t => t.type === 'page' && /localhost:3000|127\.0\.0\.1:3000/.test(t.url))
  || targets.find(t => t.type === 'page');
if (!page) {
  console.log('NO_PAGE_TARGET');
  process.exit(2);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
const send = (method, params) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id).resolve(m.result || m.error);
    pending.delete(m.id);
  }
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

const expr = `(async () => {
  try {
    if (!window.craftmateUpdate || typeof window.craftmateUpdate.apply !== 'function') {
      return 'NO_UPDATE_BRIDGE';
    }
    const r = await window.craftmateUpdate.apply(${JSON.stringify(opts)});
    return JSON.stringify(r);
  } catch (e) {
    return 'THREW:' + ((e && e.message) || String(e));
  }
})()`;

const result = await send('Runtime.evaluate', {
  expression: expr,
  awaitPromise: true,
  returnByValue: true,
});
const value = result && result.result ? result.result.value : JSON.stringify(result);
console.log(value);
ws.close();
process.exit(0);
