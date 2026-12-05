// 認証ゲート: 未ログインならログイン画面へリダイレクト
// （ログイン済みセッションはサーバー側で暗号化保存され、次回起動時に自動復帰する）
(async () => {
  try {
    const res = await fetch('/api/auth/status', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    if (data && data.authenticated === false) {
      window.location.replace('/login.html');
    }
  } catch { /* サーバー未応答時は従来通り表示 */ }
})();

// サーバー側が WebSocket 専用のため polling を無効化する。
// polling の長時間接続がサーバーのHTTPパーサーを不安定にする問題の回避策。
const socket = io({ transports: ['websocket'] });

// ---- グローバルエラーハンドリング：クリック後のサイレントエラーを可視化 ----
window.addEventListener('error', (event) => {
  console.error('[UI] Uncaught error:', event.error || event.message);
  if (typeof appendLog === 'function') {
    appendLog({ status: 'error', timestamp: new Date().toLocaleTimeString(), thought: 'UIエラー: ' + (event.message || 'unknown') });
  }
});
window.addEventListener('unhandledrejection', (event) => {
  console.error('[UI] Unhandled promise rejection:', event.reason);
});
socket.on('connect_error', (err) => {
  console.error('[UI] Socket.IO connection error:', err);
});

// ---- UI モーション設定（アニメーション ON/OFF・動きを減らす）----
// 正はサーバーの .env（UI_ANIMATIONS / UI_REDUCED_MOTION）。
// localStorage は /api/status 到着前の初回描画フラッシュ防止キャッシュ。
const UI_PREFS_KEY = 'craftmate.uiPrefs.v1';
function readCachedUiPrefs() {
  try { return JSON.parse(localStorage.getItem(UI_PREFS_KEY)) || null; } catch { return null; }
}
function applyUiPrefs(ui) {
  if (!ui) return;
  const animationsEnabled = ui.animationsEnabled !== false;
  const userReduce = ui.reducedMotion === true;
  const osReduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  document.documentElement.classList.toggle('bw-anim-off', !animationsEnabled);
  document.documentElement.classList.toggle('bw-reduce-motion', userReduce || osReduce);
  try { localStorage.setItem(UI_PREFS_KEY, JSON.stringify({ animationsEnabled, reducedMotion: userReduce })); } catch { }
}
applyUiPrefs(readCachedUiPrefs());
if (window.matchMedia) {
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const onMotionPreferenceChange = () => applyUiPrefs(readCachedUiPrefs());
  if (motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionPreferenceChange);
  else if (motionQuery.addListener) motionQuery.addListener(onMotionPreferenceChange);
}

// 要素が存在しない場合でもスクリプト全体が落ちないようにするヘルパー
function on(element, event, handler) {
  if (element && typeof element.addEventListener === 'function') {
    element.addEventListener(event, handler);
  }
}

const translate = (key, values) => (window.craftMateI18n ? window.craftMateI18n.t(key, values) : key);
let mcNameDb = { items: {}, entities: {}, biomes: {} };
fetch('/minecraft-names.json')
  .then(res => res.json())
  .then(data => {
    if (data) {
      mcNameDb = data;
      if (lastRenderedStatus) renderStatus(lastRenderedStatus);
    }
  })
  .catch(err => console.warn('Could not load minecraft-names.json:', err));
let lastRenderedStatus = null;
function updateLlmLabel(provider, model) {
  if (llmInfo) {
    llmInfo.classList.remove('loading');
    llmInfo.textContent = translate('aiBrain', { provider: String(provider || '').toUpperCase(), model: model || '' });
  }
}

document.addEventListener('craftmate-language-changed', () => {
  if (!llmInfo) return;
  const match = llmInfo.textContent.match(/(?:AI Brain|AI 脳):\s*([^ (]+)\s*\((.*)\)$/);
  if (match) updateLlmLabel(match[1], match[2]);
  if (lastRenderedStatus) renderStatus(lastRenderedStatus);
});

// DOM要素
const connStatus = document.getElementById('connection-status');
const llmInfo = document.getElementById('llm-info');
const hpBar = document.getElementById('hp-bar');
const hpVal = document.getElementById('hp-val');
const foodBar = document.getElementById('food-bar');
const foodVal = document.getElementById('food-val');
const posVal = document.getElementById('pos-val');
const dimVal = document.getElementById('dimension-val');
const biomeVal = document.getElementById('biome-val');
const timeVal = document.getElementById('time-val');
const heldVal = document.getElementById('held-val');

const armorHelmet = document.getElementById('armor-helmet');
const armorChest = document.getElementById('armor-chest');
const armorLegs = document.getElementById('armor-legs');
const armorBoots = document.getElementById('armor-boots');

const invCount = document.getElementById('inv-count');
const invContainer = document.getElementById('inventory-container');
const inventoryModal = document.getElementById('inventory-modal');
const inventoryModalContainer = document.getElementById('inventory-modal-container');
const showAllInventoryButton = document.getElementById('btn-show-all-inventory');
const entitiesContainer = document.getElementById('entities-container');

const screenShareToggle = document.getElementById('screen-share-toggle');
const botScreenModal = document.getElementById('bot-screen-modal');
const botScreenView = document.getElementById('bot-screen-view');
const closeBotScreen = document.getElementById('close-bot-screen');

if (llmInfo) llmInfo.classList.add('loading');

if (screenShareToggle) {
  on(screenShareToggle, 'change', (e) => {
    if (e.target.checked) {
      socket.emit('start-screen-share');
      fetchWithLocalSettingsAuth('/api/launch-screen-viewer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }).then(async response => {
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          console.warn('Could not launch the screen viewer:', data.error || response.status);
          if (typeof showSettingsMessage === 'function') {
            showSettingsMessage(data.error || 'Could not launch the screen viewer.', 'error');
          }
        }
      }).catch(error => {
        console.warn('Could not launch the screen viewer:', error);
        if (typeof showSettingsMessage === 'function') {
          showSettingsMessage(String(error && error.message ? error.message : error), 'error');
        }
      });
    } else {
      socket.emit('stop-screen-share');
      if (botScreenModal) botScreenModal.hidden = true;
    }
  });
}

socket.on('bot-screen', (base64Image) => {
  if (botScreenView) botScreenView.src = 'data:image/jpeg;base64,' + base64Image;
});

function closeBotScreenModal() {
  if (botScreenModal) botScreenModal.hidden = true;
  if (screenShareToggle) screenShareToggle.checked = false;
  socket.emit('stop-screen-share');
}

if (closeBotScreen) {
  on(closeBotScreen, 'click', closeBotScreenModal);
}
if (botScreenModal) {
  on(botScreenModal.querySelector('[data-close-bot-screen]'), 'click', closeBotScreenModal);
}

const taskText = document.getElementById('current-task-text');
const btnCancel = document.getElementById('btn-cancel');
const logsContainer = document.getElementById('logs-container');
const commandForm = document.getElementById('command-form');
const commandInput = document.getElementById('command-input');

// 初期設定・ステータス読み込み
fetch('/api/status')
  .then(res => res.json())
  .then(data => {
    updateConnectionUI(data.connected);
    if (data.ui) applyUiPrefs(data.ui);
    if (data.config) {
      updateLlmLabel(data.config.provider, data.config.model);
    }
    if (data.status) {
      renderStatus(data.status);
    }
  })
  .catch(err => console.error('Initial fetch failed:', err));

// ---- 現在バージョン表示 ----
fetch('/api/version')
  .then(res => res.json())
  .then(data => {
    const el = document.getElementById('app-version');
    if (el && data && data.version) el.textContent = 'v' + data.version;
  })
  .catch(() => { });

// ---- アップデート通知バー ----
const updateBanner = document.getElementById('update-banner');
const updateBannerText = document.getElementById('update-banner-text');
const updateBannerApply = document.getElementById('update-banner-apply');
const updateBannerLater = document.getElementById('update-banner-later');
let updateCheckInfo = null;

function dismissUpdateBanner(latestVersion) {
  console.log('Update banner dismissed', latestVersion);
  try { sessionStorage.setItem('cm-dismissed-update', String(latestVersion)); } catch (_) { }
  if (updateBanner) {
    updateBanner.classList.remove('show');
    updateBanner.hidden = true;
  }
}

function showUpdateBanner(info) {
  if (!updateBanner || !updateBannerText || !updateBannerApply || !updateBannerLater) return;
  if (info.latestVersion) {
    try {
      if (sessionStorage.getItem('cm-dismissed-update') === String(info.latestVersion)) return;
    } catch (_) { }
  }
  updateCheckInfo = info;
  const latest = info.latestVersion || '?';
  const current = info.currentVersion || '?';
  let bannerText = translate('updateBannerAvailable', { latest, current });
  // 保険: 何らかの理由でプレースホルダーが残った場合は強制置換する
  if (!bannerText || bannerText === 'updateBannerAvailable' || bannerText.includes('{')) {
    bannerText = `A new version v${latest} is available (current: v${current}).`;
  }
  bannerText = bannerText
    .replaceAll('{latest}', String(latest))
    .replaceAll('{current}', String(current))
    .replaceAll('{version}', String(latest));
  updateBannerText.textContent = bannerText;
  updateBannerApply.textContent = info.canAutoUpdate ? translate('updateNow') : translate('updateDownloadManual');
  updateBannerLater.textContent = translate('later');
  updateBanner.hidden = false;
  // スライドダウンアニメーション用に次フレームで .show を付与
  requestAnimationFrame(() => requestAnimationFrame(() => updateBanner.classList.add('show')));
}

function showUpdateBannerError(message) {
  // 設定パネル内のメッセージは非表示のため、バナー自体にエラーを表示する
  console.error('[UpdateBanner] error:', message);
  if (updateBannerText) updateBannerText.textContent = message;
  if (updateBannerApply) {
    updateBannerApply.disabled = false;
    updateBannerApply.textContent = (updateCheckInfo && !updateCheckInfo.canAutoUpdate)
      ? translate('updateDownloadManual')
      : translate('updateNow');
  }
}

// Electron デスクトップ版（Linux AppImage 等）: IPC 経由でアプリ内更新。
// 新しい AppImage をダウンロード→SHA256検証→置き換え→自動再起動まで行う。
// バナーと設定画面の両方から使う共通処理。
async function applyUpdateViaIpc(info, onProgress) {
  if (!(window.craftmateUpdate && typeof window.craftmateUpdate.apply === 'function')) {
    throw new Error('desktop-update-unavailable');
  }
  if (!info.downloadUrl) throw new Error('no-download-url');
  if (window.craftmateUpdate.onProgress) {
    window.craftmateUpdate.onProgress((d) => { try { if (onProgress) onProgress(d); } catch (_) { } });
  }
  const result = await window.craftmateUpdate.apply({
    downloadUrl: info.downloadUrl,
    latestVersion: info.latestVersion,
    expectedSha256: info.assetDigest || null,
  });
  // 自動更新非対応モード（macOS未署名DMG / deb / tar.gz / 開発環境）:
  // 正しいアセットのダウンロードページを開いて手動更新へ誘導する。
  if (result && result.manual) {
    window.open(info.downloadUrl || info.releaseUrl || 'https://github.com/kurageno8156-lgtm/blockwhiz/releases/latest', '_blank');
    return 'manual';
  }
  if (result && result.cancelled) {
    throw new Error(translate('updateCancelled'));
  }
  if (!result || result.ok !== true) {
    throw new Error((result && result.error) || translate('updateFailed'));
  }
  return 'ok';
}

