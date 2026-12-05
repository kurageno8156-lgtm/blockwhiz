// 設定の読み書き。dataDir/config.json (mode 0600)。
// 設定ファイルは mode 0600。
// OIDC は公開クライアント（client_secret なし）前提。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { effectiveIssuer } from './providers.mjs';

export function defaultDataDir() {
  return process.env.BEDROCK_DASHBOARD_DATA_DIR
    || path.join(os.homedir(), '.bedrock-dashboard');
}

export const DEFAULT_CONFIG = {
  // HTTP
  host: '127.0.0.1',
  port: 3217,
  // OIDC (generic discovery provider)
  authProvider: 'custom',   // custom | google | microsoft | github
  oidcIssuer: '',
  oidcClientId: '',
  oidcTenant: '',           // Microsoft Entra ID のテナント（common/organizations/consumers/ID）
  // BDS local mode
  bdsDir: path.join(os.homedir(), 'bedrock-server'),
  // Commands
  allowRawCommands: false,
  lang: 'ja',
  // UI 外観（テーマ・モーション・角丸・文字サイズ）
  uiTheme: 'soft',        // soft | light | dark
  uiMotion: true,         // アニメーション ON/OFF
  uiMotionLevel: 'normal',// low | normal | high
  uiRadius: 'standard',   // standard | large | max
  uiFontSize: 'normal',   // small | normal | large
};

export function loadConfig(dataDir) {
  const file = path.join(dataDir, 'config.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* first run */ }
  const cfg = { ...DEFAULT_CONFIG, ...saved };
  // 型の矯正
  cfg.port = Number(cfg.port) || DEFAULT_CONFIG.port;
  // 列挙値の矯正（手編集された config.json 対策）
  for (const [k, allowed] of Object.entries({
    uiTheme: ['soft', 'light', 'dark'], uiMotionLevel: ['low', 'normal', 'high'],
    uiRadius: ['standard', 'large', 'max'], uiFontSize: ['small', 'normal', 'large'],
    authProvider: ['custom', 'google', 'microsoft', 'github'],
  })) {
    if (!allowed.includes(cfg[k])) cfg[k] = DEFAULT_CONFIG[k];
  }
  cfg.uiMotion = !!cfg.uiMotion;
  if (!/^[A-Za-z0-9.\-]{0,128}$/.test(cfg.oidcTenant || '')) cfg.oidcTenant = '';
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
    authProvider: cfg.authProvider || 'custom',
    oidcIssuer: effectiveIssuer(cfg) || cfg.oidcIssuer,
    oidcClientId: cfg.oidcClientId,
    oidcTenant: cfg.oidcTenant || '',
    oidcConfigured: !!(cfg.oidcClientId && (cfg.authProvider === 'github' || effectiveIssuer(cfg))),
    bdsDir: cfg.bdsDir,
    allowRawCommands: !!cfg.allowRawCommands,
    lang: cfg.lang,
    uiTheme: cfg.uiTheme, uiMotion: !!cfg.uiMotion,
    uiMotionLevel: cfg.uiMotionLevel, uiRadius: cfg.uiRadius, uiFontSize: cfg.uiFontSize,
  };
}

// 設定更新。許可キーのみ。rconPassword は空文字で「変更なし」。
export function applyConfigPatch(cfg, patch) {
  const allowed = ['host','port','authProvider','oidcIssuer','oidcClientId','oidcTenant','bdsDir','allowRawCommands','lang',
    'uiTheme','uiMotion','uiMotionLevel','uiRadius','uiFontSize'];
  const ENUMS = {
    uiTheme: ['soft', 'light', 'dark'],
    uiMotionLevel: ['low', 'normal', 'high'],
    uiRadius: ['standard', 'large', 'max'],
    uiFontSize: ['small', 'normal', 'large'],
    authProvider: ['custom', 'google', 'microsoft', 'github'],
  };
  const next = { ...cfg };
  for (const k of allowed) {
    if (!(k in (patch || {}))) continue;
    const v = patch[k];
    if (k === 'port') {
      next[k] = Math.max(1, Math.floor(Number(v) || 0));
    } else if (typeof DEFAULT_CONFIG[k] === 'boolean') {
      next[k] = !!v;
    } else if (ENUMS[k]) {
      // 列挙値以外は拒否（既存値を維持）
      if (ENUMS[k].includes(v)) next[k] = v;
    } else if (k === 'oidcTenant') {
      // Entra テナント: 英数・ドット・ハイフンのみ（URL/パス混入を防ぐ）
      if (/^[A-Za-z0-9][A-Za-z0-9.\-]{0,127}$/.test(String(v))) next[k] = String(v);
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
