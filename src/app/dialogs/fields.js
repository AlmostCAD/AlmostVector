/**
 * The number fields of the option dialogs (Move, Rotate, Scale, Reflect, Offset Path, the shape sizes, the exports): a label, a field that
 * reads shop notation in the display unit (numberField in dom.js), and the words the dialog says when the text is not a number.
 *
 *   const w = dlgField(app, { key: 'w', label: 'Width', kind: 'length', value: 3, positive: true });
 *   w.el                     the labelled row for the body of a dialog
 *   readFields([w, h])       -> { ok: true, values: { w: 3, h: 2 } } | { ok: false, error: 'The width must be a length above zero, like 8-1/2 or 36in', field }
 *
 * A field may carry a `noun` for the sentence ("horizontal distance"); without one the label, lower case, is used. A field whose limits
 * are better said in its own words carries `what` ("a number of minutes, or 0 for off") instead of the sentence made from its kind.
 *
 * Inside a dialog Enter presses the primary button before the field would commit, so a dialog reads the fields itself (read()) in
 * its validate() and after OK; a text that is not a number stays in the field, marked, with the complaint on the dialog's error line.
 */
import { h, row, numberField, dialogFieldError, lengthTooLarge, withHint } from '../dom.js';
import { MAX_LENGTH } from '../../core/units.js';

/** What the Scale strokes choice does, in the Scale dialog and in Preferences (one choice, one name, one explanation). */
export const SCALE_STROKES_HINT = 'Line weights grow and shrink with the shape when an object is scaled';

/** What the Scale corners choice does, in the Scale dialog and in Preferences. */
export const SCALE_CORNERS_HINT = 'Rounded corners grow and shrink with the shape';

const range = (f) => {
  if (Number.isFinite(f.min) && Number.isFinite(f.max)) return ` from ${f.min} to ${f.max}`;
  if (Number.isFinite(f.min)) return ` of ${f.min} or more`;
  if (Number.isFinite(f.max)) return ` of ${f.max} or less`;
  return '';
};

/** What a field wants, in words: "a length above zero, like 8-1/2 or 36in". */
const WHAT = {
  length: (f) => (f.positive ? 'a length above zero, like 8-1/2 or 36in' : f.min === 0 ? 'a length of zero or more, like 1/8 or 3mm' : 'a length, like 1/8 or 3mm'),
  angle: () => 'a number of degrees, like 45 or -90',
  int: (f) => `a whole number${range(f)}`,
  number: (f) => `a number${f.positive ? ' above zero' : ''}${range(f)}`,
  percent: (f) => `a percentage${f.positive ? ' above zero' : ''}, like 150%`,
  pt: () => 'a weight in points, like 1 or 0.5',
};

/**
 * One labelled field of a dialog. spec: { key, label, kind, value, positive, min, max, hint, title, units, noun, what, onCommit }.
 * `units` is a function giving the display unit (default: the preferences'); `onCommit(value)` runs when a good number is entered.
 * The row is `el`; `nf.el` is the bare input for a dialog that lays its fields out itself (Width x Height side by side).
 */
export function dlgField(app, { key, label, kind = 'length', value = NaN, positive = false, min = -Infinity, max = Infinity, hint, title = label, units, noun, what, onCommit } = {}) {
  const unitsOf = units || (() => app.prefs.units);
  const nf = numberField({ kind, value, units: unitsOf, positive, min, max, keepBad: true, onError: dialogFieldError, title, onCommit });
  return { key, label, noun: noun || label.toLowerCase(), what, kind, positive, min, max, units: unitsOf, nf, el: row(label, nf.el, hint), read: () => nf.read(), set: (v) => nf.set(v), refresh: () => nf.refresh() };
}

/** A length or a stroke weight: the kinds MAX_LENGTH limits. */
const isLength = (f) => f.kind === 'length' || f.kind === 'pt';

/** The numbers in the fields, checked: every one a number inside its limits (a length also inside MAX_LENGTH, 10,000 in either way). */
export function readFields(fields) {
  const values = {};
  for (const f of fields) {
    const v = f.read();
    if (Number.isFinite(v) && isLength(f) && Math.abs(v) > MAX_LENGTH) {
      return { ok: false, error: `The ${f.noun} is too large: ${lengthTooLarge(f.kind, f.units?.())}`, field: f };
    }
    if (!Number.isFinite(v) || (f.positive && !(v > 0)) || v < f.min || v > f.max) {
      return { ok: false, error: `The ${f.noun} must be ${f.what || WHAT[f.kind](f)}`, field: f };
    }
    values[f.key] = v;
  }
  return { ok: true, values };
}

/** The validate() of a dialog whose body holds these fields (plus an optional extra check of the values). */
export function validateFields(fields, extra) {
  return () => {
    const r = readFields(fields);
    if (!r.ok) {
      r.field.nf.input.classList.add('bad');
      return r.error;
    }
    return extra ? extra(r.values) || '' : '';
  };
}

/**
 * A radio button with its label (the choices of Scale, Reflect and the export dialogs): { input, el }. `hint` is a sentence under the
 * label, for a choice that needs explaining. Choose a group by pointerdown / input on its fields, never by focus: the dialog's own first
 * focus must not undo a remembered choice.
 */
export function radio(name, checked, label, value, hint) {
  const input = h('input', { type: 'radio', name, value, checked });
  const line = h('label.jdv-chk.row', input, label);
  return { input, el: hint ? withHint(line, hint) : line };
}
