// SPDX-License-Identifier: GPL-3.0-or-later
import { MODELS, mediumMargins } from './printers/models.js';
import { LANGUAGES, LANGUAGE_NAMES, printerRecord, encodePbm } from './printers/generic.js';
import { ALL_ICONS, ICON_GROUPS, SYMBOLS } from './icons.js';
import { UI_ICONS } from './lucide.js';
import { renderDesign, thresholdedImage, imageGeometry, bitmapToCanvas, itemError, quarterTurns, userMarginsMm, encodeItem, codeName, isDataMatrix } from './render.js';
import { encodeDataMatrix, dmSizesFor, DM_SIZES } from './codes/datamatrix.js';
import {
  parseData, usedFields, hasFields, usesData, chosenRows, fieldValues, fillItems, labelRuns, counterText, COUNTER,
  fieldTag, toTsv, EXAMPLES, DATA_FORMATS, formatData, dataFormat, withHeader, withoutHeader, looksHeaderless,
} from './fields.js';
import { SYMBOLOGIES } from './codes/barcode.js';
import { UsbTransport, SerialTransport, HttpTransport, support } from './transport.js';
import { openHelp } from './help.js';
import { openAbout } from './about.js';
import { labels, history, openLibrary } from './library.js';
import { readLabels, embedInPng, fileSafe, PNG_EXT, JSON_EXT } from './labelfile.js';
import { printerReportUrl, labelRequestUrl, systemInfo } from './report.js';
import {
  loadCatalog, loadPrinters, CUSTOM_MEDIA, customRecord, mediumFromRecord,
} from './catalog.js';
import { testPatternDesign } from './calibration.js';
import {
  viewGeometry, jobBitmap, stretchGeometry, rowMode, itemLane, itemVisible, blit, blankBitmap,
  stripToPage, stripRectToPage,
} from './layout.js';
import { newRollId, rollCode, parseRollCode } from './rolls.js';
import { UndoHistory } from './undo.js';
import { actualPxPerMm, openScreenCalibration, ESTIMATED_PX_PER_MM } from './screen.js';
import { LABEL_COLORS, INK_COLORS } from './colors.js';
import { cssFamily, fillFontSelect, selectFont, loadSystemFonts, restoreSystemFonts, systemFonts, LOAD_VALUE } from './fonts.js';

const STORAGE_KEY = 'web-label-editor:design';
const $ = (id) => document.getElementById(id);

// Asks for the installed fonts (a click; the browser may prompt), then
// rebuilds the font lists. Failures are said, not thrown.
async function loadFonts() {
  const r = await loadSystemFonts();
  if (r.fonts) {
    notice(r.fonts.length ? `${r.fonts.length} system fonts available.` : 'No system fonts were found.');
  } else {
    notice(r.error === 'denied' ? 'Access to system fonts was not allowed. You can try again from the font list.'
      : r.error === 'unsupported' ? 'This browser cannot list system fonts.' : 'Could not load the system fonts.');
  }
  // The toolbar skips refilling a font list that has focus, and the one
  // "Load system fonts…" was chosen from still has it: let it go, so the new
  // fonts show there too.
  const barFont = $('format-bar')?.querySelector('select');
  if (barFont && document.activeElement === barFont) barFont.blur();
  refresh({ props: true });
}

// A short message that goes by itself; does not block anything.
let noticeTimer;
function notice(text) {
  let n = $('notice');
  if (!n) {
    n = Object.assign(document.createElement('div'), { id: 'notice', role: 'status' });
    document.body.append(n);
  }
  n.textContent = text;
  n.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { n.hidden = true; }, 5000);
}

// The printer and label last connected successfully, so the next visit and
// new designs start from them: { printer, medium, kind: 'usb' | 'serial' }.
const LAST_PRINTER_KEY = 'web-label-editor:last-printer';
function lastPrinter() {
  try {
    const l = JSON.parse(localStorage.getItem(LAST_PRINTER_KEY));
    if (l && MODELS[l.printer]) return l;
  } catch { /* none saved */ }
  return null;
}
function rememberPrinter(kind) {
  try {
    localStorage.setItem(LAST_PRINTER_KEY, JSON.stringify({ printer: design.printer, medium: design.medium, kind }));
  } catch { /* storage unavailable */ }
}

function newDesign() {
  const last = lastPrinter();
  const known = last && MODELS[last.printer].media.some((m) => m.id === last.medium);
  return {
    version: 2,
    // The last printer connected, else the tested one; a text box fills the printable area.
    printer: last?.printer ?? 'dymo-lw450',
    medium: known ? last.medium : last ? MODELS[last.printer].media[0].id : '30252',
    options: {},
    length: { mode: 'auto', mm: 60 },
    margins: {},
    invert: false,
    items: [
      {
        id: uid(), type: 'text', text: 'Hello label', font: 'sans-serif', size: 7.5, bold: true, italic: false,
        align: 'center', fit: true, x: 6, y: 1.5, w: 80, h: 24,
      },
    ],
  };
}

function uid() {
  return Math.random().toString(36).slice(2, 10);
}


// Whether the page opened on a new design (see fitStarter).
let startedNew = false;
function loadDesign() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* storage unavailable */ }
  startedNew = true;
  return newDesign();
}

// A new design's text box is sized for a DYMO address label; on a smaller
// label or narrower tape (the last printer used can be any) it is cut down
// to the printable area, so the text fits instead of running off.
function fitStarter() {
  const it = design.items[0];
  if (design.items.length !== 1 || !it?.fit) return;
  const mg = itemMargins();
  const page = pageSize();
  const roomW = page.wFixed ? page.w - mg.left - mg.right : Infinity;
  const roomH = page.hFixed ? page.h - mg.top - mg.bottom : Infinity;
  if (it.w > roomW) { it.w = round1(roomW - 0.1); it.x = round1(mg.left); }
  if (it.h > roomH) { it.h = round1(roomH - 0.1); it.y = round1(mg.top); }
}

function saveDesign() {
  const json = JSON.stringify(design);
  try {
    localStorage.setItem(STORAGE_KEY, json);
  } catch { /* storage unavailable or full */ }
  // A drag is one undo step however long it takes.
  if (undo.record(json, { merge: !!drag })) updateUndoButtons();
}

// "Custom size…": a label size entered by the user, per printer, kept in this
// browser; on printers that take any size (CUSTOM_MEDIA in catalog.js).
const CUSTOM_MEDIA_KEY = 'web-label-editor:custom-media';
function customMediaSettings() {
  try { return JSON.parse(localStorage.getItem(CUSTOM_MEDIA_KEY)) ?? {}; } catch { return {}; }
}
function customMediaFor(id) {
  const m = MODELS[id];
  const c = { ...CUSTOM_MEDIA[m.family], ...customMediaSettings()[id] };
  if (m.family === 'brother-ql') {
    // A QL's offset across the head and feed margin: those of the nearest
    // Brother size of the same kind.
    const near = m.media.filter((x) => x.id !== 'custom' && x.continuous === (c.kind === 'continuous'))
      .sort((a, b) => Math.abs(a.widthMm - c.widthMm) - Math.abs(b.widthMm - c.widthMm))[0];
    if (near) Object.assign(c, { offsetRightDots: near.offsetRightDots ?? 0, feedMarginDots: near.feedMarginDots ?? 0 });
  }
  return c;
}
// Puts (or refreshes) the printer's custom size at the end of its media.
function applyCustomMedium(id) {
  const m = MODELS[id];
  if (!CUSTOM_MEDIA[m.family]) return;
  const medium = mediumFromRecord(customRecord(m.family, customMediaFor(id)), m);
  medium.id = 'custom';
  medium.customName = medium.name;
  medium.name = `Custom size: ${medium.name}`;
  m.media = [...m.media.filter((x) => x.id !== 'custom'), medium];
}

// "Other printer": the settings the user entered for it, kept in this browser.
// Catalogued ones (catalog/printers.rec) keep the label size the user set.
const GENERIC_KEY = 'web-label-editor:generic';
const genericKey = (id) => (id === 'generic' ? GENERIC_KEY : `${GENERIC_KEY}:${id}`);
function loadGeneric(id) {
  try { return JSON.parse(localStorage.getItem(genericKey(id))) ?? {}; } catch { return {}; }
}

// Labels and tapes come from catalog/media.rec; nothing works without them.
try {
  await loadCatalog(MODELS);
  await loadPrinters(MODELS);
  for (const [id, m] of Object.entries(MODELS)) if (m.custom) m.configure(loadGeneric(id));
  for (const id of Object.keys(MODELS)) applyCustomMedium(id);
} catch (err) {
  const b = $('banner');
  b.textContent = `${err.message}. Reload the page; if it persists, the catalogue file is broken.`;
  b.hidden = false;
  throw err;
}

let design = loadDesign();
const undo = new UndoHistory(JSON.stringify(design));
let selectedId = design.items[0]?.id ?? null;
let zoom = 6; // screen px per mm of the editing view
let editZoom = 6; // the zoom chosen with − / +
// Until − / + is used, the zoom follows the space: 100% (6 px per mm), or
// less so the whole label fits the width (a phone, a long tape).
let zoomFit = true;
function fitZoom(display, dpmm, upright) {
  const room = $('canvas-wrap').clientWidth - 72; // padding and ruler
  const mm = display.width / dpmm;
  // The roll stub past the end takes up to 15 mm more, at least 28 px.
  const z = upright ? room / mm : Math.min(room / (mm + Math.min(mm / 4, 15)), (room - 28) / mm);
  return Math.max(2, Math.min(6, z));
}
// Showing the label at its real size (the screen calibration): in a panel
// under the editor when it fits across the window, otherwise the editor
// itself switches to real size.
// On by default (an estimate until the screen is calibrated); hiding it is
// remembered. The editor itself only switches to real size when 1:1 was
// pressed, not by default.
const ACTUAL_KEY = 'web-label-editor:actual';
let actualSize = (() => {
  try { return localStorage.getItem(ACTUAL_KEY) !== 'off'; } catch { return true; }
})();
let actualChosen = false;
let actualPanel = false;
function setActualSize(on) {
  actualSize = on;
  actualChosen = true;
  try { localStorage.setItem(ACTUAL_KEY, on ? 'on' : 'off'); } catch { /* storage unavailable */ }
}
// Where the label starts on the editor canvas, CSS px (past the roll stub).
let viewOrigin = { x: 0, y: 0 };
let transport = null;
let last = null; // last render result
let loaded = null; // last tape status reported by the printer

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// Preview colours. Label stock and tape come in colours, some clear, and
// some tape (P-touch) has coloured ink; the printer prints whatever ink the
// label has, so these only change the preview. Saved with the label, and
// overridden by what a P-touch reports about the tape it has loaded.
// Clear is see-through: [r, g, b, alpha].
const CLEAR = [233, 238, 240, 60];
const tapeReported = () => loaded?.mediumId === design.medium && loaded.tapeColor.hex && loaded.textColor.hex;
// A roll that comes in one colour (a Brother QL DK roll) sets its own.
const rollColors = () => (medium().labelColor || medium().inkColor ? medium() : null);
function previewColors() {
  if (tapeReported()) {
    return { ink: hexToRgb(loaded.textColor.hex), paper: /clear/i.test(loaded.tapeColor.name) ? CLEAR : hexToRgb(loaded.tapeColor.hex) };
  }
  const roll = rollColors();
  const label = LABEL_COLORS[roll?.labelColor ?? design.colors?.label] ?? LABEL_COLORS.white;
  const ink = INK_COLORS[roll?.inkColor ?? design.colors?.ink] ?? INK_COLORS.black;
  return { ink: hexToRgb(ink[1]), paper: label[1] ? hexToRgb(label[1]) : CLEAR };
}
const cssColor = ([r, g, b, a = 255]) => `rgba(${r}, ${g}, ${b}, ${a / 255})`;

function describeTape(s) {
  if (!s.tapeMm) return 'no tape detected';
  return `${s.tapeMm} mm ${s.mediaType.name.toLowerCase()}, ${s.textColor.name.toLowerCase()} on ${s.tapeColor.name.toLowerCase()}`;
}

const model = () => MODELS[design.printer] ?? MODELS['brother-pt-p710bt'];
const medium = () => model().media.find((m) => m.id === design.medium) ?? model().media[0];
const selected = () => design.items.find((i) => i.id === selectedId) ?? null;
const acrossMm = () => (medium().acrossDots * 25.4) / model().dpi;
// Position adjustment (mm), measured with the grid test print. It is kept
// per label type on each printer, since third-party label stock can sit
// differently from genuine labels:
//   { [printer]: { feedMm, acrossMm, media: { [mediumId]: { feedMm, acrossMm } } } }
// The printer-level values are the fallback for label types not yet
// calibrated (and hold settings saved before adjustments were per label).
// Positive feed moves the print towards the end that comes out last;
// positive across moves it down (towards the bottom of the preview).
const SETTINGS_KEY = 'web-label-editor:printers';
let printerSettings = (() => {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {};
  } catch {
    return {};
  }
})();
// Saved rolls ("My rolls", see rolls.js): [{ id, name, printer, medium, feedMm, acrossMm }].
const ROLLS_KEY = 'web-label-editor:rolls';
let rolls = (() => {
  try {
    return JSON.parse(localStorage.getItem(ROLLS_KEY)) ?? [];
  } catch {
    return [];
  }
})();
function saveRolls() {
  try {
    localStorage.setItem(ROLLS_KEY, JSON.stringify(rolls));
  } catch { /* storage unavailable */ }
}
// The roll the design is set to print on, if it still exists and matches.
const currentRoll = () => rolls.find((r) => r.id === design.roll
  && r.printer === design.printer && r.medium === medium().id) ?? null;

const adjust = () => {
  const roll = currentRoll();
  if (roll) return { feedMm: roll.feedMm, acrossMm: roll.acrossMm };
  const def = model().defaultAdjust ?? {};
  const { feedMm = def.feedMm ?? 0, acrossMm = def.acrossMm ?? 0, media = {} } = printerSettings[design.printer] ?? {};
  return { feedMm, acrossMm, ...media[medium().id] };
};
function setAdjust(key, value) {
  const roll = currentRoll();
  if (roll) {
    roll[key] = value;
    saveRolls();
    return;
  }
  const forPrinter = printerSettings[design.printer] ?? {};
  const media = { ...forPrinter.media, [medium().id]: { ...adjust(), [key]: value } };
  printerSettings = { ...printerSettings, [design.printer]: { ...forPrinter, media } };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(printerSettings));
  } catch { /* storage unavailable */ }
}

// Two kinds of margin, in mm from the label's edges. Hard: where the
// printer cannot put ink at all. A position adjustment shifts what is sent,
// which makes the edge it shifts away from unreachable: e.g. Feed -6
// (printer starts 6 mm late) means nothing can print in the first 6 mm; the
// LabelWriter also never prints its leading margin (see skipLeadingMargin).
// A negative hard margin is reachable space past the label edge, which an
// overprint border could use. Safe: the catalogue margins (DYMO's driver),
// where the head can print but the die-cut edge or a slightly misplaced
// label may trim it off. Printing past the safe area is allowed, but may
// not come out the same every time.
const dpmmNow = () => model().dpi / 25.4;
// The Feed X adjustment in strip dots. Feed X is measured from the end that
// comes out first, so on printers that feed the strip's far end first
// (Brother QL) it shifts the other way along the strip.
const feedDots = (feedMm, m, dpmm) => Math.round((m.leadingEnd === 'end' ? -1 : 1) * feedMm * dpmm);
// No overprint border: tested on a LabelWriter 450, the head does not put
// ink on the backing past a die-cut label's edge (layout.js still supports
// one, should a printer turn out to).
const bleedMm = () => 0;
function geometry(length = medium().lengthDots ?? 0, adj = adjust()) {
  const dpmm = dpmmNow();
  return viewGeometry(model(), medium(), {
    length,
    bleed: Math.round(bleedMm() * dpmm),
    feed: feedDots(adj.feedMm, model(), dpmm),
    across: Math.round(adj.acrossMm * dpmm),
  });
}
// The row's labels: which one new items go on ('separate' mode).
let activeLane = 0;
const mode = () => rowMode(design, medium());
const laneCount = () => medium().lanes?.count ?? 1;
const laneOf = (item) => itemLane(item, mode(), laneCount());
const currentLane = () => Math.min(mode() === 'separate' ? activeLane : 0, laneCount() - 1);

// Reach past each edge of a label, in mm: { left, right, top, bottom } with
// the hard margin as a positive number and reachable space past the edge
// as a negative one.
function reachMm(lane = currentLane()) {
  const g = geometry();
  const s = g.slots[lane];
  const dpmm = dpmmNow();
  return {
    left: g.reach.x0 / dpmm,
    right: (g.length - g.reach.x1) / dpmm,
    top: (g.reach.y0 - s.y) / dpmm,
    bottom: (s.y + g.labelDots - g.reach.y1) / dpmm,
  };
}
const hardMargins = (lane) => {
  const r = reachMm(lane);
  return { left: Math.max(0, r.left), right: Math.max(0, r.right), top: Math.max(0, r.top), bottom: Math.max(0, r.bottom) };
};
// Where the printer prints reliably: the label's own margins and the
// printer's reach.
const printerMargins = (lane) => {
  const mg = mediumMargins(medium());
  const hard = hardMargins(lane);
  return {
    left: Math.max(mg.left, hard.left),
    right: Math.max(mg.right, hard.right),
    top: Math.max(mg.top, hard.top),
    bottom: Math.max(mg.bottom, hard.bottom),
  };
};
// The user's own margins (Label → Margins), from the label's edges: at the
// ends (along the feed) and the sides (across). Saved with the design.
// The margin boxes as seen: left & right are the ends in landscape, the
// sides in portrait.
const marginBoxes = () => (portrait()
  ? [['margin-lr', 'sidesMm'], ['margin-tb', 'endsMm']]
  : [['margin-lr', 'endsMm'], ['margin-tb', 'sidesMm']]);
const userMargins = () => {
  const { ends, sides } = userMarginsMm(design, medium());
  return { left: ends, right: ends, top: sides, bottom: sides };
};
// The safe area items keep to: the printer's, or the user's margins where
// they are wider. Guides, warnings, Fill safe area and new items use it.
const margins = (lane) => {
  const p = printerMargins(lane);
  const u = userMargins();
  return { left: Math.max(p.left, u.left), right: Math.max(p.right, u.right), top: Math.max(p.top, u.top), bottom: Math.max(p.bottom, u.bottom) };
};
// The whole area an item can cover, overprint border included (mm, label
// coordinates): the label plus its overprint border, within reach.
function edgeArea(lane = currentLane()) {
  const g = geometry();
  const s = g.slots[lane];
  const r = reachMm(lane);
  const dpmm = dpmmNow();
  return {
    left: Math.max(0, r.left),
    right: Math.max(-s.ext.right / dpmm, r.right),
    top: Math.max(-s.ext.top / dpmm, r.top),
    bottom: Math.max(-s.ext.bottom / dpmm, r.bottom),
  };
}

// Portrait: labels designed standing upright (as in DYMO Label) and turned
// for printing. Items then live on the upright page; on a continuous roll
// the page grows downwards.
const isPortrait = (d) => d.orientation === 'portrait';
const portrait = () => isPortrait(design);
// Strip-oriented insets turned onto the upright page: the page's bottom is
// the label's leading edge and its left is the strip's top.
const toPage = (m) => (portrait() ? { left: m.top, right: m.bottom, top: m.right, bottom: m.left } : m);
// Margins and edge area as the items see them.
const itemMargins = (lane) => toPage(margins(lane));
const itemEdge = (lane) => toPage(edgeArea(lane));
// The label's size as the items see it, mm. On a continuous roll the
// length is the current one (it follows the content), and `wFixed` /
// `hFixed` say which sides are fixed by the label.
function pageSize() {
  const fixed = !!medium().lengthDots;
  const len = fixed ? medium().lengthDots / dpmmNow() : (last?.geo.length ?? 30 * dpmmNow()) / dpmmNow();
  return portrait()
    ? { w: acrossMm(), h: len, wFixed: true, hFixed: fixed }
    : { w: len, h: acrossMm(), wFixed: fixed, hFixed: true };
}

// Renders a design as the editor shows it: every label of the row (with
// copies of the design on the others, unless each has its own) and the
// overprint border. Bounds and text layouts are per design item, in view
// dots (null for an item not shown). `filled` leaves later labels of the row
// blank, for printing one label at a time.
function renderView(d = design, m = model(), med = medium(), { filled, adj, onAssetLoad, laneItems, stretch = 1 } = {}) {
  const dpmm = m.dpi / 25.4;
  const a = adj ?? { feedMm: 0, acrossMm: 0 };
  const md = rowMode(d, med);
  const count = med.lanes?.count ?? 1;
  const upright = isPortrait(d);
  const opts = {
    bleed: 0,
    feed: feedDots(a.feedMm, m, dpmm),
    across: Math.round(a.acrossMm * dpmm),
  };
  const shown = d.items.filter((it) => itemVisible(it, md, count));
  let length;
  const slots = viewGeometry(m, med, { ...opts, length: 0 }).slots.map((s) => {
    const items = md === 'separate' ? shown.filter((it) => itemLane(it, md, count) === s.lane)
      : (s.lane > 0 && laneItems?.(s.lane)) || shown;
    const r = renderDesign(d, m, med, onAssetLoad, { items, ext: s.ext, length, portrait: upright, stretch });
    length = r.length;
    return { ...s, items, r, copy: md !== 'separate' && s.lane > 0 };
  });
  const geo = viewGeometry(m, med, { ...opts, length });
  // For a print at a finer resolution along the feed: just the job.
  if (stretch > 1) {
    const fine = blankBitmap(geo.width * stretch, geo.height);
    slots.forEach((s, k) => { if (filled == null || k < filled) blit(fine, s.r.bitmap, 0, s.y - s.ext.top); });
    return { bitmap: fine, geo: stretchGeometry(geo, stretch), stretch };
  }
  const bitmap = blankBitmap(geo.width, geo.height);
  slots.forEach((s, k) => { if (filled == null || k < filled) blit(bitmap, s.r.bitmap, 0, s.y - s.ext.top); });

  // What the editor shows: the strip, or in portrait the strip turned
  // upright. Rectangles in strip dots map onto it with toDisplay; each
  // label's top-left on it is (ox, oy).
  const toDisplay = (r) => (upright ? stripRectToPage(r, geo.width) : r);
  for (const s of slots) {
    s.label = toDisplay({ x: 0, y: s.y, w: geo.length, h: geo.labelDots });
    s.outer = toDisplay({ x: 0, y: s.y - s.ext.top, w: geo.length + s.ext.right, h: geo.labelDots + s.ext.top + s.ext.bottom });
    s.ox = s.label.x;
    s.oy = s.label.y;
  }

  const bounds = d.items.map(() => null);
  const inks = d.items.map(() => null);
  const textLayouts = d.items.map(() => null);
  const lanes = d.items.map(() => null);
  for (const s of slots) {
    if (s.copy) continue;
    s.items.forEach((it, j) => {
      const i = d.items.indexOf(it);
      const b = s.r.bounds[j];
      bounds[i] = { ...b, x: b.x + s.ox, y: b.y + s.oy };
      const ink = s.r.inks[j];
      inks[i] = ink && { ...ink, x: ink.x + s.ox, y: ink.y + s.oy };
      lanes[i] = s.lane;
      const l = s.r.textLayouts[j];
      if (l) {
        textLayouts[i] = {
          ...l, blockX: l.blockX + s.ox, blockY: l.blockY + s.oy, box: { ...l.box, x: l.box.x + s.ox, y: l.box.y + s.oy },
        };
      }
    });
  }
  const hidden = d.items.length - shown.length;
  return {
    bitmap, display: upright ? stripToPage(bitmap) : bitmap, toDisplay, portrait: upright,
    geo, slots, bounds, inks, textLayouts, lanes, hidden, dpmm, mode: md,
  };
}

// Portrait on a continuous roll: the page is the tape's width and grows
// downwards with the content.
const growsDown = () => portrait() && !medium().lengthDots;
// The printable band down the page (across the strip in landscape), in mm;
// when the page grows downwards, the band across it instead, which is what
// sizes new items.
const bandTop = () => itemMargins().top;
const usableMm = () => (growsDown()
  ? pageSize().w - itemMargins().left - itemMargins().right
  : pageSize().h - itemMargins().top - itemMargins().bottom);
// Text size for a new text item.
const newTextSize = () => Math.max(1.5, round1(usableMm() * (growsDown() ? 0.3 : 0.6)));
// Where a new item of height h (mm) goes: after the last item along the
// label, centred in the band; or, on a page growing downwards, below the
// lowest item at the left margin.
function placeNew(h, w = h) {
  // A die-cut label: into free space that fits, else beside fitted text
  // that makes room (see roomFor).
  if (medium().lengthDots) {
    const spot = roomFor(w, h);
    if (spot) return spot;
  }
  if (!growsDown()) return { x: nextX(), y: round1(bandTop() + Math.max(0, (usableMm() - h) / 2)) };
  const lane = currentLane();
  const oy = last?.slots[lane]?.oy ?? 0;
  const mine = last ? last.bounds.filter((b, i) => b && last.lanes[i] === lane) : [];
  const bottom = Math.max(0, ...mine.map((b) => (b.y - oy + b.h) / last.dpmm));
  return { x: round1(itemMargins().left + 0.5), y: round1(bottom ? bottom + 3 : bandTop() + 1) };
}
const round1 = (v) => Math.round(v * 10) / 10;

// Items that show a corner handle for resizing, and how a drag sets the size.
const RESIZERS = {
  box: (it, w, h) => { it.w = w; it.h = h; },
  icon: (it, w, h) => { it.size = Math.max(w, h); },
  image: (it, w) => { it.w = w; },
  qr: (it, w, h) => { it.size = Math.max(w, h); },
  text: (it, w, h) => { it.w = w; it.h = h; },
};
const resizable = (it) => RESIZERS[it.type] && (it.type !== 'text' || it.fit);

function option(id) {
  const def = model().options.find((o) => o.id === id);
  return design.options[id] ?? def?.default;
}

// ---------- rendering ----------

let pending = false;
function refresh({ props = false, setup = false } = {}) {
  if (setup) buildSetup();
  if (props) buildProps();
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    draw();
    saveDesign();
  });
}

// On Auto length (a roll or tape) the label ends one margin after the
// last item (see stripLength), and nothing starts before the margin:
// content closer than that moves along with the rest, so raising the
// margin pushes the content in and the label grows. Where the content
// sits past the margin is the user's choice. Not while dragging (the
// margin is a wall then, see onPointerMove).
function anchorContent() {
  if (drag || medium().lengthDots || design.length.mode === 'fixed' || !last) return false;
  const along = last.portrait ? 'y' : 'x';
  const anchor = last.portrait ? itemMargins().top : itemMargins().left;
  let start = Infinity;
  last.bounds.forEach((b, i) => {
    const slot = b && last.slots.find((sl) => sl.lane === last.lanes[i]);
    if (slot) start = Math.min(start, (along === 'x' ? b.x - slot.ox : b.y - slot.oy) / last.dpmm);
  });
  if (!Number.isFinite(start) || start >= anchor - 0.15) return false;
  for (const it of design.items) it[along] = round1(it[along] + anchor - start);
  return true;
}

// Auto size for QR codes, symbols, images and barcodes (`fit`): filling
// the safe area across the label, and on a die-cut label no longer
// than it either; a barcode's bars grow, not their width. Measured from the
// last render, so it settles in a pass or two.
const AUTO_SIZED = ['qr', 'icon', 'image', 'barcode'];
function fitItems() {
  if (!last || drag) return false;
  let changed = false;
  const page = pageSize();
  const up = portrait();
  design.items.forEach((it, i) => {
    if (!it.fit || !AUTO_SIZED.includes(it.type)) return;
    const b = last.bounds[i];
    const slot = b && last.slots.find((sl) => sl.lane === last.lanes[i]);
    if (!slot) return;
    const mg = itemMargins(laneOf(it));
    const room = up ? page.w - mg.left - mg.right : page.h - mg.top - mg.bottom;
    const alongRoom = (up ? page.hFixed : page.wFixed) ? (up ? page.h - mg.top - mg.bottom : page.w - mg.left - mg.right) : Infinity;
    const across = (up ? b.w : b.h) / last.dpmm;
    const along = (up ? b.h : b.w) / last.dpmm;
    let size = across;
    // Turned a quarter, a barcode's bars run across: its height goes along
    // the label and has nothing to fill.
    const turned = quarterTurns(it) % 2 === 1;
    if (it.type === 'barcode' && turned) {
      // left as it is
    } else if (it.type === 'barcode') {
      const h = Math.max(1, round1(it.height + room - across));
      if (Math.abs(h - it.height) > 0.2) {
        size = across + h - it.height;
        it.height = h;
        changed = true;
      }
    } else {
      // A QR code's size is an upper bound (it draws the largest whole dots
      // per module that fit) and a symbol's is exact, so they take the room
      // as their size; an image scales by its width.
      // A rectangular Data Matrix: size is its longer side, so the room
      // across and along is shared out by its shape.
      const code = it.type === 'qr' ? encodeItem(it).code : null;
      const long = code ? Math.max(code.rows, code.cols) : 1;
      const acrossPart = code ? (up !== turned ? code.cols : code.rows) / long : 1;
      const alongPart = code ? (up !== turned ? code.rows : code.cols) / long : 1;
      const target = Math.min(room / acrossPart, alongRoom / alongPart);
      const f = it.type === 'image' ? Math.min(room / across, alongRoom / along) : target / it.size;
      if (it.type === 'image' ? Math.abs(f - 1) > 0.003 : Math.abs(it.size - target) > 0.05) {
        if (it.type === 'image') it.w = +(it.w * f).toFixed(2); else it.size = +target.toFixed(2);
        changed = true;
        // On a roll, what comes after it moves along with its new length
        // instead of being covered.
        if (alongRoom === Infinity) {
          const end = (up ? b.y - slot.oy + b.h : b.x - slot.ox + b.w) / last.dpmm;
          const k = up ? 'y' : 'x';
          design.items.forEach((o, j) => {
            const ob = last.bounds[j];
            const os = ob && last.slots.find((sl) => sl.lane === last.lanes[j]);
            if (o !== it && os && (up ? ob.y - os.oy : ob.x - os.ox) / last.dpmm >= end - 0.5) o[k] = round1(o[k] + along * (f - 1));
          });
        }
        size = across * f;
      }
    }
    // Kept inside the margins across (where it is placed is the user's).
    const key = up ? 'x' : 'y';
    const start = (up ? b.x - slot.ox : b.y - slot.oy) / last.dpmm;
    const lo = up ? mg.left : mg.top;
    const want = Math.min(Math.max(start, lo), lo + room - size);
    if (Math.abs(want - start) > 0.2) { it[key] = round1(it[key] + want - start); changed = true; }
  });
  return changed;
}

