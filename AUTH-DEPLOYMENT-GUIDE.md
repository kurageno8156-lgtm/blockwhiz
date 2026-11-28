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

### CRAFTMATE_AUTH_URLの配布方式（実装済み: `auth-server.json` 同梱方式）

**採用方式**: ビルド時に公開Auth Server URLを`auth-server.json`としてアプリに同梱する。

- `auth-server.json` = `{"authUrl":"https://auth.example.com"}` 形式。**公開情報のみ**（秘密情報は含めない）
- `cloudAuth.ts`の`authBaseUrl()`は以下の優先順位でURLを解決:
  1. 環境変数`CRAFTMATE_AUTH_URL`（最優先・上級者向け上書き）
  2. `auth-server.json`（ビルド時同梱・ペイロードルート）
  3. いずれも無効 → クラウド認証無効（ローカルログインのみ）
- **ユーザーは環境変数もoauth-clients.jsonも設定不要**。インストールするだけでクラウドログインが有効になる
- `build-release.sh`と`installer/Build-Release.ps1`の両方でペイロードに同梱済み
- **リリース手順**: auth-serverのドメイン確定後、`auth-server.json`の`authUrl`を実URLに更新してからビルド
- URL変更時はアプリの再ビルド・再配布が必要（環境変数での上書きは可能）
- 既存のWindowsインストーラー（NSIS）との互換性: `extraResources`でペイロード全体を同梱するため追加設定不要。`installer.nsh`の共存保護にも影響なし

#### 動作確認済み（ローカルテスト）
- `auth-server.json`にURLあり → `cloudAuthConfigured()=true`
- `auth-server.json`空 + 環境変数あり → `cloudAuthConfigured()=true`（環境変数優先）
- 両方なし → `cloudAuthConfigured()=false`（クラウド無効・ローカルログインのみ）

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
- `auth-server.json`の`authUrl`が変更になった場合: アプリの再ビルド・再配布が必要（ユーザー環境変数`CRAFTMATE_AUTH_URL`での上書きは可能）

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
| ~~CRAFTMATE_AUTH_URLの配布方法~~ | **解決済み**: `auth-server.json`をビルド時同梱（公開情報のみ）。ユーザー設定不要 | リリース時に`auth-server.json`の`authUrl`を実URLに更新 |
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
6. ~~`CRAFTMATE_AUTH_URL`のユーザーへの配布方法の決定~~ → **解決済み**（`auth-server.json`同梱方式・実装済み）

これらが揃えば、デスクトップアプリのユーザーは`oauth-clients.json`を作成することなくクラウドログインを利用できる。

## 7. Redis運用要件（明確化）

| 質問 | 回答 |
|---|---|
| Redisは本番で必須か | **必須ではないが強く推奨**。未設定でも起動・動作するが、レート制限がメモリ内実装になり**単一インスタンスのみ有効**。複数インスタンス構成では実質無効化されるためRedis必須 |
| Redis停止時に何が停止するか | `REDIS_URL`設定済みでRedisに接続できない場合、`ratelimit.ts`は`'unavailable'`を返し**フェイルクローズ**：ログイン・登録・パスワードリセット等の認証系エンドポイントが503で拒否される。**OAuth開始・トークン発行・ヘルスチェックは影響なし**（レート制限はログイン系のみ） |
| フェイルクローズの対象 | `checkLoginLimit`を呼ぶエンドポイント：`/auth/login`、`/auth/register`、`/auth/password/reset/*`、`/auth/email/verify/*`等。**意図的設計**：メモリへの静かなフォールバックは行わず、複数インスタンスで制限が無効化されるのを防ぐ |
| 復旧後の動作 | Redis復旧後、`redisStatus()`が`'ready'`に戻れば自動的にレート制限が再有効化。メモリ内の失敗カウンタはRedis側に残っていないため、Redis停止中の試行はカウントされない（フェイルクローズで拒否されるため実害なし） |
| Redisなしで安全に運用できるか | **単一インスタンス・低トラフィックなら可能**。ただし：(a) レート制限がプロセス再起動でリセット、(b) 複数インスタンスでは各プロセス独立の緩い制限、(c) ブルートフォース耐性が低下。**本番推奨はRedis設定** |

