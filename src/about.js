// SPDX-License-Identifier: GPL-3.0-or-later
// Welcome / help pages shown in a dialog: what this is, how to start, the
// printer compatibility table (generated from the models, like the README)
// and tips. Shown once on the first visit and from the Help button.
import { compatRows, NOT_PLANNED, STATUS_LABEL, claimText, creditText } from './compat.js';
import { REPO_URL, printerReportUrl, labelRequestUrl } from './report.js';
import { OTHER_TOOLS, OTHER_TOOLS_INTRO, AIMS, LOOK_ELSEWHERE, AI_TAG, AI_NOTE } from './others.js';
import { CREDITS, CREDITS_INTRO } from './credits.js';

export { REPO_URL };

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  Object.assign(e, attrs);
  e.append(...children.filter((c) => c != null));
  return e;
}
const p = (...c) => el('p', {}, ...c);
const b = (text) => el('strong', { textContent: text });
const li = (...c) => el('li', {}, ...c);
const link = (href, text) => el('a', { href, textContent: text, target: '_blank', rel: 'noopener' });

// The first thing a new user sees: three steps, and nothing else they must
// read. Why and how it is built are on the About tab.
function welcome(go, canPrint = true) {
  const linkTo = (tab, text) => {
    const a = el('button', { type: 'button', className: 'linklike', textContent: text });
    a.onclick = () => go(tab);
    return a;
  };
  return [
    p('Design labels and print them ', b('straight from your browser'), ' to DYMO LabelWriter and Brother P-touch / QL '
      + 'label printers. Nothing to install.'),
    el('ol', { className: 'start' },
      li(b('Pick your printer and label'), ' in the Printer panel. See ', linkTo('printers', 'which printers work'), '.'),
      li(b('Click the text on the label and type.'), ' It sizes itself to fit. Use ', b('Text'), ', ', b('QR code'),
        ' and the rest above the label to add more.'),
      li(b('Print'), '. The first time, the browser asks which printer to use (or use ', b('Connect'),
        ' in the Printer panel). If the browser is refused access, the app explains the one-time fix for your system.')),
    canPrint ? null : p(el('strong', { className: 'warn', textContent: 'This browser can\'t reach printers.' }),
      ' Open this page in Chromium, Chrome or Edge to print; Firefox and Safari have no WebUSB or Web Serial. '
      + 'You can design here and download a PNG.'),
    p('The panel under the label shows it at ', b('its real size'), ': calibrate once with a bank card, then hold up '
      + 'the thing it goes on. More in ', linkTo('tips', 'Tips'), '.'),
    p('Free software, written in the open: ', link(REPO_URL, 'the source code'), ' is on GitHub, and developers are welcome to '
      + 'send improvements (', link(`${REPO_URL}/blob/main/docs/UX-CHECKLIST.md`, 'keeping it easy to use'), ' and ',
    link(`${REPO_URL}/blob/main/docs/MAINTAINING.md`, 'adding printers and labels'), ' have guides). Everyone can ',
    link(`${REPO_URL}/issues`, 'report a problem or an idea'), '.'),
    p(el('small', {}, 'Printing needs Chrome, Edge or another Chromium browser on desktop or Android; elsewhere you can '
      + 'still design and Download PNG. Works offline once opened: install it from File, or download a copy for a '
      + 'computer without internet (File → Download for offline use).')),
  ];
}

