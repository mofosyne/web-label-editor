// SPDX-License-Identifier: GPL-3.0-or-later
// Data Matrix encoder (ECC 200, ISO/IEC 16022), with the rectangular
// extension sizes of ISO/IEC 21471 (DMRE): long, low symbols that suit
// narrow tape. Returns { rows, cols, modules } where modules[y][x] is true
// for dark (the finder and clock patterns included, no quiet zone).
//
// Text is UTF-8. It is encoded whole in whichever of ASCII (digits in
// pairs), C40 (capitals and digits), Text (lower case and digits) or
// Base 256 gives the fewest codewords.

// [rows, cols, data regions down, data regions across, error correction
// codewords, interleaved blocks]; DMRE sizes are marked with a 7th entry.
const SIZES = [
  [10, 10, 1, 1, 5, 1], [12, 12, 1, 1, 7, 1], [14, 14, 1, 1, 10, 1], [16, 16, 1, 1, 12, 1],
  [18, 18, 1, 1, 14, 1], [20, 20, 1, 1, 18, 1], [22, 22, 1, 1, 20, 1], [24, 24, 1, 1, 24, 1],
  [26, 26, 1, 1, 28, 1], [32, 32, 2, 2, 36, 1], [36, 36, 2, 2, 42, 1], [40, 40, 2, 2, 48, 1],
  [44, 44, 2, 2, 56, 1], [48, 48, 2, 2, 68, 1], [52, 52, 2, 2, 84, 2], [64, 64, 4, 4, 112, 2],
  [72, 72, 4, 4, 144, 4], [80, 80, 4, 4, 192, 4], [88, 88, 4, 4, 224, 4], [96, 96, 4, 4, 272, 4],
  [104, 104, 4, 4, 336, 6], [120, 120, 6, 6, 408, 6], [132, 132, 6, 6, 496, 8], [144, 144, 6, 6, 620, 10],
  [8, 18, 1, 1, 7, 1], [8, 32, 1, 2, 11, 1], [12, 26, 1, 1, 14, 1], [12, 36, 1, 2, 18, 1],
  [16, 36, 1, 2, 24, 1], [16, 48, 1, 2, 28, 1],
  [8, 48, 1, 2, 15, 1, 1], [8, 64, 1, 4, 18, 1, 1], [8, 80, 1, 4, 22, 1, 1], [8, 96, 1, 4, 28, 1, 1],
  [8, 120, 1, 6, 32, 1, 1], [8, 144, 1, 6, 36, 1, 1], [12, 64, 1, 4, 27, 1, 1], [12, 88, 1, 4, 36, 1, 1],
  [16, 64, 1, 4, 36, 1, 1], [20, 36, 1, 2, 28, 1, 1], [20, 44, 1, 2, 34, 1, 1], [20, 64, 1, 4, 42, 1, 1],
  [22, 48, 1, 2, 38, 1, 1], [24, 48, 1, 2, 41, 1, 1], [24, 64, 1, 4, 46, 1, 1], [26, 40, 1, 2, 38, 1, 1],
  [26, 48, 1, 2, 42, 1, 1], [26, 64, 1, 4, 50, 1, 1],
].map(([rows, cols, rv, rh, ecc, blocks, dmre]) => {
  const total = Math.floor(((rows - 2 * rv) * (cols - 2 * rh)) / 8);
  return { rows, cols, rv, rh, ecc, blocks, data: total - ecc, rect: rows !== cols, dmre: !!dmre };
});

// Every symbol size, for a size picker: { id: '16x48', rows, cols, data,
// rect, dmre }, square ones first, then the standard rectangles, then DMRE.
export const DM_SIZES = SIZES.map((s) => ({ id: `${s.rows}x${s.cols}`, rows: s.rows, cols: s.cols, data: s.data, rect: s.rect, dmre: s.dmre }));

// The sizes a shape allows: square, rect (the six standard rectangles) or
// dmre (those and the DMRE ones).
export function dmSizesFor(shape) {
  return SIZES.filter((s) => (shape === 'square' ? !s.rect : shape === 'dmre' ? s.rect : s.rect && !s.dmre));
}

// ---- Reed–Solomon over GF(256), polynomial 0x12D ----

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x12d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

