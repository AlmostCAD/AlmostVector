/**
 * The right-click menu of the drawing area (D157). It is a popupMenu (dom.js) whose rows are catalog entries taken BY ID at the moment
 * it opens, so the label, the shortcut text, the check mark and the greying are the menu bar's own, and an entry another part of the
 * program adds later shows up here without a change in this file. An id (or a submenu) that the catalog does not have is left out.
 *
 *   What the right-click is on        What the menu holds
 *   a path being drawn with the Pen   Done, Undo Last Point (and nothing else)
 *   a guide                           Delete Guide, Lock Guides, Clear Guides, Show / Hide Guides
 *   objects (selected, or the one     Undo, Redo, Cut, Copy, Paste, Delete, Group, Ungroup (a group), Isolate, Make / Release Compound Path, Join /
 *   under the pointer: it is          Average (points selected), Transform, Arrange, Select, Pathfinder, Lock, Hide, Make Guides
 *   selected first; a locked or
 *   hidden one is not found)
 *   empty canvas, nothing selected    Undo, Redo, Paste, Paste in Place, Select All, the zoom entries, Rulers, Grid, Show / Hide Guides
 *   a ruler                           the units (Fractions of an inch, Decimal inches, Millimeters, Points), Rulers
 *
 * Choosing a row runs it the way the menu bar does (greyed rows do nothing, a refusal becomes a message). Esc, a click elsewhere or a
 * key closes the menu and does nothing else (popupMenu).
 */
import { hitTest } from '../core/doc/select.js';
import { popupMenu } from './dom.js';
import { menuItems, isEnabled } from './catalog/index.js';
import { groupSelected, compoundSelected, anchorsSelected } from './catalog/helpers.js';
import { noStop, errorText } from './format.js';
import { pickGuide, selectGuide, guidesLocked } from './guides.js';

const SEP = '-';
const UNITS = [['frac', 'Fractions of an inch'], ['dec', 'Decimal inches'], ['mm', 'Millimeters'], ['pt', 'Points']];

/**
 * The rows of each menu, by catalog id. `{ sub }` = a submenu of the catalog that has that name; `{ menu, as, skip }` = the entries of a menu as a
 * submenu. `{ id, as }` = an entry written with another label: an entry that the Object menu keeps in a submenu ("Compound Path > Make") says only
 * "Make" there, and a row of this menu has no submenu around it to say what is made, so it is written out whole.
 */
const LAYOUT = {
  canvas: [
    'edit.undo', 'edit.redo', SEP,
    'edit.paste', 'edit.pasteInPlace', SEP,
    'select.all', SEP,
    'view.zoomIn', 'view.zoomOut', 'view.fit', 'view.fitAll', 'view.actual', SEP,
    'view.rulers', 'view.grid', 'view.guidesShow',
  ],
  objects: [
    'edit.undo', 'edit.redo', SEP,
    'edit.cut', 'edit.copy', 'edit.paste', 'edit.delete', SEP,
    'object.group', { id: 'object.ungroup', when: groupSelected }, { label: /^Isolate Selected/ },
    { id: 'path.makeCompound', as: 'Make Compound Path' }, { id: 'path.releaseCompound', as: 'Release Compound Path', when: compoundSelected }, SEP,
    { id: 'path.join', when: anchorsSelected }, { id: 'path.average', when: anchorsSelected }, { id: 'path.joinAverage', when: anchorsSelected },
    { sub: 'Transform' }, { sub: 'Arrange' }, { menu: 'select', as: 'Select', skip: ['select.all', 'select.none'] }, { sub: 'Pathfinder' }, SEP,
    'object.lock', 'object.hide', SEP,
    'view.guidesMake',
  ],
  guide: ['@deleteGuide', SEP, 'view.guidesLock', 'view.guidesClear', 'view.guidesShow'],
  ruler: ['@units', SEP, 'view.rulers'],
};

// ───────────────────────────── building the rows ─────────────────────────────

/** Runs a catalog entry as the menu bar does: nothing when it cannot act now, a failure becomes a message. */
export async function runCatalogEntry(app, entry) {
  if (!isEnabled(entry, app)) return;
  if ((entry.id === 'edit.undo' || entry.id === 'edit.redo') && app.stage?.gestureActive) return;
  try {
    await entry.run(app);
  } catch (err) {
    console.error(err);
    app.toast(noStop(errorText(err)), 'error');
  }
}

const flatEntries = (nodes) => nodes.flatMap((n) => (n.entry ? [n.entry] : n.nodes ? flatEntries(n.nodes) : []));

/** The first submenu called `name` in any menu of the catalog: { sub, nodes, entries } or null. */
function findSub(catalog, name) {
  const look = (nodes) => {
    for (const n of nodes) {
      if (n.sub === name) return n;
      if (n.nodes) {
        const found = look(n.nodes);
        if (found) return found;
      }
    }
    return null;
  };
  for (const m of catalog.menus) {
    const found = look(m.nodes);
    if (found) return found;
  }
  return null;
}

