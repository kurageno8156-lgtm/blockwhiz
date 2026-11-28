# BlockWhiz Auth Server — デプロイ準備ガイド

対象コミット: PR #2 `5964757`（`auth-server/` プロトタイプ + デスクトップOAuth仲介実装）
本書は**準備作業のみ**を対象とし、実際のデプロイ・外部接続は行わない。

## 1. デプロイ構成の調査結果

### Dockerfile
- `auth-server/Dockerfile`: マルチステージ（node:20-alpine build → runtime）
- `npm ci` → `tsc` → `npm prune --omit=dev` → 非root `node`ユーザーで実行
- `EXPOSE 8080`、`CMD node dist/index.js`（PID1としてgraceful shutdown対応）
- ビルド: `docker build -t craftmate-auth-server ./auth-server`
- 実行例: `docker run --env-file .env -p 127.0.0.1:8080:8080 craftmate-auth-server`

### 環境変数
- `auth-server/.env.example` に全変数のテンプレートあり（ダミー値のみ）
- 詳細は `AUTH-ENVIRONMENT-VARIABLES.md` を参照

### DB接続
- `DATABASE_URL` 設定時: 実PostgreSQL（`pg`/node-postgres）
- 未設定時: **PGlite**（組込みPostgreSQL WASM・開発/テスト専用）
- 本番では `DATABASE_URL` 必須（config.tsで起動拒否）
- `DATABASE_SSL=require` でTLS強制推奨

### Redis接続
- `REDIS_URL` 任意。未設定→メモリ内レート制限（単一インスタンスのみ）
- 設定済みで接続失敗→**フェイルクローズ**（ログイン等が503）
- 複数インスタンス・高可用性には必須

### ヘルスチェック
- `GET /ops/health` — 認証不要。DB ping + Redis状態を確認
- 本番では `{ ok: true/false }` のみ返却（内部構成を秘匿）
- Docker `HEALTHCHECK` やPaaSのヘルスチェックに使用可能

### DBマイグレーション
- `src/db.ts` の `SCHEMA` 定数に `CREATE TABLE IF NOT EXISTS` ×7テーブル＋`ALTER TABLE ... IF NOT EXISTS` ×2＋`CREATE [UNIQUE] INDEX IF NOT EXISTS`
- **冪等**（起動時に毎回実行しても安全）
- 専用マイグレーションツール（Flyway等）は不使用。スキーマ変更はSCHEMA定数の更新で対応
- 既存DBへの影響: `password_hash`カラム追加・`provider`カラム追加は`IF NOT EXISTS`で安全

### HTTPS・リバースプロキシ
- `AUTH_PUBLIC_URL` は `https://` 必須（`AUTH_DEV_INSECURE_HTTP=1`はloopback開発専用）
- `BIND_HOST=127.0.0.1` + 同一ホストのCaddy/Nginx等でTLS終端が推奨構成
- `TRUSTED_PROXY` でプロキシの信頼範囲を明示（`loopback`/`render`/IP・CIDR）
- セキュリティヘッダー: `X-Content-Type-Options`/`X-Frame-Options: DENY`/`Referrer-Policy: no-referrer`/`Cache-Control: no-store`/本番でHSTS

### CORS
- **CORSヘッダーなし** — auth-serverはサーバー間通信用。ブラウザからの直接呼出しは想定しない（デスクトップアプリのNode.js側が`fetch`で呼ぶ）
- デスクトップ側の呼出しは`CRAFTMATE_AUTH_URL`経由のserver-to-server通信のためCORS不要

### redirect URI
- Google OAuth: `${AUTH_PUBLIC_URL}/auth/oauth/callback/google` をGoogle Cloud Consoleに登録
- デスクトップ側redirectUri: `http://127.0.0.1:<port>/api/cloud/oauth/callback`（auth-serverの`isValidRedirectUri`でloopbackのみ許可）
- `craftmate://` カスタムスキームも許可（将来のデスクトップ直接連携用）

## 2. 安全性の確認結果

