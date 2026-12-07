# auth-server ステージング環境構築・検証手順書（Neon）

> 目的: 既存 auth-server を実際の PostgreSQL（Neon）で検証し、Phase A の V-1〜V-11 を実施できる状態にする。
> 前提: `docs/CLOUD_PHASE_A_READINESS.md`（ローカル準備完了・103テスト pass）、`docs/CLOUD_ACCOUNT_DESIGN.md` §12.1。
> 状態: **接続情報は保護者が管理**。本書は接続情報提供後の手順のみを記す。実際の Neon アカウント作成・契約・接続情報取得は本書の範囲外。

---

## 1. 前提条件（保護者が準備するもの）

| 項目 | 内容 |
|---|---|
| Neon アカウント/プロジェクト | 無料枠で可。**ステージング専用**のプロジェクトまたはブランチを作成 |
| 接続文字列 | **Pooled**（アプリ用・`-pooler` ホスト）と **Direct**（検証・管理用・`-pooler` なしホスト）の2種類 |
| JWT 鍵ペア | RS256。`openssl genrsa -out jwt-private.pem 2048 && openssl rsa -in jwt-private.pem -pubout -out jwt-public.pem` で生成（ステージング専用・本番と別） |
| `AUTH_PUBLIC_URL` | https 必須。ステージング用の公開 URL（一時 URL またはサブドメイン） |
| Google OAuth（任意） | OAuth ログインを検証する場合のみ。redirect URI に `${AUTH_PUBLIC_URL}/auth/oauth/callback/google` を登録 |
| メール | `MAIL_PROVIDER=mock` で検証可能（本番は resend 必須だがステージングは mock で可） |

**重要**: 接続文字列・パスワード・秘密鍵はチャット・Git・ログに出力しない。`.env` は `.gitignore`/`.dockerignore` で除外済み。

---

## 2. 接続文字列の使い分け（Pooler vs Direct）

| 用途 | 接続種別 | 理由 |
|---|---|---|
| **アプリ実行時**（`DATABASE_URL`） | **Pooled**（`-pooler` ホスト） | PgBouncer 経由で接続プールを共有。serverless/スケール時に必須 |
| **検証スクリプト**（`pg-staging-verify.mjs`） | **Direct**（`-pooler` なし） | advisory lock・トランザクション・セッション単位の挙動を正確に検証 |
| **手動 psql/管理作業** | **Direct** | マイグレーション・スキーマ確認は直接接続が確実 |

`.env.example` の「Neon ステージング接続の注意」セクションに詳細あり。

---

## 3. 環境変数の設定

`.env.example` をコピーして `.env` を作成し、以下を設定:

```bash
# ステージング必須
NODE_ENV=production
PORT=8080
BIND_HOST=0.0.0.0                    # PaaS/コンテナの場合。VPS+Caddy同一ホストなら 127.0.0.1
TRUSTED_PROXY=loopback               # PaaS の場合はプラットフォーム指定値
AUTH_PUBLIC_URL=https://your-staging-url.example.com

# PostgreSQL（Pooled を使用）
DATABASE_URL=postgres://user:pass@ep-xxx-pooler.region.aws.neon.tech/dbname?sslmode=require
DATABASE_SSL=require

# JWT 鍵（ステージング専用・本番と別）
AUTH_JWT_PRIVATE_KEY_PEM="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
AUTH_JWT_PUBLIC_KEY_PEM="-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"
AUTH_JWT_KID=key-1

# メール（ステージングは mock で可）
MAIL_PROVIDER=mock

# 任意
REDIS_URL=                           # 単一インスタンスなら省略可
ACCOUNT_PURGE_DAYS=30
```

**注意**:
- `DATABASE_SSL=require` で TLS 必須。Neon は TLS 必須のため問題なく接続できる
- `DATABASE_URL` にパスワードが含まれるため、絶対に Git・ログ・チャットに出さない
- `NODE_ENV=production` では `DATABASE_URL`・JWT 鍵・`BIND_HOST`・`AUTH_PUBLIC_URL` が必須（未設定は起動拒否）

---

## 4. 起動・停止手順

### 起動

```bash
cd auth-server
npm ci
npm run build
# .env を読み込んで起動（または環境変数を直接設定）
node dist/index.js
```

起動ログで以下を確認:
```
[craftmate-auth] listening on http://...
[craftmate-auth] db driver: postgresql    # ← pglite ではなく postgresql であること
[craftmate-auth] redis: disabled          # REDIS_URL 未設定時
```

### ヘルスチェック

```bash
curl https://your-staging-url.example.com/ops/health
# → {"ok":true} （本番モードでは詳細は非公開）
```

### 停止

```bash
# SIGTERM で graceful shutdown（10秒猶予）
kill -TERM <pid>
# または Ctrl+C（SIGINT）
```

---

## 5. 検証手順（Phase A V-1〜V-11）

### 5.1 自動検証（DB レベル）

`tests/pg-staging-verify.mjs` で以下を自動検証:

```bash
DATABASE_URL="postgres://...direct..." DATABASE_SSL=require node tests/pg-staging-verify.mjs
```