function draw() {
  const m = model();
  const med = medium();
  const render = () => renderView(viewDesign(), m, med, { adj: adjust(), onAssetLoad: () => refresh(), laneItems: batchLaneItems() });
  last = render();
  let fitted = false;
  for (let k = 0; k < 3; k++) {
    const moved = fitItems();
    fitted ||= moved;
    if (!(anchorContent() || moved)) break;
    last = render();
  }
  // The side panel shows the new sizes.
  if (fitted && !drag) queueMicrotask(() => refresh({ props: true }));
  updateDataBar();
  syncFormatBar();
  const { display, dpmm, geo, slots, toDisplay } = last;

  if (zoomFit && !editing && !drag) editZoom = fitZoom(display, dpmm, last.portrait);
  const canvas = $('canvas');
  const real = actualSize ? (actualPxPerMm() ?? ESTIMATED_PX_PER_MM) : null;
  actualPanel = !!real && (display.width / dpmm) * real <= $('canvas-wrap').clientWidth - 64;
  // Too long for the panel: the editor goes to real size only when asked.
  const takeOver = !!real && !actualPanel && actualChosen;
  zoom = takeOver ? real : editZoom;
  drawActualPanel(actualPanel ? real : null);
  const scale = zoom / dpmm; // screen px per dot
  const cssW = display.width * scale;
  const cssH = display.height * scale;

  // Which way the label comes out, where it is cut, and where it grows.
  const along = (x) => (last.portrait ? geo.width - x : x); // strip x → display, along the feed
  const leadX = m.leadingEnd === 'end' ? geo.width : 0;
  const cuts = m.options.some((o) => o.id === 'autoCut') && option('autoCut') !== false;
  const grows = !med.lengthDots && design.length.mode !== 'fixed';
  const feed = { lead: along(leadX), trail: along(geo.width - leadX), cuts, grows };

  // The roll still in the printer is sketched past the label's trailing
  // end (a short stub with a torn edge and an arrow the way it moves), so
  // the canvas is that much longer and the label starts `viewOrigin` in.
  const alongPx = last.portrait ? cssH : cssW;
  const stub = Math.round(Math.max(28, Math.min(alongPx / zoom / 4, 15) * zoom));
  const stubAtStart = feed.trail < 1;
  // The backing paper die-cut labels sit on shows past their edges across
  // (`pad` each side), so the canvas is that much wider there too.
  const backing = backingInfo();
  const pad = backing ? Math.round(backing.padMm * zoom) : 0;
  const ax = last.portrait ? pad : 0;
  const ay = last.portrait ? 0 : pad;
  viewOrigin = {
    x: ax + (!last.portrait && stubAtStart ? stub : 0),
    y: ay + (last.portrait && stubAtStart ? stub : 0),
  };
  const fullW = cssW + (last.portrait ? 2 * pad : stub);
  const fullH = cssH + (last.portrait ? stub : 2 * pad);
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = `${fullW}px`;
  canvas.style.height = `${fullH}px`;
  canvas.width = Math.round(fullW * dpr);
  canvas.height = Math.round(fullH * dpr);

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  setDotSmoothing(ctx, scale * dpr);
  const colors = previewColors();
  const radius = (med.cornerMm ?? 0) * zoom;
  const round = med.shape === 'round';
  ctx.translate(ax, ay);
  drawFeedStub(ctx, {
    stub, stubAtStart, portrait: last.portrait, cssW, cssH, colors, radius, cuts, round, pad,
    dieCut: !!med.lengthDots, gap: Math.min(3 * zoom, stub * 0.3),
  });
  ctx.translate(viewOrigin.x - ax, viewOrigin.y - ay);
  if (pad) {
    // The backing alongside the label, with its edges marked.
    const [bx, by, bw, bh] = last.portrait ? [-pad, 0, cssW + 2 * pad, cssH] : [0, -pad, cssW, cssH + 2 * pad];
    ctx.fillStyle = 'rgba(230, 190, 110, .35)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = 'rgba(150, 120, 70, .7)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (last.portrait) {
      ctx.moveTo(bx + 0.5, by); ctx.lineTo(bx + 0.5, by + bh);
      ctx.moveTo(bx + bw - 0.5, by); ctx.lineTo(bx + bw - 0.5, by + bh);
    } else {
      ctx.moveTo(bx, by + 0.5); ctx.lineTo(bx + bw, by + 0.5);
      ctx.moveTo(bx, by + bh - 0.5); ctx.lineTo(bx + bw, by + bh - 0.5);
    }
    ctx.stroke();
  }

  // Label outlines: a single plain label is clipped to its shape (rounded
  // corners, or a circle); otherwise each label is outlined and the liner
  // around them tinted.
  const plain = slots.length === 1 && !geo.top && !geo.bottom && !geo.right;
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, .25)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = cssColor(colors.paper);
  ctx.beginPath();
  if (plain) labelOutline(ctx, 0, 0, cssW, cssH, radius, round);
  else ctx.rect(0, 0, cssW, cssH);
  ctx.fill();
  ctx.restore();
  ctx.save();
  if (plain && (radius || round)) {
    ctx.beginPath();
    labelOutline(ctx, 0, 0, cssW, cssH, radius, round);
    ctx.clip();
  }
  ctx.drawImage(bitmapToCanvas(display, colors.ink, colors.paper), 0, 0, cssW, cssH);
  ctx.restore();
  const px = (r) => ({ x: r.x * scale, y: r.y * scale, w: r.w * scale, h: r.h * scale });
  if (!plain) {
    const shapes = new Path2D();
    for (const s of slots) {
      const l = px(s.label);
      labelOutline(shapes, l.x, l.y, l.w, l.h, radius, round);
    }
    const liner = new Path2D();
    liner.rect(0, 0, cssW, cssH);
    liner.addPath(shapes);
    ctx.fillStyle = 'rgba(230, 190, 110, .45)';
    ctx.fill(liner, 'evenodd');
    // A light halo keeps the outline visible over black (inverted) labels.
    ctx.strokeStyle = 'rgba(255, 255, 255, .8)';
    ctx.lineWidth = 3;
    ctx.stroke(shapes);
    ctx.strokeStyle = 'rgba(70, 70, 70, .9)';
    ctx.lineWidth = 1;
    ctx.stroke(shapes);
  }
  // Labels that repeat the design: dimmed and not editable.
  for (const s of slots.filter((x) => x.copy)) {
    const l = px(s.label);
    ctx.fillStyle = 'rgba(255, 255, 255, .45)';
    ctx.fillRect(l.x, l.y, l.w, l.h);
    ctx.fillStyle = 'rgba(90, 90, 90, .9)';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(last.mode === 'each' || batchLaneItems() ? 'next label' : 'copy', l.x + 4, l.y + 12);
  }

  // Hatch where the printer cannot print; a dashed line marks each label's
  // safe area (printing past it overprints towards and past the edge).
  const r = geo.reach;
  const reach = px(toDisplay({ x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 }));
  const hard = { x0: reach.x, y0: reach.y, x1: reach.x + reach.w, y1: reach.y + reach.h };
  ctx.fillStyle = marginPattern(ctx);
  ctx.fillRect(0, 0, cssW, hard.y0);
  ctx.fillRect(0, hard.y1, cssW, cssH - hard.y1);
  ctx.fillRect(0, hard.y0, hard.x0, hard.y1 - hard.y0);
  ctx.fillRect(hard.x1, hard.y0, cssW - hard.x1, hard.y1 - hard.y0);
  const safeRects = (of) => slots.map((s) => {
    const mg = round ? evenMargins(of(s.lane)) : of(s.lane);
    const a = px(toDisplay({
      x: mg.left * dpmm, y: s.y + mg.top * dpmm,
      w: geo.length - (mg.left + mg.right) * dpmm, h: geo.labelDots - (mg.top + mg.bottom) * dpmm,
    }));
    return { x0: a.x, y0: a.y, x1: a.x + a.w, y1: a.y + a.h };
  });
  const safe = safeRects(margins);
  const printerSafe = safeRects(printerMargins);
  ctx.strokeStyle = 'rgba(120, 120, 120, .6)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  slots.forEach((s, k) => {
    const a = safe[k];
    const l = px(s.label);
    if (round) {
      ctx.beginPath();
      labelOutline(ctx, a.x0, a.y0, a.x1 - a.x0, a.y1 - a.y0, 0, true);
      ctx.stroke();
    } else if (a.x0 > l.x || a.y0 > l.y || a.x1 < l.x + l.w || a.y1 < l.y + l.h) ctx.strokeRect(a.x0, a.y0, a.x1 - a.x0, a.y1 - a.y0);
  });
  ctx.setLineDash([]);

  const sel = design.items.findIndex((i) => i.id === selectedId);
  const selBounds = sel >= 0 ? last.bounds[sel] : null;
  if (selBounds) {
    const b = selBounds;
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2463eb';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(b.x * scale - 2, b.y * scale - 2, b.w * scale + 4, b.h * scale + 4);
    ctx.setLineDash([]);
    if (resizable(design.items[sel])) {
      const h = handleRect(b, scale);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fillRect(h.x, h.y, h.size, h.size);
    }
  }
  // Snap guides while dragging, across the item's label.
  for (const g of drag?.guides ?? []) {
    const sl = last.slots.find((x) => x.lane === g.lane);
    if (!sl) continue;
    ctx.strokeStyle = '#e0368f';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (g.axis === 'x') {
      const gx = Math.round((sl.ox + g.at * last.dpmm) * scale) + 0.5;
      ctx.moveTo(gx, sl.label.y * scale);
      ctx.lineTo(gx, (sl.label.y + sl.label.h) * scale);
    } else {
      const gy = Math.round((sl.oy + g.at * last.dpmm) * scale) + 0.5;
      ctx.moveTo(sl.label.x * scale, gy);
      ctx.lineTo((sl.label.x + sl.label.w) * scale, gy);
    }
    ctx.stroke();
  }
  // The far end of a label on a roll, to drag (see lengthGripAt).
  if (!med.lengthDots) {
    const [gx, gy, gw, gh] = last.portrait ? [cssW / 2 - 16, cssH - 4, 32, 8] : [cssW - 4, cssH / 2 - 16, 8, 32];
    ctx.fillStyle = 'rgba(255, 255, 255, .9)';
    ctx.beginPath();
    ctx.roundRect(gx - 1.5, gy - 1.5, gw + 3, gh + 3, 5);
    ctx.fill();
    ctx.fillStyle = drag?.length ? (getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2463eb') : 'rgba(90, 90, 90, .8)';
    ctx.beginPath();
    ctx.roundRect(gx, gy, gw, gh, 4);
    ctx.fill();
  }
  drawRulers(selBounds, feed);
  placeLaneButtons(scale, cssW, cssH);
  placeChips(scale, cssW, cssH, selBounds);

  const lenMm = geo.length / dpmm;
  // The Length box in the toolbar (rolls only): Auto, or the fixed length.
  const lenBox = $('len-box');
  const lenAuto = $('len-auto');
  // Die-cut labels: their own length, shown greyed so the box is always there.
  lenBox.disabled = !!med.lengthDots;
  lenAuto.disabled = !!med.lengthDots;
  lenAuto.setAttribute('aria-pressed', String(!med.lengthDots && design.length.mode !== 'fixed'));
  lenAuto.title = med.lengthDots ? 'Die-cut labels have their own length'
    : design.length.mode === 'fixed' ? 'Auto: make the label as long as its content (saves tape when the text varies)'
      : 'Auto is on: the label is as long as its content. Type a length (or drag the label\'s end) for labels that must all match.';
  if (med.lengthDots) {
    lenBox.value = String(round1(lenMm));
    lenBox.title = `Die-cut labels are ${round1(lenMm)} mm long. On a continuous roll or tape, set Auto or a length here.`;
  } else if (document.activeElement !== lenBox) {
    lenBox.value = design.length.mode === 'fixed' ? String(design.length.mm) : String(Math.round(lenMm));
    lenBox.title = design.length.mode === 'fixed'
      ? 'A set length: every label the same, e.g. to match drawer fronts or a batch. Auto makes it as long as the content. '
        + 'You can also drag the label\'s end.'
      : `Auto: as long as the content (now ${lenMm.toFixed(0)} mm), which saves tape when the text varies. `
        + 'Type a length for labels that must all match, or drag the label\'s end.';
  }
  // Some printers take labels of a limited length (the Casio models).
  const tooLong = !med.lengthDots && m.maxLengthDots > 0 && geo.length > m.maxLengthDots;
  lenBox.classList.toggle('bad', tooLong);
  const lanes = med.lanes;
  const stock = ['brother-pt', 'casio-kl'].includes(m.family) ? 'tape' : med.continuous ? 'roll' : 'label';
  let tape = med.band ? `${med.tapeMm} mm ${stock}, ${(med.band.h / dpmm).toFixed(1)} mm printable` : `${acrossMm().toFixed(1)} mm wide`;
  if (lanes) tape = `${lanes.count} labels per row, each ${tape}`;
  $('dims').title = 'Hatched: the printer cannot print there. Dashed line: the safe area (from the label maker\'s driver); '
    + 'items past it still print, overprinting towards the label edge, but the die cut may trim them.'
    + (backing ? ` Tan: the backing paper the labels sit on (${backing.measured ? 'measured' : 'about 2 mm each side, estimated'}); the head does not print on it.` : '');
  // Checked against where items put ink (text: its glyphs, not the font's
  // line box), with half a dot of slack for rounding.
  const slack = 0.5 * scale;
  const outside = (b, a) => b.x * scale < a.x0 - slack || b.y * scale < a.y0 - slack
    || (b.y + b.h) * scale > a.y1 + slack || (b.x + b.w) * scale > a.x1 + slack;
  const shownBounds = last.inks.map((b, i) => (b ? { b, lane: last.lanes[i] } : null)).filter(Boolean);
  const offLabel = shownBounds.some(({ b }) => outside(b, hard));
  // Name what is cut off, so it can be found and moved.
  const cutOff = last.inks.map((b, i) => (b && outside(b, hard) ? design.items[i] : null)).filter(Boolean);
  const kinds = { text: 'text', qr: 'QR code', barcode: 'barcode', image: 'image', box: 'box' };
  const kindOf = (it) => (it.type === 'qr' ? codeName(it) : kinds[it.type]);
  const short = (it) => {
    const s = it.type === 'text' ? it.text.split('\n')[0] : it.type === 'qr' || it.type === 'barcode' ? it.data : '';
    return s ? ` "${s.length > 24 ? `${s.slice(0, 23)}…` : s}"` : '';
  };
  const cutNote = cutOff.length
    ? `  ·  ⚠ The ${kindOf(cutOff[0])}${short(cutOff[0])}${cutOff.length > 1 ? ` and ${cutOff.length - 1} more` : ''} `
      + `${cutOff.length > 1 ? 'go' : 'goes'} past where the printer can print and will be cut off`
    : '';
  // On a round label, a corner of an item outside the safe circle.
  const outsideCircle = (b, a) => {
    const cx = (a.x0 + a.x1) / 2;
    const cy = (a.y0 + a.y1) / 2;
    const rx = (a.x1 - a.x0) / 2 + slack;
    const ry = (a.y1 - a.y0) / 2 + slack;
    return [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]
      .some(([x, y]) => ((x * scale - cx) / rx) ** 2 + ((y * scale - cy) / ry) ** 2 > 1);
  };
  const pastSafe = (b, i, area = printerSafe) => b && outside(b, area[last.lanes[i]]) || (b && round && outsideCircle(b, area[last.lanes[i]]));
  const unsafe = offLabel ? [] : last.inks.map((b, i) => (pastSafe(b, i) ? design.items[i] : null)).filter(Boolean);
  // Inside the user's own margins (but printable): worth a word, not a warning about printing.
  const inMargin = offLabel || unsafe.length ? [] : last.inks.map((b, i) => (pastSafe(b, i, safe) ? design.items[i] : null)).filter(Boolean);
  const overprint = unsafe.length > 0;
  const dims = $('dims');
  // In words: the ends as seen in the preview.
  const end = (p) => (last.portrait ? (p ? 'bottom' : 'top') : (p ? 'right' : 'left'));
  const feedNote = `Comes out ${end(feed.lead)} end first`
    + (feed.cuts ? `, cut at the ${end(feed.trail)}` : '')
    + (feed.grows ? `; grows ${last.portrait ? 'downwards' : 'to the right'} as you add content` : '');
  dims.textContent = `${tape} × ${lenMm.toFixed(1)} mm long${last.portrait ? ', portrait' : ''}  ·  ${geo.width} × ${geo.height} dots @ ${m.dpi} dpi`
    + (highResJob() ? ' (prints at 300 × 600 dpi)' : '')
    + cutNote
    + (tooLong ? `  ·  ⚠ Too long for the ${m.name}: it prints labels of at most ${Math.floor(m.maxLengthDots / dpmm)} mm` : '')
    + (overprint ? `  ·  ⚠ The ${kinds[unsafe[0].type]}${short(unsafe[0])}${unsafe.length > 1 ? ` and ${unsafe.length - 1} more` : ''} `
      + `${unsafe.length > 1 ? 'go' : 'goes'} past the safe area: it may be trimmed or not print` : '')
    + (inMargin.length ? `  ·  The ${kinds[inMargin[0].type]}${short(inMargin[0])}${inMargin.length > 1 ? ` and ${inMargin.length - 1} more` : ''} `
      + `${inMargin.length > 1 ? 'are' : 'is'} inside your margins` : '')
    + (last.hidden ? `  ·  ${last.hidden} item${last.hidden > 1 ? 's' : ''} on the other label${lanes?.count > 2 ? 's' : ''} hidden (choose "A different design on each")` : '')
    + `  ·  ${feedNote}`;
  dims.classList.toggle('warn', offLabel || tooLong);
  dims.classList.toggle('caution', !offLabel && overprint);
  $('zoom-label').textContent = takeOver ? '1:1' : `${Math.round((zoom / 6) * 100)}%`;
  updateActualButton();
  updateCodeInfo();
  updateFitInfo();
  if (editing) positionEditor();
}

// A round label's safe area is the circle inset evenly from its edge (the
// smallest margin); a wider margin on one side, like the LabelWriter's
// leading margin, shows as hatched instead of squashing the circle.
function evenMargins(mg) {
  const m = Math.min(mg.left, mg.right, mg.top, mg.bottom);
  return { left: m, right: m, top: m, bottom: m };
}

// The backing paper around die-cut labels: how far it shows past the row
// of labels each side (mm), and whether that is measured (BackingMm in the
// catalogue) or the LabelWriter's usual 2 mm a side. null where none shows.
function backingInfo() {
  const med = medium();
  if (!med.lengthDots || model().custom) return null;
  const rowMm = (med.lanes?.pageDots ?? med.acrossDots) / dpmmNow();
  if (med.backingMm) return { padMm: Math.max(0, (med.backingMm - rowMm) / 2), measured: true };
  return model().family === 'dymo-lw' ? { padMm: 2, measured: false } : null;
}

// Printer dots onto the screen. With fewer screen pixels than dots (zoomed
// out, or a 300 dpi label at its real size on an ordinary screen) they are
// smoothed, so thin strokes don't break up and edges don't jag, which
// would look worse than the print; zoomed in, each dot stays a crisp block.
function setDotSmoothing(ctx, devicePxPerDot) {
  ctx.imageSmoothingEnabled = devicePxPerDot < 1;
  ctx.imageSmoothingQuality = 'high';
}

// A label's outline on a canvas or Path2D: a rounded rectangle, or the
// circle (ellipse) inside the box for a round label.
function labelOutline(p, x, y, w, h, radius, round) {
  if (!round) {
    p.roundRect(x, y, w, h, radius);
    return;
  }
  p.moveTo(x + w, y + h / 2);
  p.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
}

