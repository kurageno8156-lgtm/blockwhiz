// Bedrock Dashboard HTTP サーバー。
// UI 静的配信 + JSON API + OIDC エンドポイント。依存は node 組み込み + jose のみ。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover, buildAuthUrl, generatePkce, randomToken, assertRedirectUri, exchangeCode, verifyIdToken } from './oidc.mjs';
import { SessionStore, parseCookies, checkCsrf } from './session.mjs';
import { BdsManager, isSafeCommand, worldNameFromDir } from './bds.mjs';
import { RconClient, parsePlayerList } from './rcon.mjs';
import { loadConfig, saveConfig, publicConfig, applyConfigPatch, defaultDataDir } from './config.mjs';
import { t } from './i18n.mjs';
import { createSafeStorageTokenStore } from './tokens.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(__dirname, '..', 'ui');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

function sendJson(res, code, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) { req.destroy(); reject(new Error('too large')); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
    req.on('error', reject);
  });
}
function redirect(res, url, headers = {}) {
  res.writeHead(302, { location: url, 'cache-control': 'no-store', ...headers });
  res.end();
}

export async function createApp(options = {}) {
  const dataDir = options.dataDir || defaultDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  const { cfg, file: configFile } = loadConfig(dataDir);
  const cfgRef = { current: cfg }; // applyConfigPatch は新オブジェクトを返すので ref で保持
  const tokenStore = options.tokenStore || createSafeStorageTokenStore(null, dataDir);
  const sessions = new SessionStore({
    tokenStore,
    persistFile: options.persistSessions === false ? null : path.join(dataDir, 'sessions.enc.json'),
  });
  const bds = new BdsManager(dataDir);
  const sseClients = new Set();
  bds.subscribe((entry) => {
    const line = `data: ${JSON.stringify(entry)}\n\n`;
    for (const c of sseClients) { try { c.write(line); } catch (_) { sseClients.delete(c); } }
  });
  bds.onChange = () => broadcastStatus();

  const discoveryCache = new Map(); // issuer -> {meta, at}
  async function getDiscovery(issuer) {
    const hit = discoveryCache.get(issuer);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.meta;
    const meta = await discover(issuer);
    discoveryCache.set(issuer, { meta, at: Date.now() });
    return meta;
  }

  let remote = null; // RconClient
  let remoteStatus = 'disconnected';
  let remotePlayers = { count: 0, max: 0, players: [] };
  let pollTimer = null;

  function broadcastStatus() {
    const payload = JSON.stringify({ type: 'status', data: statusPayload() });
    for (const c of sseClients) { try { c.write(`data: ${payload}\n\n`); } catch (_) { sseClients.delete(c); } }
  }

  function statusPayload() {
    const dir = cfgRef.current.bdsDir;
    const local = bds.statusInfo(dir);
    const mode = cfgRef.current.remoteEnabled && cfgRef.current.rconHost ? 'remote' : (local.exeExists || local.running ? 'local' : 'none');
    return {
      mode,
      local,
      remote: { status: remoteStatus, players: remotePlayers, host: cfgRef.current.rconHost, port: cfgRef.current.rconPort },
      version: options.appVersion || '0.1.0',
    };
  }

  function lang() { return cfgRef.current.lang || 'ja'; }

  async function remotePoll() {
    if (!cfgRef.current.remoteEnabled || !cfgRef.current.rconHost) return;
    if (remote) { remote.close(); remote = null; }
    const client = new RconClient({
      host: cfgRef.current.rconHost, port: cfgRef.current.rconPort,
      password: cfgRef.current.rconPassword, timeoutMs: 4000,
    });
    try {
      await client.connect();
      remote = client;
      remoteStatus = 'connected';
      const out = await client.command('list');
      remotePlayers = parsePlayerList(out);
      bds._push('info', `rcon list: ${remotePlayers.count}/${remotePlayers.max}`, 'system');
    } catch (e) {
      remoteStatus = 'error';
      remotePlayers = { count: 0, max: 0, players: [] };
      bds._push('error', `rcon: ${e.message}`, 'system');
    }
    broadcastStatus();
  }

  function startPolling() {
    stopPolling();
    if (!cfgRef.current.remoteEnabled) return;
    remotePoll();
    pollTimer = setInterval(remotePoll, Math.max(2000, cfgRef.current.pollRemoteMs));
    pollTimer.unref?.();
  }
  function stopPolling() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

  // ---------- API ハンドラ ----------
  async function api(req, res, pathname, url) {
    const method = req.method;
    const cookies = parseCookies(req.headers.cookie || '');
    const sid = cookies[sessions.cookieName];
    const session = sid ? sessions.get(sid) : null;
    const authed = !!session;
    const cfg = cfgRef.current;

    const json = (code, obj, headers) => sendJson(res, code, obj, headers);
    const err = (code, key) => json(code, { ok: false, error: t(lang(), `errors.${key}`), code: key });

    // --- 公開 ---
    if (method === 'GET' && pathname === '/api/health') return json(200, { ok: true, version: options.appVersion || '0.1.0' });
    if (method === 'GET' && pathname === '/api/config/public') return json(200, { ok: true, config: publicConfig(cfg) });
    if (method === 'GET' && pathname === '/api/i18n') return json(200, { ok: true, lang: lang(), strings: null });

    // --- セットアップ（未認証・localhost のみで公開する最小限のOIDC設定） ---
    if (pathname === '/api/setup') {
      if (!checkCsrf(req, [`127.0.0.1:${cfg.port}`, `localhost:${cfg.port}`])) return err(403, 'forbidden');
      if (method === 'GET') return json(200, { ok: true, config: { oidcIssuer: cfg.oidcIssuer, oidcClientId: cfg.oidcClientId, oidcConfigured: !!(cfg.oidcIssuer && cfg.oidcClientId) } });
      if (method === 'POST') {
        const body = await readBody(req);
        const next = applyConfigPatch(cfg, { oidcIssuer: body.oidcIssuer, oidcClientId: body.oidcClientId });
        discoveryCache.clear();
        saveConfig(configFile, next); cfgRef.current = next;
        return json(200, { ok: true });
      }
    }

    // --- OIDC ---
    if (method === 'GET' && pathname === '/auth/login') {
      if (!cfg.oidcIssuer || !cfg.oidcClientId) return err(400, 'oidcNotConfigured');
      try {
        const meta = await getDiscovery(cfg.oidcIssuer);
        const nonce = randomToken();
        const { verifier, challenge } = generatePkce();
        const redirectUri = `http://127.0.0.1:${cfg.port}/auth/callback`;
        const state = sessions.beginAuth({ nonce, verifier, challenge, redirectUri });
        const url = buildAuthUrl(meta, { clientId: cfg.oidcClientId, redirectUri, state, nonce, challenge });
        return redirect(res, url);
      } catch (e) {
        return err(502, 'loginFailed');
      }
    }
    if (method === 'GET' && pathname === '/auth/callback') {
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const providerError = url.searchParams.get('error');
      if (providerError) return err(401, 'loginFailed');
      const pending = state && sessions.consumeAuth(state);
      if (!pending || !code) return err(401, 'loginFailed');
      try {
        // redirect_uri 厳格検証
        assertRedirectUri(pending.redirectUri, `http://127.0.0.1:${cfg.port}/auth/callback`);
        const meta = await getDiscovery(cfg.oidcIssuer);
        const tokens = await exchangeCode(meta, { code, verifier: pending.verifier, redirectUri: pending.redirectUri, clientId: cfg.oidcClientId });
        const claims = await verifyIdToken(meta, tokens.id_token, { clientId: cfg.oidcClientId, nonce: pending.nonce });
        const sid = sessions.createSession(claims, { access_token: tokens.access_token, refresh_token: tokens.refresh_token, expires_in: tokens.expires_in });
        bds._push('info', `login ok sub=${claims.sub || 'unknown'}`, 'system');
        return redirect(res, '/', { 'set-cookie': sessions.cookieFor(sid, false) });
      } catch (e) {
        bds._push('error', `login fail: ${e.message}`, 'system');
        return err(401, 'loginFailed');
      }
    }
    if (method === 'POST' && pathname === '/auth/logout') {
      const sid2 = cookies[sessions.cookieName];
      if (sid2) sessions.destroy(sid2);
      // end_session_endpoint があれば IdP ログアウトへ（失敗してもローカルは破棄済み）
      let logoutRedirect = null;
      try {
        if (cfg.oidcIssuer) {
          const meta = await getDiscovery(cfg.oidcIssuer);
          if (meta.end_session_endpoint) {
            const u = new URL(meta.end_session_endpoint);
            u.searchParams.set('client_id', cfg.oidcClientId);
            u.searchParams.set('post_logout_redirect_uri', `http://127.0.0.1:${cfg.port}/`);
            logoutRedirect = u.toString();
          }
        }
      } catch (_) {}
      bds._push('info', 'logout', 'system');
      if (logoutRedirect) return redirect(res, logoutRedirect, { 'set-cookie': sessions.clearCookie() });
      return json(200, { ok: true }, { 'set-cookie': sessions.clearCookie() });
    }

    // --- ここから要認証 ---
    if (!authed) return err(401, 'authRequired');
    if (!checkCsrf(req, [`127.0.0.1:${cfg.port}`, `localhost:${cfg.port}`, `localhost`, `127.0.0.1`])) return err(403, 'forbidden');

    if (method === 'GET' && pathname === '/api/me') {
      return json(200, { ok: true, user: session.claims, expiresAt: session.expiresAt });
    }
    if (method === 'GET' && pathname === '/api/status') return json(200, { ok: true, ...statusPayload() });
    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ type: 'status', data: statusPayload() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    // BDS 操作
    if (pathname === '/api/bds') {
      const dir = cfg.bdsDir;
      if (method === 'GET') {
        return json(200, { ok: true, ...bds.statusInfo(dir), properties: bds.readProperties(dir).props, worldName: worldNameFromDir(dir), remote: statusPayload().remote });
      }
      const body = method === 'POST' ? await readBody(req) : {};
      if (method === 'POST' && body.action === 'start') {
        const r = await bds.start(dir); if (r.ok) startPolling(); return json(r.ok ? 200 : 400, r);
      }
      if (method === 'POST' && body.action === 'stop') {
        const r = await bds.stop(dir); return json(r.ok ? 200 : 400, r);
      }
      if (method === 'POST' && body.action === 'restart') {
        await bds.stop(dir); setTimeout(() => bds.start(dir).then(() => startPolling()), 3000); return json(200, { ok: true });
      }
      if (method === 'POST' && body.action === 'cmd') {
        const cmd = String(body.cmd || '').trim();
        if (cfg.remoteEnabled && cfg.rconHost && remote) {
          try { const out = await remote.command(cmd); bds._push('info', `> ${cmd}`, 'system'); return json(200, { ok: true, output: out }); }
          catch (e) { return err(502, 'rconFailed'); }
        }
        if (!cfg.allowRawCommands && !isSafeCommand(cmd)) return err(403, 'cmdNotAllowed');
        const r = await bds.command(dir, cmd);
        if (r.ok) bds._push('info', `cmd sent: ${cmd}`, 'system');
        return json(r.ok ? 200 : 400, r);
      }
      if (method === 'POST' && body.action === 'list') {
        if (remote) { try { const out = await remote.command('list'); remotePlayers = parsePlayerList(out); broadcastStatus(); return json(200, { ok: true, ...remotePlayers }); } catch { return err(502, 'rconFailed'); } }
        await bds.command(dir, 'list');
        return json(200, { ok: true, players: [...bds.players.keys()], count: bds.players.size });
      }
    }

    // 設定
    if (method === 'GET' && pathname === '/api/settings') return json(200, { ok: true, config: publicConfig(cfg), dataDir });
    if (method === 'POST' && pathname === '/api/settings') {
      const body = await readBody(req);
      const next = applyConfigPatch(cfg, body);
      saveConfig(configFile, next); cfgRef.current = next;
      discoveryCache.clear();
      stopPolling(); startPolling();
      return json(200, { ok: true, config: publicConfig(next) });
    }

    // server.properties
    if (pathname === '/api/properties') {
      const dir = cfg.bdsDir;
      if (method === 'GET') { const r = bds.readProperties(dir); return json(r.ok ? 200 : 404, { ok: r.ok, props: r.props, error: r.error }); }
      if (method === 'POST') { const body = await readBody(req); const r = bds.writeProperties(dir, body.props || {}); return json(r.ok ? 200 : 400, r); }
    }

    // allowlist/ops/permissions JSON
    if (pathname.startsWith('/api/json/')) {
      const name = pathname.slice('/api/json/'.length);
      const dir = cfg.bdsDir;
      if (method === 'GET') { const r = bds.readJson(dir, name); return json(r.ok ? 200 : 404, r); }
      if (method === 'POST') { const body = await readBody(req); const r = bds.writeJson(dir, name, body.data); return json(r.ok ? 200 : 400, r); }
    }

    // backups
    if (pathname === '/api/backups') {
      if (method === 'GET') return json(200, { ok: true, backups: bds.listBackups() });
      const body = await readBody(req);
      if (method === 'POST' && body.action === 'create') {
        const dir = cfg.bdsDir; const r = await bds.backup(dir, body.worldName);
        return json(r.ok ? 200 : 400, r);
      }
      if (method === 'POST' && body.action === 'restore') {
        const r = await bds.restore(cfg.bdsDir, body.name); return json(r.ok ? 200 : 400, r);
      }
      if (method === 'POST' && body.action === 'delete') {
        const name = String(body.name || '');
        if (!/^[\w.\-一-龯ぁ-んァ-ヶー]+\.zip$/.test(name)) return err(400, 'badRequest');
        const fsPath = path.join(bds.backupsDir, name);
        try { fs.unlinkSync(fsPath); return json(200, { ok: true }); } catch { return err(404, 'fileNotFound'); }
      }
    }

    if (method === 'GET' && pathname === '/api/logs') {
      const since = Number(url.searchParams.get('since') || 0);
      return json(200, { ok: true, logs: bds.logsSince(since), remoteNote: cfg.remoteEnabled && cfg.rconHost ? t(lang(), 'dash.chatUnavailableRemote') : null });
    }

    return err(404, 'notFound');
  }

  // ---------- 静的ファイル ----------
  function serveStatic(req, res, pathname) {
    let rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    const file = path.normalize(path.join(UI_DIR, rel));
    if (!file.startsWith(UI_DIR)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (e, data) => {
      if (e) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(data);
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) {
        return await api(req, res, pathname, url);
      }
      return serveStatic(req, res, pathname);
    } catch (e) {
      try { sendJson(res, 500, { ok: false, error: 'server error' }); } catch (_) {}
    }
  });

  async function listen(port = cfgRef.current.port, host = cfgRef.current.host) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
    startPolling();
    return { port: server.address().port, host: server.address().address };
  }

  function close() {
    stopPolling();
    if (remote) remote.close();
    for (const c of sseClients) { try { c.end(); } catch (_) {} }
    sseClients.clear();
    return new Promise(r => server.close(r));
  }

  return { server, listen, close, sessions, bds, getConfig: () => cfgRef.current, setConfig: (c) => { cfgRef.current = c; }, configFile, dataDir, remotePoll };
}
