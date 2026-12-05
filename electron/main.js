// CraftMate Desktop (Electron wrapper for Linux/macOS)
// - Spawns the bundled Node server (payload/dist/index.js) using the
//   Electron binary itself in ELECTRON_RUN_AS_NODE mode (no separate
//   Node.js install required).
// - Waits for http://localhost:3000 to respond, then shows it in a
//   native window.
// - Kills the server process when the app quits.

// ELECTRON_RUN_AS_NODE=1 が環境に残っていると Electron が Node として起動し、
// このアプリは即終了してしまう。ユーザー環境は変更せず、起動時に検出して
// 分かりやすいエラーで終了する。
if (process.env.ELECTRON_RUN_AS_NODE) {
  console.error('BlockWhiz cannot start: the ELECTRON_RUN_AS_NODE environment variable is set. Please unset it and try again.');
  process.exit(1);
}

const { app, BrowserWindow, ipcMain, shell, net: electronNet } = require('electron');
const { spawn, execFile, execFileSync } = require('child_process');
const path = require('path');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

// Linux/WSL 等で GPU/Vulkan 初期化が SIGSEGV を起こすケースがあるため、
// Linux ではハードウェアアクセラレーションを完全に無効化する。
// (app ready 前に呼ぶ必要がある)
if (process.platform === 'linux') {
  try {
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-software-rasterizer');
    app.commandLine.appendSwitch('disable-gpu-compositing');
    app.disableHardwareAcceleration();
  } catch (_) { /* ignore */ }
}

// 127.0.0.1 を明示使用: WSL等で localhost が ::1 (IPv6) に解決されて
// IPv4 のみで listen しているサーバーに届かない問題を回避する。
const DASHBOARD_URL = 'http://127.0.0.1:3000';
const DASHBOARD_HOST = '127.0.0.1';
const DASHBOARD_PORT = 3000;
const SERVER_READY_TIMEOUT_MS = 120000;

let mainWindow = null;
let serverProc = null;
let quitting = false;
let payloadDirGlobal = null;