| 項目 | 状態 | 根拠 |
|---|---|---|
| Client Secretがクライアントに含まれない | ✅ | `GOOGLE_CLIENT_SECRET`はauth-server環境変数のみ。デスクトップ側コード・ビルド成果物に存在しない。`cloudAuth.ts`は`/auth/oauth/start`と`/auth/token`のみ呼び、シークレットを扱わない |
| トークンがログに出力されない | ✅ | auth-serverテスト「no secrets/tokens in logs」合格。`console.error`はエラーメッセージのみ。`audit_logs`にもトークン本体は保存しない（`token_hash`/`metadata`のみ） |
| HTTPS必須 | ✅ | `AUTH_PUBLIC_URL`が`https://`でないと起動拒否（`AUTH_DEV_INSECURE_HTTP=1`はloopback限定） |
| DB・Redisの外部公開回避 | ✅ | `DATABASE_URL`/`REDIS_URL`は接続文字列で指定。推奨はVPC内/同一Dockerネットワーク。`BIND_HOST=127.0.0.1`で外部からの直接アクセスを遮断 |
| 認証失敗時のレート制限 | ✅ | `ratelimit.ts`: 5回失敗で15分ロック。Redis設定時は共有・未接続時はフェイルクローズ（503）。`login_locked`/`token_reuse_detected`等をaudit記録 |
| 不正なリダイレクト拒否 | ✅ | `isValidRedirectUri`がloopback/`craftmate://`のみ許可。`INVALID_REDIRECT_URI`で拒否。Google側も登録済みredirect URIとの完全一致が必要 |
| DBバックアップ・復旧 | ⚠️ 手順要 | PostgreSQLの`pg_dump`またはPITR（WALアーカイブ）を推奨。`audit_logs`は削除しない設計（`purgeDeletedUsers`でも`user_id`をNULLにして証跡保持）。**具体的なバックアップスケジュール・復旧手順は運営側で策定が必要** |

## 3. Windowsアプリとの接続設計

