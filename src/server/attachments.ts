import type { ChatAttachment } from '../ai/llmClient.js';

// アップロード添付の検証・分類・一時保管。
// ファイル名/MIME は信用せず、先頭バイト（magic number）で実形式を判定する。

export const LIMITS = {
  image: 8 * 1024 * 1024,   // 8MB
  pdf: 10 * 1024 * 1024,    // 10MB
  audio: 10 * 1024 * 1024,  // 10MB
  text: 2 * 1024 * 1024,    // 2MB（抽出後は TEXT_MAX_CHARS に切詰）
  textChars: 100_000,
  rawBody: 15 * 1024 * 1024, // HTTPボディ全体の上限（base64ではなく生バイト）
  storeTtlMs: 15 * 60 * 1000,
  maxPerMessage: 4,
};

const DANGEROUS_EXT = new Set([
  'exe', 'dll', 'com', 'scr', 'pif', 'msi', 'msp', 'bat', 'cmd', 'ps1', 'psm1',
  'vbs', 'vbe', 'js', 'jse', 'ws', 'wsf', 'wsh', 'sh', 'bash', 'zsh', 'jar',
  'app', 'deb', 'rpm', 'apk', 'ipa', 'dmg', 'reg', 'inf', 'hta', 'cpl', 'msc',
]);

export interface StoredAttachment extends ChatAttachment {
  id: string;
  name: string;
  size: number;
  expiresAt: number;
  // アップロードした認証ユーザー（craftmateUser）。他ユーザーは消費できない。
  owner: string;
}

const store = new Map<string, StoredAttachment>();
let idCounter = 0;

// メモリ枯渇対策: 保管件数と概算サイズの上限。超過時は古いものから退避する。
const MAX_STORE_ENTRIES = 24;
const MAX_STORE_CHARS = 64 * 1024 * 1024;

function approxChars(a: StoredAttachment): number {
  return (a.data ? a.data.length : 0) + (a.text ? a.text.length : 0);
}

function evictIfNeeded(): void {
  let total = 0;
  for (const a of store.values()) total += approxChars(a);
  for (const [id, a] of store) {
    if (store.size <= MAX_STORE_ENTRIES && total <= MAX_STORE_CHARS) break;
    total -= approxChars(a);
    store.delete(id);
  }
}

function sweepStore(): void {
  const now = Date.now();
  for (const [id, a] of store) {
    if (a.expiresAt <= now) store.delete(id);
  }
}

export function putAttachment(a: Omit<StoredAttachment, 'id' | 'expiresAt' | 'owner'>, owner: string): StoredAttachment {
  sweepStore();
  const id = `att-${Date.now().toString(36)}-${(++idCounter).toString(36)}`;
  const stored: StoredAttachment = { ...a, id, expiresAt: Date.now() + LIMITS.storeTtlMs, owner };
  store.set(id, stored);
  evictIfNeeded();
  return stored;
}

// owner が一致する添付のみ取り出して消費する。他ユーザーの添付は
// 消費も削除もせずそのまま残す（所有者が後で使える）。
export function takeAttachments(ids: string[], owner: string): StoredAttachment[] {
  sweepStore();
  const out: StoredAttachment[] = [];
  for (const id of ids.slice(0, LIMITS.maxPerMessage)) {
    const a = store.get(String(id));
    if (a && a.owner === owner) { out.push(a); store.delete(id); }
  }
  return out;
}

export function dropAttachment(id: string): void { store.delete(String(id)); }

export function sanitizeFileName(raw: string): string {
  // パストラバーサル・制御文字・過剰長を排除
  let name = String(raw || '')
    .replace(/[\\/]+/g, '_')          // パス区切りを潰す
    .replace(/\.\.+/g, '.')          // ".." を潰す
    .replace(/[\u0000-\u001f\u007f]/g, '')    // 制御文字除去
    .replace(/^\.+/, '')             // 先頭ドット除去
    .trim();
  if (!name) name = 'file';
  if (name.length > 120) {
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
    name = name.slice(0, 120 - ext.length) + ext;
  }
  return name;
}

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

function hasDangerousExt(name: string): boolean {
  return DANGEROUS_EXT.has(extOf(name));
}

