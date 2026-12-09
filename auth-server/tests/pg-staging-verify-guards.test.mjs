// pg-staging-verify.mjs の接続前ガードを検証するテスト。
// 実 DB には接続しない: ガード拒否ケースは接続前に exit 1 し、
// 通過ケースは 127.0.0.1:1（即座に ECONNREFUSED）を使って
// ガード通過の証拠（ヘッダ出力）だけを確認する。
//
// 使い方: node tests/pg-staging-verify-guards.test.mjs
// （dist/db.js が必要なため npm run build 後に実行。npm test に含まれる）

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, 'pg-staging-verify.mjs');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message}`); }
}

// DATABASE_URL/PG_VERIFY_EXPECTED_HOST を完全に制御するため env を明示構築する。
// （プロセス環境に実値があってもテスト結果に影響しないよう上書き/削除する）
function runScript(env) {
  const clean = { ...process.env };
  delete clean.DATABASE_URL;
  delete clean.PG_VERIFY_EXPECTED_HOST;
  delete clean.PGLITE_DIR;
  Object.assign(clean, env);
  // ambient の NODE_ENV=production が config の必須要件（JWT 鍵等）を
  // 誘発してガード通過系テストを不安定にしないよう、明示的に test にする。
  clean.NODE_ENV = 'test';
  return spawnSync(process.execPath, [script], {
    env: clean, encoding: 'utf8', timeout: 60000,
  });
}

const DIRECT_URL = 'postgres://u:p@ep-test-direct.example.neon.tech/db?sslmode=require';
const POOLED_URL = 'postgres://u:p@ep-test-pooler.example.neon.tech/db?sslmode=require';
const LOCAL_URL = 'postgres://u:p@127.0.0.1:1/db?sslmode=require';

test('rejects when PG_VERIFY_EXPECTED_HOST is unset', () => {
  const r = runScript({ DATABASE_URL: DIRECT_URL, DATABASE_SSL: 'require' });
  assert.equal(r.status, 1, `expected exit 1, got ${r.status}`);
  assert.match(r.stderr, /PG_VERIFY_EXPECTED_HOST is not set/);
  assert.ok(!r.stdout.includes('== PG staging verification =='), 'must not reach DB phase');
});

test('rejects when PG_VERIFY_EXPECTED_HOST is empty', () => {
  const r = runScript({ DATABASE_URL: DIRECT_URL, PG_VERIFY_EXPECTED_HOST: '   ', DATABASE_SSL: 'require' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /PG_VERIFY_EXPECTED_HOST is not set/);
});

test('rejects when host does not match expected host', () => {
  const r = runScript({
    DATABASE_URL: DIRECT_URL,
    PG_VERIFY_EXPECTED_HOST: 'ep-other.example.neon.tech',
    DATABASE_SSL: 'require',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /does not match PG_VERIFY_EXPECTED_HOST/);
  assert.ok(!r.stdout.includes('== PG staging verification =='));
});

test('rejects pooled (-pooler) host even when it matches expected', () => {
  const r = runScript({
    DATABASE_URL: POOLED_URL,
    PG_VERIFY_EXPECTED_HOST: 'ep-test-pooler.example.neon.tech',
    DATABASE_SSL: 'require',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /POOLED host/);
  assert.ok(!r.stdout.includes('== PG staging verification =='));
});

test('rejects unparseable DATABASE_URL', () => {
  const r = runScript({
    DATABASE_URL: 'not-a-url',
    PG_VERIFY_EXPECTED_HOST: 'anything',
    DATABASE_SSL: 'require',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not a valid URL/);
});

test('passes pre-connect checks when host matches (then fails to connect)', () => {
  // 127.0.0.1:1 は即座に ECONNREFUSED。ガード通過の証拠として
  // ヘッダ出力と expected host 表示を確認する（DB テスト自体は失敗する）。
  const r = runScript({
    DATABASE_URL: LOCAL_URL,
    PG_VERIFY_EXPECTED_HOST: '127.0.0.1',
    DATABASE_SSL: 'require',
  });
  assert.ok(r.stdout.includes('== PG staging verification =='), 'guards must pass to reach this header');
  assert.ok(r.stdout.includes('expected host: 127.0.0.1 (matched)'));
  // 127.0.0.1:1 は接続拒否のため DB 検証は全て失敗し exit 1 になる。
  // status が null（signal/timeout）や 0 でないことを明示的に確認する。
  assert.equal(r.status, 1, `expected exit 1 (DB unreachable), got status=${r.status}`);
});

test('host comparison is case-insensitive', () => {
  // URL パーサーはホスト名を小文字化する。期待値側の大文字を許容することを確認。
  const r = runScript({
    DATABASE_URL: 'postgres://u:p@localhost:1/db?sslmode=require',
    PG_VERIFY_EXPECTED_HOST: 'LOCALHOST',
    DATABASE_SSL: 'require',
  });
  assert.ok(r.stdout.includes('== PG staging verification =='), 'case-insensitive match must pass guards');
});

test('verify script never imports or calls purgeDeletedUsers', () => {
  // purgeDeletedUsers は既存データを物理削除し得るため、検証スクリプトでは
  // 呼び出してはならない（staging に本番由来データがある場合の誤削除防止）。
  const src = fs.readFileSync(script, 'utf8');
  // 呼び出し（purgeDeletedUsers(...)）が存在しないこと
  assert.ok(!/purgeDeletedUsers\s*\(/.test(src),
    'pg-staging-verify.mjs must not call purgeDeletedUsers');
  // dist/db.js からの import に含まれないこと
  const importLine = src.split('\n').find((l) => l.includes("../dist/db.js"));
  assert.ok(importLine && !importLine.includes('purgeDeletedUsers'),
    'purgeDeletedUsers must not be imported from dist/db.js');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
