import { getCloudSession, ensureFreshAccessToken } from './cloudAuth.js';

// ---- クラウド設定同期クライアント（PoC） ----
// BlockWhiz 公式クラウドの /sync/settings エンドポイントとやり取りする。
// 認証は cloudAuth.ts のセッション（Access Token）を再利用する。
//
// セキュリティ方針:
// - 同期対象は SYNCABLE_KEYS のホワイトリストのみ。API キー・パスワード・
//   トークン・ファイルパス等の秘密/端末固有情報は絶対に送信しない。
// - トークンは Authorization ヘッダのみ。ログ・戻り値に含めない。
// - 競合はサーバー側の revision（楽観的ロック）で検出する。
//   409 応答時は conflict=true とサーバー側の最新状態を返し、
//   呼び出し側がマージ方針を決める（本 PoC では上書きしない）。

// クラウドへ同期してよい設定キー（秘密情報・端末固有は含めない）
export const SYNCABLE_KEYS = [
  'mcPort', 'mcVersion', 'username', 'webPort',
  'provider', 'model',
  'botAllowCommands', 'botAllowDangerousCommands', 'botAllowFileOps', 'botAllowAutoguard',
  'animationsEnabled', 'reducedMotion',
] as const;

export type SyncableKey = typeof SYNCABLE_KEYS[number];
export type SyncSettings = Partial<Record<SyncableKey, unknown>>;

export interface SyncDoc {
  revision: number;
  updatedAt: number;
  deviceId: string | null;
  settings: SyncSettings;
}

export interface SyncResult {
  ok: boolean;
  offline?: boolean;      // ネットワーク/サーバー未到達 → ローカル設定で継続
  conflict?: boolean;     // revision 不一致 → サーバー側の最新を同梱
  doc?: SyncDoc | null;   // サーバー側の最新ドキュメント
  error?: string;
}

const REQUEST_TIMEOUT_MS = 15000;

// 設定オブジェクトから同期対象キーのみを抽出する
export function pickSyncable(settings: Record<string, unknown> | null | undefined): SyncSettings {
  const out: SyncSettings = {};
  if (!settings) return out;
  for (const k of SYNCABLE_KEYS) {
    if (settings[k] !== undefined) out[k] = settings[k];
  }
  return out;
}

// リモートの同期設定をローカル設定へマージする（ホワイトリスト内のみ上書き）
export function mergeRemoteSettings<T extends Record<string, unknown>>(
  local: T, remote: SyncSettings | null | undefined,
): T {
  if (!remote) return local;
  const next = { ...local };
  for (const k of SYNCABLE_KEYS) {
    if (remote[k] !== undefined) (next as Record<string, unknown>)[k] = remote[k];
  }
  return next;
}

interface SyncTransport {
  (method: 'GET' | 'PUT', path: string, body: unknown, accessToken?: string): Promise<{ status: number; data: any }>;
}

// テスト用に transport を差し替え可能にする（既定は cloudAuth の認証先へ fetch）
async function defaultTransport(method: 'GET' | 'PUT', path: string, body: unknown, accessToken?: string) {
  // cloudAuth.ts と同じベース URL 解決を使うため、ここでは相対パスを
  // CRAFTMATE_AUTH_URL / auth-server.json から解決する。
  const { cloudAuthBaseUrl } = await import('./cloudAuth.js');
  const base = cloudAuthBaseUrl();
  if (!base) throw new Error('cloud auth is not configured');
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let data: any = null;
  try { data = await res.json(); } catch { /* non-json */ }
  return { status: res.status, data };
}

export interface CloudSyncClientOptions {
  deviceId?: string;
  transport?: SyncTransport;
  getAccessToken?: () => Promise<string | null>;
}

export function createCloudSyncClient(opts: CloudSyncClientOptions = {}) {
  const deviceId = opts.deviceId || `dev-${Math.random().toString(36).slice(2, 10)}`;
  const transport = opts.transport || defaultTransport;

  async function accessToken(): Promise<string | null> {
    if (opts.getAccessToken) return opts.getAccessToken();
    const ok = await ensureFreshAccessToken().catch(() => false);
    if (!ok) return null;
    return getCloudSession()?.accessToken || null;
  }

  // GET /sync/settings → { revision, settings, ... } or null
  async function pull(): Promise<SyncResult> {
    try {
      const token = await accessToken();
      if (!token) return { ok: false, error: 'not logged in' };
      const { status, data } = await transport('GET', '/sync/settings', undefined, token);
      if (status === 404) return { ok: true, doc: null }; // 未作成
      if (status !== 200) return { ok: false, error: data?.error || `HTTP ${status}` };
      return { ok: true, doc: data as SyncDoc };
    } catch (e) {
      // オフライン: ローカル設定で動作継続を呼び出し側へ通知
      return { ok: false, offline: true, error: (e as Error).message };
    }
  }

  // PUT /sync/settings { baseRevision, settings, deviceId }
  // baseRevision がサーバーと一致すれば更新、違えば 409 conflict。
  async function push(settings: Record<string, unknown>, baseRevision: number | null): Promise<SyncResult> {
    try {
      const token = await accessToken();
      if (!token) return { ok: false, error: 'not logged in' };
      const payload = pickSyncable(settings);
      const { status, data } = await transport('PUT', '/sync/settings', {
        baseRevision, settings: payload, deviceId,
      }, token);
      if (status === 200) return { ok: true, doc: data as SyncDoc };
      if (status === 409) return { ok: false, conflict: true, doc: data?.doc || null };
      return { ok: false, error: data?.error || `HTTP ${status}` };
    } catch (e) {
      return { ok: false, offline: true, error: (e as Error).message };
    }
  }

  return { deviceId, pull, push };
}
