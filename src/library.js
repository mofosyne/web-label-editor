// SPDX-License-Identifier: GPL-3.0-or-later
// "My labels" (named saved designs, also used as templates) and the print
// history, kept in this browser. Each entry stores the design and a small
// thumbnail.

import { readLabels, makeZip, fileSafe, PNG_EXT, JSON_EXT } from './labelfile.js';

const LABELS_KEY = 'web-label-editor:labels';
const HISTORY_KEY = 'web-label-editor:history';
export const HISTORY_LIMIT = 50;

function load(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? [];
  } catch {
    return [];
  }
}

// Saves a list; if the browser's storage is full, drops the oldest entries
// (end of the list) until it fits, when `trim` is allowed.
function store(key, list, { trim = false } = {}) {
  let items = list;
  for (;;) {
    try {
      localStorage.setItem(key, JSON.stringify(items));
      return items;
    } catch (err) {
      if (!trim || items.length <= 1) throw new Error('Browser storage is full; delete some saved labels or history.');
      items = items.slice(0, Math.ceil(items.length / 2));
    }
  }
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const clone = (design) => JSON.parse(JSON.stringify(design));

export const labels = {
  list: () => load(LABELS_KEY),
  get: (id) => load(LABELS_KEY).find((l) => l.id === id) ?? null,
  // Creates or updates an entry; returns it.
  save({ id, name, design, thumb }) {
    const list = load(LABELS_KEY);
    const existing = id && list.find((l) => l.id === id);
    const entry = {
      id: existing ? id : newId(),
      name: name ?? existing?.name ?? 'Label',
      design: clone(design),
      thumb,
      updated: new Date().toISOString(),
    };
    const rest = list.filter((l) => l.id !== entry.id);
    store(LABELS_KEY, [entry, ...rest]);
    return entry;
  },
  rename(id, name) {
    store(LABELS_KEY, load(LABELS_KEY).map((l) => (l.id === id ? { ...l, name } : l)));
  },
  remove(id) {
    store(LABELS_KEY, load(LABELS_KEY).filter((l) => l.id !== id));
  },
};

export const history = {
  list: () => load(HISTORY_KEY),
  add({ design, thumb, printer, medium, copies }) {
    const entry = {
      id: newId(), design: clone(design), thumb, printer, medium, copies, printed: new Date().toISOString(),
    };
    store(HISTORY_KEY, [entry, ...load(HISTORY_KEY)].slice(0, HISTORY_LIMIT), { trim: true });
    return entry;
  },
  remove(id) {
    store(HISTORY_KEY, load(HISTORY_KEY).filter((h) => h.id !== id));
  },
  clear() {
    store(HISTORY_KEY, []);
  },
};

// ---------- dialog ----------

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  Object.assign(e, attrs);
  e.append(...children.filter((c) => c != null));
  return e;
}

function button(text, onClick, className = '') {
  const b = el('button', { type: 'button', textContent: text, className });
  b.onclick = onClick;
  return b;
}

const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function card({ thumb, title, lines, actions, current }) {
  return el('li', { className: current ? 'card current' : 'card' },
    el('div', { className: 'thumb' }, thumb ? el('img', { src: thumb, alt: '' }) : null),
    el('div', { className: 'meta' },
      el('strong', { textContent: title }),
      ...lines.map((t) => el('span', { textContent: t }))),
    el('div', { className: 'actions' }, ...actions));
}