// 既存のアップデート処理を実行する共通関数（バナー・設定ダイアログ共用）。
// - Electron IPC がある場合: アプリ内更新（DL→SHA256検証→適用→再起動）
//   updateMode='manual'（macOS DMG / deb / tar.gz 等）は IPC を使わず手動DL
// - Windows旧ペイロード: /api/launch-updater で CraftMate_Updater.exe を起動
// - その他: 自OS用アセットまたはリリースページをブラウザで開く
// 成功時は updatePending=true。失敗時は例外を投げる。
async function performPlatformUpdate(info, onProgress) {
  const ipcCapable = window.craftmateUpdate && typeof window.craftmateUpdate.apply === 'function';
  const autoMode = !info.updateMode || info.updateMode !== 'manual';
  if (ipcCapable && info.downloadUrl && autoMode) {
    const r = await applyUpdateViaIpc(info, onProgress);
    if (r === 'manual') return 'manual'; // 手動DLを開いた（更新は未適用）
    updatePending = true;
    return 'ok';
  }
  if (info.platform === 'win32') {
    const response = await fetchWithLocalSettingsAuth('/api/launch-updater', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const result = await response.json().catch(() => ({}));
    if (result.manualUpdate === true) {
      throw new Error(result.error || translate('updaterLaunchFailed'));
    }
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    updatePending = true;
    return;
  }
  // Linux/macOS/その他: 自OS用アセット（またはリリースページ）をブラウザで開く
  window.open(info.downloadUrl || info.releaseUrl || 'https://github.com/kurageno8156-lgtm/blockwhiz/releases/latest', '_blank');
  return 'manual';
}

async function applyUpdateFromBanner() {
  const info = updateCheckInfo;
  if (!info) {
    console.warn('[UpdateBanner] apply clicked but updateCheckInfo is null');
    return;
  }
  console.log('[UpdateBanner] apply clicked', JSON.stringify({ platform: info.platform, canAutoUpdate: info.canAutoUpdate, latest: info.latestVersion }));
  updateBannerApply.disabled = true;
  try {
    await performPlatformUpdate(info, (d) => {
      if (!updateBannerText) return;
      if (d.phase === 'verify') {
        updateBannerText.textContent = translate('updateVerifying');
      } else if (d.phase === 'replace') {
        updateBannerText.textContent = translate('updateApplying');
      } else {
        updateBannerText.textContent = translate('updateDownloading') + ' ' + (d.percent || 0) + '%';
      }
    });
    dismissUpdateBanner(info.latestVersion);
  } catch (error) {
    updateBannerApply.disabled = false;
    const message = (error && error.message) || translate('updateFailed');
    // 自動更新に失敗: Linux/macOS は OS別アセットの手動ダウンロードを許可。
    // Windows では exe ダウンロードを開かずエラー表示のみ（多層防御）。
    if ((info.platform === 'linux' || info.platform === 'darwin') && (info.downloadUrl || info.releaseUrl)) {
      window.open(info.downloadUrl || info.releaseUrl, '_blank');
      dismissUpdateBanner(info.latestVersion);
    } else {
      showUpdateBannerError(message);
    }
  }
}

// Windows以外でアップデーターが拒否された場合: 自OS用の最新版をブラウザで開く
async function openManualUpdateDownload() {
  try {
    const res = await fetch('/api/version/check', { signal: AbortSignal.timeout(12000) });
    const info = await res.json();
    // Windows では絶対に他OSアセットを開かない（多層防御）
    if (info.platform === 'win32') return;
    window.open(info.downloadUrl || info.releaseUrl || 'https://github.com/kurageno8156-lgtm/blockwhiz/releases/latest', '_blank');
  } catch (_) {
    window.open('https://github.com/kurageno8156-lgtm/blockwhiz/releases/latest', '_blank');
  }
}

async function checkForUpdates() {
  try {
    const res = await fetch('/api/version/check', { signal: AbortSignal.timeout(12000) });
    if (!res.ok) return;
    const info = await res.json();
    if (info && info.updateAvailable) showUpdateBanner(info);
  } catch (_) { /* GitHub未到達時は静かにスキップ */ }
}

on(updateBannerApply, 'click', applyUpdateFromBanner);
on(updateBannerLater, 'click', () => {
  console.log('Update banner "later" clicked');
  if (updateCheckInfo) dismissUpdateBanner(updateCheckInfo.latestVersion);
  else if (updateBanner) {
    updateBanner.classList.remove('show');
    updateBanner.hidden = true;
  }
});

// ---- アップデート確認ダイアログ（設定画面の「アップデートを確認」ボタン用）----
const updateDialog = document.getElementById('update-dialog');
const updateDialogBody = document.getElementById('update-dialog-body');
const updateDialogActions = document.getElementById('update-dialog-actions');
let updateDialogInfo = null;
let updateCheckBusy = false;
let updateApplyBusy = false;

function updateDialogClear() {
  if (updateDialogBody) updateDialogBody.textContent = '';
  if (updateDialogActions) updateDialogActions.textContent = '';
}

function updateDialogMessage(text, kind) {
  const p = document.createElement('p');
  p.className = 'update-dialog-message' + (kind ? ' ' + kind : '');
  p.textContent = text;
  return p;
}

function updateDialogVersionRow(label, version, isLatest) {
  const row = document.createElement('div');
  row.className = 'update-version-row' + (isLatest ? ' latest' : '');
  const labelEl = document.createElement('span');
  labelEl.className = 'update-version-label';
  labelEl.textContent = label;
  const valueEl = document.createElement('span');
  valueEl.className = 'update-version-value';
  valueEl.textContent = 'v' + version;
  row.appendChild(labelEl);
  row.appendChild(valueEl);
  return row;
}

function updateDialogButton(label, primary, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  if (primary) b.className = 'update-dialog-primary';
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

function showUpdateDialogChecking() {
  updateDialogClear();
  if (updateDialogBody) updateDialogBody.appendChild(updateDialogMessage(translate('updateChecking')));
}

function showUpdateDialogResult(info) {
  updateDialogInfo = info;
  updateDialogClear();
  if (!updateDialogBody || !updateDialogActions) return;
  const current = info.currentVersion || '?';
  const latest = info.latestVersion || '?';
  updateDialogBody.appendChild(updateDialogVersionRow(translate('updateDialogCurrent'), current, false));
  updateDialogBody.appendChild(updateDialogVersionRow(
    info.updateAvailable ? translate('updateDialogNewest') : translate('updateDialogLatest'),
    latest, !info.updateAvailable));
  if (info.updateAvailable) {
    updateDialogBody.appendChild(updateDialogMessage(translate('updateAvailableMsg'), 'ok'));
    updateDialogActions.appendChild(updateDialogButton(translate('updateNowLong'), true, () => applyUpdateFromDialog(info)));
    updateDialogActions.appendChild(updateDialogButton(translate('later'), false, closeUpdateDialog));
  } else {
    updateDialogBody.appendChild(updateDialogMessage(translate('updateUpToDateMsg'), 'ok'));
    updateDialogActions.appendChild(updateDialogButton(translate('close'), false, closeUpdateDialog));
  }
}

function showUpdateDialogError() {
  updateDialogInfo = null;
  updateDialogClear();
  if (!updateDialogBody || !updateDialogActions) return;
  updateDialogBody.appendChild(updateDialogMessage(translate('updateCheckFailedMsg'), 'error'));
  updateDialogActions.appendChild(updateDialogButton(translate('retry'), true, () => { void runUpdateCheck(); }));
  updateDialogActions.appendChild(updateDialogButton(translate('close'), false, closeUpdateDialog));
}

function closeUpdateDialog() {
  if (updateApplyBusy) return; // 更新適用中は閉じない
  if (updateDialog) updateDialog.hidden = true;
  updateDialogInfo = null;
}

async function runUpdateCheck() {
  if (updateCheckBusy || updateApplyBusy) return;
  updateCheckBusy = true;
  const button = document.getElementById('btn-check-updates');
  if (button) button.disabled = true;
  if (updateDialog) updateDialog.hidden = false;
  showUpdateDialogChecking();
  try {
    const res = await fetch('/api/version/check', { signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const info = await res.json();
    // checkError または latestVersion 未取得は失敗として扱う
    if (!info || info.checkError || !info.latestVersion) {
      throw new Error((info && info.checkError) || 'no latest version');
    }
    showUpdateDialogResult(info);
  } catch (error) {
    console.warn('[UpdateDialog] check failed:', error);
    showUpdateDialogError();
  } finally {
    updateCheckBusy = false;
    if (button) button.disabled = false;
  }
}

// アプリ内更新（IPC）のダウンロード中に表示するキャンセルボタン。
// 進捗表示のたびに actions が再描画されるため、その都度付け直す。
function appendUpdateCancelButton() {
  if (!updateDialogActions) return;
  if (!(window.craftmateUpdate && typeof window.craftmateUpdate.cancel === 'function')) return;
  const cancelBtn = updateDialogButton(translate('updateCancel'), false, () => {
    try { window.craftmateUpdate.cancel(); } catch (_) { }
  });
  cancelBtn.id = 'update-dialog-cancel';
  updateDialogActions.appendChild(cancelBtn);
}

async function applyUpdateFromDialog(info) {
  if (!info || updateApplyBusy) return;
  updateApplyBusy = true;
  if (updateDialogActions) {
    updateDialogActions.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    if (info.updateMode !== 'manual') appendUpdateCancelButton();
  }
  try {
    const updateResult = await performPlatformUpdate(info, (d) => {
      if (!updateDialogBody) return;
      updateDialogClear();
      const phaseText = d.phase === 'verify' ? translate('updateVerifying')
        : d.phase === 'replace' ? translate('updateApplying')
        : translate('updateDownloading') + ' ' + (d.percent || 0) + '%';
      updateDialogBody.appendChild(updateDialogMessage(phaseText));
      appendUpdateCancelButton();
    });
    updateApplyBusy = false;
    closeUpdateDialog();
    showSettingsMessage(
      updateResult === 'manual' ? translate('updateManualOpened') : translate('updaterLaunched'),
      'success');
  } catch (error) {
    updateApplyBusy = false;
    updateDialogClear();
    if (updateDialogBody) {
      updateDialogBody.appendChild(updateDialogMessage((error && error.message) || translate('updateFailed'), 'error'));
    }
    if (updateDialogActions) {
      updateDialogActions.appendChild(updateDialogButton(translate('close'), false, closeUpdateDialog));
    }
  }
}

document.querySelectorAll('[data-close-update-dialog]').forEach((el) => {
  el.addEventListener('click', closeUpdateDialog);
});

// 起動時 + 1時間ごとに更新確認
checkForUpdates();
setInterval(checkForUpdates, 60 * 60 * 1000);

// Socket.io イベント受信
socket.on('connect', () => {
  console.log('Connected to Dashboard server');
  // サーバー再起動後の再接続を検知したら更新オーバーレイを確実に閉じる
  if (updatePending || document.getElementById('update-overlay')) {
    hideUpdateOverlay();
    showSettingsMessage(translate('updateCompleted'), 'success');
  }
});

socket.on('status', (status) => {
  if (status && Object.prototype.hasOwnProperty.call(status, 'status')) {
    updateConnectionUI(status.connected);
    renderStatus(status.status);
  } else {
    updateConnectionUI(true);
    renderStatus(status);
  }
});

socket.on('disconnect', () => {
  updateConnectionUI(false);
  // アップデート起動後にソケットが切れた = サーバー停止中。オーバーレイを表示する
  if (updatePending) {
    showUpdateOverlay('restarting');
  }
});

socket.on('taskStarted', (data) => {
  if (taskText) taskText.textContent = translate('taskFrom', { requester: data.requester, task: data.task });
  if (btnCancel) btnCancel.style.display = 'block';
  appendLog({
    status: 'acting',
    timestamp: new Date().toLocaleTimeString(),
    thought: translate('newTask', { task: data.task, requester: data.requester }),
  });
});

socket.on('taskFinished', (data) => {
  if (taskText) taskText.textContent = translate('emptyTask');
  if (btnCancel) btnCancel.style.display = 'none';
});

socket.on('agentLog', (log) => {
  appendLog(log);
});

socket.on('chatMessage', (chat) => {
  appendLog({
    status: 'system',
    logKind: 'chat',
    timestamp: chat.timestamp,
    thought: `💬 <${chat.sender}> ${chat.text}`,
  });
  appendRoomMessage('mc', `<${chat.sender}> ${chat.text}`);
});

socket.on('aiChatMessage', (data) => {
  if (data && data.text) appendRoomMessage('ai', data.text);
});

// UI更新関数
function updateConnectionUI(connected) {
  if (!connStatus) return;
  const dot = connStatus.querySelector('.dot');
  const text = connStatus.querySelector('.text');
  if (!dot || !text) return;
  if (connected) {
    dot.className = 'dot online';
    text.textContent = translate('online');
  } else {
    dot.className = 'dot offline';
    text.textContent = translate('offline');
  }
}

function renderStatus(status) {
  if (!status) return;
  const requiredElements = [hpBar, hpVal, foodBar, foodVal, posVal, dimVal, biomeVal, timeVal, heldVal, armorHelmet, armorChest, armorLegs, armorBoots, invCount, invContainer, entitiesContainer, taskText, btnCancel, showAllInventoryButton, inventoryModal];
  if (requiredElements.some(el => !el)) return;
  lastRenderedStatus = status;

  // HP & Food
  hpVal.textContent = status.health;
  hpBar.style.width = `${Math.max(0, Math.min(100, (status.health / 20) * 100))}%`;

  foodVal.textContent = status.food;
  foodBar.style.width = `${Math.max(0, Math.min(100, (status.food / 20) * 100))}%`;

  // Info
  posVal.textContent = `X: ${status.position.x}, Y: ${status.position.y}, Z: ${status.position.z}`;
  const dimension = String(status.dimension || '');
  dimVal.textContent = ({ overworld: translate('overworld'), nether: translate('nether'), the_nether: translate('nether'), end: translate('theEnd'), the_end: translate('theEnd') })[dimension.toLowerCase()] || dimension;
  biomeVal.textContent = getLocalizedBiomeName(status.biome);
  const gameTime = String(status.gameTime || '');
  timeVal.textContent = /day|昼/i.test(gameTime) ? translate('daytime') : /night|夜/i.test(gameTime) ? translate('nighttime') : gameTime;
  const formatEquipName = raw => {
    if (!raw || raw === '-') return '-';
    if (raw === '素手') return translate('bareHands');
    return getLocalizedItemName({ name: raw });
  };
  heldVal.textContent = !status.heldItem || status.heldItem === '素手' ? translate('bareHands') : formatEquipName(status.heldItem);

  // Armor
  armorHelmet.innerHTML = `🪖 <span>${formatEquipName(status.equippedArmor?.helmet)}</span>`;
  armorChest.innerHTML = `🦺 <span>${formatEquipName(status.equippedArmor?.chestplate)}</span>`;
  armorLegs.innerHTML = `👖 <span>${formatEquipName(status.equippedArmor?.leggings)}</span>`;
  armorBoots.innerHTML = `👢 <span>${formatEquipName(status.equippedArmor?.boots)}</span>`;

  // Always replace both grids, including when the server sends missing or empty arrays.
  const inventory = Array.isArray(status.inventory) ? status.inventory.filter(item => item && Number(item.count) > 0) : [];
  const entityList = Array.isArray(status.nearbyEntities) ? status.nearbyEntities.filter(entity => entity && entity.name) : [];
  invCount.textContent = inventory.length;
  showAllInventoryButton.hidden = inventory.length <= 8;
  showAllInventoryButton.textContent = translate('showAllItems', { count: inventory.length });
  renderInventoryCards(inventory.slice(0, 8), invContainer);
  if (!inventoryModal.hidden) renderInventoryCards(inventory, inventoryModalContainer);

  entitiesContainer.replaceChildren();
  if (entityList.length === 0) {
    entitiesContainer.appendChild(createGridEmptyState(translate('noEntities')));
  } else {
    entityList.forEach(entity => {
      const card = document.createElement('div');
      card.className = `entity-item${entity.isHostile ? ' hostile' : ''}${entity.isPlayer ? ' player' : ''}`;
      const icon = document.createElement('span');
      icon.className = 'entity-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = getEntityIcon(entity);
      const copy = document.createElement('span');
      copy.className = 'entity-copy';
      const type = document.createElement('span');
      type.className = 'entity-type';
      type.textContent = translate(`entityCategory_${entity.category || 'other'}`);
      const name = document.createElement('span');
      name.className = 'entity-name';
      name.textContent = getLocalizedEntityName(entity);
      copy.append(type, name);
      const distance = document.createElement('span');
      distance.className = 'entity-distance';
      distance.textContent = `${Number(entity.distance || 0)}m`;
      card.append(icon, copy, distance);
      entitiesContainer.appendChild(card);
    });
  }

  // Task Status
  const taskBox = document.getElementById('task-box');
  if (taskBox) taskBox.classList.toggle('executing', !!(status.currentTask || status.isExecuting));
  if (status.currentTask) {
    taskText.textContent = translate('activeTask', { task: status.currentTask });
    btnCancel.style.display = 'block';
  } else if (!status.isExecuting) {
    taskText.textContent = translate('emptyTask');
    btnCancel.style.display = 'none';
  }
}

function renderInventoryCards(items, container) {
  container.replaceChildren();
  if (!items.length) {
    container.appendChild(createGridEmptyState(translate('emptyInventory')));
    return;
  }
  items.forEach(item => {
    const card = document.createElement('div');
    card.className = 'inv-item';
    card.title = String(item.displayName || item.name || '');
    const icon = document.createElement('span');
    icon.className = 'inv-item-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = getItemIcon(item.name);
    const name = document.createElement('span');
    name.className = 'inv-item-name';
    name.textContent = getLocalizedItemName(item);
    const count = document.createElement('span');
    count.className = 'inv-count';
    count.textContent = `×${Number(item.count) || 0}`;
    card.append(icon, name, count);
    container.appendChild(card);
  });
}

function getMinecraftDataName(category, rawKey) {
  if (!rawKey) return null;
  const key = String(rawKey).toLowerCase().trim().replace(/^minecraft:/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const lang = window.craftMateI18n?.language === 'ja' ? 'ja' : 'en';
  const entry = mcNameDb && mcNameDb[category] ? mcNameDb[category][key] : null;
  if (entry && entry[lang]) return entry[lang];
  if (entry && entry.en) return entry.en;
  return null;
}

function getLocalizedBiomeName(biome) {
  if (!biome || biome === 'unknown' || biome === 'offline') {
    return biome || 'unknown';
  }
  const fromDb = getMinecraftDataName('biomes', biome);
  if (fromDb) return fromDb;
  const rawKey = String(biome).toLowerCase().trim().replace(/^minecraft:/, '').replace(/[^a-z0-9]+/g, '_');
  const translated = translate(`biome_${rawKey}`);
  return translated === `biome_${rawKey}` ? biome : translated;
}

function getLocalizedItemName(item) {
  const rawName = String(item.name || '').toLowerCase().replace(/^minecraft:/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const fromDb = getMinecraftDataName('items', rawName);
  if (fromDb) return fromDb;
  const translated = translate(`itemName_${rawName}`);
  if (translated !== `itemName_${rawName}`) return translated;
  return String(item.displayName || item.name || translate('unknownItem'));
}

function getItemIcon(name) {
  const item = String(name || '').toLowerCase();
  if (/pickaxe|axe|sword|shovel|hoe|bow|shield|crossbow|trident/.test(item)) return '⚒️';
  if (/bread|beef|pork|chicken|mutton|rabbit|potato|carrot|apple|fish|stew|food/.test(item)) return '🍖';
  if (/log|wood|plank|stick|sapling/.test(item)) return '🪵';
  if (/stone|cobble|deepslate|dirt|sand|gravel|ore/.test(item)) return '🪨';
  if (/torch|lantern|glowstone/.test(item)) return '🔦';
  if (/armor|helmet|chestplate|leggings|boots/.test(item)) return '🛡️';
  if (/diamond|emerald|gold|iron|ingot|coal|gem/.test(item)) return '💎';
  return '📦';
}

function getEntityIcon(entity) {
  if (entity.category === 'player') return '👤';
  if (entity.category === 'item') return getItemIcon(entity.name);
  if (entity.category === 'hostile') return '👾';
  const name = String(entity.name || '').toLowerCase();
  if (/cow|mooshroom/.test(name)) return '🐄';
  if (/pig/.test(name)) return '🐖';
  if (/sheep/.test(name)) return '🐑';
  if (/chicken/.test(name)) return '🐔';
  if (/horse|donkey|mule/.test(name)) return '🐴';
  if (/wolf|dog/.test(name)) return '🐺';
  if (/cat|ocelot/.test(name)) return '🐈';
  if (/villager/.test(name)) return '🧑';
  return '🐾';
}

function getLocalizedEntityName(entity) {
  if (entity.customName) return String(entity.customName);
  const rawName = String(entity.name || '').toLowerCase().replace(/^minecraft:/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (entity.category === 'item') {
    const fromDb = getMinecraftDataName('items', rawName);
    if (fromDb) return fromDb;
    const translated = translate(`itemName_${rawName}`);
    if (translated !== `itemName_${rawName}`) return translated;
  } else {
    const fromDb = getMinecraftDataName('entities', rawName);
    if (fromDb) return fromDb;
    const translated = translate(`entityName_${rawName}`);
    if (translated !== `entityName_${rawName}`) return translated;
  }
  return String(entity.displayName || entity.name || translate('unknownEntity'));
}

on(showAllInventoryButton, 'click', () => {
  if (!lastRenderedStatus || !inventoryModal) return;
  const inventory = Array.isArray(lastRenderedStatus.inventory) ? lastRenderedStatus.inventory.filter(item => item && Number(item.count) > 0) : [];
  renderInventoryCards(inventory, inventoryModalContainer);
  inventoryModal.hidden = false;
  inventoryModal.querySelector('.inventory-modal-close')?.focus();
});

if (inventoryModal) {
  inventoryModal.querySelectorAll('[data-close-inventory]').forEach(button => {
    button.addEventListener('click', () => {
      inventoryModal.hidden = true;
      if (showAllInventoryButton) showAllInventoryButton.focus();
    });
  });
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && inventoryModal && !inventoryModal.hidden) {
    inventoryModal.hidden = true;
    if (showAllInventoryButton) showAllInventoryButton.focus();
  }
});

function createGridEmptyState(message) {
  const empty = document.createElement('div');
  empty.className = 'empty-hint';
  empty.setAttribute('role', 'status');
  empty.textContent = message;
  return empty;
}

function buildLogEntry(log) {
  const entry = document.createElement('div');
  entry.className = `log-entry ${log.status || 'acting'}`;

  let html = `<div class="log-meta">
    <span>${translate('logStep', { step: log.stepNumber || 0, status: translate(`status${String(log.status || 'unknown').replace(/(^|_)([a-z])/g, (_, __, letter) => letter.toUpperCase())}`) })}</span>
    <span>${log.timestamp || new Date().toLocaleTimeString()}</span>
  </div>`;

  if (log.thought) {
    html += `<div class="log-thought">💭 ${escapeHtml(log.thought)}</div>`;
  }
  if (log.actionName) {
    const paramsStr = log.actionParams ? JSON.stringify(log.actionParams) : '';
    html += `<div class="log-action">${translate('logAction', { action: escapeHtml(log.actionName), params: escapeHtml(paramsStr) })}</div>`;
  }
  if (log.observation) {
    html += `<div class="log-obs">${translate('logObservation', { text: escapeHtml(log.observation) })}</div>`;
  }

  entry.innerHTML = html;
  return entry;
}

function appendLog(log) {
  // logs.js のアクティビティログビューアへ委譲（未ロード時は従来の直接描画）
  if (window.activityLogPush) {
    window.activityLogPush(log);
  } else if (logsContainer) {
    logsContainer.appendChild(buildLogEntry(log));
    logsContainer.scrollTop = logsContainer.scrollHeight;
  }
  // ルームごとのログとして保存（activeRoomId は後述のチャットルーム初期化で定義）
  if (typeof activeRoomId !== 'undefined' && activeRoomId && typeof logsForRoom === 'function') {
    const arr = logsForRoom(activeRoomId);
    arr.push(log);
    if (arr.length > 300) arr.splice(0, arr.length - 300);
    saveRoomLogs();
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
}

// ---- チャットルーム（サーバー SQLite 永続化 + ルーム別AIログ）----
const chatRoomList = document.getElementById('chat-room-list');
const chatMessages = document.getElementById('chat-messages');
const btnNewRoom = document.getElementById('btn-new-room');
const ROOM_LOGS_KEY = 'craftmate.roomLogs.v1';
const LEGACY_ROOMS_KEY = 'craftmate.chatRooms.v1';

let chatRooms = [];
let activeRoomId = null;
const roomMessagesCache = {};

function loadRoomLogs() {
  try {
    const saved = JSON.parse(localStorage.getItem(ROOM_LOGS_KEY));
    return saved && typeof saved === 'object' ? saved : {};
  } catch (e) { return {}; }
}
const roomLogs = loadRoomLogs();
function saveRoomLogs() {
  try { localStorage.setItem(ROOM_LOGS_KEY, JSON.stringify(roomLogs)); } catch (e) { /* ignore */ }
}
function logsForRoom(id) {
  return roomLogs[id] || (roomLogs[id] = []);
}

function uiError(context, error) {
  const message = error && error.message ? error.message : String(error);
  console.error('[UI] ' + context + ' failed:', error);
  if (typeof appendLog === 'function') {
    appendLog({ status: 'error', timestamp: new Date().toLocaleTimeString(), thought: context + ': ' + message });
  }
}

async function apiGet(p) {
  try {
    const r = await fetch(p, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('GET ' + p + ' -> ' + r.status);
    return await r.json();
  } catch (e) { uiError('API GET ' + p, e); throw e; }
}
async function apiSend(method, p, body) {
  try {
    const r = await fetch(p, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(15000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((data && data.error) || (method + ' ' + p + ' -> ' + r.status));
    return data;
  } catch (e) { uiError('API ' + method + ' ' + p, e); throw e; }
}

let roomsLoadError = false;
let roomsRetryTimer = null;
let roomsRetryCount = 0;
const ROOMS_MAX_RETRIES = 6;

async function refreshRooms(selectId) {
  try {
    const data = await apiGet('/api/chat-rooms');
    chatRooms = data.rooms || [];
    roomsLoadError = false;
    roomsRetryCount = 0;
    if (roomsRetryTimer) { clearTimeout(roomsRetryTimer); roomsRetryTimer = null; }
  } catch (e) {
    chatRooms = [];
    roomsLoadError = true;
    // 起動直後のサーバー未準備（一時的な接続失敗）に備えて自動再試行する
    if (roomsRetryCount < ROOMS_MAX_RETRIES && !roomsRetryTimer) {
      roomsRetryCount += 1;
      roomsRetryTimer = setTimeout(() => {
        roomsRetryTimer = null;
        refreshRooms();
      }, 5000);
    }
  }
  if (selectId && chatRooms.find(r => r.id === selectId)) activeRoomId = selectId;
  else if (!chatRooms.find(r => r.id === activeRoomId)) activeRoomId = chatRooms.length ? chatRooms[0].id : null;
  renderChatRooms();
  if (activeRoomId) await loadRoom(activeRoomId);
  else { renderChatMessages(); renderActivityLog(); }
}

async function loadRoom(id) {
  try {
    const data = await apiGet('/api/chat-rooms/' + encodeURIComponent(id) + '/messages');
    roomMessagesCache[id] = data.messages || [];
  } catch (e) { roomMessagesCache[id] = []; }
  if (id === activeRoomId) {
    renderChatMessages();
    renderActivityLog();
  }
}

function renderChatRooms() {
  if (!chatRoomList) return;
  chatRoomList.innerHTML = '';
  if (roomsLoadError) {
    const err = document.createElement('div');
    err.className = 'chat-empty-hint';
    err.style.color = 'var(--accent-red)';
    err.textContent = translate('chatRoomsLoadFailed');
    chatRoomList.appendChild(err);
    return;
  }
  if (chatRooms.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'chat-empty-hint';
    hint.textContent = translate('chatEmptyHint');
    chatRoomList.appendChild(hint);
    return;
  }
  for (const room of chatRooms) {
    const item = document.createElement('div');
    item.className = 'chat-room-item' + (room.id === activeRoomId ? ' active' : '');
    const label = document.createElement('span');
    label.className = 'chat-room-title';
    label.textContent = room.title || translate('newChatRoom');
    label.title = label.textContent;
    label.addEventListener('click', () => {
      activeRoomId = room.id;
      renderChatRooms();
      loadRoom(room.id);
    });
    // ダブルクリックでルーム名を変更（DB に永続化）
    label.addEventListener('dblclick', async (e) => {
      e.stopPropagation();
      const current = room.title || translate('newChatRoom');
      const next = prompt(translate('renameChatRoom'), current);
      if (next === null || next.trim() === '' || next.trim() === current) return;
      try {
        await apiSend('POST', '/api/chat-rooms/' + encodeURIComponent(room.id) + '/rename', { title: next.trim() });
        room.title = next.trim();
        await refreshRooms(room.id);
      } catch (err) { uiError('チャットルーム名変更', err); }
    });
    const del = document.createElement('button');
    del.className = 'chat-room-delete';
    del.type = 'button';
    del.textContent = '×';
    del.title = translate('deleteChatRoom');
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      try { await apiSend('DELETE', '/api/chat-rooms/' + encodeURIComponent(room.id)); }
      catch (err) { uiError('チャットルーム削除', err); return; }
      delete roomMessagesCache[room.id];
      await refreshRooms();
    });
    item.appendChild(label);
    item.appendChild(del);
    chatRoomList.appendChild(item);
  }
}

const SENDER_TO_ROLE = { user: 'user', ai: 'ai', minecraft: 'mc' };
const ROLE_TO_SENDER = { user: 'user', ai: 'ai', mc: 'minecraft' };

function renderChatMessages() {
  if (!chatMessages) return;
  chatMessages.innerHTML = '';
  const msgs = activeRoomId ? (roomMessagesCache[activeRoomId] || []) : [];
  if (msgs.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'chat-empty-hint';
    hint.textContent = translate('chatEmptyHint');
    chatMessages.appendChild(hint);
    return;
  }
  for (const msg of msgs) {
    const role = SENDER_TO_ROLE[msg.sender] || 'mc';
    const bubble = document.createElement('div');
    bubble.className = 'chat-bubble chat-bubble-' + role;
    const who = document.createElement('div');
    who.className = 'chat-bubble-who';
    who.textContent = role === 'user' ? translate('chatYou') : role === 'ai' ? 'BlockWhiz AI' : translate('chatMinecraft');
    const body = document.createElement('div');
    body.className = 'chat-bubble-text';
    body.textContent = msg.content;
    bubble.appendChild(who);
    bubble.appendChild(body);
    chatMessages.appendChild(bubble);
  }
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function renderActivityLog() {
  if (!logsContainer) return;
  logsContainer.innerHTML = '';
  const logs = activeRoomId ? logsForRoom(activeRoomId) : [];
  if (logs.length === 0) {
    const entry = document.createElement('div');
    entry.className = 'log-entry system';
    entry.innerHTML = '<span class="log-time">System</span><span class="log-text">' + escapeHtml(translate('systemReady')) + '</span>';
    logsContainer.appendChild(entry);
    return;
  }
  logs.forEach(l => logsContainer.appendChild(buildLogEntry(l)));
  logsContainer.scrollTop = logsContainer.scrollHeight;
}

async function ensureActiveRoom() {
  if (activeRoomId && chatRooms.find(r => r.id === activeRoomId)) return activeRoomId;
  const data = await apiSend('POST', '/api/chat-rooms', {});
  await refreshRooms(data.room ? data.room.id : null);
  return activeRoomId;
}

function appendRoomMessage(role, text) {
  if (!text) return;
  // ユーザーの指示を「AIの思考・行動ログ」にも表示する
  if (role === 'user' && typeof appendLog === 'function') {
    appendLog({
      status: 'system',
      timestamp: new Date().toLocaleTimeString(),
      thought: '👤 ' + translate('chatYou') + ': ' + String(text),
    });
  }
  (async () => {
    try {
      const roomId = await ensureActiveRoom();
      if (!roomId) return;
      const sender = ROLE_TO_SENDER[role] || 'user';
      // 楽観的にキャッシュへ追加してからサーバーへ保存（一時的なハングに備えリトライ）
      (roomMessagesCache[roomId] = roomMessagesCache[roomId] || []).push({ sender, content: String(text), created_at: Date.now() });
      renderChatMessages();
      const payload = { sender, content: String(text) };
      const url = '/api/chat-rooms/' + encodeURIComponent(roomId) + '/messages';
      try {
        await apiSend('POST', url, payload);
      } catch (firstError) {
        await new Promise(r => setTimeout(r, 1200));
        await apiSend('POST', url, payload);
      }
      renderChatRooms(); // タイトルが更新された可能性があるため再描画
    } catch (e) { uiError('チャットメッセージ保存', e); }
  })();
}

// 旧 localStorage 形式のルームをサーバーへ一度だけ移行
(async function migrateLegacyRooms() {
  try {
    const legacy = JSON.parse(localStorage.getItem(LEGACY_ROOMS_KEY));
    if (!legacy || !Array.isArray(legacy.rooms) || legacy.rooms.length === 0) return;
    const existing = await apiGet('/api/chat-rooms');
    if ((existing.rooms || []).length > 0) { localStorage.removeItem(LEGACY_ROOMS_KEY); return; }
    for (const room of legacy.rooms) {
      const created = await apiSend('POST', '/api/chat-rooms', { id: room.id, title: room.title || '' });
      const rid = created.room ? created.room.id : room.id;
      for (const msg of (room.messages || [])) {
        await apiSend('POST', '/api/chat-rooms/' + encodeURIComponent(rid) + '/messages', {
          sender: ROLE_TO_SENDER[msg.role] || 'user',
          content: msg.text || '',
        });
      }
    }
    localStorage.removeItem(LEGACY_ROOMS_KEY);
  } catch (e) { /* 移行失敗は無視 */ }
})();

on(btnNewRoom, 'click', async () => {
  try {
    const data = await apiSend('POST', '/api/chat-rooms', {});
    await refreshRooms(data.room ? data.room.id : null);
  } catch (e) { uiError('チャットルーム作成', e); }
});
document.addEventListener('craftmate-language-changed', () => {
  renderChatRooms();
  renderChatMessages();
  renderActivityLog();
});
refreshRooms();

// ---------- 添付ファイル / 音声メッセージ ----------
const fileInput = document.getElementById('file-input');
const btnAttach = document.getElementById('btn-attach');
const btnMic = document.getElementById('btn-mic');
const attachmentBar = document.getElementById('attachment-bar');
const recTimerEl = document.getElementById('rec-timer');
let pendingAttachments = []; // {file, previewUrl}
const MAX_ATTACHMENTS = 4;
const MAX_FILE_BYTES = 15 * 1024 * 1024;

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function renderAttachmentBar() {
  if (!attachmentBar) return;
  attachmentBar.innerHTML = '';
  attachmentBar.hidden = pendingAttachments.length === 0;
  pendingAttachments.forEach((att, idx) => {
    const chip = document.createElement('div');
    chip.className = 'attachment-chip';
    if (att.file.type.startsWith('image/')) {
      const img = document.createElement('img');
      img.className = 'attachment-thumb';
      img.src = att.previewUrl;
      img.alt = att.file.name;
      chip.appendChild(img);
    } else {
      const icon = document.createElement('span');
      icon.className = 'attachment-icon';
      icon.textContent = att.file.name.toLowerCase().endsWith('.pdf') ? '📄' : '📎';
      chip.appendChild(icon);
    }
    const meta = document.createElement('span');
    meta.className = 'attachment-meta';
    meta.textContent = att.file.name + ' (' + formatSize(att.file.size) + ')';
    chip.appendChild(meta);
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'attachment-remove';
    rm.textContent = '×';
    rm.title = translate('attachRemove') || 'Remove';
    rm.addEventListener('click', () => {
      URL.revokeObjectURL(pendingAttachments[idx].previewUrl);
      pendingAttachments.splice(idx, 1);
      renderAttachmentBar();
    });
    chip.appendChild(rm);
    attachmentBar.appendChild(chip);
  });
}

function addPendingFiles(fileList) {
  for (const f of fileList) {
    if (pendingAttachments.length >= MAX_ATTACHMENTS) {
      uiError('添付ファイル', new Error(translate('attachTooMany') || '最大4ファイルまでです'));
      break;
    }
    if (f.size > MAX_FILE_BYTES) {
      uiError('添付ファイル', new Error((translate('attachTooLarge') || 'ファイルが大きすぎます') + ': ' + f.name));
      continue;
    }
    const previewUrl = f.type.startsWith('image/') ? URL.createObjectURL(f) : null;
    pendingAttachments.push({ file: f, previewUrl });
  }
  renderAttachmentBar();
}

if (btnAttach && fileInput) {
  btnAttach.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length) addPendingFiles(fileInput.files);
    fileInput.value = '';
  });
}

// ドラッグ＆ドロップ（チャット領域）
const chatMessagesEl = document.getElementById('chat-messages');
if (chatMessagesEl) {
  ['dragenter', 'dragover'].forEach(ev => chatMessagesEl.addEventListener(ev, (e) => {
    e.preventDefault(); e.stopPropagation();
    chatMessagesEl.classList.add('drag-over');
  }));
  ['dragleave', 'drop'].forEach(ev => chatMessagesEl.addEventListener(ev, (e) => {
    e.preventDefault(); e.stopPropagation();
    chatMessagesEl.classList.remove('drag-over');
  }));
  chatMessagesEl.addEventListener('drop', (e) => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      addPendingFiles(e.dataTransfer.files);
    }
  });
}

async function uploadAttachment(file) {
  const res = await fetch('/api/attachments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Attachment-Name': encodeURIComponent(file.name),
      'X-Attachment-Mime': file.type || 'application/octet-stream',
    },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data.attachment;
}

// ---------- 音声録音 ----------
// 録音はモーダル内の「録音開始」を押したときだけ開始する。
// 停止後はプレビュー・ファイル情報を確認してから「音声を添付」「文字起こし」「破棄」を選べる。
const voiceModal = document.getElementById('voice-modal');
const voicePermEl = document.getElementById('voice-perm');
const voiceIdleEl = document.getElementById('voice-idle');
const voiceRecEl = document.getElementById('voice-recording');
const voiceReviewEl = document.getElementById('voice-review');
const voicePreview = document.getElementById('voice-preview');
const voiceMetaEl = document.getElementById('voice-meta');
const voiceMsgEl = document.getElementById('voice-msg');
const btnVoiceStart = document.getElementById('btn-voice-start');
const btnVoiceClose = document.getElementById('btn-voice-close');
const btnVoiceAttach = document.getElementById('btn-voice-attach');
const btnVoiceTranscribe = document.getElementById('btn-voice-transcribe');
const btnVoiceDiscard = document.getElementById('btn-voice-discard');
const btnRecStop = document.getElementById('btn-rec-stop');
const btnRecCancel = document.getElementById('btn-rec-cancel');

let mediaRecorder = null;
let mediaStream = null;
let recordedChunks = [];
let recTimerInterval = null;
let recSeconds = 0;
let recordedBlob = null;
let recordedUrl = null;
let recStarting = false;
const MAX_REC_SECONDS = 120;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // サーバー側 ATTACHMENT_LIMITS.audio と同じ

function voiceSetMsg(text) {
  if (voiceMsgEl) voiceMsgEl.textContent = text || '';
}

function setVoiceState(state) {
  if (voiceIdleEl) voiceIdleEl.hidden = state !== 'idle';
  if (voiceRecEl) voiceRecEl.hidden = state !== 'recording';
  if (voiceReviewEl) voiceReviewEl.hidden = state !== 'review';
}

function formatRecTime(sec) {
  const m = Math.floor(sec / 60), s = sec % 60;
  return m + ':' + String(s).padStart(2, '0');
}

async function refreshMicPermission() {
  if (!voicePermEl) return;
  if (!navigator.permissions || !navigator.permissions.query) {
    voicePermEl.textContent = translate('voicePermUnsupported');
    return;
  }
  try {
    const status = await navigator.permissions.query({ name: 'microphone' });
    const map = { granted: 'voicePermGranted', denied: 'voicePermDenied', prompt: 'voicePermPrompt' };
    voicePermEl.textContent = translate(map[status.state] || 'voicePermPrompt');
    status.onchange = () => { voicePermEl.textContent = translate(map[status.state] || 'voicePermPrompt'); };
  } catch (_) {
    voicePermEl.textContent = translate('voicePermUnsupported');
  }
}

function startRecTimer() {
  recSeconds = 0;
  const recTimerEl = document.getElementById('rec-timer');
  if (recTimerEl) recTimerEl.textContent = '0:00';
  recTimerInterval = setInterval(() => {
    recSeconds++;
    const recTimerEl2 = document.getElementById('rec-timer');
    if (recTimerEl2) recTimerEl2.textContent = formatRecTime(recSeconds);
    if (recSeconds >= MAX_REC_SECONDS && mediaRecorder && mediaRecorder.state === 'recording') {
      mediaRecorder.stop();
    }
  }, 1000);
}
function stopRecTimer() {
  if (recTimerInterval) { clearInterval(recTimerInterval); recTimerInterval = null; }
}

function discardRecording() {
  recordedChunks = [];
  if (recordedUrl) { URL.revokeObjectURL(recordedUrl); recordedUrl = null; }
  recordedBlob = null;
  if (voicePreview) voicePreview.removeAttribute('src');
}

function releaseMic() {
  if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
}

function showReview() {
  if (!recordedBlob || recordedBlob.size === 0) { setVoiceState('idle'); return; }
  const ext = (recordedBlob.type || 'audio/webm').includes('ogg') ? 'ogg' : 'webm';
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const name = `voice-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.${ext}`;
  recordedBlob._fileName = name;
  if (recordedUrl) URL.revokeObjectURL(recordedUrl);
  recordedUrl = URL.createObjectURL(recordedBlob);
  if (voicePreview) { voicePreview.src = recordedUrl; voicePreview.load(); }
  if (voiceMetaEl) {
    voiceMetaEl.textContent = `${name} — ${formatRecTime(recSeconds)} — ${formatSize(recordedBlob.size)}`;
  }
  setVoiceState('review');
}

function voiceRecordingActive() {
  return !!(mediaRecorder && mediaRecorder.state === 'recording');
}

async function startRecording() {
  if (recStarting || voiceRecordingActive() || mediaStream) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    voiceSetMsg(translate('voiceUnsupported'));
    return;
  }
  recStarting = true;
  voiceSetMsg('');
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordedChunks = [];
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    mediaRecorder = mime ? new MediaRecorder(mediaStream, { mimeType: mime }) : new MediaRecorder(mediaStream);
    mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size) recordedChunks.push(e.data); };
    mediaRecorder.onstop = () => {
      releaseMic();
      stopRecTimer();
      recStarting = false;
      const type = mediaRecorder ? mediaRecorder.mimeType : '';
      recordedBlob = new Blob(recordedChunks, { type: type || 'audio/webm' });
      mediaRecorder = null;
      showReview();
      refreshMicPermission();
    };
    mediaRecorder.start();
    setVoiceState('recording');
    startRecTimer();
    refreshMicPermission();
  } catch (e) {
    recStarting = false;
    setVoiceState('idle');
    stopRecTimer();
    releaseMic();
    const name = e && e.name;
    voiceSetMsg(
      name === 'NotAllowedError' || name === 'PermissionDeniedError'
        ? translate('voicePermissionDenied')
        : (translate('voiceStartFailed') || '録音を開始できませんでした。') + ' ' + (e && e.message ? e.message : '')
    );
    refreshMicPermission();
  }
}