## 8. PostgreSQLバックアップ・復旧

### 自動バックアップ
- **マネージドDB推奨**: RDS/Cloud SQL/Neon等の自動バックアップ（PITR含む）を利用
- **セルフホストの場合**: `pg_dump`をcronで定期実行
  ```bash
  # 例: 毎日03:00にフルバックアップ
  0 3 * * * pg_dump "$DATABASE_URL" | gzip > /backup/auth-$(date +\%Y\%m\%d).sql.gz
  ```
- **保持期間**: 日次7日分 + 週次4週分 + 月次12ヶ月分を推奨
- **バックアップ対象**: `users`, `external_identities`, `sessions`, `oauth_flows`, `oauth_codes`, `email_tokens`, `audit_logs`の全テーブル

### 復元手順
1. auth-serverを停止（`docker stop`またはPaaSのスケール0）
2. 既存DBをリネームまたは別DBを作成
3. バックアップからリストア:
   ```bash
   gunzip -c /backup/auth-YYYYMMDD.sql.gz | psql "$DATABASE_URL"
   ```
   または `pg_restore`（カスタムフォーマットの場合）
4. auth-serverを起動し `/ops/health` で `{ ok: true }` を確認
5. 主要機能の動作確認（ログイン・OAuth・メール送信）

### データ保持期間
| データ | 保持期間 | 備考 |
|---|---|---|
| `users`（アクティブ） | 無期限 | ユーザーが削除するまで |
| `users`（削除済み） | `ACCOUNT_PURGE_DAYS`（既定30日） | 物理削除。`audit_logs`は`user_id=NULL`で証跡保持 |
| `sessions` | `REFRESH_TOKEN_TTL_SECONDS`（既定30日）+ 失効 | 期限切れ・失効済みは`purgeDeletedUsers`で削除 |
| `oauth_flows`/`oauth_codes` | `OAUTH_FLOW_TTL_SECONDS`/`ONE_TIME_CODE_TTL_SECONDS` | 期限切れは自動削除（`used_at`/`expires_at`インデックス） |
| `email_tokens` | `EMAIL_TOKEN_TTL_SECONDS`/`PASSWORD_RESET_TOKEN_TTL_SECONDS` | 同上 |
| `audit_logs` | **無期限**（要容量管理） | 監査証跡のため削除しない設計。容量が問題になればパーティションまたは古いレコードのアーカイブを検討 |

### 障害時の復旧手順
| 障害 | 影響 | 復旧手順 |
|---|---|---|
| auth-serverプロセス停止 | クラウド認証不可（ローカルログインは影響なし） | プロセス再起動。`docker restart`またはPaaSの再デプロイ |
| PostgreSQL停止 | `/ops/health`が503。全APIがエラー | DB復旧後にauth-server再起動。接続プールは自動再接続 |
| Redis停止 | ログイン系が503（フェイルクローズ）。OAuth/トークン発行は影響なし | Redis復旧後に自動復帰。緊急時は`REDIS_URL`を空にして再起動（レート制限がメモリ内に切替・非推奨） |
| JWT鍵紛失 | 既存トークンが検証不可（全ユーザー再ログイン必要） | 新しい鍵ペアを生成し`AUTH_JWT_PRIVATE_KEY_PEM`/`PUBLIC_KEY_PEM`を更新。`AUTH_JWT_KID`を変更。旧公開鍵を`AUTH_JWT_PREVIOUS_PUBLIC_KEY_PEM`に設定して移行期間を確保 |
| Google OAuth障害 | Googleログイン不可（email/password・ローカルは影響なし） | Google側の復旧を待つ。`audit_logs`で`oauth_token_exchange_failed`を確認 |
| データ破損 | DB読み書きエラー | 最新バックアップから復元（上記手順）。`audit_logs`で破損前の最終正常時刻を特定 |

## 9. レガシー `app_payload.zip` 経路と `auth-server.json` 差し替え手順

### 9.1 `installer/Build-Release.ps1` の入力・処理・同梱結果

`Build-Release.ps1` は Windows レガシーインストーラー（`CraftMate_Setup.exe` + `app_payload.zip`）を生成する。実フルビルドを行わずに確認できる範囲は以下。

