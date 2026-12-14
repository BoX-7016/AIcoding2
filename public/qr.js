/* QR 码生成器（纯 JS 零依赖，字节模式，ECC 级别 M，自动选择版本 1-10）
 * 用法：drawQR(text, canvas) —— 把 text 编码成二维码画到 canvas 上 */
'use strict';

/* GF(256) 与里德-所罗门 */
const GF_EXP = new Array(512);
const GF_LOG = new Array(256);
(function initGF() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x; GF_LOG[x] = i;
    x <<= 1; if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();
const gmul = (a, b) => (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];

function rsPolyGen(deg) {
  let p = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array(p.length + 1).fill(0);
    for (let j = 0; j < p.length; j++) {
      next[j] ^= gmul(p[j], GF_EXP[i]);
      next[j + 1] ^= p[j];
    }
    p = next;
  }
  return p;
}
function rsEncode(data, ecCount) {
  const gen = rsPolyGen(ecCount);
  const res = data.concat(new Array(ecCount).fill(0));
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j++) res[i + j] ^= gmul(gen[j], coef);
  }
  return res.slice(data.length);
}

/* ECC 级别 M 的分块表（版本 1-10）：[总码字, 每块纠错码字, 块1数量, 块1数据, 块2数量, 块2数据] */
const RS_TABLE_M = [
  null,
  [26, 10, 1, 16, 0, 0],
  [44, 16, 1, 28, 0, 0],
  [70, 26, 1, 44, 0, 0],
  [100, 18, 2, 50, 0, 0],
  [134, 24, 2, 67, 0, 0],
  [172, 16, 4, 43, 0, 0],
  [196, 18, 4, 49, 0, 0],
  [242, 22, 2, 60, 2, 61],
  [292, 22, 3, 58, 2, 59],
  [346, 26, 4, 69, 1, 70],
];
/* 字节模式容量（版本 -> 字节数），ECC M */
const CAPACITY_M = [0, 14, 26, 42, 62, 84, 106, 122, 152, 180, 213];
/* 对齐图案中心坐标 */
const ALIGN_POS = [
  null, null, [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];

function pickVersion(len) {
  for (let v = 1; v <= 10; v++) if (len <= CAPACITY_M[v]) return v;
  throw new Error('二维码内容过长');
}

function buildData(text) {
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  const version = pickVersion(bytes.length);
  const [, ecPerBlock, g1n, g1d, g2n, g2d] = RS_TABLE_M[version];
  const totalCw = RS_TABLE_M[version][0];
  const dataCw = totalCw - ecPerBlock * (g1n + g2n);
  const bits = [];
  const pushBits = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  pushBits(4, 4);                        // 字节模式
  pushBits(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  // 终止符 + 补齐
  pushBits(0, Math.min(4, dataCw * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const pads = [0xec, 0x11];
  for (let i = 0; bits.length < dataCw * 8; i++) pushBits(pads[i % 2], 8);
  const data = [];
  for (let i = 0; i < dataCw; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    data.push(b);
  }
  // 分块 + 纠错
  const blocks = [];
  let pos = 0;
  for (let b = 0; b < g1n; b++) blocks.push({ data: data.slice(pos, pos + g1d), ecc: null }), pos += g1d;
  for (let b = 0; b < g2n; b++) blocks.push({ data: data.slice(pos, pos + g2d), ecc: null }), pos += g2d;
  for (const blk of blocks) blk.ecc = rsEncode(blk.data, ecPerBlock);
  // 交织
  const out = [];
  for (let i = 0; i < g1d; i++) for (const blk of blocks) if (i < blk.data.length) out.push(blk.data[i]);
  for (let i = 0; i < g2d; i++) for (const blk of blocks) if (blk.data.length > g1d && i < blk.data.length - g1d) out.push(blk.data[g1d + i]);
  for (let i = 0; i < ecPerBlock; i++) for (const blk of blocks) out.push(blk.ecc[i]);
  // 剩余位
  const rem = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0][version];
  for (let i = 0; i < rem; i++) out.push(0);
  return { version, size: 17 + version * 4, codewords: out };
}

function buildMatrix(version, size, codewords) {
  const m = Array.from({ length: size }, () => new Array(size).fill(null));
  const func = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (r, c, v) => { if (r >= 0 && r < size && c >= 0 && c < size) { m[r][c] = v; func[r][c] = true; } };
  // 定位图案 + 分隔符
  const placeFinder = (r, c) => {
    for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
      const inF = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      set(rr, cc, inF ? (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)) : false);
    }
  };
  placeFinder(0, 0); placeFinder(0, size - 7); placeFinder(size - 7, 0);
  // 时序图案
  for (let i = 8; i < size - 8; i++) {
    if (m[6][i] === null) set(6, i, i % 2 === 0);
    if (m[i][6] === null) set(i, 6, i % 2 === 0);
  }
  // 对齐图案
  const ap = ALIGN_POS[version];
  if (ap) {
    for (const r of ap) for (const c of ap) {
      if (m[r][c] !== null) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
        const v = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        set(r + dr, c + dc, v);
      }
    }
  }
  // 格式信息预留（按规范位序 bit14→bit0，跳过时序格 (8,6)/(6,8)，暗模块 (4v+9,8) 不属于格式区）
  const formatCells = [];
  const markFormat = (r, c) => { m[r][c] = null; func[r][c] = true; formatCells.push([r, c]); };
  for (const c of [0, 1, 2, 3, 4, 5, 7, 8]) markFormat(8, c);
  for (const r of [7, 5, 4, 3, 2, 1, 0]) markFormat(r, 8);
  for (const c of [size - 1, size - 2, size - 3, size - 4, size - 5, size - 6, size - 7, size - 8]) markFormat(8, c);
  for (const r of [size - 7, size - 6, size - 5, size - 4, size - 3, size - 2, size - 1]) markFormat(r, 8);
  // 暗模块（必须在格式区标记之后）
  m[size - 8][8] = true; func[size - 8][8] = true;
  // 数据摆放（之字形，跳过功能模块）
  const free = [];
  let up = true;
  for (let c = size - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    for (let k = 0; k < size; k++) {
      const r = up ? size - 1 - k : k;
      for (const cc of [c, c - 1]) {
        if (!func[r][cc]) free.push([r, cc]);
      }
    }
    up = !up;
  }
  let bitIdx = 0;
  for (const [r, c] of free) {
    if (bitIdx >= codewords.length * 8) { m[r][c] = false; continue; }
    m[r][c] = ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1;
    bitIdx++;
  }
  return { m, func, formatCells };
}

