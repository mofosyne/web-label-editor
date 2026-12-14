// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rasterLines, encodeZpl, encodeTspl, encodeEscPos, customMedium, genericPrinter, GENERIC_DEFAULTS,
} from '../src/printers/generic.js';
import { jobBitmap } from '../src/layout.js';

// A strip 3 dots long, 10 across, with one dot at its left end, top row.
const strip = () => {
  const data = new Uint8Array(3 * 10);
  data[0] = 1; // x 0, y 0
  return { width: 3, height: 10, data };
};
const text = (bytes) => Buffer.from(bytes).toString('latin1');

test('raster lines: left end first, the strip\'s bottom row at the left; turned round with rotate', () => {
  const lines = rasterLines(strip(), 2);
  assert.equal(lines.length, 3);
  // Top row (y 0) is the last dot of the line: dot 9 = byte 1, bit 0x40.
  assert.deepEqual([...lines[0]], [0x00, 0x40]);
  assert.deepEqual([...lines[1]], [0, 0]);
  const turned = rasterLines(strip(), 2, true);
  assert.deepEqual([...turned[2]], [0x80, 0x00], 'last line, first dot');
});

test('ZPL: one ^GF field, gap sensing on labels, darkness when set', () => {
  const cfg = { ...GENERIC_DEFAULTS, darkness: 15 };
  const z = text(encodeZpl(strip(), cfg, { continuous: false }));
  assert.match(z, /^\^XA\n\^MNY\n\^PW16\n\^LL3\n\^LH0,0\n~SD15\n\^FO0,0\^GFA,6,6,2,004000000000\^FS\n\^PQ1\n\^XZ\n$/);
  assert.match(text(encodeZpl(strip(), GENERIC_DEFAULTS, { continuous: true })), /\^MNN/);
  assert.doesNotMatch(text(encodeZpl(strip(), GENERIC_DEFAULTS, { continuous: true })), /~SD/);
});

test('ZPL: a label over the ^GF size limit goes as several graphics that join up', () => {
  // 4 × 6 inches at 203 dpi, with a dot in every line so each is told apart.
  const [width, height] = [1218, 812];
  const data = new Uint8Array(width * height);
  for (let x = 0; x < width; x++) data[(x % height) * width + x] = 1;
  const z = text(encodeZpl({ width, height, data }, GENERIC_DEFAULTS, { continuous: false }));
  const parts = [...z.matchAll(/\^FO0,(\d+)\^GFA,(\d+),(\d+),102,([0-9A-F]+)\^FS/g)];
  assert.equal(parts.length, 2);
  let y = 0;
  for (const [, at, total, same, hex] of parts) {
    assert.equal(Number(at), y, 'starts where the last one ended');
    assert.ok(Number(total) <= 99999);
    assert.deepEqual([total, hex.length / 2], [same, Number(total)]);
    y += total / 102;
  }
  assert.equal(y, width);
  const whole = rasterLines({ width, height, data }, 102).map((l) => Buffer.from(l).toString('hex').toUpperCase()).join('');
  assert.equal(parts.map((p) => p[4]).join(''), whole);
});

test('TSPL: size, gap, inverted bitmap (0 prints), print', () => {
  const out = encodeTspl(strip(), { ...GENERIC_DEFAULTS, gapMm: 3 }, { continuous: false, dpmm: 8 });
  const s = text(out);
  assert.ok(s.startsWith('SIZE 2.0 mm,0.4 mm\r\nGAP 3.0 mm,0 mm\r\nDIRECTION 0,0\r\nCLS\r\nBITMAP 0,0,2,3,0,'));
  const at = s.indexOf('BITMAP 0,0,2,3,0,') + 'BITMAP 0,0,2,3,0,'.length;
  assert.deepEqual([...out.subarray(at, at + 6)], [0xff, 0xbf, 0xff, 0xff, 0xff, 0xff]);
  assert.ok(s.endsWith('\r\nPRINT 1,1\r\n'));
  assert.match(text(encodeTspl(strip(), GENERIC_DEFAULTS, { continuous: true, dpmm: 8 })), /GAP 0 mm,0 mm/);
});

test('ESC/POS: GS v 0 in bands of 255 lines, then feed', () => {
  const long = { width: 300, height: 16, data: new Uint8Array(300 * 16) };
  const out = encodeEscPos(long, GENERIC_DEFAULTS, { continuous: true });
  assert.deepEqual([...out.subarray(0, 10)], [0x1b, 0x40, 0x1d, 0x76, 0x30, 0, 2, 0, 255, 0]);
  const second = 2 + 8 + 255 * 2;
  assert.deepEqual([...out.subarray(second, second + 8)], [0x1d, 0x76, 0x30, 0, 2, 0, 45, 0]);
  assert.deepEqual([...out.subarray(-3)], [0x1b, 0x64, 4]);
  assert.deepEqual([...encodeEscPos(strip(), GENERIC_DEFAULTS, { continuous: false }).subarray(-2)], [0x1d, 0x0c]);
});

test('the model follows its settings: resolution, head and the label as its one medium', () => {
  const m = genericPrinter();
  assert.equal(m.dpi, 203);
  m.configure({ dpi: 300, headMm: 48, widthMm: 58, kind: 'continuous' });
  assert.equal(m.headDots, 567);
  assert.deepEqual([m.media.length, m.media[0].acrossDots, m.media[0].continuous], [1, 567, true], 'clipped to the head');
  const die = customMedium({ widthMm: 50, lengthMm: 30, marginMm: 1 }, 203, 832);
  assert.deepEqual([die.acrossDots, die.lengthDots, die.margins.top], [400, 240, 1]);
});

