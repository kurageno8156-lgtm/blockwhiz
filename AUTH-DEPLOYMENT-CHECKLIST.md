# BlockWhiz Auth Server — デプロイチェックリスト

対象: `auth-server/` @ PR #2 `5964757`
使用方法: デプロイ前に上から順に確認。各項目にチェックを入れてからデプロイを実行する。

## A. 事前準備（運営側）

### A-1. ドメイン・ホスティング
- [ ] `AUTH_PUBLIC_URL`に使用するドメインを決定（例: `auth.blockwhiz.example.com`）
- [ ] ホスティング先を決定（VPS / Render / Railway / Fly.io 等）
- [ ] DNSレコードを設定（A/AAAA/CNAME → ホスティング先）
- [ ] TLS証明書の取得方法を確認（Caddy自動 / Let's Encrypt / マネージド）

### A-2. Google OAuthクライアント
- [ ] Google Cloud Consoleでプロジェクトを作成または選択
- [ ] OAuth同意画面を設定（アプリ名・サポートメール・スコープ: `openid email profile`）
- [ ] 「ウェブアプリケーション」型のOAuthクライアントを作成
- [ ] 承認済みリダイレクトURIに `${AUTH_PUBLIC_URL}/auth/oauth/callback/google` を登録
- [ ] `GOOGLE_CLIENT_ID`と`GOOGLE_CLIENT_SECRET`を安全に保管（パスワードマネージャ等）

### A-3. データベース
- [ ] PostgreSQLをプロビジョニング（マネージド推奨: RDS/Cloud SQL/Neon等）
- [ ] データベースとユーザーを作成
- [ ] `DATABASE_URL`を作成（`postgres://user:pass@host:5432/dbname`）
- [ ] `DATABASE_SSL=require`を確認（リモートDBの場合）
- [ ] バックアップ設定を確認（自動バックアップ・PITR・保持期間）
- [ ] 接続元IPの制限を確認（auth-serverからのみ接続可能に）

### A-4. Redis（推奨）
- [ ] Redisをプロビジョニング（マネージド推奨: ElastiCache/Upstash/Redis Cloud等）
- [ ] `REDIS_URL`を作成（`redis://`または`rediss://`）
- [ ] TLS有効化を確認（`rediss://`）
- [ ] 接続元IPの制限を確認
- [ ] 未設定の場合: 単一インスタンス運用であることを確認（レート制限がメモリ内のみ）

### A-5. メール送信
- [ ] Resendアカウントを作成
- [ ] 送信ドメインをResendに登録し、DNS認証（SPF/DKIM/DMARC）を完了
- [ ] `RESEND_API_KEY`を取得
- [ ] `MAIL_FROM`を決定（例: `BlockWhiz <noreply@your-domain.com>`）
- [ ] `MAIL_REPLY_TO`を決定（任意）

### A-6. JWT鍵
- [ ] `openssl genrsa -out jwt-private.pem 2048` で秘密鍵を生成
- [ ] `openssl rsa -in jwt-private.pem -pubout -out jwt-public.pem` で公開鍵を生成
- [ ] `AUTH_JWT_PRIVATE_KEY_PEM`と`AUTH_JWT_PUBLIC_KEY_PEM`を環境変数/シークレット管理に設定
- [ ] 秘密鍵ファイルを安全に保管（バックアップ・アクセス制限）
- [ ] `AUTH_JWT_KID`を設定（例: `key-1`）

## B. デプロイ設定

### B-1. 環境変数
- [ ] `.env.example`をコピーして`.env`を作成（**コミットしない**）
- [ ] 必須変数をすべて設定:
  - [ ] `NODE_ENV=production`
  - [ ] `PORT=8080`
  - [ ] `BIND_HOST=127.0.0.1`（またはPaaS指定の値）
  - [ ] `TRUSTED_PROXY=loopback`（またはPaaS指定の値）
  - [ ] `AUTH_PUBLIC_URL=https://auth.example.com`
  - [ ] `DATABASE_URL=postgres://...`
  - [ ] `DATABASE_SSL=require`
  - [ ] `AUTH_JWT_PRIVATE_KEY_PEM=...`
  - [ ] `AUTH_JWT_PUBLIC_KEY_PEM=...`
  - [ ] `GOOGLE_CLIENT_ID=...`
  - [ ] `GOOGLE_CLIENT_SECRET=...`
  - [ ] `MAIL_PROVIDER=resend`
  - [ ] `RESEND_API_KEY=...`
  - [ ] `MAIL_FROM=...`
  - [ ] `REDIS_URL=redis://...`（推奨）
- [ ] 任意変数を必要に応じて設定（TTL・レート制限等）
- [ ] `AUTH_DEV_INSECURE_HTTP`が**設定されていない**ことを確認
- [ ] `GOOGLE_AUTH_URL`/`GOOGLE_TOKEN_URL`等のテスト用上書きが**設定されていない**ことを確認

### B-2. ビルド・デプロイ
- [ ] `docker build -t craftmate-auth-server ./auth-server` でイメージをビルド
- [ ] イメージをレジストリにプッシュ（Docker Hub / GHCR / ECR等）
- [ ] デプロイ先に環境変数を設定（`.env`ファイルまたはプラットフォームのシークレット管理）
- [ ] `docker run --env-file .env -p 127.0.0.1:8080:8080 craftmate-auth-server` またはPaaSのデプロイ設定
- [ ] リバースプロキシ（Caddy/Nginx等）で`https://auth.example.com` → `127.0.0.1:8080`を設定
- [ ] TLS証明書を取得・設定

