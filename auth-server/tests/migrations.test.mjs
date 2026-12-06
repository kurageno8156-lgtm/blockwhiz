// スキーママイグレーション（schema_migrations）のテスト
// PGlite のみ使用。実 PostgreSQL/Redis/外部サービスには接続しない。
// 実行: npm run build && node tests/migrations.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const PGLITE_DIR = path.join(root, '.test-data-migrations');

// config はモジュール評価時に env を読むため、import 前に設定する
process.env.GOOGLE_CLIENT_ID = 'test-google-client-id';
process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
process.env.AUTH_DEV_INSECURE_HTTP = '1';
process.env.AUTH_PUBLIC_URL = 'http://127.0.0.1:18996';
process.env.PGLITE_DIR = PGLITE_DIR;
delete process.env.NODE_ENV;
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

const { initDb, closeDb, query, queryOne, runMigrations } = await import('../dist/db.js');

let passed = 0, failed = 0;
async function test(name, fn) {
  process.stdout.write(`  ..  ${name}\n`);
  try { await fn(); passed++; process.stdout.write(`  ok  ${name}\n`); }
  catch (e) { failed++; process.stdout.write(`FAIL  ${name}: ${e.message}\n`); }
}

function tmpMigrationsDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  for (const [name, sql] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), sql);
  }
  return dir;
}

// ---------- 1. 初回 initDb でマイグレーションが適用される ----------
await test('fresh initDb applies migration 001 and creates schema_migrations', async () => {
  fs.rmSync(PGLITE_DIR, { recursive: true, force: true });
  await initDb();
  const rows = await query(`SELECT version, name, checksum FROM schema_migrations ORDER BY version`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].version, 1);
  assert.equal(rows[0].name, 'initial_schema');
  assert.equal(rows[0].checksum.length, 64);
  // 既存6テーブル + schema_migrations が存在すること
  for (const t of ['users', 'external_identities', 'sessions', 'oauth_flows', 'oauth_codes', 'email_tokens', 'audit_logs', 'schema_migrations']) {
    const r = await queryOne(`SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=$1`, [t]);
    assert.ok(r, `missing table: ${t}`);
  }
});

// ---------- 2. 再実行は冪等・既存データを保持 ----------
await test('re-run is idempotent and preserves existing data', async () => {
  // 既存データを投入
  await query(
    `INSERT INTO users (email, display_name, password_hash) VALUES ($1,$2,$3)`,
    ['mig-test@example.com', 'Mig User', 'not-a-real-hash']
  );
  await closeDb();
  await initDb(); // 同じ PGLITE_DIR で再起動
  const again = await runMigrations();
  assert.deepEqual(again, []);
  const u = await queryOne(`SELECT email FROM users WHERE email=$1`, ['mig-test@example.com']);
  assert.equal(u.email, 'mig-test@example.com');
  const cnt = await queryOne(`SELECT count(*)::int c FROM schema_migrations`);
  assert.equal(cnt.c, 1);
});

// ---------- 3. 失敗するマイグレーションはロールバックされる ----------
await test('failing migration rolls back completely', async () => {
  const dir = tmpMigrationsDir({
    '002_bad.sql': `CREATE TABLE mig_should_not_exist (id INT);\nTHIS IS NOT VALID SQL;\n`,
  });
  await assert.rejects(() => runMigrations(dir), /syntax error|unexpected/i);
  // ロールバック: テーブルも version 記録も残らない
  const tbl = await queryOne(`SELECT 1 FROM information_schema.tables WHERE table_name='mig_should_not_exist'`);
  assert.equal(tbl, null);
  const rec = await queryOne(`SELECT 1 FROM schema_migrations WHERE version=2`);
  assert.equal(rec, null);
});

// ---------- 4. checksum 不一致は検出される ----------
await test('checksum mismatch on applied migration is detected', async () => {
  const dir = tmpMigrationsDir({ '003_cksum.sql': `CREATE TABLE mig_cksum (id INT);` });
  const applied = await runMigrations(dir);
  assert.deepEqual(applied, [3]);
  // ファイルを書き換える → checksum 不一致で失敗
  fs.writeFileSync(path.join(dir, '003_cksum.sql'), `CREATE TABLE mig_cksum2 (id INT);`);
  await assert.rejects(() => runMigrations(dir), /checksum mismatch/i);
});

// ---------- 5. 正常な追加マイグレーションは適用・記録される ----------
await test('valid migration applies and is recorded', async () => {
  const dir = tmpMigrationsDir({ '004_ok.sql': `CREATE TABLE mig_ok (id INT PRIMARY KEY);` });
  const applied = await runMigrations(dir);
  assert.deepEqual(applied, [4]);
  const tbl = await queryOne(`SELECT 1 FROM information_schema.tables WHERE table_name='mig_ok'`);
  assert.ok(tbl);
  const rec = await queryOne(`SELECT checksum FROM schema_migrations WHERE version=4`);
  assert.equal(rec.checksum.length, 64);
});

// ---------- 6. 並行実行しても二重適用されない ----------
await test('concurrent runMigrations does not double-apply', async () => {
  const dir = tmpMigrationsDir({ '005_race.sql': `CREATE TABLE mig_race (id INT);` });
  const results = await Promise.allSettled([runMigrations(dir), runMigrations(dir)]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  assert.ok(ok.length >= 1, 'at least one run should succeed');
  const rec = await queryOne(`SELECT count(*)::int c FROM schema_migrations WHERE version=5`);
  assert.equal(rec.c, 1);
});

// ---------- 7. CRLF/LF の改行差で checksum が変わらない ----------
await test('checksum is stable across CRLF/LF line endings', async () => {
  const dir = tmpMigrationsDir({
    '006_crlf.sql': 'CREATE TABLE mig_crlf (id INT);\r\nINSERT INTO mig_crlf VALUES (1);\r\n',
  });
  const applied = await runMigrations(dir);
  assert.deepEqual(applied, [6]);
  // 同一内容を LF に書き換えても checksum は一致する（mismatch エラーにならない）
  fs.writeFileSync(path.join(dir, '006_crlf.sql'), 'CREATE TABLE mig_crlf (id INT);\nINSERT INTO mig_crlf VALUES (1);\n');
  const again = await runMigrations(dir);
  assert.deepEqual(again, []);
});

// ---------- 8. version は数値順に適用される（1000 以降も正しくソート） ----------
await test('migrations apply in numeric version order (>=1000)', async () => {
  const dir = tmpMigrationsDir({
    '1000_late.sql': 'CREATE TABLE mig_late (id INT);',
    '999_early.sql': 'CREATE TABLE mig_early (id INT);',
  });
  const applied = await runMigrations(dir);
  // 文字列ソートなら [1000, 999] になるが、数値ソートで [999, 1000]
  assert.deepEqual(applied, [999, 1000]);
});

await closeDb();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