test('a report\'s record goes into catalog/printers.rec and comes back as that printer', async () => {
  const { applyPrinters } = await import('../src/catalog.js');
  const { printerRecord } = await import('../src/printers/generic.js');
  const { readFileSync } = await import('node:fs');
  const cfg = { ...GENERIC_DEFAULTS, name: 'Zebra ZT230', language: 'zpl', dpi: 203, headMm: 104, rotate: true, widthMm: 57, lengthMm: 32 };
  const record = printerRecord(cfg, { feedMm: -1.5, acrossMm: 0 },
    { source: 'https://github.com/mofosyne/web-label-editor/issues/99', usbVendor: 0x0a5f });
  assert.match(record, /^Id: zebra-zt230\nName: Zebra ZT230\nBrand: Zebra\nLanguage: zpl\n/);
  assert.match(record, /\nFeedMm: -1.5\n/);
  assert.doesNotMatch(record, /AcrossMm/);
  assert.match(record, /\nUsbVendor: 0a5f\n/);
  assert.doesNotMatch(printerRecord(cfg), /UsbVendor/, 'not known');
  const header = readFileSync(new URL('../catalog/printers.rec', import.meta.url), 'utf8');
  const generic = genericPrinter();
  const models = applyPrinters(`${header}\n${record}\n`, { generic });
  assert.deepEqual(Object.keys(models).slice(-2), ['zebra-zt230', 'generic'], 'catalogued printers come before Other printer');
  const m = models['zebra-zt230'];
  assert.equal(m.name, 'Zebra ZT230 (ZPL)');
  assert.equal(m.brand, 'Zebra');
  assert.deepEqual(m.defaultAdjust, { feedMm: -1.5, acrossMm: 0 });
  // The label is the user's; the printer's own settings stay as recorded.
  m.configure({ language: 'tspl', dpi: 300, widthMm: 50, lengthMm: 25 });
  assert.deepEqual([m.config.language, m.dpi, m.config.rotate, m.media[0].name], ['zpl', 203, true, 'Your labels, 50 × 25 mm']);
  assert.equal(genericPrinter().configure({}).config.widthMm, 101.6);
  assert.equal(models['zebra-zt230'].configure({}).config.widthMm, 57, 'starts from the recorded label');
});

test('a record\'s USB vendor: its devices or any USB printer, so it can reconnect', async () => {
  const { applyPrinters } = await import('../src/catalog.js');
  const { readFileSync } = await import('node:fs');
  const printers = readFileSync(new URL('../catalog/printers.rec', import.meta.url), 'utf8');
  const models = applyPrinters(printers, { generic: genericPrinter() });
  assert.deepEqual(models['xprinter-xp-420b'].usbFilters, [{ vendorId: 0x2d37 }, { classCode: 7 }]);
  assert.equal(models['xprinter-xp-420b'].config.rotate, true, 'its first line comes out last');
  assert.deepEqual(models['zebra-gk420d'].usbFilters, [], 'unknown: any USB device');
  assert.deepEqual(models.generic.usbFilters, []);
  const bad = printers.replace('UsbVendor: 2d37', 'UsbVendor: 0x2d37');
  assert.throws(() => applyPrinters(bad, { generic: genericPrinter() }), /UsbVendor is not four hex digits/);
});

test('the position adjustment moves the print both ways, also turned round', () => {
  // A 160-dot strip with a mark across it at dot 80.
  const [width, height] = [160, 8];
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) data[y * width + 80] = 1;
  const mark = (rotate, feed) => {
    const job = jobBitmap({ width, height, data }, { skip: 0 }, { config: { rotate } }, { feed });
    return rasterLines(job, 1, rotate).findIndex((line) => line[0]);
  };
  assert.deepEqual([-6, 0, 6].map((f) => mark(false, f)), [74, 80, 86]);
  assert.deepEqual([-6, 0, 6].map((f) => mark(true, f)), [85, 79, 73], 'the first line comes out last');
});

test('Kind chooses die-cut or continuous; the length is kept for switching back', () => {
  const m = genericPrinter();
  assert.equal(m.config.kind, 'diecut');
  m.configure({ kind: 'continuous', lengthMm: 40 });
  assert.deepEqual([m.media[0].continuous, m.media[0].lengthDots, m.config.lengthMm], [true, undefined, 40]);
  m.configure({ kind: 'diecut', lengthMm: 40 });
  assert.deepEqual([m.media[0].continuous, m.media[0].lengthMm], [false, 40]);
});

test('PBM for print servers: P4, width across the head, first row out first', async () => {
  const { encodePbm } = await import('../src/printers/generic.js');
  // A strip 3 dots along the feed and 2 across, with ink at the left end's
  // bottom dot: as it comes out (left end first, at the top), that dot is
  // in the first row, at its left.
  const bitmap = { width: 3, height: 2, data: Uint8Array.from([0, 0, 0, 1, 0, 0]) };
  const pbm = encodePbm(bitmap);
  const head = 'P4\n2 3\n';
  assert.equal(Buffer.from(pbm.subarray(0, head.length)).toString('latin1'), head);
  assert.deepEqual([...pbm.subarray(head.length)], [0x80, 0x00, 0x00]);
});
