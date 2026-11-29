# iOS / iPadOS PWA 実現可能性 調査報告

最終更新: v1.8.0+ / ステータス: **調査のみ・未実装**
関連: docs/ios.md（全体設計）、docs/REMOTE-ACCESS.md（LAN接続実装）

## 結論（先に）

**PWA 化は技術的に可能だが、現状の最大の障壁は「HTTPS必須」であり、
LAN内の平文HTTP運用では iOS の PWA インストール要件を満たせない。**
リモートアクセス自体は feat/remote-access のトークン認証で実現済み。
PWA 化の価値は「ホーム画面追加の見た目統一」と「Android でのインストール
プロンプト」に限定される。iOS では手動の「ホーム画面に追加」で
ほぼ同等の体験が得られるため、緊急度は低い。

## 現状の Web アプリ資産（調査結果）

| 項目 | 状態 |
|---|---|
| `public/manifest.json` | ✅ 存在（name/short_name/start_url/scope/display:standalone/theme_color/icons 192/512） |
| ビューポート meta | ✅ `width=device-width, initial-scale=1.0` |
| アイコン | ✅ icon-192.png / icon-512.png / app.ico |
| Service Worker | ❌ 未実装（`sw.js` なし、`navigator.serviceWorker` 参照なし） |
| apple-touch-icon | ✅ 実装済み（`index.html` → `/icon-192.png`。推奨は180x180だが192pxも可） |
| theme-color meta | ✅ 実装済み（`index.html` `#10b981`） |
| apple-mobile-web-app-capable meta | ❌ 未実装（旧 `apple-mobile-web-app-capable`。現行は `mobile-web-app-capable` 推奨） |
| モバイル向け CSS | ⚠️ `@media`/`max-width` は style.css に8箇所のみ。ダッシュボードのモバイル最適化は不十分な可能性 |
| 認証 | ✅ ログイン画面 + セッション（PWAでもそのまま機能） |
| リアルタイム | ✅ Socket.IO WebSocket（PWAの通信経路として問題なし） |

## iOS 特有の制約

1. **HTTPS 必須**: iOS Safari は Service Worker・Web App Manifest の
   インストール要件として HTTPS（または localhost）を要求。
   `http://192.168.x.x:3000` では:
   - Service Worker 登録不可 → 完全な PWA（オフラインシェル）不可
   - 「ホーム画面に追加」は可能だが Web Clip 扱い（制限あり）
   - 対策: Tailscale 等の HTTPS 化、またはリバースプロキシ+Caddy/Let's Encrypt
2. **バックグラウンド制限**: iOS はバックグラウンドの Web アプリを
   凍結する。ボット監視は PC 側で継続するため問題ないが、
   プッシュ通知は Web Push 非対応（iOS 16.4+ で Web Push は
   ホーム画面追加済み Web アプリのみ・要HTTPS）
3. **ストレージ**: IndexedDB/Cache Storage はホーム画面追加アプリで
   永続化されるが、Safari ブラウザタブでは7日で消える場合あり

## 段階的な実現案

### Phase A: 今すぐ可能（低コスト）
- `apple-mobile-web-app-capable`（または `mobile-web-app-capable`）meta を index.html に追加
- apple-touch-icon の180x180版を追加（現行は192pxを流用。iOS推奨サイズに合わせる）
- 既存 manifest.json で Android Chrome のインストールプロンプトは概ね機能
- モバイル CSS の点検・最適化（タッチターゲット・1列化）
- **HTTPSなしでも「ホーム画面に追加」でアプリ風利用は可能**（iOS）

### Phase B: PWA 完全対応（HTTPS が前提）
- `sw.js`（ネットワークファースト + シェルのみキャッシュ。
  API/Socket.IO はキャッシュしない設計が必須）
- `navigator.serviceWorker.register('/sw.js')` を app.js に追加
- manifest に `display_override`/`screenshots`/`categories` 追加、maskable icon 整備
- HTTPS 終端: Tailscale serve / Caddy+ローカルCA / 公開リバースプロキシ

### Phase C: ネイティブ（docs/ios.md の案A）
- SwiftUI + WKWebView or 完全ネイティブ。要 Apple Developer Program

## 推奨

1. まず Phase A（capable meta + 180pxアイコン + モバイル CSS）を実施 — コスト小、即効性あり
2. リモートアクセス（feat/remote-access）実機検証後に Phase B を判断
3. HTTPS が用意できるまでは「PWA」ではなく「モバイル対応Webアプリ」
   として位置づけるのが正確

## テストに必要なもの（実装時）

- iPhone / iPad 実機（iOS 16+）
- Safari「ホーム画面に追加」→ 起動→ログイン→Socket.IO接続の確認
- 機内モード・再起動・長時間バックグラウンド後の挙動
- Android Chrome でのインストールプロンプト比較