### CRAFTMATE_AUTH_URLの設定方法
- **ユーザー側**: 認証情報の設定は不要。アプリは`CRAFTMATE_AUTH_URL`環境変数または設定ファイルでauth-serverのURLを知る
- **配布形態の選択肢**:
  - (a) 環境変数`CRAFTMATE_AUTH_URL=https://auth.example.com`をOS/ユーザー環境に設定
  - (b) `%LOCALAPPDATA%\CraftMate\`に設定ファイルを配置（現状は環境変数のみ対応 — 設定ファイル対応は今後の拡張）
  - (c) ビルド時に既定値を埋め込み（非推奨：URL変更時に再ビルドが必要）
- **推奨**: 運営がauth-serverをデプロイ後、ユーザーに`CRAFTMATE_AUTH_URL`の設定方法を案内。またはアプリの初回起動ウィザードでURL入力を求めるUIを追加検討

### auth-server停止時の挙動
- `cloudAuthConfigured()`は`CRAFTMATE_AUTH_URL`の形式のみ検証（疎通確認はしない）
- auth-server停止中: `/api/cloud/*`エンドポイントは`apiRequest`のfetchがタイムアウト（15秒）または接続拒否→`cloudErrorMessage`で「認証サービスが一時的に利用できません」等を返す
- **ローカルログイン・内部アカウントは完全に独立**しており影響なし
- OAuth開始（`/api/cloud/oauth/start`）も同様にエラー応答。進行中のpendingOAuthは10分TTLで自動削除

### Googleログイン開始から完了までの通信経路
```
[デスクトップアプリ]                     [auth-server]                    [Google]
      |                                      |                              |
      |-- POST /api/cloud/oauth/start ------->|                              |
      |   (redirectUri=127.0.0.1:port/...)    |-- POST /auth/oauth/start --->|
      |                                       |   (state, PKCE, nonce発行)   |
      |<-- authUrl (Google認証URL) -----------|                              |
      |                                       |                              |
      |-- window.open(authUrl) --------------------------------------------->|
      |                                                          ユーザー認証 |
      |<-- GET /auth/oauth/callback/google?code&state -------------------------|
      |                                       |-- Google token交換 ---------->|
      |                                       |   (Client Secret使用・サーバー側)
      |                                       |-- id_token検証 (JWKS+nonce)   |
      |                                       |-- ユーザー解決/作成           |
      |                                       |-- ワンタイムコード発行        |
      |<-- 302 redirect to 127.0.0.1:port/...?code=otc_xxx&state=yyy ---------|
      |                                       |                              |
      |-- GET /api/cloud/oauth/callback?code&state                           |
      |   (pendingOAuth照合・state検証)         |                              |
      |-- POST /auth/token {code, PKCE verifier}                              |
      |                                       |-- OTC消費+PKCE検証           |
      |                                       |-- Access/Refresh Token発行   |
      |<-- tokens (accessToken, refreshToken) |                              |
      |-- saveCloudSessionForLogin (AES-256-GCM暗号化してintegrations DB)     |
```

### Windowsアプリの更新方法
- auth-server側の更新はサーバー側で実施（デスクトップアプリの再インストール不要）
- デスクトップアプリ側の更新は既存のインストーラー（`BlockWhiz-Setup-x.x.x.exe`）で実施
- `CRAFTMATE_AUTH_URL`が変更になった場合: ユーザーの環境変数更新が必要（または設定ファイル対応の実装後はファイル更新）

### 既存ユーザーへの影響
- **ローカルアカウント（`local_users`）**: 完全に無関係。影響なし
- **既存の直接OAuth連携（integrations）**: `oauth-clients.json`/環境変数で設定済みの場合は引き続き動作。クラウドOAuthとは別系統
- **既存のクラウドアカウント（`__cloud_auth_session`）**: email/passwordでのクラウドログインは変更なし。OAuth経由で新規ログインした場合も同じセッション保存先を使用
- **DB互換性**: auth-serverのDBスキーマは`CREATE TABLE IF NOT EXISTS`+`ALTER TABLE IF NOT EXISTS`で冪等。既存DBに影響なし

## 4. デプロイチェックリスト

`AUTH-DEPLOYMENT-CHECKLIST.md` を参照。

## 5. 未解決の問題・要確認事項

| 項目 | 内容 | 対応 |
|---|---|---|
| **CRAFTMATE_AUTH_URLの配布方法** | ユーザーが環境変数を設定する必要があるか、アプリ内設定UIが必要か | 運営判断。環境変数案内 or アプリ内URL入力画面の実装検討 |
| **auth-serverのドメイン・ホスティング** | `AUTH_PUBLIC_URL`に使うドメインとホスティング先（VPS/Render/Railway等）の決定 | 運営判断。Google OAuthクライアントのリダイレクトURI登録に必要 |
| **Google OAuthクライアントの種類** | 「ウェブアプリケーション」型で`{AUTH_PUBLIC_URL}/auth/oauth/callback/google`を登録 | Google Cloud Consoleでの作業（運営側） |
| **メール送信ドメイン** | `MAIL_FROM`のドメインとResendでのDNS認証（SPF/DKIM） | ドメイン取得・DNS設定（運営側） |
| **DBバックアップ戦略** | PostgreSQLのバックアップ頻度・保持期間・復旧手順 | 運営側で策定。`pg_dump`cronまたはマネージドDBの自動バックアップ |
| **Redis冗長化** | 単一Redis障害時の挙動（フェイルクローズでログイン不可） | マネージドRedis（ElastiCache/Upstash等）またはRedis Sentinel構成を検討 |
| **監視・アラート** | `/ops/health`を使った死活監視、`audit_logs`の異常検知 | 運営側で監視基盤を構築 |
| **法的・プライバシーポリシー** | auth-serverが保持する個人情報（email, IP, UA）の取り扱い | `PRIVACY.md`の更新または別途プライバシーポリシーの策定 |

## 6. デプロイ可否の評価

**技術的にはデプロイ可能**。Dockerfile・環境変数テンプレート・ヘルスチェック・冪等マイグレーション・テストスイート（93件合格）が揃っている。

**ただし以下は運営側の準備が必要**:
1. ドメイン取得とDNS設定
2. Google Cloud ConsoleでのOAuthクライアント作成
3. PostgreSQL・Redisのプロビジョニング
4. Resendアカウント作成と送信ドメイン認証
5. JWT鍵ペアの生成と安全な保管
6. `CRAFTMATE_AUTH_URL`のユーザーへの配布方法の決定

これらが揃えば、デスクトップアプリのユーザーは`oauth-clients.json`を作成することなくクラウドログインを利用できる。
