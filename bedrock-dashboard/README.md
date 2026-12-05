# Bedrock Dashboard

Minecraft **Bedrock Edition** 専用の独立ダッシュボードアプリ。
BlockWhiz 本体とは別アプリであり、BlockWhiz のユーザーデータ・設定には一切アクセスしません。

使い方は [TUTORIAL.md](TUTORIAL.md)（初心者向けステップ形式）を参照してください。

## 対応範囲（重要）

### ダッシュボードアプリの対応 OS
| OS | 状態 |
|---|---|
| Windows | 優先（NSIS + Portable、electron-builder 設定済み） |
| Linux | AppImage / deb 設定済み |
| macOS | dmg 設定済み（署名・公証は今後） |

### BDS サーバー本体の対応 OS（公式 BDS の配布範囲）
- **Windows / Linux のみ**（Mojang 公式配布）。**macOS 向け公式 BDS は存在しません**
- そのため macOS 版ダッシュボードは「リモート/エージェント経由の監視」用途を想定。ローカル BDS 起動は Windows/Linux のみ
- 公式 BDS が提供されない OS/CPU ではサーバー同梱・自動起動は行いません（未対応と表示）

## BDS 接続方式（明記）

### 対応: ローカル BDS 管理（同一マシン）
- `bedrock_server`(.exe) を spawn し、stdin へコマンド送信、stdout/stderr をリアルタイムログ（SSE）表示
- `<player> msg` 形式のチャット行を検出してチャットログに分類
- `server.properties` 表示/編集、`allowlist.json`/`ops.json`/`permissions.json` JSON 編集
- ワールドバックアップ/復元（zip / PowerShell Compress-Archive）
- コマンドはプリセット許可リスト制。`allowRawCommands` 有効時のみ自由入力を許可

### 非対応: リモート管理（現バージョン未実装）
- **標準 Bedrock Dedicated Server は RCON をサポートしません**（RCON は Java Edition の機能。BDS の `server.properties` に `enable-rcon` 等は存在しない）
- UDP RCON クライアントは BDS 非対応のため実装・提供しません
- **将来のリモート管理案（未実装）**: サーバー側にアウトバウンド接続のみを行うエージェントを配置し、ダッシュボードへ TLS+認証付きで接続する方式。インターネットへの管理ポート公開は行わない設計とする。認証・権限・通信保護・再接続・ログ監査はこのエージェント方式で実装予定
- リモート接続が必要な場合は現状 **未対応** として扱ってください

## 認証（OIDC）

- OIDC **Authorization Code + PKCE**（公開クライアント、client_secret なし）
- state / nonce 検証、JWKS による署名・issuer・audience・expiry 検証、OIDC Discovery 対応の汎用プロバイダー
- redirect URI は `http://127.0.0.1:<port>/auth/callback` に固定・厳格検証
- HttpOnly + SameSite=Lax Cookie セッション、CSRF 対策（Origin/Sec-Fetch-Site）、ログアウト（end_session 対応時）
- トークンは Electron `safeStorage`（OS キーチェーン/DPAPI）で暗号化保管。ログにトークンを出力しない
- **注意**: 本アプリの OIDC ログインは Minecraft/Xbox アカウント認証ではありません。BDS への接続・操作権限とは無関係の、ダッシュボード自体へのアクセス認証です

## 起動・テスト

```bash
cd bedrock-dashboard
npm install
npm start          # http://127.0.0.1:3217
npm test           # モック OIDC のみ（外部接続なし）
npm run dist       # electron-builder
```

データ: `~/.bedrock-dashboard/`（Electron は userData）。`config.json` は 0600。

## テスト

`test/` はモック OIDC プロバイダーのみ使用。正常系・未設定・不正 state・nonce 不一致・署名不正・期限切れ・discovery issuer 不一致・CSRF・秘密情報非混入をカバー。実 BDS・実 OIDC プロバイダー・配布バイナリは未検証。