| 検証項目 | 対応 V |
|---|---|
| PostgreSQL 接続・`SELECT version()` | V-1 |
| `schema_migrations` 作成・`001_initial_schema.sql` 適用 | V-1 |
| migration checksum 検証（LF 正規化） | V-2 |
| advisory lock を伴う同時実行（二重適用なし） | V-7 |
| migration 再実行の冪等性 | V-2 |
| 失敗する migration のロールバック | V-2 |
| checksum 不一致の検出 | V-2 |
| アカウント作成・セッション失効・削除 CASCADE | V-6 |
| `purgeDeletedUsers` 動作 | V-6 |
| `closeDb` 後のクエリが安全に失敗 | V-10 |

**注意**: 検証スクリプトは **Direct 接続** を推奨（advisory lock・トランザクションの正確な検証のため）。`DATABASE_URL` には `-pooler` を含まないホストを指定。

### 5.2 API レベル検証（手動・V-3〜V-6）

サーバー起動後、以下を手動または既存テストで検証:

| V | 内容 | 方法 |
|---|---|---|
| V-3 | 登録→ログイン→`/auth/me` | `curl` または `tests/auth.test.mjs` を `DATABASE_URL` 設定で実行 |
| V-4 | Refresh ローテーション＋再利用検知 | 同上 |
| V-5 | パスワードリセット（`MAIL_PROVIDER=mock` でメール内容確認） | 同上 |
| V-6 | アカウント削除→`ACCOUNT_PURGE_DAYS` 後に物理削除 | `ACCOUNT_PURGE_DAYS=0` で即時削除テスト or 手動で `deleted_at` 設定→日付変更 |
| V-7 | 同時実行（10並列 login/refresh） | `tests/auth.test.mjs` または負荷ツール |
| V-8 | 実 Redis 接続（任意） | `REDIS_URL` 設定して `redisStatus()='ready'` 確認 |
| V-9 | Redis 障害時の fail-closed | Redis 停止後に login → 503 `AUTH_UNAVAILABLE` |
| V-10 | DB フェイルオーバー | Neon のブランチ切替または一時的な接続遮断→復旧 |
| V-11 | バックアップ/リストア | Neon のブランチ機能または `pg_dump`→別環境リストア |

### 5.3 既存テストの実 PG 実行

`tests/auth.test.mjs` 等は `DATABASE_URL` 未設定時は PGlite を使う。実 PG で実行するには:

```bash
DATABASE_URL="postgres://...pooler..." DATABASE_SSL=require npm test
```

ただし `tests/phaseb.test.mjs`・`tests/migrations.test.mjs` は `PGLITE_DIR` を使う設計のため、実 PG での実行は `pg-staging-verify.mjs` を使う方が確実。

---

## 6. セキュリティチェックリスト

| 項目 | 確認方法 |
|---|---|
| `DATABASE_URL` をログに出さない | `src/index.ts` は `db driver: postgresql` のみログ出力。接続文字列は出力されない |
| 接続文字列を Git に登録しない | `.env` は `.gitignore`・`.dockerignore` で除外済み。`git status` で `.env` が untracked であることを確認 |
| SSL/TLS 必須 | `DATABASE_SSL=require`（`rejectUnauthorized=true`）。Neon は TLS 必須 |
| ステージングと本番の DB 分離 | Neon の別プロジェクトまたは別ブランチ。接続文字列を別管理 |
| テストデータ以外を投入しない | 検証は `pg-verify@example.com` 等のダミーアドレスのみ |
| 実ユーザーの個人情報を使わない | 実メールアドレス・実名は使用しない |

---

## 7. トラブルシューティング

| 症状 | 原因 | 対処 |
|---|---|---|
| `DATABASE_URL is required in production` | `NODE_ENV=production` で `DATABASE_URL` 未設定 | `.env` を確認 |
| `connection terminated` / `timeout` | Pooled 接続で advisory lock 等が不安定 | 検証スクリプトは Direct 接続を使用 |
| `certificate verify failed` | `DATABASE_SSL=require` で証明書検証失敗 | Neon の CA 証明書を信頼。`sslmode=require` を URL に追加 |
| `schema_migrations` が空 | `initDb` が `runMigrations` を呼んでいない | `dist/db.js` が最新か確認（`npm run build`） |
| `migration checksum mismatch` | ファイルの改行コードが変わった | `runMigrations` は LF 正規化済み。ファイルを LF で保存 |

---

## 8. Phase A 完了条件

以下が全て完了したら Phase A 完了:

- [ ] `pg-staging-verify.mjs` が全項目 pass（実 PG）
- [ ] V-3〜V-6 の API レベル検証が pass
- [ ] V-7〜V-11 が pass または既知制約として文書化
- [ ] `docs/CLOUD_PHASE_A_READINESS.md` を「実DB検証完了」に更新

---

## 9. 関連ドキュメント

- `docs/CLOUD_PHASE_A_READINESS.md` — Phase A readiness・検証項目 V-1〜V-11
- `docs/CLOUD_MIGRATION_PLAN.md` — マイグレーション設計
- `docs/CLOUD_ACCOUNT_DESIGN.md` — アカウント機能設計・Phase A 残課題
- `auth-server/.env.example` — 環境変数リファレンス（Neon 接続の注意あり）