// The roll still in the printer, past the label's trailing end: the gap
// and the next label (die-cut) or the tape running on, faded, with a torn
// far edge, an arrow the way the label moves, and the cut (dashed) when
// the printer cuts. Drawn before the canvas is shifted to the label.
function drawFeedStub(ctx, o) {
  const { stub, stubAtStart, portrait, cssW, cssH, colors, radius, dieCut, gap, cuts, round, pad = 0 } = o;
  // Work in "along / across" terms, then map to x / y. The roll spans the
  // backing (`pad` past the label each side) when there is one.
  const across = portrait ? cssW : cssH;
  const c0 = -pad;
  const c1 = across + pad;
  const near = stubAtStart ? stub : (portrait ? cssH : cssW); // the label's trailing edge
  const dir = stubAtStart ? -1 : 1; // from the label into the stub
  const P = (a, c) => (portrait ? [c, a] : [a, c]);
  const wave = (a0) => {
    // The torn far edge, as a path along the across axis.
    const pts = [];
    for (let c = c0; c <= c1; c += 4) pts.push(P(a0 + Math.sin(c / 5) * 2.5 * dir, c));
    return pts;
  };
  const far = near + dir * (stub - 4);
  ctx.save();
  ctx.globalAlpha = 0.55;
  // Backing or tape body: from the label's edge to the torn edge.
  const region = new Path2D();
  region.moveTo(...P(near, c0));
  for (const pt of wave(far)) region.lineTo(...pt);
  region.lineTo(...P(near, c1));
  region.closePath();
  ctx.fillStyle = dieCut ? 'rgba(230, 190, 110, .6)' : cssColor(colors.paper);
  ctx.fill(region);
  if (dieCut) {
    // The next label after the gap, clipped by the torn edge.
    ctx.save();
    ctx.clip(region);
    ctx.fillStyle = cssColor(colors.paper);
    const a = near + dir * gap;
    const len = stub;
    const [x, y] = P(Math.min(a, a + dir * len), 1);
    const [w, h] = P(len, across - 2);
    ctx.beginPath();
    labelOutline(ctx, x, y, w, h, radius, round);
    ctx.fill();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = 'rgba(120, 120, 120, .6)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  wave(far).forEach((pt, i) => (i ? ctx.lineTo(...pt) : ctx.moveTo(...pt)));
  ctx.stroke();
  if (cuts && !dieCut) {
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(...P(near, 0));
    ctx.lineTo(...P(near, across));
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // The arrow: the label moves away from the stub, towards its leading end.
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2463eb';
  const mid = near + (dir * (stub - 4)) / 2;
  const half = Math.min(stub * 0.3, 10);
  const c = across / 2;
  ctx.strokeStyle = accent;
  ctx.fillStyle = accent;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(...P(mid + dir * half, c));
  ctx.lineTo(...P(mid - dir * half, c));
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(...P(mid - dir * (half + 3), c));
  ctx.lineTo(...P(mid - dir * (half - 4), c - 5));
  ctx.lineTo(...P(mid - dir * (half - 4), c + 5));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// On a 2-up row: a button on each dimmed copy to design that label
// separately, and on the other labels of a separate design to link them
// back to label 1. Rebuilt only when the layout changes, so a click isn't
// lost to a redraw.
let laneButtonsKey = '';
function placeLaneButtons(scale, cssW, cssH) {
  const box = $('lane-buttons');
  const slots = last.slots.filter((s) => s.lane > 0);
  const key = `${last.mode}|${slots.map((s) => s.lane).join()}`;
  if (key !== laneButtonsKey) {
    laneButtonsKey = key;
    box.replaceChildren(...slots.map((s) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lane-button';
      b.dataset.lane = s.lane;
      if (last.mode === 'separate') {
        b.dataset.full = '🔗 Same as label 1';
        b.dataset.short = '🔗';
        b.title = 'Same as label 1: print label 1\'s design on every label of the row again (this label\'s items are kept, hidden)';
        b.onclick = () => setRowMode('same');
      } else {
        b.dataset.full = '🔓 Edit separately';
        b.dataset.short = '🔓';
        b.title = 'Edit separately: give this label its own design, starting from a copy of label 1';
        b.onclick = () => unlinkLanes();
      }
      b.ariaLabel = b.title;
      b.textContent = b.dataset.full;
      return b;
    }));
  }
  const canvas = $('canvas');
  const x0 = canvas.offsetLeft + viewOrigin.x;
  const y0 = canvas.offsetTop + viewOrigin.y;
  placed = [];
  for (const b of box.children) {
    const s = last.slots[Number(b.dataset.lane)];
    const L = labelPx(s, scale);
    // On a small label, just the icon, put beside the label where it covers
    // no label; on a big one, the full button in its top-right corner.
    const small = smallLabel(s, scale);
    const text = small ? b.dataset.short : b.dataset.full;
    if (b.textContent !== text) b.textContent = text;
    b.classList.toggle('compact', small);
    let at = { x: L.x + L.w - 4 - b.offsetWidth, y: L.y + 4 };
    if (small) {
      const w = b.offsetWidth || 28;
      const h = b.offsetHeight || 20;
      at = freeSpot([
        { x: L.x + L.w - w, y: L.y - h - 3 }, // above, at its right end
        { x: L.x + L.w + 3, y: L.y },         // right of it
        { x: L.x + L.w - w, y: L.y + L.h + 3 }, // below
      ], w, h, cssW, cssH, scale) ?? { x: L.x + L.w - w - 2, y: L.y + 2 };
    }
    b.style.transform = 'none';
    b.style.left = `${x0 + at.x}px`;
    b.style.top = `${y0 + at.y}px`;
    placed.push({ x: at.x, y: at.y, w: b.offsetWidth, h: b.offsetHeight });
  }
}

// Canvas buttons already placed this frame (view px), for the next to avoid.
let placed = [];
// A label's own area in view px.
const labelPx = (slot, scale) => ({ x: slot.label.x * scale, y: slot.label.y * scale, w: slot.label.w * scale, h: slot.label.h * scale });
// The first spot of a w × h button that covers no label and no button
// placed already, and stays near the canvas; null if none does.
function freeSpot(spots, w, h, cssW, cssH, scale) {
  const hits = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const labelsPx = last.slots.map((sl) => labelPx(sl, scale));
  return spots.find((p) => {
    const r = { x: p.x, y: p.y, w, h };
    if (p.x < -40 || p.y < -30 || p.x + w > cssW + 40 || p.y + h > cssH + 30) return false;
    return !labelsPx.some((l) => hits(r, l)) && !placed.some((q) => hits(r, q));
  }) ?? null;
}

// A label too small on screen for the canvas buttons to sit on it in full.
const smallLabel = (slot, scale) => slot.label.w * scale < 200 || slot.label.h * scale < 120;

// Small Auto toggles on the canvas: beside the end grip of a label on a
// roll (Auto length), and beside the selected text's corner handle (Auto
// size: the text fits its box).
function placeChips(scale, cssW, cssH, selBounds) {
  const canvas = $('canvas');
  const x0 = canvas.offsetLeft + viewOrigin.x;
  const y0 = canvas.offsetTop + viewOrigin.y;
  const len = $('chip-len-auto');
  len.hidden = !!medium().lengthDots;
  if (!len.hidden) {
    const auto = design.length.mode !== 'fixed';
    len.setAttribute('aria-pressed', String(auto));
    len.title = auto ? 'Auto length: as long as the content. Drag the label\'s end, or click, to set a length.'
      : 'Click for Auto length: as long as the content';
    // Just past the grip: below the right end, or right of the bottom end.
    len.style.left = `${x0 + (last.portrait ? cssW / 2 - 36 : cssW - 40)}px`;
    len.style.top = `${y0 + cssH + 8}px`;
    placed.push({ x: last.portrait ? cssW / 2 - 36 : cssW - 40, y: cssH + 8, w: len.offsetWidth, h: len.offsetHeight });
  }
  const chip = $('chip-text-auto');
  const item = selected();
  chip.hidden = !((item?.type === 'text' || AUTO_SIZED.includes(item?.type)) && selBounds && !editing);
  if (!chip.hidden) {
    chip.setAttribute('aria-pressed', String(!!item.fit));
    chip.title = item.type === 'text'
      ? (item.fit ? 'Auto size: the text is sized to fit its box. Click to keep it at this size instead.'
        : 'Click for Auto size: the text fills its box, growing or shrinking with it')
      : (item.fit ? 'Auto size: fills the label\'s safe area across, and follows it when the label or margins change. Click to keep this size.'
        : 'Click for Auto size: fill the label\'s safe area across, and follow it when the label or margins change');
    // On a small label: a compact "A", moved off the labels so the design
    // stays visible; otherwise beside the corner handle.
    const slot = last.slots.find((sl) => sl.lane === last.lanes[design.items.indexOf(item)]);
    const small = slot && smallLabel(slot, scale);
    const text = small ? 'A' : 'Auto size';
    if (chip.textContent !== text) chip.textContent = text;
    chip.ariaLabel = 'Auto size';
    chip.classList.toggle('compact', !!small);
    let at = { x: (selBounds.x + selBounds.w) * scale + 12, y: (selBounds.y + selBounds.h) * scale - 8 };
    if (small) {
      const L = labelPx(slot, scale);
      const w = chip.offsetWidth || 24;
      const h = chip.offsetHeight || 18;
      const sx = Math.min((selBounds.x + selBounds.w) * scale, L.x + L.w);
      const sy = Math.min((selBounds.y + selBounds.h) * scale, L.y + L.h);
      at = freeSpot([
        { x: L.x + L.w + 3, y: sy - h / 2 },  // right of the label, level with the handle
        { x: sx - w / 2, y: L.y + L.h + 3 },  // below it, under the handle
        { x: L.x - w - 3, y: sy - h / 2 },    // left of it
        { x: sx - w / 2, y: L.y - h - 3 },    // above it
      ], w, h, cssW, cssH, scale) ?? at;
    }
    chip.style.left = `${x0 + at.x}px`;
    chip.style.top = `${y0 + at.y}px`;
  }
}

// Landscape or portrait. Items keep their place relative
// to each label's safe area, scaled to the turned page; fitted boxes resize
// with it, so one that filled the safe area still does.
function setOrientation(value) {
  if (value === (portrait() ? 'portrait' : 'landscape')) return;
  if (!medium().lengthDots) {
    // A continuous roll has no fixed length to scale against: turn the
    // layout instead. Across the tape stays across (landscape y = portrait
    // x, both from the same edge) and along stays along.
    design.orientation = value;
    for (const it of design.items) {
      [it.x, it.y] = [it.y, it.x];
      if (it.type === 'text' && it.fit) [it.w, it.h] = [it.h, it.w];
      if (it.type === 'box') [it.w, it.h] = [it.h, it.w];
    }
    refresh({ setup: true, props: true });
    return;
  }
  const area = (lane) => {
    const page = pageSize();
    const mg = itemMargins(lane);
    return { x: mg.left, y: mg.top, w: page.w - mg.left - mg.right, h: page.h - mg.top - mg.bottom };
  };
  const lanes = [...Array(laneCount()).keys()];
  const before = lanes.map(area);
  design.orientation = value;
  const after = lanes.map(area);
  if (before[0].w > 0 && after[0].w > 0) {
    for (const it of design.items) {
      const lane = laneOf(it);
      const [a, z] = [before[lane], after[lane]];
      const sx = z.w / a.w;
      const sy = z.h / a.h;
      const b = last?.bounds[design.items.indexOf(it)];
      const w = b ? b.w / last.dpmm : 0;
      const h = b ? b.h / last.dpmm : 0;
      if (it.type === 'text' && it.fit) {
        it.x = round1(z.x + (it.x - a.x) * sx);
        it.y = round1(z.y + (it.y - a.y) * sy);
        it.w = round1(it.w * sx);
        it.h = round1(it.h * sy);
      } else {
        // Keep the item's centre at the same relative place.
        it.x = round1(z.x + (it.x + w / 2 - a.x) * sx - w / 2);
        it.y = round1(z.y + (it.y + h / 2 - a.y) * sy - h / 2);
      }
    }
  }
  refresh({ setup: true, props: true });
}

function setRowMode(value) {
  design.options.rowMode = value;
  delete design.options.fillRow;
  refresh({ setup: true, props: true });
}

// Switches a row to a design per label. Labels that have no items of their
// own yet start as a copy of label 1.
function unlinkLanes() {
  const count = laneCount();
  const first = design.items.filter((it) => !(it.lane > 0));
  for (let lane = 1; lane < count; lane++) {
    if (design.items.some((it) => it.lane === lane)) continue;
    design.items.push(...first.map((it) => ({ ...structuredClone(it), id: uid(), lane })));
  }
  setRowMode('separate');
}

// Rulers along the top (mm from the label's starting edge) and the side
// (mm from each label's top edge), with the selected item's extent marked.
function drawRulers(sel, feed) {
  const { geo, slots, dpmm } = last;
  const scale = zoom / dpmm;
  const css = getComputedStyle(document.documentElement);
  const ink = css.getPropertyValue('--muted').trim() || '#777';
  const accent = css.getPropertyValue('--accent').trim() || '#2463eb';
  const dpr = window.devicePixelRatio || 1;
  const setup = (id, w, h) => {
    const c = $(id);
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = '9px system-ui, sans-serif';
    ctx.fillStyle = ink;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1;
    return ctx;
  };
  const T = 18; // ruler thickness, px
  const step = zoom >= 4 ? 1 : 5; // mm between ticks
  const every = zoom >= 2.5 ? 10 : 20; // mm between numbers

  // Each label starts its own scale: along the top in portrait (labels side
  // by side), down the side in landscape (labels stacked).
  const scaleAt = (ctx, starts, extent, labelLen, horizontal) => {
    for (const s0 of starts) {
      const p0 = s0 * scale;
      for (let mm = 0; mm <= labelLen / dpmm + 0.001; mm += step) {
        const p = Math.round(p0 + mm * zoom) + 0.5;
        if (p > extent) break;
        const len = mm % every === 0 ? T : mm % 5 === 0 ? T * 0.55 : T * 0.3;
        ctx.beginPath();
        if (horizontal) {
          ctx.moveTo(p, T);
          ctx.lineTo(p, T - len);
        } else {
          ctx.moveTo(T, p);
          ctx.lineTo(T - len, p);
        }
        ctx.stroke();
        if (mm % every === 0 && (horizontal || mm > 0)) {
          if (horizontal) ctx.fillText(String(mm), p + 2, 9);
          else {
            ctx.save();
            ctx.translate(9, p - 2);
            ctx.rotate(-Math.PI / 2);
            ctx.fillText(String(mm), 0, 0);
            ctx.restore();
          }
        }
      }
      if (starts.length > 1) {
        ctx.fillStyle = accent;
        if (horizontal) ctx.fillRect(p0, 0, 1.5, T);
        else ctx.fillRect(0, p0, T, 1.5);
        ctx.fillStyle = ink;
      }
    }
  };
  const uniq = (v) => [...new Set(v)];
  const { display } = last;
  const labelW = slots[0].label.w;
  const labelH = slots[0].label.h;

  const canvasEl = $('canvas');
  const top = setup('ruler-top', parseFloat(canvasEl.style.width), T);
  top.translate(viewOrigin.x, 0);
  if (sel) {
    top.fillStyle = `${accent}33`;
    top.fillRect(sel.x * scale, 0, sel.w * scale, T);
    top.fillStyle = ink;
  }
  // A continuous roll's scale runs on past the label to the end of the view.
  scaleAt(top, uniq(slots.map((s) => s.ox)), display.width * scale, last.portrait ? labelW : display.width, true);

  const side = setup('ruler-left', T, parseFloat(canvasEl.style.height));
  side.translate(0, viewOrigin.y);
  if (sel) {
    side.fillStyle = `${accent}33`;
    side.fillRect(0, sel.y * scale, T, sel.h * scale);
    side.fillStyle = ink;
  }
  scaleAt(side, uniq(slots.map((s) => s.oy)), display.height * scale, last.portrait ? display.height : labelH, false);

  // Feed marks on the ruler along the feed (top in landscape, side in
  // portrait): an arrow at the end that comes out first, ✂ where it is cut,
  // » where a continuous label grows.
  if (!feed) return;
  const ctx = last.portrait ? side : top;
  const extent = (last.portrait ? display.height : display.width) * scale;
  const at = (p) => Math.min(extent, Math.max(0, p * scale));
  // A glyph on a light chip, inside the ruler against the end it marks;
  // `shift` px further in (to sit beside another mark on the same end).
  const mark = (p, text, shift = 0) => {
    const q = at(p);
    const atStart = q < extent / 2;
    ctx.save();
    ctx.font = 'bold 11px system-ui, sans-serif';
    const w = ctx.measureText(text).width + 4;
    const start = atStart ? q + 1 + shift : q - 1 - shift - w;
    if (last.portrait) {
      ctx.fillStyle = 'rgba(255, 255, 255, .9)';
      ctx.fillRect(1, start, T - 2, w);
      ctx.translate(T / 2 + 4, start + w - 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = accent;
      ctx.fillText(text, 0, 0);
    } else {
      ctx.fillStyle = 'rgba(255, 255, 255, .9)';
      ctx.fillRect(start, 1, w, T - 2);
      ctx.fillStyle = accent;
      ctx.fillText(text, start + 2, T - 5);
    }
    ctx.restore();
    return w;
  };
  // The arrow points the way the label moves: out past the end that leads.
  // Portrait glyphs are drawn turned a quarter anticlockwise, so ▶ shows as
  // pointing up and ◀ as pointing down.
  const leadsAtStart = at(feed.lead) < extent / 2;
  const arrow = leadsAtStart === !last.portrait ? '◀' : '▶';
  const leadW = mark(feed.lead, arrow);
  if (feed.cuts) mark(feed.trail, '✂');
  if (feed.grows) {
    const far = (last.portrait ? display.height : display.width);
    const sameEnd = Math.abs(at(far) - at(feed.lead)) < 2;
    const cutHere = feed.cuts && Math.abs(at(far) - at(feed.trail)) < 2;
    // Grows right (landscape) or down (portrait: « turned shows as pointing down).
    mark(far, last.portrait ? '«' : '»', sameEnd ? leadW + 2 : cutHere ? 18 : 0);
  }
}

let hatch = null;
function marginPattern(ctx) {
  if (!hatch) {
    hatch = document.createElement('canvas');
    hatch.width = hatch.height = 8;
    const h = hatch.getContext('2d');
    h.fillStyle = 'rgba(150, 150, 150, .18)';
    h.fillRect(0, 0, 8, 8);
    h.strokeStyle = 'rgba(120, 120, 120, .45)';
    h.beginPath();
    h.moveTo(0, 8);
    h.lineTo(8, 0);
    h.stroke();
  }
  return ctx.createPattern(hatch, 'repeat');
}

// Corner handle of a selected item, in screen px relative to the canvas.
function handleRect(b, scale) {
  const size = 8;
  return { x: (b.x + b.w) * scale + 2 - size / 2, y: (b.y + b.h) * scale + 2 - size / 2, size };
}

// ---------- setup panel ----------

// The Printer settings heading's one line: the options that are set, so
// they show without opening it.
function printerSummary(m) {
  return m.options.map((o) => {
    const v = option(o.id);
    const name = o.label.split(/[:(]/)[0].trim();
    if (o.type === 'checkbox') return v ? name : null;
    const choice = o.choices.find((c) => (Array.isArray(c) ? c[0] : c) === v);
    const text = Array.isArray(choice) ? choice[1].split(' (')[0] : v;
    return `${name}: ${text}`;
  }).filter(Boolean).join(' · ');
}

// Favourite printers and labels, starred beside their menus and listed at
// the top of them. Kept in this browser; label ids are shared by a printer
// family, so a favourite label shows for every printer that has it.
const FAVS_KEY = 'web-label-editor:favorites';
let favs = { printers: [], media: [] };
try {
  const saved = JSON.parse(localStorage.getItem(FAVS_KEY));
  favs = { printers: saved?.printers ?? [], media: saved?.media ?? [] };
} catch { /* none saved */ }
function toggleFav(kind, id) {
  const list = favs[kind];
  favs[kind] = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  try { localStorage.setItem(FAVS_KEY, JSON.stringify(favs)); } catch { /* not saved */ }
  buildSetup();
}

// The star beside a menu: filled when the current choice is a favourite.
function starButton(b, kind, id, what, disabled) {
  const on = favs[kind].includes(id);
  if (!b.firstChild) b.append(svgIcon(UI_ICONS.star));
  b.disabled = disabled;
  b.setAttribute('aria-pressed', String(on));
  b.title = disabled ? (what === 'label' ? 'Rolls are kept under My rolls; custom sizes can\'t be favourites' : 'Set by the print server this page is on')
    : on ? `A favourite ${what}: click to remove it from the top of the list` : `Make this a favourite ${what}, listed at the top`;
  b.setAttribute('aria-label', b.title);
  b.onclick = () => toggleFav(kind, id);
}

function buildSetup() {
  const m = model();
  const printerSel = $('printer');
  const brands = new Map();
  const favPrinters = favs.printers.filter((id) => MODELS[id]);
  if (favPrinters.length) {
    const g = document.createElement('optgroup');
    g.label = '★ Favourites';
    g.append(...favPrinters.map((id) => new Option(MODELS[id].status === 'tested' ? MODELS[id].name : `${MODELS[id].name} (experimental)`, id)));
    brands.set('★', g);
  }
  for (const [id, mm] of Object.entries(MODELS)) {
    if (!brands.has(mm.brand)) {
      const g = document.createElement('optgroup');
      g.label = mm.brand;
      brands.set(mm.brand, g);
    }
    const label = mm.status === 'tested' ? mm.name : `${mm.name} (experimental)`;
    brands.get(mm.brand).append(new Option(label, id));
  }
  printerSel.replaceChildren(...brands.values());
  printerSel.value = design.printer;
  starButton($('fav-printer'), 'printers', design.printer, 'printer', !!transport?.server);

  const mediumSel = $('medium');
  const roll = currentRoll();
  const types = document.createElement('optgroup');
  types.label = 'Label types';
  const usable = m.media.filter((md) => md.id !== 'custom' || m.custom);
  const favMedia = favs.media.map((id) => usable.find((md) => md.id === id)).filter(Boolean);
  if (favMedia.length) {
    const g = document.createElement('optgroup');
    g.label = '★ Favourites';
    g.append(...favMedia.map((md) => new Option(md.name, md.id)));
    mediumSel.replaceChildren(g);
  } else {
    mediumSel.replaceChildren();
  }
  types.append(...usable.map((md) => new Option(md.name, md.id)));
  const custom = !m.custom && m.media.find((md) => md.id === 'custom');
  if (custom) types.append(new Option('Custom size… (any size, round too)', 'custom', false, !roll && medium().id === 'custom'));
  mediumSel.append(types);
  const mine = rolls.filter((r) => r.printer === design.printer && m.media.some((md) => md.id === r.medium));
  if (mine.length) {
    const group = document.createElement('optgroup');
    group.label = 'My rolls';
    group.append(...mine.map((r) => new Option(`${r.name} (${r.id})`, `roll:${r.id}`)));
    mediumSel.append(group);
  }
  mediumSel.value = roll ? `roll:${roll.id}` : medium().id;
  // A roll is already kept under My rolls, and a custom size isn't a label type.
  starButton($('fav-medium'), 'media', medium().id, 'label', !!roll || medium().id === 'custom');

  buildGeneric();
  buildCustomMedia();
  $('request-label').hidden = !!m.custom || medium().id === 'custom';

  // Unset, a box shows its default (greyed) instead of a value.
  const defaults = userMarginsMm({}, medium());
  for (const [id, key] of marginBoxes()) {
    const set = design.margins?.[key];
    if (document.activeElement !== $(id)) $(id).value = set ?? '';
    $(id).placeholder = String(key === 'endsMm' ? defaults.ends : defaults.sides);
    $(id).title = set == null ? 'The default: type a number to set your own (0 for none)' : 'Clear the box for the default';
  }
  $('invert').checked = !!design.invert;
  const reported = tapeReported();
  const fixed = reported ? null : rollColors();
  for (const [id, list, key, rollKey, def] of [['label-color', LABEL_COLORS, 'label', 'labelColor', 'white'], ['ink-color', INK_COLORS, 'ink', 'inkColor', 'black']]) {
    const sel = $(id);
    if (!sel.options.length) sel.append(...Object.entries(list).map(([v, [name]]) => new Option(name, v)));
    sel.value = fixed?.[rollKey] ?? design.colors?.[key] ?? def;
    sel.disabled = !!(reported || fixed);
  }
  $('color-note').textContent = reported
    ? `Colours of the loaded tape: ${loaded.textColor.name.toLowerCase()} on ${loaded.tapeColor.name.toLowerCase()}.`
    : fixed ? 'Set by this roll, which comes in these colours (preview only).'
      : 'Colours are for the preview only: the printer prints the ink the label or tape has.';

  // The heading's summary follows each change (the panel is not rebuilt).
  const showSummary = () => { $('printer-summary').textContent = printerSummary(m); };
  const opts = $('model-options');
  opts.replaceChildren(...m.options.map((o) => {
    const label = document.createElement('label');
    if (o.type === 'checkbox') {
      label.className = 'inline';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = !!option(o.id);
      input.onchange = () => { design.options[o.id] = input.checked; showSummary(); saveDesign(); };
      label.append(input, ` ${o.label}`);
    } else {
      label.textContent = o.label;
      const sel = document.createElement('select');
      o.choices.forEach((c) => {
        const [v, t] = Array.isArray(c) ? c : [c, c];
        sel.add(new Option(t, v, false, v === option(o.id)));
      });
      sel.onchange = () => { design.options[o.id] = sel.value; showSummary(); refresh({ props: true }); };
      label.append(sel);
    }
    return label;
  }));
  $('model-note').textContent = m.note ?? '';
  $('printer-summary').textContent = printerSummary(m);
  const lanes = medium().lanes;
  $('lanes-box').hidden = !lanes;
  if (lanes) {
    const n = lanes.count;
    const sel = $('row-mode');
    sel.replaceChildren(
      new Option(`Same design on all ${n}`, 'same'),
      new Option(`A different design on each`, 'separate'),
      new Option('Same design, one label at a time', 'each'),
    );
    sel.value = mode();
    $('lanes-note').textContent = {
      same: `${n} labels per row: the design prints on each of them. Copies counts rows. 🔓 Edit separately on the dimmed copy gives it its own design.`,
      separate: `${n} labels per row, each with its own design: click a label to add items to it, or drag items between them. Copies counts rows. 🔗 Same as label 1 on a label links it back.`,
      each: `${n} labels per row: Copies counts labels, filling each row from the top.`,
    }[mode()];
  }
  const orient = portrait() ? 'portrait' : 'landscape';
  for (const b of document.querySelectorAll('[data-orient]')) b.setAttribute('aria-pressed', String(b.dataset.orient === orient));
  updateReportLinks();
  const linked = design.labelId ? labels.get(design.labelId) : null;
  if (design.labelId && !linked) delete design.labelId;
  $('lib-current').hidden = !linked;
  $('lib-current').textContent = linked ? `“${linked.name}”` : '';
  $('lib-current').title = linked ? 'Editing this label from My labels; Save updates it' : '';
  $('btn-save').title = linked ? `Save "${linked.name}" in My labels (Ctrl+S)` : 'Save this label to My labels (Ctrl+S)';
  buildAdjust();

  const btns = $('connect-buttons');
  const onServer = !!transport?.server;
  btns.hidden = onServer;
  $('printer').disabled = onServer && !!MODELS[transport.info.model];
  $('printer').title = $('printer').disabled ? 'Set by the print server this page is on' : '';
  const connectLabels = { usb: 'Connect USB', serial: 'Connect Bluetooth / serial' };
  btns.replaceChildren(...m.transports.map((t) => {
    const b = document.createElement('button');
    b.textContent = transport ? 'Disconnect' : connectLabels[t];
    if (!transport) b.prepend(svgIcon(UI_ICONS[t === 'usb' ? 'usb' : 'bluetooth']));
    b.disabled = !transport && !support[t];
    b.title = support[t] ? '' : 'Not supported in this browser';
    b.onclick = () => (transport ? disconnect() : connect(t));
    return b;
  }).slice(0, transport ? 1 : undefined));
  $('btn-detect').hidden = !(m.queryStatus && transport);
  // Print stays clickable: without a printer it connects first. Only a
  // browser that can't reach printers at all disables it.
  const canPrint = m.transports.some((t) => support[t]);
  $('btn-print').disabled = !transport && !canPrint;
  $('browser-note').hidden = support.usb || support.serial || onServer;
  $('btn-print').title = transport ? '' : canPrint ? 'Print (asks which printer to use first)'
    : 'This browser can\'t reach printers: open the page in Chromium, Chrome or Edge to print';
}

function buildAdjust() {
  const box = $('adjust');
  const a = adjust();
  const input = (label, key) => {
    const l = document.createElement('label');
    l.textContent = label;
    const i = document.createElement('input');
    i.type = 'number';
    i.step = '0.1';
    i.value = a[key];
    i.oninput = () => { setAdjust(key, parseFloat(i.value) || 0); updateAdjustState(); refresh(); };
    l.append(i);
    return l;
  };
  const grid = document.createElement('div');
  grid.className = 'grid2';
  grid.append(input('Feed X (mm)', 'feedMm'), input('Across Y (mm)', 'acrossMm'));
  const note = document.createElement('p');
  note.className = 'note';
  const roll = currentRoll();
  note.textContent = roll
    ? `For your roll "${roll.name}" (${roll.id}), a ${medium().name}. Saved in this browser.`
    : `Default for ${medium().name} on this printer, saved in this browser. Third-party rolls can be saved as their own roll below. Use the test prints to measure it.`;

  const tests = document.createElement('div');
  tests.className = 'tests';
  const summary = document.createElement('h3');
  summary.textContent = 'Test prints (hardware check)';
  const row = document.createElement('div');
  row.className = 'row';
  for (const [pattern, label] of [['grid', 'Grid'], ['black', 'Full black']]) {
    const b = document.createElement('button');
    b.textContent = label;
    b.disabled = !transport;
    b.title = transport ? '' : 'Connect the printer first';
    b.onclick = () => printTestPattern(pattern);
    row.append(b);
  }
  const how = document.createElement('p');
  how.className = 'note';
  how.textContent = 'Grid: X (along the feed) is numbered from the end that comes out first, Y (across) from the top edge. '
    + 'Each numbered line should be that many mm from its edge. Measure one: if X line n is at n + d mm, set Feed X to −d; '
    + 'at n − d mm, set +d. Do the same with a Y line for Across Y. '
    + 'Lines in the hatched border may be missing; that is expected. Full black shows everything the printer can reach.';
  const needs = document.createElement('p');
  needs.className = 'note';
  needs.textContent = 'Connect the printer to print a test.';
  needs.hidden = !!transport;
  tests.append(summary, row, needs, how);
  box.replaceChildren(grid, note, rollPanel(roll), tests);
  updateAdjustState();
}

// The collapsed "Test prints & position" heading still says when an adjustment is active.
function updateAdjustState() {
  const a = adjust();
  const roll = currentRoll();
  const fmt = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;
  const parts = [];
  if (a.feedMm) parts.push(`Feed ${fmt(a.feedMm)}`);
  if (a.acrossMm) parts.push(`Across ${fmt(a.acrossMm)}`);
  if (roll) parts.push(`roll ${roll.id}`);
  $('adjust-state').textContent = parts.length ? `· ${parts.join(' · ')}` : '';
}

// Chooses a catalogue label type, or one of "My rolls" ("roll:ID").
// The label or tape a printer starts on: the most common one it takes.
const COMMON_MEDIA = ['30252', 'tze-12', 'ql-62', 'casio-xr-9'];
function defaultMedium(m) {
  return (m.media.find((x) => COMMON_MEDIA.includes(x.id)) ?? m.media[0]).id;
}

// Runs a change of label or tape; if the design then no longer fits the
// safe area, it is moved in and shrunk evenly until it does, so text that
// fitted the old label isn't cut off on the new one. A design that still
// fits is left alone (undo brings back the old size).
function keepFitting(change) {
  const before = last && design.items.map((it, i) => {
    const b = last.bounds[i];
    const slot = b && last.slots.find((sl) => sl.lane === last.lanes[i]);
    return b && slot ? { x: (b.x - slot.ox) / last.dpmm, y: (b.y - slot.oy) / last.dpmm, w: b.w / last.dpmm, h: b.h / last.dpmm } : null;
  });
  change();
  const boxes = (before ?? []).filter(Boolean);
  if (!boxes.length) return;
  const c = {
    x: Math.min(...boxes.map((b) => b.x)), y: Math.min(...boxes.map((b) => b.y)),
    r: Math.max(...boxes.map((b) => b.x + b.w)), b: Math.max(...boxes.map((b) => b.y + b.h)),
  };
  const mg = boxMargins();
  const page = pageSize();
  const room = {
    x: mg.left, y: mg.top,
    r: page.wFixed ? page.w - mg.right : Infinity, b: page.hFixed ? page.h - mg.bottom : Infinity,
  };
  if (c.x >= room.x && c.y >= room.y && c.r <= room.r && c.b <= room.b) return;
  // A little under the exact fit, so rounding to 0.1 mm stays inside.
  const f = Math.min(1, (room.r - room.x - 0.2) / (c.r - c.x), (room.b - room.y - 0.2) / (c.b - c.y));
  // Where the content's corner goes: kept if it can be, else just inside.
  const place = (lo, hi, at, size) => round1(Math.max(lo + 0.1, Math.min(at, hi - size - 0.1)));
  const nx = place(room.x, room.r, c.x, (c.r - c.x) * f);
  const ny = place(room.y, room.b, c.y, (c.b - c.y) * f);
  const sc = (v) => (v == null ? v : round1(v * f));
  for (const it of design.items) {
    it.x = round1(nx + (it.x - c.x) * f);
    it.y = round1(ny + (it.y - c.y) * f);
    if (f === 1) continue;
    if (it.type === 'text') { it.size = Math.max(1, sc(it.size)); it.w = sc(it.w); it.h = sc(it.h); }
    if (it.type === 'box') { it.w = sc(it.w); it.h = sc(it.h); }
    if (it.type === 'image') it.w = sc(it.w);
    if (it.type === 'qr') it.size = sc(it.size);
    if (it.type === 'barcode') {
      it.module = Math.max(0.1, Math.round(it.module * f * 100) / 100);
      it.height = sc(it.height);
      it.textSize = sc(it.textSize);
    }
  }
  if (f < 1) showBanner(`The design was shrunk to ${Math.round(f * 100)}% to fit this label. Undo (Ctrl+Z) brings it back.`);
}

function selectMedium(value) {
  if (value.startsWith('roll:')) {
    const roll = rolls.find((r) => r.id === value.slice(5));
    if (!roll) return;
    design.medium = roll.medium;
    design.roll = roll.id;
  } else {
    design.medium = value;
    delete design.roll;
  }
}

function rollPanel(roll) {
  const wrap = document.createElement('div');
  const btn = (text, fn) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.onclick = fn;
    return b;
  };
  const row = document.createElement('div');
  row.className = 'row';
  if (roll) {
    const code = rollCode(roll);
    const p = document.createElement('p');
    p.className = 'roll-code';
    p.innerHTML = 'Write on the roll: <strong></strong><br>Calibration code: <code></code>';
    p.querySelector('strong').textContent = roll.id;
    p.querySelector('code').textContent = code;
    const copy = btn('Copy code', async () => {
      try {
        await navigator.clipboard.writeText(code);
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Select the code to copy';
      }
    });
    row.append(
      copy,
      btn('Rename…', () => {
        const name = prompt('Name for this roll', roll.name);
        if (name?.trim()) { roll.name = name.trim(); saveRolls(); refresh({ setup: true }); }
      }),
      btn('Forget roll', () => {
        if (!confirm(`Forget roll "${roll.name}" (${roll.id})? Its calibration will be lost unless you kept the code.`)) return;
        rolls = rolls.filter((r) => r !== roll);
        saveRolls();
        delete design.roll;
        refresh({ setup: true });
      }),
    );
    wrap.append(p);
  } else {
    row.append(btn('Save as roll…', () => {
      const name = prompt(`Name this roll of ${medium().name} (e.g. brand or batch)`, `${medium().name.split(' ')[0]} roll`);
      if (!name?.trim()) return;
      const a = adjust();
      const created = {
        id: newRollId(rolls.map((r) => r.id)), name: name.trim(), printer: design.printer, medium: medium().id,
        feedMm: a.feedMm, acrossMm: a.acrossMm,
      };
      rolls.push(created);
      saveRolls();
      design.roll = created.id;
      refresh({ setup: true });
    }));
  }
  row.append(btn('Add roll from code…', addRollFromCode));
  wrap.append(row);
  return wrap;
}

function addRollFromCode() {
  const code = prompt('Calibration code from the roll (e.g. K7QX/30252/F5.0/A0.0)');
  if (!code?.trim()) return;
  const all = Object.entries(MODELS).flatMap(([printer, m]) => m.media.map((md) => ({ printer, id: md.id })));
  try {
    const parsed = parseRollCode(code, all.map((x) => x.id));
    const printer = all.find((x) => x.id === parsed.medium).printer;
    let roll = rolls.find((r) => r.id === parsed.id);
    if (roll && !confirm(`Roll ${parsed.id} ("${roll.name}") is already saved. Replace its calibration with this code?`)) return;
    if (roll) {
      Object.assign(roll, { printer, medium: parsed.medium, feedMm: parsed.feedMm, acrossMm: parsed.acrossMm });
    } else {
      const name = prompt('Name for this roll', `Roll ${parsed.id}`) || `Roll ${parsed.id}`;
      roll = { ...parsed, printer, name: name.trim() };
      rolls.push(roll);
    }
    saveRolls();
    if (design.printer !== printer) {
      design.printer = printer;
      disconnect();
    }
    keepFitting(() => { design.medium = roll.medium; design.roll = roll.id; });
    showBanner(`Roll ${roll.id} ready: ${roll.name}.`);
    refresh({ setup: true });
  } catch (err) {
    showBanner(`Could not read that code: ${err.message}`);
  }
}

// Pre-filled GitHub issue links for this printer and label.
function reportUrl() {
  const m = model();
  if (m.custom) {
    const c = m.config;
    return printerReportUrl({
      printer: `${c.name || '(make and model)'} via ${m.preset ? 'its entry' : 'Other printer'}, ${LANGUAGE_NAMES[c.language]}`,
      label: medium().name,
      connection: transport?.label,
      settings: `Settings (Load settings… reads this back):\n${JSON.stringify(c, null, 2)}\n\n`
        + `Record for catalog/printers.rec:\n${printerRecord(c, adjust())}`,
    });
  }
  return printerReportUrl({ printer: m.name, label: medium().name, connection: transport?.label });
}

// A report block: the text to copy or save, and a button that opens the
// GitHub issue with it filled in. text() is called when it is shown.
function reportBlock({ title = 'Generate report', note, text, fileName, url, urlLabel }) {
  const report = document.createElement('details');
  report.className = 'generic-report';
  const summary = document.createElement('summary');
  summary.textContent = title;
  const area = document.createElement('textarea');
  area.readOnly = true;
  area.rows = 10;
  area.spellcheck = false;
  area.ariaLabel = title;
  const fill = () => { area.value = text(); };
  report.ontoggle = () => { if (report.open) fill(); };
  const btn = (label, onClick) => Object.assign(document.createElement('button'), { type: 'button', textContent: label, onclick: onClick });
  const row = document.createElement('div');
  row.className = 'row';
  row.append(
    btn('Copy', async () => {
      fill();
      try { await navigator.clipboard.writeText(area.value); showBanner('Copied.'); } catch { area.select(); }
    }),
    btn('Save as file…', () => { fill(); download(new Blob([`${area.value}\n`], { type: 'text/plain' }), fileName()); }),
    Object.assign(document.createElement('a'), { href: url(), target: '_blank', rel: 'noopener', className: 'button primary', textContent: urlLabel }),
  );
  const help = document.createElement('p');
  help.className = 'note';
  help.textContent = note;
  report.append(summary, help, area, row);
  return report;
}

// "Custom size…": the form for the size, and a label request with the
// record ready for catalog/media.rec.
function buildCustomMedia() {
  const box = $('custom-media-box');
  const m = model();
  const show = !m.custom && medium().id === 'custom' && !currentRoll();
  box.hidden = !show;
  if (!show) { box.replaceChildren(); return; }
  const c = customMediaFor(design.printer);
  const set = (key, value) => {
    const all = customMediaSettings();
    all[design.printer] = { ...all[design.printer], [key]: value };
    try { localStorage.setItem(CUSTOM_MEDIA_KEY, JSON.stringify(all)); } catch { /* storage unavailable */ }
    keepFitting(() => applyCustomMedium(design.printer));
    undo.checkpoint();
    refresh({ setup: true });
  };
  const input = (key, attrs) => {
    const i = Object.assign(document.createElement('input'), { ...attrs, value: String(c[key] ?? '') });
    i.onchange = () => set(key, attrs.type === 'number' ? Number(i.value) || 0 : i.value);
    return i;
  };
  const select = (key, choices) => {
    const s = document.createElement('select');
    for (const [v, t] of choices) s.add(new Option(t, v, false, v === c[key]));
    s.onchange = () => set(key, s.value);
    return s;
  };
  const field = (label, el, title) => {
    const l = document.createElement('label');
    l.append(label, el);
    if (title) l.title = title;
    return l;
  };
  const h = document.createElement('h3');
  h.textContent = 'Custom size';
  const intro = document.createElement('p');
  intro.className = 'note';
  intro.textContent = 'For labels not in the list, such as third-party ones and round stickers: enter the size from '
    + 'the packaging or measure one, print the Grid test, then request it so it joins the list for everyone.'
    + (m.family === 'brother-ql' ? ' Experimental on the QL: it is sent the size, so enter the roll\'s own; where it '
      + 'can print is an estimate to fine-tune with the Grid test (Test prints & position).' : '');
  const dieCut = c.kind === 'diecut';
  box.replaceChildren(h, intro,
    field('Name or part number (optional)', input('name', { type: 'text', placeholder: 'e.g. 30334, or the brand' })),
    field('Kind', select('kind', [['diecut', 'Die-cut labels'], ['continuous', 'Continuous roll']])),
    field(dieCut ? 'Width across the roll (mm)' : 'Roll width (mm)', input('widthMm', { type: 'number', step: 0.5, min: 5 })),
    ...(dieCut ? [
      field('Length along the roll (mm)', input('lengthMm', { type: 'number', step: 0.5, min: 5 })),
      field('Shape', select('shape', [['rect', 'Rectangle'], ['round', 'Round (circle or oval)']])),
      ...(c.shape === 'round' ? [] : [field('Corner radius (mm)', input('cornerMm', { type: 'number', step: 0.5, min: 0 }))]),
    ] : []),
    ...(m.family === 'brother-ql' ? [] : [field('Safe margin (mm)', input('marginMm', { type: 'number', step: 0.5, min: 0 }), 'Kept clear inside the edges.')]),
    reportBlock({
      title: 'Generate report',
      note: 'The size as a record for the label list, to copy or save; the GitHub button opens a label request with '
        + 'it filled in. Say whether the Grid test lined up.',
      text: () => customRecord(m.family, c),
      fileName: () => `label-${customRecord(m.family, c).match(/^Id: (.*)$/m)[1]}.rec`,
      url: () => labelRequestUrl({ printer: m.name, label: medium().customName, record: customRecord(m.family, c) }),
      urlLabel: 'Request this size on GitHub',
    }));
}

// The settings form for "Other printer": what the printer speaks and how
// big its head and labels are. Kept in this browser and sent with a report.
function buildGeneric() {
  const box = $('generic-box');
  const m = model();
  box.hidden = !m.custom;
  if (!m.custom) { box.replaceChildren(); return; }
  const c = m.config;
  const set = (key, value) => {
    const cfg = { ...m.config, [key]: value };
    try { localStorage.setItem(genericKey(design.printer), JSON.stringify(cfg)); } catch { /* storage unavailable */ }
    m.configure(cfg);
    design.medium = m.media[0].id;
    undo.checkpoint();
    refresh({ setup: true });
  };
  const field = (label, key, input, note) => {
    const l = document.createElement('label');
    l.append(label, input);
    if (note) l.title = note;
    input.onchange = () => set(key, input.type === 'checkbox' ? input.checked
      : input.type === 'number' ? (input.value === '' ? '' : Number(input.value)) : input.value);
    return l;
  };
  const number = (key, step, min) => Object.assign(document.createElement('input'), { type: 'number', step, min, value: String(c[key] ?? '') });
  const select = (key, choices) => {
    const s = document.createElement('select');
    for (const [v, t] of choices) s.add(new Option(t, v, false, String(v) === String(c[key])));
    return s;
  };
  const name = Object.assign(document.createElement('input'), { type: 'text', value: c.name, placeholder: 'e.g. Zebra GK420d, Rollo X1040' });
  const rotate = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!c.rotate });
  const rotateLabel = document.createElement('label');
  rotateLabel.className = 'inline';
  rotateLabel.append(rotate, ' Printed upside down? Turn it round');
  rotate.onchange = () => set('rotate', rotate.checked);
  const preset = m.preset;
  const h = document.createElement('h3');
  h.textContent = preset ? `${preset.name}: your labels` : 'Your printer (experimental)';
  const intro = document.createElement('p');
  intro.className = 'note';
  intro.textContent = preset
    ? `${LANGUAGE_NAMES[c.language]}, ${c.dpi} dpi, ${c.headMm} mm head${c.rotate ? ', turned round' : ''}, from its printer `
      + 'report. Set the labels you use; if prints are off, adjust and report it.'
    : 'Not listed? If it speaks one of these languages, describe it here, print the Grid test, and report the '
      + 'settings that worked so it can get its own entry. Its manual or spec sheet gives the language and '
      + 'resolution (203 dpi is the usual for 4 × 6 shipping printers).';
  // The settings as a file to keep or share, and back.
  const report = document.createElement('details');
  report.className = 'generic-report';
  const summary = document.createElement('summary');
  summary.textContent = 'Generate report';
  const text = document.createElement('textarea');
  text.readOnly = true;
  text.rows = 12;
  text.spellcheck = false;
  text.ariaLabel = 'Printer settings report';
  const fill = () => { text.value = JSON.stringify(genericReport(), null, 2); };
  report.ontoggle = () => { if (report.open) fill(); };
  const btn = (label, onClick) => Object.assign(document.createElement('button'), { type: 'button', textContent: label, onclick: onClick });
  const fileName = () => `printer-settings-${(c.name || 'other-printer').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.json`;
  const row = document.createElement('div');
  row.className = 'row';
  row.append(
    btn('Copy', async () => {
      fill();
      try { await navigator.clipboard.writeText(text.value); showBanner('Printer settings copied.'); } catch { text.select(); }
    }),
    btn('Save as file…', () => { fill(); download(new Blob([`${text.value}\n`], { type: 'application/json' }), fileName()); }),
    Object.assign(document.createElement('a'), {
      href: reportUrl(), target: '_blank', rel: 'noopener', className: 'button primary', textContent: 'Open a GitHub issue with these',
    }),
  );
  const help = document.createElement('p');
  help.className = 'note';
  help.textContent = 'Your settings, position adjustment and system, to keep or share; the GitHub issue gets them '
    + 'filled in, with a record ready for the printer list. Load settings… reads a saved file back, here or on '
    + 'another computer.';
  report.append(summary, help, text, row);
  const load = btn('Load settings…', () => $('generic-file').click());

  const printerFields = preset ? [] : [
    field('Make and model', 'name', name),
    field('Printer language', 'language', select('language', Object.entries(LANGUAGES))),
    field('Resolution', 'dpi', select('dpi', [[152, '152 dpi'], [180, '180 dpi'], [200, '200 dpi'], [203, '203 dpi'], [300, '300 dpi'], [600, '600 dpi']])),
    field('Print head width (mm)', 'headMm', number('headMm', 0.5, 8), 'The widest the printer can print: 104 mm on 4-inch printers, 48 mm on 58 mm receipt-style printers.'),
  ];
  box.replaceChildren(h, intro,
    ...printerFields,
    field('Kind', 'kind', select('kind', [['diecut', 'Die-cut labels'], ['continuous', 'Continuous roll']])),
    field(c.kind === 'continuous' ? 'Roll width (mm)' : 'Label width (mm)', 'widthMm', number('widthMm', 0.5, 5)),
    ...(c.kind !== 'continuous' ? [
      field('Label length (mm)', 'lengthMm', number('lengthMm', 0.5, 1)),
      field('Shape', 'shape', select('shape', [['rect', 'Rectangle'], ['round', 'Round (circle or oval)']])),
      ...(c.shape === 'round' ? [] : [field('Corner radius (mm)', 'cornerMm', number('cornerMm', 0.5, 0))]),
      ...(c.language === 'tspl' ? [field('Gap between labels (mm)', 'gapMm', number('gapMm', 0.5, 0))] : []),
    ] : []),
    field('Margin (mm)', 'marginMm', number('marginMm', 0.5, 0), 'The safe area inset from each edge.'),
    field(c.language === 'zpl' ? 'Darkness (0–30, blank: the printer\'s own)' : c.language === 'tspl' ? 'Darkness (0–15, blank: the printer\'s own)' : 'Darkness (not used)', 'darkness', number('darkness', 1, 0)),
    ...(preset ? [] : [rotateLabel]),
    report,
    ...(preset ? [] : [load]));
}

// What "Generate report" shows and saves: everything needed to set this
// printer up again, or to give it its own entry.
function genericReport() {
  const m = MODELS.generic;
  return {
    app: 'web-label-editor',
    kind: 'printer-settings',
    version: 1,
    printer: m.config,
    adjust: adjust(),
    record: printerRecord(m.config, adjust()),
    label: medium().name,
    connection: transport?.label ?? null,
    system: systemInfo(),
    date: new Date().toISOString().slice(0, 10),
  };
}

// Reads a settings file: a report from Generate report, or bare settings.
function loadGenericFile(file) {
  file.text().then((t) => {
    const data = JSON.parse(t);
    const cfg = data.kind === 'printer-settings' ? data.printer : data;
    if (!cfg || typeof cfg !== 'object' || !cfg.language) throw new Error('no printer settings in it');
    try { localStorage.setItem(GENERIC_KEY, JSON.stringify(cfg)); } catch { /* storage unavailable */ }
    design.printer = 'generic';
    MODELS.generic.configure(cfg);
    design.medium = MODELS.generic.media[0].id;
    if (data.adjust) {
      setAdjust('feedMm', Number(data.adjust.feedMm) || 0);
      setAdjust('acrossMm', Number(data.adjust.acrossMm) || 0);
    }
    undo.checkpoint();
    refresh({ setup: true, props: true });
    showBanner(`Loaded the settings for ${cfg.name || 'your printer'} from ${file.name}.`);
  }).catch((err) => showBanner(`Could not read ${file.name}: ${err.message}`));
}
function updateReportLinks() {
  const r = $('report-printer');
  r.href = reportUrl();
  r.textContent = model().status === 'tested'
    ? 'Something not right with this printer? Report it'
    : 'Experimental printer: tried it? Report how it went';
  $('request-label').href = labelRequestUrl({ printer: model().name });
  $('request-label').textContent = CUSTOM_MEDIA[model().family]
    ? 'Missing a label size? Try Custom size (end of the list), or request it'
    : 'Missing a label size? Request it';
}

function setStatus(text, ok = false) {
  const pill = $('conn-status');
  pill.textContent = text;
  pill.classList.toggle('ok', ok);
}

// Shows a message, optionally with one action button (e.g. "How to fix…").
function showBanner(text, action) {
  const b = $('banner');
  b.textContent = text;
  if (text && action) {
    const btn = document.createElement('button');
    btn.textContent = action.label;
    btn.onclick = action.onClick;
    b.append(' ', btn);
  }
  b.hidden = !text;
}

function showUsbProblem(err) {
  showBanner(err.message, { label: 'How to fix…', onClick: () => showUsbHelp(err.usbProblem) });
}

function showUsbHelp(problem = {}) {
  openHelp($('help-dialog'), { ...problem, onRetry: problem.stage ? () => connect('usb') : null });
}

// ---------- printer connection ----------

async function connect(kind) {
  try {
    transport = kind === 'usb'
      ? await UsbTransport.request(model().usbFilters)
      : await SerialTransport.request();
    setStatus(`Connected: ${transport.label}`, true);
    showBanner('');
    refresh({ setup: true });
    if (model().queryStatus) await detect();
    rememberPrinter(kind);
  } catch (err) {
    transport = null;
    loaded = null;
    if (err.usbProblem) {
      showUsbProblem(err);
    } else if (err.name !== 'NotFoundError') {
      showBanner(err.message);
    }
    refresh({ setup: true });
  }
}

// When a print server hosts this page (printer.json beside it), its printer
// is the one to use: chosen, connected, and fixed while the page is there.
let printServer;
async function findPrintServer() {
  if (printServer === undefined) printServer = await HttpTransport.discover();
  if (!printServer) return false;
  const { model: id, medium: mediumId } = printServer.info;
  if (MODELS[id] && design.printer !== id) {
    design.printer = id;
    delete design.roll;
    keepFitting(() => { design.medium = defaultMedium(model()); });
  }
  if (mediumId && model().media.some((m) => m.id === mediumId) && design.medium !== mediumId) {
    keepFitting(() => selectMedium(mediumId));
  }
  if (!MODELS[id]) showBanner(`The print server names a printer this editor doesn't know ("${id}"). Pick it in the Printer panel.`);
  transport = printServer;
  setStatus(`Connected: ${transport.label}`, true);
  refresh({ setup: true });
  return true;
}

// Reconnects quietly to a printer this site may already use (after a
// reload, a plug-in, or picking its model), so you don't have to click
// Connect again.
let reconnecting = false;
async function autoConnect() {
  if (transport || reconnecting) return;
  // A print server works in any browser, so it is looked for first.
  if (await findPrintServer()) return;
  // The last printer was on a serial or Bluetooth port: back to that one.
  const last = lastPrinter();
  const viaSerial = last?.kind === 'serial' && last.printer === design.printer && navigator.serial;
  if (!viaSerial && (!support.usb || !model().usbFilters)) return;
  reconnecting = true;
  try {
    const t = viaSerial ? await SerialTransport.reconnect() : await UsbTransport.reconnect(model().usbFilters);
    if (!t || transport) return;
    transport = t;
    setStatus(`Connected: ${transport.label}`, true);
    refresh({ setup: true });
    if (model().queryStatus) await detect();
    rememberPrinter(viaSerial ? 'serial' : 'usb');
  } catch { /* stay disconnected */ } finally {
    reconnecting = false;
  }
}

async function disconnect() {
  try { await transport?.close(); } catch { /* ignore */ }
  transport = null;
  loaded = null;
  setStatus('Not connected');
  refresh({ setup: true });
}

// Reads the loaded tape and switches the layout to it. Returns the status,
// or null if the printer could not be read.
async function detect({ keep = false } = {}) {
  if (transport?.server) return null; // a print server doesn't report the tape (yet)
  try {
    const status = await model().queryStatus(transport);
    if (!keep) await transport.release();
    loaded = status;
    // Several entries can match what the printer reports (a QL's 62 mm roll
    // in white, clear or yellow): keep the chosen one if it is among them.
    if (status.mediumId && !(status.mediumIds ?? [status.mediumId]).includes(design.medium)) {
      keepFitting(() => { design.medium = status.mediumId; delete design.roll; });
    }
    setStatus(`Connected: ${transport.label} · ${describeTape(status)}`, true);
    const notes = [...status.errors, ...status.warnings];
    showBanner(notes.length ? `Printer reports: ${notes.join('; ')}` : '');
    refresh({ setup: true });
    return status;
  } catch (err) {
    if (!keep) await transport?.release();
    if (err.usbProblem) showUsbProblem(err);
    else showBanner(`Could not read printer status: ${err.message}`);
    return null;
  }
}

// Before printing, make sure the loaded tape matches the layout so a wrong
// tape doesn't waste a label. Printing goes ahead if status can't be read.
async function checkTapeBeforePrint() {
  if (!model().queryStatus) return true;
  const before = design.medium;
  const status = await detect({ keep: true });
  if (!status) return true;
  if (status.errors.length) return false;
  if (design.medium !== before) {
    showBanner(`The loaded tape is ${describeTape(status)}. The layout was switched to match: check the preview, then print again.`);
    return false;
  }
  return true;
}

// The print under way, so the Print button can stop it: { cancelled,
// stopped (a promise), stop() }. Sending checks it between pieces of the job.
let printJob = null;
const STOPPED = Symbol('stopped');
function stopPrint() {
  if (!printJob || printJob.cancelled) return;
  printJob.cancelled = true;
  setPrintLabel('Stopping…');
  printJob.stop();
}
// Writes a job in pieces, so Stop can cut it short between them.
async function writeJob(bytes) {
  const PIECE = 16384;
  for (let off = 0; off < bytes.length; off += PIECE) {
    if (printJob?.cancelled) throw STOPPED;
    await transport.write(bytes.subarray(off, off + PIECE));
  }
}

async function print() {
  if (printJob) { stopPrint(); return; }
  // Not connected yet: connect (the browser asks which printer), then print.
  if (!transport) {
    const t = model().transports.find((k) => support[k]);
    if (!t) return;
    await connect(t);
    if (!transport) return;
  }
  const btn = $('btn-print');
  const job = { cancelled: false };
  job.stopped = new Promise((resolve) => { job.stop = () => resolve(STOPPED); });
  printJob = job;
  btn.classList.add('stop');
  setPrintLabel('Stop printing');
  try {
    const copies = Math.max(1, Math.min(99, parseInt($('copies').value, 10) || 1));
    // With fields, each label of the batch is the design filled in.
    const batch = hasFields(design) ? labelDesigns(copies) : null;
    for (const [n, d] of (batch ?? [design]).entries()) {
      const broken = d.items.find((it) => itemError(it));
      if (broken) {
        const which = batch && batch.length > 1 ? ` label ${n + 1}` : '';
        const what = broken.data ? ` (${codeName(broken)} "${broken.data}")` : '';
        showBanner(`Can't print${which}: ${itemError(broken)}${what}.`);
        return;
      }
    }
    if (!(await checkTapeBeforePrint())) return;
    if (job.cancelled) throw STOPPED;
    const pages = await sendRows(batch ? batchRows(batch) : rowsFor(copies));
    const problem = await Promise.race([printerVerdict(pages), job.stopped]);
    if (problem === STOPPED) throw STOPPED;
    if (problem) { showBanner(problem); return; }
    recordPrint(copies);
    const next = batch ? advanceCounter(batch.length) : '';
    // Copies goes back to 1 after a print, so the next one isn't a stack by accident.
    const reset = copies > 1 ? ` Printed ${copies} copies; Copies is back to 1.` : '';
    if (copies > 1) setCopies(1);
    if (model().status !== 'tested') {
      showBanner(`Sent to the ${model().name}, which nobody has reported on yet. Did it print correctly?${next}${reset}`,
        { label: 'Report how it went', onClick: () => window.open(reportUrl(), '_blank', 'noopener') });
    } else {
      showBanner([...(loaded?.warnings ?? []), next.trim(), reset.trim()].filter(Boolean).join('; '));
    }
  } catch (err) {
    if (err === STOPPED) {
      // Brother printers drop the job on their cancel command; others just
      // get nothing more. A label already in the printer's memory may still come out.
      if (model().cancelCommand && transport && !transport.server) {
        try { await transport.write(model().cancelCommand()); } catch { /* the printer may be busy */ }
      }
      showBanner('Printing stopped. A label the printer had already received may still come out; '
        + 'if it keeps printing, switch the printer off and on.');
    } else if (err.usbProblem) showUsbProblem(err);
    else showBanner(`Print failed: ${err.message}`);
  } finally {
    printJob = null;
    btn.classList.remove('stop');
    await transport?.release();
    setPrintLabel(printText());
    btn.disabled = !transport;
  }
}

// ---------- fields: data rows, counter, date ----------

let previewAt = 0; // which label of a batch the editor shows

// The design as one label of the batch: fields filled in for `run` (a data
// row and the label's place in the batch). `keep` stays as typed (the text
// being edited on the label).
function filledDesign(d, run, now = new Date(), keep = null) {
  if (!hasFields(d)) return d;
  const filled = fillItems(d.items, fieldValues(d, run.row, run.k, now));
  return { ...d, items: filled.map((it, i) => (d.items[i] === keep ? keep : it)) };
}
function previewRun() {
  const runs = labelRuns(design, 1);
  previewAt = Math.min(Math.max(0, previewAt), runs.length - 1);
  return runs[previewAt];
}
const viewDesign = () => filledDesign(design, previewRun(), new Date(), editing?.item);
// A QR code's or barcode's error as the shown label has it filled in.
function shownError(item) {
  const i = design.items.indexOf(item);
  return itemError(hasFields(design) ? viewDesign().items[i] ?? item : item);
}

// On a row of several labels, the others in the preview show the labels
// that follow in the batch (blank past its end), as they will print.
function batchLaneItems() {
  if (!hasFields(design) || laneCount() === 1 || mode() === 'separate') return null;
  const runs = labelRuns(design, 1);
  return (lane) => {
    const run = usesData(design) ? runs[previewAt + lane] : { row: null, k: previewAt + lane };
    return run ? filledDesign(design, run).items.filter((it) => itemVisible(it, mode(), laneCount())) : [];
  };
}

// Every label a print makes, filled in.
function labelDesigns(copies) {
  const now = new Date();
  return labelRuns(design, copies).map((run) => filledDesign(design, run, now));
}

// Labels to rows: on a row of several labels (2 up) the labels of the batch
// fill the row in turn, unless each label of the row has its own design.
function batchRows(designs) {
  const adj = adjust();
  const count = laneCount();
  const stretch = jobStretch();
  if (count === 1 || mode() === 'separate') return designs.map((d) => renderView(d, model(), medium(), { adj, stretch }));
  const rows = [];
  for (let i = 0; i < designs.length; i += count) {
    const group = designs.slice(i, i + count);
    const items = group.flatMap((d, lane) => d.items
      .filter((it) => itemVisible(it, mode(), count))
      .map((it) => ({ ...it, id: `${it.id}-${lane}`, lane })));
    const row = { ...design, options: { ...design.options, rowMode: 'separate' }, items };
    rows.push(renderView(row, model(), medium(), { adj, filled: group.length, stretch }));
  }
  return rows;
}

// After a print, the counter carries on from the next number.
function advanceCounter(printed) {
  if (!usedFields(design).has(COUNTER)) return '';
  const c = design.counter ?? {};
  design.counter = { ...c, start: (c.start ?? 1) + (c.step ?? 1) * printed };
  refresh({ setup: true });
  dataBarKey = '';
  return ` Next number: ${counterText(design.counter, 0)}.`;
}

// The Print button's words, after its icon.
function setPrintLabel(text) {
  const b = $('btn-print');
  if (b.lastChild?.nodeType === Node.TEXT_NODE) b.lastChild.textContent = text;
  else b.append(text);
}

// How many labels Print makes, on its button.
// Copies above 1 shows on the Print button and marks the Copies box, so a
// stack of labels is never a surprise.
function setCopies(n) {
  $('copies').value = String(n);
  syncCopies();
}
function syncCopies() {
  const many = (parseInt($('copies').value, 10) || 1) > 1;
  $('copies').closest('.copies').classList.toggle('many', many);
  if (!printJob) setPrintLabel(printText());
}

function printText() {
  const copies = Math.max(1, Math.min(99, parseInt($('copies').value, 10) || 1));
  if (!hasFields(design)) return copies > 1 ? `Print ${copies} copies` : 'Print';
  const n = labelRuns(design, copies).length;
  return n > 1 ? `Print ${n} labels` : 'Print';
}

function loadDataFile(file) {
  file.text().then((text) => {
    const d = readData(text, file.name);
    if (!d.columns.length) throw new Error('no data found');
    useData({ name: file.name, ...d });
  }).catch((err) => showBanner(`Could not read ${file.name}: ${err.message}`));
}

// Data from text: CSV (or pasted cells) may have no column names, which is
// guessed (a list of serial numbers, numbers in the first row); `header`
// overrides the guess. Other formats always name their columns.
function readData(text, name = '', header = null) {
  const format = dataFormat(text, name);
  const d = parseData(text, name);
  if (format !== 'csv') return { format, ...d };
  const named = header ?? !looksHeaderless(d);
  return { format, ...(named ? { ...d, header: true } : withoutHeader(d)) };
}

// Makes `data` the design's data (keeping which rows were unticked when it
// is the same data edited).
function useData(data, { keepSkip = false } = {}) {
  const skip = keepSkip ? design.data?.skip?.filter((i) => i < data.rows.length) : undefined;
  design.data = { ...data, ...(skip?.length ? { skip } : {}) };
  previewAt = 0;
  undo.checkpoint();
  batchOpen = true;
  refresh({ setup: true, props: true });
  const fieldsUsed = usesData(design);
  showBanner(`${data.name}: ${data.rows.length} row${data.rows.length === 1 ? '' : 's'}.`
    + (fieldsUsed ? '' : ' Now click a column in step 2 of the Batch panel to put it on the label.'));
}

// The paste box: spreadsheet cells (tab-separated), CSV, a Markdown table,
// JSON or a recfile, read as it is typed. Opens with the current data, as
// tab-separated text, to edit; or with an example (`example`: its index in
// EXAMPLES), which its buttons show in each format.
function openDataPaste({ example: startExample = null } = {}) {
  const dialog = $('data-dialog');
  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids.filter((k) => k != null));
    return e;
  };
  const text = el('textarea', {
    spellcheck: false,
    ariaLabel: 'Data',
    placeholder: 'Copy cells from a spreadsheet and paste them here, or a list with one per line:\nSN-0001\nSN-0002\n\n'
      + 'Or type CSV:\nPart,Bin\nHex bolt,A1\nNut,B2',
    value: design.data ? toTsv(design.data, design.data.header !== false) : '',
  });
  const status = el('p', { className: 'note' });
  // CSV's first row: names or data. Guessed until the box is ticked.
  let header = design.data ? design.data.header !== false : null;
  const headerBox = el('input', { type: 'checkbox' });
  headerBox.onchange = () => { header = headerBox.checked; read(); };
  const headerLabel = el('label', { className: 'inline' }, headerBox, ' First row has the column names');
  const use = el('button', { type: 'button', className: 'primary', textContent: design.data ? 'Use the changes' : 'Use this data' });
  let parsed = null;
  const formatName = (d) => (d.format === 'csv' ? (d.columns.length === 1 ? 'a plain list' : text.value.includes('\t') ? 'spreadsheet cells' : 'CSV')
    : { json: 'JSON', markdown: 'a Markdown table', rec: 'a recfile' }[d.format]);
  const read = () => {
    parsed = null;
    if (!text.value.trim()) { status.textContent = 'Nothing pasted yet.'; use.disabled = true; return; }
    try {
      const d = readData(text.value, '', header);
      if (!d.columns.length) throw new Error('no data found');
      parsed = d;
      headerLabel.hidden = d.format !== 'csv';
      headerBox.checked = d.header !== false;
      status.textContent = `Read as ${formatName(d)}: ${d.rows.length} row${d.rows.length === 1 ? '' : 's'} (one label each) · `
        + `${d.header === false ? 'no column names, so the columns are' : 'columns'} ${d.columns.join(', ')}`;
    } catch (err) {
      status.textContent = `Can't read this yet: ${err.message}`;
    }
    use.disabled = !parsed;
  };

  // Examples: the same data in each format, one click each.
  let example = null;
  let exampleText = '';
  const exampleButtons = [];
  const showExample = (i, format) => {
    const ex = EXAMPLES[i];
    const value = formatData(ex, format);
    if (text.value.trim() && text.value !== exampleText && !confirm('Replace what is in the box with the example?')) return;
    example = ex;
    exampleText = value;
    text.value = value;
    header = null;
    for (const b of exampleButtons) b.ariaPressed = String(b.dataset.key === `${i}:${format}`);
    read();
  };
  const examples = el('div', { className: 'examples' }, ...EXAMPLES.map((ex, i) => el('p', {},
    el('span', { className: 'muted', textContent: `${ex.name.replace(/^Example: (.)/, (_, c) => c.toUpperCase())}: ` }),
    ...ex.formats.map((f) => {
      const b = el('button', { type: 'button', className: 'chip', textContent: DATA_FORMATS[f] });
      b.dataset.key = `${i}:${f}`;
      b.onclick = () => showExample(i, f);
      exampleButtons.push(b);
      return b;
    }))));

  text.oninput = read;
  use.onclick = () => {
    if (!parsed) return;
    dialog.close();
    // An example on a label with no fields yet: put its fields on it.
    if (example && !usesData({ ...design, data: parsed }) && example.columns.every((c) => parsed.columns.includes(c))) {
      const item = design.items.find((it) => it.type === 'text');
      if (item) item.text = example.label;
      else {
        addText();
        selected().text = example.label;
      }
    }
    const same = design.data && design.data.columns.join('\t') === parsed.columns.join('\t');
    const name = example && text.value === exampleText ? example.name : same ? design.data.name : 'Pasted data';
    useData({ name, ...parsed }, { keepSkip: same });
  };
  const close = el('button', { type: 'button', className: 'close', textContent: '×', ariaLabel: 'Close' });
  close.onclick = () => dialog.close();
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  cancel.onclick = () => dialog.close();
  dialog.replaceChildren(
    el('header', {}, el('h2', { textContent: design.data ? 'Edit data' : 'Paste data' }), close),
    el('p', { className: 'note', textContent: 'One label per row. Column names in the first row become fields; without them '
      + 'the columns are A, B, C…. Spreadsheet cells, a plain list, CSV, a Markdown table, JSON or a recfile all work.' }),
    text, headerLabel, status,
    el('details', { open: startExample != null }, el('summary', { textContent: 'Examples in each format' }), examples),
    el('div', { className: 'row' }, use, cancel),
  );
  if (startExample != null) showExample(startExample, EXAMPLES[startExample].formats[0]);
  else read();
  if (!dialog.open) dialog.showModal();
  text.focus();
}

