// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { udevRules } from '../src/help.js';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('udev rules: access for a printer by its IDs', () => {
  assert.deepEqual(udevRules({ vendorId: 0x0922, productId: 0x0020 }),
    ['SUBSYSTEM=="usb", ATTRS{idVendor}=="0922", ATTRS{idProduct}=="0020", TAG+="uaccess"']);
});

test('udev rules: an Xprinter is also taken back from usblp, and only that maker\'s', () => {
  const rules = udevRules({ vendorId: 0x2d37, productId: 0x83d7 });
  assert.equal(rules.length, 2);
  assert.match(rules[1], /^ACTION=="bind", .*DRIVER=="usblp", ATTRS\{idVendor\}=="2d37", RUN\+=/);
  assert.equal(udevRules().filter((r) => r.includes('usblp')).length, 1);
});

test('the README\'s rules are the app\'s', () => {
  for (const rule of udevRules({ vendorId: 0x2d37 })) assert.ok(readme.includes(`${rule}\n`), rule);
});