function openVoiceModal() {
  if (!voiceModal) return;
  voiceModal.hidden = false;
  voiceSetMsg('');
  refreshMicPermission();
  if (voiceRecordingActive()) {
    setVoiceState('recording');
  } else if (recordedBlob) {
    showReview();
  } else {
    setVoiceState('idle');
  }
}

// 録音キャンセル: 停止 → マイク解放 → データ破棄 → キャンセル表示
function cancelRecording() {
  if (mediaRecorder) {
    mediaRecorder.onstop = null;
    try { mediaRecorder.stop(); } catch (_) {}
    mediaRecorder = null;
  }
  recordedChunks = [];
  discardRecording();
  releaseMic();
  stopRecTimer();
  recStarting = false;
  setVoiceState('idle');
  voiceSetMsg(translate('voiceCancelled'));
  refreshMicPermission();
}

function requestCloseVoiceModal() {
  if (voiceRecordingActive()) {
    if (!confirm(translate('voiceCancelConfirm'))) return;
    cancelRecording();
  } else if (recordedBlob) {
    if (!confirm(translate('voiceCloseConfirm'))) return;
    discardRecording();
    setVoiceState('idle');
  }
  voiceModal.hidden = true;
}

function recordedToFile() {
  const type = recordedBlob.type || 'audio/webm';
  const ext = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
  const name = (recordedBlob._fileName || 'voice').replace(/\.[^.]+$/, '') + '.' + ext;
  return new File([recordedBlob], name, { type });
}

