# BlockWhiz クラウド設定同期 設計・実装計画書（PoC → 本番化）

> 関連ファイル: `src/server/cloudAuth.ts`, `src/server/cloudSync.ts`, `tests/cloud-sync-poc.test.mjs`
>
> 本書は PR #46（クラウド同期ローカルモック PoC）のレビュー結果をもとに、端末固有設定の切り分け・安全策・本番機能要件・競合解決設計を定義したものです。実装・DB 構築・外部サービス接続は承認後に段階的に進めます。

---

## 1. `mcPort`・`webPort`・`username` の端末固有設定評価

PoC 版 `SYNCABLE_KEYS` には現在 `mcPort`, `webPort`, `username` が含まれていますが、複数端末運用時のトラブルを防ぐため、本番化時には以下の通り**端末ローカル固有（同期対象外またはオプトイン分離）へ再分類**することを推奨します。

| 設定キー | 複数端末で同期した場合のリスク | 本番での推奨扱い |
|---|---|---|
| `mcPort` | Minecraft の「LAN に公開」は毎回ポートが変わり、ローカルサーバーの待受ポートも PC ごとに異なる。他端末の古いポートで上書きされると接続失敗する。 | **端末固有（同期対象外推奨）** |
| `webPort` | ダッシュボード用ローカルポート（例: `3000`）。端末 A で別プロセス用に `3001` へ変更すると、端末 B のポート競合や起動失敗を誘発する。 | **端末固有（同期対象外推奨）** |
| `username` | 複数端末から同一 Minecraft サーバーへ同時接続する場合、同じユーザー名だと「別の場所からログインしたため切断」が起きる。 | **端末固有（または明示的オプトイン）** |

### 推奨される移行先 `SYNCABLE_KEYS`（コア共通設定）
- AI 設定: `provider`, `model`
- UI 設定: `animationsEnabled`, `reducedMotion`
- 行動方針 / 安全設定（後述の保護付き）: `mcVersion`, `botAllowCommands`, `botAllowDangerousCommands`, `botAllowFileOps`, `botAllowAutoguard`
- 依然として完全除外（非同期）: API キー各種、パスワード、RCON 認証情報、アクセストークン、リフレッシュトークン、接続先ホスト名 / IP（`mcHost`）、ローカルファイルパス

---

## 2. `botAllowDangerousCommands` 等・権限設定同期の安全策

`botAllowCommands`, `botAllowDangerousCommands`, `botAllowFileOps`, `botAllowAutoguard` は、他人の PC や別環境（検証用ワールド vs 本番・マルチサーバー等）に意図せず危険権限を持ち込むリスクがあります。同期する際は以下の多層防御を導入します。

1. **端末側セーフティキャップ（Fail-Closed）**:
   - 各端末にローカル専用の「権限上限ポリシー（例: 新規端末・未承認端末では `botAllowDangerousCommands = false` 固定）」を設け、クラウドから `true` が降ってきてもローカル上限を超えて自動有効化しない。
2. **権限昇格時の明示確認（Step-Up Approval）**:
   - 同期取り込み（`pull`）で `false → true` に変化する危険フラグを検出した場合、即座に反映せず「別端末で危険コマンド実行が有効化されています。この端末でも許可しますか？」という承認ダイアログ／通知バナーを表示し、ユーザー承認後のみローカル適用する。
3. **権限同期のグループ分離トグル**:
   - 端末設定に「安全権限（`botAllow*`）を同期対象に含める」チェックボックスを設け、既定値は OFF（または読み取り専用の通知のみ）とする。
4. **監査メタデータ保持**:
   - 更新元 `deviceId` と `updatedAt` を記録し、「どの端末がいつ権限を変更したか」を追跡・取り消し可能にする。

---

## 3. 本番化実装計画（追加必須要件）

### 3.1 スキーマバージョニング（`schemaVersion`）
- `SyncDoc` に `schemaVersion: number`（初期値 `1`）を追加する。
- 受信時処理：
  - `doc.schemaVersion === CURRENT_SCHEMA_VERSION`：そのまま適用。
  - `doc.schemaVersion < CURRENT_SCHEMA_VERSION`：クライアント側マイグレーター（v1 → v2 等）で変換して取り込む。
  - `doc.schemaVersion > CURRENT_SCHEMA_VERSION`（旧アプリが新端末の設定を受信した場合）：既知の `SYNCABLE_KEYS` のみ安全に抽出し、未知フィールドは無視して破壊的上書きを防ぐ（自動 push による新フィールド消去を防止するため、未知バージョン時は読み取り専用または確認付きとする）。

