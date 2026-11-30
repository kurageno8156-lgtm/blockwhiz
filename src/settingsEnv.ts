import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';

// ユーザーデータディレクトリ。db.ts と同一ロジックで
// %LOCALAPPDATA%\CraftMate（未設定時は ~/AppData/Local/CraftMate）を返す。
export function craftMateDataDir(): string {
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CraftMate');
}

// 旧来の .env 保存先。config.ts / webServer.ts / 本モジュールはいずれも
// ソース上は src/ 直下・ビルド後は dist/ 直下に置かれるため、
// モジュール自身の1つ上のディレクトリの .env が payload/.env（開発時は
// リポジトリルートの .env）を指す。
export function legacyEnvFilePath(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(moduleDir, '../.env');
}

// Portable 版と AppImage 版では payload が一時展開ディレクトリまたは
// 読み取り専用の squashfs 内に置かれるため、payload/.env は永続化
// できない。これらの配布形式でのみ永続領域へ切り替える。
// NSIS インストール版・deb/tar.gz・開発モードは従来通り payload/.env。
export function usesPersistentEnvLocation(): boolean {
  return !!(process.env.PORTABLE_EXECUTABLE_DIR || process.env.APPIMAGE);
}

export function persistentEnvFilePath(): string {
  return path.join(craftMateDataDir(), '.env');
}

export function resolveEnvFilePath(): string {
  return usesPersistentEnvLocation() ? persistentEnvFilePath() : legacyEnvFilePath();
}

// 旧 payload/.env が存在し、新しい保存先がまだ無い場合のみコピーする。
// - 新しい保存先が既に存在する場合は絶対に上書きしない
// - 移行元は削除しない
// - ファイル内容はログに出力しない
// 失敗時は何もしない（新パスが空のまま起動し、次回起動時に再試行される）。
export function migrateLegacyEnvFile(
  newPath: string = resolveEnvFilePath(),
  legacyPath: string = legacyEnvFilePath(),
): void {
  if (newPath === legacyPath) return;
  // 同一ディレクトリ内の一時ファイルへコピーしてから rename で置き換える。
  // コピー途中でプロセスが終了しても newPath には不完全なファイルが
  // 作られず（rename はアトミック）、次回起動時に移行が再試行される。
  // `.migrating-` 接尾辞の残骸は existsSync(newPath) の判定に影響しない。
  const tmpPath = `${newPath}.migrating-${process.pid}`;
  try {
    if (fs.existsSync(newPath) || !fs.existsSync(legacyPath)) return;
    fs.mkdirSync(path.dirname(newPath), { recursive: true });
    fs.copyFileSync(legacyPath, tmpPath);
    try { fs.chmodSync(tmpPath, 0o600); } catch { /* Windows では実質 no-op */ }
    fs.renameSync(tmpPath, newPath);
  } catch {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    // 移行失敗は起動を妨げない
  }
}

// .env の実パスを返し、必要なら旧ファイルの移行を行う。
// config.ts（dotenv 読み込み）と webServer.ts（設定の読み書き）の
// 両方がこの関数を使うことで、読み込み先と書き込み先が常に一致する。
export function ensureEnvFilePath(): string {
  const p = resolveEnvFilePath();
  migrateLegacyEnvFile(p);
  return p;
}
