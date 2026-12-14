/* 生成游戏图标 icon.png（192×192，程序化绘制：橙底圆角 + 玉米棒），零依赖 */
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

const W = 192, H = 192;
const px = Buffer.alloc(W * H * 4);

function setPx(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
}

const inRounded = (x, y, rad) => {
  const cx = Math.min(Math.max(x, rad), W - 1 - rad);
  const cy = Math.min(Math.max(y, rad), H - 1 - rad);
  return (x - cx) * (x - cx) + (y - cy) * (y - cy) <= rad * rad;
};
const inEllipse = (x, y, cx, cy, rx, ry) => {
  const dx = (x - cx) / rx, dy = (y - cy) / ry;
  return dx * dx + dy * dy <= 1;
};

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    if (!inRounded(x, y, 40)) continue;
    const t = y / H;
    const r = Math.round(255 - 20 * t), g = Math.round(195 - 45 * t), b = Math.round(77 - 30 * t);
    setPx(x, y, r, g, b, 255);
  }
}
// 玉米棒
const cx = 96, cy = 96, rx = 46, ry = 60;
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    if (!inEllipse(x, y, cx, cy, rx, ry)) continue;
    let col = [255, 210, 74];
    const gx = Math.floor((x - (cx - rx)) / 11) * 11 + (cx - rx);
    const gy = Math.floor((y - (cy - ry)) / 15) * 15 + (cy - ry);
    if (Math.abs(x - gx) < 2 && gx > cx - rx + 4 && gx < cx + rx - 4) col = [184, 118, 29];
    if (Math.abs(y - gy) < 2) col = [214, 148, 42];
    // 边缘加深
    const e = Math.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2);
    const f = 1 - 0.18 * Math.max(0, e - 0.75);
    setPx(x, y, Math.round(col[0] * f), Math.round(col[1] * f), Math.round(col[2] * f), 255);
  }
}
// 玉米叶（两片）
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    if (y < cy + 20 || y > cy + 62) continue;
    const t = (y - (cy + 20)) / 42;
    const leafL = cx - 30 - t * 42 + (x < cx ? (y - cy) * 0.15 : 0);
    const leafR = cx + 30 + t * 42 + (x > cx ? (y - cy) * 0.15 : 0);
    if (x > leafL - 9 && x < leafL + 9 && x < cx - 8) setPx(x, y, 79, 157, 58, 255);
    if (x > leafR - 9 && x < leafR + 9 && x > cx + 8) setPx(x, y, 62, 130, 45, 255);
  }
}

// PNG 编码
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeB = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeB, data])) >>> 0);
  return Buffer.concat([len, typeB, data, crc]);
}
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c;
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8bit RGBA

const raw = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) {
  raw[y * (W * 4 + 1)] = 0;
  px.copy(raw, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

fs.writeFileSync(path.join(__dirname, '..', 'public', 'icon.png'), png);
console.log('icon.png 生成完成:', png.length, 'bytes');
