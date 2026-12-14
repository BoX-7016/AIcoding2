/* 二维码自检：编码测试 URL 渲染成 PNG，目检定位图案与码型 */
'use strict';
const zlib = require('zlib');
const fs = require('fs');
const { encode } = require('../public/qr.js');

const text = 'http://10.22.37.132:3456/?room=1234';
const { size, matrix } = encode(text);
console.log('编码成功:', JSON.stringify(text), '版本尺寸:', size, '×', size);

// 结构检查
let ok = true;
const check = (cond, msg) => { if (!cond) { ok = false; console.error('FAIL:', msg); } };
// 左上定位图案 7×7 黑框
for (let i = 0; i < 7; i++) {
  check(matrix[0][i] === true, `finder top row ${i}`);
  check(matrix[6][i] === true, `finder bottom row ${i}`);
  check(matrix[i][0] === true, `finder left col ${i}`);
  check(matrix[i][6] === true, `finder right col ${i}`);
}
check(matrix[0][7] === false && matrix[7][0] === false && matrix[7][7] === false, 'separator');
check(matrix[size - 8][8] === true, 'dark module');
// 时序图案
for (let i = 8; i < size - 8; i++) check(matrix[6][i] === (i % 2 === 0), `timing row ${i}`);
console.log(ok ? '✅ 结构检查通过' : '❌ 结构检查失败');

/* ---- 独立解码验证：读回数据并比对 ---- */
const GFX = new Array(512), GFL = new Array(256);
(function () {
  let x = 1;
  for (let i = 0; i < 255; i++) { GFX[i] = x; GFL[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) GFX[i] = GFX[i - 255];
})();
const gm = (a, b) => (a === 0 || b === 0) ? 0 : GFX[GFL[a] + GFL[b]];
function rsPoly(deg) {
  let p = [1];
  for (let i = 0; i < deg; i++) {
    const n = new Array(p.length + 1).fill(0);
    for (let j = 0; j < p.length; j++) { n[j] ^= gm(p[j], GFX[i]); n[j + 1] ^= p[j]; }
    p = n;
  }
  return p;
}
function decode(text, matrix) {
  const version = 3, sz = 29;
  // 读格式信息（左上角 15 格：低位在前，cell0=bit0）
  const pos1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  let fmt = 0;
  const readBits = [];
  for (let i = 0; i < 15; i++) {
    const bit = matrix[pos1[i][0]][pos1[i][1]] ? 1 : 0;
    readBits.push(bit);
    fmt |= bit << i;
  }
  if (process.env.QR_DEBUG) console.log('读取位(LSB→MSB):', readBits.join(''));
  let mask = -1, matchedData = -1;
  for (let data = 0; data < 32; data++) {
    let d = data << 10;
    for (let i = 14; i >= 10; i--) if ((d >> i) & 1) d ^= 0x537 << (i - 10);
    if ((((data << 10) | d) ^ 0x5412) === fmt) { mask = data & 7; matchedData = data; break; }
  }
  if (mask < 0) return { err: '格式信息解码失败' };
  if (process.env.QR_DEBUG) console.log('  解码诊断: fmt=' + fmt.toString(2).padStart(15, '0') + ' data=' + matchedData + ' mask=' + mask);
  if ((matchedData >> 3) !== 0) return { err: 'ECC 不是 M' };
  // 功能模块图（与编码器一致的定位/时序/对齐/格式区/暗模块）
  const func = Array.from({ length: sz }, () => new Array(sz).fill(false));
  const pf = (r, c) => {
    for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && rr < sz && cc >= 0 && cc < sz) func[rr][cc] = true;
    }
  };
  pf(0, 0); pf(0, sz - 7); pf(sz - 7, 0);
  for (let i = 0; i < sz; i++) { func[6][i] = true; func[i][6] = true; }
  const ap = [6, 22];
  for (let ai = 0; ai < ap.length; ai++) for (let aj = 0; aj < ap.length; aj++) {
    if ((ai === 0 && aj === 0) || (ai === 0 && aj === ap.length - 1) || (ai === ap.length - 1 && aj === 0)) continue;
    const r = ap[ai], c = ap[aj];
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) func[r + dr][c + dc] = true;
  }
  for (const c of [0, 1, 2, 3, 4, 5, 7, 8]) func[8][c] = true;
  for (const r of [7, 5, 4, 3, 2, 1, 0]) func[r][8] = true;
  for (const c of [sz - 1, sz - 2, sz - 3, sz - 4, sz - 5, sz - 6, sz - 7, sz - 8]) func[8][c] = true;
  for (const r of [sz - 7, sz - 6, sz - 5, sz - 4, sz - 3, sz - 2, sz - 1]) func[r][8] = true;
  func[sz - 8][8] = true;
  // 去掩码 + 之字形读取数据位
  const formulas = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];
  const f = formulas[mask];
  const bits = [];
  let up = true;
  for (let c = sz - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    for (let k = 0; k < sz; k++) {
      const r = up ? sz - 1 - k : k;
      for (const cc of [c, c - 1]) {
        if (!func[r][cc]) bits.push((matrix[r][cc] !== f(r, cc)) ? 1 : 0);
      }
    }
    up = !up;
  }
  // 码字 + 去交织（v3-M：总 70，纠错 26/块，1 块 44 数据）
  const [totalCw, ecPerBlock, g1n, g1d, g2n, g2d] = [70, 26, 1, 44, 0, 0];
  const cws = [];
  for (let i = 0; i < totalCw; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    cws.push(b);
  }
  if (process.env.QR_DEBUG) {
    const { buildData: bd } = require('../public/qr.js');
    const enc = bd(text);
    for (let i = 0; i < enc.codewords.length; i++) {
      if (enc.codewords[i] !== cws[i]) {
        console.log(`首个差异码字 @${i}: 编码=${enc.codewords[i].toString(16)} 解码=${cws[i].toString(16)}（总 ${enc.codewords.length}）`);
        break;
      }
    }
  }
  const blocks = [];
  let pos = 0;
  for (let b = 0; b < g1n; b++) blocks.push(cws.slice(pos, pos + g1d + ecPerBlock)), pos += g1d + ecPerBlock;
  for (let b = 0; b < g2n; b++) blocks.push(cws.slice(pos, pos + g2d + ecPerBlock)), pos += g2d + ecPerBlock;
  // 纠错校验：重新计算 ECC 比对
  for (const blk of blocks) {
    const data = blk.slice(0, blk.length - ecPerBlock);
    const ecc = blk.slice(blk.length - ecPerBlock);
    const gen = rsPoly(ecPerBlock);
    const res = data.concat(new Array(ecPerBlock).fill(0));
    for (let i = 0; i < data.length; i++) {
      const co = res[i];
      if (!co) continue;
      for (let j = 0; j < gen.length; j++) res[i + j] ^= gm(gen[j], co);
    }
    const expect = res.slice(data.length);
    for (let i = 0; i < ecPerBlock; i++) if (expect[i] !== ecc[i]) return { err: `ECC 不匹配 块内偏移 ${i}` };
  }
  // 数据位解码（字节模式）
  const dataBits = [];
  for (const blk of blocks) for (const b of blk.slice(0, blk.length - ecPerBlock)) for (let j = 7; j >= 0; j--) dataBits.push((b >> j) & 1);
  const mode = dataBits.slice(0, 4).join('');
  if (mode !== '0100') return { err: '模式不是字节模式: ' + mode };
  let len = 0;
  for (let i = 0; i < 8; i++) len = (len << 1) | dataBits[4 + i];
  const out = [];
  for (let i = 0; i < len; i++) {
    let ch = 0;
    for (let j = 0; j < 8; j++) ch = (ch << 1) | dataBits[12 + i * 8 + j];
    out.push(ch);
  }
  const decoded = Buffer.from(out).toString('utf8');
  if (decoded !== text) return { err: `内容不匹配: ${JSON.stringify(decoded)} ≠ ${JSON.stringify(text)}` };
  return { ok: true, mask, len };
}
const dec = decode(text, matrix);
if (dec.ok) console.log(`✅ 独立解码回读成功（掩码 ${dec.mask}，${dec.len} 字节）`);
else { console.error('❌ 解码失败:', dec.err); process.exit(1); }

