// SPDX-License-Identifier: GPL-3.0-or-later
// Renders a design into a 1-bit "strip" bitmap at the printer's resolution.
// Strip coordinates: x runs along the label length, y across the tape/head.
// Design units are millimetres; (0,0) is the top-left of the printable area.

import { ALL_ICONS } from './icons.js';
import { encodeQr } from './codes/qr.js';
import { encodeDataMatrix } from './codes/datamatrix.js';
import { SYMBOLOGIES } from './codes/barcode.js';
import { pageToStrip } from './layout.js';
import { cssFamily } from './fonts.js';

const imageCache = new Map();
const codeCache = new Map();

// What a code item is called: 'QR code', 'Data Matrix' or 'barcode'. A
// Data Matrix is a 2D code item (type 'qr') with format 'datamatrix'.
export const isDataMatrix = (item) => item?.type === 'qr' && item.format === 'datamatrix';
export function codeName(item) {
  return isDataMatrix(item) ? 'Data Matrix' : item?.type === 'qr' ? 'QR code' : 'barcode';
}

// Encodes a 2D code or barcode item, caching by content. Returns { code }
// or { error }. A 2D code is { rows, cols, modules }.
export function encodeItem(item) {
  const key = isDataMatrix(item)
    ? `dm|${item.dmShape}|${item.dmSize}|${item.data}`
    : item.type === 'qr'
      ? `qr|${item.ecc}|${item.data}`
      : `bc|${item.symbology}|${item.data}`;
  if (!codeCache.has(key)) {
    try {
      if (!String(item.data ?? '').trim()) throw new Error(`The ${codeName(item)} is empty`);
      let code;
      if (isDataMatrix(item)) {
        code = encodeDataMatrix(item.data, { shape: item.dmShape ?? 'rect', size: item.dmSize ?? 'auto' });
      } else if (item.type === 'qr') {
        code = encodeQr(item.data ?? '', item.ecc ?? 'M');
        code = { ...code, rows: code.size, cols: code.size };
      } else {
        code = SYMBOLOGIES[item.symbology].encode(item.data ?? '');
      }
      codeCache.set(key, { code });
    } catch (err) {
      codeCache.set(key, { error: err.message });
    }
    if (codeCache.size > 200) codeCache.delete(codeCache.keys().next().value);
  }
  return codeCache.get(key);
}

export function itemError(item) {
  if (item.type !== 'qr' && item.type !== 'barcode') return null;
  return encodeItem(item).error ?? null;
}

// Geometry of a QR/barcode item in whole dots, so every module is crisp.
//
// sx: dots per page x unit when page x is printed at a finer resolution
// than y (2 for 300 x 600 dpi along a landscape label): barcode bars, which
// are measured along x, are then sized in those finer dots.
//
// w and h are the code as drawn, unturned; a code turned a quarter
// (item.rotate) takes up bw x bh on the label, its top-left at x, y.
function codeLayout(ctx, item, dpmm, sx = 1) {
  const q = quarterTurns(item);
  const l = codeLayoutUnturned(ctx, item, dpmm, q % 2 ? 1 : sx);
  return { ...l, q, bw: q % 2 ? l.h : l.w, bh: q % 2 ? l.w : l.h };
}

function codeLayoutUnturned(ctx, item, dpmm, sx) {
  const { code, error } = encodeItem(item);
  const bars = item.type === 'barcode' ? sx : 1;
  const x = Math.round(item.x * dpmm * bars) / bars;
  const y = Math.round(item.y * dpmm);
  if (error) return { x, y, w: Math.round(5 * dpmm), h: Math.round(5 * dpmm), error };
  if (item.type === 'qr') {
    // size is the longer side: a rectangular Data Matrix is as long as that.
    const m = Math.max(1, Math.floor((item.size * dpmm) / Math.max(code.rows, code.cols)));
    return { x, y, w: code.cols * m, h: code.rows * m, m, code };
  }
  const m = Math.max(1, Math.round(item.module * dpmm * bars)) / bars;
  const barH = Math.max(1, Math.round(item.height * dpmm));
  const w = (code.quietLeft + code.modules.length + code.quietRight) * m;
  let textPx = 0;
  if (item.showText) {
    textPx = Math.max(1, item.textSize * dpmm);
    ctx.font = `bold ${textPx}px ${item.font ? cssFamily(item.font) : 'monospace'}`;
  }
  const gap = item.showText ? Math.round(0.4 * dpmm) : 0;
  return { x, y, w, h: barH + gap + Math.ceil(textPx), m, barH, gap, textPx, code };
}