### B-3. 起動確認
- [ ] `docker logs`で起動エラーがないことを確認
- [ ] `curl https://auth.example.com/ops/health` で `{ "ok": true }` が返ることを確認
- [ ] `curl https://auth.example.com/ops/health` が認証なしでアクセス可能なことを確認（意図的）
- [ ] Google OAuthのリダイレクトURIが正しく登録されていることを確認

## C. デスクトップアプリ側の設定

### C-1. Auth Server URLの配布（auth-server.json同梱）
- [ ] リリースビルド前にリポジトリ直下の`auth-server.json`へ`{"authUrl":"https://auth.example.com"}`を設定
- [ ] `auth-server.json`に秘密情報（Client Secret/JWT鍵等）が含まれていないことを確認
- [ ] `build-release.sh` / `installer/Build-Release.ps1` / Electron Builderの成果物に`auth-server.json`が含まれることを確認
- [ ] 特定ユーザーだけ別URLへ向けたい場合のみ、環境変数`CRAFTMATE_AUTH_URL`で上書き可能（通常は不要）
- [ ] ユーザー向けドキュメントに「クラウドログインはインストール後すぐ利用可能」と記載

### C-2. 動作確認
- [ ] `auth-server.json`同梱（または`CRAFTMATE_AUTH_URL`設定）した状態でアプリを起動
- [ ] ログイン画面に「Google でログイン（クラウド）」ボタンが表示されることを確認
- [ ] ボタンをクリックしてGoogle認証ページに遷移することを確認
- [ ] 認証完了後にアプリに戻り、ダッシュボードが表示されることを確認
- [ ] `/api/cloud/status`で`configured: true, loggedIn: true`が返ることを確認
- [ ] ログアウトして再ログインできることを確認
- [ ] ローカルアカウントでのログインが引き続き動作することを確認
- [ ] auth-serverを停止した状態でローカルログインが動作することを確認

## D. 運用開始後

### D-1. 監視
- [ ] `/ops/health`を定期的にチェックする監視を設定（UptimeRobot / Pingdom等）
- [ ] `audit_logs`テーブルの異常イベント（`token_reuse_detected`, `login_locked`等）を監視
- [ ] エラーログ（`console.error`）を収集・アラート設定

### D-2. バックアップ
- [ ] PostgreSQLの定期バックアップを設定（`pg_dump`cronまたはマネージドDBの自動バックアップ）
- [ ] バックアップの復旧テストを実施（ステージング環境で）
- [ ] `audit_logs`の保持期間を確認（削除しない設計だが容量管理が必要）

### D-3. セキュリティ
- [ ] `GOOGLE_CLIENT_SECRET`・`AUTH_JWT_PRIVATE_KEY_PEM`・`RESEND_API_KEY`がGit・ログ・クライアントに含まれていないことを最終確認
- [ ] `DATABASE_URL`・`REDIS_URL`の接続元を制限（ファイアウォール・セキュリティグループ）
- [ ] `BIND_HOST`が`127.0.0.1`であることを確認（外部からの直接アクセス不可）
- [ ] `TRUSTED_PROXY`が正しく設定されていることを確認（XFF偽装防止）
- [ ] 定期的な依存関係の脆弱性スキャン（`npm audit`）を実施

## E. 問題発生時

### E-1. auth-serverが起動しない
- [ ] `docker logs`でエラーメッセージを確認
- [ ] 必須環境変数がすべて設定されているか確認
- [ ] `AUTH_PUBLIC_URL`が`https://`で始まっているか確認
- [ ] `DATABASE_URL`・`REDIS_URL`の接続文字列が正しいか確認
- [ ] JWT鍵PEMの形式が正しいか確認（改行・ヘッダ/フッタ）

### E-2. Googleログインが失敗する
- [ ] `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`が正しいか確認
- [ ] Google Cloud ConsoleのリダイレクトURIが`${AUTH_PUBLIC_URL}/auth/oauth/callback/google`と完全一致しているか確認
- [ ] OAuth同意画面が「本番」モードになっているか確認（テストモードでは承認済みテストユーザーのみ）
- [ ] `audit_logs`で`oauth_token_exchange_failed`や`oauth_id_token_invalid`イベントを確認

### E-3. メールが届かない
- [ ] `MAIL_PROVIDER=resend`が設定されているか確認
- [ ] `RESEND_API_KEY`が有効か確認
- [ ] `MAIL_FROM`のドメインがResendで認証済みか確認（DNS: SPF/DKIM）
- [ ] Resendのダッシュボードで送信ログを確認

### E-4. デスクトップアプリがクラウド認証を認識しない
- [ ] 配布物の`resources/payload/auth-server.json`（ポータブル版はペイロード直下）が存在し`authUrl`が`https://`で設定されているか確認
- [ ] 上書き確認が必要な場合のみ`CRAFTMATE_AUTH_URL`が正しく設定されているか確認（`https://`、末尾スラッシュなし）
- [ ] `/api/cloud/status`で`configured: true`が返るか確認
- [ ] auth-serverの`/ops/health`が`{ ok: true }`を返すか確認
- [ ] ファイアウォール・セキュリティグループでAuth Server URLへのHTTPS(443)が許可されているか確認
