// SPDX-License-Identifier: GPL-3.0-or-later
// Printer compatibility, generated from the models so the README table and
// the in-app help never disagree with the code. Supported devices and their
// status come from MODELS (each model's `devices`); devices not supported yet
// are listed here.
//
// Update the README table with:  npm run docs

import { REPO_URL } from './report.js';

export const PRINTER_REPORT_URL = `${REPO_URL}/issues/new?template=printer-report.yml`;
export const LABEL_REQUEST_URL = `${REPO_URL}/issues/new?template=label-request.yml`;

export const UNIMPLEMENTED = [
  { brand: 'DYMO', name: 'DYMO LabelManager PnP / 280 / 420P / 500TS (D1 tape label makers)', protocol: 'DYMO LabelManager', why: 'DYMO\'s tape label makers, like P-touch. Different protocol, and some first appear as a USB drive; Labelle supports them.' },
  { brand: 'Brother P-touch', name: 'Brother PT-P900 / P900W / P950NW', protocol: 'Brother P-touch raster', why: '360 dpi with a 560-dot head; needs its own tape table.' },
  { brand: 'Brother P-touch', name: 'Brother PT-P300BT', protocol: 'Brother PT-P300BT (BLE)', why: 'Bluetooth Low Energy only.' },
];

// Printers that only print on their maker's labels: they read a chip in
// each roll or cartridge and refuse anything without one. Listed in the
// table (⛔) so they are seen before buying; not supported.
export const LOCKED = [
  { brand: 'DYMO', name: 'DYMO LabelWriter 550 / 550 Turbo / 5XL', why: 'DYMO labels only (chip in each roll). The 450 and earlier take any compatible labels.' },
];
// The hover on ⛔, and the note under the table.
export const LOCKED_NOTE = 'Locked labels: the printer reads a chip in each label roll and won\'t print on labels without one, '
  + 'so only the maker\'s own labels work. Not supported here.';
// Others with chipped supplies, not otherwise in the table.
export const LOCKED_ELSEWHERE = 'Also chip-locked, for anyone choosing a printer: Brady BMP21 family and M210 / M211 '
  + '(cartridges carry a "smart cell" chip; Brady says non-Brady cartridges give an "Insert labels" error), and NIIMBOT '
  + '(rolls carry an RFID chip; some models are reported to refuse rolls without one).';

export const STATUS_LABEL = {
  tested: '✅ Tested',
  experimental: '🧪 Experimental',
  unimplemented: '⬜ Unimplemented',
  locked: '⛔ Locked labels',
};

// The status as shown: "✅ Tested", and when the device records `testedBy`
// ({ by, ref }), whose claim it is and the issue or pull request
// it was made in. That is their
// declaration, not a test the maintainers repeated.
export function claimText(r, markdown = false) {
  const t = r.testedBy;
  if (!t) return '';
  const ref = t.ref ? (markdown ? ` [#${t.ref}](${REPO_URL}/issues/${t.ref})` : ` #${t.ref}`) : '';
  return `claimed by ${t.by}${ref}`;
}

export function statusText(r, markdown = false) {
  // GitHub shows a link's title on hover.
  if (r.status === 'locked' && markdown) return `[${STATUS_LABEL.locked}](#printers "${LOCKED_NOTE.replace(/"/g, '&quot;')}")`;
  const claim = claimText(r, markdown);
  return claim ? `${STATUS_LABEL[r.status]} (${claim})` : STATUS_LABEL[r.status];
}

// Credit for who added a model: { by, pr, from } on the model (`by` the
// person whose pull request added it, `pr` its number, `from` whose work
// the protocol is taken from). Blank where not recorded.
export function creditText(r, markdown = false) {
  const c = r.contributor;
  if (!c) return '';
  const pr = c.pr ? (markdown ? `[#${c.pr}](${REPO_URL}/pull/${c.pr})` : `#${c.pr}`) : '';
  return [c.by && `${c.by}${pr ? ` (${pr})` : ''}`, c.from && `protocol from ${c.from}`].filter(Boolean).join('; ');
}

const FAMILY_MEDIA = {
  'dymo-lw': 'LabelWriter labels',
  'brother-pt': 'TZe tape',
  'brother-ql': 'DK rolls and labels',
  'casio-kl': 'XR tape',
  'casio-kp': 'KP roll',
  generic: 'Any size you enter',
};

function mediaSummary(model) {
  const widths = model.media.map((m) => m.widthMm).filter(Number.isFinite);
  if (!widths.length || model.custom) return FAMILY_MEDIA[model.family] ?? '';
  const max = Math.max(...widths);
  return `${FAMILY_MEDIA[model.family]}, up to ${Math.round(max)} mm`;
}

function connection(model) {
  return model.transports.includes('serial') ? 'USB, Bluetooth' : 'USB';
}

// Rows in display order: brands as they appear in MODELS, supported devices
// first, then unimplemented ones.
export function compatRows(models) {
  const rows = [];
  const brands = [...new Set(Object.values(models).map((m) => m.brand))];
  for (const brand of brands) {
    for (const model of Object.values(models).filter((m) => m.brand === brand)) {
      for (const d of model.devices) {
        rows.push({
          brand, name: d.name, status: d.status, testedBy: d.testedBy, contributor: model.contributor, protocol: model.protocol ?? '', connection: d.connection ?? connection(model),
          media: d.note ? `${mediaSummary(model)}; ${d.note}` : mediaSummary(model),
        });
      }
    }
    for (const u of UNIMPLEMENTED.filter((x) => x.brand === brand)) {
      rows.push({ brand, name: u.name, status: 'unimplemented', protocol: u.protocol ?? '', connection: '', media: u.why });
    }
    for (const u of LOCKED.filter((x) => x.brand === brand)) {
      rows.push({ brand, name: u.name, status: 'locked', protocol: '', connection: '', media: u.why });
    }
  }
  return rows;
}

export function compatMarkdown(models) {
  const lines = [
    '| Printer | Status | Protocol | Connection | Labels / notes | Contributed by |',
    '|---|---|---|---|---|---|',
    ...compatRows(models).map((r) => `| ${r.name} | ${statusText(r, true)} | ${r.protocol} | ${r.connection} | ${r.media} | ${creditText(r, true)} |`),
  ];
  return [
    ...lines,
    '',
    `**Tried a printer?** [Report how it went](${PRINTER_REPORT_URL}), whether it worked or not: reports are how`,
    `printers move from 🧪 to ✅. **Missing a label or tape size?** [Request it](${LABEL_REQUEST_URL}).`,
    'The app links to these forms pre-filled with your printer, label, OS and browser.',
    '',
    '✅ **Tested**: printed on real hardware (where a name is given, that is who claims it, in the issue or pull request linked; we have not repeated the test). 🧪 **Experimental**: uses a protocol path checked against a',
    'reference implementation, but nobody has printed on that model with this app yet.',
    '⬜ **Unimplemented**: not supported yet.',
    `⛔ **${LOCKED_NOTE.replace(/^Locked labels: t/, 'Locked labels**: t')}`,
    '',
    LOCKED_ELSEWHERE,
  ].join('\n');
}
