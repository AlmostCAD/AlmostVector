/**
 * The right column: every registered panel in its collapsible frame.
 *
 *   div.jdv-right-main                  the panels that scroll together (Properties, Align, Pathfinder)
 *   div.jdv-hsplit                      the splitter: drag it (or press Up / Down on it) to change the height of the panel below it
 *   div.jdv-right-dock                  the panels pinned to the bottom, with a height of their own: INFO (as high as its rows) above Layers (the rest)
 *   section.jdv-panel.jdv-fpanel[data-panel=id]
 *     .jdv-panel-head   the title in capitals, the collapse chevron at the right end
 *     .jdv-panel-body   what the panel's build(app) made
 *
 * Open or collapsed, shown or hidden (Window menu) is remembered in app.panelState and saved with the preferences.
 *
 * The height of the docked part (Layers, and INFO above it) is 30 % of the column until the person drags the splitter; after that it is what they set
 * (never below 120 px for Layers plus INFO's own height, and the scrolling part above keeps at least 120 px), remembered with app.remember('column', { dock: px }) and
 * kept inside those limits when the window changes size (CSS min / max height). A double-click on the splitter goes back to 30 %.
 * The scrolling part keeps its own scrollbar, so nothing the person needs every day sits under the docked panel.
 */
import { h, ico } from '../dom.js';
import { listPanels } from './registry.js';

/** The share of the column's height the docked panel has until the splitter is used (the same number is in jdvector.css). */
export const DOCK_SHARE = 0.3;
/** Least height of the docked panel, and of the scrolling part above it, in pixels (the first is also in jdvector.css). */
export const DOCK_MIN = 120;
export const MAIN_MIN = 120;
const SPLIT_PX = 4;
const KEY_STEP = 16;

/** `px` kept inside the limits of a column `columnPx` tall: at least `least` (DOCK_MIN, and what INFO above Layers needs), and the scrolling part above keeps MAIN_MIN. */
export function dockHeight(px, columnPx, least = DOCK_MIN) {
  const hi = Math.max(least, columnPx - SPLIT_PX - MAIN_MIN);
  return Math.round(Math.min(hi, Math.max(least, px)));
}

