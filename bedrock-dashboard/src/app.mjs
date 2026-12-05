// Bedrock Dashboard HTTP サーバー。
// UI 静的配信 + JSON API + OIDC エンドポイント。依存は node 組み込み + jose のみ。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover, buildAuthUrl, generatePkce, randomToken, assertRedirectUri, exchangeCode, verifyIdToken } from './oidc.mjs';
import { SessionStore, parseCookies, checkCsrf } from './session.mjs';
import { BdsManager, isSafeCommand, worldNameFromDir } from './bds.mjs';
import { loadConfig, saveConfig, publicConfig, applyConfigPatch, defaultDataDir } from './config.mjs';
import { t } from './i18n.mjs';
import { createSafeStorageTokenStore } from './tokens.mjs';
import { PROVIDERS, PROVIDER_IDS, resolveAuth, buildGithubAuthUrl, exchangeGithubCode, fetchGithubUser, testOAuthReachability } from './providers.mjs';
import { createFileSecretStore, createUnavailableSecretStore, SECRET_KEY_OIDC_CLIENT } from './secrets.mjs';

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
  // Client Secret 用の暗号化ストア。
  // 既定では安全側（利用不可）に倒す。ファイル AES フォールバックは
  // 鍵(tokens.key)と暗号文が同じ dataDir に置かれるため、テスト等で
  // 明示的に allowFileSecretStore を有効にした場合のみ使う。
  // Electron は safeStorage ベースの tokenStore を渡すため実質 OS 暗号化。
  const secretStore = options.secretStore
    || (options.allowFileSecretStore ? createFileSecretStore(tokenStore, dataDir) : createUnavailableSecretStore());
  const providerOverrides = options.providerOverrides || {};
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


  function broadcastStatus() {
    const payload = JSON.stringify({ type: 'status', data: statusPayload() });
    for (const c of sseClients) { try { c.write(`data: ${payload}\n\n`); } catch (_) { sseClients.delete(c); } }
  }

  function statusPayload() {
    const dir = cfgRef.current.bdsDir;
    const local = bds.statusInfo(dir);
    const mode = local.exeExists || local.running ? 'local' : 'none';
    return {
      mode,
      local,
      version: options.appVersion || '0.1.0',
    };
  }

  function lang() { return cfgRef.current.lang || 'ja'; }

  // API/UI へ返す認証情報（シークレット本体は絶対に含めない）
  function authPub() {
    const c = cfgRef.current;
    let a;
    try { a = resolveAuth(c, providerOverrides); } catch { a = { provider: 'custom', kind: 'oidc', clientId: '', issuer: c.oidcIssuer || '', preset: PROVIDERS.custom }; }
    const p = a.preset || PROVIDERS.custom;
    return {
      provider: a.provider,
      providerName: p.name || a.provider,
      kind: a.kind,
      clientId: c.oidcClientId || '',
      issuer: a.kind === 'oidc' ? (a.issuer || '') : '',
      tenant: c.oidcTenant || '',
      issuerEditable: !!p.issuerEditable,
      tenantEditable: !!p.tenant,
      tenantHint: p.tenantHint || '',
      docsUrl: p.docs || '',
      hasSecret: secretStore.available ? secretStore.has(SECRET_KEY_OIDC_CLIENT) : false,
      secretStorageAvailable: secretStore.available,
      callbackUrl: `http://127.0.0.1:${c.port}/auth/callback`,
      configured: !!(c.oidcClientId && (a.kind === 'oauth' || a.issuer)),
    };
  }

  function currentClientSecret() {
    if (!secretStore.available) return null;
    return secretStore.get(SECRET_KEY_OIDC_CLIENT);
  }

  // 認証設定の保存（/api/setup と /api/auth/config で共用）。
  // clientSecret が空文字なら既存値を維持、clearSecret=true で削除。
  function saveAuthConfig(body) {
    const c = cfgRef.current;
    const provider = String(body.provider ?? c.authProvider ?? 'custom');
    if (!PROVIDER_IDS.includes(provider)) return { error: 'badRequest' };
    // シークレット保存は暗号化ストア必須（無ければ安全に失敗）
    if (typeof body.clientSecret === 'string' && body.clientSecret && !secretStore.available) {
      return { error: 'secretUnavailable' };
    }
    if (body.clearSecret && secretStore.available) secretStore.delete(SECRET_KEY_OIDC_CLIENT);
    if (typeof body.clientSecret === 'string' && body.clientSecret && secretStore.available) {
      secretStore.set(SECRET_KEY_OIDC_CLIENT, body.clientSecret);
    }
    // フィールド名は clientId/issuer/tenant。旧クライアント互換で oidcXxx も受け付ける。
    const issuer = 'issuer' in body ? body.issuer : body.oidcIssuer;
    const clientId = 'clientId' in body ? body.clientId : body.oidcClientId;
    const tenant = 'tenant' in body ? body.tenant : body.oidcTenant;
    const patch = { authProvider: provider };
    if (issuer !== undefined) patch.oidcIssuer = String(issuer ?? '');
    if (clientId !== undefined) patch.oidcClientId = String(clientId ?? '');
    if (tenant !== undefined) patch.oidcTenant = String(tenant ?? '');
    const next = applyConfigPatch(c, patch);
    const changed = ['authProvider', 'oidcIssuer', 'oidcClientId', 'oidcTenant']
      .some((k) => next[k] !== c[k]) || !!body.clientSecret || !!body.clearSecret;
    saveConfig(configFile, next); cfgRef.current = next;
    discoveryCache.clear();
    // プロバイダー/資格情報の変更時は既存セッションを破棄（別 IdP のセッションを残さない）
    if (changed) sessions.destroyAll();
    return { ok: true };
  }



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
    if (method === 'GET' && pathname === '/api/config/public') return json(200, { ok: true, config: publicConfig(cfg), auth: authPub() });
    if (method === 'GET' && pathname === '/api/auth/providers') {
      return json(200, { ok: true, providers: PROVIDER_IDS.map((id) => ({ id, name: PROVIDERS[id].name, kind: PROVIDERS[id].kind, docs: PROVIDERS[id].docs || '' })) });
    }
    if (method === 'GET' && pathname === '/api/i18n') return json(200, { ok: true, lang: lang(), strings: null });

    // --- セットアップ（未認証・localhost のみで公開する最小限の認証設定） ---
    if (pathname === '/api/setup') {
      if (!checkCsrf(req, [`127.0.0.1:${cfg.port}`, `localhost:${cfg.port}`])) return err(403, 'forbidden');
      if (method === 'GET') return json(200, { ok: true, config: { oidcIssuer: cfg.oidcIssuer, oidcClientId: cfg.oidcClientId, oidcConfigured: !!(cfg.oidcClientId && (cfg.authProvider === 'github' || cfg.oidcIssuer)), auth: authPub() } });
      if (method === 'POST') {
        // /api/setup は未設定時のブートストラップ専用。設定済み（ログイン可能な状態）の
        // 認証情報変更は必ずログイン済みの /api/auth/config を経由させる。
        // これにより、ローカルの非ブラウザプロセスが issuer を攻撃者サーバーへ
        // 差し替えて client_secret を窃取する経路を塞ぐ。
        if (authPub().configured) return err(401, 'authRequired');
        const body = await readBody(req);
        const r = saveAuthConfig(body);
        if (r.error) return err(r.error === 'secretUnavailable' ? 503 : 400, r.error);
        return json(200, { ok: true, auth: authPub() });
      }
    }

    // --- OIDC / OAuth ---
    // ブラウザ向けエンドポイントの失敗は JSON ではなくログイン画面へリダイレクトし、
    // ユーザーにはローカライズ済みメッセージを表示する。詳細はサーバーログのみに残す。
    const loginErrorRedirect = (res2, key) => redirect(res2, `/?login_error=${encodeURIComponent(key)}`);
    if (method === 'GET' && pathname === '/auth/login') {
      const auth = resolveAuth(cfg, providerOverrides);
      if (!cfg.oidcClientId || (auth.kind === 'oidc' && !auth.issuer)) return loginErrorRedirect(res, 'oidcNotConfigured');
      try {
        const nonce = randomToken();
        const { verifier, challenge } = generatePkce();
        const redirectUri = `http://127.0.0.1:${cfg.port}/auth/callback`;
        const state = sessions.beginAuth({ nonce, verifier, challenge, redirectUri, provider: auth.provider });
        let url;
        if (auth.kind === 'oauth') {
          // GitHub 等の OAuth2 は OIDC Discovery を行わない。
          // ここでの失敗は設定/エンドポイント不正であり Issuer の問題ではない。
          try {
            url = buildGithubAuthUrl(auth, { redirectUri, state, challenge });
          } catch (e) {
            bds._push('error', `login start fail (oauth): ${e.message}`, 'system');
            return loginErrorRedirect(res, 'oauthConfigFailed');
          }
        } else {
          try {
            const meta = await getDiscovery(auth.issuer);
            url = buildAuthUrl(meta, { clientId: auth.clientId, redirectUri, state, nonce, challenge, scope: auth.scopes });
          } catch (e) {
            bds._push('error', `login start fail (discovery): ${e.message}`, 'system');
            return loginErrorRedirect(res, 'discoveryFailed');
          }
        }
        return redirect(res, url);
      } catch (e) {
        bds._push('error', `login start fail: ${e.message}`, 'system');
        return loginErrorRedirect(res, 'loginFailed');
      }
    }
    if (method === 'GET' && pathname === '/auth/callback') {
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const providerError = url.searchParams.get('error');
      if (providerError) return loginErrorRedirect(res, 'providerDenied');
      const pending = state && sessions.consumeAuth(state);
      if (!pending || !code) return loginErrorRedirect(res, 'invalidState');
      let stage = 'validate';
      try {
        assertRedirectUri(pending.redirectUri, `http://127.0.0.1:${cfg.port}/auth/callback`);
        const auth = resolveAuth(cfg, providerOverrides);
        const clientSecret = currentClientSecret();
        let claims, tokens;
        if (auth.kind === 'oauth') {
          stage = 'exchange';
          tokens = await exchangeGithubCode(auth, { code, verifier: pending.verifier, redirectUri: pending.redirectUri, clientSecret });
          stage = 'userinfo';
          claims = await fetchGithubUser(auth, { accessToken: tokens.access_token });
        } else {
          stage = 'discovery';
          const meta = await getDiscovery(auth.issuer);
          stage = 'exchange';
          tokens = await exchangeCode(meta, { code, verifier: pending.verifier, redirectUri: pending.redirectUri, clientId: auth.clientId, clientSecret });
          stage = 'verify';
          claims = await verifyIdToken(meta, tokens.id_token, { clientId: auth.clientId, nonce: pending.nonce });
        }
        stage = 'session';
        const sid = sessions.createSession(claims, { access_token: tokens.access_token, refresh_token: tokens.refresh_token, expires_in: tokens.expires_in });
        bds._push('info', `login ok sub=${claims.sub || 'unknown'}`, 'system');
        return redirect(res, '/', { 'set-cookie': sessions.cookieFor(sid, false) });
      } catch (e) {
        // e.message は HTTP ステータスや検証エラーのみ（Secret/トークンは含まない）
        bds._push('error', `login fail stage=${stage}: ${e.message}`, 'system');
        const key = stage === 'exchange' ? 'tokenExchangeFailed'
          : stage === 'verify' ? 'tokenVerifyFailed'
          : stage === 'userinfo' ? 'userInfoFailed'
          : stage === 'discovery' ? 'discoveryFailed'
          : 'loginFailed';
        return loginErrorRedirect(res, key);
      }
    }
    if (method === 'POST' && pathname === '/auth/logout') {
      const sid2 = cookies[sessions.cookieName];
      if (sid2) sessions.destroy(sid2);
      let logoutRedirect = null;
      try {
        const auth = resolveAuth(cfg, providerOverrides);
        if (auth.kind === 'oidc' && auth.issuer) {
          const meta = await getDiscovery(auth.issuer);
          if (meta.end_session_endpoint) {
            const u = new URL(meta.end_session_endpoint);
            u.searchParams.set('client_id', auth.clientId);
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

    // BDS 操作（ローカル管理のみ。標準 BDS は RCON 非対応のためリモート機能なし）
    if (pathname === '/api/bds') {
      const dir = cfg.bdsDir;
      if (method === 'GET') {
        return json(200, { ok: true, ...bds.statusInfo(dir), properties: bds.readProperties(dir).props, worldName: worldNameFromDir(dir) });
      }
      const body = method === 'POST' ? await readBody(req) : {};
      if (method === 'POST' && body.action === 'start') {
        const r = await bds.start(dir); return json(r.ok ? 200 : 400, r);
      }
      if (method === 'POST' && body.action === 'stop') {
        const r = await bds.stop(dir); return json(r.ok ? 200 : 400, r);
      }
      if (method === 'POST' && body.action === 'restart') {
        await bds.stop(dir); setTimeout(() => bds.start(dir), 3000); return json(200, { ok: true });
      }
      if (method === 'POST' && body.action === 'cmd') {
        const cmd = String(body.cmd || '').trim();
        if (!cfg.allowRawCommands && !isSafeCommand(cmd)) return err(403, 'cmdNotAllowed');
        const r = await bds.command(dir, cmd);
        if (r.ok) bds._push('info', `cmd sent: ${cmd}`, 'system');
        return json(r.ok ? 200 : 400, r);
      }
      if (method === 'POST' && body.action === 'list') {
        await bds.command(dir, 'list');
        return json(200, { ok: true, players: [...bds.players.keys()], count: bds.players.size });
      }
    }

    // 認証設定（シークレット本体は返さない・保存後に再表示しない）
    if (method === 'GET' && pathname === '/api/auth/config') {
      return json(200, { ok: true, auth: authPub(), providers: PROVIDER_IDS.map((id) => ({ id, name: PROVIDERS[id].name, kind: PROVIDERS[id].kind, docs: PROVIDERS[id].docs || '' })) });
    }
    if (method === 'POST' && pathname === '/api/auth/config') {
      const body = await readBody(req);
      const r = saveAuthConfig(body);
      if (r.error) return err(r.error === 'secretUnavailable' ? 503 : 400, r.error);
      return json(200, { ok: true, auth: authPub() });
    }
    if (method === 'DELETE' && pathname === '/api/auth/config') {
      if (secretStore.available) secretStore.delete(SECRET_KEY_OIDC_CLIENT);
      const next = applyConfigPatch(cfg, { authProvider: 'custom', oidcIssuer: '', oidcClientId: '', oidcTenant: '' });
      saveConfig(configFile, next); cfgRef.current = next;
      discoveryCache.clear();
      sessions.destroyAll();
      bds._push('info', 'auth config deleted', 'system');
      return json(200, { ok: true, auth: authPub() });
    }
    if (method === 'POST' && pathname === '/api/auth/test') {
      try {
        const auth = resolveAuth(cfg, providerOverrides);
        if (!cfg.oidcClientId || (auth.kind === 'oidc' && !auth.issuer)) return err(400, 'oidcNotConfigured');
        if (auth.kind === 'oidc') {
          const meta = await getDiscovery(auth.issuer);
          return json(200, { ok: true, provider: auth.provider, issuer: meta.issuer });
        }
        const r = await testOAuthReachability(auth);
        return json(200, { ok: true, provider: auth.provider, status: r.status });
      } catch (e) {
        return json(200, { ok: false, error: 'connection failed' });
      }
    }

    // 設定
    if (method === 'GET' && pathname === '/api/settings') return json(200, { ok: true, config: publicConfig(cfg), auth: authPub(), dataDir });
    if (method === 'POST' && pathname === '/api/settings') {
      const body = await readBody(req);
      const next = applyConfigPatch(cfg, body);
      saveConfig(configFile, next); cfgRef.current = next;
      discoveryCache.clear();
      return json(200, { ok: true, config: publicConfig(next), auth: authPub() });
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
      return json(200, { ok: true, logs: bds.logsSince(since) });
    }

    return err(404, 'notFound');
  }

  // ---------- 静的ファイル ----------
  function serveStatic(req, res, pathname) {
    let rel;
    try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); }
    catch { res.writeHead(400); return res.end('bad request'); }
    const file = path.resolve(UI_DIR, rel);
    if (file !== UI_DIR && !file.startsWith(UI_DIR + path.sep)) { res.writeHead(403); return res.end(); }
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
    return { port: server.address().port, host: server.address().address };
  }

  async function close() {
    for (const c of sseClients) { try { c.end(); } catch (_) {} }
    sseClients.clear();
    try { await bds.shutdown(); } catch (_) {}
    // keep-alive 接続が残っていても確実に終了できるよう全接続を切断する
    try { server.closeAllConnections?.(); } catch (_) {}
    return new Promise(r => server.close(r));
  }

  return { server, listen, close, sessions, bds, getConfig: () => cfgRef.current, setConfig: (c) => { cfgRef.current = c; }, configFile, dataDir, };
}
