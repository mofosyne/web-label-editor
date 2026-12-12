// SPDX-License-Identifier: GPL-3.0-or-later
// The Pegg port (src/printers/casio-pegg.js). These vectors match the Python
// port it replaced, which printed on a real KL-P1000, byte for byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toRaster, formatPacket, frames, kpRaster, Pegg, WebUsbIO, ReadTimeout, ProtocolError, printLabel } from '../src/printers/casio-pegg.js';
import { MODELS } from '../src/printers/models.js';

const enc = (s) => new TextEncoder().encode(s);
const pbm = (head, bytes) => Uint8Array.from([...enc(head), ...bytes]);
const fromHex = (s) => Uint8Array.from(s.split(' '), (x) => parseInt(x, 16));

test('PBM to Pegg raster: MSB to LSB, centred, feed reversed', () => {
  const r = toRaster(pbm('P4\n64 2\n', [0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]));
  assert.deepEqual([...r], [0, 0, 0, 0, 0, 0, 0, 0x80, 1, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...toRaster(pbm('P4\n8 1\n', [0x80]))], [0, 0, 0, 0x10, 0, 0, 0, 0]);
  const rows = toRaster(pbm('P4\n8 3\n', [0x80, 0x40, 0x10]));
  assert.deepEqual([0, 8, 16].map((i) => [...rows.subarray(i + 3, i + 5)]), [[0x80, 0], [0x20, 0], [0x10, 0]]);
});

test('bad PBMs are refused', () => {
  for (const [h, b] of [['P4\n65 1\n', []], ['P4\n8 2049\n', []], ['P4\n8 1\n', []], ['P4\n8 1\n', [0, 0]], ['P5\n8 1\n', [0]]]) {
    assert.throws(() => toRaster(pbm(h, b)));
  }
});

test('format packet and frame sizes', () => {
  const raster = new Uint8Array(1032);
  for (let i = 0; i < 1024; i++) raster[i] = i & 0xff;
  assert.deepEqual(formatPacket(raster), fromHex('02 80 0c 00 00 00 00 03 40 00 81 00 08 04 00 00'));
  const [full, last] = frames(raster);
  assert.equal(full.length, 17);
  assert.ok(full.every((t) => t.length === 64));
  assert.deepEqual([...full[0].subarray(0, 6)], [2, 0, 0, 4, 0, 1]);
  assert.deepEqual([...last[0].subarray(0, 4)], [2, 0x80, 8, 0]);
  assert.deepEqual([...frames(raster.subarray(0, 1024))[0][0].subarray(0, 4)], [2, 0x80, 0, 4]);
});

// A scripted printer: each write may be answered by the next reply.
function wire(replies) {
  const writes = [];
  const queue = replies.map((r) => (r instanceof Error ? r : Uint8Array.from(r)));
  return {
    writes,
    io: {
      async write(d) { writes.push([...d]); },
      async read(n) {
        const r = queue.shift();
        if (r instanceof Error) throw r;
        assert.equal(r.length, n);
        return r;
      },
    },
  };
}

const ID = [2, 0x80, 4, 0, 1, 0x26, 0, 0];
const QUERY = (status) => [[6], status, [4]];

test('print sequence, waiting out a silent printer', async () => {
  const raster = new Uint8Array(8 * 100).fill(0x55);
  const { io, writes } = wire([
    ...QUERY(ID), ...QUERY([2, 0x80, 4, 0, 0, 0, 0, 0]),
    [6], [6], [6], [6], [6], // P, format, G, one frame, N
    [0x1f], new ReadTimeout('busy'), [6], // T: wait, silent, done
    [6], [6], // 0xfe, B
  ]);
  const sleeps = [];
  await new Pegg(io, { sleep: async (ms) => sleeps.push(ms) }).printRaster(raster, 2);
  const tx = writes.map((w) => w.slice(0, 2));
  assert.deepEqual(tx.slice(0, 6), [[0x1b, 0x49], [5], [6], [0x1b, 0x46], [5], [6]]);
  assert.deepEqual(writes[6], [0x1b, 0x50]);
  assert.deepEqual(writes[7], [...formatPacket(raster, 2)]);
  assert.deepEqual(writes[8], [0x1b, 0x47]);
  assert.equal(writes.slice(9, 26).length, 17);
  assert.deepEqual(writes.slice(26), [[0x1b, 0x4e], [0x1b, 0x54], [0x1b, 0x54], [0xfe], [0x1b, 0x42]]);
  assert.deepEqual(sleeps, [1000, 1000, 1000, 2000, 1000]);
});

