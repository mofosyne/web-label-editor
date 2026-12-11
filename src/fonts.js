// SPDX-License-Identifier: GPL-3.0-or-later
// Font choices: the built-in list, plus the fonts installed on this computer
// where the browser allows it (the Local Font Access API, Chromium desktop).
// Only names are used; the fonts' files are never read or stored, and saved
// designs keep holding a plain family name. Fonts Windows lists as families
// of their own ("Rockwell Condensed") are listed that way here too.

export const DEFAULT_FONTS = ['sans-serif', 'serif', 'monospace', 'Arial', 'Helvetica', 'Verdana', 'Georgia', 'Courier New', 'Impact'];

export const SYSTEM_FONTS_KEY = 'web-label-editor:system-fonts';

const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif',
  'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji', 'fangsong']);

// A family name as it goes into a CSS/canvas font shorthand. Every name but
// the generic ones is quoted: unquoted, a family called "Default", "inherit"
// or "-1x" would make the browser reject the whole font and keep the last
// one. Names already quoted and font stacks are left as they are.
export function cssFamily(name) {
  const f = String(name ?? '').trim();
  if (!f) return 'sans-serif';
  if (GENERIC.has(f.toLowerCase()) || /^["']/.test(f) || f.includes(',')) return f;
  return `"${f.replace(/["\\]/g, '\\$&')}"`;
}

// Family names from queryLocalFonts() results: de-duplicated (one entry per
// style otherwise), sorted by name, without the built-in fonts.
export function systemFamilies(fonts, defaults = DEFAULT_FONTS) {
  const taken = new Set(defaults.map((f) => f.toLowerCase()));
  const seen = new Map();
  for (const f of fonts ?? []) {
    const family = String(f?.family ?? '').trim();
    const key = family.toLowerCase();
    if (family && !taken.has(key) && !seen.has(key)) seen.set(key, family);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

// Fonts Windows (and Word) list as families of their own, such as "Rockwell
// Condensed" or "Rockwell Extra Bold", Chrome lists under the base family:
// family "Rockwell", style "Bold", full name "Rockwell Condensed Bold". What
// the full name has beyond the family and the style names the variant. Some
// systems put the width in the style instead ("Condensed Bold").
const WIDTH = /\b(?:(?:ultra|extra|semi)[- ]?)?(?:condensed|expanded)\b|\b(?:narrow|compressed|extended|wide)\b/i;
const WEIGHTS = [[/\b(thin|hairline)\b/i, 100], [/\b(extra|ultra)[- ]?light\b/i, 200], [/\blight\b/i, 300],
  [/\bmedium\b/i, 500], [/\b(semi|demi)[- ]?bold\b/i, 600], [/\b(extra|ultra)[- ]?bold\b/i, 800],
  [/\b(black|heavy)\b/i, 900], [/\bbold\b/i, 700]];
const PLAIN = new Set(['regular', 'normal', 'roman', 'book', 'italic', 'oblique']);

const localSrc = (name) => `local("${String(name).replace(/["\\]/g, '\\$&')}")`;

// The part of a face's name that makes it a family of its own, or ''.
function variantOf(family, style, fullName) {
  const lowerFull = fullName.toLowerCase();
  if (fullName && lowerFull.startsWith(`${family.toLowerCase()} `)) {
    // Drop the style's words (but not a width), and plain words like Regular.
    const drop = new Set(style.replace(WIDTH, ' ').toLowerCase().split(/\s+/).filter(Boolean));
    const words = fullName.slice(family.length).trim().split(/\s+/)
      .filter((x) => !drop.has(x.toLowerCase()) && !PLAIN.has(x.toLowerCase()));
    if (words.length) return words.join(' ');
  }
  const width = style.match(WIDTH)?.[0];
  return width && !WIDTH.test(family) ? width.replace(/(^|[- ])(\w)/g, (_, a, b) => a + b.toUpperCase()) : '';
}

// Those fonts among queryLocalFonts() results, each under its own family name
// with the faces that make it up (weight and italic from the style). Skipped
// when a real family already has that name: it works as it is.
export function variantFamilies(fonts, families = []) {
  const taken = new Set(families.map((f) => f.toLowerCase()));
  const out = new Map();
  for (const f of fonts ?? []) {
    const family = String(f?.family ?? '').trim();
    const style = String(f?.style ?? '').trim();
    const variant = family && variantOf(family, style, String(f?.fullName ?? '').trim());
    if (!variant) continue;
    const name = `${family} ${variant}`;
    const key = name.toLowerCase();
    if (taken.has(key)) continue;
    const rest = style.replace(WIDTH, '');
    const weight = WEIGHTS.find(([re]) => re.test(rest))?.[1] ?? 400;
    const italic = /\b(italic|oblique)\b/i.test(rest);
    if (!out.has(key)) out.set(key, { name, faces: [] });
    const faces = out.get(key).faces;
    if (faces.some((x) => x.weight === weight && x.italic === italic)) continue; // first face wins
    const src = [f.postscriptName, f.fullName].filter(Boolean).map(localSrc).join(', ');
    if (src) faces.push({ weight, italic, src });
  }
  return [...out.values()].filter((v) => v.faces.length);
}

// The variants are added to the page as @font-face rules over the installed
// files (local(), so nothing is downloaded or stored). Returns the names that
// loaded: a variant none of whose faces load is not offered.
let registered = [];
export async function registerVariants(variants, w = globalThis) {
  const fonts = w.document?.fonts;
  if (!fonts || typeof w.FontFace !== 'function') return [];
  for (const face of registered) fonts.delete(face);
  registered = [];
  const names = await Promise.all(variants.map(async ({ name, faces }) => {
    const loaded = await Promise.all(faces.map(async ({ weight, italic, src }) => {
      try {
        const face = new w.FontFace(name, src, { weight: String(weight), style: italic ? 'italic' : 'normal' });
        await face.load();
        fonts.add(face);
        registered.push(face);
        return true;
      } catch { return false; }
    }));
    return loaded.some(Boolean) ? name : null;
  }));
  return names.filter(Boolean);
}

export function supported(w = globalThis) {
  return typeof w.queryLocalFonts === 'function' && w.isSecureContext !== false;
}

let cache = null; // family names, once loaded this session
const listeners = new Set();

export const systemFonts = () => cache;
export const onSystemFonts = (fn) => { listeners.add(fn); };
export function resetSystemFonts() { cache = null; }

// Asks the browser (which asks the user, the first time). Must be called from
// a click. Resolves { fonts } or { error: 'unsupported' | 'denied' | 'failed' }.
export async function loadSystemFonts({ w = globalThis, storage = globalThis.localStorage } = {}) {
  if (!supported(w)) return { error: 'unsupported' };
  let fonts;
  try {
    fonts = await w.queryLocalFonts();
  } catch (e) {
    return { error: e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'denied' : 'failed' };
  }
  const families = systemFamilies(fonts);
  const variants = await registerVariants(variantFamilies(fonts, families), w);
  cache = [...families, ...variants].sort((a, b) => a.localeCompare(b));
  try { storage?.setItem(SYSTEM_FONTS_KEY, '1'); } catch { /* private mode */ }
  listeners.forEach((fn) => fn(cache));
  return { fonts: cache };
}

// On a later visit: loads quietly, but only if the person opted in before
// and the browser already holds the permission (so no prompt at load).
export async function restoreSystemFonts({ w = globalThis, storage = globalThis.localStorage } = {}) {
  try {
    if (!supported(w) || storage?.getItem(SYSTEM_FONTS_KEY) !== '1') return null;
    const p = await w.navigator?.permissions?.query({ name: 'local-fonts' });
    if (p?.state !== 'granted') return null;
  } catch { return null; }
  const r = await loadSystemFonts({ w, storage });
  return r.fonts ?? null;
}

export const LOAD_VALUE = '\u0000load-system-fonts';

// Selects a font by name. Family names are not case-sensitive, so a design
// saved with "arial" selects the listed "Arial".
export function selectFont(select, name) {
  select.value = name ?? '';
  if (select.value === (name ?? '') || !name) return;
  const lower = name.toLowerCase();
  const match = [...select.options].find((o) => o.value.toLowerCase() === lower);
  if (match) select.value = match.value;
}

// The system fonts' <optgroup>, built once per list and cloned for each
// select: with hundreds of fonts, building it on every panel rebuild lags.
let sysGroup = null;
let sysGroupFor = null;

// Fills a font <select>: default fonts, system fonts once loaded, a design's
// own font if it is neither, and the action to load or refresh the system
// fonts where the browser can.
export function fillFontSelect(select, current, { w = globalThis } = {}) {
  const doc = select.ownerDocument;
  const sys = cache;
  const group = (label, fonts) => {
    const g = doc.createElement('optgroup');
    g.label = label;
    for (const f of fonts) {
      const o = new Option(f, f);
      o.style.fontFamily = cssFamily(f);
      g.append(o);
    }
    return g;
  };
  const known = new Set([...DEFAULT_FONTS, ...(sys ?? [])].map((f) => f.toLowerCase()));
  const own = current && !known.has(current.toLowerCase()) ? [current] : [];
  const nodes = [group('Default fonts', DEFAULT_FONTS)];
  if (sys?.length) {
    if (sysGroupFor !== sys || sysGroup?.ownerDocument !== doc) {
      sysGroup = group('System fonts', sys);
      sysGroupFor = sys;
    }
    nodes.push(sysGroup.cloneNode(true));
  }
  if (own.length) {
    // Not in the lists. With the system fonts loaded that means not installed
    // here; without them it cannot be told.
    const g = group('This label', own);
    if (sys) g.firstChild.text = `${current} (not installed)`;
    nodes.push(g);
  }
  if (supported(w)) {
    const g = doc.createElement('optgroup');
    g.label = 'More';
    g.append(new Option(sys ? 'Refresh system fonts…' : 'Load system fonts…', LOAD_VALUE));
    nodes.push(g);
  }
  select.replaceChildren(...nodes);
  selectFont(select, current);
}