// 診断ログ: パッケージ版では console 出力が見えないため
// %TEMP%\CraftMate_server.log にも記録する（サーバー側と同じファイル）
function diagLog(message) {
  try {
    const logPath = path.join(require('os').tmpdir(), 'CraftMate_server.log');
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] [main] ${message}\n`);
  } catch (_) { /* ignore */ }
}

// ---------- Linux デスクトップ登録（.desktop + アイコン） ----------
// AppImage はシステムに登録されないため、ユーザー領域
// (~/.local/share/applications, ~/.local/share/icons) に登録する。
// deb は electron-builder が /usr/share/applications に配置済みだが、
// ユーザー側の登録で上書きしても害はない（Exec は実行中バイナリを指す）。
function installDesktopEntry() {
  if (process.platform !== 'linux') {
    return { ok: false, error: 'not-linux' };
  }
  try {
    const home = os.homedir();
    const appsDir = path.join(home, '.local', 'share', 'applications');
    const iconDir = path.join(home, '.local', 'share', 'icons', 'hicolor', '256x256', 'apps');
    fs.mkdirSync(appsDir, { recursive: true });
    fs.mkdirSync(iconDir, { recursive: true });

    // AppImage 実行時は APPIMAGE 環境変数に実ファイルのパスが入る。
    // deb/開発時は process.execPath（実バイナリ）を使う。
    const execPath = process.env.APPIMAGE || process.execPath;
    const desktopPath = path.join(appsDir, 'craftmate.desktop');
    const desktop = [
      '[Desktop Entry]',
      'Type=Application',
      'Name=BlockWhiz',
      'Comment=Minecraft AI autonomous agent',
      `Exec="${execPath}" %U`,
      'Icon=craftmate',
      'Terminal=false',
      'Categories=Utility;Game;',
      'StartupNotify=true',
      '',
    ].join('\n');
    fs.writeFileSync(desktopPath, desktop);

    // アイコンを hicolor テーマに配置（Electron の fs は asar 内も読める）
    let iconInstalled = false;
    try {
      fs.copyFileSync(path.join(__dirname, 'icon.png'), path.join(iconDir, 'craftmate.png'));
      iconInstalled = true;
    } catch (_) { /* アイコン失敗は無視 */ }

    // デスクトップデータベース / アイコンキャッシュの更新（ベストエフォート）
    try { execFile('update-desktop-database', [appsDir], () => { }); } catch (_) { }
    try {
      execFile('gtk-update-icon-cache', ['-f', '-t', path.join(home, '.local', 'share', 'icons', 'hicolor')], () => { });
    } catch (_) { }

    return { ok: true, desktopPath, execPath, iconInstalled };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

function desktopEntryStatus() {
  if (process.platform !== 'linux') return { installed: false, reason: 'not-linux' };
  const desktopPath = path.join(os.homedir(), '.local', 'share', 'applications', 'craftmate.desktop');
  let content = '';
  try { content = fs.readFileSync(desktopPath, 'utf8'); } catch (_) { }
  return {
    installed: /CraftMate|BlockWhiz/.test(content),
    desktopPath,
    execLine: (content.match(/^Exec=(.*)$/m) || [])[1] || '',
  };
}

// ---------- 旧プロセス掃除 ----------
// ポート3000を掴んでいる「CraftMate 系」プロセスを特定して終了する。
// ダッシュボードが応答しない（wedged）場合の起動前クリーンアップ用。
function port3000ListenerPids() {
  return new Promise((resolve) => {
    execFile('ss', ['-ltnp'], { timeout: 5000 }, (err, stdout) => {
      if (err || !stdout) return resolve([]);
      const pids = new Set();
      for (const line of String(stdout).split('\n')) {
        if (!line.includes(':3000')) continue;
        const matches = line.match(/pid=(\d+)/g) || [];
        for (const m of matches) pids.add(parseInt(m.slice(4), 10));
      }
      resolve([...pids].filter(n => n > 0));
    });
  });
}

function procCmdline(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
  } catch (_) { return ''; }
}

async function sweepPort3000() {
  if (process.platform === 'win32') return;
  try {
    const pids = await port3000ListenerPids();
    for (const pid of pids) {
      const cmd = procCmdline(pid);
      // CraftMate のサーバーらしきプロセスのみ対象（他アプリは殺さない）
      const isOurs = cmd.includes('craftmate') || cmd.includes('dist/index.js') ||
        (payloadDirGlobal && cmd.includes(payloadDirGlobal));
      if (!isOurs) continue;
      console.log(`[CraftMate] killing stale server on :3000 pid=${pid} cmd=${cmd.slice(0, 120)}`);
      try { process.kill(pid, 'SIGTERM'); } catch (_) { }
    }
    // SIGTERM 後に残ったものを SIGKILL
    await new Promise(r => setTimeout(r, 1200));
    for (const pid of await port3000ListenerPids()) {
      const cmd = procCmdline(pid);
      const isOurs = cmd.includes('craftmate') || cmd.includes('dist/index.js') ||
        (payloadDirGlobal && cmd.includes(payloadDirGlobal));
      if (!isOurs) continue;
      try { process.kill(pid, 'SIGKILL'); } catch (_) { }
    }
  } catch (e) {
    console.warn('[CraftMate] sweepPort3000 failed:', e && e.message);
  }
}

// payload ディレクトリを指す node/craftmate-node の残存プロセスを掃除
function sweepPayloadProcesses() {
  if (process.platform === 'win32' || !payloadDirGlobal) return;
  execFile('pkill', ['-TERM', '-f', payloadDirGlobal], () => { });
  setTimeout(() => {
    execFile('pkill', ['-KILL', '-f', payloadDirGlobal], () => { });
  }, 3000).unref();
}

// ---------- アプリ内アップデート ----------
// 方式は配布形式ごとに異なる:
//   Linux AppImage: `<AppImage>.new` にDL→SHA256検証→シェルスクリプトが
//     プロセス終了を待って置換→再起動（実行中ファイルは上書き不可のため）
//   Windows Portable: `<exe>.new` にDL→検証→cmdヘルパーが終了待ち→
//     置換→再起動（同上）
//   Windows NSIS: Setup.exe を %TEMP% にDL→検証→cmdヘルパーが終了待ち→
//     `setup /S` でサイレントインストール→アプリを再起動
//   macOS / その他: 未署名DMG等のため自動更新非対応（manual）
// いずれも「ユーザーが更新ボタンを押した後」のみ実行し、
// ダウンロード・検証・適用の各段階で進捗を送信する。
let activeUpdateAbort = null;
let activeUpdateReader = null;
let updateCancelRequested = false;

function sendUpdateProgress(phase, percent, extra) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('craftmate:update-progress',
        Object.assign({ phase, percent }, extra || {}));
    }
  } catch (_) { /* ignore */ }
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (d) => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

// ダウンロードURLは公式 GitHub Release のみ許可する（多層防御）。
// browser_download_url は github.com を指し、実ファイルは
// *.githubusercontent.com へリダイレクトされる。
function assertOfficialDownloadUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch { throw new Error('invalid download url'); }
  if (u.protocol !== 'https:') throw new Error('download url must use https');
  const h = u.hostname.toLowerCase();
  const ok = h === 'github.com' || h === 'www.github.com' ||
    h === 'github.githubassets.com' || h.endsWith('.githubusercontent.com');
  if (!ok) throw new Error('download url host is not an official GitHub host: ' + h);
  return u.toString();
}

async function downloadToFile(url, destPath, onProgress) {
  const res = await electronNet.fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error('download failed: HTTP ' + res.status);
  }
  // リダイレクト後の最終URLも公式GitHubホストか検証する
  // （github.com → *.githubusercontent.com への正規リダイレクトは許可）。
  try {
    const finalUrl = res.url || url;
    const h = new URL(finalUrl).hostname.toLowerCase();
    const okHost = h === 'github.com' || h === 'www.github.com' ||
      h === 'github.githubassets.com' || h.endsWith('.githubusercontent.com');
    if (!okHost) throw new Error('redirected download host is not an official GitHub host: ' + h);
  } catch (e) {
    if (e && e.message && e.message.startsWith('redirected download host')) throw e;
    // URL parse失敗時はフェッチ自体が失敗しているはずなので握りつぶす
  }
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(destPath);
  const reader = res.body.getReader();
  activeUpdateReader = reader;
  let received = 0;
  try {
    for (;;) {
      if (updateCancelRequested || (activeUpdateAbort && activeUpdateAbort.aborted)) {
        try { await reader.cancel(); } catch (_) { }
        throw new Error('update-cancelled');
      }
      const { done, value } = await reader.read();
      if (done) break;
      out.write(Buffer.from(value));
      received += value.length;
      if (onProgress && total > 0) onProgress(received / total);
    }
  } finally {
    activeUpdateReader = null;
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  }
  return received;
}

// 期待SHA256（hex）を解決する。優先順:
//   1. opts.expectedSha256（/api/version/check が GitHub API の digest から供給）
//   2. `<asset>.sha256` ファイルのフェッチ（Linux AppImage 等の既存方式）
// どちらも得られない場合は null（検証不能 → 呼び出し側で中止）。
async function resolveExpectedSha256(downloadUrl, explicit) {
  if (explicit && /^[0-9a-f]{64}$/i.test(String(explicit))) {
    return String(explicit).toLowerCase();
  }
  const shaUrl = downloadUrl.replace(/([^/?#]+)(\?[^#]*)?$/, '$1.sha256$2');
  try {
    const shaRes = await electronNet.fetch(shaUrl, { redirect: 'follow' });
    if (shaRes.ok) {
      const text = await shaRes.text();
      const m = String(text).match(/[0-9a-fA-F]{64}/);
      if (m) return m[0].toLowerCase();
    }
  } catch (e) {
    console.warn('[CraftMate] sha256 sidecar fetch failed:', e && e.message);
  }
  return null;
}

// ダウンロード済みファイルのSHA256を検証する。
// 期待値が解決できない/不一致の場合は false（呼び出し側で中止・削除）。
async function verifyDownloadedFile(staging, expectedSha256) {
  sendUpdateProgress('verify', 0);
  const actual = await sha256File(staging);
  return actual === expectedSha256;
}

function cleanupFile(p) { try { fs.unlinkSync(p); } catch (_) { } }

// 実行中の配布形式から更新モードを判定。
// 'nsis' | 'portable' | 'appimage' | 'manual'
function detectUpdateMode() {
  if (!app.isPackaged) return 'manual';
  if (process.platform === 'win32') {
    return process.env.PORTABLE_EXECUTABLE_DIR ? 'portable' : 'nsis';
  }
  if (process.platform === 'linux') {
    return process.env.APPIMAGE ? 'appimage' : 'manual';
  }
  // macOS は未署名DMGのためアプリ内更新非対応
  return 'manual';
}

// ---------- Windows ヘルパースクリプト ----------
// 実行中の exe/AppImage は上書きできないため、このプロセスの終了を
// 待ってから置換/インストールする cmd バッチを生成する。
function writeWindowsUpdateScript(actions, relaunchExe, waitPids) {
  const scriptPath = path.join(os.tmpdir(), `craftmate-update-${process.pid}-${Date.now()}.cmd`);
  const pids = (Array.isArray(waitPids) && waitPids.length ? waitPids : [process.pid])
    .filter((p, i, a) => Number.isInteger(p) && p > 0 && a.indexOf(p) === i)
    .join(',');
  const lines = [
    '@echo off',
    'set "CM_PIDS=' + pids + '"',
    // tasklist の "INFO:" メッセージはOS言語でローカライズされるため
    // 言語非依存の PowerShell Wait-Process で終了を待つ
    // （PIDが既に無ければ即時復帰、実行中なら終了までブロック）。
    // Portable 版ではランチャー exe の PID も含め、ファイルロック
    // が外れてから置換できるようにする。
    'powershell -NoProfile -Command "Wait-Process -Id %CM_PIDS% -ErrorAction SilentlyContinue"',
    // killServer の SIGKILL フォールバック(3s)をカバーしつつ、
    // サーバー子プロセスがポートを解放するまで能動的に待機する
    // （payload 内 DLL のロックによるインストール失敗を防ぐ）。
    // 60秒待っても解放されない場合は更新を中止し旧アプリを再起動する
    // （旧 exe/AppImage は未置換のため安全に起動できる）。
    'powershell -NoProfile -Command "$d=(Get-Date).AddSeconds(60); $ok=$false; while((Get-Date)-lt $d){ try{ $c=New-Object Net.Sockets.TcpClient; $c.Connect(\'127.0.0.1\',3000); $c.Close(); Start-Sleep -Milliseconds 400 }catch{ $ok=$true; break } }; if($ok){exit 0}else{exit 1}"',
    'if errorlevel 1 goto cm_server_busy',
    ...actions,
    'goto cm_done',
    ':cm_server_busy',
    'start "" ' + q(relaunchExe || process.execPath),
    ':cm_done',
    // バッチ自身を削除（goto トリックでハンドルを解放してから削除）
    '(goto) 2>nul & del "%~f0"',
    '',
  ];
  fs.writeFileSync(scriptPath, lines.join('\r\n'));
  return scriptPath;
}

function spawnDetached(scriptPath, shell) {
  const child = spawn(shell || 'cmd.exe', shell ? [scriptPath] : ['/d', '/c', scriptPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return child;
}

const q = (p) => '"' + String(p).replace(/"/g, '') + '"';

// ---------- Windows Portable 更新 ----------
// process.execPath は一時展開ディレクトリ内の内部 exe を指し、
// ランチャー終了時にディレクトリごと削除されるため、そこに
// ステージングしても更新ファイルが失われる。実際に置き換える
// べきなのはユーザーが起動するポータブル exe 本体（親プロセス）
// なので、そのパスを解決する。
function resolvePortableLauncherPath() {
  const dir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (!dir || process.platform !== 'win32') return null;
  try {
    // 親プロセスを最大4段たどり、PORTABLE_EXECUTABLE_DIR 直下の
    // .exe（= ユーザーが起動したポータブルランチャー）を探す。
    // ランチャーが cmd 経由で子を起動する場合に備えて祖先を走査する。
    let pid = process.ppid;
    const targetDir = path.resolve(dir).toLowerCase();
    for (let i = 0; i < 4 && pid; i++) {
      const curPid = pid;
      const out = execFileSync('powershell.exe', [
        '-NoProfile', '-Command',
        `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${curPid}"; if($p){ "$($p.ExecutablePath)|$($p.ParentProcessId)" }`,
      ], { encoding: 'utf8', timeout: 15000 }).trim();
      if (!out) return null;
      const [exePath, ppidStr] = out.split('|');
      const p = (exePath || '').replace(/^"|"$/g, '');
      pid = parseInt(ppidStr, 10) || 0;
      if (!p || !p.toLowerCase().endsWith('.exe') || !fs.existsSync(p)) continue;
      if (path.dirname(p).toLowerCase() === targetDir) return { path: p, pid: curPid };
    }
    return null;
  } catch (_) { return null; }
}