export function loadImage(src, onLoad) {
  let img = imageCache.get(src);
  if (!img) {
    img = new Image();
    img.onload = onLoad;
    img.src = src;
    imageCache.set(src, img);
  }
  return img.complete && img.naturalWidth ? img : null;
}

function fontString(item, px) {
  return `${item.italic ? 'italic ' : ''}${item.bold ? 'bold ' : ''}${px}px ${cssFamily(item.font)}`;
}

function textMetrics(ctx, item, dpmm, sizeMm = item.size) {
  const px = Math.max(1, sizeMm * dpmm);
  ctx.font = fontString(item, px);
  const m = ctx.measureText('Hg');
  const ascent = m.fontBoundingBoxAscent ?? px * 0.8;
  const descent = m.fontBoundingBoxDescent ?? px * 0.2;
  const lineH = (ascent + descent) * (item.lineHeight ?? 1);
  const lines = String(item.text ?? '').split('\n');
  const widths = lines.map((l) => ctx.measureText(l).width);
  return {
    px, ascent, lineH, lines, widths,
    w: Math.max(1, ...widths),
    h: lineH * lines.length,
  };
}

// Quarter turns clockwise (0-3) of an item's `rotate` (degrees, multiples of 90).
export function quarterTurns(item) {
  return ((Math.round((item.rotate ?? 0) / 90) % 4) + 4) % 4;
}

// Where a text item's lines go, in dots. Normal text is sized by item.size
// and its box hugs the text. With item.fit the box is fixed (item.w × item.h
// mm) and the largest size that fits is used, centred vertically and aligned
// horizontally in the box.
//
// Rotated text (item.rotate: 90, 180 or 270, clockwise) turns about the
// centre of its box: `box` is where it lands on the label, and the lines are
// laid out unrotated at blockX/blockY, to be turned by `rotate` degrees about
// `pivot` (relative to blockX/blockY). A fitted box keeps its shape on the
// label, so text turned 90° fits its height to the box's width.
export function textLayout(ctx, item, dpmm) {
  const x = item.x * dpmm;
  const y = item.y * dpmm;
  const q = quarterTurns(item);
  const sideways = q % 2 === 1;
  let m;
  let sizeMm;
  let box;
  let frameW;
  let frameH;
  if (!item.fit) {
    m = textMetrics(ctx, item, dpmm);
    sizeMm = item.size;
    frameW = m.w;
    frameH = m.h;
    box = { x, y, w: sideways ? m.h : m.w, h: sideways ? m.w : m.h };
  } else {
    box = { x, y, w: Math.max(1, item.w * dpmm), h: Math.max(1, item.h * dpmm) };
    frameW = sideways ? box.h : box.w;
    frameH = sideways ? box.w : box.h;
    const ref = textMetrics(ctx, item, dpmm, 10);
    sizeMm = Math.max(0.3, 10 * Math.min(frameW / ref.w, frameH / ref.h) * 0.99);
    m = textMetrics(ctx, item, dpmm, sizeMm);
  }
  // The unrotated frame, centred on the box.
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const fx = cx - frameW / 2;
  const fy = cy - frameH / 2;
  let blockX = fx;
  if (item.fit && item.align === 'center') blockX = fx + (frameW - m.w) / 2;
  else if (item.fit && item.align === 'right') blockX = fx + frameW - m.w;
  const blockY = item.fit ? fy + (frameH - m.h) / 2 : fy;
  return { ...m, sizeMm, box, blockX, blockY, rotate: q * 90, pivot: { x: cx - blockX, y: cy - blockY } };
}

// Brand icons (see icons.js) as Path2D, made once each.
const iconPaths = new Map();
function iconPath(name) {
  if (!iconPaths.has(name)) iconPaths.set(name, ALL_ICONS[name] ? new Path2D(ALL_ICONS[name].path) : null);
  return iconPaths.get(name);
}

