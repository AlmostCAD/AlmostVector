/**
 * The hub's questions to AlmostVector (Ctrl+K, F1 and Help's "Show me"), answered from the catalog and the tool registry:
 *
 *   const help = createHelp({ app, root, runEntry })
 *   help.paletteRequest({ kind: 'list' | 'run' | 'help-context' | 'help-show', id })
 *
 *   list          every menu entry (id from the catalog) and every tool (`tool.<id>`) as a row
 *                 { id, label, where, keys, tip, words, enabled, reason, svg }; `enabled` is the catalog's isEnabled
 *   run           a catalog id runs through runEntry (the menu's own path), a `tool.<id>` picks the tool -> { ok, reason }
 *   help-context  what you are doing (F1): { area: the tool, hover: the button under the pointer, recent: commands run lately }
 *   help-show     rings the button of a command or tool (the menu button for a menu entry), with what to click
 *
 * The strip's buttons carry data-cmd="tool.<id>" and the menu bar's buttons data-cmd="menu.<id>" (strip.js, menubar.js).
 */
import { isEnabled, labelOf } from './catalog/index.js';
import { shortcutLabel } from './keys.js';
import { listTools, getToolDef, toolKeyLabel } from './tools/registry.js';
import { icon } from './icons.js';
import { hasSelection } from './catalog/helpers.js';
import { pointAt, findShown, hoverTracker, runLog } from './showme.js';

const TOOL_PREFIX = 'tool.';
const MENU_PREFIX = 'menu.';

/** Entries whose own rule is not "something is selected": why each one is greyed out (the rule in its catalog file). */
export const WHY = {
  'edit.undo': 'Nothing to undo',
  'edit.redo': 'Nothing to redo',
  'file.openRecent': 'No drawing has been opened yet',
  'file.saveAll': 'Every drawing is saved',
  'file.closeAll': 'Only an empty new drawing is open',
  'window.nextDrawing': 'Only one drawing is open',
  'window.prevDrawing': 'Only one drawing is open',
  'select.none': 'Nothing is selected',
  'select.all': 'Nothing in the drawing can be selected',
  'select.inverse': 'Nothing in the drawing can be selected',
  'select.reselect': 'Nothing to reselect yet',
  'select.sameFill': 'Select a path first',
  'select.sameStroke': 'Select a path first',
  'select.sameWeight': 'Select a path first',
  'select.sameFillStroke': 'Select a path first',
  'object.unlockAll': 'Nothing is locked',
  'object.showAll': 'Nothing is hidden',
  'object.isolate': 'Select one group',
  'object.exitIsolation': 'No group is isolated',
  'object.ungroup': 'Select a group',
  'object.expandShape': 'Select a shape drawn with a shape tool',
  'path.join': 'Select an open path',
  'path.close': 'Select an open path',
  'path.joinAverage': 'Select an open path',
  'path.reverse': 'Select a path first',
  'path.releaseCompound': 'Select a compound path',
  'path.average': 'Select two or more anchor points',
  'view.zoomIn': 'Zoomed in as far as it goes',
  'view.zoomOut': 'Zoomed out as far as it goes',
  'view.guidesClear': 'There are no guides',
};

/** Entries that need a selection and something more: why, once something is selected. */
export const WHY_WITH_SELECTION = {
  'select.above': 'Nothing is above it',
  'select.below': 'Nothing is below it',
  'object.transformAgain': 'Nothing to transform again yet',
};

