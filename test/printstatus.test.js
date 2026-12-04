import { test } from 'node:test';
import assert from 'node:assert/strict';
import { awaitBrotherJob, STATUS_COMPLETED, STATUS_ERROR } from '../src/printers/models.js';
import { parseStatus } from '../src/printers/brother-ptouch.js';

// A 32-byte P-touch status message of the given type and error bits.
const msg = (type, e1 = 0, e2 = 0) => {
  const b = new Uint8Array(32);
  b[0] = 0x80; b[1] = 0x20; b[8] = e1; b[9] = e2; b[10] = 24; b[11] = 1; b[18] = type;
  return b;
};
// A transport that hands out the given messages, then nothing.
const fake = (msgs) => ({ async read() { return msgs.length ? msgs.shift() : new Uint8Array(0); } });

test('every page completed', async () => {
  const r = await awaitBrotherJob(fake([msg(6), msg(STATUS_COMPLETED), msg(6), msg(STATUS_COMPLETED)]), parseStatus, 2, 1000);
  assert.deepEqual(r, { done: 2, errors: [], silent: false });
});

test('a cutter jam is reported, with the page it happened on', async () => {
  const r = await awaitBrotherJob(fake([msg(6), msg(STATUS_COMPLETED), msg(STATUS_ERROR, 0x04)]), parseStatus, 3, 1000);
  assert.deepEqual(r, { done: 1, errors: ['Cutter jam'] });
});

test('a printer that says nothing is not an error', async () => {
  const r = await awaitBrotherJob(fake([]), parseStatus, 1, 1000, 50);
  assert.deepEqual(r, { done: 0, errors: [], silent: true });
});
