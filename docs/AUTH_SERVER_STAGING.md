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

### 2.1 接続先の安全確認

- **検証スクリプト（`pg-staging-verify.mjs`）は Direct 接続を必須とする**。`-pooler` を含むホストが指定された場合は接続前にエラー終了する
- `PG_VERIFY_EXPECTED_HOST` は**必須**。staging ブランチの Direct エンドポイントのホスト名を設定し、`DATABASE_URL` のホスト名と**完全一致**させる。**未設定・空・不一致・`-pooler` ホストの場合は接続せず停止**する。本番 DB や別ブランチへの誤接続を防ぐ安全策
- アプリ起動用の `DATABASE_URL`（Pooled）と検証用の接続文字列（Direct）は**別々に管理**し、混同しない

---

## 3. Neon `staging` ブランチの作成・運用

> 対象プロジェクト: `billowing-hat-27044792`（保護者が作成済み）
> デフォルトブランチ（本番想定）: `制作`

### 3.1 ブランチ構成の前提

- Neon のブランチは **copy-on-write**。子ブランチ作成時点の親データをコピーした独立 DB になる
- **子ブランチへの書き込みは親ブランチに伝播しない**（親→子の反映は明示的な merge/reset のみ）。この構造により staging での検証が本番データを変更しないことが保証される
- **各ブランチは独自の compute エンドポイント（`ep-xxx`）を持ち、接続文字列のホスト名が異なる**。これを `PG_VERIFY_EXPECTED_HOST` で照合に使う

### 3.2 作成前の必須確認（保護者作業）

**`staging` ブランチを作成する前に、親ブランチ `制作` が空であることを確認する。**

- Neon ブランチは作成時点の親データを**そのまま複製**する。`制作` に実ユーザーのデータ・個人情報がある場合、staging にも複製されてしまう
- 確認方法: Neon Console → Project `billowing-hat-27044792` → Branches → `制作` を選択 → Tables / SQL Editor で `users` 等のテーブルにデータがないことを確認
- **親ブランチにデータがある場合は、保護者に確認を取り、対応方針を決めてから進める**

### 3.3 `staging` ブランチの作成手順

親ブランチが空であることを確認した後:

1. Neon Console → Project `billowing-hat-27044792` → **Branches** → **Create branch**
2. Name: `staging`、Parent branch: `制作` を選択して作成
3. 作成された `staging` ブランチを選択 → **Connect** で接続文字列を取得:
   - **Pooled**（`-pooler` ホスト）→ アプリ実行時の `DATABASE_URL` 用
   - **Direct**（`-pooler` なしホスト）→ `pg-staging-verify.mjs`・psql・管理作業用
4. staging ブランチのエンドポイントのホスト名（`ep-xxx.region.aws.neon.tech`）を `PG_VERIFY_EXPECTED_HOST` として記録する（接続文字列のパスワード部分は記録しない）

CLI で作成する場合（`neonctl` 認証済みが前提）:

```powershell
neonctl branches create --name staging --project-id billowing-hat-27044792
```

### 3.4 スキーマ初期化について（重要）

- `DROP SCHEMA public CASCADE` 等の破壊的操作は**標準手順にしない**
- auth-server は起動時に `runMigrations()` が `migrations/001_initial_schema.sql` を適用するため、**空の DB に対してはスキーマを事前作成する必要はない**
- 何らかの理由でスキーマ削除が必要になった場合:
  1. Neon Console で**対象ブランチが `staging` であることを必ず目視確認**する（`制作` を誤って選択しないこと）
  2. 保護者の明示的な確認・承認を得る
  3. Direct 接続で実行し、実行後に対象ブランチ名を再確認する

### 3.5 staging 用環境変数（PowerShell 例）

`.env` に書く代わりにセッション限定で設定する例。**接続文字列はチャット・Git・ログに出力しない**:

```powershell
# 検証スクリプト用（Direct 接続）
$env:DATABASE_URL = "postgres://user:pass@ep-<staging>-xxx.<region>.aws.neon.tech/dbname?sslmode=require"
$env:DATABASE_SSL = "require"
$env:PG_VERIFY_EXPECTED_HOST = "ep-<staging>-xxx.<region>.aws.neon.tech"   # staging のホスト名のみ（パスワードなし）

# 実行
cd auth-server
npm run build
node tests/pg-staging-verify.mjs
```

アプリ起動用（Pooled）は別途 `.env` に設定する（§4 参照）。検証スクリプトには **Pooled の `DATABASE_URL` を渡さない**（`-pooler` ホストはスクリプトが拒否する）。

---

## 4. 環境変数の設定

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

## 5. 起動・停止手順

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

## 6. 検証手順（Phase A V-1〜V-11）

### 6.1 自動検証（DB レベル）

`tests/pg-staging-verify.mjs` で以下を自動検証:

