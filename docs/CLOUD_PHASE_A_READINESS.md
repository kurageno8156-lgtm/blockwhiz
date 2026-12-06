# Phase A 事前準備レビュー — auth-server 実DB検証 readiness

> 目的: 既存 auth-server が PostgreSQL / Redis の実環境検証に進める状態かを、ローカルのコードとテストだけで確認する。
> 対象: `auth-server/`（main `7fe329c`）、`docs/CLOUD_MIGRATION_PLAN.md` の Phase A 計画
> 方法: 読み取り専用レビュー＋ローカルテスト実行（外部サービス接続なし・PGlite/モックのみ）
> 実施日: 本レビュー実施時点
>
> **v2 更新（`fix/phase-a-migrations` ブランチ）**: レビューで見つかった未解決課題2件を修正済み。
> - `schema_migrations` マイグレーション管理を実装（`auth-server/migrations/` + `runMigrations()`）
> - phaseb.test.mjs の異常終了を修正（shutdown タイマーの unref 問題）
> 詳細は §12「修正内容」を参照。

---

## 総合判定

**準備完了（ローカル検証範囲）— 実DB検証はステージング環境準備後に着手可能**

auth-server のコードは本番運用を意識した作りで、fail-closed の設定検証・トークンローテーション・監査ログ等は実装・テスト済み。v2 時点でレビュー指摘の未解決課題は解消:

1. ~~マイグレーション管理機構がない~~ → **`schema_migrations` + マイグレーションランナーを実装済み**（`fix/phase-a-migrations`）
2. ~~phaseb テストがローカルで途中終了する~~ → **原因特定・修正済み**（shutdown タイマーの `unref` により `server.close` コールバック未到達→`process.exit(1)` が先に発火していた。タイマーを tracked 化して `clearTimeout`）
3. 実 managed PostgreSQL/Redis での結合実績がゼロ（計画通り Phase A で検証する対象 — 引き続き未検証）

---

## 1. 起動・設定・依存関係（確認済み）

### 確認済み事実

| 項目 | 状態 | 根拠 |
|---|---|---|
| 必須 env の fail-closed | ✅ | `config.ts`: `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` は `req()` で全環境必須（開発でもダミー値が必要）。`DATABASE_URL`/`AUTH_JWT_*`/`BIND_HOST` は `NODE_ENV=production` で必須・未設定時は起動拒否 |
| `AUTH_PUBLIC_URL` の https 強制 | ✅ | https 必須。`AUTH_DEV_INSECURE_HTTP=1` は loopback のみ許可（本番誤用を防止） |
| `TRUSTED_PROXY` 検証 | ✅ | 不正値は起動拒否。`render` は他値と併用不可 |
| `MAIL_PROVIDER` 検証 | ✅ | `mock`/`resend` のみ。本番で `mock` は起動拒否。`RESEND_API_KEY`/`MAIL_FROM` 形式検証あり |
| DB 接続失敗時 | ✅ | `initDb()` が例外を投げ起動中止（テスト「unreachable DATABASE_URL → safe startup abort」で検証済み） |
| Graceful shutdown | ✅ | SIGTERM/SIGINT で server.close→DB/Redis close、10秒猶予で強制終了（テスト済み） |
| 依存関係 | ✅ | `npm ci` 成功。`@electric-sql/pglite`, `express`, `jose`, `ioredis`, `pg`, `resend` 等。`npm test` = build + 4テストファイル |
| エントリーポイント | ✅ | `src/index.ts` が `start()` を実装。`isMain` 判定で直接実行時のみ起動 |

### 注意点

- **`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` が開発時も必須**: ローカル起動・テストにはダミー値が必要（テストは `test-google-client-id` 等を設定済み）。実 Google OAuth を使わない検証ではダミーで十分。
- `DATABASE_SSL` の既定は本番 `require`・開発 `prefer`。Neon/Supabase は `require` で問題ないが、証明書検証（`rejectUnauthorized`）の挙動は実接続時に要確認。

---

## 2. PostgreSQL スキーマとマイグレーション管理（確認済み＋ギャップ）

### 現状のスキーマ（v2: `migrations/001_initial_schema.sql` へ移管済み）