// Why this exists and what it holds to.
function about(go) {
  const othersLink = el('button', { type: 'button', className: 'linklike', textContent: 'Other tools' });
  othersLink.onclick = () => go('others');
  return [
    p(b('Why:'), ' the makers\' own label editors don\'t run on Linux, and the Linux tools that exist don\'t handle '
      + 'continuous rolls or auto-sizing text well. Linux users shouldn\'t be second-class citizens with label printers; a '
      + 'web page that talks to the printer directly works the same everywhere.'),
    el('h3', { textContent: 'Contribute' }),
    p('The source is on ', link(REPO_URL, 'GitHub'), ' (GPL-3.0). Developers can send improvements directly: ',
      link(`${REPO_URL}/blob/main/docs/UX-CHECKLIST.md`, 'the UX checklist'), ' says how to keep it easy to use, ',
      link(`${REPO_URL}/blob/main/docs/MAINTAINING.md`, 'the maintainer guide'), ' how printers and labels get added, and ',
      link(`${REPO_URL}/blob/main/docs/PRINT-SERVER-API.md`, 'the print server API'), ' how another server can host the editor. '
      + 'No code needed to help: ', link(`${REPO_URL}/issues`, 'report a problem or an idea'),
      ', or send in a printer report from the app (Generate report) to get your printer its own entry.'),
    el('h3', { textContent: 'Philosophy' }),
    p(b('Ease of use over features.'), ' Making a label should be quick and obvious: click the text and type, it fits '
      + 'its box, the preview is what prints, and the printer just works. A feature earns its place only if it doesn\'t '
      + 'make that harder.'),
    p(b('Reuse what commercial label software learned the hard way:'), ' editing text on the label, text that shrinks '
      + 'to fit, a canvas at the real label size with the unprintable edges shown, labels picked from a list, quick '
      + 'reprints and undo. Where they got it right, copy it.'),
    el('ul', {},
      li(b('Modelled on the original DYMO Label software'), ' (not DYMO Connect): editing text right on the label, a '
        + 'preview that shows exactly what will print, copy and paste between labels, and above all ',
      b('text that sizes itself to fit'), '. Too many label editors leave you guessing, and text gets cut off.'),
      li(b('Continuous rolls are the normal case.'), ' A label is as long as its content unless you say otherwise.'),
      li(b('What you see is what prints, at the size it prints.'), ' The preview is the exact dots the printer will burn, '
        + 'and the panel under it shows them at real size once your screen is calibrated. Hatched: the printer cannot '
        + 'reach. Dashed: the safe area; going past it, even onto the liner, is allowed. You decide.'),
      li(b('Print directly.'), ' The page talks to the printer over USB or Bluetooth itself, the same on Linux, Windows, '
        + 'macOS and ChromeOS.'),
      li(b('Measure, don\'t guess.'), ' Test prints and per-roll calibration correct for your printer and your label '
        + 'stock, including third-party rolls.'),
      li(b('Never lose work.'), ' Undo and redo cover every change, and switching how a row is filled hides a label\'s '
        + 'design rather than deleting it.'),
      li(b('Nothing leaves your computer.'), ' It is a static page: designs stay in your browser unless you save them '
        + 'to a file.'),
      li(b('Say when another tool fits better.'), ' See ', othersLink, '.')),
  ];
}

function printers(models) {
  const rows = compatRows(models);
  // Who added a printer and who says it works go under the name and the
  // status, small, so the table keeps five columns.
  const sub = (text) => (text ? el('div', { className: 'credit', textContent: text }) : null);
  const heads = ['Printer', 'Status', 'Protocol', 'Connection', 'Labels / notes'];
  const cell = (label, ...kids) => {
    const td = el('td', {}, ...kids.filter(Boolean));
    td.setAttribute('data-label', label);
    return td;
  };
  const table = el('table', { className: 'compat' },
    el('thead', {}, el('tr', {}, ...heads.map((h) => el('th', { textContent: h })))),
    el('tbody', {}, ...rows.map((r) => el('tr', { className: r.status },
      cell(heads[0], r.name, sub(creditText(r) && `Added by ${creditText(r)}`)),
      cell(heads[1], STATUS_LABEL[r.status], sub(claimText(r))),
      cell(heads[2], r.protocol),
      cell(heads[3], r.connection),
      cell(heads[4], r.media),
    ))));
  return [
    el('div', { className: 'table-scroll' }, table),
    p(b('Tried a printer?'), ' ', link(printerReportUrl({ printer: '' }), 'Report how it went'), ', whether it worked or not: '
      + 'reports are how printers move from 🧪 to ✅. ', b('Missing a label or tape size?'), ' ',
    link(labelRequestUrl({ printer: '' }), 'Request it'), '.'),
    p(b('✅ Tested'), ': printed on real hardware. ', b('🧪 Experimental'), ': the protocol is checked against a reference '
      + 'implementation, but nobody has printed on that model with this app yet. ', b('⬜ Unimplemented'), ': not supported yet.'),
    ...NOT_PLANNED.map((n) => p(b(n.name), `: not planned. ${n.why}`)),
  ];
}

