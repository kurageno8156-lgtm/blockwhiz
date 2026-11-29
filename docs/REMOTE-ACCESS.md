# リモートアクセス（LAN公開）設定ガイド

最終更新: v1.8.0+ / ステータス: **実装済み（要実機検証）**

Android / iOS 端末や同一LAN内の別PCからダッシュボードに接続するための
オプトイン機能。**既定では無効**（127.0.0.1 のみで待ち受け）。

## 有効化手順

PC 側の `.env`（または環境変数）に以下を設定して BlockWhiz を再起動:

```bash
# 全インターフェースで待ち受け（特定IPのみならそのIPを指定可）
CRAFTMATE_WEB_BIND=0.0.0.0
# 16文字以上のランダムトークン（必須）
# 生成例: openssl rand -hex 32
CRAFTMATE_REMOTE_TOKEN=<生成したトークン>
```

**fail-safe**: `CRAFTMATE_WEB_BIND` を非 loopback にしても
`CRAFTMATE_REMOTE_TOKEN` が未設定または16文字未満の場合、
サーバーは自動的に `127.0.0.1` にフォールバックする。
認証なしで LAN 公開されることはない。

## クライアント側の接続方法

1. ブラウザで `http://<PCのIP>:3000/?token=<CRAFTMATE_REMOTE_TOKEN>` を開く
2. サーバーが `bw_remote` Cookie（SameSite=Strict）を発行
3. 以降は通常のダッシュボードURL `http://<PCのIP>:3000/` で利用可能
   （Cookie が自動送信される。Socket.IO の WebSocket も Cookie で認証）

ダッシュボードのログイン（ローカル/クラウドアカウント）は
リモートトークンとは別に**引き続き必須**。

## セキュリティモデル

| 層 | 仕組み |
|---|---|
| ネットワーク | 非 loopback は `CRAFTMATE_REMOTE_TOKEN` 必須（Bearer / ?token= / Cookie）。不一致は 403 |
| CSRF/リバインディング | 既存の Host/Origin/sec-fetch-site チェックをリモートにも適用（クロスサイトは拒否） |
| アプリ | ダッシュボードのログイン認証は従来通り必須 |
| Socket.IO | WebSocket ハンドシェイクでも同一トークンを Cookie/Query/Auth で検証 |

## 既知の制限・注意

- **トークンは静的共有シークレット**。漏洩時は値を変更して再起動。
  セッション失効機能はない（Cookie 削除でクライアント側は切断可能）
- **HTTP 平文通信**。同一LAN内の信頼できる環境向け。
  不特定多数のいるネットワークでは Tailscale / SSH トンネル /
  HTTPS リバースプロキシの利用を推奨
- リモートトークンはダッシュボードの全機能（設定変更・バックアップ・
  復元・アップデーター操作を含む）へのアクセスを許可する。
  loopback 専用の追加制限は設けていない（トークン所持＝ローカル管理者相当）
- `CRAFTMATE_WEB_BIND` に特定IPを指定すればそのIFのみ公開可能

## 動作確認済み（開発機・ユニットレベル）

- loopback（127.0.0.1 / ::1 / ::ffff:127.0.0.1）は常に通過
- 非 loopback: トークン無し/不一致 → 403、Bearer/?token=/Cookie → 通過＋Cookie発行
- fail-safe: トークン未設定・16文字未満・loopback bind → 全て 127.0.0.1 フォールバック
- `isLocalUpdateRequest`: remoteAuthed 通過・未認証 remote 拒否・cross-site 拒否を確認

## 未検証

- 実LAN環境（別デバイス）からの E2E 接続
- Android/iOS 実機ブラウザでの動作
- Socket.IO の実接続（ハンドシェイク検証ロジックは実装済み）
