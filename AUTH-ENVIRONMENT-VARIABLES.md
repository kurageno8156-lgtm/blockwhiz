# BlockWhiz Auth Server — 環境変数一覧

対象: `auth-server/`（コミット `5964757` 時点の `src/config.ts` / `.env.example` に基づく）
凡例: **必須** = 未設定で起動失敗 / **条件付必須** = 機能利用時に必須 / **任意** = デフォルトあり

## サーバー基盤

| 変数 | 必須度 | 用途 | 設定例 | 本番の注意点 |
|---|---|---|---|---|
| `NODE_ENV` | 必須 | 実行環境 | `production` | 本番は必ず `production`。未設定は開発モード扱い |
| `PORT` | 任意 | 待受ポート | `8080` | リバースプロキシの上流ポートと一致させる |
| `BIND_HOST` | **必須(本番)** | 待受アドレス | `127.0.0.1` | 同一ホスト+Caddy → `127.0.0.1`。コンテナPaaS → `0.0.0.0`（要プラットフォーム側プロキシ） |
| `TRUSTED_PROXY` | **必須(本番)** | X-Forwarded-For信頼範囲 | `loopback` | VPS+Caddy同一ホスト→`loopback`。Render→`render`（他環境で使用禁止：XFF偽装の危険）。カンマ区切りIP/CIDRも可 |
| `AUTH_PUBLIC_URL` | **必須** | 公開HTTPS URL | `https://auth.example.com` | `https://`必須（`AUTH_DEV_INSECURE_HTTP=1`はloopback開発専用・本番禁止）。Google OAuthのリダイレクトURI `${AUTH_PUBLIC_URL}/auth/oauth/callback/google` と一致させる |
| `AUTH_DEV_INSECURE_HTTP` | 禁止(本番) | http許可フラグ | （未設定） | 本番で設定すると起動拒否または重大な脆弱性。loopbackのみ許可 |

## データベース・キャッシュ

| 変数 | 必須度 | 用途 | 設定例 | 本番の注意点 |
|---|---|---|---|---|
| `DATABASE_URL` | **必須(本番)** | PostgreSQL接続 | `postgres://user:pass@dbhost:5432/craftmate_auth` | 本番で未設定→起動拒否（PGliteは開発/テスト専用）。`DATABASE_SSL=require`推奨 |
| `DATABASE_SSL` | 任意 | TLSモード | `require` | `require`/`prefer`/`disable`。本番は`require` |
| `PGLITE_DIR` | 任意(開発) | PGliteデータdir | `./data/authserver.pglite` | 本番では使用しない |
| `REDIS_URL` | 任意・推奨 | 共有レート制限 | `redis://:pass@redis:6379/0` または `rediss://` | 未設定→メモリ内レート制限（単一インスタンスのみ有効）。**設定済みで接続失敗→ログイン等が503（フェイルクローズ）**。複数インスタンス運用時は必須 |

## JWT署名鍵

| 変数 | 必須度 | 用途 | 設定例 | 本番の注意点 |
|---|---|---|---|---|
| `AUTH_JWT_PRIVATE_KEY_PEM` | **必須(本番)** | RS256秘密鍵 | `-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----` | 生成: `openssl genrsa -out jwt-private.pem 2048`。**絶対にコミット・ログ出力しない**。環境変数/シークレット管理のみ |
| `AUTH_JWT_PUBLIC_KEY_PEM` | **必須(本番)** | RS256公開鍵 | `-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----` | `openssl rsa -pubout`で生成。検証用 |
| `AUTH_JWT_KID` | 任意 | 鍵ID | `key-1` | ローテーション時に変更 |
| `AUTH_JWT_PREVIOUS_PUBLIC_KEY_PEM` | 任意 | 旧公開鍵（検証のみ） | 同上 | 鍵ローテーション中のみ設定。旧トークン失効後に削除 |
| `AUTH_JWT_ISSUER` | 任意 | JWT iss | `craftmate-auth` | デスクトップ側の検証と一致させる |
| `AUTH_JWT_AUDIENCE` | 任意 | JWT aud | `craftmate-desktop` | 同上 |

## トークン有効期限（秒）

