// Bedrock Dashboard UI logic. ja/en i18n, OIDC login, local BDS management.
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const state = { lang: 'ja', me: null, config: null, tab: 'dashboard', jsonName: 'allowlist.json', logs: [] };
  const STR = {}; // クライアント側はサーバーの errors/events 文言は使わず簡易辞書

  // ログイン失敗時にサーバーが ?login_error=<key> で返すエラーの表示文言
  const LOGIN_ERRORS = {
    ja: {
      oidcNotConfigured: 'OIDC が設定されていません。設定で Issuer / Client ID を入力してください。',
      providerDenied: 'プロバイダーがログインを拒否しました。',
      invalidState: 'ログイン状態が無効です。もう一度サインインしてください。',
      discoveryFailed: 'プロバイダー情報の取得に失敗しました。Issuer URL を確認してください。',
      tokenExchangeFailed: 'トークン交換に失敗しました。Client ID / Client Secret を確認してください。',
      tokenVerifyFailed: 'ID トークンの検証に失敗しました。',
      userInfoFailed: 'ユーザー情報の取得に失敗しました。',
      oauthConfigFailed: '認証プロバイダーの設定が不正です。設定を確認してください。',
      loginFailed: 'ログインに失敗しました。もう一度お試しください。',
    },
    en: {
      oidcNotConfigured: 'OIDC is not configured. Set the Issuer / Client ID in Settings.',
      providerDenied: 'The provider denied the sign-in request.',
      invalidState: 'Invalid login state. Please sign in again.',
      discoveryFailed: 'Failed to fetch provider information. Check the Issuer URL.',
      tokenExchangeFailed: 'Token exchange failed. Check the Client ID / Client Secret.',
      tokenVerifyFailed: 'ID token verification failed.',
      userInfoFailed: 'Failed to fetch user information.',
      oauthConfigFailed: 'Invalid authentication provider configuration. Check the settings.',
      loginFailed: 'Login failed. Please try again.',
    },
  };
  function loginErrorText(key) {
    return (LOGIN_ERRORS[state.lang] && LOGIN_ERRORS[state.lang][key]) || LOGIN_ERRORS.ja[key] || key;
  }

  const CLIENT_I18N = {
    ja: {
      playersEmpty: 'プレイヤー情報を取得できません',
      propsSaved: '保存しました', jsonSaved: '保存しました', settingsSaved: '保存しました',
      backupCreated: 'バックアップを作成しました', restored: '復元しました', deleted: '削除しました',
      loginRedirect: 'サインインへ移動します…',
      confirmStop: 'サーバーを停止しますか？', confirmRestore: 'このバックアップでワールドを復元しますか？（既存ワールドは上書きされます）',
      online: 'オンライン', offline: 'オフライン', running: '稼働中', stopped: '停止中', starting: '起動中', unknown: '不明',
      connected: '接続済み', connecting: '接続中', disconnected: '切断', error: 'エラー',
      yes: 'はい', no: 'いいえ',
    },
    en: {
      playersEmpty: 'No player info available',
      propsSaved: 'Saved', jsonSaved: 'Saved', settingsSaved: 'Saved',
      backupCreated: 'Backup created', restored: 'Restored', deleted: 'Deleted',
      loginRedirect: 'Redirecting to sign-in…',
      confirmStop: 'Stop the server?', confirmRestore: 'Restore this backup? (existing world will be overwritten)',
      online: 'Online', offline: 'Offline', running: 'Running', stopped: 'Stopped', starting: 'Starting', unknown: 'Unknown',
      connected: 'Connected', connecting: 'Connecting', disconnected: 'Disconnected', error: 'Error',
      yes: 'Yes', no: 'No',
    },
  };
  const tt = (k) => (CLIENT_I18N[state.lang] && CLIENT_I18N[state.lang][k]) || k;

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
      ...opts,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (res.status === 401) { showLogin(); throw new Error('auth'); }
    return res.json();
  }

  function showLogin() { $('#login-view').classList.remove('hidden'); $('#main-view').classList.add('hidden'); }
  function showMain() { $('#login-view').classList.add('hidden'); $('#main-view').classList.remove('hidden'); }

  // --- i18n ---
  // 日本語は HTML の data-i18n 初期値が正。起動時に退避し、言語切替で双方向に復元する。
  const JA_TEXT = new Map();
  const JA_PH = new Map();
  $$('[data-i18n]').forEach(el => JA_TEXT.set(el, el.textContent));
  $$('[data-i18n-ph]').forEach(el => JA_PH.set(el, el.placeholder));

  const CLIENT_STRINGS = {
    ja: {},
    en: {
      'tagline': 'Minecraft Bedrock Dedicated Server management & monitoring dashboard',
      'login.desc': 'Authenticate with your OIDC provider', 'login.button': 'Sign in', 'login.title': 'Sign in',
      'tabs.dashboard': 'Dashboard', 'tabs.players': 'Players', 'tabs.logs': 'Logs', 'tabs.server': 'Server Info', 'tabs.settings': 'Settings',
      'dash.serverStatus': 'Server status', 'dash.players': 'Players', 'dash.version': 'Version',
      'dash.start': 'Start server', 'dash.stop': 'Stop server', 'dash.restart': 'Restart', 'dash.list': 'Player list',
      'dash.bdsNotFound': 'BDS not found. Set the BDS folder in Settings.',
      'dash.cmdPlaceholder': 'Enter command (e.g. say hello)', 'dash.send': 'Send',
      'dash.rawCmdWarn': 'Raw commands require admin opt-in in settings',
      'players.title': 'Players', 'players.refresh': 'Refresh', 'players.empty': 'No player info available', 'players.ping': 'Ping',
      'logs.title': 'Logs', 'logs.clear': 'Clear', 'logs.export': 'Export', 'logs.search': 'Search…', 'logs.filterAll': 'All', 'logs.autoScroll': 'Auto-scroll', 'server.title': 'Server info & settings', 'server.properties': 'server.properties', 'server.reload': 'Reload', 'server.saveProps': 'Save', 'server.backups': 'World backups', 'server.backupNow': 'Backup now', 'server.jsonEdit': 'JSON editor',
      'settings.title': 'Settings', 'settings.bdsSection': 'BDS connection', 'settings.oidcSection': 'OIDC authentication', 'settings.appearance': 'Appearance',
      'settings.bdsDir': 'BDS folder', 'settings.bdsDirHint': 'Folder containing bedrock_server(.exe)',
      'settings.allowRaw': 'Allow raw command input (advanced)', 'settings.pollMs': 'Remote poll interval (ms)',
      'settings.issuer': 'Issuer URL', 'settings.clientId': 'Client ID', 'settings.save': 'Save', 'settings.saved': 'Saved', 'settings.logout': 'Log out',
      'settings.dataDir': 'Data folder', 'settings.about': 'About', 'settings.version': 'Version', 'settings.independent': 'Independent app — does not access BlockWhiz data.', 'settings.requiresRestart': 'Some settings apply after restart',
      'settings.language': 'Language', 'settings.theme': 'Theme', 'settings.themeSoft': 'Soft (lavender)', 'settings.themeLight': 'Light', 'settings.themeDark': 'Dark',
      'settings.motion': 'Animation', 'settings.motionOn': 'ON', 'settings.motionOff': 'OFF', 'settings.motionLevel': 'Motion intensity',
      'settings.motionLow': 'Low', 'settings.motionNormal': 'Normal', 'settings.motionHigh': 'High',
      'settings.radius': 'Corner radius', 'settings.radiusStd': 'Standard', 'settings.radiusLarge': 'Large', 'settings.radiusMax': 'Max',
      'settings.fontSize': 'Font size', 'settings.fontSmall': 'Small', 'settings.fontNormal': 'Normal', 'settings.fontLarge': 'Large',
      'settings.motionHint': 'Animations are also reduced when the OS "reduce motion" setting is on.',
      'settings.authSection': 'Authentication', 'settings.authProvider': 'Provider', 'settings.clientSecret': 'Client Secret',
      'settings.clientSecretHint': 'For confidential clients. Leave empty to keep the existing value. Never shown again after saving.',
      'settings.callbackUrl': 'Callback URL', 'settings.authTest': 'Test connection', 'settings.authTestOk': 'Connection test OK', 'settings.authTestFail': 'Connection test failed',
      'settings.authDelete': 'Delete auth settings', 'settings.authDeleted': 'Auth settings deleted', 'settings.authSave': 'Save auth settings',
      'settings.tenant': 'Tenant', 'settings.providerDocs': 'Provider documentation', 'settings.issuer': 'Issuer URL', 'settings.clientId': 'Client ID',
    },
  };
  function applyStaticStrings() {
    if (state.lang === 'en') {
      $$('[data-i18n]').forEach(el => { const v = CLIENT_STRINGS.en[el.dataset.i18n]; if (v) el.textContent = v; });
      $$('[data-i18n-ph]').forEach(el => { const v = CLIENT_STRINGS.en[el.dataset.i18nPh]; if (v) el.placeholder = v; });
    } else {
      // ja: 起動時に退避した HTML 初期値へ復元する（en から戻れるようにする）
      JA_TEXT.forEach((v, el) => { el.textContent = v; });
      JA_PH.forEach((v, el) => { el.placeholder = v; });
    }
    document.documentElement.lang = state.lang;
    $$('.lang-btn').forEach(b => { b.textContent = state.lang === 'ja' ? 'English' : '日本語'; });
  }

  // --- 言語設定の永続化 ---
  // localStorage は未ログイン（ログイン画面）でも使える端末内設定。
  // ログイン後はサーバーの config.lang と同期する。
  const LS_LANG = 'bd-lang';
  function readStoredLang() {
    try {
      const v = localStorage.getItem(LS_LANG);
      return v === 'ja' || v === 'en' ? v : null;
    } catch (_) { return null; }
  }
  function storeLang(lang) {
    try { localStorage.setItem(LS_LANG, lang); } catch (_) {}
  }
  function persistLangToServer() {
    if (!state.me) return;
    // 設定 PATCH は部分更新可。失敗しても画面言語は localStorage で維持される。
    api('/api/settings', { method: 'POST', body: { lang: state.lang } }).catch(() => {});
  }
  // 起動時: 端末内の言語選択を最優先で適用（ログイン画面でも即反映）
  state.lang = readStoredLang() || 'ja';
  applyStaticStrings();

  // --- UI 外観設定（テーマ/モーション/角丸/文字サイズ） ---
  const UI_KEYS = { theme: 'uiTheme', motion: 'uiMotion', motionLevel: 'uiMotionLevel', radius: 'uiRadius', fontSize: 'uiFontSize' };
  function applyUiPrefs(cfg) {
    if (!cfg) return;
    const d = document.documentElement;
    d.dataset.theme = cfg.uiTheme || 'soft';
    d.dataset.motion = cfg.uiMotion ? 'on' : 'off';
    d.dataset.motionLevel = cfg.uiMotionLevel || 'normal';
    d.dataset.radius = cfg.uiRadius || 'standard';
    d.dataset.fontsize = cfg.uiFontSize || 'normal';
    try {
      localStorage.setItem('bd-ui', JSON.stringify({
        theme: d.dataset.theme, motion: cfg.uiMotion !== false,
        motionLevel: d.dataset.motionLevel, radius: d.dataset.radius, fontSize: d.dataset.fontsize,
      }));
    } catch (_) {}
  }
  function readUiPrefs() {
    return {
      uiTheme: $('#set-theme').value,
      uiMotion: $('#set-motion').value === 'on',
      uiMotionLevel: $('#set-motionlevel').value,
      uiRadius: $('#set-radius').value,
      uiFontSize: $('#set-fontsize').value,
    };
  }
  // 起動直後（ログイン前でも）公開設定で外観を適用
  fetch('/api/config/public').then(r => r.json()).then(j => { if (j.config) applyUiPrefs(j.config); }).catch(() => {});

  // --- tabs ---
  $$('.tab').forEach(b => b.addEventListener('click', () => {
    state.tab = b.dataset.tab;
    $$('.tab').forEach(x => x.classList.toggle('active', x === b));
    $$('.tab-page').forEach(p => p.classList.add('hidden'));
    $(`#tab-${state.tab}`).classList.remove('hidden');
    if (state.tab === 'server') loadServerTab();
    if (state.tab === 'players') refreshPlayers();
  }));

  // --- auth ---
  $('#login-btn').addEventListener('click', async () => {
    const errEl = $('#login-error');
    errEl.classList.add('hidden');
    const r = await api('/api/setup');
    if (!r.config?.oidcConfigured) {
      $('#setup-box').classList.remove('hidden'); $('#login-box').classList.add('hidden');
      // 既存の公開設定をフォームに反映（シークレットは取得不可＝空欄のまま）
      if (r.auth) {
        const a = r.auth;
        if ($('#setup-provider')) $('#setup-provider').value = a.provider || 'custom';
        syncAuthRows(a.provider, 'setup');
        $('#setup-issuer').value = a.provider === 'custom' ? (a.issuer || '') : '';
        if ($('#setup-tenant')) $('#setup-tenant').value = a.tenant || '';
        $('#setup-clientid').value = a.clientId || '';
        if ($('#setup-callback')) $('#setup-callback').textContent = a.callbackUrl || '';
      }
      return;
    }
    errEl.textContent = tt('loginRedirect'); errEl.classList.remove('hidden');
    window.location.href = '/auth/login';
  });
  // --- auth provider 選択に応じた表示切替 ---
  function syncAuthRows(provider, prefix) {
    const p = provider || 'custom';
    const issuerRow = $(`#${prefix}-issuer-row`);
    const tenantRow = $(`#${prefix}-tenant-row`);
    // Issuer 入力は汎用 OIDC のみ。プリセットは固定値/テナント指定のため非表示。
    if (issuerRow) issuerRow.classList.toggle('hidden', p !== 'custom');
    if (tenantRow) tenantRow.classList.toggle('hidden', p !== 'microsoft');
  }
  $('#setup-provider')?.addEventListener('change', (e) => syncAuthRows(e.target.value, 'setup'));
  $('#auth-provider')?.addEventListener('change', (e) => syncAuthRows(e.target.value, 'auth'));

  $('#setup-save').addEventListener('click', async () => {
    const provider = $('#setup-provider')?.value || 'custom';
    const body = {
      provider,
      oidcIssuer: $('#setup-issuer').value.trim(),
      oidcClientId: $('#setup-clientid').value.trim(),
      oidcTenant: $('#setup-tenant')?.value.trim() || '',
    };
    const secret = $('#setup-secret')?.value || '';
    if (secret) body.clientSecret = secret;
    const r = await api('/api/setup', { method: 'POST', body });
    $('#setup-msg').textContent = r.ok === false ? (r.error || 'error') : 'OK';
    if (r.ok !== false) setTimeout(() => window.location.href = '/auth/login', 300);
  });
  $('#logout-btn').addEventListener('click', async () => {
    await fetch('/auth/logout', { method: 'POST' });
    showLogin();
  });
  $$('.lang-btn').forEach(b => b.addEventListener('click', () => {
    state.lang = state.lang === 'ja' ? 'en' : 'ja';
    storeLang(state.lang);
    applyStaticStrings();
    persistLangToServer();
  }));

  // --- status / SSE ---
  let es = null;
  function connectEvents() {
    if (es) es.close();
    es = new EventSource('/api/events');
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'status') renderStatus(msg.data);
        else if (msg && msg.text) appendLog(msg);
      } catch (_) {}
    };
  }

  function renderStatus(s) {
    const st = s.local?.status || 'unknown';
    $('#st-status').textContent = st;
    $('#st-mode').textContent = s.mode === 'local' ? 'BDS' : '—';
    const count = s.local?.playerCount ?? 0;
    const max = '—';
    $('#st-players').textContent = `${count}${max !== '—' ? '/' + max : ''}`;
    $('#st-uptime').textContent = s.local?.uptimeMs ? fmtUptime(s.local.uptimeMs) : '';
    $('#st-version').textContent = s.version || '—';
    $('#st-world').textContent = s.local?.worldName || '';
    // players table
    const names = s.local?.players || [];
    renderPlayers(names);
    // props maxPlayers を statusInfo に含めていないので別途補完
  }
  function fmtUptime(ms) {
    const s = Math.floor(ms / 1000);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  }

  function renderPlayers(names) {
    const tb = $('#players-table tbody');
    tb.innerHTML = '';
    if (!names.length) { $('#players-empty').classList.remove('hidden'); return; }
    $('#players-empty').classList.add('hidden');
    names.forEach((n, i) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${esc(n)}</td><td>—</td>`;
      tb.appendChild(tr);
    });
  }

  function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  // --- actions ---
  $('#btn-start').addEventListener('click', () => api('/api/bds', { method: 'POST', body: { action: 'start' } }).then(refreshStatus));
  $('#btn-stop').addEventListener('click', async () => { if (confirm(tt('confirmStop'))) await api('/api/bds', { method: 'POST', body: { action: 'stop' } }); refreshStatus(); });
  $('#btn-restart').addEventListener('click', () => api('/api/bds', { method: 'POST', body: { action: 'restart' } }).then(refreshStatus));
  $('#btn-list').addEventListener('click', refreshPlayers);
  $('#players-refresh').addEventListener('click', refreshPlayers);
  async function refreshPlayers() {
    const r = await api('/api/bds', { method: 'POST', body: { action: 'list' } });
    if (r.ok) renderPlayers(r.players || []);
  }
  async function refreshStatus() { const r = await api('/api/status'); if (r.ok) renderStatus(r); }

  // --- command ---
  $('#cmd-send').addEventListener('click', sendCmd);
  $('#cmd-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendCmd(); });
  async function sendCmd() {
    const cmd = $('#cmd-input').value.trim();
    if (!cmd) return;
    $('#cmd-input').value = '';
    await api('/api/bds', { method: 'POST', body: { action: 'cmd', cmd } });
    refreshStatus();
  }

  // --- logs ---
  const logView = $('#log-view');
  let logFilter = '';
  function appendLog(entry) {
    if (!entry) return;
    state.logs.push(entry);
    if (state.logs.length > 1000) state.logs.shift();
    renderLogEntry(entry);
  }
  function renderLogEntry(e) {
    if (logFilter && e.kind !== logFilter && e.level !== logFilter) return;
    if ($('#log-search').value && !e.text.toLowerCase().includes($('#log-search').value.toLowerCase())) return;
    const div = document.createElement('div');
    div.className = `log-line ${e.kind === 'chat' ? 'chat' : e.level === 'error' ? 'error' : 'system'}`;
    const ts = new Date(e.ts).toLocaleTimeString();
    div.textContent = `[${ts}] ${e.kind === 'chat' && e.player ? `<${e.player}> ${e.message}` : e.text}`;
    logView.appendChild(div);
    if ($('#log-autoscroll').checked) logView.scrollTop = logView.scrollHeight;
    while (logView.children.length > 500) logView.firstChild.remove();
  }
  $('#log-search').addEventListener('input', () => { logView.innerHTML = ''; state.logs.forEach(renderLogEntry); });
  $('#log-filter').addEventListener('change', (e) => { logFilter = e.target.value; logView.innerHTML = ''; state.logs.forEach(renderLogEntry); });
  $('#log-clear').addEventListener('click', () => { state.logs = []; logView.innerHTML = ''; });
  $('#log-export').addEventListener('click', () => {
    const blob = new Blob([state.logs.map(e => `[${new Date(e.ts).toISOString()}] [${e.kind}/${e.level}] ${e.text}`).join('\n')], { type: 'text/plain' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'bedrock-dashboard-log.txt'; a.click();
  });

  // --- server tab ---
  let propsData = {};
  async function loadServerTab() {
    const [bdsR, propsR, jsonR, backupsR] = await Promise.all([
      api('/api/bds'), api('/api/properties'), api('/api/json/' + state.jsonName), api('/api/backups'),
    ]);
    if (bdsR.ok) {
      $('#st-world').textContent = bdsR.worldName || '';
      if (bdsR.properties) propsData = bdsR.properties;
    }
    if (propsR.ok) { propsData = propsR.props || {}; renderProps(); }
    if (jsonR.ok) $('#json-editor').value = JSON.stringify(jsonR.data, null, 2);
    if (backupsR.ok) renderBackups(backupsR.backups || []);
    loadJson(state.jsonName);
  }
  function renderProps() {
    const grid = $('#props-grid'); grid.innerHTML = '';
    const keys = ['server-name', 'gamemode', 'difficulty', 'pvp', 'cheats-enabled', 'server-port', 'level-name', 'max-players', 'online-mode', 'allow-cheats', 'difficulty-preset'];
    const show = keys.filter(k => k in propsData);
    const rest = Object.keys(propsData).filter(k => !show.includes(k));
    [...show, ...rest.slice(0, 40)].forEach(k => {
      const label = document.createElement('label');
      label.innerHTML = `<span>${esc(k)}</span>`;
      const inp = document.createElement('input');
      inp.value = propsData[k]; inp.dataset.prop = k;
      label.appendChild(inp); grid.appendChild(label);
    });
  }
  $('#props-save').addEventListener('click', async () => {
    const props = {};
    $$('#props-grid input').forEach(i => { props[i.dataset.prop] = i.value; });
    await api('/api/properties', { method: 'POST', body: { props } });
    $('#settings-msg').textContent = tt('propsSaved');
  });
  $('#props-reload').addEventListener('click', loadServerTab);
  function loadJson(name) {
    api('/api/json/' + name).then(r => { if (r.ok) $('#json-editor').value = JSON.stringify(r.data, null, 2); });
  }
  $$('.json-tab').forEach(b => b.addEventListener('click', () => {
    state.jsonName = b.dataset.json;
    $$('.json-tab').forEach(x => x.classList.toggle('active', x === b));
    loadJson(state.jsonName);
  }));
  $('#json-save').addEventListener('click', async () => {
    try {
      const data = JSON.parse($('#json-editor').value);
      await api('/api/json/' + state.jsonName, { method: 'POST', body: { data } });
      $('#settings-msg').textContent = tt('jsonSaved');
    } catch (e) { alert('JSON parse error'); }
  });
  function renderBackups(list) {
    const tb = $('#backups-table tbody'); tb.innerHTML = '';
    list.forEach(b => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${esc(b.name)}</td><td>${(b.size / 1048576).toFixed(1)} MB</td><td>${new Date(b.mtime).toLocaleString()}</td>`;
      const td = document.createElement('td');
      const rb = document.createElement('button'); rb.className = 'ghost'; rb.textContent = '↩';
      rb.onclick = async () => { if (confirm(tt('confirmRestore'))) { await api('/api/backups', { method: 'POST', body: { action: 'restore', name: b.name } }); loadServerTab(); } };
      const db = document.createElement('button'); db.className = 'ghost danger-text'; db.textContent = '✕';
      db.onclick = async () => { await api('/api/backups', { method: 'POST', body: { action: 'delete', name: b.name } }); loadServerTab(); };
      td.append(rb, ' ', db); tr.appendChild(td); tb.appendChild(tr);
    });
  }
  $('#backup-now').addEventListener('click', async () => {
    await api('/api/backups', { method: 'POST', body: { action: 'create' } });
    loadServerTab();
  });

  // --- settings ---
  async function loadSettingsForm() {
    const r = await api('/api/settings');
    if (!r.ok) return;
    state.config = r.config;
    // サーバーの言語設定と端末内設定を同期。端末内で明示的に選んだ言語を優先する。
    const stored = readStoredLang();
    const serverLang = r.config.lang === 'en' ? 'en' : 'ja';
    if (stored && stored !== serverLang) {
      state.lang = stored;
      persistLangToServer();
    } else {
      state.lang = serverLang;
      storeLang(state.lang);
    }
    applyStaticStrings();
    $('#set-bdsdir').value = r.config.bdsDir || '';
    $('#set-allowraw').checked = !!r.config.allowRawCommands;
    loadAuthForm(r.auth);
    $('#set-lang').value = state.lang;
    $('#set-theme').value = r.config.uiTheme || 'soft';
    $('#set-motion').value = r.config.uiMotion === false ? 'off' : 'on';
    $('#set-motionlevel').value = r.config.uiMotionLevel || 'normal';
    $('#set-radius').value = r.config.uiRadius || 'standard';
    $('#set-fontsize').value = r.config.uiFontSize || 'normal';
    applyUiPrefs(r.config);
    $('#about-version').textContent = `v${r.config.version || ''}`;
  }
  $('#settings-save').addEventListener('click', async () => {
    const body = {
      bdsDir: $('#set-bdsdir').value.trim(),
      allowRawCommands: $('#set-allowraw').checked,
      lang: $('#set-lang').value,
      ...readUiPrefs(),
    };
    const saved = await api('/api/settings', { method: 'POST', body });
    if (saved.config) applyUiPrefs(saved.config);
    state.lang = body.lang;
    storeLang(state.lang);
    applyStaticStrings();
    const msg = $('#settings-msg');
    msg.innerHTML = '';
    const badge = document.createElement('span');
    badge.className = 'settings-flash';
    badge.textContent = tt('settingsSaved');
    msg.appendChild(badge);
    setTimeout(() => { badge.classList.add('out'); setTimeout(() => badge.remove(), 500); }, 1800);
  });

  // --- auth settings ---
  function loadAuthForm(auth) {
    if (!auth) return;
    $('#auth-provider').value = auth.provider || 'custom';
    syncAuthRows(auth.provider, 'auth');
    // issuer 入力は custom のみ有効（プリセットはサーバー側で固定値を使用）
    $('#auth-issuer').value = auth.provider === 'custom' ? (auth.issuer || '') : '';
    $('#auth-tenant').value = auth.tenant || '';
    $('#auth-clientid').value = auth.clientId || '';
    $('#auth-secret').value = '';
    $('#auth-secret').placeholder = auth.hasSecret ? '••••••••' : 'not set';
    $('#auth-callback').textContent = auth.callbackUrl || '';
    const docs = $('#auth-docs');
    if (auth.docsUrl) { docs.href = auth.docsUrl; docs.classList.remove('hidden'); }
    else docs.classList.add('hidden');
    const status = $('#auth-status');
    status.textContent = [
      auth.providerName || auth.provider,
      auth.hasSecret ? (state.lang === 'ja' ? 'Client Secret: 設定済み' : 'Client Secret: set') : (state.lang === 'ja' ? 'Client Secret: 未設定' : 'Client Secret: not set'),
      auth.secretStorageAvailable === false ? (state.lang === 'ja' ? '（OS 暗号化ストレージ利用不可: Secret 保存不可）' : ' (OS encrypted storage unavailable: cannot save Secret)') : '',
      auth.configured ? '' : (state.lang === 'ja' ? '（未設定）' : ' (not configured)'),
    ].filter(Boolean).join(' — ');
  }

  $('#auth-save')?.addEventListener('click', async () => {
    const provider = $('#auth-provider').value;
    const body = {
      provider,
      clientId: $('#auth-clientid').value.trim(),
      tenant: $('#auth-tenant').value.trim(),
    };
    if (provider === 'custom') body.issuer = $('#auth-issuer').value.trim();
    const secret = $('#auth-secret').value;
    if (secret) body.clientSecret = secret;
    const r = await api('/api/auth/config', { method: 'POST', body });
    if (r.auth) loadAuthForm(r.auth);
    $('#auth-secret').value = '';
    // 503（OS 暗号化不可）等のエラーは握りつぶさず表示する
    $('#auth-status').textContent = r.ok === false
      ? (r.error || (state.lang === 'ja' ? '保存に失敗しました' : 'Save failed'))
      : (state.lang === 'ja' ? '保存しました' : 'Saved');
  });

  $('#auth-test')?.addEventListener('click', async () => {
    const status = $('#auth-status');
    status.textContent = '…';
    const r = await api('/api/auth/test', { method: 'POST', body: {} });
    status.textContent = r.ok
      ? (state.lang === 'ja' ? `接続テスト成功 (${r.provider})` : `Connection test OK (${r.provider})`)
      : (state.lang === 'ja' ? '接続テスト失敗' : 'Connection test failed');
  });

  $('#auth-delete')?.addEventListener('click', async () => {
    if (!confirm(state.lang === 'ja' ? '認証設定を削除しますか？既存セッションは無効になります。' : 'Delete auth settings? Existing sessions will be invalidated.')) return;
    const r = await api('/api/auth/config', { method: 'DELETE' });
    if (r.auth) loadAuthForm(r.auth);
    $('#auth-status').textContent = state.lang === 'ja' ? '認証設定を削除しました' : 'Auth settings deleted';
  });

  // --- boot ---
  async function boot() {
    // ログイン失敗リダイレクト（/?login_error=<key>）をローカライズして表示
    const loginErr = new URLSearchParams(location.search).get('login_error');
    if (loginErr) {
      const el = $('#login-error');
      el.textContent = loginErrorText(loginErr);
      el.classList.remove('hidden');
      try { history.replaceState(null, '', location.pathname); } catch (_) {}
    }
    // セッション確認
    try {
      const me = await api('/api/me');
      state.me = me.user;
      $('#user-name').textContent = me.user?.name || me.user?.preferred_username || me.user?.sub || '';
      showMain();
      connectEvents();
      refreshStatus();
      loadSettingsForm();
      // 初期ログ取得
      const lr = await api('/api/logs');
      if (lr.ok) lr.logs.forEach(appendLog);
    } catch (_) { showLogin(); }
  }
  boot();
})();