// The part of a picture that prints, as fractions of it (unrotated): the
// black left after the mask, threshold and bloom, with a little margin and
// never smaller than MIN_IMAGE_MM. The whole picture until it has loaded,
// when nothing prints, or when the item asks to keep its whole box.
const MIN_IMAGE_MM = 3;
const PAD_IMAGE_MM = 0.3;
const trimCache = new WeakMap();
const WHOLE = { x0: 0, y0: 0, x1: 1, y1: 1 };
function trimRect(item, aspect) {
  if (item.fullBox) return WHOLE;
  const img = loadImage(item.src);
  if (!img || (item.mask && !loadImage(item.mask))) return WHOLE;
  const sig = [item.threshold, item.dither, item.invert, item.bloom, item.w, aspect].join();
  const hit = trimCache.get(item);
  if (hit && hit.src === item.src && hit.mask === item.mask && hit.sig === sig) return hit.rect;
  const sw = aspect > 1 ? Math.max(1, Math.round(200 / aspect)) : 200;
  const sh = aspect > 1 ? 200 : Math.max(1, Math.round(200 * aspect));
  const c = thresholdedImage(item, sw, sh);
  const px = c.getContext('2d').getImageData(0, 0, sw, sh).data;
  let x0 = sw;
  let y0 = sh;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (px[(y * sw + x) * 4] === 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  let rect = WHOLE;
  if (x1 >= 0) {
    const mmX = 1 / Math.max(0.1, item.w);
    const mmY = mmX / aspect;
    const grow = (a, b, mm) => {
      let lo = a - PAD_IMAGE_MM * mm;
      let hi = b + PAD_IMAGE_MM * mm;
      const need = MIN_IMAGE_MM * mm;
      if (hi - lo < need) { const m = (lo + hi) / 2; lo = m - need / 2; hi = m + need / 2; }
      if (lo < 0) { hi = Math.min(1, hi - lo); lo = 0; }
      if (hi > 1) { lo = Math.max(0, lo - (hi - 1)); hi = 1; }
      return [Math.max(0, lo), Math.min(1, hi)];
    };
    const [rx0, rx1] = grow(x0 / sw, (x1 + 1) / sw, mmX);
    const [ry0, ry1] = grow(y0 / sh, (y1 + 1) / sh, mmY);
    rect = { x0: rx0, y0: ry0, x1: rx1, y1: ry1 };
  }
  trimCache.set(item, { src: item.src, mask: item.mask, sig, rect });
  return rect;
}

// Where an image is: `b`, the box of what prints (the item's x, y is its
// top-left); the whole picture, turned, starts at ox, oy; wu × hu is the
// picture unturned and q its quarter turns. All in dots.
export function imageGeometry(item, dpmm) {
  const img = loadImage(item.src);
  const wu = item.w * dpmm;
  const hu = img ? wu * (img.naturalHeight / img.naturalWidth) : wu;
  const q = quarterTurns(item);
  const t = trimRect(item, hu / wu);
  // The trim turned with the picture (clockwise about its centre).
  const corners = [[t.x0, t.y0], [t.x1, t.y0], [t.x1, t.y1], [t.x0, t.y1]].map(([u, v]) => [
    [u, v], [1 - v, u], [1 - u, 1 - v], [v, 1 - u],
  ][q]);
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const FW = q % 2 ? hu : wu;
  const FH = q % 2 ? wu : hu;
  const r = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  const x = item.x * dpmm;
  const y = item.y * dpmm;
  return { b: { x, y, w: (r.x1 - r.x0) * FW, h: (r.y1 - r.y0) * FH }, ox: x - r.x0 * FW, oy: y - r.y0 * FH, FW, FH, wu, hu, q };
}

// Item bounds in dots, relative to the printable strip.
export function itemBounds(ctx, item, dpmm) {
  const x = item.x * dpmm;
  const y = item.y * dpmm;
  if (item.type === 'text') return textLayout(ctx, item, dpmm).box;
  if (item.type === 'image') return imageGeometry(item, dpmm).b;
  if (item.type === 'box') {
    return { x, y, w: item.w * dpmm, h: item.h * dpmm };
  }
  if (item.type === 'icon') {
    return { x, y, w: item.size * dpmm, h: item.size * dpmm };
  }
  if (item.type === 'qr' || item.type === 'barcode') {
    const l = codeLayout(ctx, item, dpmm);
    return { x: l.x, y: l.y, w: l.bw, h: l.bh };
  }
  return { x, y, w: 0, h: 0 };
}

// Where an item puts ink, in dots: for text, the glyphs' own extent, since
// fonts leave room above capitals and below the baseline that is never
// inked; other items fill their bounds. null for text with nothing to ink.
export function itemInk(ctx, item, dpmm) {
  if (item.type !== 'text') return itemBounds(ctx, item, dpmm);
  const m = textLayout(ctx, item, dpmm);
  ctx.font = fontString(item, m.px);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  m.lines.forEach((line, i) => {
    if (!line.trim()) return;
    const t = ctx.measureText(line);
    let dx = 0;
    if (item.align === 'center') dx = (m.w - m.widths[i]) / 2;
    else if (item.align === 'right') dx = m.w - m.widths[i];
    const x = m.blockX + dx;
    const base = m.blockY + i * m.lineH + m.ascent;
    x0 = Math.min(x0, x - (t.actualBoundingBoxLeft ?? 0));
    x1 = Math.max(x1, x + (t.actualBoundingBoxRight ?? m.widths[i]));
    y0 = Math.min(y0, base - (t.actualBoundingBoxAscent ?? m.ascent));
    y1 = Math.max(y1, base + (t.actualBoundingBoxDescent ?? 0));
  });
  if (x0 === Infinity) return null;
  if (!m.rotate) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  // Turned text: the ink's corners turned about the box's centre.
  const px = m.blockX + m.pivot.x;
  const py = m.blockY + m.pivot.y;
  const a = (m.rotate * Math.PI) / 180;
  const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [
    px + (x - px) * Math.cos(a) - (y - py) * Math.sin(a),
    py + (x - px) * Math.sin(a) + (y - py) * Math.cos(a),
  ]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

function drawText(ctx, item, dpmm) {
  const m = textLayout(ctx, item, dpmm);
  ctx.save();
  if (m.rotate) {
    const px = m.blockX + m.pivot.x;
    const py = m.blockY + m.pivot.y;
    ctx.translate(px, py);
    ctx.rotate((m.rotate * Math.PI) / 180);
    ctx.translate(-px, -py);
  }
  ctx.font = fontString(item, m.px);
  ctx.fillStyle = '#000';
  ctx.textBaseline = 'alphabetic';
  m.lines.forEach((line, i) => {
    let dx = 0;
    if (item.align === 'center') dx = (m.w - m.widths[i]) / 2;
    else if (item.align === 'right') dx = m.w - m.widths[i];
    ctx.fillText(line, m.blockX + dx, m.blockY + i * m.lineH + m.ascent);
  });
  ctx.restore();
}

// Draw the image already reduced to pure black/white so the global
// threshold does not alter it.
// Black dots (1) grown by `r` dots (fractions allowed) in every direction, as
// a disc: each row offset dy reaches sideways by the disc's half-width there.
function bloomed(ink, w, h, r) {
  const maxD = Math.floor(r);
  // Rows dilated sideways by k dots, made once per distinct k.
  const sideways = new Map();
  const wide = (k) => {
    if (!sideways.has(k)) {
      const out = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        const row = y * w;
        let last = -Infinity;
        for (let x = 0; x < w; x++) {
          if (ink[row + x]) last = x;
          if (x - last <= k) out[row + x] = 1;
        }
        last = Infinity;
        for (let x = w - 1; x >= 0; x--) {
          if (ink[row + x]) last = x;
          if (last - x <= k) out[row + x] = 1;
        }
      }
      sideways.set(k, out);
    }
    return sideways.get(k);
  };
  const out = new Uint8Array(w * h);
  for (let dy = -maxD; dy <= maxD; dy++) {
    const src = wide(Math.floor(Math.sqrt(r * r - dy * dy)));
    for (let y = Math.max(0, -dy); y < Math.min(h, h - dy); y++) {
      const from = y * w;
      const to = (y + dy) * w;
      for (let x = 0; x < w; x++) if (src[from + x]) out[to + x] = 1;
    }
  }
  return out;
}

// The picture reduced to pure black and white at w × h dots, as it prints
// (transparent areas count as white paper). null until it has loaded.
export function thresholdedImage(item, w, h, onLoad) {
  const img = loadImage(item.src, onLoad);
  if (!img) return null;
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const t = tmp.getContext('2d', { willReadFrequently: true });
  t.fillStyle = '#fff';
  t.fillRect(0, 0, w, h);
  t.drawImage(img, 0, 0, w, h);
  // Areas the user painted out (white strokes) are left blank paper.
  const mask = item.mask ? loadImage(item.mask, onLoad) : null;
  if (mask) t.drawImage(mask, 0, 0, w, h);
  const id = t.getImageData(0, 0, w, h);
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const a = id.data[p + 3] / 255;
    const l = 0.299 * id.data[p] + 0.587 * id.data[p + 1] + 0.114 * id.data[p + 2];
    lum[i] = l * a + 255 * (1 - a);
    if (item.invert) lum[i] = 255 - lum[i];
  }
  const threshold = item.threshold ?? 128;
  const ink = new Uint8Array(w * h);
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const i = yy * w + xx;
      const black = lum[i] < threshold;
      if (item.dither) {
        const err = lum[i] - (black ? 0 : 255);
        if (xx + 1 < w) lum[i + 1] += (err * 7) / 16;
        if (yy + 1 < h) {
          if (xx > 0) lum[i + w - 1] += (err * 3) / 16;
          lum[i + w] += (err * 5) / 16;
          if (xx + 1 < w) lum[i + w + 1] += err / 16;
        }
      }
      ink[i] = black ? 1 : 0;
    }
  }
  // Bloom: every black dot spreads by this many mm, thickening thin lines.
  const reach = Math.max(0, item.bloom ?? 0) * (w / Math.max(0.1, item.w));
  const dots = reach >= 0.5 ? bloomed(ink, w, h, reach) : ink;
  for (let i = 0; i < w * h; i++) {
    id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = dots[i] ? 0 : 255;
    id.data[i * 4 + 3] = 255;
  }
  t.putImageData(id, 0, 0);
  return tmp;
}