v1 では `db.ts` 内インライン SCHEMA だったが、v2 で `auth-server/migrations/001_initial_schema.sql`（既存 SCHEMA をそのまま移管・内容変更なし）+ `schema_migrations` 管理テーブルに移行。`initDb()` は `runMigrations()` を呼び、未適用バージョンのみを順に適用する。

| テーブル | 目的 | 状態 |
|---|---|---|
| `users` | アカウント本体（email非UNIQUE・credential email のみ一意index） | ✅ 実装済み |
| `external_identities` | OAuth プロバイダ↔ユーザー紐付け | ✅ |
| `sessions` | Refresh Token ファミリー・履歴・失効管理 | ✅ |
| `oauth_flows` / `oauth_codes` | OAuth state/code・第2PKCE | ✅ |
| `email_tokens` | メール確認・パスワードリセット（ハッシュのみ保存） | ✅ |
| `audit_logs` | 監査証跡 | ✅ |

### ギャップ（Phase A 前に対応が必要）

| # | 問題 | 影響 | v2 状態 |
|---|---|---|---|
| G-1 | ~~`schema_migrations` テーブルがない~~ | 適用済みバージョンを追跡できず、再実行の安全性・ロールバックが担保されない | ✅ **解消**: `schema_migrations` + `runMigrations()` 実装済み（§12） |
| G-2 | ~~SCHEMA は `CREATE TABLE IF NOT EXISTS` の冪等定義のみ~~ | 変更履歴・適用順序の管理がない | ✅ **解消**: `migrations/NNN_name.sql` のバージョン管理＋sha256 checksum 検証に移行 |
| G-3 | `sync_settings`・`export_jobs` テーブルは**未作成** | Phase B/D の前提。Phase A では auth-server 既存スキーマのみ検証 | ⏳ Phase B/D で `002_*.sql` として追加予定（枠組みは整備済み） |

### マイグレーション再実行安全性

- **v2**: `runMigrations()` が `schema_migrations` を参照し、未適用バージョンのみを `BEGIN…COMMIT` トランザクション内で適用。適用済みファイルの sha256 checksum が変わっていれば起動時にエラー（改ざん検知）。失敗時はロールバック＋バージョン未記録。同時起動は `pg_advisory_xact_lock`（pg ドライバ）で直列化。PGlite は単一コネクションのためロック不要
- **実 PG での懸念**: `CREATE INDEX IF NOT EXISTS`・`ALTER TABLE ... IF NOT EXISTS` は PostgreSQL 9.6+ でサポート。`gen_random_uuid()` は PG13+ で組み込み（PG12 以下は `pgcrypto` 拡張が必要 — Neon/Supabase は PG15+ なので問題なし）
- **PGlite 注意点**: `pglite.query()` は prepared statement のため複数文 SQL を受け付けない → マイグレーション SQL は `t.exec()`（`pglite.exec`）で実行するよう実装済み

---

## 3. DB 接続失敗時の挙動（確認済み）

| シナリオ | 現状の挙動 | 検証状況 |
|---|---|---|
| 起動時に DB 未到達 | `initDb()` が例外 → `start()` が reject → `process.exit(1)` | ✅ テスト済み（「unreachable DATABASE_URL → safe startup abort」） |
| 起動後に DB 障害 | `query()` が例外を投げる → Express のエラーハンドラで 500。**グレースフルな劣化（読み取り専用モード等）はない** | ⚠️ 未検証（実 PG 障害時の挙動は要確認） |
| DB 復旧後 | 接続プール（`max:10`, `connectionTimeoutMillis:10000`）が自動再接続を試行 | ⚠️ 未検証（node-postgres の再接続挙動は実接続時に確認） |

**Phase A での検証項目**: V-10（DB フェイルオーバー）で実際の切断・復旧を確認。

---

## 4. Redis なしで動作する条件・複数インスタンスでの必要性（確認済み）

### Redis なしで動作する条件

| 条件 | 動作 |
|---|---|
| `REDIS_URL` 未設定 | メモリ内レート制限で動作（`ratelimit.ts` の mem 実装）。開発・単一インスタンスで十分 |
| `REDIS_URL` 設定・接続成功 | Redis 実装で動作（インスタンス間で共有） |
| `REDIS_URL` 設定・接続失敗 | **fail-closed**：認証系 API が `unavailable` → 503 `AUTH_UNAVAILABLE` で全拒否（テスト済み） |

