// v1.9.1 候補の静的検証テスト。
// ・録音UI: モーダルを開くだけでは録音を開始しない構造になっているか
// ・updater: app_payload.zip 固定参照・v1.6.0 固定 URL が残っていないか
// ・ScreenViewer: ビルド/同梱経路が揃っているか
// ・起動時サーバー表示: 別アプリ誤認を防ぐ identity プローブがあるか
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('録音UI: 開くだけでは録音せず「録音開始」ボタンでのみ開始する', () => {
  const html = read('public/index.html');
  const js = read('public/app.js');
  const i18n = read('public/i18n.js');
  // モーダルと各状態のマークアップ
  for (const id of ['voice-modal', 'voice-idle', 'voice-recording', 'voice-review',
    'btn-voice-start', 'btn-rec-stop', 'btn-voice-attach', 'btn-voice-transcribe', 'btn-voice-discard']) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
  // openVoiceModal は録音を開始しない（getUserMedia/MediaRecorder.start を呼ばない）
  const openFn = js.match(/function openVoiceModal\(\) \{[\s\S]*?\n\}/);
  assert.ok(openFn, 'openVoiceModal not found');
  assert.ok(!/getUserMedia|mediaRecorder\.start|new MediaRecorder/.test(openFn[0]),
    'openVoiceModal must not start recording');
  // 録音開始は btn-voice-start → startRecording のみ
  assert.ok(/btnVoiceStart.*addEventListener\('click', startRecording\)/s.test(js));
  // マイク許可状態の表示
  assert.ok(js.includes('navigator.permissions.query'), 'mic permission status UI missing');
  assert.ok(i18n.includes('voicePermGranted') && i18n.includes('voicePermDenied'));
  // 停止後のメタ情報（名前/時間/サイズ）とプレビュー
  assert.ok(js.includes('voice-preview') || js.includes('voicePreview'));
  assert.ok(/voiceMetaEl\.textContent/.test(js));
  // 送信失敗時に添付を保持
  assert.ok(/catch \(err\) \{[\s\S]*?pendingAttachments はクリアしない/.test(js) ||
            /失敗時: pendingAttachments はクリアしない/.test(js));
});

test('updater: v1.6.0 固定の app_payload.zip URL が残っていない', () => {
  const updater = read('installer/Updater.cs');
  const setup = read('installer/Setup.cs');
  for (const [name, src] of [['Updater.cs', updater], ['Setup.cs', setup]]) {
    assert.ok(!src.includes('releases/download/v1.6.0'), `${name} still pins v1.6.0 URL`);
    assert.ok(!/DownloadUrl\s*=\s*"https:/.test(src), `${name} still has hardcoded DownloadUrl`);
  }
  // 現行リリース形式（BlockWhiz-Setup-*-win-x64.exe）を扱う
  assert.ok(updater.includes('BlockWhiz-Setup-'), 'Updater must accept BlockWhiz-Setup installer asset');
  assert.ok(setup.includes('ResolveLatestAssetUrl'), 'Setup must resolve asset URL dynamically');
  // app_payload.zip は旧形式として後方互換で残ってよいが、必須扱いしない
  assert.ok(updater.includes('app_payload.zip'));
});

test('ScreenViewer: ビルドと同梱経路が揃っている', () => {
  const sh = read('build-release.sh');
  const ps1 = read('installer/Build-Release.ps1');
  const web = read('src/server/webServer.ts');
  // build-release.sh が ScreenViewer を payload にステージする
  assert.ok(sh.includes('CraftMate_ScreenViewer.exe'), 'build-release.sh must stage ScreenViewer');
  // Build-Release.ps1 がコンパイルする（CI で release-artifacts に出力）
  assert.ok(ps1.includes('ScreenViewer.cs'), 'Build-Release.ps1 must compile ScreenViewer.cs');
  // webServer の候補パスにインストール先とペイロードルートがある
  assert.ok(web.includes("installationPath(), 'CraftMate_ScreenViewer.exe'"));
  assert.ok(web.includes("Programs', 'BlockWhiz'"), 'BlockWhiz install path candidate missing');
  // エラーメッセージが分かりやすい
  assert.ok(web.includes('missing from this installation'));
});

test('起動時サーバー表示: identity プローブと foreign/unknown 区別がある', () => {
  const main = read('electron/main.js');
  assert.ok(main.includes('probeDashboardState'), 'identity-aware probe missing');
  assert.ok(main.includes('isOurDashboard'), 'dashboard identity check missing');
  assert.ok(main.includes("'foreign'"), 'foreign server detection missing');
  assert.ok(main.includes('showPortConflictScreen'), 'port conflict screen missing');
  // 「Starting server…」は起動が必要な場合のみ表示（pre-probe の後）
  const preIdx = main.indexOf('probeDashboardState(1500)');
  const startIdx = main.indexOf('<p>Starting server…</p>');
  assert.ok(preIdx > -1 && startIdx > preIdx, 'Starting server must appear only after pre-flight probe');
});
