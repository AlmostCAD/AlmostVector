/**
 * INFO: numbers about what is happening, read-only (no field in it takes typing).
 *
 *   nothing selected    X and Y of the pointer while it is over the drawing
 *   a selection         X, Y (of the reference point the Properties panel works from), W and H of the selected objects
 *   a gesture running   the live numbers of the tool that is dragging (src/app/liveinfo.js): dX and dY and D and Angle while moving,
 *                       W, H and Scale while scaling, Angle while rotating, D and Angle and dX and dY while measuring, the size
 *                       of a shape while it is drawn
 *
 * The panel is docked at the bottom of the right column, above Layers (panels/panel.js), so it does not scroll away with Properties and
 * Align: its numbers are on screen at any window size. Two rows side by side (X Y / W H), four rows whatever the gesture.
 * Lengths are in the display unit and the coordinate style of the preferences. The panel always has four rows, so the panels below it
 * do not jump when a gesture starts; the rows a moment does not need are empty. Clicking a number copies it as text, in the display
 * unit (the Measure tool leaves its numbers here so they can be copied after the drag).
 */
import { registerPanel } from './registry.js';
import { h } from '../dom.js';
import { getLiveInfo, infoRows, boxRows, pointerRows } from '../liveinfo.js';

const ROWS = 4;
/** Labels shown when the rows are empty, so the panel keeps its look: X Y W H. */
const IDLE_LABELS = ['X', 'Y', 'W', 'H'];

registerPanel({
  id: 'info',
  title: 'INFO',
  order: 25,
  dock: 'bottom', // pinned above Layers, not in the scrolling part: its numbers are on screen at any window size and while the panels above scroll
  build(app) {
    const rows = Array.from({ length: ROWS }, (_, i) => {
      const label = h('span.jdv-plabel', IDLE_LABELS[i]);
      const value = h('span.jdv-pval.jdv-infoval', { role: 'button', tabindex: 0, title: 'Click to copy', style: { cursor: 'pointer', userSelect: 'text' } });
      const el = h('div.jdv-prow', { dataset: { row: String(i) } }, label, value);
      return { el, label, value };
    });
    const el = h('div.jdv-info.jdv-ppair', rows.map((r) => r.el));

    let box = null; // the selection's box, worked out when the selection or the drawing changes (not on every move of the pointer)
    const measureBox = () => {
      const ids = app.selectedIds();
      box = ids.length ? app.selectionBounds(ids) : null;
    };

    /** What the rows say now: the live numbers of a gesture, else the selection, else the pointer. */
    function current() {
      const ctx = { artboard: app.activeArtboard(), prefs: app.prefs };
      const live = getLiveInfo(app);
      if (live) {
        const r = infoRows(live, ctx);
        if (r.length) return { list: r, live: true };
      }
      if (box) return { list: boxRows(box, app.refPoint, ctx), live: false };
      return { list: pointerRows(app.pointer?.doc, app.view.zoom, ctx), live: false };
    }

    function refresh() {
      const { list, live } = current();
      rows.forEach((r, i) => {
        const item = list[i];
        const label = item ? item.label : IDLE_LABELS[i];
        const value = item ? item.value : '';
        if (r.label.textContent !== label) r.label.textContent = label;
        if (r.value.textContent !== value) r.value.textContent = value;
        r.el.dataset.key = item ? item.key : '';
        r.value.setAttribute('aria-label', item ? `${label} ${value}, click to copy` : '');
        r.value.style.visibility = item ? '' : 'hidden';
        r.label.style.visibility = item || !live ? '' : 'hidden'; // a gesture that needs fewer rows leaves the rest blank; an idle panel keeps X Y W H
      });
    }
    const update = () => {
      measureBox();
      refresh();
    };

    async function copy(r) {
      const text = r.value.textContent;
      if (!text) return;
      try {
        await app.host?.clipboardWrite?.({ text });
      } catch {
        // the system clipboard is not reachable: the number is still on the screen
      }
      app.toast(`${r.label.textContent} copied: ${text}`);
    }
    rows.forEach((r) => {
      r.value.addEventListener('click', () => copy(r));
      r.value.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          copy(r);
        }
      });
    });

    const offs = ['selection', 'change', 'session', 'ui'].map((t) => app.on(t, update));
    offs.push(...['pointer', 'prefs', 'view', 'liveinfo', 'tool'].map((t) => app.on(t, refresh)));
    update();
    return { el, refresh, destroy: () => offs.forEach((o) => o()) };
  },
});
