// Bedrock Dashboard アイコン生成（依存なし）。512x512 PNG を zlib+手書きで生成。
// シアン系の「◈」風ダイヤ + B の文字風グリフ。差別化のため BlockWhiz(緑/青系)と色相を変える。
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SIZE = 512;

function crc32(buf) {
  let c, table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  c = -1;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// ピクセル描画: 角丸背景 + ダイヤ + 「B」
const px = new Uint8Array(SIZE * SIZE * 4);
function set(x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const i = (y * SIZE + x) * 4;
  px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
}
function roundedRect(x0, y0, x1, y1, rad, r, g, b) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const cx = Math.max(x0 + rad, Math.min(x, x1 - rad));
    const cy = Math.max(y0 + rad, Math.min(y, y1 - rad));
    if ((x - cx) ** 2 + (y - cy) ** 2 <= rad * rad || (x >= x0 + rad && x <= x1 - rad) || (y >= y0 + rad && y <= y1 - rad)) set(x, y, r, g, b);
  }
}
function diamond(cx, cy, w, h, r, g, b) {
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const dx = Math.abs(x - cx) / (w / 2), dy = Math.abs(y - cy) / (h / 2);
    if (dx + dy <= 1) set(x, y, r, g, b);
  }
}
// 簡易「B」: 縦棒 + 上下の膨らみを矩形で近似
function letterB(cx, cy, s, r, g, b) {
  const t = Math.max(4, s / 10);
  // stem
  for (let y = cy - s; y <= cy + s; y++) for (let x = cx - s * 0.55; x <= cx - s * 0.55 + t * 2; x++) set(Math.round(x), y, r, g, b);
  // upper bowl
  for (let y = cy - s; y <= cy - s * 0.1; y++) {
    const w = Math.sqrt(Math.max(0, 1 - ((y - (cy - s * 0.55)) / (s * 0.45)) ** 2)) * s * 0.9;
    for (let x = cx - s * 0.55; x <= cx - s * 0.55 + w; x++) set(Math.round(x), y, r, g, b);
  }
  // lower bowl
  for (let y = cy + s * 0.1; y <= cy + s; y++) {
    const w = Math.sqrt(Math.max(0, 1 - ((y - (cy + s * 0.55)) / (s * 0.45)) ** 2)) * s * 0.9;
    for (let x = cx - s * 0.55; x <= cx - s * 0.55 + w; x++) set(Math.round(x), y, r, g, b);
  }
}

// 背景: 濃紺角丸 + シアンのダイヤ + 白いB
roundedRect(0, 0, SIZE - 1, SIZE - 1, 96, 15, 23, 42);   // #0f172a
roundedRect(8, 8, SIZE - 9, SIZE - 9, 88, 30, 41, 59);   // #1e293b 内側
// グラデーション風の上部ハイライト
for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
  const i = (y * SIZE + x) * 4;
  if (px[i + 3] > 0) {
    const t = 1 - y / SIZE;
    px[i] = Math.min(255, px[i] + Math.round(10 * t));
    px[i + 1] = Math.min(255, px[i + 1] + Math.round(14 * t));
    px[i + 2] = Math.min(255, px[i + 2] + Math.round(22 * t));
  }
}
diamond(SIZE / 2, SIZE / 2 - 30, 300, 300, 56, 189, 248); // #38bdf8
letterB(SIZE / 2 - 8, SIZE / 2 - 30, 110, 15, 23, 42);    // 紺のB

// PNG エンコード
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0; // filter none
  Buffer.from(px.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (SIZE * 4 + 1) + 1);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8bit RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
const out = path.join(__dirname, '..', 'icon.png');
fs.writeFileSync(out, png);
console.log('wrote', out, png.length, 'bytes');
