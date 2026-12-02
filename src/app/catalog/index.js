/**
 * The catalog: every menu entry and keyboard shortcut of the program, as data. The menu bar, the key handler and Help > Keyboard
 * Shortcuts are all built from it, so a shortcut can never be shown without working or work without being shown.
 *
 * A catalog file (one per menu: file.js, edit.js ...) default-exports
 *     { menu: 'file', title: 'File', menuOrder: 10, entries: [ ...entries ] }          entries may be a function (app-independent) returning the list
 * and an entry is
 *     { id: 'file.save', label: 'Save', shortcut: 'Ctrl+S', alsoKeys: ['Backspace'], command: 'object.group',
 *       group: 'save', order: 40, sub: 'Arrange',
 *       enabled(app) -> bool,          grey the entry out when false (default: the command's own `enabled`, else true)
 *       checked(app) -> bool,          shows a check mark
 *       label may be a function (app) => text   ("Undo Move")
 *       icon: 'save',                  a name from icons.js, drawn in the menu's left column (JD PDF's way); not on an entry with `checked`: the
 *                                      check mark takes that place
 *       run(app),                      what it does (may be async; a thrown error becomes an error message)
 *       submenu(app) -> [popupMenu items]   instead of run: an entry that opens a list (Open Recent) }
 * `command` names the core command the entry runs (test/app-catalog.test.mjs checks that it exists); `group` decides where a
 * separator goes (a new group, a new line); `order` sorts inside the menu; `sub` puts the entry into a submenu of that name.
 *
 * PART B: add a file here (path.js, export.js ...) and ONE import + one name in SOURCES below. A file that contributes to an
 * existing menu repeats its `menu` id (and leaves `title` out); `order` numbers decide where its entries land (the existing files
 * leave gaps of 10).
 */
import file from './file.js';
import fileExport from './export.js';
import edit from './edit.js';
import object from './object.js';
import path from './path.js';
import pathops from './pathops.js';
import select from './select.js';
import isolate from './isolate.js';
import view from './view.js';
import snapping from './snapping.js';
import windowMenu from './window.js';
import help from './help.js';
import { normShortcut, shortcutLabel } from '../keys.js';
import '../../core/commands/index.js'; // defines every command, so `command: '...'` below can be checked
import { getCommand } from '../../core/commands/registry.js';

export const SOURCES = [file, fileExport, edit, object, path, pathops, select, isolate, view, snapping, windowMenu, help];

/**
 * Merges catalog files into { menus: [{ id, title, order, nodes }], entries: Map(id -> entry), keys: Map(shortcut -> entry) }.
 * `nodes` is the menu in order: { entry } | { sub, nodes } | { sep: true }.
 * Throws (in plain words) when a file is malformed: two entries with one id, an entry without run or submenu, a shortcut used
 * twice, a menu without a title.
 */
export function buildCatalog(sources = SOURCES) {
  const menus = new Map();
  const entries = new Map();
  const keys = new Map();
  for (const src of sources) {
    if (!src || typeof src.menu !== 'string') throw new Error('A catalog file must default-export { menu, entries }');
    let m = menus.get(src.menu);
    if (!m) {
      m = { id: src.menu, title: src.title, order: src.menuOrder ?? 100, list: [] };
      menus.set(src.menu, m);
    } else {
      if (src.title && !m.title) m.title = src.title;
      if (src.menuOrder != null) m.order = src.menuOrder;
    }
    const list = typeof src.entries === 'function' ? src.entries() : src.entries;
    list.forEach((e, i) => {
      if (!e || typeof e.id !== 'string') throw new Error(`Catalog menu "${src.menu}": entry ${i + 1} has no id`);
      if (entries.has(e.id)) throw new Error(`Catalog: the id "${e.id}" is used twice`);
      if (typeof e.run !== 'function' && typeof e.submenu !== 'function') throw new Error(`Catalog entry "${e.id}" has nothing to run`);
      if (e.label == null) throw new Error(`Catalog entry "${e.id}" has no label`);
      const entry = { group: 'main', order: 1000 + i * 10, ...e, menu: src.menu };
      entries.set(entry.id, entry);
      m.list.push(entry);
      for (const text of [entry.shortcut, ...(entry.alsoKeys || [])]) {
        if (!text) continue;
        const k = normShortcut(text);
        if (!k) throw new Error(`Catalog entry "${entry.id}": the shortcut "${text}" cannot be read`);
        if (keys.has(k)) throw new Error(`Catalog: the shortcut ${shortcutLabel(k)} is used by both "${keys.get(k).id}" and "${entry.id}"`);
        keys.set(k, entry);
      }
      if (entry.command && !getCommand(entry.command)) throw new Error(`Catalog entry "${entry.id}" runs "${entry.command}", which is not a command`);
    });
  }
  const out = [];
  for (const m of menus.values()) {
    if (!m.title) throw new Error(`Catalog: the menu "${m.id}" has no title`);
    out.push({ id: m.id, title: m.title, order: m.order, nodes: layout(m.list) });
  }
  out.sort((a, b) => a.order - b.order);
  return { menus: out, entries, keys };
}

/** Entries -> nodes: sorted by order, submenus gathered at the place of their first entry, a separator where the group changes. */
function layout(list) {
  const sorted = [...list].sort((a, b) => a.order - b.order);
  const nodes = [];
  const subs = new Map();
  let lastGroup = null;
  for (const e of sorted) {
    const sepFirst = lastGroup !== null && e.group !== lastGroup;
    if (e.sub) {
      let s = subs.get(e.sub);
      if (!s) {
        if (sepFirst) nodes.push({ sep: true });
        s = { sub: e.sub, nodes: [], entries: [] };
        subs.set(e.sub, s);
        nodes.push(s);
      }
      s.entries.push(e);
    } else {
      if (sepFirst) nodes.push({ sep: true });
      nodes.push({ entry: e });
    }
    lastGroup = e.group;
  }
  for (const s of subs.values()) s.nodes = layout(s.entries.map((e) => ({ ...e, sub: undefined })));
  return nodes;
}

/** The label of an entry for this moment ("Undo Move"). */
export const labelOf = (entry, app) => (typeof entry.label === 'function' ? entry.label(app) : entry.label);

/** Can the entry act now? An `enabled` of its own wins; else the core command's; else yes. */
export function isEnabled(entry, app) {
  try {
    if (typeof entry.enabled === 'function') return !!entry.enabled(app);
    if (entry.command) return app.can(entry.command, entry.params);
    return true;
  } catch {
    return false;
  }
}

/**
 * popupMenu items for a menu's nodes. `runEntry(entry)` is what a click does (the workspace wraps it so errors become messages).
 */
export function menuItems(nodes, app, runEntry) {
  const items = [];
  for (const n of nodes) {
    if (n.sep) {
      if (items.length && items.at(-1) !== '-') items.push('-');
    } else if (n.sub) {
      const sub = menuItems(n.nodes, app, runEntry);
      items.push({ label: n.sub, sub, disabled: n.entries.every((e) => !isEnabled(e, app)) });
    } else {
      const e = n.entry;
      const it = { id: e.id, label: labelOf(e, app), keys: e.shortcut ? shortcutLabel(e.shortcut) : '', disabled: !isEnabled(e, app) };
      if (typeof e.checked === 'function') it.checked = !!e.checked(app);
      else if (e.icon) it.icon = e.icon;
      if (typeof e.submenu === 'function') it.sub = e.submenu(app);
      else it.run = () => runEntry(e);
      items.push(it);
    }
  }
  while (items.at(-1) === '-') items.pop();
  return items;
}