export function createPanelColumn(app, hostEl) {
  const frames = new Map();
  const built = [];
  const main = h('div.jdv-right-main');
  const dock = h('div.jdv-right-dock');
  const split = h('div.jdv-hsplit', { role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Layers panel height', tabindex: 0, title: 'Drag up or down to change the height of Layers (double-click for the usual height)' });
  hostEl.append(main, split, dock);

  for (const def of listPanels()) {
    const inst = def.build(app) || {};
    const chev = h('button.jdv-iconbtn.jdv-chev', { type: 'button', title: 'Collapse', 'aria-label': `Collapse ${def.title}` }, ico('chevron-down'));
    const head = h('div.jdv-panel-head', h('span.jdv-panel-title', def.title), chev);
    const body = h('div.jdv-panel-body', inst.el);
    const frame = h(`section.jdv-panel.jdv-fpanel${def.grow ? '.grow' : ''}`, { dataset: { panel: def.id }, 'aria-label': def.title }, head, body);
    const toggle = () => app.setPanel(def.id, { open: !app.panelInfo(def.id).open });
    head.addEventListener('click', (e) => {
      if (e.target.closest('.jdv-panel-actions')) return;
      toggle();
    });
    frames.set(def.id, { frame, chev, def });
    built.push(inst);
    (def.dock === 'bottom' ? dock : main).append(frame);
  }

  // ───────────────────────────── the splitter ─────────────────────────────

  const dockPx = () => dock.getBoundingClientRect().height;
  /** The least height of the docked part: Layers keeps DOCK_MIN beside the panels above it in the dock (INFO). */
  const least = () => DOCK_MIN + (parseFloat(dock.style.getPropertyValue('--dock-extra')) || 0);
  /** Puts the docked panel at `px`, kept inside the limits of this column; null = the usual 30 %. Answers the height it got. */
  function setDock(px) {
    if (px === null) {
      dock.style.height = '';
      return null;
    }
    const got = dockHeight(px, hostEl.clientHeight, least());
    dock.style.height = `${got}px`;
    return got;
  }
  function describeSplit() {
    split.setAttribute('aria-valuemin', String(least()));
    split.setAttribute('aria-valuemax', String(Math.max(least(), hostEl.clientHeight - SPLIT_PX - MAIN_MIN)));
    split.setAttribute('aria-valuenow', String(Math.round(dockPx())));
  }
  function save(px) {
    app.remember('column', px === null ? {} : { dock: px });
    describeSplit();
  }
  // what was remembered goes in as it is: the CSS min / max height keep it inside the limits of whatever window this is
  const remembered = app.recall('column', {}).dock;
  if (Number.isFinite(remembered)) dock.style.height = `${remembered}px`;

  let drag = null;
  split.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    split.setPointerCapture?.(e.pointerId);
    drag = { y: e.clientY, from: dockPx(), moved: false };
    split.classList.add('dragging');
  });
  split.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.moved = true;
    setDock(drag.from - (e.clientY - drag.y)); // dragging up makes the panel below taller
  });
  const endDrag = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    split.classList.remove('dragging');
    if (moved) save(Math.round(dockPx()));
  };
  split.addEventListener('pointerup', endDrag);
  split.addEventListener('pointercancel', endDrag);
  split.addEventListener('dblclick', () => {
    setDock(null);
    save(null);
  });
  split.addEventListener('keydown', (e) => {
    const step = KEY_STEP * (e.shiftKey ? 4 : 1);
    let px;
    if (e.key === 'ArrowUp') px = dockPx() + step;
    else if (e.key === 'ArrowDown') px = dockPx() - step;
    else if (e.key === 'Home') px = hostEl.clientHeight; // as tall as it may be
    else if (e.key === 'End') px = least();
    else return;
    e.preventDefault();
    e.stopPropagation();
    save(setDock(px));
  });
  split.addEventListener('focus', describeSplit);

  // ───────────────────────────── open, shown ─────────────────────────────

  /** The panels that keep their own height (INFO) sit above Layers inside the dock: Layers keeps its least height beside them (CSS min-height). */
  function syncExtra() {
    let extra = 0;
    for (const { frame, def } of frames.values()) if (def.dock === 'bottom' && !def.grow && !frame.hidden) extra += frame.offsetHeight;
    dock.style.setProperty('--dock-extra', `${extra}px`);
  }
  // a frame changes height when the window or the font does, without any 'ui' event
  const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncExtra);
  for (const { frame, def } of frames.values()) if (def.dock === 'bottom' && !def.grow) watch?.observe(frame);

  function sync() {
    let mainShown = false;
    let dockShown = false;
    let growOpen = false; // the docked panel that takes the leftover height (Layers) is shown and open
    for (const { frame, chev, def } of frames.values()) {
      const info = app.panelInfo(def.id);
      frame.hidden = !info.shown;
      frame.classList.toggle('closed', !info.open);
      chev.title = info.open ? 'Collapse' : 'Open';
      chev.setAttribute('aria-expanded', String(info.open));
      chev.classList.toggle('closed', !info.open);
      if (def.dock === 'bottom') {
        dockShown ||= info.shown;
        growOpen ||= def.grow && info.shown && info.open;
      } else mainShown ||= info.shown;
    }
    dock.hidden = !dockShown;
    dock.classList.toggle('folded', dockShown && !growOpen); // only the heads (and INFO's rows) show: no fixed height
    hostEl.classList.toggle('dock-alone', dockShown && !mainShown); // nothing above it: it takes the whole column
    syncExtra();
    split.hidden = !(growOpen && mainShown);
    if (!split.hidden) describeSplit();
  }
  const off = app.on('ui', sync);
  sync();

  return {
    frames,
    sync,
    destroy() {
      off();
      watch?.disconnect();
      for (const b of built) b.destroy?.();
      for (const { frame } of frames.values()) frame.remove();
      main.remove();
      split.remove();
      dock.remove();
    },
  };
}
