// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { testerText, claimText, creditText, compatRows, compatMarkdown } from '../src/compat.js';
import { MODELS } from '../src/printers/models.js';

test('a tested device names who claims it and links where', () => {
  const row = { status: 'tested', testedBy: { by: 'Alex', ref: 7 } };
  assert.equal(claimText(row), 'claimed by Alex #7');
  assert.equal(testerText(row), 'Alex #7');
  assert.match(testerText(row, true), /^Alex \[#7\]\(https:\/\/github\.com\/.+\/issues\/7\)$/);
  assert.equal(testerText({ status: 'tested' }), '');
  assert.equal(testerText({ status: 'tested', testedBy: { by: 'Sam' } }), 'Sam');
});

test('contributor credit names the author, the PR and the protocol source', () => {
  assert.equal(creditText({ contributor: { by: 'Alex', pr: 3, from: 'Foo' } }), 'Alex (#3); protocol from Foo');
  assert.equal(creditText({}), '');
});

test('the Casio models credit their contributor, and only the printed one claims a test', () => {
  const rows = compatRows(MODELS).filter((r) => r.brand === 'Casio');
  assert.ok(rows.length >= 4);
  for (const r of rows) assert.ok(r.contributor?.by, r.name);
  for (const r of rows) assert.equal(Boolean(r.testedBy), r.status === 'tested' && r.name === 'Casio KL-P1000', r.name);
  assert.match(compatMarkdown(MODELS), /\| Dteyn \[#14\]/);
});

test('a device can carry its own contributor, and the rest of its model does not', () => {
  const models = { m: { brand: 'B', transports: ['usb'], media: [], devices: [
    { name: 'One', status: 'tested', contributor: { by: 'Al', pr: 1 } }, { name: 'Two', status: 'experimental' }] } };
  const [one, two] = compatRows(models);
  assert.equal(creditText(one), 'Al (#1)');
  assert.equal(creditText(two), '');
});