const generators = new Map();
// Coefficients of (x - a^1)(x - a^2)...(x - a^n), highest power first, the
// leading 1 left out.
function generator(n) {
  if (!generators.has(n)) {
    let g = [1];
    for (let i = 1; i <= n; i++) {
      const next = new Array(g.length + 1).fill(0);
      g.forEach((c, j) => {
        next[j] ^= c;
        next[j + 1] ^= mul(c, EXP[i]);
      });
      g = next;
    }
    generators.set(n, g.slice(1));
  }
  return generators.get(n);
}

function rsCheck(data, n) {
  const g = generator(n);
  const rem = new Array(n).fill(0);
  for (const d of data) {
    const f = d ^ rem[0];
    rem.shift();
    rem.push(0);
    for (let i = 0; i < n; i++) rem[i] ^= mul(g[i], f);
  }
  return rem;
}

// Data codewords plus their error correction, interleaved over the blocks.
function withEcc(data, size) {
  const { blocks, ecc } = size;
  const per = ecc / blocks;
  const checks = [];
  for (let b = 0; b < blocks; b++) checks.push(rsCheck(data.filter((_, i) => i % blocks === b), per));
  // 144 x 144: its two shorter blocks' error correction comes first, as
  // readers expect (ISO/IEC 16022's own quirk).
  if (data.length === 1558) checks.unshift(...checks.splice(8, 2));
  const out = data.slice();
  for (let i = 0; i < ecc; i++) out.push(checks[i % blocks][Math.floor(i / blocks)]);
  return out;
}

// ---- Encodation ----

const ASCII_PAD = 129;
const LATCH_C40 = 230;
const LATCH_B256 = 231;
const LATCH_TEXT = 239;
const UNLATCH = 254;
const UPPER_SHIFT = 235;

function utf8(text) {
  return [...new TextEncoder().encode(text)];
}

function asciiCodewords(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    const n = bytes[i + 1];
    if (b >= 48 && b <= 57 && n >= 48 && n <= 57) {
      out.push(130 + (b - 48) * 10 + (n - 48));
      i++;
    } else if (b < 128) {
      out.push(b + 1);
    } else {
      out.push(UPPER_SHIFT, b - 127);
    }
  }
  return out;
}

// C40 / Text values of one byte. Basic sets: space, digits, then capitals
// (C40) or small letters (Text); everything else through a shift.
function triValues(b, text) {
  if (b >= 128) return [1, 30, ...triValues(b - 128, text)];
  if (b === 32) return [3];
  if (b >= 48 && b <= 57) return [b - 44];
  const basic = text ? b >= 97 && b <= 122 : b >= 65 && b <= 90;
  if (basic) return [b - (text ? 83 : 51)];
  if (b < 32) return [0, b];
  if (b <= 47) return [1, b - 33];
  if (b <= 64) return [1, b - 43];
  if (b <= 95 && b >= 91) return [1, b - 69];
  // Shift 3: the case the basic set doesn't have.
  if (text) return [2, b === 96 ? 0 : b <= 90 ? b - 64 : b - 96];
  return [2, b - 96];
}

// Whole triplets (ending on a character) in C40 or Text; whatever is left
// over goes in ASCII after an unlatch. { head, tail }: tail is ASCII and
// the unlatch is left for the caller, who drops it when the symbol is full.
function triCodewords(bytes, text) {
  const head = [LATCH_C40 + (text ? LATCH_TEXT - LATCH_C40 : 0)];
  let vals = [];
  let used = 0;
  for (let i = 0; i < bytes.length; i++) {
    vals.push(...triValues(bytes[i], text));
    if (vals.length % 3 === 0) {
      for (let k = 0; k < vals.length; k += 3) {
        const v = 1600 * vals[k] + 40 * vals[k + 1] + vals[k + 2] + 1;
        head.push(v >> 8, v & 255);
      }
      vals = [];
      used = i + 1;
    }
  }
  return { head, tail: asciiCodewords(bytes.slice(used)) };
}

const rand255 = (v, pos) => {
  const t = v + ((149 * pos) % 255) + 1;
  return t <= 255 ? t : t - 256;
};

