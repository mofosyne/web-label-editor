// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeDataMatrix, dataMatrixCodewords, dmSizesFor, DM_SIZES } from '../src/codes/datamatrix.js';

// The encoder was checked module for module against BWIPP (bwip-js) at all
// 48 sizes, and by decoding every square and standard rectangular size,
// UTF-8 and every encodation, with the ZXing reader (which has no DMRE).
// The tests below pin that behaviour.

const art = (m) => m.modules.map((r) => r.map((v) => (v ? '#' : '.')).join(''));

test('ISO/IEC 16022 example: "123456" in a 10 x 10 symbol', () => {
  const { size, codewords } = dataMatrixCodewords('123456');
  assert.equal(size, '10x10');
  assert.deepEqual(codewords, [142, 164, 186]);
});

test('A DMRE 8 x 48 symbol matches BWIPP', () => {
  assert.deepEqual(art(encodeDataMatrix('TAPE-0042', { shape: 'dmre', size: '8x48' })), [
    '#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.#.',
    '#.#..#...#.##.#..########.#.####.#.#.###.#...#.#',
    '#.....##....###.#...#.#.#.##.#..####.#...#..###.',
    '#.#.#.##...####........##.######.#.#..###......#',
    '#.#.##.#.##..###.#..#.#.###.##...#.#####....#.#.',
    '##....##...#.##.#..##.########..########...#...#',
    '#..#..#..#.##..#.##...#.#.##.#..####.##..#..##..',
    '################################################',
  ]);
});

test('Finder and clock patterns frame every data region', () => {
  for (const s of DM_SIZES) {
    const m = encodeDataMatrix('A', { size: s.id });
    assert.equal(m.rows, s.rows);
    assert.equal(m.cols, s.cols);
    assert.ok(m.modules[s.rows - 1].every(Boolean), `${s.id} bottom`);
    assert.ok(m.modules.every((r) => r[0]), `${s.id} left`);
    assert.ok(m.modules[0].every((v, x) => v === (x % 2 === 0)), `${s.id} top clock`);
  }
});

test('Shapes pick from their own sizes, smallest first', () => {
  assert.equal(encodeDataMatrix('Hi', { shape: 'square' }).rows, 10);
  const r = encodeDataMatrix('ABC-12345', { shape: 'rect' });
  assert.deepEqual([r.rows, r.cols], [8, 32]);
  assert.equal(dmSizesFor('rect').length, 6);
  assert.equal(dmSizesFor('dmre').length, 24);
  assert.ok(dmSizesFor('square').every((s) => !s.rect));
});

test('Capitals use C40, small letters Text, bytes Base 256', () => {
  assert.equal(dataMatrixCodewords('ABCDEFGHI', { shape: 'square' }).codewords[0], 230);
  assert.equal(dataMatrixCodewords('abcdefghi', { shape: 'square' }).codewords[0], 239);
  assert.equal(dataMatrixCodewords('中文中文中文', { shape: 'square' }).codewords[0], 231);
});

test('Too much for the size says so', () => {
  assert.throws(() => encodeDataMatrix('x'.repeat(100), { shape: 'rect' }), /Too much/);
  assert.throws(() => encodeDataMatrix('x'.repeat(30), { size: '8x18' }), /8 × 18/);
  assert.throws(() => encodeDataMatrix(''), /Nothing/);
});
