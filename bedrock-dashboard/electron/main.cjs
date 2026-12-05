// Bedrock Dashboard Electron メインプロセス（CommonJS）。
// ESM の src/app.mjs を dynamic import で読み込む（asar 内 ESM エントリの問題を回避）。
// トークンは safeStorage (OS キーチェーン/DPAPI) で暗号化して保管する。
const { app, BrowserWindow, safeStorage, shell } = require('electron');
const path = require('node:path');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let serverApp = null;
let win = null;

async function boot() {
  app.setName('Bedrock Dashboard');
  const dataDir = app.getPath('userData');
  const { createApp } = await import('../src/app.mjs');
  const { createElectronTokenStore } = await import('../src/tokens.mjs');
  const { createFileSecretStore, createUnavailableSecretStore } = await import('../src/secrets.mjs');
  // Linux で libsecret/kwallet が無い場合、safeStorage は 'basic_text'
  // バックエンド（実質無暗号）を選び得る。isEncryptionAvailable() だけでは
  // 検出できないため、バックエンド名も確認してフェイルクローズする。
  const backend = typeof safeStorage.getSelectedStorageBackend === 'function'
    ? safeStorage.getSelectedStorageBackend() : '';
  const encryptionAvailable = safeStorage.isEncryptionAvailable() && backend !== 'basic_text';
  const tokenStore = encryptionAvailable
    ? createElectronTokenStore(safeStorage)
    : null;
  serverApp = await createApp({
    dataDir,
    tokenStore,
    // OS の暗号化ストレージが使えない場合、Client Secret の保存は
    // 平文・実質無暗号フォールバックせず安全に失敗させる。
    secretStore: encryptionAvailable
      ? createFileSecretStore(tokenStore, dataDir)
      : createUnavailableSecretStore(),
    appVersion: app.getVersion(),
    // セッションには IdP の refresh_token 等の bearer 資格情報が含まれる。
    // OS 暗号化が使えない場合は永続化せずメモリのみに留める（再起動で再ログイン）。
    // ローカル AES 鍵と暗号文が同居する弱い保護で資格情報を残さないためのフェイルクローズ。
    persistSessions: encryptionAvailable,
  });
  const { port } = await serverApp.listen();
  win = new BrowserWindow({
    width: 1280, height: 860,
    title: 'Bedrock Dashboard',
    backgroundColor: '#0f172a',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  await win.loadURL(`http://127.0.0.1:${port}/`);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(boot).catch((e) => {
  console.error('boot failed', e);
  app.quit();
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', async () => { if (serverApp) await serverApp.close(); app.quit(); });
app.on('before-quit', async (e) => {
  if (serverApp && !serverApp._closing) {
    e.preventDefault();
    serverApp._closing = true;
    await serverApp.close();
    app.exit(0);
  }
});
