# BlockWhiz プラットフォーム / CPU アーキテクチャ対応表

最終更新: v1.8.0 時点

## サポートマトリクス

| OS | アーキテクチャ | 配布形式 | 状態 | 備考 |
|---|---|---|---|---|
| Windows | x64 | NSIS Setup / portable exe | ✅ リリース済み (v1.7.0〜) | コード署名は未設定（SmartScreen警告あり） |
| Windows | ARM64 | NSIS Setup / portable exe | 🔨 CIビルド検証済み（`build-windows-arm64`、run 46240044088） | ネイティブ ARM64（win-arm64 Electron/Node/ネイティブモジュールをCIログで確認）。Windows on ARM の x64 エミュレーションとは別物。実機インストール・起動は未検証。Release 同梱は未定 |
| Windows | x86 (32bit) | — | ❌ 非対応 | 下記「Windows x86 を非対応とする理由」参照 |
| Linux | x64 | AppImage / deb / tar.gz | ✅ リリース済み (v1.8.0〜) | deb は x64 のみ |
| Linux | ARM64 | AppImage / tar.gz | ✅ リリース済み (v1.8.0〜) | deb なし（fpm が x86_64 バイナリのため） |
| macOS | ARM64 (Apple Silicon) | DMG（未署名） | 🔨 CIビルド検証済み（`build-macos` arm64 レグ、run 46240071244） | 署名・公証なし。Gatekeeper 警告あり。DMG内 craftmate-node/sharp の Mach-O cputype=ARM64 確認済み。実機起動は未検証 |
| macOS | x64 (Intel) | DMG（未署名） | 🔨 CIビルド検証済み（`build-macos` x64 レグ macos-15-intel、run 46240071244） | 同上。cputype=x86_64 確認済み。実機起動は未検証 |
| Android | ARM64 | APK（検討中） | 📋 設計のみ | `docs/android.md` 参照。Mineflayer は MCPE 非対応のため別プロトコル設計が必要 |
| iOS / iPadOS | ARM64 | App Store / TestFlight（検討中） | 📋 設計のみ | `docs/ios.md` 参照。Apple Developer 登録・署名・実機テストが前提 |

## Windows x86 (32bit) を非対応とする理由

技術調査の結果、以下の理由で 32bit Windows ビルドは実用的でないと判断した。

1. **better-sqlite3 に win32-ia32 プリビルドが存在しない**
   同梱プリビルドは `darwin-{arm64,x64}` / `linux-{arm64,x64, musl-*}` / `win32-{x64,arm64}` のみ。
   ia32 向けはソースからの node-gyp ビルドが必要で、32bit Node.js + 32bit MSVC
   ツールチェーンを CI に構築する必要がある（コスト・保守性ともに見合わない）。

2. **主要ネイティブ依存の対応状況**
   - `sharp`: `@img/sharp-win32-ia32` optional dependency は存在する（対応可能）
   - `screenshot-desktop`: JS + .bat/PowerShell ベースでアーキ中立（対応可能）
   - Node.js 公式 `win-x86` / Electron `win32-ia32` バイナリは存在する（配布面は可能）

3. **実需**
   Windows 10/11 の 32bit 環境はごく少数。x64 版は Windows 10/11 64bit で広く動作し、
   Windows on ARM は ARM64 版または x64 エミュレーションでカバーされる。

結論: 「対応済み」とはせず、非対応として明記する。32bit 需要が確認された場合は
better-sqlite3 の ia32 ソースビルド環境を整備して再検討する。

## Windows ARM64 の位置づけ

- `windows-11-arm` GitHub-hosted ランナーでネイティブビルド（`build-windows-arm64` ジョブ）
- x64 ランナーからのクロスビルドは不可: `sharp` 等の optionalDependencies が
  `npm ci` 時にプラットフォームでフィルタされ、win32-arm64 向けバイナリが欠落する
- Windows on ARM 64bit は既存 x64 版をエミュレーション実行可能だが、
  本ジョブはネイティブ ARM64 成果物（`BlockWhiz-*-win-arm64.*`）を生成する
- Release への同梱は現時点で未定（リリースアセット許可リストは12ファイル固定）

## macOS の署名・公証について

- CI（`build-macos` ジョブ）は Apple Developer Program 未契約のため **未署名 DMG** を生成する
- `electron-builder` 設定: `identity: null` / `hardenedRuntime: false` / `gatekeeperAssess: false`
- ユーザーが初回起動時に Gatekeeper 警告を受ける。回避手順は配布ページにて案内予定
- 署名・公証（Developer ID 証明書 + notarytool）には Apple Developer Program
  （年額）と証明書管理が必要。秘密鍵・資格情報はリポジトリにコミットしない

## Linux インストール自動化

`scripts/install-blockwhiz-linux.sh` が OS/arch 自動判定・DL・SHA256検証・
配置（tarball/AppImage/deb）を行う。詳細は配布ページの Linux カードを参照。