// ctx: { tab, currentLabelId, describe(design) -> string, onOpen(design, labelId|null), onChanged(),
//        download(blob, name), thumbnail(design) -> dataURL|null,
//        labelPng(design) -> Promise<Uint8Array> (the label's PNG with the design inside) }
export function openLibrary(dialog, ctx) {
  let tab = ctx.tab ?? 'labels';
  let note = '';
  const save = (bytes, name, type) => ctx.download(new Blob([bytes], { type }), name);
  const busy = async (what) => {
    note = 'Preparing the files…';
    render();
    try { await what(); note = ''; } catch (err) { note = `Could not download: ${err.message}`; }
    render();
  };
  const downloadOne = (l) => busy(async () => save(await ctx.labelPng(l.design), `${fileSafe(l.name)}${PNG_EXT}`, 'image/png'));
  const downloadJson = (l) => save(JSON.stringify(l.design, null, 2), `${fileSafe(l.name)}${JSON_EXT}`, 'application/json');
  const downloadAll = () => busy(async () => {
    const used = new Set();
    const files = [];
    for (const l of labels.list()) {
      let base = fileSafe(l.name);
      for (let n = 2; used.has(base.toLowerCase()); n++) base = `${fileSafe(l.name)}-${n}`;
      used.add(base.toLowerCase());
      files.push({ name: `${base}${PNG_EXT}`, data: await ctx.labelPng(l.design) });
    }
    save(makeZip(files), 'my-labels.zip', 'application/zip');
  });
  const importFiles = async (files) => {
    let added = 0;
    const failed = [];
    for (const file of files) {
      try {
        const { labels: found } = await readLabels(new Uint8Array(await file.arrayBuffer()), file.name);
        for (const l of found) {
          labels.save({ name: l.name, design: l.design, thumb: ctx.thumbnail?.(l.design) ?? null });
          added++;
        }
      } catch (err) {
        failed.push(`${file.name} (${err.message})`);
      }
    }
    note = `${added ? `Imported ${added} label${added === 1 ? '' : 's'}. ` : ''}${failed.length ? `Could not read: ${failed.join(', ')}.` : ''}`;
    ctx.onChanged();
    render();
  };
  const render = () => {
    const tabs = el('div', { className: 'tabs', role: 'tablist' }, ...[['labels', 'My labels'], ['history', 'History']].map(([id, name]) => {
      const t = button(name, () => { tab = id; render(); }, id === tab ? 'tab active' : 'tab');
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(id === tab));
      return t;
    }));
    const close = button('×', () => dialog.close(), 'close');
    close.ariaLabel = 'Close';

    let body;
    if (tab === 'labels') {
      const list = labels.list();
      body = list.length
        ? el('ul', { className: 'cards' }, ...list.map((l) => card({
          thumb: l.thumb,
          title: l.name,
          current: l.id === ctx.currentLabelId,
          lines: [ctx.describe(l.design), `Saved ${when(l.updated)}`],
          actions: [
            button('Open', () => { dialog.close(); ctx.onOpen(l.design, l.id); }, 'primary'),
            button('Use as template', () => { dialog.close(); ctx.onOpen(l.design, null); }),
            button('Download', () => downloadOne(l)),
            button('.json', () => downloadJson(l)),
            button('Rename…', () => {
              const name = prompt('Name', l.name);
              if (name?.trim()) { labels.rename(l.id, name.trim()); render(); }
            }),
            button('Delete', () => {
              if (confirm(`Delete "${l.name}" from My labels?`)) { labels.remove(l.id); ctx.onChanged(); render(); }
            }),
          ],
        })))
        : el('p', { className: 'empty', textContent: 'No saved labels yet. Use Save (top right, or Ctrl+S) to keep the current label here; saved labels can be reopened or used as templates.' });
    } else {
      const list = history.list();
      body = list.length
        ? el('div', {},
          el('ul', { className: 'cards' }, ...list.map((h) => card({
            thumb: h.thumb,
            title: when(h.printed),
            lines: [`${h.printer} · ${h.medium}`, h.copies > 1 ? `${h.copies} copies` : '1 copy'],
            actions: [
              button('Open', () => { dialog.close(); ctx.onOpen(h.design, null); }, 'primary'),
              button('Remove', () => { history.remove(h.id); render(); }),
            ],
          }))),
          el('div', { className: 'row' }, button('Clear history', () => {
            if (confirm('Clear the whole print history?')) { history.clear(); render(); }
          })))
        : el('p', { className: 'empty', textContent: `Labels you print appear here (the last ${HISTORY_LIMIT}), so you can reprint or adjust them later.` });
    }

    const picker = el('input', { type: 'file', accept: 'image/png,.png,.zip,application/zip,application/json,.json', multiple: true, hidden: true });
    picker.onchange = () => { const files = [...picker.files]; picker.value = ''; importFiles(files); };
    const fileRow = tab === 'labels'
      ? el('div', { className: 'row' },
        button('Import from files…', () => picker.click(), 'primary'),
        button('Download all (zip)', downloadAll),
        picker)
      : null;
    if (fileRow && !labels.list().length) fileRow.children[1].disabled = true;

    dialog.replaceChildren(
      el('header', {}, el('h2', { textContent: 'My labels & history' }), close),
      tabs,
      el('div', { className: 'about-body' }, body),
      note && tab === 'labels' ? el('p', { className: 'note', role: 'status', textContent: note }) : null,
      fileRow,
      el('div', { className: 'row' }, button('Close', () => dialog.close())),
    );
  };
  render();
  if (!dialog.open) dialog.showModal();
}