// The bar under the editor while the design has fields or data: the data,
// stepping through its labels, the counter, and how many labels print.
// Rebuilt only when what it shows changes, so its inputs keep focus.
let dataBarKey = '';
let rowsOpen = false;
// The Batch panel: opened with Batch…, or when fields appear; × hides it.
let batchOpen = false;
let hadFields = false;

// Puts a field on the label: into the text being edited at its cursor, else
// at the end of the selected text, QR code or barcode, else as a new text.
const PLACEHOLDERS = ['Hello label', 'Text'];
function insertField(field) {
  if (editing) {
    const { ta } = editing;
    const [a, b] = [ta.selectionStart, ta.selectionEnd];
    ta.setRangeText(field, a, b, 'end');
    ta.dispatchEvent(new Event('input'));
    return;
  }
  const item = selected();
  const key = { text: 'text', qr: 'data', barcode: 'data' }[item?.type];
  if (key) {
    const text = String(item[key] ?? '');
    // A placeholder ('Hello label', a new 'Text') is replaced, not added to.
    if (item.type === 'text' && PLACEHOLDERS.includes(text)) item[key] = field;
    else item[key] = item.type === 'text' && text && !/\s$/.test(text) ? `${text} ${field}` : text + field;
  } else {
    addText();
    selected().text = field;
  }
  undo.checkpoint();
  refresh({ props: true });
}
function updateDataBar() {
  const bar = $('data-bar');
  // Opens by itself when fields or data first appear (typed, or a saved label).
  const has = hasFields(design) || !!design.data;
  if (has && !hadFields) batchOpen = true;
  hadFields = has;
  const show = batchOpen;
  const runs = show ? labelRuns(design, 1) : [];
  const key = JSON.stringify([show, design.data?.name, design.data?.columns, design.data?.rows.length, design.data?.skip, previewAt,
    [...usedFields(design)], runs.length]);
  if (!printJob) setPrintLabel(printText());
  if (key === dataBarKey) return;
  dataBarKey = key;
  bar.hidden = !show;
  if (!show) { bar.replaceChildren(); return; }
  const el = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    Object.assign(e, props);
    e.append(...kids.filter((k) => k != null));
    return e;
  };
  const button = (text, onClick, props = {}) => {
    const b = el('button', { type: 'button', textContent: text, ...props });
    b.onclick = onClick;
    return b;
  };
  const used = usedFields(design);
  const data = design.data;
  const step = (n, title, ...body) => el('section', { className: 'batch-step' },
    el('h3', {}, el('span', { className: 'num', textContent: n }), title), ...body);

  // 1. Data, optional.
  const one = data
    ? step('1', 'Data', el('div', { className: 'row' },
      el('strong', { textContent: data.name ?? 'Data' }),
      el('span', { className: 'muted', textContent: `${data.rows.length} rows · columns ${data.columns.join(', ')}` }),
      button('Edit data…', () => openDataPaste()),
      ...(data.format === 'csv' ? [(() => {
        const box = el('input', { type: 'checkbox', checked: data.header !== false });
        box.onchange = () => useData((box.checked ? withHeader : withoutHeader)(design.data));
        return el('label', { className: 'inline', title: 'Off: the first row is a label too, and the columns are A, B, C…' }, box, ' First row has the column names');
      })()] : []),
      button('Replace…', () => $('data-file').click(), { title: 'Open another data file' }),
      button('Remove', () => { delete design.data; previewAt = 0; undo.checkpoint(); refresh({ setup: true, props: true }); })))
    : step('1', 'Data (optional)',
      el('div', { className: 'row' },
        button('Open data file…', () => $('data-file').click(), { className: 'primary' }),
        button('Paste data…', () => openDataPaste(), { title: 'Paste cells copied from a spreadsheet' }),
        button('Try an example', () => openDataPaste({ example: 0 }), { title: 'Example data in each format the app reads: parts and bins, or serial numbers' })),
      el('p', { className: 'muted', textContent: 'Each row becomes a label: a CSV, spreadsheet cells, a Markdown table, JSON or '
        + 'a recfile. Skip this to number or date labels.' }));

  // 2. Fields on the label: one click each.
  const chip = (text, field, title) => {
    const b = button(text, () => insertField(field), { className: 'chip', title });
    b.onmousedown = (e) => e.preventDefault(); // keep the text being edited open
    return b;
  };
  const counter = [];
  if (used.has(COUNTER)) {
    const c = design.counter ?? {};
    const num = (label, k, def, min) => {
      const input = el('input', { type: 'number', value: String(c[k] ?? def), step: '1', ...(min != null ? { min: String(min) } : {}) });
      input.oninput = () => {
        design.counter = { ...(design.counter ?? {}), [k]: Number.isFinite(parseInt(input.value, 10)) ? parseInt(input.value, 10) : def };
        refresh();
      };
      return el('label', { className: 'inline' }, `${label} `, input);
    };
    counter.push(el('div', { className: 'row counter' },
      el('span', { textContent: 'Counter:' }), num('start', 'start', 1), num('step', 'step', 1), num('digits', 'digits', 0, 0)));
  }
  const two = step('2', 'Put fields on the label',
    el('div', { className: 'row' },
      ...(data?.columns ?? []).map((c) => chip(c, fieldTag(c), `Each label shows its row's ${c}`)),
      chip('Counter', fieldTag('n'), 'A number that goes up on each label: 1, 2, 3…'),
      chip('Date', fieldTag('date'), 'The date of printing'),
      chip('Time', fieldTag('time'), 'The time of printing')),
    el('p', { className: 'note', textContent: 'Click one to add it to the selected text (at the cursor while you edit '
      + 'it on the label), or as a new text. You can also type it in braces, e.g. '
      + `${fieldTag(data?.columns[0] ?? 'n')}, in any text, QR code or barcode.` }),
    ...counter);

  // 3. Check each label, choose rows, print.
  const check = [];
  if (runs.length > 1) {
    const go = (d) => { previewAt += d; undo.checkpoint(); refresh(); };
    check.push(el('div', { className: 'row' },
      button('◀', () => go(-1), { className: 'icon', disabled: previewAt <= 0, ariaLabel: 'Previous label' }),
      el('span', { textContent: `Showing label ${previewAt + 1} of ${runs.length}` }),
      button('▶', () => go(1), { className: 'icon', disabled: previewAt >= runs.length - 1, ariaLabel: 'Next label' })));
  }
  if (data && usesData(design)) {
    const chosen = chosenRows(design);
    const rows = el('details', { className: 'data-rows', open: rowsOpen, ontoggle: () => { rowsOpen = rows.open; } },
      el('summary', { textContent: `Choose rows (${chosen.length} of ${data.rows.length})` }),
      dataTable());
    check.push(rows);
  }
  const copies = Math.max(1, parseInt($('copies').value, 10) || 1);
  const total = labelRuns(design, copies).length;
  check.push(el('p', { className: 'note', textContent: !hasFields(design)
    ? 'Nothing on the label changes yet: add a field in step 2.'
    : usesData(design)
      ? `Print makes ${total} label${total === 1 ? '' : 's'}: one per chosen row${copies > 1 ? `, ${copies} copies each` : ''}.`
      : used.has(COUNTER)
        ? `Print makes ${total} label${total === 1 ? '' : 's'} (set by Copies), numbered in turn; the next print carries on from there.`
        : data ? 'Add a column in step 2 to print one label per row. Date and time are filled in when you print.'
          : 'Date and time are filled in when you print.' }));
  const three = step('3', 'Check each label, then print', ...check);

  const close = button('×', () => { batchOpen = false; dataBarKey = ''; refresh(); },
    { className: 'close', ariaLabel: 'Close', title: hasFields(design) || data ? 'Hide (the fields stay on the label; Batch… shows it again)' : 'Close' });
  const lines = [el('header', {}, el('h2', { textContent: 'Batch: labels from data, numbered or dated' }), close), one, two, three];
  bar.replaceChildren(...lines);
}

