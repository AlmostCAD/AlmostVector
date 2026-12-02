/**
 * Object > Path > Average…: moves the selected anchor points to their average place, so that points that should meet do (then Join).
 *
 *   Horizontal (the points line up at one height)            one horizontal line: each keeps its left-right place
 *   Vertical (the points line up one above the other)        one vertical line: each keeps its height
 *   Both (the points meet in one spot)                       all on one spot (the default)
 *
 * OK runs ONE `path.average` (one undo step, "Average"); the command runs inside the dialog's validate(), so a refusal shows on the
 * dialog's error line and the dialog stays open. The last choice is remembered for the session (app.remember('average')).
 */
import { h, dialog } from '../dom.js';
import { radio } from './fields.js';

const NEED_POINTS = 'Select two or more points to average';
export const AVERAGE_DEFAULTS = Object.freeze({ axis: 'both' });

/** The anchor points that are selected, counted over every path. */
export const selectedPointCount = (app) => Object.values(app.selection.anchors || {}).reduce((n, list) => n + list.length, 0);

export async function openAverage(app) {
  if (selectedPointCount(app) < 2) {
    app.toast(NEED_POINTS, 'warn'); // the words of the command's own refusal (path.average)
    return false;
  }
  const mem = app.recall('average', AVERAGE_DEFAULTS);
  const horizontal = radio('average-axis', mem.axis === 'horizontal', 'Horizontal (the points line up at one height)', 'horizontal');
  const vertical = radio('average-axis', mem.axis === 'vertical', 'Vertical (the points line up one above the other)', 'vertical');
  const both = radio('average-axis', mem.axis !== 'horizontal' && mem.axis !== 'vertical', 'Both (the points meet in one spot)', 'both');
  const body = h('div.jdv-form', horizontal.el, vertical.el, both.el);
  return !!(await dialog({
    title: 'AVERAGE',
    body,
    width: 400,
    onOpen: (box) => queueMicrotask(() => box.querySelector('input[type=radio]:checked')?.focus()), // the choice, not the first radio
    buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: null }],
    validate: () => {
      const axis = horizontal.input.checked ? 'horizontal' : vertical.input.checked ? 'vertical' : 'both';
      const res = app.run('path.average', { anchors: app.selection.anchors, axis }, { quiet: true });
      if (!res.ok) return res.error;
      app.remember('average', { axis });
      return '';
    },
  }));
}