async function applyPortableUpdate(opts) {
  if (process.platform !== 'win32') return { ok: false, error: 'windows-only' };
  if (!process.env.PORTABLE_EXECUTABLE_DIR) {
    return { ok: false, error: 'Portable 版でのみ自動更新できます。NSIS 版または最新インストーラーを手動でダウンロードしてください。' };
  }
  const downloadUrl = opts && opts.downloadUrl;
  if (!downloadUrl) return { ok: false, error: 'ダウンロードURLが取得できませんでした。' };
  try { assertOfficialDownloadUrl(downloadUrl); } catch (e) {
    return { ok: false, error: 'ダウンロードURLが公式リリースではありません: ' + (e && e.message) };
  }

  const launcher = resolvePortableLauncherPath();
  if (!launcher) {
    return { ok: false, manual: true, error: 'portable-launcher-not-found', downloadUrl };
  }
  const target = launcher.path;
  const staging = target + '.new';
  sendUpdateProgress('download', 0);
  try {
    await downloadToFile(downloadUrl, staging, (ratio) => {
      sendUpdateProgress('download', Math.round(ratio * 100));
    });
    const expected = await resolveExpectedSha256(downloadUrl, opts && opts.expectedSha256);
    if (!expected) {
      cleanupFile(staging);
      return { ok: false, error: 'チェックサムを取得できないため更新を中止しました。手動で最新版をダウンロードしてください。', manual: true };
    }
    if (!await verifyDownloadedFile(staging, expected)) {
      cleanupFile(staging);
      return { ok: false, error: 'ダウンロードしたファイルのハッシュ検証に失敗しました（破損または改ざんの可能性）。更新を中止しました。' };
    }
    sendUpdateProgress('replace', 0);

    const scriptPath = writeWindowsUpdateScript([
      'move /Y ' + q(staging) + ' ' + q(target) + ' >nul',
      'start "" ' + q(target),
    ], target, [process.pid, launcher.pid]);
    spawnDetached(scriptPath);
    setTimeout(quitForUpdate, 800);
    return { ok: true };
  } catch (e) {
    cleanupFile(staging);
    return { ok: false, error: String((e && e.message) || e), cancelled: (e && e.message) === 'update-cancelled' };
  }
}

