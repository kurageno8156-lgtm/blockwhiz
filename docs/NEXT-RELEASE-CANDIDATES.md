# 次期リリース候補一覧（v1.8.0 時点調査）

最終更新: 2026-11-29 / ステータス: **候補整理のみ・リリース未実施**

## 現行リリース（v1.8.0・変更禁止対象）

12ファイル固定の許可リストで公開済み。タグ `v1.8.0` → `be8590f`、変更なし。

## 次期リリース候補（CI検証済み成果物）

main ブランチの workflow_dispatch ビルド run `46243056844`（publish_release=false）
で全プラットフォームの再ビルドに成功。以下が次期リリースの候補。

### 既存リリース対象（継続・回帰確認済み）

| 成果物 | 状態 |
|---|---|
| `BlockWhiz-Setup-{v}-win-x64.exe` | ✅ ビルド成功（run 46243056844） |
| `BlockWhiz-{v}-win-x64-portable.exe` | ✅ 同上 |
| `BlockWhiz-{v}-linux-x64.tar.gz` (+.sha256) | ✅ 同上 |
| `BlockWhiz-{v}-linux-x64.AppImage` (+.sha256) | ✅ 同上 |
| `BlockWhiz-{v}-linux-x64.deb` (+.sha256) | ✅ 同上 |
| `BlockWhiz-{v}-linux-arm64.tar.gz` (+.sha256) | ✅ 同上 |
| `BlockWhiz-{v}-linux-arm64.AppImage` (+.sha256) | ✅ 同上 |

### 新規候補（今回追加可能なもの）

| 成果物 | アーキ | 状態 | リリース同梱の前提条件 |
|---|---|---|---|
| `BlockWhiz-Setup-{v}-win-arm64.exe` | Windows ARM64 ネイティブ | ✅ CIビルド成功（run 46240044088/46243056844、win-arm64 Electron+Node+モジュール確認済み） | 実機 ARM64 Windows でのインストール・起動・ログイン検証が未了。署名なし（x64と同じ SmartScreen 状況） |
| `BlockWhiz-{v}-win-arm64-portable.exe` | 同上 | ✅ 同上 | 同上 |
| `BlockWhiz-macos-{v}-arm64.dmg` (+.sha256) | macOS Apple Silicon | ✅ CIビルド成功・Mach-O cputype=ARM64 確認済み | **未署名** → Gatekeeper 警告の回避手順を配布ページに明記すること。実機 macOS での起動未検証 |
| `BlockWhiz-macos-{v}-x64.dmg` (+.sha256) | macOS Intel | ✅ CIビルド成功・cputype=x86_64 確認済み | 同上 |

### 非対応・対象外

| 項目 | 理由 |
|---|---|
| Windows x86 (32bit) | better-sqlite3 に win32-ia32 プリビルドなし。32bitツールチェーンのソースビルドが必要で非現実的（docs/PORTABILITY.md） |
| Linux arm64 .deb | fpm が x86_64 バイナリで arm64 ランナーで動かない（既存制約） |
| macOS 署名・公証付き | Apple Developer Program 未契約。現状は未署名 DMG のみ |
| Android APK / iOS App | 設計のみ（docs/android.md, docs/ios.md）。リモートアクセス土台は実装済み（feat/remote-access） |

## リリース構成の選択肢（要ユーザー判断）

1. **現行12ファイル維持**: ARM64 Windows・macOS は CI artifact のみで配布しない
2. **macOS DMG のみ追加**: +4ファイル（dmg×2 + sha256×2）→ 許可リストを16ファイルに拡張
   ※未署名のため「準備中」表記との整合を要検討
3. **Windows ARM64 も追加**: +2〜4ファイル。実機検証完了が前提

許可リスト変更は `.github/workflows/build.yml` の release ジョブ改修が必要
（現行は「ちょうど12ファイル」の厳密チェック）。変更する場合は別PRで。

## 回帰確認状況

- run 46243056844（main, publish_release=false）: 全ジョブ success
- 既存 Windows x64 / Linux x64・arm64 のビルドパイプラインに変更なし
- v1.8.0 タグ・Release・12アセット: 未変更を確認済み