// The data's rows with a tick box each; clicking a row shows its label.
function dataTable() {
  const { columns, rows, skip = [] } = design.data;
  const skipped = new Set(skip);
  const LIMIT = 500;
  const head = document.createElement('tr');
  const all = document.createElement('input');
  all.type = 'checkbox';
  all.checked = !skipped.size;
  all.ariaLabel = 'All rows';
  all.onchange = () => { design.data.skip = all.checked ? [] : rows.map((_, i) => i); undo.checkpoint(); refresh(); };
  const th0 = document.createElement('th');
  th0.append(all);
  head.append(th0, ...columns.map((c) => Object.assign(document.createElement('th'), { textContent: c })));
  const body = rows.slice(0, LIMIT).map((r, i) => {
    const tr = document.createElement('tr');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !skipped.has(i);
    box.ariaLabel = `Print row ${i + 1}`;
    box.onchange = () => {
      const set = new Set(design.data.skip ?? []);
      if (box.checked) set.delete(i); else set.add(i);
      design.data.skip = [...set].sort((a, b) => a - b);
      undo.checkpoint();
      refresh();
    };
    const td0 = document.createElement('td');
    td0.append(box);
    tr.append(td0, ...r.map((v) => Object.assign(document.createElement('td'), { textContent: v })));
    tr.onclick = (e) => {
      if (e.target === box) return;
      const at = chosenRows(design).indexOf(i);
      if (at >= 0) { previewAt = at; refresh(); }
    };
    return tr;
  });
  const table = document.createElement('table');
  table.append(head, ...body);
  const wrap = document.createElement('div');
  wrap.className = 'table-scroll';
  wrap.append(table);
  if (rows.length > LIMIT) wrap.append(Object.assign(document.createElement('p'), { className: 'note', textContent: `Showing the first ${LIMIT} rows; all chosen rows print.` }));
  return wrap;
}

// Insert field: a column of the data, the counter, the date or the time,
// put into a text's, QR code's or barcode's content at the cursor.
function fieldPicker(item, key, holder) {
  const input = holder.querySelector('textarea, input');
  let caret = null;
  const keep = () => { caret = [input.selectionStart, input.selectionEnd]; };
  input.addEventListener('blur', keep);
  const sel = document.createElement('select');
  sel.className = 'field-picker';
  sel.ariaLabel = 'Insert field';
  sel.add(new Option('Insert field…', ''));
  const cols = design.data?.columns ?? [];
  if (cols.length) {
    const g = document.createElement('optgroup');
    g.label = design.data.name ?? 'Data';
    cols.forEach((c) => g.append(new Option(c, fieldTag(c))));
    sel.append(g);
  }
  const g = document.createElement('optgroup');
  g.label = 'Built in';
  g.append(new Option('Counter: 1, 2, 3…', fieldTag('n')), new Option('Date of printing', fieldTag('date')), new Option('Time of printing', fieldTag('time')));
  sel.append(g);
  sel.add(new Option(cols.length ? 'Other data file…' : 'Data from a file (CSV, Markdown table, JSON, recfile)…', 'load'));
  sel.onchange = () => {
    const v = sel.value;
    sel.value = '';
    if (v === 'load') { $('data-file').click(); return; }
    if (!v) return;
    const text = String(item[key] ?? '');
    const [a, b] = caret ?? [text.length, text.length];
    item[key] = text.slice(0, a) + v + text.slice(b);
    undo.checkpoint();
    refresh({ props: true });
  };
  return sel;
}

// ---------- print quality (300 x 600 dpi) ----------

// A barcode whose bars run along the feed (on a landscape label), and how
// far its bars are from the width asked for at 300 and at 600 dpi.
function barcodeSizing(item, upright = portrait()) {
  // Only bars across a landscape label get the finer dots.
  if (item?.type !== 'barcode' || upright || quarterTurns(item) % 2) return null;
  const dpmm = model().dpi / 25.4;
  const at = (s) => Math.max(1, Math.round(item.module * dpmm * s)) / (dpmm * s);
  return { asked: item.module, standard: at(1), high: at(2) };
}
// Prints this job at 300 x 600 dpi: chosen, or on Auto when a barcode's
// bars would come out noticeably off size at 300 dpi.
function highResJob() {
  if (!model().highRes) return false;
  const q = option('quality');
  if (q === 'high') return true;
  if (q === 'standard') return false;
  return design.items.some((it) => {
    const b = barcodeSizing(it);
    return b && Math.abs(b.standard - b.asked) / b.asked > 0.04;
  });
}
const jobStretch = () => (highResJob() ? 2 : 1);

// The rows to print for `copies`, as view bitmaps. On a multi-up label
// ("2 up") each row fills every label, except 'each' mode, where copies
// counts labels and the last row may be partly blank.
function rowsFor(copies) {
  const adj = adjust();
  const count = laneCount();
  const stretch = jobStretch();
  if (mode() !== 'each' || count === 1) {
    const row = renderView(design, model(), medium(), { adj, stretch });
    return Array(copies).fill(row);
  }
  const rows = [];
  const byFill = new Map();
  for (let left = copies; left > 0; left -= count) {
    const filled = Math.min(left, count);
    if (!byFill.has(filled)) byFill.set(filled, renderView(design, model(), medium(), { adj, filled, stretch }));
    rows.push(byFill.get(filled));
  }
  return rows;
}

// Applies the position adjustment, encodes and sends each row.
async function sendRows(rows, med = medium()) {
  const dpmm = model().dpi / 25.4;
  const stretch = rows[0]?.stretch ?? 1;
  const a = adjust();
  const shift = {
    feed: feedDots(a.feedMm, model(), dpmm * stretch), across: Math.round(a.acrossMm * dpmm), grow: !med.lengthDots,
  };
  const opts = Object.fromEntries(model().options.map((o) => [o.id, option(o.id)]));
  opts.highRes = stretch > 1;
  // A print server with its own driver takes each label as a bitmap.
  if (transport.accepts === 'pbm') {
    for (const row of rows) await writeJob(encodePbm(jobBitmap(row.bitmap, row.geo, model(), shift)));
    return 0; // a print server reports nothing back (yet)
  }
  // Printers that answer every block (Casio) run each job as a conversation.
  if (model().printJob) {
    for (const row of rows) await model().printJob(transport, jobBitmap(row.bitmap, row.geo, model(), shift), med, opts);
    return rows.length;
  }
  // Printers that take several pages per job get all the copies at once.
  if (model().encodePages) {
    const bitmaps = new Map(rows.map((row) => [row, jobBitmap(row.bitmap, row.geo, model(), shift)]));
    await writeJob(model().encodePages(rows.map((row) => bitmaps.get(row)), med, opts));
    return rows.length;
  }
  const jobs = new Map(); // identical rows share one encoded job
  for (const row of rows) {
    if (!jobs.has(row)) jobs.set(row, model().encode(jobBitmap(row.bitmap, row.geo, model(), shift), med, opts));
    await writeJob(jobs.get(row));
  }
  return rows.length;
}

// After a job, what the printer said about it (Brother printers report each
// page). Returns a sentence about a problem, or '' if it printed or the
// printer said nothing.
async function printerVerdict(pages) {
  if (!pages || transport?.server || !model().awaitPrinted) return '';
  // Generous: a long strip of tape over Bluetooth takes a while.
  const result = await model().awaitPrinted(transport, pages, 15000 + pages * 8000);
  if (!result.errors.length) return '';
  const which = pages > 1 ? ` on label ${result.done + 1} of ${pages}` : '';
  return `The printer reported a problem${which}: ${result.errors.join(', ')}. `
    + 'Check the tape and the cassette (a jam can crumple the tape inside), then print again.';
}

// Prints a hardware test pattern over the whole label (margins ignored).
async function printTestPattern(pattern) {
  if (!transport) return;
  const med = medium();
  const dpmm = model().dpi / 25.4;
  const lengthMm = med.lengthDots ? med.lengthDots / dpmm : 60;
  // Test prints cover the whole row of a multi-up label.
  const rowMedium = med.lanes ? { ...med, acrossDots: med.lanes.pageDots, lanes: undefined } : med;
  const test = testPatternDesign(pattern, lengthMm, rowMedium.acrossDots / dpmm, dpmm,
    { printer: design.printer, medium: med.id, leadingAtEnd: model().leadingEnd === 'end' });
  try {
    const { bitmap, length } = renderDesign(test, model(), rowMedium);
    const a = adjust();
    const geo = viewGeometry(model(), rowMedium, { length, feed: feedDots(a.feedMm, model(), dpmm), across: Math.round(a.acrossMm * dpmm) });
    const problem = await printerVerdict(await sendRows([{ bitmap, geo }], rowMedium));
    if (problem) { showBanner(problem); return; }
    showBanner(pattern === 'grid'
      ? 'Grid sent. X is numbered from the end that came out first, Y from the top edge. If X line n is at n + d mm, set Feed X to −d (at n − d mm, +d); a Y line gives Across Y the same way.'
      : 'Full black sent. The black area is everything the printer can reach on this label.');
  } catch (err) {
    if (err.usbProblem) showUsbProblem(err);
    else showBanner(`Print failed: ${err.message}`);
  } finally {
    await transport?.release();
    setPrintLabel(printText());
  }
}

function downloadPng() {
  const { display } = renderView();
  bitmapToCanvas(display).toBlob((blob) => download(blob, 'label.png'));
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- items ----------

function addItem(item) {
  design.items.push({ id: uid(), ...item, ...(mode() === 'separate' ? { lane: currentLane() } : {}) });
  selectedId = design.items.at(-1).id;
  refresh({ props: true });
}

// X position (mm) just after the rightmost existing item.
function nextX() {
  const lane = currentLane();
  const mine = last ? last.bounds.filter((b, i) => b && last.lanes[i] === lane) : [];
  const ox = last?.slots[lane]?.ox ?? 0;
  const right = Math.max(0, ...mine.map((b) => (b.x - ox + b.w) / last.dpmm));
  const start = Math.max(2, itemMargins().left + 1);
  // On a label narrower than that (e.g. portrait), start at the left again.
  const page = pageSize();
  if (right && page.wFixed && right + 3 + 5 > page.w - itemMargins().right) return round1(start);
  return round1(right ? right + 3 : start);
}

// On a die-cut label new text is a fitted box (its size follows the box),
// filling free space in the safe area, as in DYMO Label: the label's area
// is what there is to fill. On tape and rolls, which grow with the text, it
// keeps a set size. Returns the free rectangles (mm, label coordinates),
// largest first: the whole safe area on an empty label, else the strips
// beside, below, above and before what is there.
// The safe area as insets from the label's edges; on a round label, the
// largest box inside its safe circle (and clear of a wider margin on one
// side, such as the LabelWriter's leading margin).
function boxMargins(lane = currentLane()) {
  const mg = itemMargins(lane);
  if (medium().shape !== 'round') return mg;
  const page = pageSize();
  const even = evenMargins(mg);
  const dx = ((page.w - even.left - even.right) * (1 - Math.SQRT1_2)) / 2;
  const dy = ((page.h - even.top - even.bottom) * (1 - Math.SQRT1_2)) / 2;
  return {
    left: Math.max(mg.left, even.left + dx), right: Math.max(mg.right, even.right + dx),
    top: Math.max(mg.top, even.top + dy), bottom: Math.max(mg.bottom, even.bottom + dy),
  };
}

function freeAreas(lane = currentLane()) {
  if (!medium().lengthDots || !last) return [];
  const page = pageSize();
  const mg = boxMargins(lane);
  const S = { x0: mg.left, y0: mg.top, x1: page.w - mg.right, y1: page.h - mg.bottom };
  const slot = last.slots.find((sl) => sl.lane === lane);
  if (!slot) return [];
  const boxes = last.bounds.map((b, i) => (b && last.lanes[i] === lane ? b : null)).filter(Boolean)
    .map((b) => ({ x0: (b.x - slot.ox) / last.dpmm, y0: (b.y - slot.oy) / last.dpmm, x1: (b.x - slot.ox + b.w) / last.dpmm, y1: (b.y - slot.oy + b.h) / last.dpmm }));
  const gap = 0.5;
  const areas = boxes.length ? [
    { ...S, y0: Math.max(...boxes.map((b) => b.y1)) + gap }, // below
    { ...S, x0: Math.max(...boxes.map((b) => b.x1)) + gap }, // after
    { ...S, y1: Math.min(...boxes.map((b) => b.y0)) - gap }, // above
    { ...S, x1: Math.min(...boxes.map((b) => b.x0)) - gap }, // before
  ] : [S];
  return areas
    .filter((a) => a.x1 - a.x0 >= 6 && a.y1 - a.y0 >= 2.5)
    .map((a) => ({ x: round1(a.x0), y: round1(a.y0), w: round1(a.x1 - a.x0), h: round1(a.y1 - a.y0) }))
    .sort((a, b) => b.w * b.h - a.w * a.h);
}
// Where an item w × h mm goes on a die-cut label: centred in the largest
// free area that holds it; or, on a full label, at the end of a fitted text
// box that fills it, which narrows to make room (its text refits), as an
// address label with a QR code beside it. null if neither works.
function roomFor(w, h) {
  const free = freeAreas().find((a) => a.w >= w && a.h >= h);
  if (free) return { x: round1(free.x + (free.w - w) / 2), y: round1(free.y + (free.h - h) / 2) };
  const lane = currentLane();
  const big = design.items.filter((it) => it.type === 'text' && it.fit && !it.rotate && laneOf(it) === lane)
    .sort((a, b) => b.w * b.h - a.w * a.h)[0];
  if (!big || big.w < w + 10 || h > pageSize().h) return null;
  big.w = round1(big.w - w - 1);
  const y = Math.max(itemMargins().top, Math.min(big.y + (big.h - h) / 2, pageSize().h - itemMargins().bottom - h));
  return { x: round1(big.x + big.w + 1), y: round1(y) };
}

const fittedText = (area, extra = {}) => ({
  type: 'text', text: 'Text', font: 'sans-serif', size: Math.max(1.5, round1(area.h * 0.7)), bold: false, italic: false,
  align: 'center', fit: true, ...area, ...extra,
});

function addText() {
  const free = freeAreas()[0];
  if (free) {
    addItem(fittedText(free));
    return;
  }
  let size = newTextSize();
  let at = placeNew(size * 1.15);
  // A full fixed-size label: rather than on top of what is there, a smaller
  // line in the space below it, if there is some.
  const lane = currentLane();
  const slot = last?.slots.find((sl) => sl.lane === lane);
  const mine = slot ? last.bounds.filter((b, i) => b && last.lanes[i] === lane) : [];
  const mm = (b) => ({ x: (b.x - slot.ox) / last.dpmm, y: (b.y - slot.oy) / last.dpmm, w: b.w / last.dpmm, h: b.h / last.dpmm });
  const hits = (r) => mine.map(mm).some((b) => r.x < b.x + b.w && b.x < r.x + r.w && r.y < b.y + b.h && b.y < r.y + r.h);
  if (!growsDown() && hits({ ...at, w: size * 2, h: size * 1.15 })) {
    const bottom = Math.max(...mine.map(mm).map((b) => b.y + b.h));
    const room = pageSize().h - itemMargins().bottom - bottom - 0.5;
    if (room >= 2) {
      size = Math.max(1.5, round1(Math.min(size, room / 1.15)));
      at = { x: round1(itemMargins().left + 1), y: round1(bottom + 0.5) };
    } else {
      // No space: a fitted text box filling the label gives up its lower
      // half to the new line, and both still fit their text.
      const big = design.items.filter((it) => it.type === 'text' && it.fit && !it.rotate && laneOf(it) === lane)
        .sort((a, b) => b.h - a.h)[0];
      if (big && big.h >= 6) {
        const h = round1(big.h / 2);
        big.h = h;
        addItem({
          type: 'text', text: 'Text', font: big.font, size: h * 0.8, bold: false, italic: false, align: big.align,
          fit: true, x: big.x, y: round1(big.y + h), w: big.w, h,
        });
        return;
      }
    }
  }
  addItem({
    type: 'text', text: 'Text', font: 'sans-serif', size, bold: false, italic: false, align: 'left', ...at,
  });
}

// Pasted or opened pictures are shrunk to at most 1200 px (a screenshot can
// be several thousand and would bloat the saved label) and sized to fit the
// label. Transparent pixels print as white, so a picture that is only
// transparent or white says so rather than being added as an invisible item.
const MAX_IMAGE_PX = 1200;
function addImage(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onerror = () => { URL.revokeObjectURL(url); alert('That image could not be read.'); };
  img.onload = () => {
    URL.revokeObjectURL(url);
    const scale = Math.min(1, MAX_IMAGE_PX / Math.max(img.naturalWidth, img.naturalHeight));
    const cw = Math.max(1, Math.round(img.naturalWidth * scale));
    const ch = Math.max(1, Math.round(img.naturalHeight * scale));
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, cw, ch);
    const px = g.getImageData(0, 0, cw, ch).data;
    let ink = false;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] > 32 && px[i] + px[i + 1] + px[i + 2] < 600) { ink = true; break; }
    }
    const aspect = ch / cw;
    const room = usableMm();
    // Across the label the picture must fit; along it, it may run on.
    const w = round1(Math.max(1, growsDown() ? Math.min(room, 60) : Math.min(room / aspect, 100)));
    addItem({
      type: 'image', src: c.toDataURL('image/png'), ...placeNew(w * aspect, w), w, threshold: 128, dither: false, invert: false,
    });
    if (!ink) alert('That picture is transparent or white, so it will print blank. Try Invert, or use a picture with dark parts.');
  };
  img.src = url;
}

