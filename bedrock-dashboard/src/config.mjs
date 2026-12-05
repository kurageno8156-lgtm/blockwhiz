// 設定の読み書き。dataDir/config.json (mode 0600)。
// 設定ファイルは mode 0600。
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
  // Commands
  allowRawCommands: false,
  lang: 'ja',
};

export function loadConfig(dataDir) {
  const file = path.join(dataDir, 'config.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* first run */ }
  const cfg = { ...DEFAULT_CONFIG, ...saved };
  // 型の矯正
  cfg.port = Number(cfg.port) || DEFAULT_CONFIG.port;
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
    allowRawCommands: !!cfg.allowRawCommands,
    lang: cfg.lang,
  };
}

// 設定更新。許可キーのみ。rconPassword は空文字で「変更なし」。
export function applyConfigPatch(cfg, patch) {
  const allowed = ['host','port','oidcIssuer','oidcClientId','bdsDir','allowRawCommands','lang'];
  const next = { ...cfg };
  for (const k of allowed) {
    if (!(k in (patch || {}))) continue;
    const v = patch[k];
    if (k === 'port') {
      next[k] = Math.max(1, Math.floor(Number(v) || 0));
    } else if (typeof DEFAULT_CONFIG[k] === 'boolean') {
      next[k] = !!v;
    } else if (k === 'host') {
      // LAN 公開を防ぐためループバックのみ許可
      next[k] = ['127.0.0.1', 'localhost', '::1'].includes(String(v)) ? String(v) : '127.0.0.1';
    } else {
      next[k] = String(v ?? '');
    }
  }
  if (!['ja', 'en'].includes(next.lang)) next.lang = 'ja';
  return next;
}
