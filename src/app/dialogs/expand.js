/**
 * Object > Expand…: turns what is selected into plain geometry. Two choices, shown only where they apply:
 *   Object   a live shape (rectangle, ellipse, polygon, star, line) becomes a plain path (the same as Object > Expand Shape)
 *   Stroke   the stroke becomes a filled shape with the outline of the line (the same as Object > Path > Outline Stroke); a path that also has
 *            a fill gives the fill and the outline, grouped
 * OK runs ONE `object.expand` (one undo step, "Expand"); a refusal shows on the dialog's error line and the dialog stays open.
 */
import { h, dialog, check } from '../dom.js';
import { selectedPaths } from '../catalog/helpers.js';

export const EXPAND_DEFAULTS = Object.freeze({ object: true, stroke: true });

export async function openExpand(app) {
  const paths = selectedPaths(app);
  const hasShape = paths.some((p) => p.shape);
  const hasStroke = paths.some((p) => p.style.stroke && p.style.stroke.width > 0);
  if (!hasShape && !hasStroke) {
    app.toast('There is nothing to expand in the selection', 'warn');
    return false;
  }
  const mem = app.recall('expand', EXPAND_DEFAULTS);
  const object = hasShape ? check('Object', mem.object !== false, null, 'A live shape becomes a plain path; its corner radius and sides can no longer be changed') : null;
  const stroke = hasStroke ? check('Stroke', mem.stroke !== false, null, 'The line becomes a shape filled with the line\'s color, with the same outline') : null;
  const body = h('div.jdv-form', object?.el, stroke?.el);
  return !!(await dialog({
    title: 'EXPAND',
    body,
    width: 440,
    buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: null }],
    validate: () => {
      const choice = { object: !!object?.input.checked, stroke: !!stroke?.input.checked };
      const res = app.run('object.expand', choice, { quiet: true });
      if (!res.ok) return res.error;
      app.remember('expand', { object: object ? choice.object : mem.object !== false, stroke: stroke ? choice.stroke : mem.stroke !== false });
      return '';
    },
  }));
}