// ---------- Windows NSIS 更新 ----------
// Setup.exe を %TEMP% にDL→SHA256検証→終了後に `setup /S` で
// サイレントインストール→アプリを再起動する。
async function applyNsisUpdate(opts) {
  if (process.platform !== 'win32') return { ok: false, error: 'windows-only' };
  const downloadUrl = opts && opts.downloadUrl;
  if (!downloadUrl) return { ok: false, error: 'ダウンロードURLが取得できませんでした。' };
  try { assertOfficialDownloadUrl(downloadUrl); } catch (e) {
    return { ok: false, error: 'ダウンロードURLが公式リリースではありません: ' + (e && e.message) };
  }

  const version = String((opts && opts.latestVersion) || 'latest').replace(/[^0-9A-Za-z.\-]/g, '');
  const setupPath = path.join(os.tmpdir(), `BlockWhiz-Setup-${version}-win-${process.arch}.exe`);
  sendUpdateProgress('download', 0);
  try {
    await downloadToFile(downloadUrl, setupPath, (ratio) => {
      sendUpdateProgress('download', Math.round(ratio * 100));
    });
    const expected = await resolveExpectedSha256(downloadUrl, opts && opts.expectedSha256);
    if (!expected) {
      cleanupFile(setupPath);
      return { ok: false, error: 'チェックサムを取得できないため更新を中止しました。手動で最新版をインストールしてください。', manual: true };
    }
    if (!await verifyDownloadedFile(setupPath, expected)) {
      cleanupFile(setupPath);
      return { ok: false, error: 'ダウンロードしたファイルのハッシュ検証に失敗しました（破損または改ざんの可能性）。更新を中止しました。' };
    }
    sendUpdateProgress('replace', 0);

    // .env（設定・APIキー）は resources/payload/.env＝インストール先内にある。
    // NSIS の上書きインストールで削除される可能性があるため、終了前に
    // %TEMP% へ退避し、インストール完了後に復元する。
    const envFile = path.join(process.resourcesPath || '', 'payload', '.env');
    const envBackup = path.join(os.tmpdir(), `craftmate-env-backup-${process.pid}`);
    let envBackedUp = false;
    try {
      if (fs.existsSync(envFile)) {
        fs.copyFileSync(envFile, envBackup);
        envBackedUp = true;
      }
    } catch (e) {
      console.warn('[CraftMate] .env backup for update failed:', e && e.message);
    }

    const actions = [
      'start "" /wait ' + q(setupPath) + ' /S',
    ];
    if (envBackedUp) {
      actions.push('if not exist ' + q(path.dirname(envFile)) + ' mkdir ' + q(path.dirname(envFile)));
      actions.push('copy /Y ' + q(envBackup) + ' ' + q(envFile) + ' >nul');
    }
    actions.push(
      'start "" ' + q(process.execPath),
      'del ' + q(setupPath) + ' 2>nul',
    );
    if (envBackedUp) actions.push('del ' + q(envBackup) + ' 2>nul');

    const scriptPath = writeWindowsUpdateScript(actions);
    spawnDetached(scriptPath);
    setTimeout(quitForUpdate, 800);
    return { ok: true };
  } catch (e) {
    cleanupFile(setupPath);
    return { ok: false, error: String((e && e.message) || e), cancelled: (e && e.message) === 'update-cancelled' };
  }
}