/** The entries of a whole menu (minus `skip`) as a submenu node, or null when none are left. */
function menuAsSub(catalog, menuId, name, skip = []) {
  const m = catalog.menus.find((x) => x.id === menuId);
  if (!m) return null;
  const strip = (nodes) => nodes
    .map((n) => (n.entry ? (skip.includes(n.entry.id) ? null : n) : n.nodes ? { ...n, nodes: strip(n.nodes) } : n))
    .filter((n) => n && !(n.nodes && !n.nodes.length));
  const nodes = strip(m.nodes);
  while (nodes.length && nodes[0].sep) nodes.shift();
  while (nodes.length && nodes.at(-1).sep) nodes.pop();
  const entries = flatEntries(nodes);
  return entries.length ? { sub: name, nodes, entries } : null;
}

/** Drops leading, trailing and doubled separators. */
function tidy(items) {
  const out = [];
  for (const it of items) {
    if (it === SEP && (!out.length || out.at(-1) === SEP)) continue;
    out.push(it);
  }
  while (out.at(-1) === SEP) out.pop();
  return out;
}

/**
 * The popupMenu rows for a kind of menu ('canvas' | 'objects' | 'guide' | 'ruler' | 'pen'). `extra` = { guide } for the guide menu.
 * Read at the time it is called, from app.catalog: ids the catalog does not have are not shown.
 */
export function contextItems(app, kind, extra = {}) {
  const run = (entry) => runCatalogEntry(app, entry);
  const catalog = app.catalog;
  if (kind === 'pen') {
    const pen = app.tool;
    return [
      { label: 'Done', run: () => pen.finish() },
      { label: 'Undo Last Point', run: () => pen.takeLastPoint() },
    ];
  }
  const layout = LAYOUT[kind] || [];
  const items = [];
  for (const spec of layout) {
    if (spec === SEP) {
      items.push(SEP);
    } else if (spec === '@deleteGuide') {
      const g = extra.guide;
      if (g) items.push({ label: 'Delete Guide', disabled: guidesLocked(app), run: () => { app.run('guide.delete', { id: g.id }); } });
    } else if (spec === '@units') {
      for (const [v, label] of UNITS) items.push({ label, radio: true, checked: app.prefs.units === v, run: () => app.setPrefs({ units: v }) });
    } else if (typeof spec === 'string') {
      const e = catalog.entries.get(spec);
      if (e) items.push(...menuItems([{ entry: e }], app, run));
    } else if (spec.id) {
      const e = catalog.entries.get(spec.id);
      if (e && (!spec.when || spec.when(app))) items.push(...menuItems([{ entry: e }], app, run).map((it) => (spec.as && it && it !== SEP ? { ...it, label: spec.as } : it)));
    } else if (spec.label) {
      const e = [...catalog.entries.values()].find((x) => typeof x.label === 'string' && spec.label.test(x.label));
      if (e) items.push(...menuItems([{ entry: e }], app, run));
    } else if (spec.sub) {
      const node = findSub(catalog, spec.sub);
      if (node) items.push(...menuItems([node], app, run));
    } else if (spec.menu) {
      const node = menuAsSub(catalog, spec.menu, spec.as, spec.skip);
      if (node) items.push(...menuItems([node], app, run));
    }
  }
  return tidy(items);
}

// ───────────────────────────── what was right-clicked ─────────────────────────────

/**
 * What a right-click at screen point `sp` is on, and the selection step that goes with it: a path being drawn (nothing changes), a guide,
 * an object that is not selected yet (it becomes the selection), selected objects, or empty canvas. Returns { kind, guide? }.
 */
export function contextTarget(app, sp) {
  const pen = app.tool;
  if (pen?.id === 'pen' && pen.live?.()) return { kind: 'pen' };
  const pt = app.view.toDoc(sp);
  const hit = hitTest(app.doc, pt, app.view.toDocLen(4), { mode: 'object', outline: app.outline });
  if (hit) {
    if (!app.selection.items.includes(hit.id) && !app.selectedIds().includes(hit.id)) app.select([hit.id]);
    return { kind: 'objects' };
  }
  const guide = pickGuide(app, sp, { includeLocked: true });
  if (guide) {
    if (!guidesLocked(app)) selectGuide(app, guide.id);
    return { kind: 'guide', guide };
  }
  return { kind: app.selection.items.length ? 'objects' : 'canvas' };
}

/** Right-click on the drawing: opens the menu for what is under the pointer (`sp` = the pointer in the drawing's pixels). */
export function openContextMenu(app, e, sp) {
  if (!app.catalog) return; // a bare app (a test) has no menus
  const target = contextTarget(app, sp);
  const items = contextItems(app, target.kind, target);
  if (items.length) popupMenu(items, e.clientX, e.clientY, { owner: 'context' });
}

/** Right-click on a ruler: the units the rulers read in, and Rulers (to hide them). */
export function openRulerMenu(app, e) {
  if (!app.catalog) return;
  const items = contextItems(app, 'ruler');
  if (items.length) popupMenu(items, e.clientX, e.clientY, { owner: 'context' });
}

