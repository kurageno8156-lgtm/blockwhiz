// findReleaseAsset のOS/arch/配布形式選択テスト
// 実行: npm run build && node tests/release-asset.test.mjs
import assert from 'node:assert/strict';

const { findReleaseAsset, isBlockWhizReleaseTag, selectBlockWhizRelease } = await import('../dist/server/releaseAsset.js');

const V = '1.9.0';
const assets = [
  { name: `BlockWhiz-Setup-${V}-win-x64.exe`, browser_download_url: 'https://github.com/x/y/releases/download/v/setup-x64.exe', digest: 'sha256:' + 'a'.repeat(64) },
  { name: `BlockWhiz-Setup-${V}-win-arm64.exe`, browser_download_url: 'https://github.com/x/y/releases/download/v/setup-arm64.exe', digest: 'sha256:' + 'b'.repeat(64) },
  { name: `BlockWhiz-${V}-win-x64-portable.exe`, browser_download_url: 'https://github.com/x/y/releases/download/v/port-x64.exe', digest: 'sha256:' + 'c'.repeat(64) },
  { name: `BlockWhiz-${V}-win-arm64-portable.exe`, browser_download_url: 'https://github.com/x/y/releases/download/v/port-arm64.exe', digest: 'sha256:' + 'd'.repeat(64) },
  { name: `BlockWhiz-${V}-linux-x64.AppImage`, browser_download_url: 'https://github.com/x/y/releases/download/v/appimage-x64', digest: 'sha256:' + 'e'.repeat(64) },
  { name: `BlockWhiz-${V}-linux-arm64.AppImage`, browser_download_url: 'https://github.com/x/y/releases/download/v/appimage-arm64', digest: 'sha256:' + 'f'.repeat(64) },
  { name: `BlockWhiz-macos-${V}-x64.dmg`, browser_download_url: 'https://github.com/x/y/releases/download/v/dmg-x64', digest: 'sha256:' + '1'.repeat(64) },
  { name: `BlockWhiz-macos-${V}-arm64.dmg`, browser_download_url: 'https://github.com/x/y/releases/download/v/dmg-arm64', digest: 'sha256:' + '2'.repeat(64) },
  { name: 'CraftMate_Setup.exe', browser_download_url: 'https://github.com/x/y/releases/download/v/old-setup.exe' },
];

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message}`); }
}

console.log('== findReleaseAsset ==');

test('win32 nsis x64 → Setup x64 + digest', () => {
  const a = findReleaseAsset(assets, 'win32', 'x64', V, 'nsis');
  assert.equal(a.name, `BlockWhiz-Setup-${V}-win-x64.exe`);
  assert.equal(a.digest, 'sha256:' + 'a'.repeat(64));
});

test('win32 nsis arm64 → Setup arm64（x64と混同しない）', () => {
  const a = findReleaseAsset(assets, 'win32', 'arm64', V, 'nsis');
  assert.equal(a.name, `BlockWhiz-Setup-${V}-win-arm64.exe`);
});

test('win32 portable x64 → portable exe（Setup を選ばない）', () => {
  const a = findReleaseAsset(assets, 'win32', 'x64', V, 'portable');
  assert.equal(a.name, `BlockWhiz-${V}-win-x64-portable.exe`);
});

test('win32 portable arm64 → portable arm64', () => {
  const a = findReleaseAsset(assets, 'win32', 'arm64', V, 'portable');
  assert.equal(a.name, `BlockWhiz-${V}-win-arm64-portable.exe`);
});

test('win32 mode未指定はnsis扱い（後方互換）', () => {
  const a = findReleaseAsset(assets, 'win32', 'x64', V);
  assert.equal(a.name, `BlockWhiz-Setup-${V}-win-x64.exe`);
});

test('win32 portableアセット無し → undefined（Setupにフォールバックしない）', () => {
  const noPort = assets.filter(a => !a.name.includes('portable'));
  const a = findReleaseAsset(noPort, 'win32', 'x64', V, 'portable');
  assert.equal(a, undefined);
});

test('linux x64 → AppImage x64', () => {
  const a = findReleaseAsset(assets, 'linux', 'x64', V, 'appimage');
  assert.equal(a.name, `BlockWhiz-${V}-linux-x64.AppImage`);
});

test('linux arm64 → AppImage arm64', () => {
  const a = findReleaseAsset(assets, 'linux', 'arm64', V, 'appimage');
  assert.equal(a.name, `BlockWhiz-${V}-linux-arm64.AppImage`);
});

test('linux manual(deb/tar.gz) でも AppImage を選ぶ（万能形式）', () => {
  const a = findReleaseAsset(assets, 'linux', 'x64', V, 'manual');
  assert.equal(a.name, `BlockWhiz-${V}-linux-x64.AppImage`);
});

test('darwin x64 → DMG x64（手動DL用）', () => {
  const a = findReleaseAsset(assets, 'darwin', 'x64', V, 'manual');
  assert.equal(a.name, `BlockWhiz-macos-${V}-x64.dmg`);
});

test('darwin arm64 → DMG arm64（Intelと混同しない）', () => {
  const a = findReleaseAsset(assets, 'darwin', 'arm64', V, 'manual');
  assert.equal(a.name, `BlockWhiz-macos-${V}-arm64.dmg`);
});

test('旧 CraftMate_Setup.exe フォールバック（win32 nsis）', () => {
  const old = [{ name: 'CraftMate_Setup.exe', browser_download_url: 'https://github.com/x/y/releases/download/v1/old.exe' }];
  const a = findReleaseAsset(old, 'win32', 'x64', V, 'nsis');
  assert.equal(a.name, 'CraftMate_Setup.exe');
});

test('アセット空 → undefined', () => {
  assert.equal(findReleaseAsset([], 'win32', 'x64', V, 'nsis'), undefined);
  assert.equal(findReleaseAsset(null, 'linux', 'x64', V), undefined);
});

test('他OSアセットを誤選択しない（win32にlinuxアセットのみ）', () => {
  const linuxOnly = assets.filter(a => a.name.includes('linux'));
  assert.equal(findReleaseAsset(linuxOnly, 'win32', 'x64', V, 'nsis'), undefined);
});

// --- isBlockWhizRelease: BlockWhiz と bedrock-dashboard リリースの取り違え防止 ---
// releases/latest は作成日時が最新のリリースを返すため、
// bedrock-dashboard-vX.Y.Z が BlockWhiz より新しいと誤取得される。
// タグが semver 形式のものだけを BlockWhiz リリースとして扱う。

test('isBlockWhizReleaseTag: BlockWhiz タグのみ true', () => {
  assert.equal(isBlockWhizReleaseTag('v1.9.1'), true);
  assert.equal(isBlockWhizReleaseTag('v10.0.0'), true);
});

test('isBlockWhizReleaseTag: bedrock-dashboard タグは false', () => {
  assert.equal(isBlockWhizReleaseTag('bedrock-dashboard-v0.1.2'), false);
  assert.equal(isBlockWhizReleaseTag('bedrock-dashboard-v10.0.0'), false);
});

test('isBlockWhizReleaseTag: 非 semver / 空タグは false', () => {
  assert.equal(isBlockWhizReleaseTag('latest'), false);
  assert.equal(isBlockWhizReleaseTag('1.9.1'), false); // v 接頭辞必須
  assert.equal(isBlockWhizReleaseTag('v1.10.0-rc.1'), false);
  assert.equal(isBlockWhizReleaseTag(''), false);
  assert.equal(isBlockWhizReleaseTag(null), false);
  assert.equal(isBlockWhizReleaseTag(undefined), false);
  assert.equal(isBlockWhizReleaseTag('v2147483648.0.0'), false); // C# Version の上限と一致
});

test('selectBlockWhizRelease: bedrock が最新でも BlockWhiz リリースを選べる', () => {
  // GitHub API の releases 一覧を模倣（新しい順）
  const releases = [
    { tag_name: 'bedrock-dashboard-v0.1.2', draft: false, prerelease: false },
    { tag_name: 'v1.9.3', draft: true, prerelease: false },
    { tag_name: 'v1.9.2', draft: false, prerelease: true },
    { tag_name: 'v1.9.1', draft: false, prerelease: false },
    { tag_name: 'v1.9.0', draft: false, prerelease: false },
  ];
  assert.equal(selectBlockWhizRelease(releases).tag_name, 'v1.9.1');
  // bedrock のみ → undefined（誤って BlockWhiz 扱いしない）
  assert.equal(selectBlockWhizRelease([releases[0]]), undefined);
  assert.equal(selectBlockWhizRelease([{ tag_name: 'v1.9.9' }]), undefined); // 不完全なリリース情報を安定版扱いしない
  assert.equal(selectBlockWhizRelease([]), undefined);
  assert.equal(selectBlockWhizRelease(null), undefined);
});

test('selectBlockWhizRelease: 数値が同じ表記ゆれタグは序数順で決定する', () => {
  const releases = [
    { tag_name: 'v01.9.1', draft: false, prerelease: false },
    { tag_name: 'v1.9.1', draft: false, prerelease: false },
  ];
  assert.equal(selectBlockWhizRelease(releases).tag_name, 'v1.9.1');
});

test('selectBlockWhizRelease: bedrock-dashboard / RC / draft / prerelease 混在時に安定版 vX.Y.Z のみを選ぶ', () => {
  const mixed = [
    { tag_name: 'bedrock-dashboard-v0.2.0', draft: false, prerelease: false },
    { tag_name: 'v1.9.3', draft: true, prerelease: false },
    { tag_name: 'v1.9.2', draft: false, prerelease: true },
    { tag_name: 'v1.9.2-rc.1', draft: false, prerelease: false },
    { tag_name: '1.9.2', draft: false, prerelease: false },
    { tag_name: 'v1.9.1', draft: false, prerelease: false },
    { tag_name: 'v1.9.0', draft: false, prerelease: false },
  ];
  assert.equal(selectBlockWhizRelease(mixed)?.tag_name, 'v1.9.1');
  assert.equal(selectBlockWhizRelease(mixed.slice(0, 5)), undefined);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