if (btnMic) btnMic.addEventListener('click', openVoiceModal);
if (btnVoiceStart) btnVoiceStart.addEventListener('click', startRecording);
if (btnRecStop) btnRecStop.addEventListener('click', () => { if (voiceRecordingActive()) mediaRecorder.stop(); });
if (btnRecCancel) btnRecCancel.addEventListener('click', () => {
  if (!voiceRecordingActive()) return;
  if (!confirm(translate('voiceCancelConfirm'))) return;
  cancelRecording();
});
if (btnVoiceClose) btnVoiceClose.addEventListener('click', requestCloseVoiceModal);
if (btnVoiceDiscard) btnVoiceDiscard.addEventListener('click', () => {
  if (!confirm(translate('voiceDiscardConfirm'))) return;
  discardRecording();
  setVoiceState('idle');
  voiceSetMsg('');
});
if (btnVoiceAttach) btnVoiceAttach.addEventListener('click', () => {
  if (!recordedBlob) return;
  if (recordedBlob.size > MAX_AUDIO_BYTES) {
    voiceSetMsg(translate('voiceTooLarge'));
    return;
  }
  if (pendingAttachments.length >= MAX_ATTACHMENTS) {
    voiceSetMsg(translate('attachTooMany') || 'Maximum 4 attachments.');
    return;
  }
  const file = recordedToFile();
  pendingAttachments.push({ file, previewUrl: null });
  renderAttachmentBar();
  discardRecording();
  setVoiceState('idle');
  voiceModal.hidden = true;
  // 添付バーにチップが出るのが主なフィードバック。送信は通常の送信ボタンで行う。
  const ss = document.getElementById('send-status');
  if (ss) {
    ss.hidden = false;
    ss.textContent = translate('voiceAttached');
    ss.className = 'send-status ok';
    clearTimeout(ss._t);
    ss._t = setTimeout(() => { ss.hidden = true; }, 5000);
  }
});
if (btnVoiceTranscribe) btnVoiceTranscribe.addEventListener('click', async () => {
  if (!recordedBlob) return;
  btnVoiceTranscribe.disabled = true;
  voiceSetMsg(translate('sendSending') || '…');
  try {
    const res = await fetch('/api/chat/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: recordedBlob,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    if (commandInput) {
      commandInput.value = (commandInput.value ? commandInput.value + ' ' : '') + (data.text || '');
      commandInput.focus();
    }
    discardRecording();
    setVoiceState('idle');
    voiceModal.hidden = true;
  } catch (e) {
    voiceSetMsg((e && e.message) ? String(e.message) : String(e));
  } finally {
    btnVoiceTranscribe.disabled = false;
  }
});
if (voiceModal) {
  voiceModal.addEventListener('click', (e) => { if (e.target === voiceModal) requestCloseVoiceModal(); });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && voiceModal && !voiceModal.hidden) requestCloseVoiceModal();
});