test('wrong product and rejected queries stop the job', async () => {
  await assert.rejects(new Pegg(wire(QUERY([2, 0x80, 4, 0, 9, 9, 0, 0])).io).probe(), /Unexpected product/);
  await assert.rejects(new Pegg(wire(QUERY([2, 0x80, 4, 0, 1, 0x28, 0, 0])).io).probe(), /Casio KP-C10 \(product type 01 28\): choose that printer/);
  await assert.rejects(new Pegg(wire(QUERY(ID)).io, { job: 'kp' }).probe(), /Casio KL-P1000/);
  await assert.rejects(new Pegg(wire([[0x15]]).io).probe(), /rejected/);
  await assert.rejects(new Pegg(wire([...QUERY(ID), ...QUERY(ID), [0x15]]).io).printRaster(new Uint8Array(8)), ProtocolError);
});

test('WebUsbIO keeps a timed-out transfer and asks for exact byte counts', async () => {
  const asked = [];
  let deliver;
  const device = {
    transferIn(ep, len) {
      asked.push(len);
      return new Promise((resolve) => { deliver = (bytes) => resolve({ status: 'ok', data: new DataView(Uint8Array.from(bytes).buffer) }); });
    },
  };
  const io = new WebUsbIO(device, 1, 2, { timeoutMs: 20 });
  await assert.rejects(io.read(1), ReadTimeout);
  deliver([6]); // the late reply arrives on the transfer already in flight
  assert.deepEqual([...await io.read(1)], [6]);
  assert.deepEqual(asked, [1]);

  const reading = io.read(8);
  await new Promise((r) => setTimeout(r, 0));
  deliver([2, 0x80, 4]);
  await new Promise((r) => setTimeout(r, 0));
  deliver([0, 1, 0x26, 0, 0]);
  assert.deepEqual([...await reading], ID);
  assert.deepEqual(asked, [1, 8, 5]);
});

// A Casio printer behind a fake WebUSB device, as UsbTransport holds it.
function fakePrinter(ident = ID) {
  const sent = [];
  const queue = [];
  let after = null, transfers = 0;
  const device = {
    async transferOut(ep, data) {
      const d = [...data];
      sent.push(d);
      if (d.length === 64) { if (++transfers % 17 === 0) queue.push([6]); }
      else if (d[0] === 0x1b && (d[1] === 0x49 || d[1] === 0x46)) { queue.push([6]); after = d[1] === 0x49 ? ident : [2, 0x80, 4, 0, 0, 0, 0, 0]; }
      else if (d[0] === 5) queue.push(after);
      else if (d[0] === 6) queue.push([4]);
      else queue.push([6]);
      return { status: 'ok', bytesWritten: d.length };
    },
    async transferIn(ep, len) {
      const p = queue.shift();
      assert.ok(p && p.length <= len, 'reply fits the request');
      return { status: 'ok', data: new DataView(Uint8Array.from(p).buffer) };
    },
  };
  let acquired = 0;
  const transport = { device, epOut: 1, epIn: 2, async acquire() { acquired++; } };
  return { transport, sent, acquired: () => acquired };
}

