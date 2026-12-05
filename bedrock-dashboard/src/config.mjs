// 設定の読み書き。dataDir/config.json (mode 0600)。
// 秘密情報（RCONパスワード等）は平文で保存するが、ファイル権限を絞る。
// OIDC は公開クライアント（client_secret なし）前提。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export function defaultDataDir() {
  return process.env.BEDROCK_DASHBOARD_DATA_DIR
    || path.join(os.homedir(), '.bedrock-dashboard');
}

export const DEFAULT_CONFIG = {
  // HTTP
  host: '127.0.0.1',
  port: 3217,
  // OIDC (generic discovery provider)
  oidcIssuer: '',
  oidcClientId: '',
  // BDS local mode
  bdsDir: path.join(os.homedir(), 'bedrock-server'),
  // Remote monitoring via RCON (optional; password never returned by API)
  remoteEnabled: false,
  rconHost: '',
  rconPort: 19132,
  rconPassword: '',
  // Commands
  allowRawCommands: false,
  pollRemoteMs: 5000,
  lang: 'ja',
};

export function loadConfig(dataDir) {
  const file = path.join(dataDir, 'config.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* first run */ }
  const cfg = { ...DEFAULT_CONFIG, ...saved };
  // 型の矯正
  cfg.port = Number(cfg.port) || DEFAULT_CONFIG.port;
  cfg.rconPort = Number(cfg.rconPort) || DEFAULT_CONFIG.rconPort;
  cfg.pollRemoteMs = Number(cfg.pollRemoteMs) || DEFAULT_CONFIG.pollRemoteMs;
  return { cfg, file };
}

export function saveConfig(file, cfg) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch (_) { /* Windows */ }
}

// API へ返してよい設定（秘密情報を除く）
export function publicConfig(cfg) {
  return {
    host: cfg.host, port: cfg.port,
    oidcIssuer: cfg.oidcIssuer, oidcClientId: cfg.oidcClientId,
    oidcConfigured: !!(cfg.oidcIssuer && cfg.oidcClientId),
    bdsDir: cfg.bdsDir,
    remoteEnabled: !!cfg.remoteEnabled,
    rconHost: cfg.rconHost, rconPort: cfg.rconPort,
    rconPasswordSet: !!cfg.rconPassword,
    allowRawCommands: !!cfg.allowRawCommands,
    pollRemoteMs: cfg.pollRemoteMs,
    lang: cfg.lang,
  };
}

// 設定更新。許可キーのみ。rconPassword は空文字で「変更なし」。
export function applyConfigPatch(cfg, patch) {
  const allowed = ['host', 'port', 'oidcIssuer', 'oidcClientId', 'bdsDir',
    'remoteEnabled', 'rconHost', 'rconPort', 'rconPassword',
    'allowRawCommands', 'pollRemoteMs', 'lang'];
  const next = { ...cfg };
  for (const k of allowed) {
    if (!(k in (patch || {}))) continue;
    const v = patch[k];
    if (k === 'rconPassword' && (v === '' || v === undefined)) continue; // 空=変更なし
    if (k === 'port' || k === 'rconPort' || k === 'pollRemoteMs') {
      next[k] = Math.max(1, Math.floor(Number(v) || 0));
    } else if (typeof DEFAULT_CONFIG[k] === 'boolean') {
      next[k] = !!v;
    } else {
      next[k] = String(v ?? '');
    }
  }
  if (!['ja', 'en'].includes(next.lang)) next.lang = 'ja';
  return next;
}