// 送信状態の表示（送信中/成功/失敗）。失敗時は添付データを保持する。
const sendStatusEl = document.getElementById('send-status');
function setSendStatus(text, cls) {
  if (!sendStatusEl) return;
  clearTimeout(sendStatusEl._t);
  if (!text) { sendStatusEl.hidden = true; sendStatusEl.textContent = ''; return; }
  sendStatusEl.hidden = false;
  sendStatusEl.textContent = text;
  sendStatusEl.className = 'send-status' + (cls ? ' ' + cls : '');
  if (cls === 'ok') sendStatusEl._t = setTimeout(() => { sendStatusEl.hidden = true; }, 5000);
}

// フォーム送信
on(commandForm, 'submit', async (e) => {
  try {
    e.preventDefault();
    if (!commandInput) return;
    const text = commandInput.value.trim();
    const hasAttachments = pendingAttachments.length > 0;
    if (!text && !hasAttachments) return;

    setSendStatus(translate('sendSending') || 'Sending…', 'busy');
    let reply = null;
    let sentText = text;
    if (hasAttachments) {
      // アップロード→AI応答。失敗時は添付を保持して再試行可能にする
      const uploaded = [];
      for (const att of pendingAttachments) {
        uploaded.push(await uploadAttachment(att.file));
      }
      const names = uploaded.map(a => a.name).join(', ');
      sentText = (text ? text + ' ' : '') + '📎 ' + names;
      const res = await fetch('/api/chat/attachment-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, attachmentIds: uploaded.map(a => a.id) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      reply = data.reply;
      pendingAttachments.forEach(a => a.previewUrl && URL.revokeObjectURL(a.previewUrl));
      pendingAttachments = [];
      renderAttachmentBar();
    }

    appendRoomMessage('user', sentText);
    if (reply) appendRoomMessage('ai', reply);
    if (!hasAttachments) {
      socket.emit('sendInstruction', { instruction: text, sender: 'WebDashboard' });
    }
    commandInput.value = '';
    setSendStatus(translate('sendSent') || 'Sent.', 'ok');
  } catch (err) {
    // 失敗時: pendingAttachments はクリアしない（録音・添付データを保持）
    setSendStatus(translate('sendFailed') || 'Send failed — attachments kept.', 'err');
    uiError('指示送信', err);
  }
});

// タスク中断
on(btnCancel, 'click', () => {
  socket.emit('cancelTask');
});

// クイックコマンドボタン
// data-cmd は現在の言語に応じて i18n.js の apply() が data-cmd-ja / data-cmd-en から再設定する。
// 「ストップ」判定は表示言語に依存しないよう data-cmd-ja / data-cmd-en の両方で比較する。
document.querySelectorAll('.quick-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    try {
      const cmd = btn.getAttribute('data-cmd');
      if (!cmd) return;
      const isStop = ['ストップ', 'stop', '停止', '中止', 'ruko', 'rukou'].includes(cmd)
        || btn.getAttribute('data-cmd-ja') === 'ストップ'
        || btn.getAttribute('data-cmd-en') === 'Stop';
      if (isStop) {
        socket.emit('cancelTask');
      } else {
        appendRoomMessage('user', cmd);
        socket.emit('sendInstruction', { instruction: cmd, sender: 'WebDashboard' });
      }
    } catch (e) {
      uiError('クイックコマンド', e);
    }
  });
});

