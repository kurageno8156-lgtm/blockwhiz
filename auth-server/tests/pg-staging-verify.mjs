// 実 PostgreSQL（Neon ステージング等）に対する Phase A 検証スクリプト
//
// 使い方:
//   DATABASE_URL="postgres://..." node tests/pg-staging-verify.mjs
//
// 注意:
// - DATABASE_URL 未設定時は PGlite にフォールバックせず SKIP して終了する
//   （このスクリプトの目的は実 PG 検証のため）。
// - 接続は Direct connection（-pooler を含まないホスト）を推奨。
//   advisory lock・トランザクションの検証は pooled でも動くが、
//   セッション単位の挙動を正確に見るには Direct が確実。
// - DATABASE_SSL=require を推奨（TLS 必須）。証明書検証を無効化しない。
// - 接続文字列・パスワードは絶対にログに出力しない。
//
// 検証項目（V-1〜V-2, V-10 の自動化分）:
//   1. PostgreSQL 接続確認
//   2. schema_migrations テーブル作成・001_initial_schema.sql 適用
//   3. migration checksum 検証
//   4. advisory lock を伴う同時実行の安全性
//   5. migration 再実行の冪等性
//   6. 失敗する migration のロールバック
//   7. checksum 不一致の検出
//   8. アカウント作成・セッション失効・削除 CASCADE
//   9. closeDb 後のクエリが安全に失敗すること
//
// API レベルの検証（V-3〜V-6: 登録/ログイン/refresh/削除の HTTP フロー）は
// サーバー起動が必要なため本スクリプトの対象外。docs/AUTH_SERVER_STAGING.md 参照。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

if (!process.env.DATABASE_URL) {
  console.log('SKIP: DATABASE_URL is not set. This script requires a real PostgreSQL connection.');
  console.log('      See docs/AUTH_SERVER_STAGING.md for setup.');
  process.exit(0);
}

// config はモジュール評価時に env を読む。DATABASE_URL 以外の必須値をダミーで補う。
// NODE_ENV=production にすると JWT 鍵が必須になるため、ここでは開発モードで
// DB ドライバ（pg）のみを検証する。本番相当の起動確認は別途行う。
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'pg-verify-dummy';
process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || 'pg-verify-dummy';
process.env.AUTH_DEV_INSECURE_HTTP = '1';
process.env.AUTH_PUBLIC_URL = process.env.AUTH_PUBLIC_URL || 'http://127.0.0.1:18990';
// TLS を明示的に要求（DATABASE_SSL 未設定でも require にする）
process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'require';
delete process.env.PGLITE_DIR;

const { initDb, closeDb, query, queryOne, runMigrations, purgeDeletedUsers } = await import('../dist/db.js');

let passed = 0, failed = 0;
async function test(name, fn) {
  process.stdout.write(`  ..  ${name}\n`);
  try { await fn(); passed++; process.stdout.write(`  ok  ${name}\n`); }
  catch (e) { failed++; process.stdout.write(`FAIL  ${name}: ${e.message}\n`); }
}

function tmpMigrationsDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-mig-'));
  for (const [name, sql] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), sql);
  }
  return dir;
}

// 接続文字列は決して出力しない。ホスト名のみ表示する。
function safeHost() {
  try {
    const u = new URL(process.env.DATABASE_URL);
    return `${u.hostname}:${u.port || 5432}${u.pathname}`;
  } catch { return '(unparseable DATABASE_URL)'; }
}

console.log(`== PG staging verification ==`);
console.log(`  target: ${safeHost()}`);
console.log(`  ssl: ${process.env.DATABASE_SSL}`);

// ---------- 0. initDb（接続 + migration 適用） ----------
await test('initDb connects to PostgreSQL and applies migrations', async () => {
  await initDb();
  const v = await queryOne(`SELECT version() v`);
  assert.match(String(v.v), /PostgreSQL/);
  const rows = await query(`SELECT version, name, checksum FROM schema_migrations ORDER BY version`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].version, 1);
  assert.equal(rows[0].name, 'initial_schema');
});

// ---------- 1. schema_migrations と 001 の checksum ----------
await test('migration 001 checksum matches file (LF-normalized)', async () => {
  const file = path.join(root, 'migrations', '001_initial_schema.sql');
  const sql = fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
  const expected = crypto.createHash('sha256').update(sql).digest('hex');
  const rec = await queryOne(`SELECT checksum FROM schema_migrations WHERE version = 1`);
  assert.equal(rec.checksum, expected);
});