// Shape ▾: a rectangle as tall as the label (across), a rounded one, a
// circle, or a line across or down.
function addShape(kind) {
  const across = Math.max(2, round1(usableMm() - 1));
  const vertical = growsDown();
  if (kind === 'line' || kind === 'vline') {
    // Across the label (or down it), as long as the safe area allows.
    const down = (kind === 'vline') !== vertical;
    const len = down ? across : 20;
    const box = down ? { w: 1, h: len } : { w: len, h: 1 };
    if (vertical) [box.w, box.h] = [box.h, box.w];
    addItem({ type: 'box', shape: 'line', ...placeNew(box.h, box.w), ...box, stroke: 0.4, fill: false });
    return;
  }
  const side = kind === 'ellipse' ? across : 20;
  const box = vertical ? { w: across, h: side } : { w: side, h: across };
  addItem({ type: 'box', shape: kind, ...placeNew(box.h, box.w), ...box, stroke: 0.4, fill: false, ...(kind === 'rounded' ? { radius: 2 } : {}) });
}

function addIcon(name) {
  const size = round1(Math.min(15, usableMm() * 0.8));
  addItem({ type: 'icon', icon: name, size, ...placeNew(size) });
}

// An inline SVG icon for a button or the picker: a 24-unit path, stroked
// (Lucide) or filled (brand icons).
function svgIcon(d, filled = false) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.classList.add('ico');
  if (filled) s.setAttribute('fill', 'currentColor');
  else {
    for (const [k, v] of [['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) s.setAttribute(k, v);
  }
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}

// ---------- cable flags ----------
// A flag wraps round a cable and sticks to itself: along the tape, the same
// text on two equal halves with the wrap (π × the cable's diameter) blank in
// between. Folded, each side reads the right way up, so both halves are
// printed the same way. The two texts are kept the same (item.flag 'a'/'b');
// the settings stay with the label (design.flag) for the next edit.
const flagItems = () => design.items.filter((it) => it.flag);
function syncFlagText(item) {
  if (!item.flag) return;
  for (const it of flagItems()) if (it !== item) it.text = item.text;
}

// kind: 'along' or 'across' (two flags, the text along or turned), or
// 'wrap' (no flag: the label goes once round the cable with the text turned
// to read along it, repeated so a copy faces every way).
const flagKind = (f) => f?.kind ?? (f?.turn ? 'across' : 'along');
function flagLayout({ kind, flagMm, cableMm, repeats }) {
  const round = Math.PI * cableMm;
  const mg = itemMargins(currentLane());
  const h = Math.max(1, acrossMm() - mg.top - mg.bottom);
  const y = mg.top;
  if (kind === 'wrap') {
    const gap = 1;
    const n = Math.max(1, repeats);
    const span = Math.max(1, round - mg.left - mg.right);
    const w = Math.max(1, (span - gap * (n - 1)) / n);
    return {
      length: round,
      boxes: Array.from({ length: n }, (_, i) => ({ x: mg.left + i * (w + gap), y, w, h })),
      rotate: 90,
    };
  }
  const gap = 1; // keeps the text off the fold
  return {
    length: 2 * flagMm + round,
    boxes: [
      { x: mg.left, y, w: Math.max(1, flagMm - mg.left - gap), h },
      { x: flagMm + round + gap, y, w: Math.max(1, flagMm - mg.right - gap), h },
    ],
    rotate: kind === 'across' ? 90 : 0,
  };
}
// Copies that fit round a cable, one about every 7 mm, at least two.
const autoRepeats = (cableMm) => Math.max(2, Math.round((Math.PI * cableMm - 6) / 7));

// A small picture of a flag type: above, the strip as printed (two flags,
// the wrap between them round the cable); below, folded round the cable.
function flagDiagram(kind) {
  const turned = kind !== 'along';
  const txt = (x, y, rot, size = 11) => `<text x="${x}" y="${y}" font-size="${size}" font-weight="700" text-anchor="middle" `
    + `dominant-baseline="central"${rot ? ` transform="rotate(90 ${x} ${y})"` : ''}>ABC</text>`;
  const label = (x, t) => `<text x="${x}" y="68" font-size="8" text-anchor="middle" dominant-baseline="central" opacity=".7">${t}</text>`;
  const frame = `<rect x="4" y="6" width="152" height="30" rx="2" fill="#fff" stroke="currentColor"/>`;
  if (kind === 'wrap') {
    // The strip: the text turned and repeated; on the cable: a band round it.
    const strip = frame + [0, 1, 2, 3].map((i) => txt(23 + i * 38, 21, true, 10)
      + (i ? `<line x1="${4 + i * 38}" y1="9" x2="${4 + i * 38}" y2="33" stroke="currentColor" stroke-dasharray="1 2" opacity=".35"/>` : '')).join('');
    const cable = `<rect x="6" y="61" width="94" height="14" rx="7" fill="currentColor" opacity=".25" stroke="currentColor"/>`
      + `<rect x="33" y="57" width="40" height="22" rx="3" fill="#fff" stroke="currentColor"/>`
      + txt(53, 68, false, 10) + label(132, 'on the cable');
    return `<svg viewBox="0 0 160 88" aria-hidden="true" fill="currentColor" font-family="sans-serif">${strip}${cable}</svg>`;
  }
  const strip = frame
    + `<rect x="62" y="6" width="36" height="30" fill="currentColor" opacity=".08"/>`
    + `<line x1="62" y1="6" x2="62" y2="36" stroke="currentColor" stroke-dasharray="2 2" opacity=".6"/>`
    + `<line x1="98" y1="6" x2="98" y2="36" stroke="currentColor" stroke-dasharray="2 2" opacity=".6"/>`
    + `<text x="80" y="21" font-size="8" text-anchor="middle" dominant-baseline="central" opacity=".7">wrap</text>`
    + txt(33, 21, turned) + txt(127, 21, turned);
  // Folded: the cable end on, the flag standing off it, both flags pressed
  // together. A turned flag is short and reads downwards.
  const fw = turned ? 34 : 64;
  const fh = turned ? 30 : 18;
  const fy = 68 - fh / 2;
  const folded = `<circle cx="34" cy="68" r="9" fill="currentColor" opacity=".25" stroke="currentColor"/>`
    + `<rect x="34" y="${fy}" width="${fw}" height="${fh}" rx="1" fill="#fff" stroke="currentColor"/>`
    + txt(34 + fw / 2, 68, turned) + label(128, 'folded');
  return `<svg viewBox="0 0 160 88" aria-hidden="true" fill="currentColor" font-family="sans-serif">${strip}${folded}</svg>`;
}

function openFlagDialog() {
  const dialog = $('flag-dialog');
  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
  };
  const prev = design.flag ?? {};
  const firstText = flagItems()[0]?.text ?? design.items.find((it) => it.type === 'text')?.text ?? 'CABLE-01';
  const text = el('textarea', { value: firstText, rows: 2 });
  const num = (v, min, step) => el('input', { type: 'number', value: String(v), min: String(min), step: String(step) });
  const cable = num(prev.cableMm ?? 6, 0.5, 0.5);
  const flag = num(prev.flagMm ?? 30, 8, 1);
  const repeats = num(prev.repeats ?? autoRepeats(prev.cableMm ?? 6), 1, 1);
  let repeatsTouched = prev.repeats != null;
  repeats.addEventListener('input', () => { repeatsTouched = true; });
  // The flag types as pictures to pick from: the printed strip, and the flag
  // folded round the cable.
  const dir = { value: flagKind(prev) };
  const types = el('div', { className: 'flag-types', role: 'radiogroup', ariaLabel: 'Flag type' });
  const pick = (value) => {
    dir.value = value;
    for (const c of types.children) c.setAttribute('aria-checked', String(c.dataset.value === value));
    update();
  };
  for (const [value, title, hint] of [
    ['along', 'Along the flag', 'Text runs the length of the flag: for longer names.'],
    ['across', 'Across the flag', 'Text turned a quarter: short, tall flags that stand off a bundle.'],
    ['wrap', 'Round the cable', 'No flag: the text repeated round the cable, so a copy faces every way. For tight runs.'],
  ]) {
    const card = el('button', { type: 'button', className: 'flag-type', role: 'radio' });
    card.dataset.value = value;
    card.innerHTML = flagDiagram(value);
    card.append(el('strong', { textContent: title }), el('span', { textContent: hint }));
    card.onclick = () => pick(value);
    types.append(card);
  }
  const sum = el('p', { className: 'note', role: 'status' });
  const values = () => ({
    text: text.value,
    cableMm: Math.max(0.5, parseFloat(cable.value) || 6),
    flagMm: Math.max(8, parseFloat(flag.value) || 30),
    repeats: Math.max(1, Math.min(20, parseInt(repeats.value, 10) || 2)),
    kind: dir.value,
  });
  const update = () => {
    const wrap = dir.value === 'wrap';
    flagField.hidden = wrap;
    repeatsField.hidden = !wrap;
    if (wrap && !repeatsTouched) repeats.value = String(autoRepeats(parseFloat(cable.value) || 6));
    const v = values();
    const round = Math.PI * v.cableMm;
    sum.textContent = wrap
      ? `Label length: π × ${v.cableMm} = ${round.toFixed(1)} mm, once round the cable, with the text ${v.repeats} times.`
      : `Label length: 2 × ${v.flagMm} + π × ${v.cableMm} = ${(2 * v.flagMm + round).toFixed(1)} mm `
        + `(two ${v.flagMm} mm flags, ${round.toFixed(1)} mm round the cable).`;
  };
  const field = (label, input) => el('label', {}, label, input);
  const flagField = field('Flag length (mm)', flag);
  const repeatsField = field('Copies round the cable', repeats);
  for (const i of [text, cable, flag, repeats]) i.oninput = i.onchange = update;
  pick(dir.value);
  const close = el('button', { type: 'button', className: 'close', textContent: '×', ariaLabel: 'Close' });
  close.onclick = () => dialog.close();
  const make = el('button', { type: 'button', className: 'primary', textContent: flagItems().length ? 'Update flag' : 'Make flag' });
  make.onclick = () => {
    const others = design.items.filter((it) => !it.flag);
    if (others.length && !confirm('The flag replaces what is on the label now. Go ahead?')) return;
    const v = values();
    // Flags run along the tape: lying down.
    if (portrait()) design.orientation = 'landscape';
    const lay = flagLayout(v);
    design.length = { mode: 'fixed', mm: round1(lay.length) };
    design.flag = { kind: v.kind, cableMm: v.cableMm, flagMm: v.flagMm, ...(v.kind === 'wrap' ? { repeats: v.repeats } : {}) };
    const old = flagItems();
    design.items = lay.boxes.map((b, i) => ({
      // Keeps the user's font choices from the last flag.
      font: 'sans-serif', bold: true, italic: false, ...(old[i] ? { font: old[i].font, bold: old[i].bold, italic: old[i].italic } : {}),
      id: old[i]?.id ?? uid(), type: 'text', text: v.text, align: 'center', fit: true,
      x: round1(b.x), y: round1(b.y), w: round1(b.w), h: round1(b.h), rotate: lay.rotate, flag: String(i + 1),
    }));
    selectedId = design.items[0].id;
    dialog.close();
    refresh({ setup: true, props: true });
  };
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  cancel.onclick = () => dialog.close();
  const dieCut = !!medium().lengthDots;
  dialog.replaceChildren(
    el('header', {}, el('h2', { textContent: 'Cable flag' }), close),
    el('p', { className: 'note', textContent: 'A flag: the same text on two equal flags, with a blank stretch in the middle that '
      + 'wraps round the cable; fold them back to back and both sides read the right way up. Or a band round the cable '
      + 'with the text repeated.' }),
    ...(dieCut ? [el('p', { className: 'note warn', textContent: 'This label has a fixed length: pick a tape or continuous roll for flags.' })] : []),
    field('Text', text),
    el('div', { className: 'grid2' }, field('Cable diameter (mm)', cable), flagField, repeatsField),
    el('div', { className: 'flag-pick' }, el('span', { className: 'flag-pick-label', textContent: 'Flag type' }), types),
    sum,
    el('div', { className: 'row' }, make, cancel),
  );
  make.disabled = dieCut;
  if (!dialog.open) dialog.showModal();
  text.focus();
}

// Symbol: characters go into the text (at the cursor while editing it
// on the label, else into the selected text, else as a new text); brand
// icons are items of their own.
function openSymbols() {
  const dialog = $('symbol-dialog');
  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
  };
  const close = el('button', { type: 'button', className: 'close', textContent: '×', ariaLabel: 'Close' });
  close.onclick = () => dialog.close();
  const pick = (fn) => (e) => { e.preventDefault(); dialog.close(); fn(); };
  const symbolButtons = SYMBOLS.map(([group, chars]) => [
    el('h3', { textContent: group }),
    el('div', { className: 'grid' }, ...chars.map((ch) => {
      const b = el('button', { type: 'button', textContent: ch, title: `Insert ${ch}` });
      b.onmousedown = (e) => e.preventDefault(); // keep the text being edited open
      b.onclick = pick(() => insertField(ch));
      return b;
    })),
  ]).flat();
  const iconSections = ICON_GROUPS.map(([group, ids]) => {
    const grid = el('div', { className: 'grid' }, ...ids.map((id) => {
      const ic = ALL_ICONS[id];
      const b = el('button', { type: 'button', title: ic.title, ariaLabel: ic.title }, svgIcon(ic.path, !ic.stroke));
      b.dataset.search = `${ic.title} ${id} ${group}`.toLowerCase();
      b.onclick = pick(() => addIcon(id));
      return b;
    }));
    return el('section', {}, el('h3', { textContent: group }), grid);
  });
  const charSection = el('section', {}, el('h3', { textContent: 'Characters (go into text)' }), ...symbolButtons);
  // Typing narrows the icons down by name ("warn", "recycle", "earth"…).
  const filter = el('input', { type: 'search', placeholder: 'Find a symbol: warning, recycle, earth, wifi…', ariaLabel: 'Find a symbol' });
  filter.oninput = () => {
    const q = filter.value.trim().toLowerCase();
    for (const sec of iconSections) {
      let shown = 0;
      for (const b of sec.querySelectorAll('button')) {
        b.hidden = !!q && !b.dataset.search.includes(q);
        if (!b.hidden) shown++;
      }
      sec.hidden = !shown;
    }
    charSection.hidden = !!q;
  };
  dialog.replaceChildren(
    el('header', {}, el('h2', { textContent: 'Symbols' }), close),
    filter,
    el('p', { className: 'note', textContent: 'Click a symbol to add it to the label, sized like a QR code. Characters (at the '
      + 'end) go into the selected text instead. Brands are trademarks of their owners; sources in Help → Other tools & credits.' }),
    el('div', { className: 'symbol-scroll' }, ...iconSections, charSection),
  );
  if (!dialog.open) dialog.showModal();
  filter.focus();
}

function addQr() {
  const size = round1(Math.min(25, usableMm() * 0.9));
  addItem({ type: 'qr', data: 'https://example.com', ecc: 'M', size, ...placeNew(size) });
}

// A Data Matrix, rectangular (standard sizes, which every reader knows) and
// as high as a QR code would be, so on tape it runs along the label; down a
// portrait page (vertical tape) it is turned a quarter to run down it.
function addDataMatrix() {
  const data = 'ABC-12345';
  const code = encodeDataMatrix(data, { shape: 'rect' });
  const high = round1(Math.min(12, usableMm() * 0.9));
  const size = round1(high * (code.cols / code.rows));
  const item = { type: 'qr', format: 'datamatrix', dmShape: 'rect', dmSize: 'auto', data, size };
  if (growsDown()) addItem({ ...item, rotate: 90, ...placeNew(size, high) });
  else addItem({ ...item, ...placeNew(high, size) });
}

function addBarcode() {
  const textSize = Math.min(3, round1(usableMm() * 0.22));
  const height = Math.max(3, round1(Math.min(15, usableMm() - textSize - 1.2)));
  const total = height + 0.4 + textSize;
  // Too long to go across a portrait page (vertical tape): turned to run down it.
  const turn = growsDown() && usableMm() < 30;
  addItem({
    type: 'barcode', symbology: 'code128', data: 'ABC-12345', module: 0.3, height,
    showText: true, textSize, ...(turn ? { rotate: 90, ...placeNew(30, total) } : placeNew(total, 30)),
  });
}

function describe(item) {
  const warn = shownError(item) ? '⚠ ' : '';
  if (item.type === 'text') return item.text.split('\n')[0] || '(empty)';
  if (item.type === 'image') return `${item.w} mm wide`;
  if (item.type === 'qr') return `${warn}${item.data.split('\n')[0] || '(empty)'}`;
  if (item.type === 'barcode') return `${warn}${SYMBOLOGIES[item.symbology].name}: ${item.data}`;
  if (item.type === 'icon') return `${ALL_ICONS[item.icon]?.title ?? item.icon}`;
  const shape = { rounded: 'rounded ', ellipse: 'ellipse ', line: 'line ' }[item.shape] ?? '';
  return `${shape}${item.w} × ${item.h} mm`;
}

// ---------- the text format bar ----------

// Font, fit, size, bigger/smaller, bold, italic, alignment and turning for
// the selected text, above the label as in DYMO Label. Always shown (greyed
// out with no text selected) so the layout doesn't jump; built per
// selection and kept in step by syncFormatBar() on every redraw.
let formatFor = undefined;
function buildFormatBar() {
  const item = selected();
  const text = item?.type === 'text' ? item : null;
  if (formatFor === (text?.id ?? null) && $('format-bar').childElementCount) return syncFormatBar();
  formatFor = text?.id ?? null;
  const bar = $('format-bar');
  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
  };
  const change = (fn) => () => {
    const it = selected();
    if (it?.type !== 'text') return;
    fn(it);
    undo.checkpoint();
    refresh({ props: true });
  };
  const font = el('select', { ariaLabel: 'Font', title: 'Font' });
  // One size box, as in DYMO Label: Auto sizes the text to fit its box, a
  // number is a set size; the list suggests common ones, any can be typed.
  const size = el('input', { type: 'text', inputMode: 'decimal', ariaLabel: 'Text size (mm), or Auto to fit its box' });
  size.setAttribute('list', 'text-sizes');
  const sizes = el('datalist', { id: 'text-sizes' },
    ...['Auto', 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25].map((v) => new Option(String(v), String(v))));
  // label: a letter (B, I) or an icon's path data.
  const button = (label, title, onClick, cls = '') => {
    const b = el('button', { type: 'button', className: `icon ${cls}`, title, ariaLabel: title });
    if (label.length > 2) b.append(svgIcon(label)); else b.textContent = label;
    b.onclick = change(onClick);
    return b;
  };
  font.onchange = () => {
    if (font.value === LOAD_VALUE) { const it = selected(); fillFontSelect(font, it?.font); loadFonts(); return; }
    change((it) => { it.font = font.value; })();
  };
  size.onchange = change((it) => {
    if (/^\s*a/i.test(size.value)) { if (!it.fit) toggleFit(it, true); } else {
      const v = parseFloat(size.value.replace(',', '.'));
      if (v > 0) { if (it.fit) toggleFit(it, false); it.size = round1(v); }
    }
    size.blur(); // shows the size as set ("Auto", or the number)
  });
  size.onfocus = () => size.select();
  const step = (f) => (it) => {
    if (it.fit) toggleFit(it, false);
    it.size = Math.max(0.5, round1((it.size || 3) * f));
  };
  const turn = (it) => setRotation(it, ((quarterTurns(it) + 1) % 4) * 90);
  bar.replaceChildren(
    font, size, sizes, el('span', { className: 'unit', textContent: 'mm' }),
    button(UI_ICONS.smaller, 'Smaller', step(1 / 1.15)),
    button(UI_ICONS.bigger, 'Bigger', step(1.15)),
    el('span', { className: 'sep' }),
    button('B', 'Bold', (it) => { it.bold = !it.bold; }, 'b'),
    button('I', 'Italic', (it) => { it.italic = !it.italic; }, 'i'),
    el('span', { className: 'sep' }),
    ...[['left', UI_ICONS.alignLeft, 'Align left'], ['center', UI_ICONS.alignCenter, 'Centre'], ['right', UI_ICONS.alignRight, 'Align right']].map(([v, label, title]) => {
      const b = button(label, title, (it) => { it.align = v; });
      b.dataset.align = v;
      return b;
    }),
    el('span', { className: 'sep' }),
    button(UI_ICONS.turn, 'Turn a quarter (for vertical text and cable flags)', turn),
  );
  syncFormatBar();
}

// The format bar's values from the selected text (not the control in use).
function syncFormatBar() {
  const bar = $('format-bar');
  const item = selected();
  const text = item?.type === 'text' ? item : null;
  if ((text?.id ?? null) !== formatFor) { buildFormatBar(); return; }
  bar.classList.toggle('idle', !text);
  for (const c of bar.querySelectorAll('select, input, button')) c.disabled = !text;
  if (!text) return;
  const [font, size] = bar.querySelectorAll('select, input');
  if (document.activeElement !== font) {
    // The usual fonts, plus the text's own if it is another.
    const sig = `${text.font}|${systemFonts()?.length ?? '-'}`;
    if (font.dataset.sig !== sig) { fillFontSelect(font, text.font); font.dataset.sig = sig; }
    selectFont(font, text.font);
  }
  if (document.activeElement !== size) {
    const l = last?.textLayouts[design.items.indexOf(text)];
    size.value = text.fit ? 'Auto' : String(round1(text.size));
    size.title = text.fit
      ? `Auto: sized to fit its box${l ? ` (now ${round1(l.sizeMm)} mm)` : ''}. Type or pick a size to set one.`
      : 'Text size in mm. Auto sizes it to fit a box.';
  }
  for (const b of bar.querySelectorAll('button')) {
    if (b.title === 'Bold') b.setAttribute('aria-pressed', String(!!text.bold));
    if (b.title === 'Italic') b.setAttribute('aria-pressed', String(!!text.italic));
    if (b.dataset.align) b.setAttribute('aria-pressed', String((text.align ?? 'left') === b.dataset.align));
  }
}

// Switches a text between fitted to its box and a fixed size, keeping it
// where it is and the size it shows.
function toggleFit(item, on) {
  const i = design.items.indexOf(item);
  const l = last?.textLayouts[i];
  const slot = last?.slots.find((sl) => sl.lane === last.lanes[i]);
  if (on) {
    // The box is the text's outline as it is now, so nothing moves.
    const b = last?.bounds[i];
    if (b && slot) {
      item.x = round1((b.x - slot.ox) / last.dpmm);
      item.y = round1((b.y - slot.oy) / last.dpmm);
      item.w = round1(b.w / last.dpmm);
      item.h = round1(b.h / last.dpmm);
    } else {
      item.w = item.w ?? 20;
      item.h = item.h ?? 5;
    }
    item.fit = true;
    return;
  }
  if (l && slot && !quarterTurns(item)) {
    item.size = round1(l.sizeMm);
    item.x = round1((l.blockX - slot.ox) / last.dpmm);
    item.y = round1((l.blockY - slot.oy) / last.dpmm);
  }
  item.fit = false;
}