// ---------- AppImage アプリ内アップデート ----------
// AppImage は実行中のファイルを上書きできないため、
// 新バージョンを `<AppImage>.new` にダウンロードし、
// 脱出シェルスクリプトがこのプロセスの終了を待ってから
// 置き換えて再起動する方式を取る。
async function applyAppImageUpdate(opts) {
  if (process.platform !== 'linux') return { ok: false, error: 'このプラットフォームではアプリ内更新を利用できません。' };
  const appImage = process.env.APPIMAGE;
  if (!appImage) return { ok: false, error: 'AppImage 形式でのみ自動更新できます。deb / tarball 版は最新の AppImage を手動でダウンロードしてください。', manual: true };
  const downloadUrl = opts && opts.downloadUrl;
  if (!downloadUrl) return { ok: false, error: 'ダウンロードURLが取得できませんでした。' };
  try { assertOfficialDownloadUrl(downloadUrl); } catch (e) {
    return { ok: false, error: 'ダウンロードURLが公式リリースではありません: ' + (e && e.message) };
  }

  const target = appImage;
  const staging = target + '.new';
  const scriptPath = path.join(os.tmpdir(), 'craftmate-update-' + process.pid + '.sh');
  sendUpdateProgress('download', 0);
  try {
    await downloadToFile(downloadUrl, staging, (ratio) => {
      sendUpdateProgress('download', Math.round(ratio * 100));
    });

    // SHA256 検証は必須。GitHub API の digest または `<asset>.sha256`
    // サイドカーから期待値を解決できない場合は中止する
    // （検証なしの適用は改ざん検知ができないため許可しない）。
    const expected = await resolveExpectedSha256(downloadUrl, opts && opts.expectedSha256);
    if (!expected) {
      cleanupFile(staging);
      return { ok: false, error: 'チェックサムを取得できないため更新を中止しました。手動で最新版をダウンロードしてください。', manual: true };
    }
    if (!await verifyDownloadedFile(staging, expected)) {
      cleanupFile(staging);
      return { ok: false, error: 'ダウンロードしたファイルのハッシュ検証に失敗しました（破損または改ざんの可能性）。更新を中止しました。' };
    }

    fs.chmodSync(staging, 0o755);
    sendUpdateProgress('replace', 0);

    // このプロセスが終了するまで待ってから .new を本体に置き換えて再起動する。
    const script = [
      '#!/bin/sh',
      '# CraftMate AppImage updater: wait for app exit, then replace and relaunch',
      'TARGET="' + target.replace(/"/g, '\\"') + '"',
      'STAGING="' + staging.replace(/"/g, '\\"') + '"',
      'SELF="' + scriptPath.replace(/"/g, '\\"') + '"',
      'for i in $(seq 1 240); do',
      '  kill -0 ' + process.pid + ' 2>/dev/null || break',
      '  sleep 0.5',
      'done',
      'sleep 1',
      'mv -f "$STAGING" "$TARGET" && chmod +x "$TARGET"',
      'nohup "$TARGET" >/dev/null 2>&1 &',
      'rm -f "$SELF"',
      '',
    ].join('\n');
    fs.writeFileSync(scriptPath, script, { mode: 0o755 });
    const helper = spawn('sh', [scriptPath], { detached: true, stdio: 'ignore' });
    helper.unref();

    // 少し待ってから終了（IPC応答を返すため）
    setTimeout(quitForUpdate, 800);
    return { ok: true };
  } catch (e) {
    cleanupFile(staging);
    return { ok: false, error: String((e && e.message) || e), cancelled: (e && e.message) === 'update-cancelled' };
  }
}

// ---------- 更新 IPC ----------
async function applyDesktopUpdate(opts) {
  const mode = detectUpdateMode();
  if (mode === 'appimage') return applyAppImageUpdate(opts);
  if (mode === 'portable') return applyPortableUpdate(opts);
  if (mode === 'nsis') return applyNsisUpdate(opts);
  // manual: 自動更新非対応（macOS未署名DMG, deb/tar.gz, 開発環境等）
  return { ok: false, manual: true, error: 'manual-update-required', downloadUrl: opts && opts.downloadUrl };
}

function registerUpdateIpc() {
  ipcMain.handle('craftmate:update:apply', async (_event, opts) => {
    activeUpdateAbort = new AbortController();
    updateCancelRequested = false;
    try {
      return await applyDesktopUpdate(opts);
    } finally {
      activeUpdateAbort = null;
      activeUpdateReader = null;
      updateCancelRequested = false;
    }
  });
  ipcMain.handle('craftmate:update:cancel', () => {
    if (activeUpdateAbort || activeUpdateReader || updateCancelRequested) {
      updateCancelRequested = true;
      if (activeUpdateAbort) activeUpdateAbort.abort();
      if (activeUpdateReader) { try { activeUpdateReader.cancel().catch(() => { }); } catch (_) { } }
      return { ok: true };
    }
    return { ok: false };
  });
}

// ---------- GUI インストーラー（--install / --uninstall） ----------
function registerInstallerIpc() {
  ipcMain.handle('craftmate:status', () => desktopEntryStatus());
  ipcMain.handle('craftmate:install', () => installDesktopEntry());
  ipcMain.handle('craftmate:launch', () => {
    const result = installDesktopEntry();
    if (result.ok) {
      setTimeout(() => { app.relaunch(); app.exit(0); }, 300);
    }
    return result;
  });
  // 起動失敗/タイムアウト画面の「再試行」ボタンから呼ばれる。
  ipcMain.handle('craftmate:boot-retry', () => {
    if (!bootRunning) {
      diagLog('boot retry requested');
      void boot();
    }
    return { ok: true };
  });
}

function showInstaller() {
  registerInstallerIpc();
  const win = createWindow();
  win.setSize(560, 480);
  win.setResizable(false);
  win.loadFile(path.join(__dirname, 'installer.html'));
}

function resolvePayloadDir() {
  // Packaged: resources/payload (via electron-builder extraResources)
  const packaged = path.join(process.resourcesPath || '', 'payload');
  if (fs.existsSync(path.join(packaged, 'dist', 'index.js'))) return packaged;
  // Dev / unpacked: <repo>/craftmate-payload produced by build-release.sh
  const repoPayload = path.join(__dirname, '..', 'craftmate-payload');
  if (fs.existsSync(path.join(repoPayload, 'dist', 'index.js'))) return repoPayload;
  // Fallback: any craftmate-* staging dir
  const parent = path.join(__dirname, '..');
  try {
    for (const entry of fs.readdirSync(parent)) {
      const candidate = path.join(parent, entry);
      if (entry.startsWith('craftmate-') && fs.existsSync(path.join(candidate, 'dist', 'index.js'))) {
        return candidate;
      }
    }
  } catch (_) { /* ignore */ }
  return packaged;
}

let lastServerExit = null; // { code, signal }
let retryingWithSqlJs = false;
let serverExtraEnv = {};   // 追加で子プロセスへ渡す環境変数

function startServer(payloadDir) {
  diagLog(`startServer payloadDir=${payloadDir}`);
  const entry = path.join(payloadDir, 'dist', 'index.js');
  // 同梱の Node.js バイナリを優先使用する。
  // ELECTRON_RUN_AS_NODE で Electron を Node として使うと、
  // better-sqlite3 等のネイティブモジュールが ABI 不一致で SIGSEGV するため。
  // Windows では craftmate-node.exe、POSIX では craftmate-node として同梱される。
  const bundledNode = process.platform === 'win32'
    ? path.join(payloadDir, 'craftmate-node.exe')
    : path.join(payloadDir, 'craftmate-node');
  const useBundled = fs.existsSync(bundledNode);
  const execPath = useBundled ? bundledNode : process.execPath;

  // Electron 固有の環境変数を除去してから spawn する。
  // 特に LD_LIBRARY_PATH / LD_PRELOAD は Electron 同梱のライブラリを
  // 指し、子プロセス（craftmate-node + better-sqlite3）のロードを壊して
  // SIGSEGV を起こす原因になる（WSL 等で顕著）。
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.LD_PRELOAD;
  delete env.LD_LIBRARY_PATH;
  delete env.LD_AUDIT;
  // Electron が内部で使うパスも念のため除去（通常は未設定）
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  delete env.CHROME_DESKTOP;
  delete env.GIO_LAUNCHED_DESKTOP_FILE_PID;
  Object.assign(env, serverExtraEnv);
  env.CRAFTMATE_DESKTOP = '1';
  if (!useBundled) env.ELECTRON_RUN_AS_NODE = '1';

  // デバッグ: spawn 直前の環境を記録（原因切り分け用）
  console.log('[CraftMate] spawn:', execPath);
  console.log('[CraftMate] env: LD_LIBRARY_PATH=' + (env.LD_LIBRARY_PATH ?? '(unset)') +
    ' LD_PRELOAD=' + (env.LD_PRELOAD ?? '(unset)') +
    ' ELECTRON_RUN_AS_NODE=' + (env.ELECTRON_RUN_AS_NODE ?? '(unset)') +
    ' bundledNode=' + useBundled);
  try {
    const logPath = path.join(require('os').tmpdir(), 'CraftMate_server.log');
    fs.appendFileSync(logPath,
      `[${new Date().toISOString()}] spawn ${execPath} bundled=${useBundled} ` +
      `LD_LIBRARY_PATH=${env.LD_LIBRARY_PATH ?? 'unset'} LD_PRELOAD=${env.LD_PRELOAD ?? 'unset'}\n`);
  } catch (_) { /* ignore */ }

  serverProc = spawn(execPath, [entry], {
    cwd: payloadDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Linux/WSL では detached でプロセスグループを分離し、
    // 終了時にグループ全体へシグナルを送れるようにする。
    detached: process.platform !== 'win32',
  });
  serverProc.stdout.on('data', d => process.stdout.write('[server] ' + d));
  // パッケージ版では stderr が失われるため、末尾2KBを保持して終了時にログへ出す
  let stderrTail = '';
  serverProc.stderr.on('data', d => {
    process.stderr.write('[server] ' + d);
    stderrTail = (stderrTail + d.toString()).slice(-2048);
  });
  serverProc.on('error', (err) => {
    diagLog(`spawn error: ${err && err.message}`);
  });
  serverProc.on('exit', (code, signal) => {
    lastServerExit = { code, signal };
    serverProc = null;
    diagLog(`server exited code=${code} signal=${signal} stderrTail=${JSON.stringify(stderrTail)}`);
    const crashSignal = signal === 'SIGSEGV' || signal === 'SIGABRT' || signal === 'SIGILL' || signal === 'SIGTRAP';
    if (!quitting && crashSignal && !serverExtraEnv.CRAFTMATE_USE_SQLJS) {
      // ネイティブモジュールのクラッシュ（WSL等）→ sql.js 互換モードで自動再起動
      retryingWithSqlJs = true;
      console.log(`[CraftMate] server crashed (${signal}); retrying with CRAFTMATE_USE_SQLJS=1 compatibility mode`);
      try {
        const logPath = path.join(require('os').tmpdir(), 'CraftMate_server.log');
        fs.appendFileSync(logPath, `[${new Date().toISOString()}] native crash (${signal}) -> retry with sql.js mode\n`);
      } catch (_) { /* ignore */ }
      showInfoScreen('ネイティブモジュールがクラッシュしたため、互換モード（sql.js）で再起動しています…');
      try {
        serverExtraEnv.CRAFTMATE_USE_SQLJS = '1';
        startServer(payloadDir);
      } catch (e) {
        console.error('[CraftMate] sql.js retry failed:', e);
      }
      return;
    }
    if (!quitting) {
      retryingWithSqlJs = false;
      console.error(`[CraftMate] server exited unexpectedly (code=${code}, signal=${signal})`);
    }
  });
  return serverProc;
}

function tcpProbe(timeoutMs) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: DASHBOARD_HOST, port: DASHBOARD_PORT, timeout: timeoutMs }, () => {
      sock.destroy();
      resolve(true);
    });
    sock.on('error', () => resolve(false));
    sock.on('timeout', () => { sock.destroy(); resolve(false); });
  });
}