function tips() {
  return [
    el('h3', { textContent: 'Keyboard' }),
    el('ul', {},
      li(b('Drag'), ': items snap to the edges and centres of other items and of the safe area (pink guides); hold ',
        b('Alt'), ' to place freely.'),
      li(b('Ctrl+C / Ctrl+X / Ctrl+V'), ': copy, cut, paste items. Paste text or images from other apps too.'),
      li(b('Ctrl+D'), ': duplicate. ', b('Delete'), ': remove. ', b('Arrows'), ': nudge 0.1 mm (Shift: 1 mm).'),
      li(b('Ctrl+S'), ': save to My labels.'),
      li(b('Ctrl+Z'), ': undo. ', b('Ctrl+Shift+Z'), ' or ', b('Ctrl+Y'), ': redo (also the ↶ ↷ buttons).'),
      li(b('Click'), ' selected text, double-click it, or press ', b('Enter'), ' / ', b('F2'), ' to edit it on the label; '
        + 'double-click empty space to add text.')),
    el('h3', { textContent: 'Layout' }),
    el('ul', {},
      li(b('Hatched border'), ': where the printer cannot put ink at all. Anything there is cut off and flagged; '
        + 'text counts where its letters are, not the blank space a font keeps above and below them.'),
      li(b('Dashed line'), ': the safe area. Past it, a print may be trimmed by the die cut or not come out the same '
        + 'every time: flagged in amber, and left off the actual-size panel. The tan band is the backing paper; the '
        + 'head does not print on it.'),
      li(b('Portrait'), ' (▭ ▯ in the toolbar) lets you design the label standing upright; it is turned for printing. '
        + 'On tape it grows downwards with the content.'),
      li(b('Actual size'), ': the panel under the editor shows the label at its real size; until you calibrate your '
        + 'screen (Calibrate…, with a bank card or a ruler) it is an estimate. It shows only what lands inside the safe '
        + 'area, so anything cut off there may be trimmed or not print. 1:1 or Hide turns it off.'),
      li(b('The faded stub'), ' past one end of the label is the rest of the roll, still in the printer; its arrow shows '
        + 'which way the label moves out.'),
      li(b('Ruler marks'), ': the arrow is the end that comes out of the printer first, ✂ where it is cut, » where a '
        + 'continuous label grows.'),
      li(b('Custom size…'), ' (LabelWriter and Brother QL, last in Media): any label size, die-cut or continuous, '
        + 'rectangular or round, for third-party rolls. Generate report turns it into a request to add it to the list.'),
      li(b('Print quality'), ' (DYMO LabelWriter, most Brother QL): High prints 300 × 600 dpi, twice as fine along '
        + 'the label, so barcode bars come out at the width asked for and text is smoother; Auto does this only for '
        + 'barcodes. QR codes don\'t gain from it.'),
      li(b('Rotate'), ' turns text in quarter turns, for cable flags and vertical text; a fitted box turns with it '
        + 'and its text refits.'),
      li('On a die-cut label, new text (', b('Text'), ' or a double-click) is a box that fills the free space and '
        + 'sizes its text to fit; on tape and rolls it has a set size, and the label grows with it.'),
      li(b('Auto size'), ' (the size box\'s Auto, or the chip by the text) picks the largest size that fits its box; ', b('Fill safe area'), ' makes the box '
        + 'cover the safe area, ', b('Fill to edge'), ' the whole label. Drag the corner handle to resize.'),
      li(b('Two labels per row'), ' (e.g. DYMO 30333): the preview shows the whole row. Choose the same design on '
        + 'all, a different design on each (click a label to add to it, drag items between them), or one at a time. '
        + 'The 🔓 Edit separately button on the dimmed copy unlinks it, starting from a copy of label 1.'),
      li(b('Length'), ' (toolbar, on rolls and tape): Auto ends the label one margin after the last item, so it grows as you '
        + 'add or move things along, which saves tape when the text varies. Type a length, or drag the label\'s right end, when labels '
        + 'must all match (drawer fronts, a batch).'),
      li('The ', b('★'), ' beside the Model and Media menus makes the current choice a favourite, listed at the top of the menu.'),
      li(b('Margins'), ' (under Label: left & right, top & bottom) keep space clear from the edges (tape and rolls: 3 mm at each end unless you set your own): the guide, ',
        b('Fill safe area'), ' and new items keep inside them, and an Auto-length label grows to keep them.'),
      li('The small ', b('Auto length'), ' and ', b('Auto size'), ' buttons on the label switch those on and off. A QR code, '
        + 'barcode, symbol or image on Auto size fills the label across and follows it when the tape or margins change.'),
      li(b('Rulers'), ' measure from the label\'s starting edge and from each label\'s top, and mark the selected item.')),
    el('h3', { textContent: 'Batches: data, numbers and dates' }),
    el('ul', {},
      li(b('Batch…'), ' (top bar, next to Copies) opens the Batch panel under the label, in three steps: open a data file, paste data or try the example '
        + '(optional), click the fields to put on the label, then check each label and print.'),
      li(b('Data files'), ': a CSV, the first Markdown table in a file, JSON (a list of records) or a GNU recfile. '
        + 'Its column names become fields, e.g. ', b('{{Name}}'), '; Print makes one label per row (times Copies).'),
      li(b('Paste data…'), ' takes cells copied from a spreadsheet, or a plain list such as serial numbers, one per line. '
        + 'Without column names the columns are ', b('{{A}}'), ', ', b('{{B}}'), '…; untick ', b('First row has the column names'),
        ' if the first row was taken for names by mistake. ', b('Try an example'), ' shows example data in each format the app reads.'),
      li('Fields are just text in braces, so you can also type them in any text, QR code or barcode (or use ',
        b('Insert field'), ' under its content): ', b('{{n}}'), ' is a counter, ', b('{{date}}'), ' and ', b('{{time}}'),
        ' are when you print.'),
      li('The bar under the label steps through the labels (◀ ▶) so you can check each one fits, and ',
        b('Choose rows'), ' picks which rows print; click a row to show it.'),
      li('The counter has a start, a step and a number of digits (3 digits: 001, 002…). After a print it carries on '
        + 'from the next number. Without data, Copies says how many numbered labels to print.'),
      li('The data is saved with the label, so a label in ', b('My labels'), ' with fields is a template for the next '
        + 'batch: open it, use Replace… for new data, print.')),
    el('h3', { textContent: 'Cable flags' }),
    el('ol', {},
      li(b('Flag'), ' (toolbar) asks for the text, the cable\'s diameter and the flag length, and lays out the label: '
        + 'the same text on two equal flags, with π × the diameter left blank in the middle to wrap round the cable '
        + '(e.g. 30 mm flags on a 6 mm cable: 2 × 30 + 3.14 × 6 ≈ 79 mm).'),
      li('Pick a type from the pictures: text ', b('along'), ' the flag, turned ', b('across'), ' it for a short flag, or '
        + b('round the cable'), ': no flag, just a band once round the cable with the text turned and repeated so a copy '
        + 'faces every way.'),
      li('Edit any of the texts and the others follow; press Flag again to change any setting.'),
      li('Print, wrap the middle round the cable and press the flags back to back: both sides read the right way up. '
        + 'Flexible ID tape holds best.')),
    el('h3', { textContent: 'Calibration and rolls' }),
    el('ul', {},
      li('Print the ', b('Grid'), ' test. ', b('X'), ' (along the feed) is numbered from the end that comes out first, ',
        b('Y'), ' (across) from the top edge; each numbered line should sit that many mm from its edge. If X line n is at '
        + 'n + d mm, set ', b('Feed X'), ' to −d; a Y line gives ', b('Across Y'), ' the same way.'),
      li(b('Save as roll…'), ' stores a calibration for one roll (handy for third-party labels) with a short ID to write '
        + 'on it. Its calibration code sets the roll up on another computer.')),
    el('h3', { textContent: 'Printers on the network' }),
    el('ul', {},
      li(b('Printer on Wi-Fi or Ethernet?'), ' Browsers can\'t reach it themselves: a small print server, part of File → Download '
        + 'for offline use, passes labels on to it. ', link(`${REPO_URL}#sharing-a-printer-on-the-network`, 'How to set it up'), '.')),
    el('h3', { textContent: 'Your designs' }),
    p(b('My labels'), ' keeps your saved labels: open one, use it as a template for a new label, download them '
      + '(one .labelweb.png each, or all in a zip) or import them. ', b('History'), ' lists what you printed, so you '
      + 'can reprint it. They and the current design are kept in this browser; use ',
    b('File'), ' → ', b('Save to a file…'), ' / ', b('Open from a file…'), ' for copies you can back up or share. Source code, issues and the full '
      + 'guide: ', link(REPO_URL, 'GitHub'), '.'),
  ];
}

