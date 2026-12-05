// トークン保管。Electron では safeStorage で暗号化、素の Node では 0600 ファイル。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const KEY_HEX_RE = /^[0-9a-fA-F]{64}$/;

// 鍵をアトミックに書き込む: tmp に書いて fsync → rename → chmod → dir fsync( best-effort )。
// クラッシュ・途中終了で既存の鍵ファイルを破損させない。
function writeKeyFile(keyFile, key) {
  const dir = path.dirname(keyFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${keyFile}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeSync(fd, key.toString('hex'));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, keyFile);
  try { fs.chmodSync(keyFile, 0o600); } catch (_) { /* Windows */ }
  // ディレクトリエントリの永続化（ファイルシステムが許す場合のみ）
  try {
    const dfd = fs.openSync(dir, 'r');
    try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
  } catch (_) { /* Windows/一部FSでは不可 */ }
}

// ファイルベース AES-256-GCM トークンストア。
// 注意: 鍵(tokens.key)と暗号文は同じ dir に置かれるため、これはローカル難読化
// レベルの保護に留まる。Client Secret には使用しない（secrets.mjs 参照）。
// 鍵は初回の encrypt/decrypt 時に遅延生成される（未使用時に鍵ファイルを作らない）。
export function createSafeStorageTokenStore(safeStorage, dir) {
  const keyFile = path.join(dir, 'tokens.key');
  let key; // undefined=未読込
  const getKey = () => {
    if (key) return key;
    let hex = null;
    let existed = true;
    try { hex = fs.readFileSync(keyFile, 'utf8').trim(); }
    catch (e) {
      if (e && e.code === 'ENOENT') existed = false;
      else throw e; // 権限等の読み取り失敗は上書きせず安全に失敗
    }
    if (existed) {
      // 破損した鍵を新規生成で上書きしない（既存暗号文を更に失わないよう fail-safe）
      if (!KEY_HEX_RE.test(hex || '')) throw new Error('tokens.key is corrupt');
      key = Buffer.from(hex, 'hex');
    } else {
      key = crypto.randomBytes(32);
      writeKeyFile(keyFile, key);
    }
    return key;
  };
  return {
    keyFile,
    encrypt(str) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
      const enc = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, enc]).toString('base64');
    },
    decrypt(b64) {
      const buf = Buffer.from(b64, 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

// Electron safeStorage が利用可能な場合の実装（DPAPI/Keychain/libsecret 経由）
export function createElectronTokenStore(safeStorage) {
  return {
    encrypt: (str) => safeStorage.encryptString(str).toString('base64'),
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  };
}