// /api/version の応答が本当に BlockWhiz/CraftMate かを確認する。
// 単なる「HTTP <500」だとポート3000を使う別アプリを誤認するため、
// version/platform/arch（新しい版は app マーカー）を必須とする。
function isOurDashboard(json) {
  if (!json || typeof json !== 'object') return false;
  if (json.app === 'blockwhiz' || json.app === 'craftmate') return true;
  return typeof json.version === 'string' && /^[0-9]/.test(json.version)
    && typeof json.platform === 'string' && typeof json.arch === 'string';
}

async function fetchDashboardVersion() {
  try {
    const res = await fetch(`${DASHBOARD_URL}/api/version`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { http: res.status, json: null };
    const json = await res.json().catch(() => null);
    return { http: res.status, json };
  } catch (_) {
    return { http: 0, json: null };
  }
}

// 'ours'    : 本物の BlockWhiz ダッシュボードが応答
// 'foreign' : HTTP は応答するが別アプリ（ポート占有）
// 'unknown' : TCP は開いているが HTTP が応答しない（起動途中/Wedged の可能性）
// 'down'    : 応答なし
async function probeDashboardState(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { http, json } = await fetchDashboardVersion();
    if (json) {
      if (isOurDashboard(json)) return 'ours';
      return 'foreign'; // HTTP応答があるのに我々の形式でない = 別アプリ確定
    }
    if (http === 0) {
      // HTTP が取れない。TCP が開いていれば起動途中か wedged の可能性
      if (await tcpProbe(1200)) {
        if (Date.now() > deadline) return 'unknown';
        await new Promise(r => setTimeout(r, 500));
        continue;
      }
      if (Date.now() > deadline) return 'down';
      await new Promise(r => setTimeout(r, 500));
      continue;
    }
    // HTTP ステータスは返るが JSON でない（別アプリのHTML等）
    if (http > 0 && http < 500) return 'foreign';
    if (Date.now() > deadline) return 'down';
    await new Promise(r => setTimeout(r, 500));
  }
}