// Text with **bold** runs, as in the shared README wording.
function rich(text) {
  return text.split('**').map((part, i) => (i % 2 ? b(part) : part));
}

function others() {
  return [
    el('h3', { textContent: 'Who this editor is for' }),
    el('ul', {}, ...AIMS.map((a) => li(...rich(a)))),
    p('Another tool may suit you better if:'),
    el('ul', {}, ...LOOK_ELSEWHERE.map(([need, name, url]) => li(`${need}: try `, link(url, name), '.'))),
    el('h3', { textContent: 'Other tools' }),
    p(OTHER_TOOLS_INTRO),
    p(AI_NOTE),
    ...OTHER_TOOLS.flatMap(({ group, tools }) => [
      el('h3', { textContent: group }),
      el('ul', {}, ...tools.map(([name, href, what, flags]) => li(href ? link(href, name) : b(name),
        flags?.ai ? ` (${AI_TAG})` : '', `: ${what}`))),
    ]),
    el('h3', { textContent: 'Credits' }),
    p(CREDITS_INTRO),
    ...CREDITS.flatMap(({ group, items }) => [
      p(b(group)),
      el('ul', {}, ...items.map(([name, href, what]) => li(href ? link(href, name) : b(name), `: ${what}`))),
    ]),
  ];
}

