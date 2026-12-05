// トークン保管。Electron では safeStorage で暗号化、素の Node では 0600 ファイル。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Electron safeStorage をラップした実装を注入できるよう抽象化。
// encrypt(str)->str, decrypt(str)->str
export function createSafeStorageTokenStore(safeStorage, dir) {
  const keyFile = path.join(dir, 'tokens.key');
  let key;
  try { key = Buffer.from(fs.readFileSync(keyFile, 'utf8'), 'hex'); } catch {
    key = crypto.randomBytes(32);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(keyFile, key.toString('hex'), { mode: 0o600 });
  }
  return {
    encrypt(str) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, enc]).toString('base64');
    },
    decrypt(b64) {
      const buf = Buffer.from(b64, 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

// Electron safeStorage が利用可能な場合の実装（DPAPI/Keychain 経由）
export function createElectronTokenStore(safeStorage) {
  return {
    encrypt: (str) => safeStorage.encryptString(str).toString('base64'),
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  };
}
