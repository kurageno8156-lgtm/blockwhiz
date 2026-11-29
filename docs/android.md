# Android 対応 設計書（検討中）

最終更新: v1.8.0+ / ステータス: **Phase 1 サーバー側実装済み（実機未検証）**

## 現状アーキテクチャの整理

BlockWhiz は以下の2層構成:

1. **Node.js サーバー** (`src/`, `dist/`): mineflayer ベースの Minecraft Java ボット制御、
   Express + Socket.IO の Web ダッシュボード（`public/`）、better-sqlite3 / sql.js による永続化
2. **Electron ラッパー** (`electron/`): サーバーを同梱 Node.js で起動し、
   `localhost:3000` の Web UI をネイティブウィンドウに表示。パッケージ製品の実体はこの形態

重要な制約:

- Web サーバーは **127.0.0.1 にのみバインド**（`src/server/webServer.ts`）。
  LAN/モバイルからのアクセスにはバインドアドレス変更＋認証強化が前提
- コアエンジン（mineflayer, better-sqlite3, sharp, screenshot-desktop）は
  **Node.js 前提**。Electron を単純変換しても Android では動かない
- screenshot-desktop / sharp は Android 非対応（画面キャプチャ・画像処理機能は要再実装）

## 検討した構成案

### 案A: リモートクライアント型（推奨・実現性: 高）

PC 上で動く BlockWhiz サーバーに Android 端末から接続する薄いクライアント。

- **構成**: Android アプリ（Kotlin または Capacitor/WebView）→ PC の Web ダッシュボードに接続
- **APK 目標**: 可能。Bubblewrap (TWA) または Capacitor でラップ
- **前提条件**:
  - ~~`WEB_BIND` 的なバインドアドレス設定の追加~~ → **実装済み**:
    `CRAFTMATE_WEB_BIND` + `CRAFTMATE_REMOTE_TOKEN`（docs/REMOTE-ACCESS.md 参照。
    非 loopback バインドは16文字以上のトークン必須、未設定なら loopback に
    フォールバックする fail-safe 方式）
  - LAN 接続時の認証 → **実装済み**: リモートトークン（ネットワーク層）+
    従来のダッシュボードログイン（アプリ層）の二段構成
  - PC が起動している必要がある（Android 単体ではボットは動かない）
- **対応範囲**: ログイン（クラウド/ローカル）、チャット指示、設定変更、サーバー接続状態の閲覧。
  画面キャプチャ等 PC 依存機能は PC 側で実行されるため問題なし
- **工数目安**: 中（Web UI は既存流用、バインド+認証+ラッパーが主な作業）

### 案B: オンデバイスエンジン型（実現性: 低〜中）

Android 上で Node.js エンジンを動かす。

- **構成**: nodejs-mobile（Node.js ランタイム .aar）+ mineflayer を APK に同梱
- **課題**:
  - better-sqlite3 / sharp / screenshot-desktop に Android 向けプリビルドなし
    → sql.js（WASM）フォールバックは既存コードに存在（`retryingWithSqlJs`）が、
    画面キャプチャ・画像処理は代替実装が必要
  - Android のバックグラウンド制限・Doze・プロセスキル対策（フォアグラウンドサービス必須）
  - バッテリー・発熱・mineflayer の長時間接続安定性は未検証
  - Google Play ポリシー上、自動化系アプリの審査リスク
- **工数目安**: 大（エンジン移植＋UI＋バックグラウンド常駐の全てが新規）

### 案C: ネイティブ再実装（実現性: 低）

Kotlin + MCProtocolLib 等でボットエンジンを再実装。工数が桁違いに大きく非推奨。

## 推奨ロードマップ

1. **Phase 1（案A）**: ~~バインドアドレス設定 + LAN 認証を PC 側に実装~~ →
   **実装済み**（`feat/remote-access`: CRAFTMATE_WEB_BIND/REMOTE_TOKEN）。
   既存 Web ダッシュボードをモバイルブラウザで利用可能。実機検証待ち
2. **Phase 2（案A）**: Capacitor/TWA で APK 化。ログイン・設定・主要機能の画面最適化
3. **Phase 3（検討）**: オンデバイス化の需要があれば案Bを再評価

## 明示する対応範囲（案A採用時）

| 機能 | 対応可否 | 備考 |
|---|---|---|
| クラウド/ローカルログイン | ✅ | 既存 Web UI のまま |
| Minecraft サーバーへの接続/切断 | ✅ | Web UI 経由 |
| チャット指示・タスク実行 | ✅ | Web UI 経由 |
| 設定変更 | ✅ | Web UI 経由 |
| 接続状態・座標表示 | ✅ | Web UI 経由 |
| 画面キャプチャ/視覚認識 | ⚠️ | PC 側で実行（Android 側に転送されるかはUI次第） |
| Bot の自律行動（移動・採掘等） | ✅ | PC 側エンジンが実行 |

## 未解決の前提

- **Minecraft PE (統合版) との連携**: mineflayer は Java Edition のみ対応。
  Android ユーザーが統合版を使う場合は CraftMate Bedrock アドオン経路が別途必要
- **セキュリティ**: LAN 公開は認証なしでは危険。実装時に必須要件とする
- **ストア配布**: Google Play は自動化/ボット系に厳しい。APK 直接配布が現実的

## テストに必要なもの（実装時）

- Android 実機（複数メーカー/Android 10+）
- PC 側 BlockWhiz サーバーとの LAN 接続環境
- バックグラウンド・画面回転・再接続の実機確認
