// update-token の保存先が db.ts と同一のデータディレクトリ規約
// （%LOCALAPPDATA%\\CraftMate / ~/AppData/Local/CraftMate）を使うことを検証する。
// 旧実装は LOCALAPPDATA/USERPROFILE 未設定時に process.cwd()（= payload dir）
// 配下を指し、AppImage の読み取り専用 squashfs で書き込めず
// updateToken がゼロバッファにフォールバックしていた。
// 実行: node tests/update-token-path.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message}`); }
}

const webServerSrc = fs.readFileSync(path.join(root, 'src', 'server', 'webServer.ts'), 'utf8');
const dbSrc = fs.readFileSync(path.join(root, 'src', 'db.ts'), 'utf8');

// loadUpdateToken 関数本体を抽出
const fnMatch = webServerSrc.match(/private loadUpdateToken\(\): Buffer \{[\s\S]*?\n  \}/);
assert.ok(fnMatch, 'loadUpdateToken not found');
const fnSrc = fnMatch[0];

test('loadUpdateToken は os.homedir() フォールバックを使う', () => {
  assert.ok(fnSrc.includes('os.homedir()'), 'os.homedir() fallback missing');
});

test('loadUpdateToken は process.cwd() を保存先に使わない', () => {
  const codeOnly = fnSrc.replace(/\/\/[^\n]*/g, '');
  assert.ok(!codeOnly.includes('process.cwd()'), 'process.cwd() still used for token path');
});

test('loadUpdateToken のディレクトリ式が db.ts と一致する', () => {
  const dbMatch = dbSrc.match(/path\.join\(process\.env\.LOCALAPPDATA \|\| path\.join\(os\.homedir\(\), 'AppData', 'Local'\), 'CraftMate'\)/);
  assert.ok(dbMatch, 'db.ts dataDir expression not found');
  assert.ok(fnSrc.includes(dbMatch[0]), 'token dir expression differs from db.ts');
});

test('トークン書き込み失敗時もゼロバッファにフォールバックしない', () => {
  // writeFileSync が try/catch 内にあること（例外で呼び出し側の
  // Buffer.alloc(32) フォールバックに落ちないこと）
  assert.ok(/try \{[\s\S]*?writeFileSync[\s\S]*?catch/.test(fnSrc),
    'token writeFileSync is not guarded by try/catch');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
