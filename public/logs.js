// アクティビティログビューア
// - Botチャット / AI思考・行動 / 接続イベント / エラーを一本化して表示
// - 検索・カテゴリフィルタ・自動スクロール・クリア・エクスポート
// - 大量ログ対策: メモリ上限1000件・DOM描画は最新200件＋「以前を表示」で段階展開
(function () {
  'use strict';

  const MAX_ENTRIES = 1000;
  const RENDER_BATCH = 200;
  const SEARCH_DEBOUNCE_MS = 150;
  const AUTOSCROLL_KEY = 'craftmate.logview.autoscroll';

  const container = document.getElementById('logs-container');
  const searchInput = document.getElementById('log-search');
  const filterSelect = document.getElementById('log-filter');
  const autoscrollBox = document.getElementById('log-autoscroll');
  const clearBtn = document.getElementById('log-clear');
  const exportBtn = document.getElementById('log-export');
  const earlierBtn = document.getElementById('log-show-earlier');
  if (!container) return;

  const t = (key, values) => (window.craftMateI18n ? window.craftMateI18n.t(key, values) : key);

  // entries: { time, kind, statusClass, badge, text, log?, node?, inDom }
  const entries = [];
  const renderedQueue = []; // 現在DOMに存在するエントリ（古い順）
  let matchCount = 0;       // 現在のフィルタに合致する総件数
  let visibleLimit = RENDER_BATCH;
  let autoscroll = true;
  try { autoscroll = localStorage.getItem(AUTOSCROLL_KEY) !== 'false'; } catch { }
  if (autoscrollBox) autoscrollBox.checked = autoscroll;

  function escapeHtmlLocal(str) {
    if (str === undefined || str === null) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function kindOfLog(log) {
    if (log && log.logKind) return log.logKind;
    const s = String((log && log.status) || '');
    if (s === 'thinking') return 'think';
    if (s === 'acting' || s === 'success') return 'action';
    if (s === 'failure' || s === 'error') return 'error';
    return 'system';
  }

  function searchableText(log) {
    if (!log) return '';
    return [
      log.thought,
      log.actionName,
      log.actionParams ? JSON.stringify(log.actionParams) : '',
      log.observation,
      log.eventMessage,
      log.text,
    ].filter(v => v !== undefined && v !== null && v !== '').join(' ');
  }

  function makeEntry(log, kindOverride, simple) {
    const time = (simple && simple.time) || (log && log.timestamp) || new Date().toLocaleTimeString();
    if (simple) {
      return {
        time,
        kind: kindOverride || 'system',
        statusClass: simple.statusClass || 'system',
        badge: simple.badge || '',
        text: simple.text || '',
        log: null,
      };
    }
    return {
      time,
      kind: kindOverride || kindOfLog(log),
      statusClass: String((log && log.status) || 'system'),
      badge: '',
      text: searchableText(log),
      log,
    };
  }

  function buildNode(entry) {
    if (entry.log && typeof window.buildLogEntry === 'function') {
      return window.buildLogEntry(entry.log);
    }
    const div = document.createElement('div');
    div.className = `log-entry ${entry.statusClass || 'system'}`;
    const badgeText = entry.badge || t(`logKind_${entry.kind}`);
    div.innerHTML =
      '<div class="log-meta">' +
      `<span>${escapeHtmlLocal(badgeText)}</span>` +
      `<span>${escapeHtmlLocal(entry.time)}</span>` +
      '</div>' +
      `<div class="log-thought">${escapeHtmlLocal(entry.text)}</div>`;
    return div;
  }

  function currentFilter() {
    return (filterSelect && filterSelect.value) || 'all';
  }

  function currentQuery() {
    return (searchInput && searchInput.value || '').trim().toLowerCase();
  }

  function matches(entry) {
    const f = currentFilter();
    if (f !== 'all' && entry.kind !== f) return false;
    const q = currentQuery();
    if (q && entry.text.toLowerCase().indexOf(q) === -1) return false;
    return true;
  }

  function matchingEntries() {
    return entries.filter(matches);
  }

  function scrollToBottom() {
    container.scrollTop = container.scrollHeight;
  }

  function updateEarlierButton() {
    if (earlierBtn) earlierBtn.hidden = !(matchCount > renderedQueue.length);
  }

  function render() {
    const m = matchingEntries();
    matchCount = m.length;
    const start = Math.max(0, m.length - visibleLimit);
    const shown = new Set(m.slice(start));

    renderedQueue.length = 0;
    const frag = document.createDocumentFragment();
    for (const entry of m.slice(start)) {
      const node = buildNode(entry);
      entry.node = node;
      entry.inDom = true;
      renderedQueue.push(entry);
      frag.appendChild(node);
    }
    for (const entry of entries) {
      if (!shown.has(entry)) { entry.inDom = false; entry.node = null; }
    }
    container.textContent = '';
    container.appendChild(frag);
    updateEarlierButton();
    if (autoscroll) scrollToBottom();
  }

  function applyFilters() {
    visibleLimit = RENDER_BATCH;
    render();
  }

  function detachNode(entry) {
    if (entry && entry.node && entry.node.parentNode === container) entry.node.remove();
    entry.inDom = false;
    entry.node = null;
  }

  function push(log, kindOverride, simple) {
    const entry = makeEntry(log, kindOverride, simple);
    entries.push(entry);
    const entryMatches = matches(entry);

    // 上限超過: 最古エントリを破棄（DOMにあれば対応ノードも除去）
    if (entries.length > MAX_ENTRIES) {
      const old = entries.shift();
      if (old.inDom) {
        detachNode(old);
        const idx = renderedQueue.indexOf(old);
        if (idx >= 0) renderedQueue.splice(idx, 1);
      }
      // 破棄分を含めて件数を再計算（新規エントリも既に entries 内）
      matchCount = matchingEntries().length;
      updateEarlierButton();
    } else if (entryMatches) {
      matchCount += 1;
    }

    if (!entryMatches) return;

    // DOMには最新 visibleLimit 件だけを保持する
    const node = buildNode(entry);
    entry.node = node;
    entry.inDom = true;
    container.appendChild(node);
    renderedQueue.push(entry);
    while (renderedQueue.length > visibleLimit) {
      const oldest = renderedQueue.shift();
      detachNode(oldest);
    }
    updateEarlierButton();
    if (autoscroll) scrollToBottom();
  }

  function setAutoscroll(value) {
    autoscroll = !!value;
    if (autoscrollBox) autoscrollBox.checked = autoscroll;
    try { localStorage.setItem(AUTOSCROLL_KEY, autoscroll ? 'true' : 'false'); } catch { }
    if (autoscroll) scrollToBottom();
  }

  // ---- UI イベント ----
  if (searchInput) {
    let searchTimer = null;
    searchInput.addEventListener('input', () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(applyFilters, SEARCH_DEBOUNCE_MS);
    });
  }
  if (filterSelect) filterSelect.addEventListener('change', applyFilters);
  if (autoscrollBox) autoscrollBox.addEventListener('change', () => setAutoscroll(autoscrollBox.checked));

  // 手動で上にスクロールしたら自動スクロール解除、最下部まで戻したら再開
  container.addEventListener('scroll', () => {
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distanceFromBottom > 40 && autoscroll) setAutoscroll(false);
    else if (distanceFromBottom <= 8 && !autoscroll) setAutoscroll(true);
  }, { passive: true });

  if (earlierBtn) {
    earlierBtn.addEventListener('click', () => {
      visibleLimit += RENDER_BATCH;
      render();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      entries.length = 0;
      renderedQueue.length = 0;
      matchCount = 0;
      container.textContent = '';
      // 初期状態の案内を再シード
      push({ status: 'system', timestamp: new Date().toLocaleTimeString(), thought: t('systemReady') });
      updateEarlierButton();
    });
  }

  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      if (entries.length === 0) return;
      const lines = entries.map(e => `[${e.time}] [${e.kind}] ${e.text}`);
      const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const now = new Date();
      const pad = n => String(n).padStart(2, '0');
      link.download = `craftmate-activity-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.log`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  // ---- サーバーイベント ----
  // app.js の appendLog からの委譲口
  window.activityLogPush = function (log) {
    push(log);
  };

  // Bot ライフサイクルイベント（webServer の botEvent emit）
  // socket / translate は app.js のトップレベル束縛を共有する
  try {
    socket.on('botEvent', (ev) => {
      if (!ev) return;
      const type = String(ev.type || 'system');
      const isError = type === 'error' || type === 'kicked' || type === 'botError';
      push(null, isError ? 'error' : 'system', {
        statusClass: isError ? 'error' : (type === 'disconnected' || type === 'botDied' ? 'failure' : 'system'),
        badge: t(`botEvent_${type}`),
        text: String(ev.message || ''),
        time: ev.timestamp,
      });
    });
    socket.on('connect', () => {
      push(null, 'system', { statusClass: 'system', badge: t('botEvent_dashboard'), text: t('botEvent_dashboardConnected') });
    });
    socket.on('disconnect', () => {
      push(null, 'system', { statusClass: 'failure', badge: t('botEvent_dashboard'), text: t('botEvent_dashboardDisconnected') });
    });
  } catch (e) {
    console.warn('[ActivityLog] socket binding failed:', e);
  }

  // 初期シード（旧HTMLの systemReady ヒントを引き継ぐ）
  push({ status: 'system', timestamp: new Date().toLocaleTimeString(), thought: t('systemReady') });
  applyFilters();
})();
