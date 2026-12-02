/**
 * "Choose the units": the question a DXF file that does not say what its numbers mean asks (File > Open and File > Place). A DXF stores
 * plain numbers; whether 25.4 is an inch or a millimetre is written in the header, and many files leave it out. The question shows what
 * each answer would make of THIS drawing ("That makes the drawing 12" x 6""), so a wrong guess is easy to see.
 *
 *   askDxfUnits(app, { name, verb: 'Open' | 'Place', bounds, metric }) -> 'in' | 'mm' | 'ft' | 'cm' | 'm' | null (Cancel)
 *     bounds   [minx, miny, maxx, maxy] of the drawing as the numbers in the file say (read as inches, which is what the reader assumes)
 *     metric   the file is marked metric: Millimeters is offered first
 * The answer is remembered (app.recall('dxfUnits')) and offered again next time. The reader (src/core/io/dxf-import.js) takes the answer as
 * `{ units }`.
 */
import { h, dialog, row } from '../dom.js';
import { fmtLen } from '../format.js';

/** [value for the reader, name in the question, inches in one of them]. */
export const DXF_UNIT_CHOICES = Object.freeze([
  ['in', 'Inches', 1],
  ['mm', 'Millimeters', 1 / 25.4],
  ['ft', 'Feet', 12],
  ['cm', 'Centimeters', 1 / 2.54],
  ['m', 'Meters', 100 / 2.54],
]);

/** The unit offered first: a metric file says Millimeters, else what was chosen last time, else the units the program shows. */
export function startingUnit(app, { metric = false } = {}) {
  const known = (u) => DXF_UNIT_CHOICES.some((c) => c[0] === u);
  if (metric) return 'mm';
  const saved = app.recall('dxfUnits', {}).units;
  if (known(saved)) return saved;
  return app.prefs?.units === 'mm' ? 'mm' : 'in';
}

/** "That makes the drawing 12" x 6"" for a unit: the size in the display unit, written like every other size (a hint line: no full stop); '' when the drawing has no size to talk about. */
export function sizeSentence(app, bounds, unit) {
  const choice = DXF_UNIT_CHOICES.find((c) => c[0] === unit);
  if (!choice || !Array.isArray(bounds) || bounds.length < 4) return '';
  const w = (bounds[2] - bounds[0]) * choice[2];
  const hh = (bounds[3] - bounds[1]) * choice[2];
  if (!Number.isFinite(w) || !Number.isFinite(hh) || (w <= 0 && hh <= 0)) return '';
  return `That makes the drawing ${fmtLen(w, app.prefs)} x ${fmtLen(hh, app.prefs)}`;
}

export async function askDxfUnits(app, { name = 'This file', verb = 'Open', bounds = null, metric = false } = {}) {
  const start = startingUnit(app, { metric });
  const select = h('select.jdv-input', { 'aria-label': 'Units' },
    DXF_UNIT_CHOICES.map(([v, label]) => h('option', { value: v, selected: v === start }, label)));
  const size = h('small.jdv-sizeline', sizeSentence(app, bounds, start));
  select.addEventListener('change', () => { size.textContent = sizeSentence(app, bounds, select.value); });
  const body = h('div.jdv-form',
    h('div.jdv-dlg-text', `${name} does not say what its numbers are measured in.${metric ? ' It is marked as metric.' : ''} Choose the units to read it in.`),
    row('Units', select, size));
  const ok = await dialog({
    title: 'Choose the units',
    body,
    width: 440,
    buttons: [{ label: verb, value: true, primary: true }, { label: 'Cancel', value: null }],
  });
  if (!ok) return null;
  const units = select.value;
  app.remember('dxfUnits', { units });
  return units;
}