**必須入力ファイル**（スクリプト冒頭で検査）:
- `node.exe`（プロジェクトルート。CIでは `setup-node` のものをコピー。ローカルでは Node.js 22.x の `node.exe` を一時的に配置）
- `Launcher.cs`, `installer/Updater.cs`, `installer/ScreenViewer.cs`, `installer/app.manifest`
- `public/app.ico`
- `package.json`（`version` をリリースバージョンとして使用）
- `dist/`, `public/`, `node_modules/`（`npm run build` 前提）
- ルート同梱ファイル: `CraftMate.exe`, `Launcher.exe`, `node.exe`, `.env.example`, `auth-server.json`, `package.json`, `package-lock.json`, `README.md`（存在するもののみ）

**主な処理**:
1. `npm run build` で TypeScript を `dist/` に出力
2. .NET `csc.exe` で `CraftMate_Updater.exe` / `Launcher.exe` / `CraftMate_ScreenViewer.exe` / `Uninstall.exe` / `CraftMate_Setup.exe` を生成
3. `Setup.cs` の `CurrentVersion` と `DownloadUrl` を `package.json` のバージョンへ更新
4. `app_payload.zip` を作成: `dist/`, `public/`, `node_modules/` を再帰追加し、上記ルートファイルと `Uninstall.exe` / `CraftMate_Updater.exe` / `CraftMate_ScreenViewer.exe` を追加
5. `.env` または `.appdata/` がZIPに含まれる場合は失敗させる
6. 任意で `CRAFTMATE_PFX_PATH`/`CRAFTMATE_PFX_PASSWORD`（または `CRAFTMATE_PFX_BASE64`）があれば Authenticode 署名
7. `CraftMate_Setup.zip`（Setup.exe単体ZIP）を生成

**同梱結果の検証方法（フルビルド後）**:
```powershell
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead('path\to\app_payload.zip')
$zip.Entries | Where-Object { $_.FullName -match 'auth-server\.json|oauth-clients\.json|^\.env$|dist/server/cloudAuth\.js' } |
  ForEach-Object { $_.FullName }
$zip.Dispose()
```
期待値: `auth-server.json` と `dist/server/cloudAuth.js` が存在し、`oauth-clients.json` と `.env` は存在しない。`auth-server.json` を展開して `authUrl` が公開 `https://` URLであることを確認する。

### 9.2 `auth-server.json` の実URL設定箇所

- **唯一の設定箇所**: リポジトリ直下 `auth-server.json`（`{"authUrl":"https://..."}`）
- `auth-server.example.json` はテンプレートであり、ビルド対象ではない
- `CRAFTMATE_AUTH_URL` はユーザー側の任意上書き用であり、リリース成果物へは設定しない
- `auth-server.json` には公開URLのみを入れ、Client Secret・JWT鍵・DB接続情報は絶対に入れない

### 9.3 リリース時の差し替え手順

1. auth-server の公開ドメインとHTTPSが確定していることを確認する
2. リポジトリ直下 `auth-server.json` を `{"authUrl":"https://auth.example.com"}` 形式で実URLに更新する（末尾スラッシュは不要。実URL・秘密情報はこの文書には記載しない）
3. 成果物を再ビルドする
   - Electron/ポータブル系: Node.js 22.x で `./build-release.sh <version> win32 x64` → `cd electron && npm run dist -- --win nsis portable`
   - レガシー `app_payload.zip`: Node.js 22.x をPATHに通し、プロジェクトルートに `node.exe` を配置した状態で `installer/Build-Release.ps1 -OutputDirectory <出力先>`
4. 各成果物に `auth-server.json` が含まれ、`authUrl` が実URLであることを検証する（上記7-Zip / ZipFile / `tar -tzf` 手順）
5. 空URLへ戻すかどうかを決める
   - **ローカル成果物のみ先行配布**: ビルド後に `auth-server.json` を `{"authUrl":""}` へ戻してコミット対象を汚さない
   - **CI/タグビルドで配布**: `auth-server.json` は公開情報なので、確定URLをコミットに含めるか、CIで公開URLを生成する仕組みを別途用意する。プレースホルダのままタグを切るとクラウドログインは無効になる