```powershell
$env:DATABASE_URL = "postgres://...direct..."
$env:DATABASE_SSL = "require"
$env:PG_VERIFY_EXPECTED_HOST = "ep-<staging>-xxx.<region>.aws.neon.tech"
node tests/pg-staging-verify.mjs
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
| `closeDb` 後のクエリが安全に失敗 | V-10 |
| テストアーティファクトの自動 cleanup | — |

**`purgeDeletedUsers` について**: 検証スクリプトは **`purgeDeletedUsers` を呼び出さない**。staging ブランチに本番由来のデータが複製されている場合、論理削除済みユーザーを物理削除してしまうリスクがあるため、既存データの物理削除を防ぐ目的で意図的に除外している。purge の動作検証は API レベル（§6.2 V-6）で `ACCOUNT_PURGE_DAYS` を制御して行う。

**安全機構**:
- **Direct 接続を必須化**: `-pooler` を含むホストは接続前にエラー終了
- **`PG_VERIFY_EXPECTED_HOST` 照合（必須）**: 未設定・空・`DATABASE_URL` のホスト名と不一致・`-pooler` ホストの場合は接続前に停止。staging 専用エンドポイントへの誤接続を防止（ホスト名比較は大文字小文字を区別しない）
- **自動 cleanup**: 検証で作成した `schema_migrations` の検証用 version（900/902）・テストテーブル（`pg_lock_test` 等）・テストユーザーを実行末尾に自動削除。cleanup 失敗・残存物がある場合は `!! cleanup issues:` として報告し exit code 1
- 接続文字列はホスト名のみ表示（パスワード非出力）

**注意**: 検証スクリプトは **Direct 接続** を使用する。`DATABASE_URL` には `-pooler` を含まないホストを指定。

### 6.2 API レベル検証（手動・V-3〜V-6）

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

### 6.3 既存テストの実 PG 実行

`tests/auth.test.mjs` 等は `DATABASE_URL` 未設定時は PGlite を使う。実 PG で実行するには:

```bash
DATABASE_URL="postgres://...pooler..." DATABASE_SSL=require npm test
```

ただし `tests/phaseb.test.mjs`・`tests/migrations.test.mjs` は `PGLITE_DIR` を使う設計のため、実 PG での実行は `pg-staging-verify.mjs` を使う方が確実。

---

## 7. セキュリティチェックリスト

| 項目 | 確認方法 |
|---|---|
| `DATABASE_URL` をログに出さない | `src/index.ts` は `db driver: postgresql` のみログ出力。接続文字列は出力されない |
| 接続文字列を Git に登録しない | `.env` は `.gitignore`・`.dockerignore` で除外済み。`git status` で `.env` が untracked であることを確認 |
| SSL/TLS 必須 | `DATABASE_SSL=require`（`rejectUnauthorized=true`）。Neon は TLS 必須 |
| ステージングと本番の DB 分離 | Neon の別プロジェクトまたは別ブランチ。接続文字列を別管理 |
| テストデータ以外を投入しない | 検証は `pg-verify@example.com` 等のダミーアドレスのみ |
| 実ユーザーの個人情報を使わない | 実メールアドレス・実名は使用しない |

---

## 8. トラブルシューティング

| 症状 | 原因 | 対処 |
|---|---|---|
| `DATABASE_URL is required in production` | `NODE_ENV=production` で `DATABASE_URL` 未設定 | `.env` を確認 |
| `connection terminated` / `timeout` | Pooled 接続で advisory lock 等が不安定 | 検証スクリプトは Direct 接続を使用 |
| `certificate verify failed` | `DATABASE_SSL=require` で証明書検証失敗 | Neon の CA 証明書を信頼。`sslmode=require` を URL に追加 |
| `schema_migrations` が空 | `initDb` が `runMigrations` を呼んでいない | `dist/db.js` が最新か確認（`npm run build`） |
| `migration checksum mismatch` | ファイルの改行コードが変わった | `runMigrations` は LF 正規化済み。ファイルを LF で保存 |
| `FAIL: DATABASE_URL points to a POOLED host` | 検証スクリプトに `-pooler` ホストを指定した | Direct 接続文字列（`-pooler` なし）を使用 |
| `FAIL: PG_VERIFY_EXPECTED_HOST is not set` | 期待ホスト未設定（必須項目） | staging ブランチの Direct エンドポイントのホスト名を `PG_VERIFY_EXPECTED_HOST` に設定 |
| `FAIL: DATABASE_URL host does not match PG_VERIFY_EXPECTED_HOST` | 接続先が期待する staging エンドポイントと異なる | `PG_VERIFY_EXPECTED_HOST` と `DATABASE_URL` のホスト名を確認。staging ブランチの Connect 画面で接続文字列を取り直す |
| `!! cleanup issues:` / `leftover` | 検証用テーブル・migration 記録・テストユーザーが残存 | 出力された残存物を確認し、Direct 接続で手動削除（対象ブランチを Console で確認してから実行） |
| staging ブランチに `制作` のデータが複製された | Neon ブランチは作成時点の親データをコピーする | §3.2 の確認手順を実施。削除が必要なら §3.4 の手順（対象ブランチ確認＋保護者承認）に従う |

---

## 9. Phase A 完了条件

以下が全て完了したら Phase A 完了:

- [ ] `pg-staging-verify.mjs` が全項目 pass（実 PG）
- [ ] V-3〜V-6 の API レベル検証が pass
- [ ] V-7〜V-11 が pass または既知制約として文書化
- [ ] `docs/CLOUD_PHASE_A_READINESS.md` を「実DB検証完了」に更新

---

## 10. 関連ドキュメント

- `docs/CLOUD_PHASE_A_READINESS.md` — Phase A readiness・検証項目 V-1〜V-11
- `docs/CLOUD_MIGRATION_PLAN.md` — マイグレーション設計
- `docs/CLOUD_ACCOUNT_DESIGN.md` — アカウント機能設計・Phase A 残課題
- `auth-server/.env.example` — 環境変数リファレンス（Neon 接続の注意あり）
