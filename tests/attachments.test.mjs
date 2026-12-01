// 添付ファイル検証・分類・保管ロジックのテスト。
// 実行: node tests/attachments.test.mjs
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mod = await import(pathToFileURL(path.join(root, 'src', 'server', 'attachments.ts')).href);
const { sanitizeFileName, sniffKind, extractText, handleUpload, takeAttachments, putAttachment, dropAttachment, LIMITS } = mod;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message}`); }
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(64)]);
const PDF = Buffer.from('%PDF-1.4\n%fake\n');
const TXT = Buffer.from('こんにちは、これはテストです。\nline2\n', 'utf8');
const CSV = Buffer.from('a,b,c\n1,2,3\n', 'utf8');
const JSON_BUF = Buffer.from('{"key":"value"}', 'utf8');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(128)]);
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(64)]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64)]);

// --- sniffKind ---

test('sniff: PNG → image/png', () => assert.equal(sniffKind(PNG, 'a.png').kind, 'image'));
test('sniff: JPEG → image', () => assert.equal(sniffKind(JPEG, 'a.jpg').kind, 'image'));
test('sniff: WebP → image/webp', () => assert.equal(sniffKind(WEBP, 'a.webp').mime, 'image/webp'));
test('sniff: PDF → pdf', () => assert.equal(sniffKind(PDF, 'a.pdf').kind, 'pdf'));
test('sniff: TXT拡張子+UTF8 → text', () => assert.equal(sniffKind(TXT, 'a.txt').kind, 'text'));
test('sniff: CSV → text', () => assert.equal(sniffKind(CSV, 'a.csv').kind, 'text'));
test('sniff: JSON → text', () => assert.equal(sniffKind(JSON_BUF, 'a.json').kind, 'text'));
test('sniff: WAV → audio', () => assert.equal(sniffKind(WAV, 'a.wav').kind, 'audio'));
test('sniff: WebM(EBML) → audio', () => assert.equal(sniffKind(WEBM, 'a.webm').kind, 'audio'));
test('sniff: MZバイナリ+不明拡張子 → unsupported', () => assert.equal(sniffKind(EXE, 'a.bin').kind, 'unsupported'));
test('sniff: NUL混入テキスト → unsupported', () => {
  const b = Buffer.concat([Buffer.from('abc'), Buffer.from([0]), Buffer.from('def')]);
  assert.equal(sniffKind(b, 'a.txt').kind, 'unsupported');
});
test('sniff: .exe拡張子でも中身がPNGならimage（拡張子偽装はsniffが勝つ）', () => {
  assert.equal(sniffKind(PNG, 'evil.exe').kind, 'image');
});

// --- sanitizeFileName ---

test('sanitize: パストラバーサル除去', () => {
  for (const bad of ['../../etc/passwd', '..\\..\\win.ini', 'a/../../b.png', '..']) {
    const s = sanitizeFileName(bad);
    assert.ok(!s.includes('..'), `${bad} → ${s}`);
    assert.ok(!s.includes('/') && !s.includes('\\'), `${bad} → ${s}`);
  }
});
test('sanitize: 制御文字・先頭ドット除去', () => {
  assert.ok(!sanitizeFileName('.hidden').startsWith('.'));
});
test('sanitize: 空→file、長さ120制限', () => {
  assert.equal(sanitizeFileName(''), 'file');
  assert.ok(sanitizeFileName('a'.repeat(200) + '.txt').length <= 120);
});

// --- handleUpload ---

test('upload: PNG受理・kind=image・base64格納', () => {
  const r = handleUpload('photo.png', 'image/png', PNG, 'user-a');
  assert.ok(r.ok);
  assert.equal(r.attachment.kind, 'image');
  assert.ok(r.attachment.id.startsWith('att-'));
});

test('upload: .exe拒否（危険拡張子）', () => {
  const r = handleUpload('virus.exe', 'application/octet-stream', EXE, 'user-a');
  assert.equal(r.ok, false);
  assert.match(r.error, /セキュリティ/);
});

test('upload: .bat拒否', () => {
  const r = handleUpload('run.bat', 'text/plain', Buffer.from('echo hi'), 'user-a');
  assert.equal(r.ok, false);
});

test('upload: 非対応形式拒否（zip/docx）', () => {
  const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(32)]);
  const r = handleUpload('doc.docx', 'application/vnd...', zip, 'user-a');
  assert.equal(r.ok, false);
  assert.match(r.error, /対応していません/);
});

test('upload: 容量超過拒否（画像>8MB）', () => {
  const big = Buffer.concat([PNG, Buffer.alloc(LIMITS.image)]);
  const r = handleUpload('big.png', 'image/png', big, 'user-a');
  assert.equal(r.ok, false);
  assert.match(r.error, /上限/);
});

test('upload: テキストは内容抽出され text に格納', () => {
  const r = handleUpload('note.txt', 'text/plain', TXT, 'user-a');
  assert.ok(r.ok);
  assert.equal(r.attachment.kind, 'text');
  const stored = takeAttachments([r.attachment.id], 'user-a');
  assert.equal(stored[0].text, 'こんにちは、これはテストです。\nline2\n');
});

test('upload: 空ファイル拒否', () => {
  const r = handleUpload('empty.txt', 'text/plain', Buffer.alloc(0), 'user-a');
  assert.equal(r.ok, false);
});

test('upload: ファイル名サニタイズが保管名に反映', () => {
  const r = handleUpload('../../evil/../../photo.png', 'image/png', PNG, 'user-a');
  assert.ok(r.ok);
  assert.ok(!r.attachment.name.includes('..'));
  assert.ok(!r.attachment.name.includes('/'));
});

// --- 保管・取り出し ---

test('store: takeAttachments で取り出すと削除される', () => {
  const a = putAttachment({ kind: 'image', mime: 'image/png', name: 'x.png', size: 1, data: 'AA==' }, 'user-a');
  const got = takeAttachments([a.id], 'user-a');
  assert.equal(got.length, 1);
  assert.equal(takeAttachments([a.id], 'user-a').length, 0);
});

test('store: 存在しないIDは無視', () => {
  assert.equal(takeAttachments(['att-nope'], 'user-a').length, 0);
});

test('store: dropAttachment で削除', () => {
  const a = putAttachment({ kind: 'text', mime: 'text/plain', name: 'x.txt', size: 1, text: 'hi' }, 'user-a');
  dropAttachment(a.id);
  assert.equal(takeAttachments([a.id], 'user-a').length, 0);
});

test('store: maxPerMessage 超過分は取り出されない', () => {
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(putAttachment({ kind: 'text', mime: 'text/plain', name: `f${i}.txt`, size: 1, text: 'x' }, 'user-a').id);
  const got = takeAttachments(ids, 'user-a');
  assert.equal(got.length, LIMITS.maxPerMessage);
});

test('store: 保管上限を超えると古いものから退避される', () => {
  const ids = [];
  for (let i = 0; i < 40; i++) {
    ids.push(putAttachment({ kind: 'text', mime: 'text/plain', name: `cap${i}.txt`, size: 1, text: 'x' }, 'user-a').id);
  }
  // 先頭20件は退避済みのはず（上限24）
  const early = takeAttachments(ids.slice(0, 10), 'user-a');
  assert.equal(early.length, 0);
  const rest = takeAttachments(ids.slice(10), 'user-a');
  assert.ok(rest.length <= 24);
});

// --- extractText ---

test('extractText: BOM除去・長文切詰', () => {
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('abc')]);
  assert.equal(extractText(bom).text, 'abc');
  const long = Buffer.from('x'.repeat(LIMITS.textChars + 10), 'utf8');
  const r = extractText(long);
  assert.equal(r.truncated, true);
  assert.equal(r.text.length, LIMITS.textChars);
});

// --- ユーザー紐付け ---

test('owner: 他ユーザーは添付を消費できない（所有者の添付は残る）', () => {
  const r = handleUpload('secret.png', 'image/png', PNG, 'user-a');
  assert.ok(r.ok);
  const id = r.attachment.id;
  // user-b が同じIDを指定しても取り出せない
  assert.equal(takeAttachments([id], 'user-b').length, 0);
  // 消費されていないので user-a は後から取り出せる
  const got = takeAttachments([id], 'user-a');
  assert.equal(got.length, 1);
  assert.equal(got[0].owner, 'user-a');
  // 取り出し後は誰も取り出せない
  assert.equal(takeAttachments([id], 'user-a').length, 0);
  assert.equal(takeAttachments([id], 'user-b').length, 0);
});

test('owner: 混在IDでも他人の分はスキップされる', () => {
  const a = handleUpload('a.txt', 'text/plain', TXT, 'user-a');
  const b = handleUpload('b.txt', 'text/plain', TXT, 'user-b');
  const got = takeAttachments([a.attachment.id, b.attachment.id], 'user-a');
  assert.equal(got.length, 1);
  assert.equal(got[0].owner, 'user-a');
  // user-b の添付は消費されず残っている
  const gotB = takeAttachments([b.attachment.id], 'user-b');
  assert.equal(gotB.length, 1);
});

test('owner: ownerなしのアップロードは拒否', () => {
  const r = handleUpload('x.png', 'image/png', PNG, '');
  assert.equal(r.ok, false);
  assert.match(r.error, /認証/);
});

test('owner: putAttachment にownerが記録される', () => {
  const a = putAttachment({ kind: 'text', mime: 'text/plain', name: 'o.txt', size: 1, text: 'x' }, 'cloud:42');
  assert.equal(takeAttachments([a.id], 'local:alice').length, 0);
  assert.equal(takeAttachments([a.id], 'cloud:42').length, 1);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