### 複数インスタンスで Redis が必要になる機能

| 機能 | Redis なし（単一inst） | Redis あり（複数inst） |
|---|---|---|
| ログイン試行レート制限 | インスタンス内のみ有効 | **インスタンス間で共有**（必須） |
| jti 失効リスト（将来） | メモリのみ | 共有可能 |
| セッション管理 | DB が正本（Redis 不要） | 同じ |
| キャッシュ | なし | あり |

**結論**: Phase A のステージング検証は**単一インスタンス＋Redis なし**で十分。スケールアウト時に Upstash 等を追加（`CLOUD_MIGRATION_PLAN.md` §4）。

---

## 5. トークン・セッションの保存と失効（確認済み）

| 項目 | 実装 | 検証状況 |
|---|---|---|
| Access Token | RS256 JWT・`kid` 付き・`iss`/`aud`/`exp` 検証。TTL 既定600秒 | ✅ テスト済み |
| Refresh Token | `rfr_` + 32byte乱数・SHA-256ハッシュのみ DB 保存。ファミリー単位ローテーション | ✅ テスト済み |
| 再利用検知 | 旧トークン再利用でファミリー全失効・`token_reuse_detected` 監査ログ | ✅ テスト済み |
| ログアウト | 単一セッション失効 `/auth/logout`・全失効 `/auth/logout-all` | ✅ テスト済み |
| パスワード変更/リセット | 全セッション失効 | ✅ テスト済み |
| アカウント削除 | `deleted_at` 設定→`ACCOUNT_PURGE_DAYS`（既定30日）後に物理削除。関連行 CASCADE・audit_logs は user_id NULL 化で証跡保持 | ✅ テスト済み |
| **jti denylist** | **未実装**。Access Token は exp まで有効（最大10分） | ⚠️ 設計書 §3.3 で明記済み・実装は未着手 |
| デスクトップ側保存 | `integrations` テーブルに AES-256-GCM 暗号化（`cloudAuth.ts`） | ✅ 実装済み |

---

## 6. 既存テストの不足箇所・ローカル実行結果

### ローカルテスト実行結果（本レビューで実施）

| テストファイル | 結果 | 備考 |
|---|---|---|
| `tests/auth.test.mjs` | **45/45 pass** | OAuth モック・登録/ログイン/リセット/削除・レート制限・秘密情報非漏洩を網羅 |
| `tests/phaseb.test.mjs` | **11/11 pass（v2 で修正）** | v1 ではテスト9付近で異常終了。原因は shutdown の強制終了タイマーが `unref` されており、`server.close` コールバック到達前に `process.exit(1)` が発火していたこと。タイマーを tracked 化・`clearTimeout` で正常終了に修正（§12） |
| `tests/render-ip.test.mjs` | **16/16 pass** | TRUSTED_PROXY・IP 判定 |
| `tests/resend.test.mjs` | **21/21 pass** | メール送信モック |
| `tests/migrations.test.mjs` | **6/6 pass（v2 で追加）** | マイグレーション適用・冪等再実行・既存データ保持・失敗時ロールバック・checksum 不一致検出・並行実行の安全性 |

### テストの不足箇所

| # | 不足 | 影響 |
|---|---|---|
| T-1 | **実 managed PostgreSQL での結合テストがゼロ** | node-postgres ドライバ経路・`FOR UPDATE`/トランザクション/JSONB の実動作が未検証。PGlite と実 PG の差異（型・SQL 方言・接続プール）が不明 |
| T-2 | **実 Redis での結合テストがゼロ** | Redis 実装経路（`redisCheck`/`redisFail`/`redisClear`）は未検証。fail-closed はモックで確認済みだが実接続は未検証 |
| T-3 | ~~**phaseb テストの異常終了**~~ | ✅ 解消（§12）。ローカル Windows で修正後 11/11 pass・CI 相当の再現性確認は PR のチェックで担保 |
| T-4 | **`/sync/*`・`/account/export` のテストがない** | 未実装のため当然。Phase B/D で追加 |
| T-5 | **大規模データ・長時間稼働のテストがない** | `token_history` の肥大化・`oauth_flows`/`oauth_codes`/`email_tokens` の期限切れレコード蓄積・`audit_logs` の増大への対策（パージジョブ等）が未検証 |
| T-6 | **同時実行・負荷テストがない** | 接続プール `max:10` の妥当性・デッドロック・スロークエリが未検証 |