export function createHelp({ app, root, runEntry }) {
  const hover = hoverTracker(root, (id) => nameOf(id));
  const log = runLog();
  const offTool = app.on('tool', (inst) => { if (inst?.id) log.note(`${TOOL_PREFIX}${inst.id}`); });

  /** Where each catalog entry is found: "Object" or "Object › Transform". */
  function whereMap() {
    const where = new Map();
    const walk = (nodes, title, sub) => {
      for (const n of nodes) {
        if (n.entry) where.set(n.entry.id, sub ? `${title} › ${sub}` : title);
        else if (n.sub) walk(n.nodes, title, n.sub);
      }
    };
    for (const m of app.catalog.menus) walk(m.nodes, m.title, '');
    return where;
  }

  function nameOf(id) {
    if (id.startsWith(TOOL_PREFIX)) return getToolDef(id.slice(TOOL_PREFIX.length))?.title || '';
    if (id.startsWith(MENU_PREFIX)) return app.catalog.menus.find((m) => m.id === id.slice(MENU_PREFIX.length))?.title || '';
    const e = app.catalog.entries.get(id);
    return e ? plain(labelOf(e, app)) : '';
  }

  const plain = (s) => String(s || '').replace(/…$/, '');

  /** Why an entry is greyed out: the words of the rule its catalog entry checks (its `enabled`), else what the selection lacks. */
  function whyNot(entry) {
    if (WHY[entry.id]) return WHY[entry.id];
    if (!hasSelection(app)) return 'Select an object first';
    return WHY_WITH_SELECTION[entry.id] || 'Not available with this selection';
  }

  function list() {
    const where = whereMap();
    const rows = [];
    for (const e of app.catalog.entries.values()) {
      const on = isEnabled(e, app);
      rows.push({
        id: e.id, label: plain(labelOf(e, app)), where: where.get(e.id) || e.menu, keys: e.shortcut ? shortcutLabel(e.shortcut) : '', tip: '',
        words: [e.id.replace(/\./g, ' ')], enabled: on, reason: on ? '' : whyNot(e), svg: e.icon ? icon(e.icon) : '',
      });
    }
    for (const def of listTools()) {
      rows.push({
        id: `${TOOL_PREFIX}${def.id}`, label: def.title, where: 'Tools', keys: def.key ? toolKeyLabel(def) : '', tip: def.tip || '',
        words: [def.id.replace(/-/g, ' '), 'tool'], enabled: true, reason: '', svg: icon(def.icon),
      });
    }
    return rows;
  }

  function run(id) {
    if (id.startsWith(TOOL_PREFIX)) {
      const def = getToolDef(id.slice(TOOL_PREFIX.length));
      if (!def) return { ok: false, reason: 'AlmostVector has no such tool' };
      app.setTool(def.id);
      return { ok: true };
    }
    const e = app.catalog.entries.get(id);
    if (!e) return { ok: false, reason: 'AlmostVector has no such command' };
    if (!isEnabled(e, app)) {
      const reason = whyNot(e);
      app.toast(`${plain(labelOf(e, app))}: ${reason}`);
      return { ok: false, reason };
    }
    runEntry(e); // (it notes the id itself)
    return { ok: true };
  }

  function context() {
    const h = hover();
    let hov = null;
    if (h?.id && h.id.startsWith(MENU_PREFIX)) hov = { group: h.label || nameOf(h.id) }; // a menu name has no page of its own: the group says where
    else if (h) hov = h;
    return { area: app.tool?.title || '', hover: hov, recent: log.list(), now: Date.now() };
  }

  function show(id) {
    if (id.startsWith(TOOL_PREFIX)) {
      const tid = id.slice(TOOL_PREFIX.length);
      const def = getToolDef(tid);
      if (!def) return { ok: false, reason: 'AlmostVector has no such tool' };
      const key = def.key ? ` · ${toolKeyLabel(def)}` : '';
      const own = findShown(`.jdv-tool[data-cmd="${id}"]`);
      if (own) return pointAt(own, { title: def.title, text: `Tool strip${key}` });
      const grp = findShown(`.jdv-tool[data-tools~="${tid}"]`);
      if (grp) return pointAt(grp, { title: def.title, text: `Hold this button or click its triangle, then pick ${def.title}${key}` });
      return { ok: false, reason: `${def.title} has no button on screen right now${def.key ? `: press ${toolKeyLabel(def)}` : ''}` };
    }
    const e = app.catalog.entries.get(id);
    if (!e) return { ok: false, reason: 'AlmostVector has no such command' };
    const label = plain(labelOf(e, app));
    const m = app.catalog.menus.find((x) => x.id === e.menu);
    const btn = findShown(`.jdv-menubtn[data-cmd="${MENU_PREFIX}${e.menu}"]`);
    const keys = e.shortcut ? ` (${shortcutLabel(e.shortcut)})` : '';
    if (!btn) return { ok: false, reason: e.shortcut ? `${label} has no button to show: press ${shortcutLabel(e.shortcut)}` : `${label} has no button to show` };
    return pointAt(btn, { title: label, text: `Click ${m?.title || e.menu}, then ${e.sub ? `${e.sub}, then ` : ''}${label}${keys}` });
  }

  return {
    paletteRequest(req) {
      if (req?.kind === 'run') return run(String(req.id || ''));
      if (req?.kind === 'help-context') return context();
      if (req?.kind === 'help-show') return show(String(req.id || ''));
      return list();
    },
    note: (id) => log.note(id),
    destroy() { offTool?.(); },
  };
}
