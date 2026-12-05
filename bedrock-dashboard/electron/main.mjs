// Bedrock Dashboard Electron メインプロセス。
// 内蔵 HTTP サーバーを起動し、BrowserWindow で UI を表示する。
// トークンは safeStorage (OS キーチェーン/DPAPI) で暗号化して保管する。
import { app, BrowserWindow, safeStorage, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.mjs';
import { createElectronTokenStore } from '../src/tokens.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let serverApp = null;
let win = null;

async function boot() {
  app.setName('Bedrock Dashboard');
  const dataDir = app.getPath('userData');
  const tokenStore = safeStorage.isEncryptionAvailable()
    ? createElectronTokenStore(safeStorage)
    : null;
  serverApp = await createApp({
    dataDir,
    tokenStore,
    appVersion: app.getVersion(),
    persistSessions: true,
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
