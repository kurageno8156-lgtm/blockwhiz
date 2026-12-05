// ui/app.js の言語切替ロジックを最小 DOM スタブで検証する。
// ・ログイン画面の言語トグルが JA↔EN 双方向に動く
// ・選択言語が localStorage('bd-lang') に永続化される
// ・EN→JA に戻したとき日本語テキストが復元される
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const appJs = fs.readFileSync(path.join(UI_DIR, 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(UI_DIR, 'index.html'), 'utf8');

function makeEl(id = '') {
  const listeners = {};
  return {
    id,
    dataset: {},
    textContent: '',
    innerHTML: '',
    value: '',
    checked: false,
    placeholder: '',
    hidden: false,
    href: '',
    className: '',
    children: [],
    style: {},
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      toggle(c, f) { if (f === undefined) f = !this._s.has(c); f ? this._s.add(c) : this._s.delete(c); return f; },
      contains(c) { return this._s.has(c); },
    },
    addEventListener(t, fn) { (listeners[t] ||= []).push(fn); },
    click() { (listeners.click || []).forEach(f => f({ target: el })); },
    appendChild(c) { this.children.push(c); },
    remove() {},
    focus() {},
    load() {},
  };
}
let el; // click() 内で参照するため後で束縛
function elWithClick(id) {
  const e = makeEl(id);
  e.click = () => (e._l?.click || []).forEach(f => f({ target: e }));
  e.addEventListener = (t, fn) => { (e._l ||= {})[t] = (e._l[t] || []).concat(fn); };
  return e;
}

function bootUi({ lang = null, search = '' } = {}) {
  const store = new Map();
  if (lang) store.set('bd-lang', lang);
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };

  // data-i18n 要素のスタブ（index.html の代表キー）
  const i18nEls = [
    { key: 'tagline', ja: 'Minecraft Bedrock Dedicated Server 管理・監視ダッシュボード' },
    { key: 'login.desc', ja: 'OIDC プロバイダーで認証してください' },
    { key: 'login.button', ja: 'サインイン' },
    { key: 'tabs.dashboard', ja: 'ダッシュボード' },
    { key: 'settings.language', ja: '言語' },
  ].map(({ key, ja }) => {
    const e = makeEl();
    e.dataset.i18n = key;
    e.textContent = ja;
    return e;
  });

  const byId = new Map();
  const getEl = id => { if (!byId.has(id)) byId.set(id, elWithClick(id)); return byId.get(id); };

  const langButtons = [elWithClick('lang-toggle'), elWithClick('lang-toggle2')];

  const documentElement = { lang: '', dataset: {} };
  const document = {
    documentElement,
    getElementById: getEl,
    querySelector: sel => (sel.startsWith('#') ? getEl(sel.slice(1)) : null),
    querySelectorAll: sel => {
      if (sel === '.lang-btn') return langButtons;
      if (sel === '[data-i18n]') return i18nEls;
      if (sel === '[data-i18n-ph]') return [];
      return [];
    },
    createElement: () => makeEl(),
    addEventListener() {},
  };

  const sandbox = {
    document,
    localStorage,
    console,
    URLSearchParams,
    URL,
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async (path) => {
      if (path === '/api/me') return { status: 401, json: async () => ({}) };
      return { status: 200, json: async () => ({ ok: true, config: null, auth: null, logs: [] }) };
    },
    EventSource: class { constructor() {} close() {} },
    history: { replaceState() {} },
    location: { search, pathname: '/', href: 'http://127.0.0.1/' },
    confirm: () => true,
    alert: () => {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(appJs, sandbox, { filename: 'app.js' });
  return { sandbox, store, i18nEls, langButtons, getEl, documentElement };
}

test('言語トグル: ログイン画面で JA→EN→JA が双方向に動作し永続化される', async () => {
  const { store, i18nEls, langButtons } = bootUi();
  await new Promise(r => setTimeout(r, 10));

  const tagline = i18nEls.find(e => e.dataset.i18n === 'tagline');
  const desc = i18nEls.find(e => e.dataset.i18n === 'login.desc');
  assert.equal(tagline.textContent, 'Minecraft Bedrock Dedicated Server 管理・監視ダッシュボード');

  // JA → EN
  langButtons[0].click();
  assert.equal(tagline.textContent, 'Minecraft Bedrock Dedicated Server management & monitoring dashboard');
  assert.equal(desc.textContent, 'Authenticate with your OIDC provider');
  assert.equal(store.get('bd-lang'), 'en');

  // EN → JA（以前はここで日本語に戻れなかった）
  langButtons[0].click();
  assert.equal(tagline.textContent, 'Minecraft Bedrock Dedicated Server 管理・監視ダッシュボード');
  assert.equal(desc.textContent, 'OIDC プロバイダーで認証してください');
  assert.equal(store.get('bd-lang'), 'ja');
});

test('言語設定: localStorage の言語が起動時に適用される', async () => {
  const { i18nEls } = bootUi({ lang: 'en' });
  await new Promise(r => setTimeout(r, 10));
  const tagline = i18nEls.find(e => e.dataset.i18n === 'tagline');
  assert.equal(tagline.textContent, 'Minecraft Bedrock Dedicated Server management & monitoring dashboard');
});

test('ログインエラー: ?login_error=stage がログイン画面に段階別メッセージで表示される', async () => {
  const { getEl } = bootUi({ search: '?login_error=tokenExchangeFailed' });
  await new Promise(r => setTimeout(r, 10));
  const errEl = getEl('login-error');
  assert.equal(errEl.hidden, false);
  assert.match(errEl.textContent, /トークン|token/i);
  assert.ok(!errEl.textContent.includes('loginFailed'));
});

test('index.html: ログイン画面にも言語トグルがあり bd-lang を事前適用する', () => {
  const loginSection = indexHtml.slice(indexHtml.indexOf('login-view'), indexHtml.indexOf('main-view'));
  assert.ok(loginSection.includes('lang-toggle'), 'login view must contain a language toggle');
  assert.ok(indexHtml.includes("bd-lang"), 'pre-paint script must read bd-lang');
});
