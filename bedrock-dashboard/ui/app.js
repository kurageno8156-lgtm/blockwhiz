// Bedrock Dashboard UI logic. ja/en i18n, OIDC login, BDS/RCON dashboard.
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const state = { lang: 'ja', me: null, config: null, tab: 'dashboard', jsonName: 'allowlist.json', logs: [] };
  const STR = {}; // クライアント側はサーバーの errors/events 文言は使わず簡易辞書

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
  function applyI18n() {
    $$('[data-i18n]').forEach(el => { el.textContent = i18nGet(el.dataset.i18n); });
    $$('[data-i18n-ph]').forEach(el => { el.placeholder = i18nGet(el.dataset.i18nPh); });
    document.documentElement.lang = state.lang;
    $$('.lang-btn').forEach(b => { b.textContent = state.lang === 'ja' ? 'English' : '日本語'; });
    loadSettingsForm();
  }
  function i18nGet(key) {
    // サーバー辞書は公開APIが無いので、HTMLのdata-i18nは初期値(ja)を使い、
    // en の場合は既知キーを簡易マップ。完全な辞書は index.html 初期値=ja、
    // 切替時は辞書をクライアントに埋め込む方式にするため /api/i18n を利用。
    return I18N[state.lang]?.[key] ?? I18N.ja[key] ?? key;
  }
  let I18N = { ja: {}, en: {} };
  async function loadI18n() {
    try {
      const r = await fetch('/api/i18n');
      const j = await r.json();
      state.lang = j.lang || 'ja';
      // サーバーは辞書を返さないので、クライアント側に最小辞書を持つ
    } catch (_) {}
    // クライアント辞書は index.html の data-i18n 初期値(ja)を尊重し、
    // en 時は data-i18n-en 属性があれば使う。ここでは簡易に辞書を同梱。
    I18N = CLIENT_STRINGS;
    applyStaticStrings();
  }

  // data-i18n の ja/en 辞書（index.html の初期テキストが ja。en はここで上書き）
  const CLIENT_STRINGS = {
    ja: {},
    en: {
      'tagline': 'Minecraft Bedrock Dedicated Server management & monitoring dashboard',
      'login.desc': 'Authenticate with your OIDC provider', 'login.button': 'Sign in', 'login.title': 'Sign in',
      'tabs.dashboard': 'Dashboard', 'tabs.players': 'Players', 'tabs.logs': 'Logs', 'tabs.server': 'Server Info', 'tabs.settings': 'Settings',
      'dash.serverStatus': 'Server status', 'dash.players': 'Players', 'dash.version': 'Version',
      'dash.start': 'Start server', 'dash.stop': 'Stop server', 'dash.restart': 'Restart', 'dash.list': 'Player list',
      'dash.remoteNote': 'When connected via remote RCON, chat logs are unavailable (BDS limitation). Player list and commands only.',
      'dash.bdsNotFound': 'BDS not found. Set the BDS folder in Settings.',
      'dash.chatUnavailableRemote': 'Chat logs are not available over remote connections',
      'dash.cmdPlaceholder': 'Enter command (e.g. say hello)', 'dash.send': 'Send',
      'dash.rawCmdWarn': 'Raw commands require admin opt-in in settings',
      'players.title': 'Players', 'players.refresh': 'Refresh', 'players.empty': 'No player info available', 'players.ping': 'Ping',
      'logs.title': 'Logs', 'logs.clear': 'Clear', 'logs.export': 'Export', 'logs.search': 'Search…', 'logs.filterAll': 'All', 'logs.autoScroll': 'Auto-scroll', 'logs.remoteChatNote': 'Chat is not shown for remote connections',
      'server.title': 'Server info & settings', 'server.properties': 'server.properties', 'server.reload': 'Reload', 'server.saveProps': 'Save', 'server.backups': 'World backups', 'server.backupNow': 'Backup now', 'server.jsonEdit': 'JSON editor',
      'settings.title': 'Settings', 'settings.bdsSection': 'BDS connection', 'settings.oidcSection': 'OIDC authentication', 'settings.appearance': 'Appearance',
      'settings.bdsDir': 'BDS folder', 'settings.bdsDirHint': 'Folder containing bedrock_server(.exe)',
      'settings.remoteEnabled': 'Enable remote monitoring (RCON)', 'settings.rconHost': 'RCON host', 'settings.rconPort': 'RCON port', 'settings.rconPassword': 'RCON password', 'settings.rconPasswordKeep': 'Enter only to change',
      'settings.allowRaw': 'Allow raw command input (advanced)', 'settings.pollMs': 'Remote poll interval (ms)',
      'settings.issuer': 'Issuer URL', 'settings.clientId': 'Client ID', 'settings.save': 'Save', 'settings.saved': 'Saved', 'settings.logout': 'Log out',
      'settings.dataDir': 'Data folder', 'settings.about': 'About', 'settings.version': 'Version', 'settings.independent': 'Independent app — does not access BlockWhiz data.', 'settings.requiresRestart': 'Some settings apply after restart',
    },
  };
  function applyStaticStrings() {
    if (state.lang === 'en') {
      $$('[data-i18n]').forEach(el => { const v = CLIENT_STRINGS.en[el.dataset.i18n]; if (v) el.textContent = v; });
      $$('[data-i18n-ph]').forEach(el => { const v = CLIENT_STRINGS.en[el.dataset.i18nPh]; if (v) el.placeholder = v; });
    } else {
      // ja は HTML 初期値のまま（data-i18n の日本語が既に入っている）
      $$('[data-i18n]').forEach(el => { /* keep html default */ });
    }
    document.documentElement.lang = state.lang;
    $$('.lang-btn').forEach(b => { b.textContent = state.lang === 'ja' ? 'English' : '日本語'; });
  }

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
    if (!r.config?.oidcConfigured) { $('#setup-box').classList.remove('hidden'); $('#login-box').classList.add('hidden'); return; }
    errEl.textContent = tt('loginRedirect'); errEl.classList.remove('hidden');
    window.location.href = '/auth/login';
  });
  $('#setup-save').addEventListener('click', async () => {
    await api('/api/setup', { method: 'POST', body: { oidcIssuer: $('#setup-issuer').value.trim(), oidcClientId: $('#setup-clientid').value.trim() } });
    $('#setup-msg').textContent = 'OK';
    setTimeout(() => window.location.href = '/auth/login', 300);
  });
  $('#logout-btn').addEventListener('click', async () => {
    await fetch('/auth/logout', { method: 'POST' });
    showLogin();
  });
  $$('.lang-btn').forEach(b => b.addEventListener('click', () => {
    state.lang = state.lang === 'ja' ? 'en' : 'ja';
    applyStaticStrings();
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
    $('#st-mode').textContent = s.mode === 'remote' ? 'RCON' : s.mode === 'local' ? 'BDS' : '—';
    const pl = s.mode === 'remote' ? s.remote?.players : null;
    const count = s.mode === 'remote' ? (pl?.count ?? 0) : (s.local?.playerCount ?? 0);
    const max = s.mode === 'remote' ? (pl?.max ?? '—') : (s.local?.properties?.maxPlayers ?? '—');
    $('#st-players').textContent = `${count}${max !== '—' ? '/' + max : ''}`;
    $('#st-uptime').textContent = s.local?.uptimeMs ? fmtUptime(s.local.uptimeMs) : '';
    $('#st-version').textContent = s.version || '—';
    $('#st-world').textContent = s.local?.worldName || '';
    $('#remote-note').classList.toggle('hidden', !(s.mode === 'remote'));
    $('#remote-chat-note').classList.toggle('hidden', !(s.mode === 'remote'));
    // players table
    const names = s.mode === 'remote' ? (pl?.players || []) : (s.local?.players || []);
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
    $('#set-bdsdir').value = r.config.bdsDir || '';
    $('#set-remote').checked = !!r.config.remoteEnabled;
    $('#set-rconhost').value = r.config.rconHost || '';
    $('#set-rconport').value = r.config.rconPort || '';
    $('#set-allowraw').checked = !!r.config.allowRawCommands;
    $('#set-pollms').value = r.config.pollRemoteMs || '';
    $('#set-issuer').value = r.config.oidcIssuer || '';
    $('#set-clientid').value = r.config.oidcClientId || '';
    $('#set-lang').value = state.lang;
    $('#about-version').textContent = `v${r.config.version || ''}`;
  }
  $('#settings-save').addEventListener('click', async () => {
    const body = {
      bdsDir: $('#set-bdsdir').value.trim(),
      remoteEnabled: $('#set-remote').checked,
      rconHost: $('#set-rconhost').value.trim(),
      rconPort: Number($('#set-rconport').value) || 19132,
      rconPassword: $('#set-rconpass').value,
      allowRawCommands: $('#set-allowraw').checked,
      pollRemoteMs: Number($('#set-pollms').value) || 5000,
      oidcIssuer: $('#set-issuer').value.trim(),
      oidcClientId: $('#set-clientid').value.trim(),
      lang: $('#set-lang').value,
    };
    await api('/api/settings', { method: 'POST', body });
    state.lang = body.lang;
    applyStaticStrings();
    $('#settings-msg').textContent = tt('settingsSaved');
    $('#set-rconpass').value = '';
  });

  // --- boot ---
  async function boot() {
    // セッション確認
    try {
      const me = await api('/api/me');
      state.me = me.user;
      $('#user-name').textContent = me.user?.name || me.user?.preferred_username || me.user?.sub || '';
      showMain();
      connectEvents();
      refreshStatus();
      // 初期ログ取得
      const lr = await api('/api/logs');
      if (lr.ok) lr.logs.forEach(appendLog);
    } catch (_) { showLogin(); }
  }
  boot();
})();