/* 格式信息 BCH */
const FORMAT_MASKS = [];
(function initFormat() {
  const gen = 0x537;
  for (let data = 0; data < 32; data++) {
    let d = data << 10;
    for (let i = 14; i >= 10; i--) if ((d >> i) & 1) d ^= gen << (i - 10);
    FORMAT_MASKS.push(((data << 10) | d) ^ 0x5412);
  }
})();
const ECC_M_FORMAT_BITS = 0; // M = 00

function applyMask(m, size, maskId, func) {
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
  const f = formulas[maskId];
  const out = m.map((row, r) => row.map((v, c) => (func[r][c] || v === null ? v : (v !== f(r, c)))));
  return out;
}

function penalty(m, size) {
  let score = 0;
  // 连续同色
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (m[r][c] === m[r][c - 1]) { run++; if (run === 5) score += 3; else if (run > 5) score++; }
      else run = 1;
    }
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (m[r][c] === m[r - 1][c]) { run++; if (run === 5) score += 3; else if (run > 5) score++; }
      else run = 1;
    }
  }
  // 2x2 同色块
  for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++) {
    if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
  }
  // 定位图案相似
  const pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const pat2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (let r = 0; r < size; r++) for (let c = 0; c < size - 10; c++) {
    let ok1 = true, ok2 = true;
    for (let i = 0; i < 11; i++) {
      if (m[r][c + i] !== pat1[i]) ok1 = false;
      if (m[r][c + i] !== pat2[i]) ok2 = false;
    }
    if (ok1 || ok2) score += 40;
  }
  for (let c = 0; c < size; c++) for (let r = 0; r < size - 10; r++) {
    let ok1 = true, ok2 = true;
    for (let i = 0; i < 11; i++) {
      if (m[r + i][c] !== pat1[i]) ok1 = false;
      if (m[r + i][c] !== pat2[i]) ok2 = false;
    }
    if (ok1 || ok2) score += 40;
  }
  // 深浅比例
  let dark = 0;
  for (const row of m) for (const v of row) if (v) dark++;
  const pct = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

function encode(text) {
  const { version, size, codewords } = buildData(text);
  const { m, func, formatCells } = buildMatrix(version, size, codewords);
  let best = null, bestScore = Infinity, bestMask = -1;
  for (let mask = 0; mask < 8; mask++) {
    const masked = applyMask(m, size, mask, func);
    // 填格式信息（两份拷贝，各 15 位；矩阵摆放为低位在前：cell0=bit0 … cell14=bit14）
    const fmt = FORMAT_MASKS[(ECC_M_FORMAT_BITS << 3) | mask];
    for (let i = 0; i < 15; i++) {
      const bit = ((fmt >> i) & 1) === 1;
      masked[formatCells[i][0]][formatCells[i][1]] = bit;
      masked[formatCells[i + 15][0]][formatCells[i + 15][1]] = bit;
    }
    const sc = penalty(masked, size);
    if (sc < bestScore) { bestScore = sc; best = masked; bestMask = mask; }
  }
  if (process.env.QR_DEBUG) {
    console.log('编码器: 选中掩码=' + bestMask, 'formatCells 前15=' + JSON.stringify(formatCells.slice(0, 15).map(([r, c]) => `(${r},${c})=${best[r][c] ? 1 : 0}`)));
  }
  return { size, matrix: best };
}

/* 画到 canvas：quiet zone 4 模块，自动缩放 */
function drawQR(text, canvas, opts) {
  const opts2 = opts || {};
  const { size, matrix } = encode(text);
  const quiet = 4;
  const scale = Math.floor(Math.min(canvas.width, canvas.height) / (size + quiet * 2));
  const off = Math.floor(((size + quiet * 2) * scale - canvas.width) / -2);
  const ctx = canvas.getContext('2d');
  const bg = opts2.bg || '#ffffff';
  const fg = opts2.fg || '#222222';
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = fg;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c]) {
        ctx.fillRect(off + (c + quiet) * scale, off + (r + quiet) * scale, scale, scale);
      }
    }
  }
  return { size, scale };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { encode, drawQR, pickVersion, buildData, buildMatrix };
}
