# iOS / iPadOS 対応 設計書（検討中）

最終更新: v1.8.0 時点 / ステータス: **設計のみ・未実装**

## 現状アーキテクチャの整理

BlockWhiz は Node.js サーバー（mineflayer ボット + Express/Socket.IO Web UI）を
Electron がラップする構成。コアエンジンは Node.js 前提で、iOS 上での
Node.js 実行は公式サポートがなく（nodejs-mobile は Android のみ）、
**iOS でボットエンジンをオンデバイス動作させる現実的な経路はない**。

## 検討した構成案

### 案A: リモートクライアント型（推奨・実現性: 中）

PC 上の BlockWhiz サーバーに iPhone/iPad から接続するクライアント。

- **構成**: iOS ネイティブアプリ（SwiftUI）または Web アプリ（PWA）→ PC のダッシュボードに接続
- **配布**: App Store または TestFlight。Apple Developer Program 登録（年額）が必須
- **前提条件**（Android 案Aと共通）:
  - Web サーバーのバインドアドレス設定（現状 127.0.0.1 固定）
  - LAN/WAN 経由の認証強化（トークン認証・ペアリング等）
  - PC 常時起動が前提
- **対応範囲**: ログイン、チャット指示、設定、接続状態の閲覧。
  ボット制御は全て PC 側で実行
- **工数目安**: 中（ネイティブUI or PWA。PWA ならストア審査不要で最速）

### 案B: PWA（プログレッシブウェブアプリ）（実現性: 高・最速）

案Aの UI を Web アプリ化し、iOS の「ホーム画面に追加」でアプリ風利用。

- Apple Developer 不要、App Store 審査不要
- Service Worker + manifest でオフラインシェル・アイコン対応
- 制約: バックグラウンド動作・プッシュ通知は限定的（iOS の Web 制約）
- **工数目安**: 小〜中（既存 Web UI のモバイル最適化 + PWA 化）

### 案C: オンデバイスエンジン（実現性: ほぼ不可）

- Node.js の iOS 移植は非公式・非推奨。mineflayer + ネイティブ依存群の
  iOS 移植は実質不可能に近い
- Swift/Kotlin でのボットエンジン再実装は工数が膨大

## 推奨ロードマップ

1. **Phase 1**: PC 側にバインド設定 + 認証を実装 → モバイルブラウザで
   ダッシュボード利用を可能に（APK/PWA なしでも即価値）
2. **Phase 2**: PWA 化（ホーム画面追加対応）→ iOS 審査不要で配布
3. **Phase 3（任意）**: 需要があればネイティブアプリ or TestFlight 版を検討
   （要 Apple Developer Program 年額登録 + 証明書管理 + App Store 審査）

## 署名・証明書について（重要）

- App Store / TestFlight 配布には **Apple Developer Program（年額 $99）** が必須
- 証明書・プロビジョニング・App Store Connect 操作は **本リポジトリの作業範囲外**
  （ユーザー自身の Apple ID での登録・管理が前提）
- 開発段階では Xcode + 無料 Apple ID での実機デバッグ（7日署名）まで可能だが、
  一般配布には有料プログラムが必要

## ビルド環境の制約

- iOS ビルドには **macOS + Xcode** が必須（CI の macos-latest で可能）
- 実機テストは iPhone/iPad 実機が必須（シミュレータでは不十分な項目あり）
- mineflayer 等の JS エンジンを iOS で動かす手段がないため、
  案A/B ではエンジンは PC 側に残る設計が前提

## 明示する対応範囲（案A/B採用時）

| 機能 | 対応可否 | 備考 |
|---|---|---|
| ログイン（クラウド/ローカル） | ✅ | 既存 Web UI |
| チャット指示・タスク実行 | ✅ | Web UI 経由、PC側で実行 |
| 設定変更 | ✅ | Web UI 経由 |
| 接続状態・座標表示 | ✅ | Web UI 経由 |
| バックグラウンド常駐 | ❌ | iOS の制約。フォアグラウンド利用前提 |
| プッシュ通知 | ⚠️ | PWA では限定的。ネイティブなら APNs 経由で可能 |
| 画面キャプチャ/視覚認識 | ⚠️ | PC 側実行。結果表示は UI 次第 |

## テストに必要なもの（実装時）

- iPhone / iPad 実機（iOS 16+ 想定）
- PC 側 BlockWhiz サーバーとの LAN/WAN 接続環境
- Safari / PWA のホーム画面追加・オフライン復帰・再接続の実機確認
- App Store 版を目指す場合: Apple Developer アカウント + 審査期間
