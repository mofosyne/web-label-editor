import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { embedInPng, textFromPng, makeZip, readZip, readLabels, crc32 } from '../src/labelfile.js';

// A 1×1 PNG.
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
const design = { version: 2, printer: 'x', items: [{ type: 'text', text: 'Héllo ✓' }] };

test('a design survives a round trip through a PNG', async () => {
  const png = embedInPng(PNG, JSON.stringify(design));
  assert.equal(textFromPng(PNG), null);
  assert.deepEqual(JSON.parse(textFromPng(png)), design);
  const { labels, multi } = await readLabels(png, 'My-label.labelweb.png');
  assert.equal(labels[0].name, 'My-label');
  assert.deepEqual(labels[0].design, design);
  assert.equal(multi, false);
});

test('a plain PNG is refused, plain JSON still opens', async () => {
  await assert.rejects(readLabels(PNG, 'a.png'), /without a label/);
  const { labels } = await readLabels(new TextEncoder().encode(JSON.stringify(design)), 'old.json');
  assert.equal(labels[0].name, 'old');
});

test('a zip of label PNGs reads back, also one made by other tools (deflated)', async () => {
  const files = ['one', 'two'].map((n) => ({ name: `${n}.labelweb.png`, data: embedInPng(PNG, JSON.stringify({ ...design, n })) }));
  const zip = makeZip(files);
  const back = await readZip(zip);
  assert.deepEqual(back.map((f) => f.name), ['one.labelweb.png', 'two.labelweb.png']);
  assert.deepEqual(back[1].data, files[1].data);
  const r = await readLabels(zip);
  assert.equal(r.labels.length, 2);
  assert.equal(r.multi, true);
  // Deflated entry, as a normal zip tool writes it.
  const data = zlib.deflateRawSync(Buffer.from(JSON.stringify(design)));
  const z = Buffer.from(makeZip([{ name: 'd.json', data: new Uint8Array(Buffer.from(JSON.stringify(design))) }]));
  const head = z.readUInt16LE(8); // stored
  assert.equal(head, 0);
  const lh = z.subarray(0, 30 + 6);
  lh.writeUInt16LE(8, 8);
  const cdOff = z.readUInt32LE(z.length - 6);
  z.writeUInt16LE(8, cdOff + 10);
  z.writeUInt32LE(data.length, cdOff + 20);
  z.writeUInt32LE(data.length, 18);
  const rebuilt = Buffer.concat([z.subarray(0, 36), data, z.subarray(cdOff)]);
  rebuilt.writeUInt32LE(36 + data.length, rebuilt.length - 6);
  assert.deepEqual((await readLabels(new Uint8Array(rebuilt))).labels[0].design, design);
});

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});