---

## 7. 実DB検証に必要な環境・テストケース

### 必要な環境（外部サービス登録が必要・今回は未実施）

| 項目 | 候補 | 用途 |
|---|---|---|
| PostgreSQL | Neon / Supabase 無料枠 | `DATABASE_URL` で接続。ステージング用 |
| Redis（任意） | Upstash 無料枠 | `REDIS_URL` で接続。単一inst なら省略可 |
| メール | Resend 無料枠 or モック | `MAIL_PROVIDER=resend` で実メール送信テスト |
| ドメイン/HTTPS | ステージング用サブドメイン or 一時URL | `AUTH_PUBLIC_URL` は https 必須（開発は `AUTH_DEV_INSECURE_HTTP=1` で loopback のみ可） |
| JWT鍵 | `AUTH_JWT_PRIVATE_KEY_PEM`/`AUTH_JWT_PUBLIC_KEY_PEM` | 本番モードでは必須。生成手順は `AUTH_SERVER_PRODUCTION.md` 参照 |

### Phase A 検証テストケース（`CLOUD_MIGRATION_PLAN.md` §3 の V-1〜V-11 を具体化）

| # | テストケース | 前提 | 期待結果 |
|---|---|---|---|
| V-1 | 実 PG 接続・起動 | `DATABASE_URL` 設定・`NODE_ENV=production`・JWT鍵設定 | `/ops/health` が `db: ok`・全テーブル作成・`schema_migrations` 記録 |
| V-2 | マイグレーション冪等性 | V-1 後に再起動 | `schema_migrations` に変化なし・エラーなし |
| V-3 | 登録→ログイン→`/auth/me` | V-1 | 200 応答・ユーザー情報取得 |
| V-4 | Refresh ローテーション＋再利用検知 | V-3 | 2回 refresh 成功・旧トークン再利用で `token_reuse_detected`・ファミリー失効 |
| V-5 | パスワードリセット | V-3・`MAIL_PROVIDER=resend` | メール送信・トークンでパスワード変更・全セッション失効 |
| V-6 | アカウント削除 | V-3 | `deleted_at` 設定・`ACCOUNT_PURGE_DAYS` 後に物理削除・CASCADE 確認 |
| V-7 | 同時実行 | 10並列で login/refresh | デッドロックなし・接続プール枯渇なし |
| V-8 | 実 Redis 接続（任意） | `REDIS_URL` 設定 | `redisStatus()='ready'`・レート制限が Redis 実装で動作 |
| V-9 | Redis 障害 | Redis 停止後に login | 503 `AUTH_UNAVAILABLE`（fail-closed） |
| V-10 | DB フェイルオーバー | DB 一時停止→復旧 | エラー応答・復旧後に自動復帰 |
| V-11 | バックアップ/リストア | `pg_dump` → 別環境リストア | データ整合性確認 |

---

## 8. ローカルだけで安全に検証できる範囲

外部サービス接続なしで実施可能な検証（本レビューで一部実施済み）:

| 検証 | 方法 | 状態 |
|---|---|---|
| 全 API エンドポイントの正常/異常系 | `tests/auth.test.mjs`（PGlite + モックIdP） | ✅ 45/45 pass |
| 本番設定の fail-closed | `tests/phaseb.test.mjs`（環境変数検証） | ✅ 11/11 pass（v2 で修正） |
| TRUSTED_PROXY/IP 判定 | `tests/render-ip.test.mjs` | ✅ 16/16 pass |
| メール送信モック | `tests/resend.test.mjs` | ✅ 21/21 pass |
| マイグレーション管理 | `tests/migrations.test.mjs`（PGlite） | ✅ 6/6 pass（v2 で追加） |
| DB スキーマの冪等性 | PGlite で `initDb()` を複数回実行 | ✅ テストで暗黙的に検証済み（migrations.test.mjs で明示的にも検証） |
| Graceful shutdown | SIGTERM/SIGINT | ✅ テスト済み |
| トークンローテーション・再利用検知 | `tests/auth.test.mjs` | ✅ テスト済み |
| **実 PG 固有の SQL 方言差異** | PGlite は PostgreSQL 互換だが完全ではない | ❌ ローカルでは不可能（実接続が必要） |
| **実 Redis のコマンド互換性** | ioredis の実接続が必要 | ❌ ローカルでは不可能 |
| **ネットワーク・TLS・レイテンシ** | 実環境が必要 | ❌ ローカルでは不可能 |