function base256Codewords(bytes) {
  const n = bytes.length;
  const len = n <= 249 ? [n] : [Math.floor(n / 250) + 249, n % 250];
  // Positions count from 1 over the whole codeword stream; the latch is 1.
  return [LATCH_B256, ...[...len, ...bytes].map((v, i) => rand255(v, i + 2))];
}

// The candidates' codewords as they would fill `cap` data codewords, or
// null if they don't fit.
function fitted(cand, cap) {
  if (cand.head) {
    const { head, tail } = cand;
    if (!tail.length && head.length === cap) return head;
    const all = [...head, UNLATCH, ...tail];
    return all.length <= cap ? all : null;
  }
  return cand.length <= cap ? cand : null;
}

function pad(cw, cap) {
  const out = cw.slice();
  if (out.length < cap) out.push(ASCII_PAD);
  while (out.length < cap) {
    const pos = out.length + 1;
    const t = ASCII_PAD + ((149 * pos) % 253) + 1;
    out.push(t <= 254 ? t : t - 254);
  }
  return out;
}

// ---- Placement (ISO/IEC 16022 Annex F) ----

function placement(nrow, ncol) {
  const grid = new Int32Array(nrow * ncol).fill(-1); // codeword*8 + bit, or -2 for the fixed corner
  const set = (r, c, cw, bit) => {
    if (r < 0) { r += nrow; c += 4 - ((nrow + 4) % 8); }
    if (c < 0) { c += ncol; r += 4 - ((ncol + 4) % 8); }
    if (r >= nrow) r -= nrow; // only some DMRE sizes reach here
    grid[r * ncol + c] = cw * 8 + bit;
  };
  const utah = (r, c, cw) => {
    set(r - 2, c - 2, cw, 0); set(r - 2, c - 1, cw, 1); set(r - 1, c - 2, cw, 2); set(r - 1, c - 1, cw, 3);
    set(r - 1, c, cw, 4); set(r, c - 2, cw, 5); set(r, c - 1, cw, 6); set(r, c, cw, 7);
  };
  const corner1 = (cw) => {
    set(nrow - 1, 0, cw, 0); set(nrow - 1, 1, cw, 1); set(nrow - 1, 2, cw, 2); set(0, ncol - 2, cw, 3);
    set(0, ncol - 1, cw, 4); set(1, ncol - 1, cw, 5); set(2, ncol - 1, cw, 6); set(3, ncol - 1, cw, 7);
  };
  const corner2 = (cw) => {
    set(nrow - 3, 0, cw, 0); set(nrow - 2, 0, cw, 1); set(nrow - 1, 0, cw, 2); set(0, ncol - 4, cw, 3);
    set(0, ncol - 3, cw, 4); set(0, ncol - 2, cw, 5); set(0, ncol - 1, cw, 6); set(1, ncol - 1, cw, 7);
  };
  const corner3 = (cw) => {
    set(nrow - 3, 0, cw, 0); set(nrow - 2, 0, cw, 1); set(nrow - 1, 0, cw, 2); set(0, ncol - 2, cw, 3);
    set(0, ncol - 1, cw, 4); set(1, ncol - 1, cw, 5); set(2, ncol - 1, cw, 6); set(3, ncol - 1, cw, 7);
  };
  const corner4 = (cw) => {
    set(nrow - 1, 0, cw, 0); set(nrow - 1, ncol - 1, cw, 1); set(0, ncol - 3, cw, 2); set(0, ncol - 2, cw, 3);
    set(0, ncol - 1, cw, 4); set(1, ncol - 3, cw, 5); set(1, ncol - 2, cw, 6); set(1, ncol - 1, cw, 7);
  };
  const free = (r, c) => grid[r * ncol + c] === -1;

  let cw = 0;
  let r = 4;
  let c = 0;
  do {
    if (r === nrow && c === 0) corner1(cw++);
    if (r === nrow - 2 && c === 0 && ncol % 4) corner2(cw++);
    if (r === nrow - 2 && c === 0 && ncol % 8 === 4) corner3(cw++);
    if (r === nrow + 4 && c === 2 && !(ncol % 8)) corner4(cw++);
    // Up and to the right.
    do {
      if (r < nrow && c >= 0 && free(r, c)) utah(r, c, cw++);
      r -= 2;
      c += 2;
    } while (r >= 0 && c < ncol);
    r += 1;
    c += 3;
    // Down and to the left.
    do {
      if (r >= 0 && c < ncol && free(r, c)) utah(r, c, cw++);
      r += 2;
      c -= 2;
    } while (r < nrow && c >= 0);
    r += 3;
    c += 1;
  } while (r < nrow || c < ncol);
  // An unfilled bottom-right corner gets the fixed checker pattern.
  if (free(nrow - 1, ncol - 1)) {
    grid[(nrow - 1) * ncol + ncol - 1] = -2;
    grid[(nrow - 2) * ncol + ncol - 2] = -2;
  }
  return grid;
}