// 渲染 PNG（放大 8 倍 + 4 模块静区）
const scale = 8, quiet = 4;
const W = (size + quiet * 2) * scale;
const px = Buffer.alloc(W * W * 3);
for (let r = 0; r < W; r++) {
  for (let c = 0; c < W; c++) {
    const qr = Math.floor(r / scale) - quiet, qc = Math.floor(c / scale) - quiet;
    const dark = qr >= 0 && qr < size && qc >= 0 && qc < size && matrix[qr][qc];
    const i = (r * W + c) * 3;
    px[i] = px[i + 1] = px[i + 2] = dark ? 0 : 255;
  }
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const tb = Buffer.from(type, 'ascii');
  let crc = ~0;
  const buf = Buffer.concat([tb, data]);
  for (const b of buf) { crc ^= b; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1)); }
  const crcB = Buffer.alloc(4); crcB.writeUInt32BE((~crc) >>> 0);
  return Buffer.concat([len, tb, data, crcB]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(W, 4);
ihdr[8] = 8; ihdr[9] = 2; // 8bit RGB
const raw = Buffer.alloc((W * 3 + 1) * W);
for (let r = 0; r < W; r++) { raw[r * (W * 3 + 1)] = 0; px.copy(raw, r * (W * 3 + 1) + 1, r * W * 3, (r + 1) * W * 3); }
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
fs.writeFileSync(require('path').join(__dirname, 'qr-test.png'), png);
console.log('qr-test.png 已生成', png.length, 'bytes');
process.exit(ok ? 0 : 1);
