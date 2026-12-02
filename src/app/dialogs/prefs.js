/**
 * Edit > Preferences (Ctrl+,): the settings that already change something, in plain words. Saved with app.setPrefs (kept between
 * runs by prefs.js). Nothing is listed here that does nothing yet.
 *
 * PART B: a tool that brings its own settings (snapping, smart guides ...) adds them with registerPrefsSection:
 *     registerPrefsSection({ id: 'snap', order: 50, build(app) { return { el, read() { return { ok: true, patch: { snapGrid: ... } } } } } })
 * `el` goes into the dialog under the rows below; read() gives the preference changes or { ok: false, error } in plain words.
 */
import { dialog, h, row, check } from '../dom.js';
import { dlgField, readFields, SCALE_STROKES_HINT, SCALE_CORNERS_HINT } from './fields.js';
import { formatLength } from '../../core/units.js';

const UNITS = [['frac', 'Fractions of an inch'], ['dec', 'Decimal inches'], ['mm', 'Millimeters'], ['pt', 'Points']];
const WHEELS = [['zoom', 'Zooms'], ['scroll', 'Scrolls']];
const COORDS = [['cad', 'Y up — origin at bottom-left (CAD)'], ['down', 'Y down — origin at top-left']];

const sections = [];
export function registerPrefsSection(def) {
  if (!def || typeof def.id !== 'string' || typeof def.build !== 'function') throw new Error('registerPrefsSection needs { id, build(app) }');
  if (sections.some((s) => s.id === def.id)) throw new Error(`The preferences section ${def.id} is already registered`);
  sections.push({ order: 500, ...def });
  sections.sort((a, b) => a.order - b.order);
}

export async function openPreferences(app) {
  const p = app.prefs;
  const unitsSel = h('select.jdv-input', { 'aria-label': 'Units' }, UNITS.map(([v, label]) => h('option', { value: v, selected: v === p.units }, label)));
  const coordsSel = h('select.jdv-input', { 'aria-label': 'Coordinates' }, COORDS.map(([v, label]) => h('option', { value: v, selected: v === p.coords }, label)));
  const wheelSel = h('select.jdv-input', { 'aria-label': 'Mouse wheel' }, WHEELS.map(([v, label]) => h('option', { value: v, selected: v === p.wheel }, label)));
  const example = h('small');
  const showExample = () => { example.textContent = `Lengths look like ${formatLength(3.125, { units: unitsSel.value })}`; };
  showExample();
  const units = () => unitsSel.value;
  // the number fields are the same dlgFields as in every other dialog: a bad entry stays in the box, is marked, and the dialog's error line says why
  const nudge = dlgField(app, { key: 'nudge', label: 'Nudge distance', kind: 'length', value: p.nudge, units, positive: true, hint: 'The arrow keys move the selection this far' });
  const big = dlgField(app, { key: 'bigNudge', label: 'Shift+arrow moves', noun: 'Shift+arrow multiplier', kind: 'number', value: p.bigNudge, positive: true, title: 'Shift+arrow multiplier', hint: 'times the nudge distance' });
  const strokes = check('Scale strokes', p.scaleStrokes, null, SCALE_STROKES_HINT);
  const corners = check('Scale corners', p.scaleCorners, null, SCALE_CORNERS_HINT);
  const grid = dlgField(app, { key: 'gridSize', label: 'Grid size', kind: 'length', value: p.gridSize, units, positive: true });
  const div = dlgField(app, { key: 'gridDivisions', label: 'Subdivisions', noun: 'grid subdivisions', kind: 'int', value: p.gridDivisions, min: 1, max: 100, title: 'Grid subdivisions' });
  const auto = dlgField(app, { key: 'autosaveMinutes', label: 'Autosave every (minutes)', noun: 'autosave time', what: 'a number of minutes, or 0 for off', kind: 'number', value: p.autosaveMinutes, min: 0, title: 'Autosave minutes', hint: 'A copy of unsaved work is kept this often. 0 turns it off' });
  unitsSel.addEventListener('change', () => {
    showExample();
    for (const f of [nudge, grid]) {
      const v = f.read();
      if (Number.isFinite(v)) f.set(v);
      f.refresh();
    }
  });

  const extra = sections.map((s) => ({ s, inst: s.build(app) }));
  const body = h('div.jdv-form',
    h('div.jdv-psec', 'Units and coordinates'),
    row('Units', unitsSel, example),
    row('Coordinates', coordsSel, 'The rulers, the X and Y fields and the status bar count from the artboard corner this names'),
    h('div.jdv-psec', 'Navigation'),
    row('Mouse wheel', wheelSel, 'Zooms: Shift+wheel scrolls sideways, Alt+wheel up and down. Scrolls: Ctrl+wheel zooms. A touchpad swipe always scrolls and a pinch zooms'),
    h('div.jdv-psec', 'Moving'),
    nudge.el,
    big.el,
    strokes.el,
    corners.el,
    h('div.jdv-psec', 'Grid'),
    h('div.jdv-grid2', grid.el, div.el),
    h('small', 'Shown with View > Grid'),
    h('div.jdv-psec', 'Saving'),
    auto.el,
    extra.map((x) => x.inst.el));

  function collect() {
    const r = readFields([nudge, big, grid, div, auto]);
    if (!r.ok) {
      r.field.nf.input.classList.add('bad');
      return { ok: false, error: r.error };
    }
    const patch = { units: unitsSel.value, coords: coordsSel.value, wheel: wheelSel.value, scaleStrokes: strokes.input.checked, scaleCorners: corners.input.checked, ...r.values };
    for (const { inst } of extra) {
      const x = inst.read();
      if (!x.ok) return x;
      Object.assign(patch, x.patch);
    }
    return { ok: true, patch };
  }

  const ok = await dialog({
    title: 'PREFERENCES',
    body,
    width: 460,
    buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: null }],
    validate: () => {
      const r = collect();
      return r.ok ? '' : r.error;
    },
  });
  if (!ok) return false;
  const r = collect();
  if (!r.ok) return false;
  app.setPrefs(r.patch);
  return true;
}