const settingsModal = document.getElementById('settings-modal');
const settingsForm = document.getElementById('settings-form');
const settingsMessage = document.getElementById('settings-message');
const providerSelect = document.getElementById('setting-provider');
const modelSelect = document.getElementById('setting-model');
const minecraftVersionSelect = document.getElementById('setting-mc-version');
const minecraftVersionCustomInput = document.getElementById('setting-mc-version-custom');
const languageSelect = document.getElementById('setting-language');
const apiKeyInput = document.getElementById('setting-api-key');
if (languageSelect) {
  languageSelect.value = window.craftMateI18n.language;
  on(languageSelect, 'change', () => window.craftMateI18n.setLanguage(languageSelect.value));
}
const modelsByProvider = {
  gemini: ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash'],
  groq: ['llama-3.1-8b-instant', 'llama-3.3-70b-versatile', 'openai/gpt-oss-120b'],
  ollama: ['llama3.1', 'qwen3', 'deepseek-r1'],
  openai: ['gpt-4o', 'gpt-4o-mini'],
};

function populateModelOptions(provider, selectedModel) {
  if (!modelSelect) return;
  const models = [...(modelsByProvider[provider] || modelsByProvider.gemini)];
  if (selectedModel && !models.includes(selectedModel)) models.unshift(selectedModel);
  modelSelect.replaceChildren(...models.map(model => {
    const option = document.createElement('option');
    option.value = model;
    option.textContent = model;
    return option;
  }));
  modelSelect.value = selectedModel && models.includes(selectedModel) ? selectedModel : models[0];
}

function showSettingsMessage(message, state) {
  if (!settingsMessage) return;
  settingsMessage.textContent = message || '';
  settingsMessage.className = `settings-message${state ? ` ${state}` : ''}`;
}

function updateCustomMinecraftVersionVisibility() {
  if (!minecraftVersionSelect || !minecraftVersionCustomInput) return;
  const isCustom = minecraftVersionSelect.value === 'custom';
  minecraftVersionCustomInput.hidden = !isCustom;
  minecraftVersionCustomInput.required = isCustom;
}

function setMinecraftVersionSetting(version) {
  if (!minecraftVersionSelect || !minecraftVersionCustomInput) return;
  const value = String(version || 'auto').trim() || 'auto';
  const hasOption = Array.from(minecraftVersionSelect.options).some(option => option.value === value && option.value !== 'custom');
  if (hasOption) {
    minecraftVersionSelect.value = value;
    minecraftVersionCustomInput.value = '';
  } else {
    minecraftVersionSelect.value = 'custom';
    minecraftVersionCustomInput.value = value;
  }
  updateCustomMinecraftVersionVisibility();
}

on(minecraftVersionSelect, 'change', updateCustomMinecraftVersionVisibility);

// Minecraftバージョン選択肢を数値として正しい降順（新しい順）に並べ替える。
// 辞書順では "1.21.9" > "1.21.11" のように誤判定されるため、数値セグメントで比較する。
function sortMinecraftVersionOptions() {
  if (!minecraftVersionSelect) return;
  const parseVersion = (v) => {
    const m = String(v).match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)] : [0, 0, 0];
  };
  const options = Array.from(minecraftVersionSelect.options);
  const pinned = options.filter(o => o.value === 'auto' || o.value === 'custom');
  const versions = options
    .filter(o => o.value !== 'auto' && o.value !== 'custom')
    .sort((a, b) => {
      const va = parseVersion(a.value);
      const vb = parseVersion(b.value);
      for (let i = 0; i < 3; i++) {
        if (vb[i] !== va[i]) return vb[i] - va[i];
      }
      return 0;
    });
  const auto = options.find(o => o.value === 'auto');
  const custom = options.find(o => o.value === 'custom');
  minecraftVersionSelect.replaceChildren(
    ...(auto ? [auto] : []),
    ...versions,
    ...(custom ? [custom] : []),
  );
}
sortMinecraftVersionOptions();

function setConnectionState(name, connected) {
  const dot = document.getElementById(`${name}-health-dot`);
  const label = document.getElementById(`${name}-health-label`);
  if (!dot || !label) return;
  dot.className = `connection-dot ${connected ? 'online' : 'offline'}`;
  label.textContent = connected ? translate('connected') : translate('disconnected');
  label.style.color = connected ? 'var(--accent-green)' : 'var(--accent-red)';
}

async function refreshHealth() {
  try {
    const response = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(translate('healthCheckFailed'));
    const health = await response.json();
    setConnectionState('minecraft', health.minecraftConnected);
    setConnectionState('ai', health.aiConnected);
    const healthChecked = document.getElementById('health-checked');
    if (healthChecked) healthChecked.textContent = translate('checked', { time: new Date().toLocaleTimeString() });
  } catch {
    setConnectionState('minecraft', false);
    setConnectionState('ai', false);
    const healthChecked = document.getElementById('health-checked');
    if (healthChecked) healthChecked.textContent = translate('healthUnavailable');
  }
}

async function loadSettings() {
  try {
    const response = await fetch('/api/settings', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || translate('settingsLoadFailed'));
    document.getElementById('setting-mc-port').value = data.mcPort || 25565;
    setMinecraftVersionSetting(data.mcVersion || 'auto');
    document.getElementById('setting-username').value = data.username || 'AIMAN';
    document.getElementById('setting-web-port').value = data.webPort || 3000;
    providerSelect.value = data.provider || 'gemini';
    populateModelOptions(providerSelect.value, data.model);
    apiKeyInput.value = '';
    const adminMap = {
      'admin-allow-commands': data.botAllowCommands,
      'admin-allow-dangerous': data.botAllowDangerousCommands,
      'admin-allow-fileops': data.botAllowFileOps,
      'admin-allow-autoguard': data.botAllowAutoguard,
    };
    for (const [id, value] of Object.entries(adminMap)) {
      const el = document.getElementById(id);
      if (el) el.checked = value !== false;
    }
    const animToggle = document.getElementById('setting-animations');
    const reduceToggle = document.getElementById('setting-reduced-motion');
    if (animToggle) animToggle.checked = data.animationsEnabled !== false;
    if (reduceToggle) reduceToggle.checked = data.reducedMotion === true;
    document.getElementById('api-key-help').textContent = data.apiKeyConfigured
      ? translate('keySaved')
      : translate('noKeySaved');
    showSettingsMessage('', '');
    await refreshHealth();
  } catch (error) {
    showSettingsMessage(error.message || translate('settingsLoadFailed'), 'error');
  }
}