test('the model prints a label through printJob on the USB transport', async () => {
  const { transport, sent, acquired } = fakePrinter();
  const bitmap = { width: 3, height: 59, data: new Uint8Array(3 * 59).fill(1) };
  await printLabel(transport, bitmap, { density: 4, sleep: async () => {} });
  assert.equal(acquired(), 1);
  const format = sent.find((d) => d.length === 16);
  assert.deepEqual(format.slice(0, 14), [2, 0x80, 0x0c, 0, 0, 0, 0, 4, 64, 0, 3, 0, 24, 0]);
  assert.deepEqual(sent.at(-1), [0x1b, 0x42]);
  // The 59-dot band, centred on the 64-dot head: dots 2..60.
  const block = sent.find((d) => d.length === 64);
  assert.deepEqual(block.slice(4, 12), [0xfc, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x1f]);
  await assert.rejects(MODELS['casio-kl-p1000'].printJob({}, bitmap, {}, {}), /over USB/);
  // Through the model: always density 3 (byte 7 of the format packet).
  const second = fakePrinter();
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => realTimeout(fn, ms >= 1000 ? 0 : ms, ...a); // skip Pegg's 1-2 s waits
  try {
    await MODELS['casio-kl-p1000'].printJob(second.transport, bitmap, {}, { density: '0' });
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  assert.equal(second.sent.find((d) => d.length === 16)[7], 3);
});

// The KP job, as Pegg 0.23 sends it to a KP-C10 (captured by running pegg.c
// against a scripted printer): no ESC F, Pegg's fixed format bytes, four full
// blocks and an empty final one counted 4, then ESC N and the B poll only.
test('KP job matches Pegg', async () => {
  const raster = kpRaster(Uint8Array.from({ length: 8 * 300 }, (_, i) => (i * 7) & 0xff));
  assert.equal(raster.length, 4096);
  assert.ok(raster.subarray(2400).every((b) => b === 0)); // padded to 512 rows
  assert.throws(() => kpRaster(new Uint8Array(8 * 513)), /at most 512 dots/);
  assert.deepEqual(formatPacket(raster, 2, 'kp'), fromHex('02 80 0c 00 00 00 00 02 40 00 02 00 10 00 00 00'));
  const blocks = frames(raster, 'kp');
  assert.deepEqual(blocks.map((b) => [...b[0].subarray(0, 4)]), [[2, 0, 0, 4], [2, 0, 0, 4], [2, 0, 0, 4], [2, 0, 0, 4], [2, 0x80, 4, 0]]);
  assert.deepEqual([...blocks[1][0].subarray(4, 8)], [...raster.subarray(1024, 1028)]);
  assert.ok(blocks[4].every((t, j) => t.every((b, k) => (j === 0 && k < 4) || b === 0)));
  assert.throws(() => frames(new Uint8Array(8 * 100), 'kp'), /KP raster/);

  const KP_C10 = [2, 0x80, 4, 0, 1, 0x28, 0, 0];
  const { transport, sent } = fakePrinter(KP_C10);
  const bitmap = { width: 100, height: 64, data: new Uint8Array(100 * 64).fill(1) };
  await printLabel(transport, bitmap, { job: 'kp', sleep: async () => {} });
  const commands = sent.filter((d) => d.length < 16).map((d) => d.map((b) => b.toString(16)).join(' '));
  assert.deepEqual(commands, ['1b 49', '5', '6', '1b 50', '1b 47', '1b 4e', '1b 42']);
  assert.equal(sent.filter((d) => d.length === 64).length, 5 * 17);
  assert.deepEqual(sent.find((d) => d.length === 16), [...fromHex('02 80 0c 00 00 00 00 03 40 00 02 00 10 00 00 00')]);
  await assert.rejects(printLabel(fakePrinter().transport, bitmap, { job: 'kp', sleep: async () => {} }), /Casio KL-P1000/);
  assert.equal(MODELS['casio-kp-c10'].usbFilters[0].productId, 0x4003);
  assert.equal(MODELS['casio-kp-c50'].usbFilters[0].productId, 0x4002);
});
