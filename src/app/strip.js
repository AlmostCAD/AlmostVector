/**
 * The tool strip: one button per tool GROUP (TOOL-01..03, pass2-checklist Q14, D160). Tools with relatives share one button that shows
 * the one used last; a small triangle in its bottom-right corner marks it. The other tools of the group are in its flyout, the family's
 * split button (JD PDF's ribbon): the triangle, a press that is held (about 300 ms) or a right-click opens `popupMenu` to the right of the
 * button, listing the group's tools with their icons, names and keys (the fields every menu item has). Picking a tool by any route (the
 * flyout, its key, a menu, the button) makes it the group's shown button; the button of the active tool's group is `active`.
 *
 * A tool that is in no group of TOOL_GROUPS has a button of its own, so a tool added later (tools/index.js) always shows up. The button's
 * tooltip is the shown tool's name and key ("Selection (V)") and, under them, what its status bar hint has no room for. Tools with
 * `order` 900 and above (Hand, Zoom) sit below a separator.
 */
import { h, popupMenu, closeMenus } from './dom.js';
import { icon } from './icons.js';
import { listTools, toolTooltip, toolKeyLabel } from './tools/registry.js';

/**
 * The groups, in the strip's order, as lists of tool ids (the first one is shown at the start). The picture a group has is the picture of
 * the tool that is shown, so the members of a group are tools a person thinks of as one family.
 */
export const TOOL_GROUPS = [
  ['select'],
  ['direct', 'group-select', 'lasso'],
  ['pen', 'add-anchor', 'delete-anchor', 'anchor-point'],
  ['pencil'],
  ['line'],
  ['rect', 'ellipse', 'polygon', 'star'],
  ['rotate', 'reflect'],
  ['scale', 'shear'],
  ['shapebuilder'],
  ['scissors'],
  ['eyedropper', 'measure'],
  ['hand'],
  ['zoom'],
];

/** How long a press is held before the flyout opens, in ms. */
export const HOLD_MS = 300;

export function createStrip(app, host) {
  const defs = listTools();
  const byId = new Map(defs.map((d) => [d.id, d]));
  const groupOf = new Map(); // tool id -> its group
  const make = (ids) => {
    const members = ids.map((id) => byId.get(id)).filter(Boolean);
    return members.length ? { defs: members, shown: members[0], btn: null, timer: null, held: false } : null; // the first tool is shown until another is picked
  };
  // the groups stand in TOOL_GROUPS' order; a tool that is in none has a button of its own, placed by its `order` among them (tools added later)
  const listed = TOOL_GROUPS.map(make).filter(Boolean);
  const extras = defs.filter((d) => !TOOL_GROUPS.some((g) => g.includes(d.id))).map((d) => make([d.id]));
  const first = (g) => g.defs.reduce((a, d) => (d.order < a ? d.order : a), Infinity);
  const groups = [
    ...listed.filter((g) => first(g) < 900),
    ...extras.filter((g) => first(g) < 900).sort((a, b) => first(a) - first(b)),
    ...listed.filter((g) => first(g) >= 900),
    ...extras.filter((g) => first(g) >= 900).sort((a, b) => first(a) - first(b)),
  ];
  for (const g of groups) for (const m of g.defs) groupOf.set(m.id, g);

  let previous = null;
  for (const group of groups) {
    const order = first(group);
    if (previous !== null && previous < 900 && order >= 900) host.append(h('div.jdv-strip-sep'));
    previous = order;
    group.btn = buildButton(group);
    host.append(group.btn);
  }

  function showTool(group, def) {
    group.shown = def;
    const btn = group.btn;
    btn.title = toolTooltip(def);
    btn.setAttribute('aria-label', def.title);
    btn.dataset.tool = def.id;
    btn.dataset.cmd = `tool.${def.id}`; // Help's Show me and F1 find the button by this
    btn.querySelector('.jdv-tool-ico').innerHTML = icon(def.icon);
  }

  function openFlyout(group) {
    const btn = group.btn;
    const r = btn.getBoundingClientRect();
    const items = group.defs.map((def) => ({
      id: `tool.${def.id}`,
      icon: def.icon,
      label: def.title,
      keys: def.key ? toolKeyLabel(def) : '',
      run: () => {
        app.setTool(def.id);
        btn.blur();
      },
    }));
    popupMenu(items, r.right + 2, r.top, { minWidth: 170, owner: 'strip', inside: '.jdv-tool' });
  }

  function buildButton(group) {
    const def = group.shown;
    const grouped = group.defs.length > 1;
    const btn = h('button.jdv-tool', { type: 'button', title: toolTooltip(def), 'aria-label': def.title, dataset: { tool: def.id, cmd: `tool.${def.id}` } }, h('span.jdv-tool-ico', { html: icon(def.icon) }));
    btn.addEventListener('click', () => {
      if (group.held) {
        group.held = false; // the press that was held opened the flyout: letting go is not a pick
        return;
      }
      app.setTool(group.shown.id);
      btn.blur(); // so Space still pans the drawing instead of pressing this button again
    });
    if (!grouped) return btn;
    btn.classList.add('split');
    btn.dataset.tools = group.defs.map((d) => d.id).join(' ');
    btn.setAttribute('aria-haspopup', 'menu');
    const caret = h('span.jdv-tool-caret', { 'aria-hidden': 'true' });
    caret.addEventListener('click', (e) => {
      e.stopPropagation();
      openFlyout(group);
      btn.blur(); // a pointer opened it: the button does not keep the keyboard (Enter would press it)
    });
    caret.addEventListener('pointerdown', (e) => e.stopPropagation()); // the triangle opens at once: no hold timer for it
    btn.append(caret);
    const stopTimer = () => {
      clearTimeout(group.timer);
      group.timer = null;
    };
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      group.held = false;
      stopTimer();
      group.timer = setTimeout(() => {
        group.timer = null;
        group.held = true;
        openFlyout(group);
        btn.blur();
      }, HOLD_MS);
    });
    for (const type of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(type, stopTimer);
    // the held press ended outside the button (the pointer moved away before the click): nothing is left pending
    btn.addEventListener('pointerleave', () => { group.held = false; });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      stopTimer();
      openFlyout(group);
      btn.blur();
    });
    btn.addEventListener('keydown', (e) => {
      if ((e.key === 'ArrowRight' || e.key === 'ArrowDown') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation(); // not an arrow nudge of the drawing
        openFlyout(group);
      }
    });
    return btn;
  }

  const sync = () => {
    const id = app.tool?.id;
    const on = groupOf.get(id);
    if (on && on.shown.id !== id) showTool(on, byId.get(id));
    for (const group of groups) {
      const active = group === on;
      group.btn.classList.toggle('active', active);
      group.btn.setAttribute('aria-pressed', String(active));
    }
  };
  const off = app.on('tool', sync);
  sync();
  return {
    destroy() {
      off();
      closeMenus();
      for (const group of groups) {
        clearTimeout(group.timer);
        group.btn.remove();
      }
    },
  };
}