// ---------- 2. advisory lock を伴う同時実行 ----------
await test('concurrent runMigrations does not double-apply (advisory lock)', async () => {
  // 001 は適用済み。新しい migration を一時ディレクトリで2並列実行し、
  // advisory lock で直列化されて二重適用されないことを確認する。
  const dir = tmpMigrationsDir({
    '900_lock_test.sql': `CREATE TABLE IF NOT EXISTS pg_lock_test (id INT PRIMARY KEY);`,
  });
  const results = await Promise.allSettled([runMigrations(dir), runMigrations(dir)]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  assert.ok(ok.length >= 1, 'at least one run should succeed');
  const rec = await queryOne(`SELECT count(*)::int c FROM schema_migrations WHERE version = 900`);
  assert.equal(rec.c, 1);
});

// ---------- 3. migration 再実行の冪等性 ----------
await test('runMigrations re-run is idempotent', async () => {
  const applied = await runMigrations();
  assert.deepEqual(applied, []);
});

// ---------- 4. 失敗する migration のロールバック ----------
await test('failing migration rolls back completely on real PG', async () => {
  const dir = tmpMigrationsDir({
    '901_bad.sql': `CREATE TABLE pg_should_not_exist (id INT);\nTHIS IS NOT VALID SQL;\n`,
  });
  await assert.rejects(() => runMigrations(dir), /syntax error|unexpected/i);
  const tbl = await queryOne(`SELECT 1 FROM information_schema.tables WHERE table_name='pg_should_not_exist'`);
  assert.equal(tbl, null);
  const rec = await queryOne(`SELECT 1 FROM schema_migrations WHERE version=901`);
  assert.equal(rec, null);
});

// ---------- 5. checksum 不一致の検出 ----------
await test('checksum mismatch on applied migration is detected', async () => {
  const dir = tmpMigrationsDir({ '902_cksum.sql': `CREATE TABLE pg_cksum (id INT);` });
  const applied = await runMigrations(dir);
  assert.deepEqual(applied, [902]);
  fs.writeFileSync(path.join(dir, '902_cksum.sql'), `CREATE TABLE pg_cksum2 (id INT);`);
  await assert.rejects(() => runMigrations(dir), /checksum mismatch/i);
});

// ---------- 6. アカウント作成・セッション失効・削除 CASCADE ----------
await test('user create / session revoke / delete cascade', async () => {
  // ユーザー作成
  const u = await queryOne(
    `INSERT INTO users (email, display_name, password_hash) VALUES ($1,$2,$3) RETURNING id`,
    ['pg-verify@example.com', 'PG Verify', 'not-a-real-hash']
  );
  assert.ok(u.id);
  // セッション作成
  const s = await queryOne(
    `INSERT INTO sessions (user_id, token_family_id, refresh_token_hash, expires_at)
     VALUES ($1,$2,$3, now() + interval '30 days') RETURNING id`,
    [u.id, crypto.randomUUID(), crypto.createHash('sha256').update('test-refresh').digest('hex')]
  );
  assert.ok(s.id);
  // セッション失効
  await query(`UPDATE sessions SET revoked_at = now(), revoke_reason = 'test' WHERE id = $1`, [s.id]);
  const revoked = await queryOne(`SELECT revoked_at FROM sessions WHERE id = $1`, [s.id]);
  assert.ok(revoked.revoked_at);
  // ユーザー物理削除 → CASCADE で sessions も消えること
  await query(`DELETE FROM users WHERE id = $1`, [u.id]);
  const remaining = await queryOne(`SELECT count(*)::int c FROM sessions WHERE user_id = $1`, [u.id]);
  assert.equal(remaining.c, 0);
});

// ---------- 7. purgeDeletedUsers が動作する ----------
await test('purgeDeletedUsers runs without error', async () => {
  const n = await purgeDeletedUsers(30);
  assert.ok(Number.isInteger(n));
});

// ---------- 8. closeDb 後のクエリが安全に失敗 ----------
await test('query after closeDb fails safely', async () => {
  await closeDb();
  await assert.rejects(() => query(`SELECT 1`), /not initialized|closed|terminat|connect/i);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