function startsWith(buf: Buffer, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

function ascii(buf: Buffer, start: number, len: number): string {
  return buf.toString('latin1', start, start + len);
}

export type SniffedKind = 'image' | 'pdf' | 'audio' | 'text' | 'unsupported';

export function sniffKind(buf: Buffer, name: string): { kind: SniffedKind; mime: string } {
  // PNG
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: 'image', mime: 'image/png' };
  // JPEG
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg' };
  // GIF
  if (ascii(buf, 0, 6) === 'GIF87a' || ascii(buf, 0, 6) === 'GIF89a') return { kind: 'image', mime: 'image/gif' };
  // WebP: RIFF....WEBP
  if (buf.length > 12 && ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WEBP') return { kind: 'image', mime: 'image/webp' };
  // BMP（一般的だがAI入力非対応のことが多いのでimageとして送る）
  if (ascii(buf, 0, 2) === 'BM') return { kind: 'image', mime: 'image/bmp' };
  // PDF
  if (ascii(buf, 0, 5) === '%PDF-') return { kind: 'pdf', mime: 'application/pdf' };
  // WAV: RIFF....WAVE
  if (buf.length > 12 && ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WAVE') return { kind: 'audio', mime: 'audio/wav' };
  // OGG
  if (ascii(buf, 0, 4) === 'OggS') return { kind: 'audio', mime: 'audio/ogg' };
  // FLAC
  if (ascii(buf, 0, 4) === 'fLaC') return { kind: 'audio', mime: 'audio/flac' };
  // WebM/MKV: EBML
  if (startsWith(buf, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: 'audio', mime: 'audio/webm' };
  // MP3: ID3 or frame sync
  if (ascii(buf, 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return { kind: 'audio', mime: 'audio/mpeg' };
  // M4A/MP4: ....ftyp
  if (buf.length > 12 && ascii(buf, 4, 4) === 'ftyp') return { kind: 'audio', mime: 'audio/mp4' };
  // ZIPベースの文書（docx/xlsx等）は安全のため非対応とする
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) return { kind: 'unsupported', mime: 'application/zip' };

  // テキスト判定: NULなし・UTF-8として妥当・制御文字が少ない
  const ext = extOf(name);
  const textExts = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'yaml', 'yml', 'text']);
  if (textExts.has(ext) || ext === '') {
    const sample = buf.subarray(0, Math.min(buf.length, 8192));
    if (sample.includes(0)) return { kind: 'unsupported', mime: 'application/octet-stream' };
    const s = sample.toString('utf8');
    // U+FFFD 置換文字が多い=バイナリの可能性
    const bad = (s.match(/\uFFFD/g) || []).length;
    if (bad > sample.length / 100) return { kind: 'unsupported', mime: 'application/octet-stream' };
    return { kind: 'text', mime: 'text/plain' };
  }
  return { kind: 'unsupported', mime: 'application/octet-stream' };
}

export function extractText(buf: Buffer): { text: string; truncated: boolean } {
  let text = buf.toString('utf8');
  // BOM除去
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const truncated = text.length > LIMITS.textChars;
  if (truncated) text = text.slice(0, LIMITS.textChars);
  return { text, truncated };
}

export interface UploadResult {
  ok: boolean;
  error?: string;
  attachment?: {
    id: string; kind: string; name: string; size: number;
    textPreview?: string; truncated?: boolean;
  };
}

// 生バイトのアップロードを検証して保管する。owner は認証済みユーザー識別子。
export function handleUpload(fileName: string, declaredMime: string, buf: Buffer, owner: string): UploadResult {
  void declaredMime; // MIMEは信用しない（sniffで実形式を判定）
  if (!owner) return { ok: false, error: '認証が必要です。ログインしてから再度お試しください。' };
  const name = sanitizeFileName(fileName);
  if (hasDangerousExt(name)) {
    return { ok: false, error: `このファイル形式（.${extOf(name)}）はセキュリティ上アップロードできません。` };
  }
  if (buf.length === 0) return { ok: false, error: '空のファイルはアップロードできません。' };

  const { kind, mime } = sniffKind(buf, name);
  if (kind === 'unsupported') {
    return { ok: false, error: 'このファイル形式には対応していません。画像（PNG/JPEG/WebP）、PDF、テキスト（TXT/MD/CSV/JSON）、音声（WebM/OGG/WAV/MP3/M4A）を選択してください。' };
  }

  const limit = kind === 'image' ? LIMITS.image : kind === 'pdf' ? LIMITS.pdf : kind === 'audio' ? LIMITS.audio : LIMITS.text;
  if (buf.length > limit) {
    const mb = Math.round(limit / 1024 / 1024);
    return { ok: false, error: `ファイルサイズが上限（${mb}MB）を超えています。` };
  }

  const base: Omit<StoredAttachment, 'id' | 'expiresAt' | 'owner'> = {
    kind: kind as ChatAttachment['kind'],
    mime,
    name,
    size: buf.length,
    data: buf.toString('base64'),
  };
  if (kind === 'text') {
    const { text, truncated } = extractText(buf);
    base.text = text;
    base.textTruncated = truncated;
  }
  const stored = putAttachment(base, owner);
  return {
    ok: true,
    attachment: {
      id: stored.id, kind: stored.kind, name: stored.name, size: stored.size,
      textPreview: stored.text ? stored.text.slice(0, 80) : undefined,
      truncated: stored.textTruncated,
    },
  };
}