function buildProps() {
  const list = $('item-list');
  list.replaceChildren(...design.items.map((item) => {
    const li = document.createElement('li');
    li.className = item.id === selectedId ? 'selected' : '';
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = isDataMatrix(item) ? 'datamatrix' : item.type;
    const where = mode() === 'separate' && laneCount() > 1 ? `L${laneOf(item) + 1} ` : '';
    const text = document.createElement('span');
    text.className = 'row-text';
    text.textContent = where + describe(item);
    const rowButton = (icon, title, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'icon row-btn';
      b.title = title;
      b.ariaLabel = title;
      b.append(svgIcon(UI_ICONS[icon]));
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      return b;
    };
    li.append(kind, text);
    if (['text', 'image', 'qr', 'barcode'].includes(item.type)) {
      li.append(rowButton('turn', 'Turn a quarter clockwise', () => {
        selectedId = item.id;
        setRotation(item, ((quarterTurns(item) + 1) % 4) * 90);
      }));
    }
    li.append(rowButton('bin', 'Delete this item', () => deleteItem(item)));
    if (!itemVisible(item, mode(), laneCount())) li.classList.add('hidden-item');
    li.onclick = () => { selectedId = item.id; activeLane = laneOf(item); refresh({ props: true }); };
    return li;
  }));
  if (!design.items.length) {
    const li = document.createElement('li');
    li.textContent = 'No items yet. Add text, an image or a box.';
    li.style.cursor = 'default';
    list.append(li);
  }

  const panel = $('item-props');
  const item = selected();
  buildFormatBar();
  panel.replaceChildren();
  if (!item) return;

  const h2 = document.createElement('h2');
  h2.textContent = `${item.type === 'qr' ? codeName(item) : item.type} properties`;
  panel.append(h2);

  const fontField = (it) => {
    const l = document.createElement('label');
    const select = document.createElement('select');
    fillFontSelect(select, it.font);
    l.append('Font', select);
    select.addEventListener('change', () => {
      if (select.value === LOAD_VALUE) { fillFontSelect(select, it.font); loadFonts(); return; }
      it.font = select.value;
      refresh();
    });
    return l;
  };

  const field = (label, key, attrs = {}) => {
    const l = document.createElement('label');
    l.textContent = label;
    let input;
    if (attrs.type === 'textarea') {
      input = document.createElement('textarea');
    } else if (attrs.type === 'select') {
      input = document.createElement('select');
      attrs.choices.forEach(([v, t]) => input.add(new Option(t, v, false, v === item[key])));
    } else {
      input = document.createElement('input');
      Object.assign(input, attrs);
    }
    if (attrs.type === 'checkbox') {
      l.className = 'inline';
      l.textContent = '';
      input.checked = !!item[key];
      l.append(input, ` ${label}`);
    } else {
      if (attrs.type !== 'select') input.value = item[key] ?? '';
      l.append(input);
    }
    input.addEventListener('input', () => {
      const keep = keepImageInPlace(item);
      if (attrs.type === 'checkbox') item[key] = input.checked;
      else if (attrs.type === 'number' || attrs.type === 'range') item[key] = parseFloat(input.value) || 0;
      else item[key] = input.value;
      if (key === 'text') syncFlagText(item);
      keep();
      refresh();
      if (['text', 'w', 'h', 'data', 'symbology', 'ecc'].includes(key)) updateListLabel();
      if (['data', 'symbology', 'ecc', 'size', 'module'].includes(key)) updateCodeInfo();
    });
    return l;
  };
  const num = (label, key, step = 0.1, min) => field(label, key, { type: 'number', step, ...(min != null ? { min } : {}) });
  const pair = (a, b) => {
    const d = document.createElement('div');
    d.className = 'grid2';
    d.append(a, b);
    return d;
  };

  const withPicker = (holder, key) => {
    const d = document.createElement('div');
    d.className = 'with-picker';
    d.append(holder, fieldPicker(item, key, holder));
    return d;
  };
  if (item.type === 'text') {
    panel.append(
      withPicker(field('Text', 'text', { type: 'textarea' }), 'text'),
      fontField(item),
      fitToggle(item),
      ...(item.fit
        ? [pair(num('Box width (mm)', 'w', 0.5, 1), num('Box height (mm)', 'h', 0.5, 1)), fitInfo()]
        : [num('Size (mm)', 'size', 0.1, 0.5)]),
      field('Align', 'align', { type: 'select', choices: [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']] }),
      rotateField(item),
      turnButton(item),
      field('Bold', 'bold', { type: 'checkbox' }),
      field('Italic', 'italic', { type: 'checkbox' }),
    );
  } else if (item.type === 'image') {
    panel.append(
      imagePreview(item),
      maskButton(item),
      num('Width (mm)', 'w', 0.5, 1),
      field('Threshold', 'threshold', { type: 'range', min: 1, max: 254, step: 1 }),
      bloomField(item),
      field('Dither (for photos)', 'dither', { type: 'checkbox' }),
      field('Invert', 'invert', { type: 'checkbox' }),
      field('Box covers the whole picture (don\'t trim)', 'fullBox', { type: 'checkbox' }),
      rotateField(item),
      turnButton(item),
    );
  } else if (item.type === 'qr') {
    // A select whose change shows other fields: the panel is rebuilt.
    const choose = (label, value, choices, onPick) => {
      const select = document.createElement('select');
      choices.forEach(([v, t]) => select.add(new Option(t, v, false, v === value)));
      // The code keeps its height across the tape (its width on a portrait
      // page), so a long thin code doesn't turn into a big square one.
      select.onchange = () => {
        const b = last?.bounds[design.items.indexOf(item)];
        const dots = b && Math.round(portrait() ? b.w : b.h);
        onPick(select.value);
        const code = encodeItem(item).code;
        // Half a dot over, so the whole dots per module round as they should.
        const across = portrait() !== (quarterTurns(item) % 2 === 1) ? code.cols : code.rows;
        if (dots && code) item.size = Math.ceil((((dots + 0.5) / last.dpmm) * Math.max(code.rows, code.cols)) / across * 100) / 100;
        refresh({ props: true });
      };
      const l = document.createElement('label');
      l.append(label, select);
      return l;
    };
    const dm = isDataMatrix(item);
    const shape = item.dmShape ?? 'rect';
    panel.append(
      choose('Kind', dm ? 'datamatrix' : 'qr', [['qr', 'QR code'], ['datamatrix', 'Data Matrix']], (v) => {
        if (v === 'datamatrix') Object.assign(item, { format: 'datamatrix', dmShape: item.dmShape ?? 'rect', dmSize: item.dmSize ?? 'auto' });
        else { delete item.format; item.ecc ??= 'M'; }
      }),
      withPicker(field('Content (text or URL)', 'data', { type: 'textarea' }), 'data'),
      ...(dm ? [
        pair(
          choose('Shape', shape, [['square', 'Square'], ['rect', 'Rectangle'], ['dmre', 'Long rectangle (DMRE)']], (v) => {
            item.dmShape = v;
            item.dmSize = 'auto';
          }),
          choose('Modules', item.dmSize ?? 'auto', [['auto', 'Auto (smallest)'],
            ...dmSizesFor(shape).map((z) => [`${z.rows}x${z.cols}`, `${z.rows} × ${z.cols}${z.dmre ? ' (DMRE)' : ''}`])],
          (v) => { item.dmSize = v; }),
        ),
        num('Size (mm, longer side)', 'size', 0.5, 1),
      ] : [pair(
        num('Size (mm)', 'size', 0.5, 1),
        field('Error correction', 'ecc', { type: 'select', choices: [['L', 'L (7%)'], ['M', 'M (15%)'], ['Q', 'Q (25%)'], ['H', 'H (30%)']] }),
      )]),
      rotateField(item),
      turnButton(item),
      codeInfo(),
    );
  } else if (item.type === 'barcode') {
    panel.append(
      field('Type', 'symbology', { type: 'select', choices: Object.entries(SYMBOLOGIES).map(([id, s]) => [id, s.name]) }),
      withPicker(field('Content', 'data', { type: 'text' }), 'data'),
      pair(num('Bar width (mm)', 'module', 0.05, 0.1), num('Height (mm)', 'height', 0.5, 1)),
      field('Show digits/text', 'showText', { type: 'checkbox' }),
      num('Text size (mm)', 'textSize', 0.1, 0.5),
      rotateField(item),
      turnButton(item),
      codeInfo(),
    );
  } else if (item.type === 'box') {
    const shape = item.shape ?? 'rect';
    panel.append(
      field('Shape', 'shape', { type: 'select', choices: [['rect', 'Rectangle'], ['rounded', 'Rounded rectangle'], ['ellipse', 'Circle / ellipse'], ['line', 'Line']] }),
      pair(num('Width (mm)', 'w', 0.5, 0.5), num('Height (mm)', 'h', 0.5, 0.5)),
      num(shape === 'line' ? 'Thickness (mm)' : 'Line (mm)', 'stroke', 0.1, 0.1),
      ...(shape === 'rounded' ? [num('Corner radius (mm)', 'radius', 0.5, 0)] : []),
      ...(shape === 'line' ? [] : [field('Filled', 'fill', { type: 'checkbox' })]),
    );
  } else if (item.type === 'icon') {
    panel.append(
      field('Symbol', 'icon', { type: 'select', choices: Object.entries(ALL_ICONS).map(([id, ic]) => [id, `${ic.group}: ${ic.title}`]) }),
      num('Size (mm)', 'size', 0.5, 2),
    );
  }
  panel.append(pair(num('X (mm)', 'x'), num('Y (mm)', 'y')));

  const row = document.createElement('div');
  row.className = 'row';
  const btn = (text, fn) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.onclick = fn;
    return b;
  };
  row.append(
    btn('Delete', () => deleteItem(item)),
    btn('Centre across', () => {
      const b = last.bounds[design.items.indexOf(item)];
      if (!b) return;
      // Across the tape/head: horizontal on a portrait page.
      const mg = itemMargins(laneOf(item));
      if (portrait()) {
        const room = pageSize().w - mg.left - mg.right;
        item.x = +(mg.left + (room - b.w / last.dpmm) / 2).toFixed(2);
      } else {
        item.y = +(bandTop() + (usableMm() - b.h / last.dpmm) / 2).toFixed(2);
      }
      refresh({ props: true });
    }),
  );
  if (item.type === 'text' && item.fit) {
    // Size the box to an area given as insets from the label's edges; along
    // a continuous roll only when the label has a set length.
    const fill = (mg) => {
      const page = pageSize();
      if (page.hFixed) {
        item.y = round1(mg.top);
        item.h = round1(page.h - mg.top - mg.bottom);
      }
      if (page.wFixed) {
        item.x = round1(mg.left);
        item.w = round1(page.w - mg.left - mg.right);
      }
      refresh({ props: true });
    };
    // On a round label, the largest box inside the circle (√2 smaller).
    const inCircle = (all) => {
      if (medium().shape !== 'round') return all;
      const mg = evenMargins(all);
      const page = pageSize();
      const dx = ((page.w - mg.left - mg.right) * (1 - Math.SQRT1_2)) / 2;
      const dy = ((page.h - mg.top - mg.bottom) * (1 - Math.SQRT1_2)) / 2;
      return { left: mg.left + dx, right: mg.right + dx, top: mg.top + dy, bottom: mg.bottom + dy };
    };
    row.append(btn('Fill safe area', () => fill(inCircle(itemMargins(laneOf(item))))));
    // Overprint: the whole label the printer can reach, ignoring the safe area.
    row.append(btn('Fill to edge', () => fill(itemEdge(laneOf(item)))));
  } else if (item.type === 'text') {
    // Size the text to fill the label across the tape/head (its width on a
    // portrait page).
    row.append(btn(portrait() ? 'Fill width' : 'Fill height', () => {
      const b = last.bounds[design.items.indexOf(item)];
      if (!b) return;
      const mg = itemMargins(laneOf(item));
      if (portrait()) {
        const room = pageSize().w - mg.left - mg.right;
        item.size = +((room * 0.95) / (b.w / last.dpmm / item.size)).toFixed(2);
        item.x = +(mg.left + room * 0.025).toFixed(2);
      } else {
        item.size = +((usableMm() * 0.95) / (b.h / last.dpmm / item.size)).toFixed(2);
        item.y = +(bandTop() + usableMm() * 0.025).toFixed(2);
      }
      refresh({ props: true });
    }));
  }
  row.append(
    btn('Duplicate', duplicateSelected),
    btn('Bring forward', () => moveItem(item, 1)),
    btn('Send back', () => moveItem(item, -1)),
    btn('Delete', () => deleteItem(item)),
  );
  panel.append(row);
}

// Quarter-turn rotation (e.g. for cable flags). The item turns about its
// centre; a fitted box turns with it, so the text keeps its size.
const ROTATIONS = [[0, 'None'], [90, '90° clockwise'], [180, '180°'], [270, '90° anticlockwise']];
function rotateField(item) {
  const l = document.createElement('label');
  l.textContent = 'Rotate';
  const sel = document.createElement('select');
  const now = quarterTurns(item) * 90;
  ROTATIONS.forEach(([v, t]) => sel.add(new Option(t, String(v), false, v === now)));
  sel.onchange = () => setRotation(item, Number(sel.value));
  l.append(sel);
  return l;
}

// The picture as added, beside how it will print (black and white, from the
// threshold and dither settings), so a picture that comes out blank can be seen.
function imagePreview(item) {
  const wrap = document.createElement('div');
  wrap.className = 'image-preview';
  const original = Object.assign(document.createElement('img'), { src: item.src, alt: 'The picture as added' });
  const printed = document.createElement('canvas');
  printed.setAttribute('role', 'img');
  printed.setAttribute('aria-label', 'The picture as it will print');
  const figure = (el, caption) => {
    const f = document.createElement('figure');
    f.append(el, Object.assign(document.createElement('span'), { textContent: caption }));
    return f;
  };
  wrap.append(figure(original, 'As added'), figure(printed, 'As printed'));
  const draw = () => {
    const w = 120;
    const h = original.naturalWidth ? Math.round((w * original.naturalHeight) / original.naturalWidth) : w;
    printed.width = w;
    printed.height = h;
    const t = thresholdedImage(item, w, h, draw);
    if (t) printed.getContext('2d').drawImage(t, 0, 0);
  };
  original.onload = draw;
  // Follows the sliders and boxes of the panel.
  queueMicrotask(() => wrap.closest('#item-props')?.addEventListener('input', draw));
  return wrap;
}

// "Paint out parts…": draw over what should not print (a background, a
// border, a stray mark); those areas become blank paper before the picture is
// reduced to black and white. Kept as a transparent PNG (item.mask) the size
// of the picture, white where painted.
function maskButton(item) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mask-btn';
  b.textContent = item.mask ? 'Edit painted-out parts…' : 'Paint out parts…';
  b.onclick = () => openMaskEditor(item);
  return b;
}

function openMaskEditor(item) {
  const dialog = $('mask-dialog');
  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
  };
  const img = new Image();
  img.onload = () => {
    const W = img.naturalWidth;
    const H = img.naturalHeight;
    // The mask, at the picture's own size; white where painted out.
    const mask = document.createElement('canvas');
    mask.width = W;
    mask.height = H;
    const mg = mask.getContext('2d');
    const done = () => {
      if (!item.mask) return Promise.resolve();
      return new Promise((r) => { const m = new Image(); m.onload = () => { mg.drawImage(m, 0, 0); r(); }; m.src = item.mask; });
    };
    const view = el('canvas', { width: W, height: H, className: 'mask-view' });
    view.style.touchAction = 'none';
    const vg = view.getContext('2d');
    const paint = () => {
      vg.clearRect(0, 0, W, H);
      vg.fillStyle = '#fff';
      vg.fillRect(0, 0, W, H);
      vg.drawImage(img, 0, 0);
      // Painted-out areas show as translucent red over the picture.
      const tint = document.createElement('canvas');
      tint.width = W;
      tint.height = H;
      const tg = tint.getContext('2d');
      tg.drawImage(mask, 0, 0);
      tg.globalCompositeOperation = 'source-in';
      tg.fillStyle = 'rgba(220, 0, 0, .55)';
      tg.fillRect(0, 0, W, H);
      vg.drawImage(tint, 0, 0);
    };
    let mode = 'erase';
    const size = el('input', { type: 'range', min: 1, max: 100, value: 20, ariaLabel: 'Brush size' });
    const modes = [['erase', 'Paint out'], ['restore', 'Bring back']].map(([v, t]) => {
      const r = el('input', { type: 'radio', name: 'mask-mode', checked: v === mode });
      r.onchange = () => { mode = v; };
      return el('label', { className: 'inline' }, r, ` ${t}`);
    });
    const stroke = (x0, y0, x1, y1) => {
      mg.save();
      mg.globalCompositeOperation = mode === 'erase' ? 'source-over' : 'destination-out';
      mg.strokeStyle = '#fff';
      mg.lineCap = 'round';
      mg.lineJoin = 'round';
      mg.lineWidth = (Number(size.value) / 100) * Math.max(W, H) * 0.25 + 2;
      mg.beginPath();
      mg.moveTo(x0, y0);
      mg.lineTo(x1, y1);
      mg.stroke();
      mg.restore();
      paint();
    };
    let prev = null;
    const at = (e) => {
      const r = view.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
    };
    view.onpointerdown = (e) => {
      view.setPointerCapture(e.pointerId);
      prev = at(e);
      stroke(...prev, ...prev);
    };
    view.onpointermove = (e) => {
      if (!prev) return;
      const p = at(e);
      stroke(...prev, ...p);
      prev = p;
    };
    view.onpointerup = view.onpointercancel = () => { prev = null; };
    const close = el('button', { type: 'button', className: 'close', textContent: '×', ariaLabel: 'Close' });
    close.onclick = () => dialog.close();
    const apply = el('button', { type: 'button', className: 'primary', textContent: 'Done' });
    apply.onclick = () => {
      const keep = keepImageInPlace(item);
      const px = mg.getImageData(0, 0, W, H).data;
      let any = false;
      for (let i = 3; i < px.length; i += 4) if (px[i]) { any = true; break; }
      if (any) item.mask = mask.toDataURL('image/png');
      else delete item.mask;
      keep();
      dialog.close();
      refresh({ props: true });
    };
    const clear = el('button', { type: 'button', textContent: 'Clear all' });
    clear.onclick = () => { mg.clearRect(0, 0, W, H); paint(); };
    const cancel = el('button', { type: 'button', textContent: 'Cancel' });
    cancel.onclick = () => dialog.close();
    dialog.replaceChildren(
      el('header', {}, el('h2', { textContent: 'Paint out parts of the picture' }), close),
      el('p', { className: 'note', textContent: 'Drag over anything that should not print: it turns red and is left blank. '
        + 'The rest is still reduced to black and white by the Threshold.' }),
      el('div', { className: 'mask-tools' }, ...modes, el('label', {}, 'Brush ', size)),
      el('div', { className: 'mask-stage' }, view),
      el('div', { className: 'row' }, apply, clear, cancel),
    );
    done().then(() => { paint(); if (!dialog.open) dialog.showModal(); });
  };
  img.src = item.src;
}

// An image's x, y is the corner of the box around what prints, and that box
// moves when the threshold, bloom or mask change; so the picture stays where
// it is, call this before the change and the result after it.
function keepImageInPlace(item) {
  if (item.type !== 'image') return () => {};
  const off = () => { const g = imageGeometry(item, 1); return [g.b.x - g.ox, g.b.y - g.oy]; };
  const [x0, y0] = off();
  return () => {
    const [x1, y1] = off();
    item.x = round1(item.x - x0 + x1);
    item.y = round1(item.y - y0 + y1);
  };
}

// Bloom: thickens the lines that pass the threshold. The slider is finer at
// the start (its position squared), where a hair's breadth matters.
function bloomField(item) {
  const l = document.createElement('label');
  const out = document.createElement('span');
  const show = () => { out.textContent = ` ${(item.bloom ?? 0).toFixed(2)} mm`; };
  l.append('Bloom: thicken lines', out);
  const input = Object.assign(document.createElement('input'), { type: 'range', min: 0, max: 100, step: 1 });
  input.value = Math.round(Math.sqrt(Math.min(1, item.bloom ?? 0)) * 100);
  input.oninput = () => {
    const keep = keepImageInPlace(item);
    item.bloom = Math.round((input.value / 100) ** 2 * 1000) / 1000;
    keep();
    show();
    refresh();
  };
  show();
  l.append(input);
  return l;
}

// A plain button beside the Rotate menu, so turning is one click.
function turnButton(item) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'turn-btn';
  b.append(svgIcon(UI_ICONS.turn), ' Turn a quarter');
  b.onclick = () => setRotation(item, ((quarterTurns(item) + 1) % 4) * 90);
  return b;
}

function setRotation(item, degrees) {
  const b = last?.bounds[design.items.indexOf(item)];
  const turned = (quarterTurns(item) - degrees / 90) % 2 !== 0;
  item.rotate = degrees;
  if (turned && b) {
    const w = b.w / last.dpmm;
    const h = b.h / last.dpmm;
    const cx = item.x + w / 2;
    const cy = item.y + h / 2;
    if (item.fit) [item.w, item.h] = [item.h, item.w];
    // Turned about its centre, then kept on the label: inside the printable
    // band across, or centred on it when it is longer than the band.
    const mg = itemMargins(laneOf(item));
    const page = pageSize();
    // Down a continuous roll (portrait) there is no bottom to keep inside.
    const room = page.hFixed ? page.h - mg.top - mg.bottom : Infinity;
    const y = cy - w / 2;
    if (item.fit && w > room) {
      // A fitted box shrinks to the band; the text refits.
      item.h = round1(room);
      item.y = round1(mg.top);
    } else {
      item.y = round1(w <= room ? Math.min(Math.max(y, mg.top), mg.top + room - w) : mg.top + (room - w) / 2);
    }
    item.x = round1(Math.max(mg.left, cx - h / 2));
  }
  refresh({ props: true });
}

// "Fit text in box": switching on keeps the text where it is by starting
// from its current bounds.
function fitToggle(item) {
  const l = document.createElement('label');
  l.className = 'inline';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = !!item.fit;
  input.onchange = () => {
    toggleFit(item, input.checked);
    refresh({ props: true });
  };
  l.append(input, ' Auto size: fit the text to its box');
  return l;
}

function fitInfo() {
  const p = document.createElement('p');
  p.id = 'fit-info';
  p.className = 'note';
  return p;
}

function updateFitInfo() {
  const p = $('fit-info');
  const i = design.items.findIndex((it) => it.id === selectedId);
  const l = last?.textLayouts[i];
  if (p && l) p.textContent = `Text size ${l.sizeMm.toFixed(1)} mm. Drag the box's corner handle to resize it.`;
}

// Live encoding details or the error for the selected QR/barcode item.
function codeInfo() {
  const p = document.createElement('p');
  p.id = 'code-info';
  p.className = 'note';
  queueMicrotask(updateCodeInfo);
  return p;
}

function updateCodeInfo() {
  const p = $('code-info');
  const item = selected();
  if (!p || !item) return;
  const err = shownError(item);
  p.classList.toggle('error', !!err);
  if (err) {
    p.textContent = err;
    return;
  }
  const dpmm = model().dpi / 25.4;
  if (isDataMatrix(item)) {
    const i = design.items.indexOf(item);
    const b = last?.bounds[i];
    const code = encodeItem(viewDesign().items[i] ?? item).code;
    if (!b || !code) { p.textContent = ''; return; }
    const m = Math.max(b.w, b.h) / Math.max(code.rows, code.cols) / dpmm;
    const dots = Math.round(m * dpmm);
    p.textContent = `${code.rows} × ${code.cols} modules, ${(b.w / dpmm).toFixed(1)} × ${(b.h / dpmm).toFixed(1)} mm `
      + `(${m.toFixed(2)} mm, ${dots} dot${dots > 1 ? 's' : ''} each). Leave a module or more clear around it.`
      + (m < 0.25 ? ' Modules this small may not scan: make it bigger, or pick fewer modules.' : '')
      + (DM_SIZES.find((z) => z.rows === code.rows && z.cols === code.cols)?.dmre
        ? ' DMRE sizes are newer and some readers can\'t read them: test-scan one before printing many.' : '');
  } else if (item.type === 'qr') {
    const i = design.items.indexOf(item);
    const b = last?.bounds[i];
    p.textContent = b ? `Prints ${(b.w / dpmm).toFixed(1)} mm square. Leave a few mm clear around it for scanning.` : '';
  } else {
    const dots = Math.max(1, Math.round(item.module * dpmm));
    const fine = model().highRes ? barcodeSizing(item) : null;
    const mm = (v) => `${v.toFixed(2)} mm`;
    if (fine && highResJob()) {
      p.textContent = `Bars print ${mm(fine.high)} wide (300 × 600 dpi print quality). Quiet zones are included in the item width.`;
    } else if (fine && Math.abs(fine.standard - fine.asked) / fine.asked > 0.04) {
      p.textContent = `Bars snap to ${mm(fine.standard)} at 300 dpi; set Print quality (Printer panel) to Auto or High `
        + `to print them ${mm(fine.high)} wide.`;
    } else {
      p.textContent = `Bars snap to ${dots} dot${dots > 1 ? 's' : ''} (${mm(dots / dpmm)}). Quiet zones are included in the item width.`;
    }
  }
}

function updateListLabel() {
  // Every row: typing in one flag's text changes the other's too.
  design.items.forEach((it, i) => {
    const text = $('item-list').children[i]?.querySelector('.row-text');
    if (!text) return;
    const where = mode() === 'separate' && laneCount() > 1 ? `L${laneOf(it) + 1} ` : '';
    text.textContent = where + describe(it);
  });
}

function moveItem(item, dir) {
  const i = design.items.indexOf(item);
  const j = i + dir;
  if (j < 0 || j >= design.items.length) return;
  [design.items[i], design.items[j]] = [design.items[j], design.items[i]];
  refresh({ props: true });
}

function deleteItem(item) {
  design.items = design.items.filter((i) => i !== item);
  selectedId = design.items.at(-1)?.id ?? null;
  refresh({ props: true });
}

// ---------- canvas interaction ----------

function canvasPointToMm(e) {
  const r = $('canvas').getBoundingClientRect();
  return { x: (e.clientX - r.left - viewOrigin.x) / zoom, y: (e.clientY - r.top - viewOrigin.y) / zoom };
}

function hitTest(pt) {
  if (!last) return null;
  for (let i = design.items.length - 1; i >= 0; i--) {
    const b = last.bounds[i];
    if (!b) continue;
    const x = pt.x * last.dpmm;
    const y = pt.y * last.dpmm;
    if (x >= b.x - 2 && x <= b.x + b.w + 2 && y >= b.y - 2 && y <= b.y + b.h + 2) return design.items[i];
  }
  return null;
}

function onHandle(e) {
  const item = selected();
  const b = last?.bounds[design.items.indexOf(item)];
  if (!b || !resizable(item)) return null;
  const r = $('canvas').getBoundingClientRect();
  const h = handleRect(b, zoom / last.dpmm);
  const x = e.clientX - r.left - viewOrigin.x;
  const y = e.clientY - r.top - viewOrigin.y;
  const pad = 4;
  return x >= h.x - pad && x <= h.x + h.size + pad && y >= h.y - pad && y <= h.y + h.size + pad ? item : null;
}

// The label of the row under a point (view mm), overprint border
// included, or null outside them.
function slotAt(pt) {
  if (!last) return null;
  const x = pt.x * last.dpmm;
  const y = pt.y * last.dpmm;
  return last.slots.find(({ outer: o }) => x >= o.x && x < o.x + o.w && y >= o.y && y < o.y + o.h) ?? null;
}
// Where an item's label starts in the view, mm.
function labelOrigin(item) {
  const s = last?.slots[laneOf(item)];
  return s ? { x: s.ox / last.dpmm, y: s.oy / last.dpmm } : { x: 0, y: 0 };
}

// On a roll, the label's far end (right, or bottom in portrait) can be
// dragged to make it longer or shorter, as in P-touch Editor: the length
// becomes Fixed. True when the pointer is on that edge.
function lengthGripAt(e) {
  if (!last || medium().lengthDots) return false;
  const pt = canvasPointToMm(e);
  const { width, height } = last.display;
  const [along, across, end, size] = last.portrait
    ? [pt.y, pt.x, height / last.dpmm, width / last.dpmm]
    : [pt.x, pt.y, width / last.dpmm, height / last.dpmm];
  return Math.abs(along - end) * zoom <= 6 && across >= 0 && across <= size;
}

let drag = null;
function onPointerDown(e) {
  const pt = canvasPointToMm(e);
  const handled = onHandle(e);
  if (handled) {
    undo.checkpoint();
    // Resizing by hand ends Auto size (a text's box stays fitted).
    if (handled.type !== 'text') handled.fit = false;
    drag = { item: handled, resize: true };
    if (handled.type === 'image') {
      // How the box (trimmed to the ink, see imageGeometry) grows with the
      // picture's width: roughly box = slope × width + extra, once past its
      // minimum size. Measured at two larger sizes, so the drag can set the
      // width that puts the box's corner under the pointer.
      const size = (w) => { const b = imageGeometry({ ...handled, w }, 1).b; return Math.max(b.w, b.h); };
      const w1 = handled.w * 3;
      const w2 = handled.w * 6;
      const f1 = size(w1);
      const f2 = size(w2);
      drag.slope = (f2 - f1) / (w2 - w1);
      drag.extra = f1 - drag.slope * w1;
    }
    $('canvas').setPointerCapture(e.pointerId);
    return;
  }
  if (lengthGripAt(e)) {
    undo.checkpoint();
    drag = { length: true };
    $('canvas').setPointerCapture(e.pointerId);
    return;
  }
  const item = hitTest(pt);
  const wasSelected = !!item && item.id === selectedId;
  selectedId = item?.id ?? null;
  if (item) {
    undo.checkpoint();
    activeLane = laneOf(item);
    drag = { item, dx: pt.x - item.x, dy: pt.y - item.y, wasSelected, from: pt, moved: false };
    $('canvas').setPointerCapture(e.pointerId);
  } else if (mode() === 'separate') {
    activeLane = slotAt(pt)?.lane ?? activeLane;
  }
  refresh({ props: true });
}

function onPointerMove(e) {
  const canvas = $('canvas');
  if (!drag) {
    canvas.style.cursor = onHandle(e) ? 'nwse-resize' : lengthGripAt(e) ? (last.portrait ? 'ns-resize' : 'ew-resize')
      : hitTest(canvasPointToMm(e)) ? 'move' : 'default';
    return;
  }
  const pt = canvasPointToMm(e);
  if (drag.length) {
    const mm = Math.max(5, Math.round(last.portrait ? pt.y : pt.x));
    if (design.length.mode !== 'fixed' || design.length.mm !== mm) {
      design.length = { ...design.length, mode: 'fixed', mm };
      refresh({ setup: true });
    }
    return;
  }
  const it = drag.item;
  if (drag.resize) {
    const o = labelOrigin(it);
    let w = Math.max(1, round1(pt.x - o.x - it.x));
    const h = Math.max(1, round1(pt.y - o.y - it.y));
    if (it.type === 'image') {
      // The width whose box reaches the pointer, from the growth measured
      // when the drag started. (Not by scaling with the box's size now: the
      // box has a minimum size, so it doesn't grow in step with the picture,
      // and scaling by it ran away.)
      const off = Math.max(pt.x - o.x - it.x, pt.y - o.y - it.y);
      w = Math.min(1000, Math.max(1, round1((off - drag.extra) / Math.max(0.01, drag.slope))));
    }
    RESIZERS[it.type](it, w, h);
    refresh();
    return;
  }
  // A small wobble during a click isn't a drag.
  if (!drag.moved && Math.hypot(pt.x - drag.from.x, pt.y - drag.from.y) * zoom < 3) return;
  drag.moved = true;
  // On Auto length the start margin is a wall (see anchorContent).
  const autoRoll = !medium().lengthDots && design.length.mode !== 'fixed';
  const k = portrait() ? 'y' : 'x';
  const ib = last.bounds[design.items.indexOf(it)];
  const slot = ib && last.slots.find((sl) => sl.lane === laneOf(it));
  const offset = ib && slot ? (k === 'x' ? ib.x - slot.ox : ib.y - slot.oy) / last.dpmm - it[k] : 0;
  const before = { x: it.x, y: it.y };
  it.x = Math.round((pt.x - drag.dx) * 10) / 10;
  it.y = Math.round((pt.y - drag.dy) * 10) / 10;
  // Edges and centres snap to other items and the safe area (Alt: no snapping).
  drag.guides = ib && slot && !e.altKey ? snapItem(it, ib, slot, before) : [];
  if (autoRoll) {
    const anchor = portrait() ? itemMargins().top : itemMargins().left;
    if (it[k] + offset < anchor) it[k] = round1(anchor - offset);
  }
  // With a design per label, dragging an item onto another label moves it there.
  const b = last.bounds[design.items.indexOf(it)];
  if (mode() === 'separate' && b) {
    const o = labelOrigin(it);
    const centre = { x: o.x + it.x + b.w / last.dpmm / 2, y: o.y + it.y + b.h / last.dpmm / 2 };
    const to = slotAt(centre);
    if (to && to.lane !== laneOf(it)) {
      const from = last.slots[laneOf(it)];
      const sx = (from.ox - to.ox) / last.dpmm;
      const sy = (from.oy - to.oy) / last.dpmm;
      it.x = round1(it.x + sx);
      it.y = round1(it.y + sy);
      drag.dx -= sx;
      drag.dy -= sy;
      it.lane = to.lane;
      activeLane = to.lane;
    }
  }
  refresh();
}