const TABS = [['welcome', 'Welcome'], ['printers', 'Printers'], ['tips', 'Tips'], ['about', 'About'], ['others', 'Other tools & credits'], ['connect', 'Connecting']];

// ctx: { models, tab, onConnectHelp }
export function openAbout(dialog, ctx) {
  let tab = ctx.tab ?? 'welcome';
  const render = () => {
    const go = (t) => {
      if (t === 'connect') {
        dialog.close();
        ctx.onConnectHelp();
        return;
      }
      tab = t;
      render();
    };
    const tabs = el('div', { className: 'tabs', role: 'tablist' }, ...TABS.map(([id, name]) => {
      const t = el('button', { type: 'button', textContent: name, className: id === tab ? 'tab active' : 'tab' });
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(id === tab));
      t.onclick = () => go(id);
      return t;
    }));
    const close = el('button', { type: 'button', className: 'close', textContent: '×', ariaLabel: 'Close' });
    close.onclick = () => dialog.close();
    const done = el('button', { type: 'button', className: 'primary', textContent: tab === 'welcome' ? 'Start designing' : 'Close' });
    done.onclick = () => dialog.close();
    const body = { welcome: () => welcome(go, ctx.canPrint !== false), printers: () => printers(ctx.models), tips, about: () => about(go), others }[tab]();
    dialog.replaceChildren(
      el('header', {}, el('h2', { textContent: 'Web Label Editor' }), close),
      tabs,
      el('div', { className: 'about-body' }, ...body),
      el('div', { className: 'row' }, done),
    );
  };
  render();
  if (!dialog.open) dialog.showModal();
}
