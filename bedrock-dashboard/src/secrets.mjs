// OIDC Client Secret 等の秘密情報保管。
// tokenStore（Electron safeStorage / AES-256-GCM フォールバック）で暗号化し、
// dataDir/secrets.enc.json (mode 0600) に保存する。平文はディスクに書かない。
// tokenStore が無い場合（Electron で OS 暗号化が使えない等）は available=false
// となり、set/delete は例外を投げて安全に失敗する。値はログ・API に出さない。
import fs from 'node:fs';
import path from 'node:path';

export const SECRET_KEY_OIDC_CLIENT = 'oidcClientSecret';

export function createFileSecretStore(tokenStore, dir) {
  const file = path.join(dir, 'secrets.enc.json');
  let cache = null;
  const load = () => {
    if (cache) return cache;
    try { cache = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { cache = {}; }
    return cache;
  };
  const persist = () => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cache), { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (_) { /* Windows */ }
  };
  return {
    file,
    get available() { return !!tokenStore; },
    has(key) {
      const enc = load()[key];
      // 暗号文が存在するだけでなく、実際に復号できることを確認する。
      // 鍵欠損・破損時に hasSecret=true でログイン不可になる不整合を防ぐ。
      if (!enc || !tokenStore) return false;
      try { tokenStore.decrypt(enc); return true; } catch { return false; }
    },
    get(key) {
      const enc = load()[key];
      if (!enc || !tokenStore) return null;
      try { return tokenStore.decrypt(enc); } catch { return null; }
    },
    set(key, value) {
      if (!tokenStore) throw new Error('secret storage unavailable');
      load()[key] = tokenStore.encrypt(String(value));
      persist();
    },
    delete(key) {
      if (!(key in load())) return;
      delete load()[key];
      persist();
    },
  };
}

// 暗号化ストレージが利用できない環境用。全操作が安全に失敗する。
export function createUnavailableSecretStore() {
  return {
    file: null,
    get available() { return false; },
    has: () => false,
    get: () => null,
    set: () => { throw new Error('secret storage unavailable'); },
    delete: () => {},
  };
}