function probeDashboard(timeoutMs) {
  return probeDashboardState(timeoutMs).then(s => s === 'ours' || s === 'unknown');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'BlockWhiz',
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    autoHideMenuBar: true,
    backgroundColor: '#0b0f14',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  mainWindow.removeMenu();
  // window.open（OAuth認証ページ等）はアプリ内ウィンドウを増やさず
  // システムブラウザで開く。ポップアップ自体は拒否する。
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch(() => { });
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('render-process-gone', () => app.quit());
  mainWindow.on('closed', () => { mainWindow = null; });
  return mainWindow;
}

// スプラッシュ/情報/エラー画面は既存ウィンドウを再利用する。
// 新規ウィンドウを作ると「Starting server...」が残ってしまうため。
function reuseOrCreateWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  return createWindow();
}

function showInfoScreen(message) {
  const win = reuseOrCreateWindow();
  const html = `<!doctype html><html><body style="background:#0b0f14;color:#e4e4e7;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="max-width:520px;text-align:center"><h2 style="color:#fbbf24">BlockWhiz</h2><p>${message.replace(/</g, '&lt;')}</p></div></body></html>`;
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

function showTimeoutScreen() {
  const win = reuseOrCreateWindow();
  const html = `<!doctype html><html><body style="background:#0b0f14;color:#e4e4e7;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="max-width:520px;text-align:center"><h2 style="color:#fbbf24">BlockWhiz</h2><p>サーバーは起動していますが、ダッシュボードへの応答が確認できませんでした。</p><p style="color:#a1a1aa;font-size:13px">ブラウザで <b>http://127.0.0.1:3000</b> を直接開くか、下のボタンで再試行してください。</p><div style="margin-top:16px;display:flex;gap:10px;justify-content:center"><button onclick="window.craftmateBoot&&window.craftmateBoot.retry()" style="padding:10px 24px;font-size:15px;border:none;border-radius:8px;background:#22c55e;color:#fff;cursor:pointer">再試行</button><button onclick="location.reload()" style="padding:10px 24px;font-size:15px;border:none;border-radius:8px;background:#334155;color:#fff;cursor:pointer">再読み込み</button></div></div></body></html>`;
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

function showError(message) {
  const win = reuseOrCreateWindow();
  const html = `<!doctype html><html><body style="background:#0b0f14;color:#e4e4e7;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="max-width:520px;text-align:center"><h2 style="color:#f87171">BlockWhiz server failed to start</h2><pre style="white-space:pre-wrap;color:#a1a1aa;font-size:12px">${message.replace(/</g, '&lt;')}</pre><p style="color:#a1a1aa;font-size:13px">サーバーログは stderr / CraftMate_server.log を確認してください。</p><div style="margin-top:16px;display:flex;gap:10px;justify-content:center"><button onclick="window.craftmateBoot&&window.craftmateBoot.retry()" style="padding:10px 24px;font-size:15px;border:none;border-radius:8px;background:#22c55e;color:#fff;cursor:pointer">再試行</button></div></div></body></html>`;
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

// ポート3000が別アプリに占有されている場合の画面
function showPortConflictScreen() {
  const win = reuseOrCreateWindow();
  const html = `<!doctype html><html><body style="background:#0b0f14;color:#e4e4e7;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="max-width:520px;text-align:center"><h2 style="color:#fbbf24">BlockWhiz</h2><p>ポート 3000 は別のアプリケーションが使用しています。</p><p style="color:#a1a1aa;font-size:13px">BlockWhiz のダッシュボードではないサーバーが応答しています。ポート3000を使用しているアプリを終了してから、再試行してください。</p><div style="margin-top:16px;display:flex;gap:10px;justify-content:center"><button onclick="window.craftmateBoot&&window.craftmateBoot.retry()" style="padding:10px 24px;font-size:15px;border:none;border-radius:8px;background:#22c55e;color:#fff;cursor:pointer">再試行</button></div></div></body></html>`;
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

let bootRunning = false;

async function boot() {
  if (bootRunning) return;
  bootRunning = true;
  try {
    await bootInner();
  } finally {
    bootRunning = false;
  }
}

async function bootInner() {
  diagLog('boot() start');
  const payloadDir = resolvePayloadDir();
  payloadDirGlobal = payloadDir;
  diagLog(`payload dir: ${payloadDir}`);
  console.log('[CraftMate] payload dir:', payloadDir);

  // AppImage の場合はアプリケーションメニューへ自動登録（冪等・軽量）
  if (process.platform === 'linux' && process.env.APPIMAGE && app.isPackaged) {
    const reg = installDesktopEntry();
    console.log('[CraftMate] desktop entry:', JSON.stringify(reg));
  }

  // 起動速度改善: ウィンドウを最初に表示するが、最初は「確認中」の
  // ニュートラル表示。「Starting server…」は実際にサーバー起動が
  // 必要になった時点でのみ表示する。
  const win = createWindow();
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
    '<!doctype html><html><body style="background:#0b0f14;color:#e4e4e7;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="text-align:center"><h2>BlockWhiz</h2><p>サーバーの状態を確認しています…</p></div></body></html>'));

  // 既に本物のダッシュボードが動いていれば起動処理は一切行わない。
  // 別アプリがポート3000を占有している場合は誤認せず専用画面を出す。
  const pre = await probeDashboardState(1500);
  diagLog(`probeDashboardState(pre-start) => ${pre}`);
  if (pre === 'ours' || pre === 'unknown') {
    console.log(`[CraftMate] dashboard already reachable (${pre}), attaching window only`);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(DASHBOARD_URL);
    return;
  }
  if (pre === 'foreign') {
    diagLog('port 3000 is held by a non-BlockWhiz process');
    showPortConflictScreen();
    return;
  }

  // ここから実際にサーバー起動が必要 → 「Starting server…」を表示
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
    '<!doctype html><html><body style="background:#0b0f14;color:#e4e4e7;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="text-align:center"><h2>BlockWhiz</h2><p>Starting server…</p></div></body></html>'));

  // ポート3000を掴む古い CraftMate サーバーが残っていれば掃除してから起動
  await sweepPort3000();

  startServer(payloadDir);

  const deadline = Date.now() + SERVER_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const st = await probeDashboardState(1500);
    if (st === 'ours') {
      diagLog('dashboard ready');
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(DASHBOARD_URL);
      }
      return;
    }
    if (st === 'foreign') {
      // 起動中に別プロセスがポートを奪った（通常は起きない）
      diagLog('port 3000 taken by foreign process during startup');
      showPortConflictScreen();
      return;
    }
    if (!serverProc && !retryingWithSqlJs) { diagLog('server died during startup wait'); break; } // server died
    await new Promise(r => setTimeout(r, 500));
  }
  // TCPプローブで最終確認: HTTPが詰まっていてもポートが開いていれば
  // ダッシュボードURLをそのまま開く（ブラウザ側の再試行に任せる）
  const tcpOk = await tcpProbe(2000);
  diagLog(`tcpProbe(final) => ${tcpOk} serverProc=${!!serverProc}`);
  if (tcpOk) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL(DASHBOARD_URL);
    }
    return;
  }
  if (!serverProc) {
    const sig = lastServerExit && lastServerExit.signal;
    if (sig === 'SIGSEGV' || sig === 'SIGABRT' || sig === 'SIGILL') {
      showError('The server crashed during startup (signal=' + sig + ').\n\n' +
        'This usually means a native module (e.g. better-sqlite3) failed to load.\n' +
        'DBの初期化に失敗しました。最新版を再ダウンロードするか、\n' +
        'ポータブル版 craftmate-linux-*.tar.gz をお試しください。');
    } else {
      showError('The server process exited before the dashboard became ready.\n' +
        'code=' + (lastServerExit && lastServerExit.code) + ' signal=' + sig +
        '\n\n再試行ボタン、またはアプリの再起動をお試しください。');
    }
  } else {
    showTimeoutScreen();
  }
}