---

## 9. 実DB検証前に必要な修正・対応

| 優先度 | 項目 | 内容 | v2 状態 |
|---|---|---|---|
| **高** | ~~`schema_migrations` 導入~~ | `CLOUD_MIGRATION_PLAN.md` §2 の設計を実装 | ✅ **解消**（§12） |
| **高** | ~~phaseb テスト異常終了の調査~~ | ローカルで再現。原因特定・修正 | ✅ **解消**（§12） |
| **中** | `sync_settings`/`export_jobs` テーブル | Phase B/D で追加。Phase A では不要だが、マイグレーション枠組みがあれば同時に定義可能 | ⏳ Phase B/D |
| **中** | jti denylist の要否判断 | Access Token 最大10分有効を許容するか、denylist を実装するか（設計書 §3.3） | ⏳ 未着手（判断事項） |
| **低** | `token_history`/`oauth_flows`/`email_tokens` のパージ | 長期運用での肥大化対策。`purgeDeletedUsers` はあるが期限切れレコードの定期削除は未実装の可能性（要確認） | ⏳ 未着手 |

---

## 10. 保護者などの確認が必要な作業

Phase A（インフラ検証）自体は法的判断を必要としないが、以下は**実ユーザー公開前に保護者・専門家の確認が必要**:

| 項目 | 確認者 | タイミング |
|---|---|---|
| 対象年齢（13歳以上か16歳以上か） | 法律専門家 | Phase F 前 |
| 保護者同意フローの要否・方法 | 法律専門家 | Phase F 前 |
| プライバシーポリシー・利用規約の文言 | 法律専門家 | Phase F 前 |
| 各対象国の児童オンライン保護法への対応 | 法律専門家 | Phase F 前 |
| GDPR のデータポータビリティ・削除権対応範囲 | 法律専門家 | Phase F 前 |

Phase A のステージング検証は**テストユーザーのみ**で実施し、実ユーザーデータ・未成年者データは扱わない。

---

## 11. 結論

### 準備完了

- auth-server の起動・設定・依存関係・fail-closed 設計
- 既存スキーマ（users/sessions/oauth_*/email_tokens/audit_logs）の**マイグレーション管理下での**冪等な作成（v2）
- トークンローテーション・再利用検知・監査ログ
- Redis なしでの動作（メモリレート制限）
- Graceful shutdown・セキュリティヘッダ
- PGlite/モックによる API の包括的テスト（**45+11+16+21+6 = 99 pass**、v2）

### 準備未完了

- **実 managed PostgreSQL/Redis での結合実績ゼロ** — Phase A の目的そのもの
- **実 PG 固有の SQL 方言・型・接続プール挙動が未検証**
- **ステージング環境が未準備** — Neon/Supabase DB・JWT鍵・`AUTH_PUBLIC_URL`（https）が必要

### 実DB検証前に必要な修正

1. ~~`schema_migrations` テーブルとマイグレーションランナーの実装~~ → **v2 で完了**
2. ~~phaseb テスト異常終了の調査・修正~~ → **v2 で完了**
3. **ステージング環境の準備**（Neon/Supabase DB・JWT鍵・`AUTH_PUBLIC_URL`）— 外部サービス登録が必要なため別途実施

### 外部サービスを使わずに実施できるテスト

- `npm test`（auth-server）— **全99テスト pass**（v2・phaseb 修正後）
- PGlite でのスキーマ冪等性・トランザクション・JSONB の動作確認
- 設定バリデーション・fail-closed の全パターン
- モックIdP/メールでの E2E

### 保護者などの確認が必要な作業

- 対象年齢・保護者同意・プライバシーポリシー・利用規約・各国法対応（Phase F 前・法律専門家）

**未検証の項目を検証済みとして扱っていません。** 実 PG/Redis 接続・ネットワーク・TLS・負荷・長期稼働は全て未検証です。

---

## 12. 修正内容（v2・`fix/phase-a-migrations` ブランチ）

### 12.1 phaseb.test.mjs 異常終了の修正

