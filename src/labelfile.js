// SPDX-License-Identifier: GPL-3.0-or-later
// Label files. A saved label is a PNG of the label (so a folder shows it)
// with the design carried inside as a text chunk; several labels go in a zip
// of such PNGs. Plain JSON designs still open too. A file is recognised by
// what is in it, not by its name.

export const MARKER = 'labelweb';       // the PNG text chunk's keyword
export const PNG_EXT = '.labelweb.png';
export const JSON_EXT = '.labelweb.json';
const KNOWN_MARKERS = [MARKER];         // every keyword ever used, all still read

const enc = new TextEncoder();
const dec = new TextDecoder();

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(bytes, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const isPng = (b) => b.length > 8 && PNG_SIG.every((v, i) => b[i] === v);
export const isZip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5);

const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const type4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

// Walks a PNG's chunks: [{ type, start, end, data: [from, to) }].
function chunks(png) {
  const out = [];
  for (let o = 8; o + 12 <= png.length;) {
    const len = u32(png, o);
    out.push({ type: type4(png, o + 4), start: o, end: o + 12 + len, from: o + 8, to: o + 8 + len });
    o += 12 + len;
  }
  return out;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set(enc.encode(type), 4);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

// The PNG with `text` stored in an iTXt chunk (UTF-8, uncompressed) before its end.
export function embedInPng(png, text) {
  const head = enc.encode(`${MARKER}\0\0\0\0\0`); // keyword, no compression, no language or translation
  const body = enc.encode(text);
  const data = new Uint8Array(head.length + body.length);
  data.set(head);
  data.set(body, head.length);
  const iend = chunks(png).find((c) => c.type === 'IEND');
  if (!iend) throw new Error('not a complete PNG');
  const add = chunk('iTXt', data);
  const out = new Uint8Array(png.length + add.length);
  out.set(png.subarray(0, iend.start));
  out.set(add, iend.start);
  out.set(png.subarray(iend.start), iend.start + add.length);
  return out;
}

// The text a PNG carries (null for an ordinary PNG).
export function textFromPng(png) {
  for (const c of chunks(png)) {
    if (c.type !== 'iTXt') continue;
    const d = png.subarray(c.from, c.to);
    const nul = d.indexOf(0);
    if (!KNOWN_MARKERS.includes(dec.decode(d.subarray(0, nul)))) continue;
    if (d[nul + 1] !== 0) continue; // compressed text is not ours
    let o = nul + 3;                // past the flag and method
    for (let k = 0; k < 2; k++) o = d.indexOf(0, o) + 1; // language, translated keyword
    return dec.decode(d.subarray(o));
  }
  return null;
}

// ---------- zip (stored, plus reading deflated entries from other tools) ----------

export function makeZip(files) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const n = enc.encode(name);
    const crc = crc32(data);
    const l = new Uint8Array(30 + n.length);
    const lv = new DataView(l.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, n.length, true);
    l.set(n, 30);
    const c = new Uint8Array(46 + n.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, n.length, true);
    cv.setUint32(42, offset, true);
    c.set(n, 46);
    locals.push(l, data);
    centrals.push(c);
    offset += l.length + data.length;
  }
  const dirSize = centrals.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, end];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// [{ name, data }] for the files in a zip.
export async function readZip(zip) {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = v.getUint16(eocd + 10, true);
  let o = v.getUint32(eocd + 16, true);
  const out = [];
  for (let k = 0; k < count; k++) {
    if (v.getUint32(o, true) !== 0x02014b50) throw new Error('damaged zip file');
    const method = v.getUint16(o + 10, true);
    const csize = v.getUint32(o + 20, true);
    const nameLen = v.getUint16(o + 28, true);
    const extraLen = v.getUint16(o + 30, true);
    const commentLen = v.getUint16(o + 32, true);
    const local = v.getUint32(o + 42, true);
    const name = dec.decode(zip.subarray(o + 46, o + 46 + nameLen));
    o += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = zip.subarray(start, start + csize);
    if (method === 0) out.push({ name, data: raw });
    else if (method === 8) {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      out.push({ name, data: new Uint8Array(await new Response(stream).arrayBuffer()) });
    } else throw new Error('a zip method this editor cannot read');
  }
  return out;
}

// ---------- reading labels ----------

const BULK_KIND = 'web-label-editor-labels';
const stripExt = (n) => n.replace(/\.(labelweb\.)?(png|json)$/i, '') || 'Label';

// The labels in one design's JSON text, or a bulk list's.
function fromJson(text, name) {
  const d = JSON.parse(text);
  if (d?.kind === BULK_KIND && Array.isArray(d.labels)) {
    return d.labels.filter((l) => Array.isArray(l?.design?.items)).map((l) => ({ name: String(l.name ?? 'Label'), design: l.design }));
  }
  if (Array.isArray(d?.items)) return [{ name: stripExt(name), design: d }];
  throw new Error('not a label file');
}

// The labels in a file's bytes: a label PNG, a design's JSON, or a zip of
// those. Throws if there are none.
export async function readLabels(bytes, name = 'Label') {
  let found;
  if (isZip(bytes)) {
    found = [];
    for (const f of await readZip(bytes)) {
      if (/__MACOSX|\/\./.test(f.name)) continue;
      try { found.push(...(await readLabels(f.data, f.name.split('/').pop())).labels); } catch { /* not a label */ }
    }
  } else if (isPng(bytes)) {
    const text = textFromPng(bytes);
    if (!text) throw new Error('a PNG without a label inside');
    found = fromJson(text, name);
  } else {
    found = fromJson(dec.decode(bytes), name);
  }
  if (!found.length) throw new Error('no labels in it');
  return { labels: found, multi: isZip(bytes) || found.length > 1 };
}

export const fileSafe = (name) => (String(name).trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'label');
