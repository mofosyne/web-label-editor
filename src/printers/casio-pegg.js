// SPDX-License-Identifier: GPL-3.0-or-later
// Casio label printers (KL-P1000, KP-C10, KP-C50) over WebUSB: the Pegg
// raster protocol, which needs a reply from the printer for every command and
// every 1024-byte block, so the job is a conversation (printJob in models.js)
// rather than one byte stream.
//
// Based on Pegg 0.23 (Daniel Amkreutz, Alex Perry, 2003–2004;
// GPL-2.0-or-later), https://github.com/ec1oud/pegg; notices in
// docs/PEGG-NOTICE.txt. Pegg was developed with protocol information released
// by permission of CASIO. CASIO is not responsible for this software. No
// warranty.

import { encodePbm } from './generic.js';

export const VID = 0x07cf;
export const PID = 0x4001;
export const HEAD = 64;
export const MAX_ROWS = 2048;
const ACK = 0x06, EOT = 0x04, ENQ = 0x05, WIT = 0x1f, NAK = 0x15, CAN = 0x18;
const ESC = 0x1b;
// Product types in the ESC I reply (byte 6), from Pegg; Casio's FA-B30
// software has the same ones (as 0x2601, 0x2701, 0x2801).
const PRODUCT_TYPES = { 0x26: 'KL-P1000 / KL-E11 / MP-1000', 0x27: 'KP-C50', 0x28: 'KP-C10' };

// The two jobs Pegg knows. 'kl' (KL-P1000 and its kind): any length, ESC F
// after the identity query, and the T poll and tape feed (FE) at the end.
// 'kp' (KP-C10, KP-C50): always 512 rows (4 KB), no ESC F, T or FE, and
// Pegg's fixed format packet and block framing, used as Pegg sends them.
export const JOBS = {
  kl: { types: [0x26] },
  kp: { types: [0x27, 0x28] },
};
export const KP_ROWS = 512;

export class ProtocolError extends Error {}
export class ReadTimeout extends ProtocolError {}

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const cmd = (ch) => Uint8Array.of(ESC, ch.charCodeAt(0));
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export function parsePbm(data) {
  // The exact header encodePbm() writes; CRLF accepted, nothing fancier.
  let i = 0;
  const line = () => {
    const start = i;
    while (i < data.length && data[i] !== 0x0a) i++;
    const s = String.fromCharCode(...data.subarray(start, i)).replace(/\r$/, '');
    i++;
    return s;
  };
  const magic = line();
  const m = /^([0-9]{1,3})[ \t]+([0-9]{1,4})$/.exec(line());
  if (magic !== 'P4' || !m) throw new Error('Expected a binary P4 PBM from Web Label Editor.');
  const width = +m[1], rows = +m[2];
  if (width < 1 || width > HEAD || rows < 1 || rows > MAX_ROWS) {
    throw new Error(`Label must be 1–64 dots across and at most ${MAX_ROWS} dots long.`);
  }
  const pixels = data.subarray(i);
  if (pixels.length !== Math.ceil(width / 8) * rows) throw new Error('PBM raster length does not match the header.');
  return { width, rows, pixels };
}

// PBM -> Pegg raster: LSB-first rows of 8 bytes, the band centred on the head.
export function toRaster(pbm, offset = 0) {
  const { width, rows, pixels } = parsePbm(pbm);
  const stride = Math.ceil(width / 8);
  const left = ((HEAD - width) >> 1) + offset;
  if (left < 0 || left > HEAD - width) throw new Error('Across-head offset would clip the printable band.');
  const out = new Uint8Array(rows * 8);
  for (let r = 0; r < rows; r++) {
    const src = rows - 1 - r; // the printer feeds the label end first
    for (let c = 0; c < width; c++) {
      if (pixels[src * stride + (c >> 3)] & (0x80 >> (c & 7))) {
        const dot = left + c;
        out[r * 8 + (dot >> 3)] |= 1 << (dot & 7);
      }
    }
  }
  return out;
}

function checkRaster(raster, job) {
  if (job === 'kp') {
    if (raster.length !== KP_ROWS * 8) throw new Error('Invalid KP raster size.');
  } else if (!raster.length || raster.length % 8 || raster.length > MAX_ROWS * 8) {
    throw new Error('Invalid Pegg raster size.');
  }
}

