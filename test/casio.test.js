// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyCatalog } from '../src/catalog.js';
import { MODELS } from '../src/printers/models.js';
import { viewGeometry, jobBitmap, blankBitmap } from '../src/layout.js';
import { encodePbm } from '../src/printers/generic.js';

test('Casio profile: USB, and a PBM of the printable band for print servers', () => {
  const models = applyCatalog(readFileSync(new URL('../catalog/media.rec', import.meta.url), 'utf8'),
    Object.fromEntries(Object.entries(MODELS).map(([id, m]) => [id, { ...m, media: [] }])));
  const m = models['casio-kl-p1000'];
  assert.equal(m.dpi, 200);
  assert.equal(m.headDots, 64);
  assert.deepEqual(m.transports, ['usb']);
  assert.deepEqual(m.usbFilters, [{ vendorId: 0x07cf, productId: 0x4001 }]);
  assert.equal(typeof m.printJob, 'function');
  assert.deepEqual(m.options, []); // the KL-P1000 ignores density
  assert.deepEqual(m.media.map(x => x.widthMm), [12, 6, 9, 18]);
  const med = m.media[0];
  const geo = viewGeometry(m, med, { length: 128 });
  const view = blankBitmap(128, med.acrossDots);
  view.data[med.band.y * 128] = 1;
  const pbm = encodePbm(jobBitmap(view, geo, m, { grow: true }));
  const header = Buffer.from('P4\n59 128\n');
  assert.deepEqual(Buffer.from(pbm.slice(0, header.length)), header);
  assert.equal(pbm.length, header.length + 8 * 128);
  assert.equal(pbm[header.length + 7], 0x20); // editor top -> last PBM dot
  assert.throws(() => m.encode(), /prints over USB/);
});