// Snapping while dragging: the item's left, centre and right (and top,
// middle and bottom) are pulled onto those of the other items on its label
// and of the safe area when within a few screen pixels. Moves `it` and
// returns the guides to draw: [{ axis: 'x' | 'y', at: mm, lane }].
const SNAP_PX = 6;
function snapItem(it, ib, slot, before) {
  const dpmm = last.dpmm;
  const lane = slot.lane;
  // The item's bounds in label mm, where they are after this move.
  const off = { x: (ib.x - slot.ox) / dpmm - before.x, y: (ib.y - slot.oy) / dpmm - before.y };
  const me = { x: it.x + off.x, y: it.y + off.y, w: ib.w / dpmm, h: ib.h / dpmm };
  const targets = { x: [], y: [] };
  const add = (r) => {
    targets.x.push(r.x, r.x + r.w / 2, r.x + r.w);
    targets.y.push(r.y, r.y + r.h / 2, r.y + r.h);
  };
  design.items.forEach((other, i) => {
    const b = last.bounds[i];
    if (other === it || !b || last.lanes[i] !== lane) return;
    add({ x: (b.x - slot.ox) / dpmm, y: (b.y - slot.oy) / dpmm, w: b.w / dpmm, h: b.h / dpmm });
  });
  // The safe area: along a roll still growing (Auto length) only its start.
  const page = pageSize();
  const mg = itemMargins(lane);
  const safe = { x: mg.left, y: mg.top, w: page.w - mg.left - mg.right, h: page.h - mg.top - mg.bottom };
  const growing = !medium().lengthDots && design.length.mode !== 'fixed';
  targets.x.push(safe.x, ...(growing && !portrait() ? [] : [safe.x + safe.w / 2, safe.x + safe.w]));
  targets.y.push(safe.y, ...(growing && portrait() ? [] : [safe.y + safe.h / 2, safe.y + safe.h]));
  const reach = SNAP_PX / zoom;
  const guides = [];
  for (const [axis, size] of [['x', 'w'], ['y', 'h']]) {
    const mine = [me[axis], me[axis] + me[size] / 2, me[axis] + me[size]];
    let best = null;
    for (const m of mine) {
      for (const t of targets[axis]) {
        const d = t - m;
        if (Math.abs(d) <= reach && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t };
      }
    }
    if (best) {
      it[axis] = Math.round((it[axis] + best.d) * 100) / 100;
      guides.push({ axis, at: best.at, lane });
    }
  }
  return guides;
}

// Clicking text that is already selected (without dragging it) edits it in
// place, as in DYMO Label; the first click selects it.
function onPointerUp() {
  if (!drag) return;
  if (drag.length) {
    drag = null;
    refresh();
    return;
  }
  const { item, wasSelected, moved, resize } = drag;
  drag = null;
  refresh({ props: true });
  if (item.type === 'text' && wasSelected && !moved && !resize) startEdit(item, { selectAll: false });
}

// ---------- in-place text editing ----------

let editing = null;

// selectAll: select the whole text (double-click, Enter) rather than put the
// cursor at the end (a click on selected text).
function startEdit(item, { selectAll = true } = {}) {
  if (editing?.item === item) {
    if (selectAll) editing.ta.select();
    return;
  }
  if (!last?.textLayouts[design.items.indexOf(item)]) return;
  const ta = document.createElement('textarea');
  ta.className = 'inplace';
  ta.value = item.text;
  ta.spellcheck = false;
  ta.setAttribute('aria-label', 'Edit label text');
  $('canvas-wrap').append(ta);
  editing = { item, ta, original: item.text };
  positionEditor();

  ta.addEventListener('input', () => {
    item.text = ta.value;
    syncFlagText(item);
    refresh();
    updateListLabel();
  });
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      item.text = editing.original;
      syncFlagText(item);
      stopEdit();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      stopEdit();
    }
  });
  ta.addEventListener('blur', () => stopEdit());
  ta.focus();
  if (selectAll) ta.select();
  else ta.setSelectionRange(ta.value.length, ta.value.length);
}

// Lays the editor over the text exactly where the renderer put it.
function positionEditor() {
  const { item, ta } = editing;
  const l = last?.textLayouts[design.items.indexOf(item)];
  if (!l) return;
  const scale = zoom / last.dpmm;
  const canvas = $('canvas');
  Object.assign(ta.style, {
    left: `${canvas.offsetLeft + viewOrigin.x + l.blockX * scale - 2}px`,
    top: `${canvas.offsetTop + viewOrigin.y + l.blockY * scale}px`,
    minWidth: `${Math.max(16, l.w * scale)}px`,
    font: `${item.italic ? 'italic ' : ''}${item.bold ? 'bold ' : ''}${l.px * scale}px ${cssFamily(item.font)}`,
    lineHeight: `${l.lineH * scale}px`,
    // Rotated text is edited rotated, turning about the same point.
    transformOrigin: `${l.pivot.x * scale + 2}px ${l.pivot.y * scale}px`,
    transform: l.rotate ? `rotate(${l.rotate}deg)` : '',
    textAlign: item.align || 'left',
  });
}

// Commits the edit; an emptied text item is removed.
function stopEdit() {
  if (!editing) return;
  const { item, ta } = editing;
  editing = null;
  ta.remove();
  if (!String(item.text).trim()) deleteItem(item);
  else refresh({ props: true });
  $('canvas').focus({ preventScroll: true });
}

function onDoubleClick(e) {
  const pt = canvasPointToMm(e);
  const item = hitTest(pt);
  drag = null;
  if (item?.type === 'text') {
    selectedId = item.id;
    startEdit(item);
  } else if (item?.type === 'qr' || item?.type === 'barcode') {
    selectedId = item.id;
    refresh({ props: true });
    const input = $('item-props').querySelector(item.type === 'qr' ? 'textarea' : 'input[type="text"]');
    input?.focus();
    input?.select();
  } else if (!item) {
    // Double-clicking empty label space adds a text item there.
    const slot = slotAt(pt);
    if (!slot || slot.copy) return;
    if (mode() === 'separate') activeLane = slot.lane;
    const size = newTextSize();
    const x = pt.x - slot.ox / last.dpmm;
    const y = pt.y - slot.oy / last.dpmm;
    // On a die-cut label: a fitted box filling the free space clicked in.
    const free = freeAreas(slot.lane).find((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h);
    if (free) design.items.push({ id: uid(), ...fittedText(free), ...(mode() === 'separate' ? { lane: slot.lane } : {}) });
    else design.items.push({
      id: uid(), type: 'text', text: 'Text', font: 'sans-serif', size, bold: false, italic: false, align: 'left',
      x: +Math.max(0, x).toFixed(1), y: +Math.max(0, y - size * 0.6).toFixed(1),
      ...(mode() === 'separate' ? { lane: slot.lane } : {}),
    });
    const created = design.items.at(-1);
    selectedId = created.id;
    buildProps();
    draw();
    startEdit(created);
  }
}

// ---------- copy and paste ----------

const CLIP_TYPE = 'application/x-web-label-items';
let clipboard = null; // { text, items } as last copied here

// Copy/paste act on label items unless the user is typing in a field.
const typingInField = () => {
  const el = document.activeElement;
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

function itemPlainText(item) {
  if (item.type === 'text') return item.text;
  if (item.type === 'qr' || item.type === 'barcode') return item.data;
  return '';
}

function pasteItems(items, offset = 2) {
  if (!items.length) return;
  const lane = mode() === 'separate' ? { lane: currentLane() } : {};
  const copies = items.map((it) => ({ ...structuredClone(it), id: uid(), x: round1(it.x + offset), y: round1(it.y + offset), ...lane }));
  for (const c of copies) delete c.flag; // a copy is its own text, not one of the flag's pair
  design.items.push(...copies);
  selectedId = copies.at(-1).id;
  refresh({ props: true });
}

function duplicateSelected() {
  const item = selected();
  if (item) pasteItems([item]);
}

// The page's own text (a help dialog, or text selected on the page) gets
// the browser's normal copy and paste, not the label's.
const dialogOpen = () => !!document.querySelector('dialog[open]');
const pageTextSelected = () => (window.getSelection()?.toString() ?? '') !== '';

function onCopy(e, cut = false) {
  const item = selected();
  if (typingInField() || editing || !item || dialogOpen() || pageTextSelected()) return;
  e.preventDefault();
  const text = itemPlainText(item);
  clipboard = { text, items: [structuredClone(item)] };
  e.clipboardData.setData('text/plain', text);
  e.clipboardData.setData(CLIP_TYPE, JSON.stringify(clipboard.items));
  if (cut) deleteItem(item);
}

function onPaste(e) {
  if (typingInField() || editing || dialogOpen()) return;
  const data = e.clipboardData;
  e.preventDefault();
  // Our own items (copied in this or another tab of the editor).
  const raw = data.getData(CLIP_TYPE);
  if (raw) {
    try {
      pasteItems(JSON.parse(raw).filter((it) => it && typeof it.type === 'string'));
      return;
    } catch { /* fall through to plain text */ }
  }
  const text = data.getData('text/plain');
  if (clipboard && text === clipboard.text && !data.files.length && ![...data.items].some((i) => i.kind === 'file')) {
    pasteItems(clipboard.items);
    return;
  }
  const image = [...data.files].find((f) => f.type.startsWith('image/'))
    ?? [...data.items].find((i) => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
  if (image) {
    addImage(image);
    return;
  }
  if (text.trim()) {
    const size = newTextSize();
    addItem({
      type: 'text', text: text.replace(/\s+$/, ''), font: 'sans-serif', size, bold: false, italic: false, align: 'left',
      ...placeNew(size * 1.15),
    });
  }
}

// The label at its real size in the panel under the editor (real: CSS px
// per mm), or the panel hidden.
function drawActualPanel(real) {
  const wrap = $('actual-wrap');
  wrap.hidden = !real;
  if (!real) return;
  const { display, dpmm } = last;
  const c = $('actual-canvas');
  const scale = real / dpmm;
  const dpr = window.devicePixelRatio || 1;
  const w = display.width * scale;
  const h = display.height * scale;
  c.style.width = `${w}px`;
  c.style.height = `${h}px`;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  setDotSmoothing(ctx, scale * dpr);
  ctx.clearRect(0, 0, w, h);
  const colors = previewColors();
  // What the label will look like, not the design: just the labels (no
  // liner), and only the ink inside each one's safe area and within the
  // printer's reach. Past the safe area a print may be trimmed by the die
  // cut or not come out at all, so it is left off here: something missing
  // in this view is something to fix before printing.
  const { geo, slots, toDisplay } = last;
  const med = medium();
  const round = med.shape === 'round';
  const radius = (med.cornerMm ?? 0) * real;
  const px = (r) => ({ x: r.x * scale, y: r.y * scale, w: r.w * scale, h: r.h * scale });
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, .25)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = cssColor(colors.paper);
  ctx.beginPath();
  for (const s of slots) {
    const l = px(s.label);
    labelOutline(ctx, l.x, l.y, l.w, l.h, radius, round);
  }
  ctx.fill();
  ctx.restore();
  ctx.save();
  const reach = px(toDisplay({ x: geo.reach.x0, y: geo.reach.y0, w: geo.reach.x1 - geo.reach.x0, h: geo.reach.y1 - geo.reach.y0 }));
  ctx.beginPath();
  ctx.rect(reach.x, reach.y, reach.w, reach.h);
  ctx.clip();
  ctx.beginPath();
  for (const s of slots) {
    // The printer's limits, not the user's margins: those are a choice, not
    // something the printer leaves off.
    const mg = round ? evenMargins(printerMargins(s.lane)) : printerMargins(s.lane);
    const a = px(toDisplay({
      x: mg.left * dpmm, y: s.y + mg.top * dpmm,
      w: geo.length - (mg.left + mg.right) * dpmm, h: geo.labelDots - (mg.top + mg.bottom) * dpmm,
    }));
    labelOutline(ctx, a.x, a.y, a.w, a.h, round ? 0 : Math.max(0, radius - Math.min(mg.left, mg.top) * real), round);
  }
  ctx.clip();
  ctx.drawImage(bitmapToCanvas(display, colors.ink, colors.paper), 0, 0, w, h);
  ctx.restore();
  const calibrated = !!actualPxPerMm();
  const title = $('actual-title');
  title.textContent = calibrated ? 'Actual size' : 'Approximate size: this screen is not calibrated yet';
  title.className = calibrated ? '' : 'estimate';
  $('btn-recalibrate').textContent = calibrated ? 'Recalibrate…' : 'Calibrate…';
}

// The 1:1 button: pressed while the actual-size view is on; dimmed while
// that size is only an estimate.
function updateActualButton() {
  const b = $('zoom-actual');
  const ready = !!actualPxPerMm();
  b.classList.toggle('unset', !ready);
  b.setAttribute('aria-pressed', String(actualSize));
  b.title = ready
    ? 'Actual size: the label at its real size on this screen (right-click to recalibrate)'
    : 'Actual size (approximate until you calibrate this screen with a bank card or a ruler; right-click to calibrate)';
}

// ---------- undo ----------

function updateUndoButtons() {
  $('undo').disabled = !undo.canUndo;
  $('redo').disabled = !undo.canRedo;
}

function applyUndo(state) {
  if (state == null) return;
  stopEdit();
  drag = null;
  design = JSON.parse(state);
  if (!design.items.some((i) => i.id === selectedId)) selectedId = null;
  updateUndoButtons();
  refresh({ setup: true, props: true });
}
const doUndo = () => applyUndo(undo.undo());
const doRedo = () => applyUndo(undo.redo());

// Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y anywhere but in a text field, where the
// browser's own undo applies.
function onUndoKey(e) {
  // Ctrl+S saves to My labels, even while typing, instead of saving the page.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's' && !dialogOpen()) {
    e.preventDefault();
    stopEdit();
    saveToLibrary(false);
    return;
  }
  if (!(e.ctrlKey || e.metaKey) || e.altKey || typingInField() || editing || dialogOpen()) return;
  const key = e.key.toLowerCase();
  if (key === 'z') {
    e.preventDefault();
    if (e.shiftKey) doRedo();
    else doUndo();
  } else if (key === 'y') {
    e.preventDefault();
    doRedo();
  }
}

function onKey(e) {
  const item = selected();
  if (!item) return;
  if (item.type === 'text' && (e.key === 'Enter' || e.key === 'F2') && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    startEdit(item);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    duplicateSelected();
    return;
  }
  const step = e.shiftKey ? 1 : 0.1;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (moves[e.key]) {
    item.x = Math.round((item.x + moves[e.key][0]) * 10) / 10;
    item.y = Math.round((item.y + moves[e.key][1]) * 10) / 10;
    e.preventDefault();
    refresh({ props: true });
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    deleteItem(item);
  }
}

// ---------- wiring ----------

function wire() {
  $('printer').onchange = (e) => {
    design.printer = e.target.value;
    delete design.roll;
    loaded = null;
    keepFitting(() => { design.medium = defaultMedium(model()); });
    disconnect().then(autoConnect);
  };
  $('medium').onchange = (e) => { keepFitting(() => selectMedium(e.target.value)); refresh({ setup: true }); };
  for (const id of ['margin-lr', 'margin-tb']) {
    $(id).oninput = (e) => {
      const key = new Map(marginBoxes()).get(id);
      // An empty box means the default; a number, even 0, is the user's own.
      const v = e.target.value.trim();
      design.margins = { ...design.margins };
      if (v === '') delete design.margins[key];
      else design.margins[key] = Math.max(0, parseFloat(v) || 0);
      refresh();
    };
    $(id).onchange = () => undo.checkpoint();
  }
  $('len-box').onfocus = (e) => e.target.select();
  $('chip-len-auto').onclick = () => $('len-auto').click();
  $('chip-text-auto').onclick = () => {
    const it = selected();
    if (!it) return;
    if (it.type === 'text') toggleFit(it, !it.fit);
    else if (AUTO_SIZED.includes(it.type)) it.fit = !it.fit;
    else return;
    undo.checkpoint();
    refresh({ props: true });
  };
  $('len-auto').onclick = () => {
    if (design.length.mode === 'fixed') design.length.mode = 'auto';
    else design.length = { ...design.length, mode: 'fixed', mm: Math.round(last.geo.length / last.dpmm) };
    undo.checkpoint();
    refresh({ setup: true });
  };
  $('len-box').onchange = (e) => {
    const v = e.target.value;
    if (/^\s*a/i.test(v)) design.length.mode = 'auto';
    else if (parseFloat(v.replace(',', '.')) > 0) design.length = { ...design.length, mode: 'fixed', mm: Math.max(5, round1(parseFloat(v.replace(',', '.')))) };
    e.target.blur();
    undo.checkpoint();
    refresh({ setup: true });
  };
  $('invert').onchange = (e) => { design.invert = e.target.checked; refresh(); };
  $('label-color').onchange = (e) => { design.colors = { ...design.colors, label: e.target.value }; undo.checkpoint(); refresh(); };
  $('ink-color').onchange = (e) => { design.colors = { ...design.colors, ink: e.target.value }; undo.checkpoint(); refresh(); };
  $('btn-detect').onclick = detect;
  // Side panels fold to a strip, remembered on this browser.
  const PANELS_KEY = 'web-label-editor:panels';
  const chevrons = { left: 'M18 17l-5-5 5-5M11 17l-5-5 5-5', right: 'M6 17l5-5-5-5M13 17l5-5-5-5' };
  let hidden = {};
  try { hidden = JSON.parse(localStorage.getItem(PANELS_KEY)) || {}; } catch { /* none saved */ }
  const showPanels = () => {
    for (const t of document.querySelectorAll('.panel-toggle')) {
      const id = t.dataset.panel;
      const off = !!hidden[id];
      $(id).classList.toggle('collapsed', off);
      document.querySelector('.layout').classList.toggle(`hide-${id}`, off);
      // Points the way the panel goes: towards its edge to hide, back to show.
      const towardsEdge = id === 'setup' ? 'left' : 'right';
      const away = towardsEdge === 'left' ? 'right' : 'left';
      t.replaceChildren(svgIcon(chevrons[off ? away : towardsEdge]),
        Object.assign(document.createElement('span'), { className: 'rail-label', textContent: t.dataset.name }));
      t.title = off ? `Show the ${t.dataset.name} panel` : `Hide the ${t.dataset.name} panel for more room`;
      t.setAttribute('aria-label', t.title);
      t.setAttribute('aria-expanded', String(!off));
    }
  };
  for (const t of document.querySelectorAll('.panel-toggle')) {
    t.onclick = () => {
      hidden[t.dataset.panel] = !hidden[t.dataset.panel];
      try { localStorage.setItem(PANELS_KEY, JSON.stringify(hidden)); } catch { /* not saved */ }
      showPanels();
      refresh();
    };
  }
  showPanels();
  // Icons on the buttons that name one (data-icon).
  for (const e of document.querySelectorAll('[data-icon]')) e.prepend(svgIcon(UI_ICONS[e.dataset.icon]));
  $('btn-usb-help').onclick = () => showUsbHelp();
  // The File menu closes after a choice, or a click anywhere else.
  const fileMenu = $('file-menu');
  fileMenu.addEventListener('click', (e) => { if (e.target.closest('.menu-list button')) fileMenu.open = false; });
  document.addEventListener('click', (e) => { if (!fileMenu.contains(e.target)) fileMenu.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') fileMenu.open = false; });
  $('btn-help').onclick = () => showAbout();
  $('btn-shortcuts').onclick = () => showAbout('tips');
  $('btn-contribute').onclick = () => showAbout('about');
  $('link-source').prepend(svgIcon(ALL_ICONS.github.path, true));
  $('btn-print').onclick = print;
  $('btn-png').onclick = downloadPng;

  $('add-text').onclick = addText;
  $('add-image').onclick = () => $('image-file').click();
  $('image-file').onchange = (e) => {
    if (e.target.files[0]) addImage(e.target.files[0]);
    e.target.value = '';
  };
  $('btn-batch').onclick = () => {
    batchOpen = $('data-bar').hidden;
    dataBarKey = '';
    refresh();
    if (batchOpen) $('data-bar').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  $('generic-file').onchange = (e) => {
    if (e.target.files[0]) loadGenericFile(e.target.files[0]);
    e.target.value = '';
  };
  $('data-file').onchange = (e) => {
    if (e.target.files[0]) loadDataFile(e.target.files[0]);
    e.target.value = '';
  };
  $('copies').addEventListener('input', () => { dataBarKey = ''; refresh(); syncCopies(); });
  const shapeMenu = $('shape-menu');
  shapeMenu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-shape]');
    if (!b) return;
    shapeMenu.open = false;
    addShape(b.dataset.shape);
  });
  document.addEventListener('click', (e) => { if (!shapeMenu.contains(e.target)) shapeMenu.open = false; });
  $('add-symbol').onclick = () => openSymbols();
  $('add-flag').onclick = () => openFlagDialog();
  $('add-qr').onclick = addQr;
  $('add-barcode').onclick = addBarcode;
  $('add-datamatrix').onclick = addDataMatrix;
  // Zooming the editor leaves the actual-size panel open; when the editor
  // itself was at real size, zooming leaves real size.
  const zoomBy = (f) => {
    stopEdit();
    if (actualSize && !actualPanel && actualChosen) setActualSize(false);
    zoomFit = false;
    editZoom = Math.min(30, Math.max(1, editZoom * f));
    refresh();
  };
  $('zoom-in').onclick = () => zoomBy(1.25);
  $('zoom-out').onclick = () => zoomBy(1 / 1.25);
  // 1:1 shows or hides the actual-size view (an estimate until the screen
  // is calibrated); calibrating from the panel or a right-click.
  const calibrate = () => openScreenCalibration($('screen-dialog'), {
    onDone: (ok) => { if (ok) setActualSize(true); refresh(); },
  });
  $('zoom-actual').onclick = () => { stopEdit(); setActualSize(!actualSize); refresh(); };
  $('zoom-actual').oncontextmenu = (e) => { e.preventDefault(); calibrate(); };
  $('btn-recalibrate').onclick = calibrate;
  $('btn-hide-actual').onclick = () => { setActualSize(false); refresh(); };
  // Browser zoom or a move to another screen changes devicePixelRatio.
  window.addEventListener('resize', () => { if (actualSize || zoomFit) refresh(); });

  $('btn-export').onclick = () => {
    const first = design.items.find((it) => it.type === 'text')?.text.split('\n')[0];
    const name = fileSafe(labels.get(design.labelId)?.name ?? first ?? 'label');
    labelPng(plainDesign()).then((png) => download(new Blob([png], { type: 'image/png' }), `${name}${PNG_EXT}`));
  };
  $('btn-export-json').onclick = () => {
    const first = design.items.find((it) => it.type === 'text')?.text.split('\n')[0];
    const name = fileSafe(labels.get(design.labelId)?.name ?? first ?? 'label');
    download(new Blob([JSON.stringify(plainDesign(), null, 2)], { type: 'application/json' }), `${name}${JSON_EXT}`);
  };
  $('btn-labels').onclick = () => showLibrary('labels');
  $('btn-history').onclick = () => showLibrary('history');
  $('row-mode').onchange = (e) => {
    if (e.target.value === 'separate') unlinkLanes();
    else setRowMode(e.target.value);
  };
  for (const b of document.querySelectorAll('[data-orient]')) b.onclick = () => setOrientation(b.dataset.orient);
  $('btn-save').onclick = () => saveToLibrary(false);
  $('btn-lib-saveas').onclick = () => saveToLibrary(true);
  $('btn-import').onclick = () => $('import-file').click();
  $('import-file').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const { labels: found, multi } = await readLabels(new Uint8Array(await file.arrayBuffer()), file.name);
      if (multi) {
        // Several labels in one file go to My labels.
        for (const l of found) labels.save({ name: l.name, design: l.design, thumb: thumbnail(l.design) });
        showBanner(`Imported ${found.length} label${found.length === 1 ? '' : 's'} into My labels.`);
        showLibrary('labels');
        return;
      }
      const d = found[0].design;
      design = { ...newDesign(), ...d };
      selectedId = design.items[0]?.id ?? null;
      refresh({ setup: true, props: true });
    } catch (err) {
      showBanner(`Could not open design: ${err.message}`);
    }
  };
  $('btn-new').onclick = () => {
    if (!confirm('Start a new design? The current one will be replaced.')) return;
    design = newDesign();
    fitStarter();
    selectedId = design.items[0].id;
    refresh({ setup: true, props: true });
  };

  const canvas = $('canvas');
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('keydown', onKey);
  document.addEventListener('keydown', onUndoKey, true); // capture: Ctrl+S works in the text editor too
  // Clicks and menu/checkbox changes are separate actions: each starts its
  // own undo step, while typing, nudging and dragging merge.
  document.addEventListener('click', () => undo.checkpoint(), true);
  document.addEventListener('change', () => undo.checkpoint(), true);
  $('undo').onclick = doUndo;
  $('redo').onclick = doRedo;
  updateUndoButtons();
  canvas.addEventListener('dblclick', onDoubleClick);
  document.addEventListener('copy', (e) => onCopy(e));
  document.addEventListener('cut', (e) => onCopy(e, true));
  document.addEventListener('paste', onPaste);

  if (support.usb) {
    navigator.usb.addEventListener('disconnect', (e) => {
      if (transport?.device === e.device) disconnect();
    });
    navigator.usb.addEventListener('connect', () => autoConnect());
  }
}

if (!support.usb && !support.serial) {
  showBanner('This browser cannot talk to printers directly (WebUSB / Web Serial need Chrome, Edge or another Chromium browser). You can still design labels and download them as PNG.');
}

// Offline: the published site caches itself (sw.js) so it opens without a
// network after the first visit, and can be installed as an app. Not on
// plain http (a local copy or development), which has its files already.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('btn-install').hidden = false;
});
$('btn-install').onclick = async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => {});
  installPrompt = null;
  $('btn-install').hidden = true;
};
// ---------- My labels and print history ----------

// A small preview image of a design, for the library and history.
function thumbnail(d) {
  try {
    const m = MODELS[d.printer] ?? model();
    const med = m.media.find((x) => x.id === d.medium) ?? m.media[0];
    const plain = JSON.parse(JSON.stringify(d));
    const { display } = renderView(filledDesign(plain, labelRuns(plain, 1)[0]), m, med);
    const full = bitmapToCanvas(display);
    const scale = Math.min(1, 240 / full.width, 80 / full.height);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(full.width * scale));
    c.height = Math.max(1, Math.round(full.height * scale));
    const ctx = c.getContext('2d');
    ctx.drawImage(full, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  } catch {
    return null;
  }
}

// The label as printed, as a PNG with its design inside (a .labelweb.png).
async function labelPng(d) {
  const m = MODELS[d.printer] ?? model();
  const med = m.media.find((x) => x.id === d.medium) ?? m.media[0];
  const plain = JSON.parse(JSON.stringify(d));
  const { display } = renderView(filledDesign(plain, labelRuns(plain, 1)[0]), m, med);
  const blob = await new Promise((r) => bitmapToCanvas(display).toBlob(r, 'image/png'));
  return embedInPng(new Uint8Array(await blob.arrayBuffer()), JSON.stringify(plain));
}

function describeDesign(d) {
  const m = MODELS[d.printer];
  const med = m?.media.find((x) => x.id === d.medium);
  return [m?.name ?? d.printer, med?.name ?? d.medium].join(' · ');
}

function plainDesign() {
  const { labelId, ...plain } = design;
  return plain;
}

function saveToLibrary(asNew) {
  const existing = !asNew && design.labelId ? labels.get(design.labelId) : null;
  let name = existing?.name;
  if (!existing) {
    const first = design.items.find((it) => it.type === 'text')?.text.split('\n')[0];
    name = prompt('Name for this label', first || 'Label')?.trim();
    if (!name) return;
  }
  try {
    const entry = labels.save({ id: existing?.id, name, design: plainDesign(), thumb: thumbnail(design) });
    design.labelId = entry.id;
    showBanner(existing ? `Saved "${entry.name}".` : `Saved "${entry.name}" to My labels.`);
    refresh({ setup: true });
  } catch (err) {
    showBanner(err.message);
  }
}

function recordPrint(copies) {
  try {
    history.add({ design: plainDesign(), thumb: thumbnail(design), printer: model().name, medium: medium().name, copies });
  } catch { /* history is best effort; the print already went out */ }
}

function showLibrary(tab) {
  openLibrary($('library-dialog'), {
    tab,
    currentLabelId: design.labelId,
    describe: describeDesign,
    download,
    thumbnail,
    labelPng,
    onOpen(d, labelId) {
      design = { ...newDesign(), ...JSON.parse(JSON.stringify(d)) };
      if (labelId) design.labelId = labelId;
      else delete design.labelId;
      selectedId = design.items[0]?.id ?? null;
      const entry = labelId ? labels.get(labelId) : null;
      showBanner(entry ? `Opened "${entry.name}".` : '');
      refresh({ setup: true, props: true });
    },
    onChanged() {
      if (design.labelId && !labels.get(design.labelId)) delete design.labelId;
      refresh({ setup: true });
    },
  });
}

function showAbout(tab) {
  openAbout($('about-dialog'), { models: MODELS, tab, canPrint: support.usb || support.serial, onConnectHelp: () => showUsbHelp() });
}

// Welcome page on the first visit.
const WELCOMED_KEY = 'web-label-editor:welcomed';
function welcomeOnce() {
  try {
    if (localStorage.getItem(WELCOMED_KEY)) return;
    localStorage.setItem(WELCOMED_KEY, '1');
  } catch {
    return; // storage unavailable: don't nag on every load
  }
  showAbout('welcome');
}

wire();
if (startedNew) fitStarter();
refresh({ setup: true, props: true });
welcomeOnce();
autoConnect();
// Fonts the person already allowed on an earlier visit come back quietly.
restoreSystemFonts().then((f) => { if (f) refresh({ props: true }); });
