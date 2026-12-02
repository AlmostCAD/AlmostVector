/**
 * Edit > Preferences, the SNAPPING section (part B): the one setting of snapping that is a number, `prefs.snapTolPx`, how many screen
 * pixels away the pointer may be and still pull on a point or a guide (src/app/snap.js). The same distance is how far from a line or a
 * point a click still picks it (Selection, Direct Selection, Pen, Scissors, Eyedropper), so the text says both.
 * The switches (Snapping, Smart Guides, Snap to Point, Snap to Grid) are in the View menu, where they can be reached while drawing; they are
 * not repeated here. Registered once, when the snapping menu entries are loaded (catalog/snapping.js imports this file).
 */
import { h } from '../dom.js';
import { dlgField, readFields } from './fields.js';
import { registerPrefsSection } from './prefs.js';

export const SNAP_MIN_PX = 1;
export const SNAP_MAX_PX = 50;

registerPrefsSection({
  id: 'snapping',
  order: 100,
  build(app) {
    // the same dlgField as every other number in the dialogs: a bad entry stays in the box, is marked, and the error line says why
    const distance = dlgField(app, {
      key: 'snapTolPx', label: 'Snap distance (pixels)', noun: 'snap distance', what: `a number of pixels from ${SNAP_MIN_PX} to ${SNAP_MAX_PX}`, kind: 'number', value: app.prefs.snapTolPx, min: SNAP_MIN_PX, max: SNAP_MAX_PX, title: 'Snap distance',
      hint: 'How close the pointer must come to a point or a guide to snap to it, and to a line or a point to pick it by clicking',
    });
    // a fragment, so the heading, the row and the note are children of the dialog's form itself, spaced and coloured like the rows above
    const el = document.createDocumentFragment();
    el.append(
      h('div.jdv-psec', 'Snapping'),
      distance.el,
      h('small', 'F3 switches snapping on and off. Smart Guides, Snap to Point and Snap to Grid are switched in the View menu'));
    return {
      el,
      read() {
        const r = readFields([distance]);
        if (!r.ok) {
          distance.nf.input.classList.add('bad');
          return { ok: false, error: r.error };
        }
        return { ok: true, patch: { snapTolPx: r.values.snapTolPx } };
      },
    };
  },
});
