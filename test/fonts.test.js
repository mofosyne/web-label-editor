// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { cssFamily, systemFamilies, supported, loadSystemFonts, restoreSystemFonts, systemFonts,
  resetSystemFonts, SYSTEM_FONTS_KEY, variantFamilies, registerVariants } from '../src/fonts.js';

const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const win = (over = {}) => ({ isSecureContext: true, queryLocalFonts: async () => [], ...over });

test('system families are de-duplicated, sorted and exclude the built-in fonts', () => {
  const list = [{ family: 'Consolas' }, { family: 'Bahnschrift' }, { family: 'Consolas' }, { family: 'arial' }, { family: ' ' }, {}, { family: 'Impact' }];
  assert.deepEqual(systemFamilies(list), ['Bahnschrift', 'Consolas']);
  assert.deepEqual(systemFamilies(null), []);
});

test('family names are quoted for CSS only when needed', () => {
  assert.equal(cssFamily('Arial'), '"Arial"');
  assert.equal(cssFamily('Default'), '"Default"'); // a CSS keyword unquoted
  assert.equal(cssFamily('inherit'), '"inherit"');
  assert.equal(cssFamily('-1x'), '"-1x"');
  assert.equal(cssFamily('sans-serif'), 'sans-serif');
  assert.equal(cssFamily('Comic Sans MS'), '"Comic Sans MS"');
  assert.equal(cssFamily('3270 Nerd'), '"3270 Nerd"');
  assert.equal(cssFamily('A "B"'), '"A \\"B\\""');
  assert.equal(cssFamily('"Already Quoted"'), '"Already Quoted"');
  assert.equal(cssFamily('Foo, sans-serif'), 'Foo, sans-serif');
  assert.equal(cssFamily(''), 'sans-serif');
  assert.equal(cssFamily(undefined), 'sans-serif');
});

test('the API needs to exist and a secure context', () => {
  assert.equal(supported({}), false);
  assert.equal(supported(win({ isSecureContext: false })), false);
  assert.equal(supported(win()), true);
});

test('loading reports unsupported, denied and failed without throwing', async () => {
  assert.deepEqual(await loadSystemFonts({ w: {}, storage: store() }), { error: 'unsupported' });
  const denied = win({ queryLocalFonts: async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); } });
  assert.deepEqual(await loadSystemFonts({ w: denied, storage: store() }), { error: 'denied' });
  const broken = win({ queryLocalFonts: async () => { throw new Error('x'); } });
  assert.deepEqual(await loadSystemFonts({ w: broken, storage: store() }), { error: 'failed' });
});

test('a successful load is cached and remembered as opt-in; only a flag is stored', async () => {
  resetSystemFonts();
  const storage = store();
  const r = await loadSystemFonts({ w: win({ queryLocalFonts: async () => [{ family: 'Zed' }, { family: 'Alpha' }] }), storage });
  assert.deepEqual(r.fonts, ['Alpha', 'Zed']);
  assert.deepEqual(systemFonts(), ['Alpha', 'Zed']);
  assert.equal(storage.getItem(SYSTEM_FONTS_KEY), '1');
});

test('restoring needs the opt-in and an already granted permission', async () => {
  const perm = (state) => ({ navigator: { permissions: { query: async () => ({ state }) } } });
  const s = store();
  assert.equal(await restoreSystemFonts({ w: win(perm('granted')), storage: s }), null); // never opted in
  s.setItem(SYSTEM_FONTS_KEY, '1');
  assert.equal(await restoreSystemFonts({ w: win(perm('prompt')), storage: s }), null);
  assert.equal(await restoreSystemFonts({ w: win(perm('denied')), storage: s }), null);
  assert.equal(await restoreSystemFonts({ w: win({}), storage: s }), null); // no permissions API
  const ok = await restoreSystemFonts({ w: win({ ...perm('granted'), queryLocalFonts: async () => [{ family: 'Foo' }] }), storage: s });
  assert.deepEqual(ok, ['Foo']);
});