**再現手順**: `cd auth-server && node tests/phaseb.test.mjs` — テスト9「valid TRUSTED_PROXY=loopback → server starts」付近で、`node --test` のサマリー行なしにプロセスが exit 1 で終了（v1・修正前）。

**原因**: `src/index.ts` の `shutdown()` が `setTimeout(() => process.exit(1), 10000).unref()` で強制終了タイマーを仕掛けていたが、タイマー ID を保持していなかった。`server.close()` のコールバックがタイマー発火前に完了しても `clearTimeout` されず、unref 済みタイマーがイベントループの残存ハンドルと相互作用して、テストの `await` 解決前に `process.exit(1)` が先に発火していた。子プロセスを多数 spawn する phaseb テストでのみ再現（タイミング依存）。

**修正**: タイマーを変数に保持し `shutdown()` 完了時に `clearTimeout`。10秒猶予の強制終了機能自体は維持（`server.close` がハングした場合の安全弁として必要）。`src/index.ts` のみの最小変更。

**検証**: 修正後 `node tests/phaseb.test.mjs` を複数回実行し **11/11 pass**・サマリー正常出力を確認。`npm test` 全件（auth 45 + phaseb 11 + render-ip 16 + resend 21 + migrations 6 = **99 pass**）で他テストへの影響なし。

### 12.2 schema_migrations マイグレーション管理の実装

`docs/CLOUD_MIGRATION_PLAN.md` §2 の設計に従い実装:

| 項目 | 実装 |
|---|---|
| マイグレーションファイル | `auth-server/migrations/NNN_name.sql`（`\d{3,}_.+\.sql` 形式）。`001_initial_schema.sql` に既存 SCHEMA をそのまま移管（内容変更なし・既存6テーブルと完全互換） |
| 適用済み記録 | `schema_migrations` テーブル（version/name/checksum/applied_at）。`initDb()` 時に自動作成 |
| 未適用分のみ実行 | `runMigrations()` が `schema_migrations` を参照し未適用バージョンのみをバージョン昇順で適用 |
| トランザクション/ロールバック | 各マイグレーションを `BEGIN…COMMIT` で包む。失敗時はロールバック＋バージョン未記録（migrations.test.mjs で実証） |
| checksum 検証 | 適用済みファイルの sha256 と記録値を照合。不一致は起動時エラー（ファイル改ざん・順序入れ替え検知） |
| 同時実行安全性 | pg ドライバは `pg_advisory_xact_lock(727001)` で直列化。PGlite は単一コネクションで直列実行のため不要。適用失敗時に version 重複で落ちた場合は「他プロセスが先に適用した」とみなしてスキップ（競合レース対応） |
| PGlite 対応 | `pglite.query()` は prepared statement で複数文不可のため、マイグレーション SQL は `exec()`（`pglite.exec`）経路を使用。`tx()` に `exec` を追加 |
| Docker 対応 | `Dockerfile` runtime stage に `COPY migrations ./migrations` を追加（`dist/` から `../migrations` で参照） |

**追加テスト**: `tests/migrations.test.mjs`（6件・全 pass）— 初回適用・冪等再実行・既存データ保持・失敗ロールバック・checksum 不一致検出・並行実行の二重適用防止。

### 12.3 未解決リスク（v2 時点）

| リスク | 内容 | 対応時期 |
|---|---|---|
| 実 PG でのマイグレーション未検証 | `pg_advisory_xact_lock`・トランザクション・checksum は PGlite で検証済みだが、実 PostgreSQL での動作は未検証 | Phase A V-1/V-2 |
| advisory lock キーの固定値 | `727001` は auth-server 専用。他サービスと DB を共有する場合は衝突しない値を選ぶこと | Phase A で確認 |
| マイグレーションのダウン（ロールバック SQL） | 未実装。`CLOUD_MIGRATION_PLAN.md` の設計ではロールバックは「前バージョンへの手動復元」方針 | 必要時に個別対応 |
| 既存デプロイからの移行 | 現行 `db.ts` は SCHEMA を毎回 `exec` していた。v2 適用後、既存 DB では `schema_migrations` が空→`001` が「未適用」と判定され実行されるが、`IF NOT EXISTS` で冪等のため安全（checksum は新規記録） | Phase A V-2 で確認 |