### 3.2 同期データサイズ制限
- **クライアント事前検証**: `push()` 時に `Buffer.byteLength(JSON.stringify(payload), 'utf8')` を計測し、上限（例: **16 KB**）超過時は送信前にエラーで停止。
- **サーバー検証**: Express / Edge API でボディ上限（例: `32 KB`）を設定し、超過時は `413 Payload Too Large` を返却。
- **DB 制約**: PostgreSQL 側に `CHECK (octet_length(settings::text) <= 32768)` を設定し、肥大化攻撃や想定外データ保存を防止。

### 3.3 同期データ削除・アカウント削除
- **同期データの単独削除（`DELETE /sync/settings`）**:
  - ログイン中ユーザーのみ実行可能（JWT 検証 + RLS）。
  - クラウド上の `sync_settings` レコードを即時削除し、ローカル設定は削除せず保持する（端末ごとの同期も自動的に OFF へ戻すオプションを提示）。
- **アカウント削除連動（`cloudDeleteAccount()`）**:
  - `auth.users`（およびアプリ内ユーザーテーブル）削除時に `ON DELETE CASCADE` で `sync_settings`・端末セッション・トークン履歴をすべて不可逆削除する。

### 3.4 端末ごとの同期 ON/OFF
- 各端末のローカル設定ファイル（クラウドには同期しない）に `cloudSyncEnabled: boolean`（既定 `false`）・`lastSyncedRevision: number | null`・`deviceId` を保持する。
- `cloudSyncEnabled === false` の端末では自動 `pull` / `push` を一切行わず、ログイン中でも完全ローカル設定で動作する。

### 3.5 段階的実装ロードマップ
1. **Phase A（型・プロトコル拡張）**: `SyncDoc` への `schemaVersion` 追加、16 KB サイズ上限チェック、`mcPort`/`webPort`/`username` の端末固有除外オプション追加。
2. **Phase B（サーバー / DB 実装）**: PostgreSQL テーブル + RLS（`auth.uid() = user_id`）、`GET/PUT/DELETE /sync/settings`、レート制限・サイズ検証。
3. **Phase C（UI / 競合解決・安全策統合）**: 設定画面への「端末ごとの同期 ON/OFF」「同期データ削除ボタン」「競合解決モーダル」「`botAllow*` 昇格確認ダイアログ」の実装。

---

## 4. 競合（`409 Conflict`）発生時のユーザー選択設計

`push()` 時にサーバー側 `revision` と端末の `baseRevision` が一致しない場合（`conflict: true` + 最新 `doc` を返却）、アプリはデータを一切自動上書きせず、ローカル未同期変更とサーバー最新設定の双方を保持した状態で以下の 3 つの解決手段をユーザーへ提示する。

| 選択肢 | 動作 | 推奨シナリオ |
|---|---|---|
| **1. クラウドの設定を採用（サーバー優先）** | サーバーの最新 `doc.settings` を `mergeRemoteSettings()` でローカルへ適用し、ローカルの `lastSyncedRevision` を `doc.revision` に更新する（ローカルのみの非同期設定・秘密情報は維持）。 | 別端末で行った最新変更に揃えたい場合 |
| **2. この端末の設定で上書き（ローカル優先）** | サーバーの現在 `doc.revision` を新しい `baseRevision` としてクライアントの現在設定を `push()` し直し、サーバーを新しい `revision + 1` に更新する。 | いま操作している端末の設定を正としたい場合 |
| **3. 項目別に比較して選択マージ（高度な解決）** | 差分があるキー（例: 端末では `model` を変更、別端末では `provider` を変更）のみを一覧表示し、キー単位で「この端末 / クラウド」を選択して合成オブジェクトを作成し、`baseRevision = doc.revision` で `push()` する。 | 両端末で別々の項目を編集した場合 |

### キャンセル・オフライン退避時の挙動
- ユーザーが競合ダイアログをキャンセルした場合、サーバー上の `doc.revision` も端末のローカル設定も変更せず保持する。
- 次回の起動時または手動同期時に再度 `pull` / 比較できる状態（`syncState = 'conflict'`）を維持する。
