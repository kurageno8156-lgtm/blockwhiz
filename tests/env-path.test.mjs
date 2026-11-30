// .env 永続化パス解決・移行ロジックのテスト。
// 実行: node tests/env-path.test.mjs
//   Portable/AppImage では %LOCALAPPDATA%\CraftMate\.env（db.ts と同じ
//   データ領域）を使い、旧 payload/.env は初回起動時にコピー移行する。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mod = await import(pathToFileURL(path.join(root, 'src', 'settingsEnv.ts')).href);
const {
  craftMateDataDir, legacyEnvFilePath, usesPersistentEnvLocation,
  persistentEnvFilePath, resolveEnvFilePath, migrateLegacyEnvFile, ensureEnvFilePath,
} = mod;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message}`); }
}

const ENV_KEYS = ['PORTABLE_EXECUTABLE_DIR', 'APPIMAGE', 'LOCALAPPDATA', 'CRAFTMATE_DESKTOP'];
const savedEnv = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
function setEnv(vars) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, vars);
}
function restoreEnv() { setEnv(savedEnv); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-envpath-'));
const localAppData = path.join(tmp, 'LocalAppData');

// --- パス解決 ---

test('Portable版: PORTABLE_EXECUTABLE_DIR があれば永続領域の .env を返す', () => {
  setEnv({ PORTABLE_EXECUTABLE_DIR: 'D:\\Apps\\BlockWhiz', LOCALAPPDATA: localAppData });
  const p = resolveEnvFilePath();
  assert.equal(p, path.join(localAppData, 'CraftMate', '.env'));
  assert.notEqual(p, legacyEnvFilePath());
});

test('AppImage版: APPIMAGE があれば永続領域の .env を返す', () => {
  setEnv({ APPIMAGE: '/home/user/Applications/BlockWhiz.AppImage', LOCALAPPDATA: localAppData });
  assert.equal(resolveEnvFilePath(), path.join(localAppData, 'CraftMate', '.env'));
});

test('NSIS版（PORTABLE/APPIMAGEなし）: 旧 payload/.env を維持', () => {
  setEnv({ CRAFTMATE_DESKTOP: '1', LOCALAPPDATA: localAppData });
  assert.equal(resolveEnvFilePath(), legacyEnvFilePath());
  assert.equal(usesPersistentEnvLocation(), false);
});

test('Linux deb/tar.gz版（APPIMAGEなし）: 旧 payload/.env を維持', () => {
  // Linux でも APPIMAGE が無ければ永続リダイレクトしない
  setEnv({ CRAFTMATE_DESKTOP: '1', LOCALAPPDATA: localAppData });
  assert.equal(resolveEnvFilePath(), legacyEnvFilePath());
  assert.equal(usesPersistentEnvLocation(), false);
});

test('開発モード（環境変数なし）: リポジトリルートの .env を返す', () => {
  setEnv({ LOCALAPPDATA: localAppData });
  const p = resolveEnvFilePath();
  assert.equal(p, legacyEnvFilePath());
  // src/settingsEnv.ts → ../.env = リポジトリルート/.env
  assert.equal(p, path.join(root, '.env'));
});

test('craftMateDataDir は db.ts と同じ規則（LOCALAPPDATA優先）', () => {
  setEnv({ LOCALAPPDATA: localAppData });
  assert.equal(craftMateDataDir(), path.join(localAppData, 'CraftMate'));
  delete process.env.LOCALAPPDATA;
  assert.ok(craftMateDataDir().endsWith(path.join('AppData', 'Local', 'CraftMate')));
});

// --- 移行 ---

function freshDirs() {
  const d = fs.mkdtempSync(path.join(tmp, 'case-'));
  return { legacy: path.join(d, 'payload', '.env'), dest: path.join(d, 'data', '.env') };
}

test('移行: 旧.envあり・新.envなし → コピーされ旧ファイルは残る', () => {
  const { legacy, dest } = freshDirs();
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, 'GEMINI_API_KEY=secret123\n');
  migrateLegacyEnvFile(dest, legacy);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'GEMINI_API_KEY=secret123\n');
  assert.ok(fs.existsSync(legacy), '移行元は削除しない');
});

test('移行: 新.envが既に存在 → 上書きしない', () => {
  const { legacy, dest } = freshDirs();
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(legacy, 'OLD=1\n');
  fs.writeFileSync(dest, 'NEW=2\n');
  migrateLegacyEnvFile(dest, legacy);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'NEW=2\n');
});

test('移行: 旧.envなし → 新ファイルを作らない', () => {
  const { legacy, dest } = freshDirs();
  migrateLegacyEnvFile(dest, legacy);
  assert.ok(!fs.existsSync(dest));
});

test('移行: newPath===legacyPath → no-op', () => {
  const { legacy } = freshDirs();
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, 'X=1\n');
  migrateLegacyEnvFile(legacy, legacy);
  assert.equal(fs.readFileSync(legacy, 'utf8'), 'X=1\n');
});

test('移行: 2回目の呼び出しは no-op（冪等）', () => {
  const { legacy, dest } = freshDirs();
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, 'A=1\n');
  migrateLegacyEnvFile(dest, legacy);
  fs.writeFileSync(dest, 'CHANGED=9\n'); // ユーザーが設定を変更
  migrateLegacyEnvFile(dest, legacy);    // 再起動想定
  assert.equal(fs.readFileSync(dest, 'utf8'), 'CHANGED=9\n');
});

test('移行: 中断残骸（.migrating-*）があっても移行は実行される', () => {
  const { legacy, dest } = freshDirs();
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(legacy, 'K=V\n');
  // 前回プロセスがコピー途中で死んだ残骸を模擬
  fs.writeFileSync(`${dest}.migrating-99999`, 'PARTIAL');
  migrateLegacyEnvFile(dest, legacy);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'K=V\n');
});

test('移行: 移行先の権限は 0600（POSIXのみ）', () => {
  if (process.platform === 'win32') return; // Windows は chmod 実質 no-op
  const { legacy, dest } = freshDirs();
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, 'S=1\n');
  migrateLegacyEnvFile(dest, legacy);
  const mode = fs.statSync(dest).mode & 0o777;
  assert.equal(mode, 0o600);
});

// --- 永続化（再起動想定） ---

test('永続化: Portable環境で設定を書いて再解決しても同じ内容が読める', () => {
  const dataDir = path.join(tmp, 'persist-localappdata');
  setEnv({ PORTABLE_EXECUTABLE_DIR: 'D:\\Apps\\BlockWhiz', LOCALAPPDATA: dataDir });
  const p = resolveEnvFilePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'WEB_PORT=3100\n');
  // 「再起動」= 同じ環境変数でもう一度解決
  assert.equal(resolveEnvFilePath(), p);
  assert.equal(fs.readFileSync(resolveEnvFilePath(), 'utf8'), 'WEB_PORT=3100\n');
});

test('ensureEnvFilePath: Portable+旧payload/.env存在時に移行して新パスを返す', () => {
  // ensureEnvFilePath は実際の legacyEnvFilePath()（リポジトリルート/.env）を
  // 参照するため、ルートに .env が存在する環境ではコピーが発生し得る。
  // ここでは戻り値が永続パスであることと、移行が例外を投げないことのみ確認する。
  const dataDir = path.join(tmp, 'ensure-localappdata');
  setEnv({ PORTABLE_EXECUTABLE_DIR: 'D:\\Apps\\BlockWhiz', LOCALAPPDATA: dataDir });
  const p = ensureEnvFilePath();
  assert.equal(p, path.join(dataDir, 'CraftMate', '.env'));
});

restoreEnv();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