// Rockwell as Chrome on Windows lists it: the width and Extra Bold are only
// in the full name.
const ROCKWELL = [
  ['Regular', 'Rockwell', 'Rockwell'], ['Bold', 'Rockwell Bold', 'Rockwell-Bold'],
  ['Bold Italic', 'Rockwell Bold Italic', 'Rockwell-BoldItalic'], ['Regular', 'Rockwell Condensed', 'Rockwell-Condensed'],
  ['Bold', 'Rockwell Condensed Bold', 'Rockwell-CondensedBold'], ['Regular', 'Rockwell Extra Bold', 'Rockwell-ExtraBold'],
  ['Italic', 'Rockwell Italic', 'Rockwell-Italic'],
].map(([style, fullName, postscriptName]) => ({ family: 'Rockwell', style, fullName, postscriptName }));
// Elsewhere the width can be in the style.
const OTHERS = [
  { family: 'Arial', style: 'Narrow Italic', fullName: 'Arial Narrow Italic', postscriptName: 'ArialNarrow-Italic' },
  { family: 'Bahnschrift', style: 'SemiCondensed Light', fullName: 'Bahnschrift', postscriptName: 'Bahnschrift-SemiCondensedLight' },
  { family: 'Fira Sans Condensed', style: 'Bold', fullName: 'Fira Sans Condensed Bold' }, // already its own family
  { family: 'Gill Sans', style: 'Condensed', fullName: 'Gill Sans Condensed' },
  { family: 'Segoe UI', style: 'Regular', fullName: 'Segoe UI Regular' },
  { family: 'Courier', style: 'Oblique', fullName: 'Courier Oblique' },
  { family: 'Noname', style: 'Regular' },
];

test('fonts Windows lists as their own family get their own name, with weight and italic from the style', () => {
  const v = variantFamilies(ROCKWELL, systemFamilies(ROCKWELL));
  assert.deepEqual(v.map((x) => x.name), ['Rockwell Condensed', 'Rockwell Extra Bold']);
  assert.deepEqual(v[0].faces, [
    { weight: 400, italic: false, src: 'local("Rockwell-Condensed"), local("Rockwell Condensed")' },
    { weight: 700, italic: false, src: 'local("Rockwell-CondensedBold"), local("Rockwell Condensed Bold")' },
  ]);
  assert.deepEqual(v[1].faces.map((f) => f.weight), [400]);
  const o = variantFamilies(OTHERS);
  assert.deepEqual(o.map((x) => x.name), ['Arial Narrow', 'Bahnschrift SemiCondensed', 'Gill Sans Condensed']);
  assert.deepEqual(o[0].faces.map((f) => [f.weight, f.italic]), [[400, true]]);
  assert.deepEqual(o[1].faces.map((f) => f.weight), [300]);
  // A real family of that name is used as it is.
  assert.equal(variantFamilies(ROCKWELL, ['Rockwell Condensed']).some((x) => x.name === 'Rockwell Condensed'), false);
  assert.deepEqual(variantFamilies(null), []);
});

// A browser whose FontFace loads only the listed local() names.
function fontWin(installed, over = {}) {
  const set = new Set();
  class FontFace {
    constructor(family, src, desc) { Object.assign(this, { family, src, ...desc }); }
    async load() { if (!installed.some((n) => this.src.includes(`"${n}"`))) throw new Error('not found'); return this; }
  }
  return { ...win(over), FontFace, document: { fonts: { add: (f) => set.add(f), delete: (f) => set.delete(f) } }, set };
}

test('loading system fonts lists the width variants that load, as plain names', async () => {
  resetSystemFonts();
  const w = fontWin(['Rockwell-Condensed', 'Rockwell Condensed Bold'], { queryLocalFonts: async () => ROCKWELL });
  const r = await loadSystemFonts({ w, storage: store() });
  assert.deepEqual(r.fonts, ['Rockwell', 'Rockwell Condensed']); // Extra Bold is not installed here
  assert.deepEqual([...w.set].map((f) => [f.family, f.weight, f.style]), [['Rockwell Condensed', '400', 'normal'], ['Rockwell Condensed', '700', 'normal']]);
  await loadSystemFonts({ w, storage: store() }); // a refresh replaces the faces, it doesn't add them again
  assert.equal(w.set.size, 2);
  assert.deepEqual(await registerVariants([{ name: 'X Narrow', faces: [{ weight: 400, italic: false, src: 'local("X")' }] }], win()), []);
  resetSystemFonts();
});