// ---- 外部アカウント連携 ----
const integrationsList = document.getElementById('integrations-list');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function loadIntegrations() {
  if (!integrationsList) return;
  integrationsList.textContent = '';
  try {
    const response = await fetch('/api/integrations', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'failed');
    for (const p of data.platforms || []) {
      integrationsList.appendChild(renderIntegrationRow(p));
    }
  } catch (error) {
    integrationsList.appendChild(el('div', 'integrations-help', translate('integrationConnectFailed') + ': ' + (error.message || error)));
  }
}

function renderIntegrationRow(p) {
  const row = el('div', 'integration-row');
  const info = el('div', 'integration-info');
  info.appendChild(el('div', 'integration-name', p.label));
  info.appendChild(el('div', 'integration-desc', p.description || ''));
  if (p.account && p.account.label) {
    info.appendChild(el('div', 'integration-account', p.account.label + (p.account.detail ? ' — ' + p.account.detail : '')));
  }
  row.appendChild(info);

  const status = el('span', 'integration-status ' + (p.connected ? 'on' : 'off'),
    p.connected ? translate('integrationConnected') : translate('integrationNotConnected'));
  row.appendChild(status);

  // OAuth クライアント未設定のプロバイダには「未設定」バッジを表示
  if (p.style === 'oauth' && p.oauthConfigured === false) {
    const badge = el('span', 'integration-status off', translate('integrationNotConfigured'));
    badge.title = translate('integrationNotConfiguredHint');
    row.appendChild(badge);
  }

  if (p.connected) {
    const btn = el('button', 'btn-secondary', translate('integrationDisconnect'));
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      if (!confirm(translate('integrationDisconnectConfirm'))) return;
      btn.disabled = true;
      try {
        await fetchWithLocalSettingsAuth(`/api/integrations/${p.id}/disconnect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        showSettingsMessage(translate('integrationDisconnected'), 'success');
        await loadIntegrations();
      } catch (e) {
        showSettingsMessage(e.message || translate('integrationConnectFailed'), 'error');
        btn.disabled = false;
      }
    });
    row.appendChild(btn);
  } else {
    const btn = el('button', 'btn-secondary', translate('integrationConnect'));
    btn.type = 'button';
    // OAuth プロバイダは埋め込みクライアント（oauth-clients.json / .env）が
    // あれば直接認証画面へ。未設定の場合は利用不可メッセージを表示する。
    btn.addEventListener('click', () => {
      if (p.style === 'oauth') tryDirectOAuthConnect(row, p, btn);
      else showIntegrationForm(row, p);
    });
    row.appendChild(btn);
  }
  return row;
}

async function tryDirectOAuthConnect(row, p, btn) {
  btn.disabled = true;
  try {
    const response = await fetchWithLocalSettingsAuth(`/api/integrations/${p.id}/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 400 && result.code === 'CLIENT_ID_REQUIRED') {
      // OAuth クライアントはビルド時に埋め込まれるため、未設定なら利用不可
      showSettingsMessage(translate('integrationOAuthUnavailable'), 'error');
      return;
    }
    if (!response.ok) throw new Error(result.error || translate('integrationConnectFailed'));
    if (result.authUrl) {
      showSettingsMessage(translate('integrationConnecting'), 'success');
      window.open(result.authUrl, '_blank');
      startIntegrationPoll(p.id);
    } else {
      showSettingsMessage(translate('integrationConnected'), 'success');
      await loadIntegrations();
    }
  } catch (e) {
    showSettingsMessage(e.message || translate('integrationConnectFailed'), 'error');
  } finally {
    btn.disabled = false;
  }
}

function showIntegrationForm(row, p) {
  // 既にフォームがあれば除去
  const existing = row.querySelector('.integration-form');
  if (existing) { existing.remove(); return; }

  const form = el('div', 'integration-form');
  form.style.flexBasis = '100%';
  form.style.marginLeft = '0';

  // NOTE: OAuth プロバイダの手動 Client ID/Secret 入力は廃止。
  // クライアント情報は oauth-clients.json / 環境変数に埋め込まれる。
  // このフォームは token スタイル（Discord 等）のみで使用される。
  if (p.style === 'token') {
    const input = document.createElement('input');
    input.type = 'password';
    input.placeholder = p.tokenHint || translate('integrationToken');
    input.autocomplete = 'off';
    form.appendChild(input);
    form.appendChild(buildIntegrationSubmit(p, { getToken: () => input.value.trim() }));
  }
  row.appendChild(form);
}

function buildIntegrationSubmit(p, opts) {
  const wrap = el('div', 'integration-actions');
  const submit = el('button', 'btn-primary', translate('integrationConnect'));
  submit.type = 'button';
  const cancel = el('button', 'btn-secondary', translate('close'));
  cancel.type = 'button';
  cancel.addEventListener('click', () => { const f = submit.closest('.integration-form'); if (f) f.remove(); });
  submit.addEventListener('click', async () => {
    submit.disabled = true;
    try {
      const body = opts.getBody ? opts.getBody() : { token: opts.getToken() };
      const response = await fetchWithLocalSettingsAuth(`/api/integrations/${p.id}/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || translate('integrationConnectFailed'));
      if (result.authUrl) {
        showSettingsMessage(translate('integrationConnecting'), 'success');
        // 必ず別タブ/外部ブラウザで開く（Electron では setWindowOpenHandler が
        // システムブラウザへ転送する）。同じタブで開くとダッシュボードを見失う。
        window.open(result.authUrl, '_blank');
        // OAuth はブラウザ側で完了するため、フォームは閉じておく
        const f = submit.closest('.integration-form');
        if (f) f.remove();
        // 認証完了をポーリングで検知し、連携状態を自動更新する
        startIntegrationPoll(p.id);
      } else {
        showSettingsMessage(translate('integrationConnected'), 'success');
        await loadIntegrations();
      }
    } catch (e) {
      showSettingsMessage(e.message || translate('integrationConnectFailed'), 'error');
      submit.disabled = false;
    }
  });
  wrap.appendChild(submit);
  wrap.appendChild(cancel);
  return wrap;
}

// OAuth コールバックページからの完了通知を受け取り、連携状態を即時更新する。
// （ポーリング startIntegrationPoll に加えた高速パス）
window.addEventListener('message', (event) => {
  const data = event.data;
  if (data && data.type === 'craftmate:oauth-done') {
    if (data.ok) {
      loadIntegrations();
      showSettingsMessage(translate('integrationConnected'), 'success');
    }
  }
});

// OAuth 認証は別タブ/外部ブラウザで行われるため、コールバック完了を
// ポーリングで検知して連携状態を自動更新する（最大約3分）。
async function startIntegrationPoll(platformId) {
  for (let i = 0; i < 45; i++) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    try {
      const response = await fetch('/api/integrations', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      const data = await response.json();
      if (!response.ok) continue;
      const found = (data.platforms || []).find((p) => p.id === platformId || p.platform === platformId);
      if (found && found.connected) {
        await loadIntegrations();
        showSettingsMessage(translate('integrationConnected'), 'success');
        return;
      }
    } catch { /* サーバー一時停止などは無視して継続 */ }
  }
}

on(document.getElementById('btn-logout'), 'click', async () => {
  if (!confirm(translate('logoutConfirm') || 'ログアウトしますか？')) return;
  try {
    await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  } catch { /* サーバー停止時も画面遷移は行う */ }
  window.location.replace('/login.html');
});

// ---- 設定画面のカテゴリ切り替え（左サイドバー + 右コンテンツ）----
function selectSettingsTab(tab) {
  document.querySelectorAll('[data-settings-tab]').forEach((btn) => {
    const active = btn.dataset.settingsTab === tab;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  });
  document.querySelectorAll('[data-settings-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.settingsPanel !== tab;
  });
}
document.querySelectorAll('[data-settings-tab]').forEach((btn) => {
  btn.addEventListener('click', () => selectSettingsTab(btn.dataset.settingsTab));
});

on(document.getElementById('btn-settings'), 'click', () => {
  if (settingsModal) settingsModal.hidden = false;
  selectSettingsTab('general');
  document.getElementById('setting-mc-port')?.focus();
  loadSettings();
  loadIntegrations();
  loadCloudAccountSection();
});

// ---- クラウドアカウント（パスワード変更）----
async function loadCloudAccountSection() {
  const section = document.getElementById('cloud-account-section');
  if (!section) return;
  try {
    const res = await fetch('/api/cloud/status', { cache: 'no-store' });
    const data = await res.json();
    if (data && data.configured && data.loggedIn) {
      section.hidden = false;
      const info = document.getElementById('cloud-account-info');
      if (info) info.textContent = `クラウドアカウントでログイン中: ${data.email || data.displayName || ''}`;
    } else {
      section.hidden = true;
    }
  } catch { section.hidden = true; }
}

on(document.getElementById('btn-cloud-change-password'), 'click', async () => {
  const cur = document.getElementById('cloud-current-password')?.value || '';
  const next = document.getElementById('cloud-new-password')?.value || '';
  const confirm = document.getElementById('cloud-new-password-confirm')?.value || '';
  if (!cur || !next) { showSettingsMessage('現在のパスワードと新しいパスワードを入力してください。', 'error'); return; }
  if (next !== confirm) { showSettingsMessage('新しいパスワードが一致しません。', 'error'); return; }
  if (next.length < 8) { showSettingsMessage('新しいパスワードは8文字以上で入力してください。', 'error'); return; }
  try {
    const res = await fetch('/api/cloud/password/change', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword: cur, newPassword: next }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'パスワード変更に失敗しました');
    showSettingsMessage(data.note || 'パスワードを変更しました。再度ログインしてください。', 'success');
    document.getElementById('cloud-current-password').value = '';
    document.getElementById('cloud-new-password').value = '';
    document.getElementById('cloud-new-password-confirm').value = '';
    // 全セッション失効 → ログアウト状態へ
    setTimeout(() => window.location.replace('/login.html'), 1500);
  } catch (e) {
    showSettingsMessage(e.message || 'パスワード変更に失敗しました', 'error');
  }
});

on(document.getElementById('btn-cloud-delete-account'), 'click', async () => {
  const password = document.getElementById('cloud-delete-password')?.value || '';
  if (!confirm('クラウドアカウントを削除しますか？この操作は取り消せません。')) return;
  try {
    const res = await fetch('/api/cloud/account/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '削除に失敗しました');
    showSettingsMessage(data.message || 'アカウントを削除しました。', 'success');
    document.getElementById('cloud-delete-password').value = '';
    setTimeout(() => window.location.replace('/login.html'), 1500);
  } catch (e) {
    showSettingsMessage(e.message || '削除に失敗しました', 'error');
  }
});
on(document.getElementById('btn-close-settings'), 'click', () => { if (settingsModal) settingsModal.hidden = true; });
on(document.getElementById('btn-cancel-settings'), 'click', () => { if (settingsModal) settingsModal.hidden = true; });
if (settingsModal) {
  on(settingsModal.querySelector('[data-close-settings]'), 'click', () => { settingsModal.hidden = true; });
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && settingsModal && !settingsModal.hidden) settingsModal.hidden = true;
});
on(providerSelect, 'change', () => {
  populateModelOptions(providerSelect.value);
  const needsKey = providerSelect.value !== 'ollama';
  const keyHelp = document.getElementById('api-key-help');
  if (keyHelp) keyHelp.textContent = needsKey
    ? translate('keepKey')
    : translate('ollamaNoKey');
});

on(settingsForm, 'submit', async event => {
  event.preventDefault();
  const saveButton = document.getElementById('btn-save-settings');
  saveButton.disabled = true;
  showSettingsMessage(translate('saving'));
  const mcVersionValue = minecraftVersionSelect.value === 'custom'
    ? minecraftVersionCustomInput.value.trim()
    : minecraftVersionSelect.value;
  if (mcVersionValue && mcVersionValue !== 'auto') {
    const vparts = mcVersionValue.split('.').map(Number);
    const versionTooNew = vparts.some(n => Number.isNaN(n)) ||
      vparts[0] > 26 || (vparts[0] === 26 && (vparts[1] || 0) > 1) ||
      (vparts[0] === 26 && vparts[1] === 1 && (vparts[2] || 0) > 0);
    if (versionTooNew) {
      showSettingsMessage(translate('mcVersionTooNew'), 'error');
      saveButton.disabled = false;
      return;
    }
  }
  const payload = {
    mcPort: Number(document.getElementById('setting-mc-port').value),
    mcVersion: mcVersionValue,
    username: document.getElementById('setting-username').value.trim(),
    webPort: Number(document.getElementById('setting-web-port').value),
    provider: providerSelect.value,
    model: modelSelect.value,
    aiApiKey: apiKeyInput.value,
    botAllowCommands: document.getElementById('admin-allow-commands')?.checked !== false,
    botAllowDangerousCommands: document.getElementById('admin-allow-dangerous')?.checked !== false,
    botAllowFileOps: document.getElementById('admin-allow-fileops')?.checked !== false,
    botAllowAutoguard: document.getElementById('admin-allow-autoguard')?.checked !== false,
    animationsEnabled: document.getElementById('setting-animations')?.checked !== false,
    reducedMotion: document.getElementById('setting-reduced-motion')?.checked === true,
  };
  console.log('[Settings] Saving payload:', { ...payload, aiApiKey: payload.aiApiKey ? '<set>' : '' });
  try {
    const response = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    const result = await response.json();
    console.log('[Settings] Save response:', response.status, result);
    if (!response.ok) throw new Error(result.error || translate('settingsSaveFailed'));
    apiKeyInput.value = '';
    // 保存直後にモーション設定を即時反映（.env への永続化はサーバー側で完了済み）
    applyUiPrefs({ animationsEnabled: payload.animationsEnabled, reducedMotion: payload.reducedMotion });
    // サーバーから再取得してフォームに反映（保存値が正しく読み戻せるか即時検証）
    await loadSettings();
    showSettingsMessage(result.reconnecting ? translate('reconnecting') : translate('settingsSaved'), 'success');
    if (result.webPortChanged) {
      showSettingsMessage(translate('reopeningPort'), 'success');
      setTimeout(() => { window.location.href = `${window.location.protocol}//${window.location.hostname}:${result.webPort}`; }, 1200);
    }
    refreshHealth();
    fetch('/api/status').then(response => response.json()).then(data => {
    if (data.config) updateLlmLabel(data.config.provider, data.config.model);
    }).catch(() => {});
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      showSettingsMessage(translate('processingInBackground'), 'success');
    } else {
      showSettingsMessage(error.message || translate('settingsSaveFailed'), 'error');
    }
  } finally {
    saveButton.disabled = false;
  }
});

async function getLocalSettingsToken(refresh = false) {
  const meta = document.querySelector('meta[name="craftmate-update-token"]');
  let token = !refresh && meta ? meta.content : '';
  if (!token) {
    const response = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error(translate('updateAuthMissing'));
    const html = await response.text();
    const documentCopy = new DOMParser().parseFromString(html, 'text/html');
    token = documentCopy.querySelector('meta[name="craftmate-update-token"]')?.content || '';
    if (!token) throw new Error(translate('updateAuthMissing'));
    if (meta) meta.content = token;
  }
  return token;
}

async function fetchWithLocalSettingsAuth(url, options = {}) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await getLocalSettingsToken(attempt > 0);
    const headers = new Headers(options.headers || {});
    headers.set('Authorization', `Bearer ${token}`);
    try {
      const response = await fetch(url, { ...options, headers, cache: options.cache || 'no-store', signal: AbortSignal.timeout(10000) });
      if (response.status !== 403 || attempt > 0) return response;
    } catch (error) {
      // タイムアウト時はサーバー側で処理が続いている可能性があるため、ユーザーに伝える
      if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new Error(translate('processingInBackground'));
      }
      throw error;
    }
  }
  throw new Error(translate('updateAuthMissing'));
}