export function formatPacket(raster, density = 3, job = 'kl') {
  checkRaster(raster, job);
  if (!Number.isInteger(density) || density < 0 || density > 4) throw new Error('Density must be 0–4.');
  const p = new Uint8Array(16);
  p.set([0x02, 0x80, 0x0c]);
  p[7] = density;
  const v = new DataView(p.buffer);
  v.setUint16(8, HEAD, true);
  if (job === 'kp') {
    p.set([0x02, 0x00, 0x10, 0x00], 10); // Pegg's fixed bytes for the KP series
  } else {
    v.setUint16(10, raster.length / 8, true);
    v.setUint16(12, raster.length, true);
  }
  return p;
}

// 1024-byte blocks (4-byte header: flag, valid byte count), padded to
// seventeen 64-byte transfers. 'kl': the last data block has the final flag
// and its real byte count (as Casio's FA-B30 software frames it). 'kp': as
// Pegg sends it to a KP-C10, four full blocks, then an empty final block
// whose count field is 4.
export function frames(raster, job = 'kl') {
  checkRaster(raster, job);
  const block = (flag, count, chunk = new Uint8Array(0)) => {
    const frame = new Uint8Array(17 * 64);
    frame.set([2, flag, count & 0xff, count >> 8]);
    frame.set(chunk, 4);
    return Array.from({ length: 17 }, (_, j) => frame.subarray(j * 64, j * 64 + 64));
  };
  const out = [];
  for (let off = 0; off < raster.length; off += 1024) {
    const chunk = raster.subarray(off, off + 1024);
    const last = job === 'kl' && off + 1024 >= raster.length;
    out.push(block(last ? 128 : 0, chunk.length, chunk));
  }
  if (job === 'kp') out.push(block(128, raster.length / 1024));
  return out;
}

// A KP label is always 512 rows: shorter ones are padded with blank rows.
export function kpRaster(raster) {
  if (raster.length > KP_ROWS * 8) throw new Error(`KP labels are at most ${KP_ROWS} dots long (about 65 mm).`);
  const out = new Uint8Array(KP_ROWS * 8);
  out.set(raster);
  return out;
}

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// io: { write(bytes), read(count) } -> Promise; read throws ReadTimeout.
export class Pegg {
  constructor(io, { sleep = realSleep, log = () => {}, job = 'kl' } = {}) {
    if (!JOBS[job]) throw new Error(`Unknown Pegg job: ${job}`);
    this.io = io;
    this.sleep = sleep;
    this.log = log;
    this.job = job;
  }

  async send(data) {
    this.log(`TX ${hex(data.subarray(0, 16))} (${data.length} bytes)`);
    await this.io.write(data);
  }

  async receive(count = 1) {
    const reply = await this.io.read(count);
    this.log(`RX ${hex(reply)}`);
    if (reply.length !== count) throw new ProtocolError(`Short reply: ${hex(reply)}`);
    return reply;
  }

  async exchange(data, count = 1) {
    await this.send(data);
    return this.receive(count);
  }

  async expect(data, expected = ACK) {
    const [actual] = await this.exchange(data);
    if (actual !== expected) {
      throw new ProtocolError(`${hex(data.subarray(0, 2))}: expected ${hex([expected])}, received ${hex([actual])}`);
    }
  }

  async query(ch) {
    const [first] = await this.exchange(cmd(ch));
    if (first === NAK || first === CAN) throw new ProtocolError(`Query rejected: ${hex([first])}`);
    const status = await this.exchange(Uint8Array.of(ENQ), 8);
    await this.expect(Uint8Array.of(ACK), EOT);
    return status;
  }

  async probe() {
    const ident = await this.query('I');
    if (ident[4] !== 0x01 || !JOBS[this.job].types.includes(ident[5])) {
      const known = ident[4] === 0x01 && PRODUCT_TYPES[ident[5]];
      throw new ProtocolError(known
        ? `This is a Casio ${known} (product type 01 ${hex([ident[5]])}): choose that printer in the editor (docs/printers/casio.md).`
        : `Unexpected product type: ${hex(ident)}`);
    }
    // Pegg sends ESC F to complete the handshake on the KL-P1000 only.
    const reply = this.job === 'kl' ? await this.query('F') : null;
    return { ident, reply };
  }