// Picks the size: `shape` square, rect or dmre, `size` an id from DM_SIZES
// (or 'auto' for the smallest that fits).
export function encodeDataMatrix(text, { shape = 'square', size = 'auto' } = {}) {
  const bytes = utf8(String(text));
  if (!bytes.length) throw new Error('Nothing to encode');
  const cands = [asciiCodewords(bytes), triCodewords(bytes, false), triCodewords(bytes, true), base256Codewords(bytes)];
  const pool = size && size !== 'auto' ? SIZES.filter((s) => `${s.rows}x${s.cols}` === size) : dmSizesFor(shape);
  if (!pool.length) throw new Error(`Unknown Data Matrix size ${size}`);
  // Smallest area first; among equal areas, the lower symbol.
  const order = pool.slice().sort((a, b) => a.rows * a.cols - b.rows * b.cols || a.rows - b.rows);
  for (const s of order) {
    const options = cands.map((c) => fitted(c, s.data)).filter(Boolean);
    if (!options.length) continue;
    const best = options.reduce((a, b) => (b.length < a.length ? b : a));
    return { rows: s.rows, cols: s.cols, modules: draw(s, withEcc(pad(best, s.data), s)) };
  }
  const most = Math.max(...pool.map((s) => s.data));
  const need = Math.min(...cands.map((c) => (c.head ? c.head.length + 1 + c.tail.length : c.length)));
  throw new Error(size && size !== 'auto'
    ? `Too much for a ${size.replace('x', ' × ')} Data Matrix (needs ${need} codewords, holds ${most}); pick a bigger size or Auto`
    : `Too much for one Data Matrix (needs ${need} codewords, the largest ${shape === 'square' ? '' : 'rectangle '}holds ${most})`);
}

function draw(s, codewords) {
  const rh = s.rows / s.rv; // region height and width, finder included
  const rw = s.cols / s.rh;
  const nrow = s.rows - 2 * s.rv;
  const ncol = s.cols - 2 * s.rh;
  const grid = placement(nrow, ncol);
  const modules = Array.from({ length: s.rows }, () => new Array(s.cols).fill(false));
  for (let y = 0; y < s.rows; y++) {
    for (let x = 0; x < s.cols; x++) {
      const ly = y % rh;
      const lx = x % rw;
      let dark;
      if (lx === 0 || ly === rh - 1) dark = true; // solid L: left and bottom
      else if (ly === 0) dark = lx % 2 === 0; // clock along the top
      else if (lx === rw - 1) dark = ly % 2 === 1; // clock down the right
      else {
        const r = Math.floor(y / rh) * (rh - 2) + ly - 1;
        const c = Math.floor(x / rw) * (rw - 2) + lx - 1;
        const v = grid[r * ncol + c];
        dark = v === -2 ? true : v >= 0 ? !!((codewords[v >> 3] >> (7 - (v & 7))) & 1) : false;
      }
      modules[y][x] = dark;
    }
  }
  return modules;
}

// For tests: the data codewords before error correction.
export function dataMatrixCodewords(text, opts) {
  const { rows, cols } = encodeDataMatrix(text, opts);
  const s = SIZES.find((z) => z.rows === rows && z.cols === cols);
  const bytes = utf8(String(text));
  const cands = [asciiCodewords(bytes), triCodewords(bytes, false), triCodewords(bytes, true), base256Codewords(bytes)];
  const best = cands.map((c) => fitted(c, s.data)).filter(Boolean).reduce((a, b) => (b.length < a.length ? b : a));
  return { size: `${rows}x${cols}`, codewords: pad(best, s.data) };
}