on(document.getElementById('btn-create-backup'), 'click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await fetchWithLocalSettingsAuth('/api/backup');
    const backup = await response.json();
    if (!response.ok) throw new Error(backup.error || translate('backupFailed'));
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const now = new Date();
    const pad = value => String(value).padStart(2, '0');
    const fallbackName = `craftmate_backup_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.json`;
    link.download = /^craftmate_backup_\d{8}_\d{6}\.json$/.test(backup.fileName || '')
      ? backup.fileName
      : fallbackName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showSettingsMessage(translate('backupCreated', { fileName: link.download }), 'success');
  } catch (error) {
    showSettingsMessage(error.message || translate('backupFailed'), 'error');
  } finally {
    button.disabled = false;
  }
});

const backupFileInput = document.getElementById('settings-backup-file');
on(document.getElementById('btn-restore-backup'), 'click', () => backupFileInput?.click());
on(backupFileInput, 'change', async () => {
  const file = backupFileInput.files?.[0];
  backupFileInput.value = '';
  if (!file) return;
  const button = document.getElementById('btn-restore-backup');
  try {
    if (file.size > 256 * 1024) throw new Error(translate('invalidBackup'));
    let backup;
    try { backup = JSON.parse(await file.text()); }
    catch { throw new Error(translate('invalidBackup')); }
    if (!backup || backup.format !== 'craftmate-settings-backup' || backup.version !== 1 || typeof backup.env !== 'string') {
      throw new Error(translate('invalidBackup'));
    }
    if (!window.confirm(translate('restoreConfirm'))) return;
    button.disabled = true;
    showSettingsMessage(translate('restoringBackup'));
    const response = await fetchWithLocalSettingsAuth('/api/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(backup),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const messageKey = result.code === 'INVALID_JSON' || result.code === 'INVALID_BACKUP_DATA'
        ? 'invalidBackup'
        : result.code === 'RESTORE_PERMISSION_DENIED'
          ? 'restorePermissionDenied'
          : result.code === 'RESTORE_WRITE_FAILED'
            ? 'restoreWriteFailed'
            : '';
      throw new Error(messageKey ? translate(messageKey) : result.error || translate('restoreFailed'));
    }
    showSettingsMessage(translate('restoreSuccess'), 'success');
    setTimeout(() => {
      if (result.webPortChanged) {
        const dashboardUrl = new URL(window.location.href);
        dashboardUrl.port = String(result.webPort);
        window.location.assign(dashboardUrl.toString());
      } else {
        window.location.reload();
      }
    }, 900);
  } catch (error) {
    showSettingsMessage(error.message || translate('restoreFailed'), 'error');
  } finally {
    button.disabled = false;
  }
});

on(document.getElementById('btn-reconnect'), 'click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await fetch('/api/reconnect', { method: 'POST', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(translate('reconnectFailed'));
    showSettingsMessage(translate('reconnectStarted'), 'success');
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      showSettingsMessage(translate('processingInBackground'), 'success');
    } else {
      showSettingsMessage(error.message, 'error');
    }
  } finally {
    button.disabled = false;
    refreshHealth();
  }
});

on(document.getElementById('btn-ai-restart'), 'click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await fetch('/api/ai/restart', { method: 'POST', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(translate('aiRestartFailed'));
    showSettingsMessage(translate('aiRestarted'), 'success');
    refreshHealth();
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      showSettingsMessage(translate('processingInBackground'), 'success');
    } else {
      showSettingsMessage(error.message, 'error');
    }
  } finally {
    button.disabled = false;
  }
});

on(document.getElementById('btn-check-updates'), 'click', () => {
  // 確認→結果ポップアップ→（必要なら）既存アップデーター起動、の流れに統一。
  // 二重クリックは runUpdateCheck 内の updateCheckBusy / updateApplyBusy で防止。
  void runUpdateCheck();
});

// アップデート中の全画面オーバーレイ（サーバー停止中も「更新中」と表示し続ける）
let updatePending = false;
let updateOverlayFailsafeTimer = null;

function hideUpdateOverlay() {
  updatePending = false;
  if (updateOverlayFailsafeTimer) {
    clearTimeout(updateOverlayFailsafeTimer);
    updateOverlayFailsafeTimer = null;
  }
  const overlay = document.getElementById('update-overlay');
  if (overlay) overlay.remove();
}

function showUpdateOverlay(phase) {
  let overlay = document.getElementById('update-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'update-overlay';
    overlay.className = 'update-overlay';
    overlay.innerHTML =
      '<div class="update-overlay-card">' +
      '<button type="button" id="update-overlay-close" class="update-overlay-close" aria-label="close">&times;</button>' +
      '<div class="update-spinner"></div>' +
      '<h2>' + escapeHtml(translate('updaterLaunched')) + '</h2>' +
      '<p id="update-overlay-text"></p>' +
      '</div>';
    document.body.appendChild(overlay);
    const closeBtn = document.getElementById('update-overlay-close');
    if (closeBtn) closeBtn.addEventListener('click', () => hideUpdateOverlay());
  }
  const text = document.getElementById('update-overlay-text');
  if (text) {
    text.dataset.phase = phase;
    text.textContent = phase === 'updating' ? translate('updateInProgress') : translate('serverRestarting');
  }
  // フェイルセーフ: 90秒再接続が検知できなければ手動リロードを促す
  if (updateOverlayFailsafeTimer) clearTimeout(updateOverlayFailsafeTimer);
  updateOverlayFailsafeTimer = setTimeout(() => {
    const el = document.getElementById('update-overlay-text');
    if (!el) return;
    el.textContent = translate('serverUnresponsiveReload');
    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'btn-primary update-overlay-reload';
    reloadBtn.textContent = translate('reloadPage');
    reloadBtn.addEventListener('click', () => window.location.reload());
    el.parentElement.appendChild(reloadBtn);
  }, 90000);
}

on(document.getElementById('btn-quit-app'), 'click', async () => {
  const button = document.getElementById('btn-quit-app');
  button.disabled = true;
  showSettingsMessage(translate('quitting'));
  try {
    await fetchWithLocalSettingsAuth('/api/shutdown', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  } catch (error) {
    uiError('アプリ終了', error);
    showSettingsMessage(error.message || translate('quitFailed'), 'error');
    button.disabled = false;
    return;
  }
  // サーバー終了後はページが無反応になるため、ウィンドウを閉じる
  setTimeout(() => {
    try { window.close(); } catch { }
    window.location.href = 'about:blank';
  }, 900);
});

on(document.getElementById('btn-download-logs'), 'click', () => {
  const lines = Array.from(logsContainer.querySelectorAll('.log-entry')).map(entry => entry.innerText.trim());
  const blob = new Blob([lines.join('\n\n') + '\n'], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `craftmate-logs-${new Date().toISOString().slice(0, 10)}.txt`;
  link.click();
  URL.revokeObjectURL(url);
});

refreshHealth();
setInterval(refreshHealth, 10000);

// サーバー自動復旧ウォッチャー:
// アップデート/クラッシュ後に node.exe が再起動されると、開きっぱなしの
// ページは ERR_CONNECTION_REFUSED のまま復帰しない。サーバーが応答を
// 取り戻したら一度だけ自動リロードしてダッシュボードを復帰させる。
(function startServerRecoveryWatcher() {
  let downTicks = 0;
  let reloadAttempted = false;
  setInterval(async () => {
    if (reloadAttempted) return;
    try {
      const res = await fetch('/api/version', { cache: 'no-store' });
      if (res.ok) {
        if (downTicks >= 3) {
          reloadAttempted = true;
          console.log('[Recovery] Server is back; reloading dashboard.');
          window.location.reload();
        }
        downTicks = 0;
        return;
      }
    } catch { /* unreachable */ }
    downTicks++;
  }, 10000);
})();
