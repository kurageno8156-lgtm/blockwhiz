import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { config } from './config.js';

// DB ドライバー: DATABASE_URL 設定時は実PostgreSQL（node-postgres Pool）、
// 未設定時は PGlite（組み込みPostgreSQL/WASM、開発・テスト専用）。
// いずれも標準的な PostgreSQL 構文のみ使用し、FOR UPDATE / トランザクション / JSONB を利用する。
type Driver = 'pglite' | 'pg';
let driver: Driver;
let pglite: PGlite | null = null;
let pool: pg.Pool | null = null;

interface Queryable {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
}

export async function initDb() {
  if (config.db.url) {
    pool = new pg.Pool({
      connectionString: config.db.url,
      ssl: config.db.ssl === 'require' ? { rejectUnauthorized: true }
        : config.db.ssl === 'prefer' ? { rejectUnauthorized: false }
        : false,
      max: 10,
      connectionTimeoutMillis: 10000,
    });
    // 接続確認: 失敗時は例外を投げて安全に起動を中止する
    await pool.query('SELECT 1');
    driver = 'pg';
  } else {
    fs.mkdirSync(config.db.dataDir, { recursive: true });
    pglite = new PGlite(config.db.pgliteDir);
    await pglite.waitReady;
    driver = 'pglite';
  }
  await runMigrations();
}

export function dbDriver(): Driver { return driver; }

export async function pingDb(): Promise<boolean> {
  try {
    if (driver === 'pg' && pool) { await pool.query('SELECT 1'); return true; }
    if (driver === 'pglite' && pglite) { await pglite.query('SELECT 1'); return true; }
    return false;
  } catch { return false; }
}

export async function closeDb() {
  try { if (pool) await pool.end(); } catch { /* ignore */ }
  try { if (pglite) await pglite.close(); } catch { /* ignore */ }
  pool = null; pglite = null;
}

function base(): Queryable {
  if (driver === 'pg' && pool) return pool as unknown as Queryable;
  if (driver === 'pglite' && pglite) return pglite as unknown as Queryable;
  throw new Error('DB not initialized');
}

export async function query<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const res = await base().query(sql, params);
  return res.rows as T[];
}
export async function queryOne<T = any>(sql: string, params: any[] = []): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows[0] ?? null;
}
export async function exec(sql: string) {
  // PGlite は exec、node-postgres は複数文を simple query として実行可能
  if (driver === 'pglite' && pglite) { await pglite.exec(sql); return; }
  await base().query(sql);
}
// トランザクション: fn 内で t.query（単一文）/ t.exec（複数文可）を使用
export async function tx<T>(fn: (t: { query: typeof query; exec: (sql: string) => Promise<unknown> }) => Promise<T>): Promise<T> {
  if (driver === 'pglite' && pglite) {
    return pglite.transaction(async (t) => {
      const tq = async <R = any>(sql: string, params: any[] = []): Promise<R[]> =>
        (await t.query(sql, params)).rows as R[];
      const te = async (sql: string) => t.exec(sql);
      return fn({ query: tq as any, exec: te });
    }) as Promise<T>;
  }
  if (driver === 'pg' && pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tq = async <R = any>(sql: string, params: any[] = []): Promise<R[]> =>
        (await client.query(sql, params)).rows as R[];
      const te = async (sql: string) => client.query(sql);
      const result = await fn({ query: tq as any, exec: te });
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  throw new Error('DB not initialized');
}

// ---------- アカウント削除の物理削除 ----------
// ソフトデリート（deleted_at 設定）から retentionDays 経過したユーザーを物理削除する。
// 保持期間の設計: deleted_at から ACCOUNT_PURGE_DAYS 日（既定30日）。
// 物理削除時は関連行（sessions/external_identities/email_tokens）を先に削除し、
// audit_logs は user_id を NULL にして証跡を保持する（個人情報は users 行ごと消える）。
export async function purgeDeletedUsers(retentionDays = 30): Promise<number> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  return tx(async (t) => {
    const doomed = await t.query<any>(
      `SELECT id FROM users WHERE deleted_at IS NOT NULL AND deleted_at < $1`, [cutoff]
    );
    if (!doomed.length) return 0;
    const ids = doomed.map((r) => r.id);
    for (const id of ids) {
      await t.query(`DELETE FROM sessions WHERE user_id = $1`, [id]);
      await t.query(`DELETE FROM external_identities WHERE user_id = $1`, [id]);
      await t.query(`DELETE FROM email_tokens WHERE user_id = $1`, [id]);
      // oauth_codes.flow_id → oauth_flows(id) のFKがあるため、
      // コード削除で参照が切れた後にフローを削除する。
      // 他ユーザーのコードが同じフローを参照する場合に備え、
      // 残存コードが無いフローのみ削除する（NOT EXISTS で安全側に倒す）。
      const flows = await t.query<{ flow_id: string }>(
        `SELECT DISTINCT flow_id FROM oauth_codes WHERE user_id = $1`, [id]
      );
      await t.query(`DELETE FROM oauth_codes WHERE user_id = $1`, [id]);
      if (flows.length) {
        await t.query(
          `DELETE FROM oauth_flows f WHERE f.id = ANY($1)
             AND NOT EXISTS (SELECT 1 FROM oauth_codes c WHERE c.flow_id = f.id)`,
          [flows.map((r) => r.flow_id)]
        );
      }
      await t.query(`UPDATE audit_logs SET user_id = NULL WHERE user_id = $1`, [id]);
      await t.query(`DELETE FROM users WHERE id = $1`, [id]);
    }
    return ids.length;
  });
}