function killServer() {
  if (!serverProc) return;
  const proc = serverProc;
  serverProc = null;
  const isPosix = process.platform !== 'win32';
  try {
    if (isPosix && proc.pid) {
      // detached spawn で作ったプロセスグループごと終了させる。
      // WSL等で SIGTERM が子に届かないケースに備え、負のPIDでグループ送信。
      process.kill(-proc.pid, 'SIGTERM');
    } else {
      proc.kill('SIGTERM');
    }
  } catch (_) {
    try { proc.kill('SIGTERM'); } catch (_) { /* ignore */ }
  }
  setTimeout(() => {
    try {
      if (isPosix && proc.pid) process.kill(-proc.pid, 'SIGKILL');
      else if (!proc.killed) proc.kill('SIGKILL');
    } catch (_) { /* ignore */ }
  }, 3000).unref();
}

// アプリ内更新用の終了処理。
// app.exit(0) は before-quit / will-quit を発火しないため killServer() が
// 呼ばれず、detached spawn の craftmate-node が孤児プロセスとして :3000 を
// 保持し続け、更新後アプリが probeDashboard で旧サーバーにアタッチして
// しまう（/api/version が旧版を返し続ける）。
// ここでは quit イベントを通る app.quit() を使い、サーバー停止を確認して
// から終了する。ヘルパースクリプトは本プロセスの終了を待ってから
// 置換・再起動するため、サーバー停止を先に済ませる必要がある。
function quitForUpdate() {
  quitting = true;
  const proc = serverProc;
  killServer();
  const finish = () => app.quit();
  if (!proc) return finish();
  // 'exit' 発火まで待つ（通常は SIGTERM で即終了。最悪でも killServer の
  // SIGKILL フォールバック(3s)で落ちる）。応答不能時は 4.5s で打ち切る。
  const timer = setTimeout(finish, 4500);
  if (timer.unref) timer.unref();
  proc.once('exit', () => {
    clearTimeout(timer);
    finish();
  });
}

const gotLock = app.requestSingleInstanceLock();
diagLog(`requestSingleInstanceLock => ${gotLock}`);
const installerMode = process.argv.includes('--install') || process.argv.includes('--uninstall');
if (!gotLock) {
  diagLog('no single-instance lock; quitting (another instance assumed running)');
  app.quit();
} else {
  app.on('second-instance', () => {
    diagLog('second-instance event');
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerUpdateIpc();
    if (installerMode) showInstaller();
    else boot();
  });

  app.on('window-all-closed', () => {
    quitting = true;
    killServer();
    sweepPayloadProcesses();
    app.quit();
  });

  app.on('before-quit', () => {
    quitting = true;
    killServer();
    sweepPayloadProcesses();
  });

  app.on('will-quit', () => {
    killServer();
    sweepPayloadProcesses();
  });
}