function drawImage(ctx, item, dpmm, onLoad) {
  const g = imageGeometry(item, dpmm);
  const tmp = thresholdedImage(item, g.wu, g.hu, onLoad);
  if (!tmp) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(g.b.x, g.b.y, g.b.w, g.b.h);
  ctx.clip();
  if (!g.q) {
    ctx.drawImage(tmp, Math.round(g.ox), Math.round(g.oy));
  } else {
    ctx.translate(Math.round(g.ox + g.FW / 2), Math.round(g.oy + g.FH / 2));
    ctx.rotate((g.q * Math.PI) / 2);
    ctx.drawImage(tmp, -tmp.width / 2, -tmp.height / 2);
  }
  ctx.restore();
}

function drawCode(ctx, item, dpmm, sx = 1) {
  const l = codeLayout(ctx, item, dpmm, sx);
  if (l.error) return;
  ctx.save();
  // Drawn unturned at (0, 0), turned clockwise about the label so its
  // turned box lands at l.x, l.y; whole-dot offsets keep modules crisp.
  ctx.translate(l.x + (l.q === 1 || l.q === 2 ? l.bw : 0), l.y + (l.q >= 2 ? l.bh : 0));
  ctx.rotate((l.q * Math.PI) / 2);
  ctx.fillStyle = '#000';
  if (item.type === 'qr') {
    l.code.modules.forEach((row, my) => row.forEach((dark, mx) => {
      if (dark) ctx.fillRect(mx * l.m, my * l.m, l.m, l.m);
    }));
  } else {
    const left = l.code.quietLeft * l.m;
    l.code.modules.forEach((bar, i) => {
      if (bar) ctx.fillRect(left + i * l.m, 0, l.m, l.barH);
    });
    if (item.showText) {
      ctx.font = `bold ${l.textPx}px ${item.font ? cssFamily(item.font) : 'monospace'}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(l.code.text, l.w / 2, l.barH + l.gap);
      ctx.textAlign = 'start';
    }
  }
  ctx.restore();
}

// An icon, drawn from its 24-unit path at item.size mm square: brand icons
// filled, Lucide-style symbols as 2-unit strokes with round ends.
function drawIcon(ctx, item, dpmm) {
  const path = iconPath(item.icon);
  if (!path) return;
  const s = (item.size * dpmm) / 24;
  ctx.save();
  ctx.translate(item.x * dpmm, item.y * dpmm);
  ctx.scale(s, s);
  ctx.fillStyle = '#000';
  ctx.strokeStyle = '#000';
  if (ALL_ICONS[item.icon].stroke) {
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke(path);
  } else ctx.fill(path);
  ctx.restore();
}

// Shapes: a rectangle (the default), a rounded rectangle, an ellipse in the
// box, or a line along the box's longer side; outlined with item.stroke, or
// filled.
function drawBox(ctx, item, dpmm) {
  const x = item.x * dpmm;
  const y = item.y * dpmm;
  const w = item.w * dpmm;
  const h = item.h * dpmm;
  const shape = item.shape ?? 'rect';
  ctx.fillStyle = item.white ? '#fff' : '#000';
  ctx.strokeStyle = ctx.fillStyle;
  const t = Math.max(1, (item.stroke ?? 0.3) * dpmm);
  if (shape === 'line') {
    if (w >= h) ctx.fillRect(x, y + (h - t) / 2, w, t);
    else ctx.fillRect(x + (w - t) / 2, y, t, h);
    return;
  }
  if (shape === 'rounded' || shape === 'ellipse') {
    const r = Math.min(w, h) / 2;
    const radius = shape === 'rounded' ? Math.min(r, (item.radius ?? 2) * dpmm) : 0;
    const path = (inset) => {
      ctx.beginPath();
      if (shape === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, Math.max(0, w / 2 - inset), Math.max(0, h / 2 - inset), 0, 0, 2 * Math.PI);
      else ctx.roundRect(x + inset, y + inset, Math.max(0, w - 2 * inset), Math.max(0, h - 2 * inset), Math.max(0, radius - inset));
    };
    if (item.fill) {
      path(0);
      ctx.fill();
    } else {
      ctx.lineWidth = t;
      path(t / 2);
      ctx.stroke();
    }
    return;
  }
  if (item.fill) {
    ctx.fillRect(x, y, w, h);
    return;
  }
  ctx.fillRect(x, y, w, t);
  ctx.fillRect(x, y + h - t, w, t);
  ctx.fillRect(x, y, t, h);
  ctx.fillRect(x + w - t, y, t, h);
}

// The user's margins (mm) from the label's edges: at the ends, along the
// feed, and the sides, across it. Unset, a roll or tape keeps a little space
// at each end (a label shouldn't start right at the cut); die-cut labels
// have their own edges and need none.
export const DEFAULT_ENDS_MM = 3;
export function userMarginsMm(design, medium) {
  const num = (v, def) => (v === undefined || v === null || v === '' ? def : Math.max(0, Number(v) || 0));
  return {
    ends: num(design.margins?.endsMm, medium.lengthDots ? 0 : DEFAULT_ENDS_MM),
    sides: num(design.margins?.sidesMm, 0),
  };
}

// The label's length along the feed, in dots: fixed, or (fit to content)
// up to the furthest item (its right edge, or its bottom edge in portrait)
// and the margin after it.
export function stripLength(design, medium, dpi, ctx, items = design.items, portrait = false) {
  const dpmm = dpi / 25.4;
  if (medium.lengthDots) return medium.lengthDots;
  if (design.length.mode === 'fixed') return Math.max(1, Math.round(design.length.mm * dpmm));
  let right = 0;
  for (const item of items) {
    const b = itemBounds(ctx, item, dpmm);
    right = Math.max(right, portrait ? b.y + b.h : b.x + b.w);
  }
  // Then the margin at the end: the user's, or the label's own if wider.
  // (The editor keeps the content starting at the same margin.)
  const own = portrait ? medium.margins?.bottom : medium.margins?.right;
  const pad = Math.max(userMarginsMm(design, medium).ends, own || 0) * dpmm;
  return Math.max(Math.round(5 * dpmm), Math.round(right + pad));
}

// Renders one label. opts.items: the items to draw (default all);
// opts.length: the strip length in dots (default from stripLength);
// opts.ext: { top, bottom, right } dots of overprint border past the label
// edge, rendered too (the bitmap grows by them; the label starts at
// (0, ext.top)). Bounds and text layouts are relative to the label.
//
// opts.portrait: the items are laid out on the label standing upright
// (across the head is the page's width, the feed its height), and the
// bitmap is turned into strip orientation for printing; bounds and text
// layouts stay in page coordinates.
//
// opts.stretch: dots per dot along the feed in the bitmap (2 for a printer's
// 300 x 600 dpi mode). Everything is laid out as usual, then drawn that many
// times finer along the feed; the bitmap is that much longer, while length,
// bounds and text layouts stay in ordinary dots.
export function renderDesign(design, model, medium, onAssetLoad, opts = {}) {
  const dpi = model.dpi;
  const dpmm = dpi / 25.4;
  const items = opts.items ?? design.items;
  const ext = { top: 0, bottom: 0, right: 0, ...opts.ext };
  const portrait = !!opts.portrait;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const length = opts.length ?? stripLength(design, medium, dpi, ctx, items, portrait);
  const across = medium.acrossDots;
  // The surface drawn on: the strip, or the upright page with the
  // overprint border turned with it (strip top = page left, strip bottom =
  // page right, strip end = page top; see pageToStrip).
  const offX = portrait ? ext.top : 0;
  const offY = portrait ? ext.right : ext.top;
  const width = portrait ? ext.top + across + ext.bottom : length + ext.right;
  const height = portrait ? ext.right + length : ext.top + across + ext.bottom;
  // Along the feed is page x on a landscape label, page y upright.
  const stretch = opts.stretch ?? 1;
  const sx = portrait ? 1 : stretch;
  const sy = portrait ? stretch : 1;
  const W = width * sx;
  const H = height * sy;
  canvas.width = W;
  canvas.height = H;

  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = false;
  ctx.setTransform(sx, 0, 0, sy, 0, 0);
  ctx.translate(offX, offY);
  for (const item of items) {
    if (item.type === 'text') drawText(ctx, item, dpmm);
    else if (item.type === 'image') drawImage(ctx, item, dpmm, onAssetLoad);
    else if (item.type === 'box') drawBox(ctx, item, dpmm);
    else if (item.type === 'icon') drawIcon(ctx, item, dpmm);
    else if (item.type === 'qr' || item.type === 'barcode') drawCode(ctx, item, dpmm, sx);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const id = ctx.getImageData(0, 0, W, H);
  const data = new Uint8Array(W * H);
  for (let i = 0; i < data.length; i++) {
    const p = i * 4;
    const l = 0.299 * id.data[p] + 0.587 * id.data[p + 1] + 0.114 * id.data[p + 2];
    data[i] = l < 128 ? 1 : 0;
  }
  // Inverting covers the overprint border too: black right to the edge.
  if (design.invert) for (let i = 0; i < data.length; i++) data[i] ^= 1;

  const bounds = items.map((item) => itemBounds(ctx, item, dpmm));
  const inks = items.map((item) => itemInk(ctx, item, dpmm));
  const textLayouts = items.map((item) => (item.type === 'text' ? textLayout(ctx, item, dpmm) : null));
  const surface = { width: W, height: H, data };
  return { bitmap: portrait ? pageToStrip(surface) : surface, length, bounds, inks, textLayouts, dpmm };
}

// Turn a 1-bit bitmap into a canvas, e.g. for preview or PNG export.
// Colours are [r, g, b] or, see-through, [r, g, b, alpha].
export function bitmapToCanvas(bitmap, ink = [0, 0, 0], paper = [255, 255, 255]) {
  const c = document.createElement('canvas');
  c.width = bitmap.width;
  c.height = bitmap.height;
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(bitmap.width, bitmap.height);
  for (let i = 0; i < bitmap.data.length; i++) {
    const col = bitmap.data[i] ? ink : paper;
    id.data[i * 4] = col[0];
    id.data[i * 4 + 1] = col[1];
    id.data[i * 4 + 2] = col[2];
    id.data[i * 4 + 3] = col[3] ?? 255;
  }
  ctx.putImageData(id, 0, 0);
  return c;
}
