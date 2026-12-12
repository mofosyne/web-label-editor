// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { statusText, creditText, compatRows, compatMarkdown } from '../src/compat.js';
import { MODELS } from '../src/printers/models.js';

test('a tested device names who claims it and links where', () => {
  const row = { status: 'tested', testedBy: { by: 'Alex', ref: 7 } };
  assert.equal(statusText(row), '✅ Tested (claimed by Alex #7)');
  assert.match(statusText(row, true), /\[#7\]\(https:\/\/github\.com\/.+\/issues\/7\)/);
  assert.equal(statusText({ status: 'tested' }), '✅ Tested');
  assert.equal(statusText({ status: 'experimental' }), '🧪 Experimental');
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
  assert.match(compatMarkdown(MODELS), /claimed by Dteyn/);
});
