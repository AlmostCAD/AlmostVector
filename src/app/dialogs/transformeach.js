/**
 * Object > Transform > Transform Each…: scale, move, turn and (if asked) reflect every selected object about ITS OWN reference point, in ONE
 * `object.transformEach` (one undo step). The frame, the Preview box and the Copy button are the other transform dialogs' (dialogs/transform.js).
 *
 * Random: each object gets a share (0 to 100 %) of the typed amounts, drawn once per change and kept, so OK makes exactly what the preview
 * showed; the command is given the plain numbers per object (`random`), never a seed.
 */
import { h, row, check } from '../dom.js';
import { dlgField, readFields } from './fields.js';
import { REFS, refTitle } from '../refpoint.js';
import { transformDialog } from './transform.js';
import { TRANSFORM_DEFAULTS, vectorFromFields, fieldsFromVector } from '../transform.js';

const DEG = Math.PI / 180;

/** The share of each amount one object gets with Random on, from numbers in [0, 1) (one per object and kind of amount). */
export function randomEntries(count, common, rnd = Math.random) {
  return Array.from({ length: count }, () => {
    const f = () => rnd();
    return {
      scale: [1 + f() * (common.scale[0] - 1), 1 + f() * (common.scale[1] - 1)],
      move: [common.move[0] * f(), common.move[1] * f()],
      rotate: common.rotate * f(),
    };
  });
}

export async function openTransformEach(app) {
  if (!app.selectedIds().length) {
    app.toast('Select what to transform first', 'warn');
    return false;
  }
  const mem = app.recall('transform', TRANSFORM_DEFAULTS).each;
  const prefs = app.prefs;
  const [mh, mv] = fieldsFromVector([mem.moveDx, mem.moveDy], prefs);
  const sh = dlgField(app, { key: 'sh', label: 'Horizontal', noun: 'horizontal scale', kind: 'percent', value: mem.scaleH / 100, positive: true });
  const sv = dlgField(app, { key: 'sv', label: 'Vertical', noun: 'vertical scale', kind: 'percent', value: mem.scaleV / 100, positive: true });
  const mhf = dlgField(app, { key: 'mh', label: 'Horizontal', noun: 'horizontal distance', kind: 'length', value: mh, title: 'How far to move each object across: to the right is positive' });
  const mvf = dlgField(app, { key: 'mv', label: 'Vertical', noun: 'vertical distance', kind: 'length', value: mv, title: prefs.coords === 'down' ? 'How far to move each object up or down: down is positive' : 'How far to move each object up or down: up is positive' });
  const af = dlgField(app, { key: 'angle', label: 'Angle', kind: 'angle', value: mem.angle * DEG, hint: 'Degrees. A positive angle turns counter-clockwise' });
  const rx = check('Reflect X (left and right swap places)', !!mem.reflectX);
  const ry = check('Reflect Y (top and bottom swap places)', !!mem.reflectY);
  const ref = h('select.jdv-input', { 'aria-label': 'Reference point' }, REFS.map((id) => h('option', { value: id, selected: id === mem.ref }, refTitle(id))));
  const random = check('Random', !!mem.random, null, 'Each object gets a share of these amounts, from none to all of them');
  const body = h('div.jdv-form',
    h('div.jdv-psec', 'Scale'),
    h('div.jdv-grid2', sh.el, sv.el),
    h('div.jdv-psec', 'Move'),
    h('div.jdv-grid2', mhf.el, mvf.el),
    h('div.jdv-psec', 'Rotate'),
    af.el,
    rx.el,
    ry.el,
    row('Reference point', ref, "Each object's own point stays where it is"),
    random.el);

  let rolled = null; // the draw of Random for the numbers now in the fields
  const reroll = () => { rolled = null; };
  for (const f of [sh, sv, mhf, mvf, af]) f.nf.input.addEventListener('input', reroll);
  random.input.addEventListener('change', reroll);

  return !!(await transformDialog(app, {
    title: 'TRANSFORM EACH',
    label: 'Transform each',
    body,
    width: 420,
    make: () => {
      const r = readFields([sh, sv, mhf, mvf, af]);
      if (!r.ok) {
        r.field.nf.input.classList.add('bad');
        return r;
      }
      const [dx, dy] = vectorFromFields(r.values.mh, r.values.mv, prefs);
      const common = { scale: [r.values.sh, r.values.sv], move: [dx, dy], rotate: r.values.angle, reflectX: rx.input.checked, reflectY: ry.input.checked, ref: ref.value };
      const nothing = common.scale[0] === 1 && common.scale[1] === 1 && dx === 0 && dy === 0 && r.values.angle === 0 && !common.reflectX && !common.reflectY;
      if (nothing) return { ok: false, error: 'These numbers would not change anything. Type a scale, a distance or an angle, or choose a reflection' };
      const params = { ...common };
      if (random.input.checked) {
        const n = app.selectedIds().length;
        if (!rolled || rolled.length !== n) rolled = randomEntries(n, common);
        params.random = rolled;
      }
      return {
        ok: true,
        id: 'object.transformEach',
        params,
        remember: { each: { scaleH: r.values.sh * 100, scaleV: r.values.sv * 100, moveDx: dx, moveDy: dy, angle: r.values.angle / DEG, reflectX: common.reflectX, reflectY: common.reflectY, ref: ref.value, random: random.input.checked } },
      };
    },
  }));
}
