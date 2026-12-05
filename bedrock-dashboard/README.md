# Bedrock Dashboard

Minecraft **Bedrock Edition** 専用の独立ダッシュボードアプリ。
BlockWhiz 本体とは別アプリであり、BlockWhiz のユーザーデータ・設定には一切アクセスしません。

## 機能

- **ローカル BDS 管理**: `bedrock_server` の起動/停止/再起動、stdin 経由コマンド送信、stdout/stderr のリアルタイムログ（SSE）、チャット行 `<player> msg` の検出
- **リモート監視（RCON）**: UDP RCON で `list` 等をポーリング。プレイヤー一覧・コマンド送信に対応。**リモート接続時はチャットログを取得できません**（BDS 仕様。UI にも明記）
- **サーバー情報**: `server.properties` 表示/編集、`allowlist.json`/`ops.json`/`permissions.json` の JSON 編集、ワールドバックアップ/復元
- **セキュリティ**: コマンドはプリセット許可リスト制（`allowRawCommands` で自由入力を opt-in）、RCON パスワードは API に返さない、設定ファイルは 0600
- **認証**: OIDC Authorization Code + PKCE（公開クライアント、シークレット不要）、state/nonce 検証、JWKS 署名検証、iss/aud/exp 検証、CSRF 対策、HttpOnly Cookie セッション、ログアウト（end_session 対応時）
- **i18n**: 日本語 / English

## 対応 OS

| OS | 状態 |
|---|---|
| Windows | 優先対応（NSIS インストーラー + ポータブル、electron-builder 設定済み） |
| Linux | AppImage / deb 対応（BDS は `bedrock_server` Linux バイナリを別途配置） |
| macOS | .dmg 対応（署名・公証は今後） |

※ 実機での BDS 接続・UI 動作は未検証（モックテストのみ）。

## 起動

```bash
cd bedrock-dashboard
npm install
npm start          # http://127.0.0.1:3217
npm test           # モック OIDC/RCON によるテスト（外部接続なし）
npm run dist       # electron-builder で配布物作成
```

Electron 版は `electron/main.mjs` がサーバーを内蔵起動し、トークンを `safeStorage`（OS キーチェーン/DPAPI）で暗号化保管します。

## OIDC 設定

初回起動時にログイン画面で Issuer URL と Client ID（公開クライアント）を設定します。
プロバイダーは OIDC Discovery（`/.well-known/openid-configuration`）対応が必須。
redirect URI は `http://127.0.0.1:<port>/auth/callback` に登録してください。

## データ配置

- 既定: `~/.bedrock-dashboard/`（`BEDROCK_DASHBOARD_DATA_DIR` で変更可）
- Electron 版: `userData`（`%APPDATA%/Bedrock Dashboard` 等）
- `config.json`（0600）: BDS パス、RCON 設定、OIDC 設定
- `sessions.enc.json`: セッション（トークンは tokenStore で暗号化）
- `backups/`: ワールドバックアップ

## テスト

`test/` はモック OIDC プロバイダーとモック RCON UDP サーバーのみを使用し、
外部ネットワークへは一切接続しません。

- OIDC 正常系 / 未設定 / 不正 state / nonce 不一致 / 署名不正 / 期限切れ / discovery issuer 不一致 / CSRF / ログへの秘密情報非混入 / 設定 API の秘密情報非返却
- RCON ログイン・コマンド・認証失敗、プレイヤー一覧解析、コマンド許可リスト