// ---------- スキーママイグレーション ----------
// migrations/NNN_name.sql を番号順に適用し、schema_migrations に記録する。
// 設計: docs/CLOUD_MIGRATION_PLAN.md §2
// - 各マイグレーションはトランザクション内で実行（失敗時ロールバック）
// - 適用済みは checksum で検証（改ざん検知）
// - pg では pg_advisory_xact_lock で同時実行を直列化。
//   INSERT の PRIMARY KEY 重複でも二重適用は防がれる（競合時は後着が失敗→再起動で回復）。
const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const MIGRATION_LOCK_KEY = 727001;

interface MigrationFile { version: number; name: string; sql: string; checksum: string }

function loadMigrationFiles(dir = MIGRATIONS_DIR): MigrationFile[] {
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => /^\d{3,}_.+\.sql$/.test(n)).map((n) => {
    const m = n.match(/^(\d+)_(.+)\.sql$/)!;
    // CRLF/CR を LF に正規化してから読み込む。OS による改行コード差で
    // 同一内容の checksum が変わり、別環境で checksum mismatch になるのを防ぐ。
    const sql = fs.readFileSync(path.join(dir, n), 'utf8').replace(/\r\n?/g, '\n');
    return {
      version: parseInt(m[1], 10), name: m[2], sql,
      checksum: crypto.createHash('sha256').update(sql).digest('hex'),
    };
    // 文字列ソートだと 1000_x が 999_x より先になるため、数値の version でソートする
  }).sort((a, b) => a.version - b.version);
}

export async function runMigrations(dir = MIGRATIONS_DIR): Promise<number[]> {
  await exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INT PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    checksum VARCHAR(64) NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  const appliedNow: number[] = [];
  for (const mig of loadMigrationFiles(dir)) {
    const prev = await queryOne<{ checksum: string }>(
      `SELECT checksum FROM schema_migrations WHERE version = $1`, [mig.version]);
    if (prev) {
      if (prev.checksum !== mig.checksum) {
        throw new Error(`migration ${mig.version} (${mig.name}) checksum mismatch: applied=${prev.checksum} file=${mig.checksum}`);
      }
      continue;
    }
    try {
      await tx(async (t) => {
        if (driver === 'pg') await t.query(`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_KEY})`);
        await t.exec(mig.sql);
        await t.query(
          `INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)`,
          [mig.version, mig.name, mig.checksum]);
      });
    } catch (e) {
      // 同時起動の競合: 別インスタンスが先に適用した場合は冪等に読み飛ばす
      const now = await queryOne<{ checksum: string }>(
        `SELECT checksum FROM schema_migrations WHERE version = $1`, [mig.version]);
      if (now && now.checksum === mig.checksum) continue;
      throw e;
    }
    appliedNow.push(mig.version);
  }
  return appliedNow;
}

// ---------- ヘルパー ----------
export async function audit(event: string, userId: string | null, meta: Record<string, unknown> = {}, ip: string | null = '', ua = '') {
  try {
    await query(
      `INSERT INTO audit_logs (user_id, event, ip_address, user_agent, metadata) VALUES ($1,$2,$3,$4,$5)`,
      [userId, event, ip || null, ua.slice(0, 300) || null, JSON.stringify(meta)]
    );
  } catch { /* 監査ログ失敗で認証を止めない */ }
}