  // While it feeds and cuts the printer can stay silent for longer than a
  // read timeout: keep waiting for the reply already asked for rather than
  // asking again (which would leave a stale reply behind).
  async poll(ch, attempts = 60) {
    let waiting = false;
    for (let i = 0; i < attempts; i++) {
      await this.sleep(1000);
      if (!waiting) await this.send(cmd(ch));
      let response;
      try {
        [response] = await this.receive();
      } catch (e) {
        if (!(e instanceof ReadTimeout)) throw e;
        this.log('No reply yet; the printer is still busy');
        waiting = true;
        continue;
      }
      waiting = false;
      if (response === ACK) return;
      if (response !== WIT) throw new ProtocolError(`Poll ${ch}: unexpected ${hex([response])}`);
    }
    throw new ProtocolError(`Poll ${ch} timed out; do not automatically retry.`);
  }

  async printRaster(raster, density = 3) {
    const packet = formatPacket(raster, density, this.job);
    await this.probe();
    await this.expect(cmd('P'));
    await this.expect(packet);
    await this.expect(cmd('G'));
    for (const frame of frames(raster, this.job)) {
      for (const transfer of frame.slice(0, -1)) await this.io.write(transfer);
      await this.expect(frame[frame.length - 1]);
    }
    await this.expect(cmd('N'));
    if (this.job === 'kl') {
      await this.poll('T');
      await this.expect(Uint8Array.of(0xfe));
    }
    await this.sleep(2000);
    await this.poll('B');
  }
}

// WebUSB I/O. Unlike pyusb, a WebUSB transfer cannot be cancelled or given a
// timeout, so a read that times out leaves its transferIn pending; the next
// read picks it up instead of starting another one (which would lose the
// reply the printer sends late). Each read asks for exactly the bytes still
// needed: an 8-byte reply fills a whole 8-byte IN packet,
// and a longer request would wait for more.
export class WebUsbIO {
  constructor(device, epOut, epIn, { timeoutMs = 2000 } = {}) {
    Object.assign(this, { device, epOut, epIn, timeoutMs });
    this.buffer = [];
    this.pending = null;
  }

  async write(data) {
    const r = await this.device.transferOut(this.epOut, data);
    if (r.status !== 'ok' || r.bytesWritten !== data.length) {
      throw new ProtocolError(`USB write failed: ${r.status}, ${r.bytesWritten}/${data.length} bytes`);
    }
  }

  async read(count) {
    const deadline = Date.now() + this.timeoutMs;
    while (this.buffer.length < count) {
      if (!this.pending) {
        this.pending = this.device.transferIn(this.epIn, count - this.buffer.length)
          .then((result) => ({ result }), (error) => ({ error }));
      }
      const remaining = deadline - Date.now();
      let timer;
      const done = await Promise.race([
        this.pending,
        new Promise((r) => { timer = setTimeout(() => r(null), Math.max(0, remaining)); }),
      ]);
      clearTimeout(timer);
      if (!done) throw new ReadTimeout(`USB read timed out (${this.buffer.length}/${count} bytes).`);
      this.pending = null;
      if (done.error) throw done.error;
      if (done.result.status !== 'ok') throw new ProtocolError(`USB read failed: ${done.result.status}`);
      const d = done.result.data;
      this.buffer.push(...new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
    }
    return Uint8Array.from(this.buffer.splice(0, count));
  }
}

// Prints one label (a bitmap from jobBitmap: height = dots across the tape)
// through an acquired UsbTransport (src/transport.js), using its endpoints
// directly: its own read() starts a new transfer after a timeout, which
// would lose this printer's late replies.
// options: job ('kl' or 'kp'), density (0-4, default 3), sleep, log.
export async function printLabel(transport, bitmap, { density = 3, ...options } = {}) {
  if (!transport.device) throw new Error('Casio label printers print over USB (or through a print server that takes PBM).');
  let raster = toRaster(encodePbm(bitmap));
  if (options.job === 'kp') raster = kpRaster(raster);
  await transport.acquire();
  if (transport.epIn == null) throw new ProtocolError('The printer has no IN endpoint.');
  const io = new WebUsbIO(transport.device, transport.epOut, transport.epIn);
  await new Pegg(io, options).printRaster(raster, density);
}