| 変数 | 任意 | 用途 | 既定値 |
|---|---|---|---|
| `ACCESS_TOKEN_TTL_SECONDS` | 任意 | アクセストークン | `600`（10分） |
| `REFRESH_TOKEN_TTL_SECONDS` | 任意 | リフレッシュトークン | `2592000`（30日） |
| `OAUTH_FLOW_TTL_SECONDS` | 任意 | OAuthフロー全体 | `600`（10分） |
| `ONE_TIME_CODE_TTL_SECONDS` | 任意 | ワンタイムコード | `60` |
| `EMAIL_TOKEN_TTL_SECONDS` | 任意 | メール確認トークン | `3600` |
| `PASSWORD_RESET_TOKEN_TTL_SECONDS` | 任意 | パスワードリセット | `1800` |

## Google OAuth（Googleログイン利用時は必須）

| 変数 | 必須度 | 用途 | 設定例 | 本番の注意点 |
|---|---|---|---|---|
| `GOOGLE_CLIENT_ID` | **必須(Google時)** | Google OAuthクライアントID | `123456789-abc.apps.googleusercontent.com` | Google Cloud ConsoleでOAuthクライアント作成。**サーバー側のみ**。デスクトップには配布しない |
| `GOOGLE_CLIENT_SECRET` | **必須(Google時)** | 同シークレット | `GOCSPX-xxxxxxxx` | **絶対にクライアント・Git・ログに出さない**。環境変数/シークレット管理のみ |
| `GOOGLE_AUTH_URL`/`GOOGLE_TOKEN_URL`/`GOOGLE_JWKS_URL`/`GOOGLE_ISSUER`/`GOOGLE_USERINFO_URL` | 任意(テスト) | Googleエンドポイント上書き | 未設定 | **本番では設定しない**（テスト用モックIdP向け） |

## メール送信

| 変数 | 必須度 | 用途 | 設定例 | 本番の注意点 |
|---|---|---|---|---|
| `MAIL_PROVIDER` | **必須(本番)** | メール送信方式 | `resend` | 本番で`mock`/未設定→**起動拒否**（実メールが送られないため）。`resend`のみ対応 |
| `RESEND_API_KEY` | 条件付必須 | Resend APIキー | `re_xxxxxxxxxxxx` | `MAIL_PROVIDER=resend`時に必須。シークレット管理のみ |
| `MAIL_FROM` | 条件付必須 | 送信元 | `BlockWhiz <noreply@your-domain.com>` | 送信元ドメインのDNS認証（SPF/DKIM）がResend側で必要 |
| `MAIL_REPLY_TO` | 任意 | 返信先 | `support@your-domain.com` | 有効なメールアドレス形式 |

## 運用

| 変数 | 任意 | 用途 | 既定値 |
|---|---|---|---|
| `ACCOUNT_PURGE_DAYS` | 任意 | 削除済みアカウント物理削除までの日数 | `30`（`0`で無効） |
| `REQUEST_TIMEOUT_MS` | 任意 | リクエストタイムアウト | `30000` |
| `HEADERS_TIMEOUT_MS` | 任意 | ヘッダタイムアウト | `15000` |
| `KEEP_ALIVE_TIMEOUT_MS` | 任意 | Keep-Alive | `65000` |

## デスクトップアプリ側（auth-serverではなく配布物側）

| 変数 | 必須度 | 用途 | 設定例 | 本番の注意点 |
|---|---|---|---|---|
| `CRAFTMATE_AUTH_URL` | 任意(上書き用) | auth-serverの公開URLを環境変数で上書き | `https://auth.example.com` | 通常は`auth-server.json`同梱で配布するため**ユーザー設定不要**。`https://`必須。`http://`は`127.0.0.1`/`localhost`のみ許可（開発用）。**末尾スラッシュは自動除去**。未設定かつ`auth-server.json`も空→クラウド認証全体が503で無効化（ローカルログインは影響なし） |

> **配布方式**: リリースビルド前にリポジトリ直下の`auth-server.json`（`{"authUrl":"https://..."}`）へ公開Auth Server URLを設定する。`build-release.sh`と`installer/Build-Release.ps1`がペイロードへ同梱する。`auth-server.json`は公開情報のみで、Client Secret等の秘密情報は含めない。
