/**
 * Object > Transform: Move, Rotate, Reflect and Scale as dialogs with numbers in shop notation, plus Transform Again (Ctrl+D).
 *
 * Every dialog ends in ONE `object.transform` (one undo step): OK moves the selected objects, Copy leaves them where they are and
 * transforms a copy of them (the copies are selected afterwards). The command runs inside the dialog's validate(), so a refusal
 * ("That transform would flatten the objects to nothing") shows on the dialog's error line and the dialog stays open. What the dialogs
 * were last given is remembered (app.remember('transform')), and the matrix of the last move or transform of any kind is kept by
 * app.run for Transform Again (src/app/transform.js).
 *
 * Rotate, Scale, Reflect and Shear work about the selection's reference point: the same nine points as the Properties panel (app.refPoint).
 * Choosing another one in a dialog sets it there too. Opened from a tool (Alt+click with the Rotate, Reflect, Scale or Shear tool: tools/rotate.js ...)
 * they work about the point that was clicked instead (`{ origin }`), and the Reference point row gives way to a line saying so.
 *
 * Preview: every dialog has a Preview box (the last row of its body, remembered). While it is checked the canvas shows what OK would
 * make (app.setPreview, the very matrix OK will run), and it is gone when the dialog closes, Cancel leaving nothing behind.
 */
import { h, dialog, row, check } from '../dom.js';
import { dlgField, readFields, radio, SCALE_STROKES_HINT, SCALE_CORNERS_HINT } from './fields.js';
import { REFS, refTitle } from '../refpoint.js';
import { transformItem } from '../../core/doc/model.js';
import { findById } from '../docindex.js';
import { dryRun, previewOf } from '../dryrun.js';
import {
  TRANSFORM_DEFAULTS, vectorFromFields, fieldsFromVector, vectorFromPolar, polarFromVector, moveMatrix, rotateMatrix, scaleMatrix, reflectMatrix, shearMatrix, shearAxisAngle, referenceOf, isNothing,
} from '../transform.js';

const DEG = Math.PI / 180;
const memory = (app) => app.recall('transform', TRANSFORM_DEFAULTS);

/** There must be something selected to transform; say what to do when there is not. */
function guard(app, verb) {
  if (app.selectedIds().length) return true;
  app.toast(`Select what to ${verb} first`, 'warn');
  return false;
}

/**
 * The reference point drop-down: the nine points, starting at the one the Properties panel works from. No tooltip: the row under
 * it already says, in sight, what the point is for in this dialog (Rotate and Scale: the point that stays where it is; Reflect: the
 * mirror line goes through it), and a tooltip that repeats it, or says it another way, only gets in the way.
 */
function refSelect(app) {
  return h('select.jdv-input', { 'aria-label': 'Reference point' },
    REFS.map((id) => h('option', { value: id, selected: id === app.refPoint }, refTitle(id))));
}

/** The reference point (document inches) of the selection for the point `ref` names; null when the selection has no size. */
function originOf(app, ref) {
  return referenceOf(app.selectionBounds(app.selectedIds()), ref);
}

/**
 * The row that says what the dialog works about: the Reference point list from the menu, or (when a tool opened the dialog) a line naming the
 * point that was clicked. { el, origin() } - origin() is the point in document inches, null when the selection has no size.
 */
function aboutRow(app, origin, what) {
  if (origin) return { el: h('small', 'About the point you clicked'), origin: () => origin, ref: null };
  const ref = refSelect(app);
  return { el: row('Reference point', ref, what), origin: () => originOf(app, ref.value), ref };
}

/**
 * The frame the dialogs share: buttons OK (primary), Copy, Cancel, and the Preview box at the end of the body; `make(copy)` reads the fields and answers
 *   { ok: true, m, scaleStrokes?, scaleCorners?, remember?: patch of the memory, after?() } | { ok: false, error }
 * (or, for a dialog that is not one matrix, { ok: true, id, params } - the command and its parameters without `ids`; Transform Each)
 * and the command runs here, with `label` as the name of the undo step ("Move", "Rotate" ...: what the person chose, not "Transform").
 * Resolves 'ok', 'copy' or null.
 */
export async function transformDialog(app, { title, label, body, width = 400, make, onOpen }) {
  const mem0 = memory(app);
  const preview = check('Preview', mem0.preview !== false, 'Show the result on the drawing while this window is open');
  body.append(preview.el);

  const clear = () => {
    if (!app.preview) return;
    app.setPreview(null);
    app.requestRender();
  };
  /** What the drawing would be after OK: the objects as the very matrix (or command) will leave them. */
  const showPreview = () => {
    if (!preview.input.checked) return clear();
    const marked = new Set(body.querySelectorAll('.bad')); // make() marks a half-typed field; the preview must not
    let r;
    try {
      r = make(false);
    } catch {
      r = { ok: false };
    }
    for (const el of body.querySelectorAll('.bad')) if (!marked.has(el)) el.classList.remove('bad');
    if (!r.ok) return clear();
    const ids = app.selectedIds();
    let next = null;
    if (r.m) {
      if (isNothing(r.m)) return clear();
      const opts = { scaleStrokes: r.scaleStrokes ?? app.prefs.scaleStrokes, scaleCorners: r.scaleCorners ?? app.prefs.scaleCorners };
      const replace = new Map();
      for (const id of ids) {
        const f = findById(app.doc, id);
        if (f) replace.set(id, transformItem(f.item, r.m, opts));
      }
      next = { replace };
    } else if (r.id) {
      next = previewOf(app, dryRun(app, r.id, { ...r.params, ids }), ids);
    }
    if (!next) return clear();
    app.setPreview(next);
    app.requestRender();
  };

  let result;
  try {
    result = await dialog({
      title,
      body,
      width,
      onOpen: (box) => {
        box.addEventListener('input', showPreview);
        box.addEventListener('change', showPreview);
        preview.input.addEventListener('change', () => app.remember('transform', { ...memory(app), preview: preview.input.checked }));
        onOpen?.(box);
        showPreview();
      },
      buttons: [{ label: 'OK', value: 'ok', primary: true }, { label: 'Copy', value: 'copy', validate: true }, { label: 'Cancel', value: null }],
      validate: (which) => {
        const copy = which === 'copy';
        const r = make(copy);
        if (!r.ok) return r.error;
        const params = r.id
          ? { ...r.params, ids: app.selectedIds(), label, ...(copy ? { copy: true } : {}) }
          : { m: r.m, ids: app.selectedIds(), label, ...(copy ? { copy: true } : {}), ...(r.scaleStrokes === undefined ? {} : { scaleStrokes: r.scaleStrokes }), ...(r.scaleCorners === undefined ? {} : { scaleCorners: r.scaleCorners }) };
        clear(); // the picture of what would be, gone before the real thing is made
        const res = app.run(r.id || 'object.transform', params, { quiet: true });
        if (!res.ok) {
          showPreview();
          return res.error;
        }
        if (r.remember) app.remember('transform', { ...memory(app), ...r.remember });
        r.after?.();
        return '';
      },
    });
  } finally {
    clear();
  }
  return result;
}

// ───────────────────────────── Move ─────────────────────────────

/** Object > Transform > Move…: across and up (Horizontal, Vertical), or Distance and Angle; the two pairs follow each other. */
export async function openMove(app) {
  if (!guard(app, 'move')) return false;
  const mem = memory(app);
  const prefs = app.prefs;
  const [h0, v0] = fieldsFromVector([mem.moveDx, mem.moveDy], prefs);
  const polar = polarFromVector([mem.moveDx, mem.moveDy]);
  const hf = dlgField(app, { key: 'h', label: 'Horizontal', noun: 'horizontal distance', kind: 'length', value: h0, title: 'How far to move across: to the right is positive' });
  const vf = dlgField(app, { key: 'v', label: 'Vertical', noun: 'vertical distance', kind: 'length', value: v0, title: prefs.coords === 'down' ? 'How far to move up or down: down is positive' : 'How far to move up or down: up is positive' });
  const df = dlgField(app, { key: 'd', label: 'Distance', kind: 'length', value: polar.distance, min: 0, title: 'How far to move, along the angle' });
  const af = dlgField(app, { key: 'a', label: 'Angle', noun: 'angle', kind: 'angle', value: polar.angle, title: 'Direction of the move in degrees, counter-clockwise from the right' });

  let edited = 'xy'; // the pair the person typed in last is the one that counts; the other follows it
  const follow = (from) => {
    edited = from;
    if (from === 'xy') {
      const a = hf.read();
      const b = vf.read();
      if (!Number.isFinite(a) || !Number.isFinite(b)) return;
      const p = polarFromVector(vectorFromFields(a, b, prefs));
      df.set(p.distance);
      af.set(p.angle);
    } else {
      const d = df.read();
      const an = af.read();
      if (!Number.isFinite(d) || !Number.isFinite(an)) return;
      const [a, b] = fieldsFromVector(vectorFromPolar(d, an), prefs);
      hf.set(a);
      vf.set(b);
    }
  };
  for (const f of [hf, vf]) f.nf.input.addEventListener('input', () => follow('xy'));
  for (const f of [df, af]) f.nf.input.addEventListener('input', () => follow('da'));

  const body = h('div.jdv-form',
    h('div.jdv-grid2', hf.el, vf.el),
    h('div.jdv-grid2', df.el, af.el),
    h('small', 'Type how far across and up, or how far in which direction: the other pair follows. The angle is counter-clockwise from the right'));

  return !!(await transformDialog(app, {
    title: 'MOVE',
    label: 'Move',
    body,
    make: () => {
      const pair = edited === 'xy' ? [hf, vf] : [df, af];
      const r = readFields(pair);
      if (!r.ok) {
        r.field.nf.input.classList.add('bad');
        return r;
      }
      const [dx, dy] = edited === 'xy' ? vectorFromFields(r.values.h, r.values.v, prefs) : vectorFromPolar(r.values.d, r.values.a);
      const m = moveMatrix(dx, dy);
      if (isNothing(m)) return { ok: false, error: 'A move of zero would not move anything. Type how far to move' };
      return { ok: true, m, remember: { moveDx: dx, moveDy: dy } };
    },
  }));
}

// ───────────────────────────── Rotate ─────────────────────────────

/** Object > Transform > Rotate…: an angle in degrees about the reference point (or about `origin`, the point the Rotate tool was clicked at). */
export async function openRotate(app, { origin = null } = {}) {
  if (!guard(app, 'rotate')) return false;
  const mem = memory(app);
  const af = dlgField(app, { key: 'angle', label: 'Angle', kind: 'angle', value: mem.angle * DEG, hint: 'Degrees. A positive angle turns counter-clockwise' });
  const about = aboutRow(app, origin, 'The point of the selection that stays where it is');
  const body = h('div.jdv-form', af.el, about.el);

  return !!(await transformDialog(app, {
    title: 'ROTATE',
    label: 'Rotate',
    body,
    make: () => {
      const r = readFields([af]);
      if (!r.ok) {
        af.nf.input.classList.add('bad');
        return r;
      }
      const pivot = about.origin();
      if (!pivot) return { ok: false, error: 'The selection has no size to turn about' };
      const m = rotateMatrix(r.values.angle, pivot);
      if (isNothing(m)) return { ok: false, error: 'An angle of 0 (or a whole number of turns) would not turn anything. Type an angle' };
      return { ok: true, m, remember: { angle: r.values.angle / DEG }, after: () => about.ref && setReference(app, about.ref.value) };
    },
  }));
}

// ───────────────────────────── Scale ─────────────────────────────

/** Object > Transform > Scale…: one percentage (Uniform) or a Horizontal and a Vertical one, about the reference point (or `origin`). */
export async function openScale(app, { origin = null } = {}) {
  if (!guard(app, 'scale')) return false;
  const mem = memory(app);
  const uniform = radio('scale-how', !!mem.scaleUniform, 'Uniform', 'uniform');
  const odd = radio('scale-how', !mem.scaleUniform, 'Non-uniform', 'odd');
  const sf = dlgField(app, { key: 's', label: 'Scale', noun: 'scale', kind: 'percent', value: mem.scalePct / 100, positive: true, hint: '100% is the size it is now' });
  const hf = dlgField(app, { key: 'h', label: 'Horizontal', noun: 'horizontal scale', kind: 'percent', value: mem.scaleH / 100, positive: true });
  const vf = dlgField(app, { key: 'v', label: 'Vertical', noun: 'vertical scale', kind: 'percent', value: mem.scaleV / 100, positive: true });
  const about = aboutRow(app, origin, 'The point of the selection that stays where it is');
  const strokes = check('Scale strokes', app.prefs.scaleStrokes, null, SCALE_STROKES_HINT); // the same choice, with the same words, as in Preferences
  const corners = check('Scale corners', app.prefs.scaleCorners, null, SCALE_CORNERS_HINT);
  // clicking into a group's field, or typing in it, chooses that group (the dialog's own first focus must not: it would undo the remembered choice)
  const choose = (radioBtn, fields) => {
    for (const f of fields) for (const ev of ['pointerdown', 'input']) f.nf.input.addEventListener(ev, () => { radioBtn.input.checked = true; });
  };
  choose(uniform, [sf]);
  choose(odd, [hf, vf]);
  const body = h('div.jdv-form',
    uniform.el,
    h('div.jdv-nested', sf.el),
    odd.el,
    h('div.jdv-nested', h('div.jdv-grid2', hf.el, vf.el)),
    about.el,
    strokes.el,
    corners.el);

  return !!(await transformDialog(app, {
    title: 'SCALE',
    label: 'Scale',
    body,
    make: () => {
      const isUniform = uniform.input.checked;
      const r = readFields(isUniform ? [sf] : [hf, vf]);
      if (!r.ok) {
        r.field.nf.input.classList.add('bad');
        return r;
      }
      const sx = isUniform ? r.values.s : r.values.h;
      const sy = isUniform ? r.values.s : r.values.v;
      const pivot = about.origin();
      if (!pivot) return { ok: false, error: 'The selection has no size to scale about' };
      const m = scaleMatrix(sx, sy, pivot);
      if (isNothing(m)) return { ok: false, error: 'A scale of 100% would not change anything. Type a percentage' };
      const keep = strokes.input.checked;
      const keepCorners = corners.input.checked;
      return {
        ok: true,
        m,
        scaleStrokes: keep,
        scaleCorners: keepCorners,
        remember: { scaleUniform: isUniform, ...(isUniform ? { scalePct: sx * 100 } : { scaleH: sx * 100, scaleV: sy * 100 }) },
        after: () => {
          if (about.ref) setReference(app, about.ref.value);
          if (keep !== app.prefs.scaleStrokes || keepCorners !== app.prefs.scaleCorners) app.setPrefs({ scaleStrokes: keep, scaleCorners: keepCorners }); // the boxes and the preferences are one choice
        },
      };
    },
  }));
}

// ───────────────────────────── Reflect ─────────────────────────────

/** Object > Transform > Reflect…: a horizontal, vertical or tilted mirror line through the reference point (or through `origin`). */
export async function openReflect(app, { origin = null } = {}) {
  if (!guard(app, 'reflect')) return false;
  const mem = memory(app);
  const horizontal = radio('reflect-axis', mem.reflectAxis === 'h', 'Horizontal axis (top and bottom swap places)', 'h');
  const vertical = radio('reflect-axis', mem.reflectAxis === 'v', 'Vertical axis (left and right swap places)', 'v');
  const tilted = radio('reflect-axis', mem.reflectAxis === 'angle', 'Angle', 'angle');
  const af = dlgField(app, { key: 'angle', label: 'Angle of the axis', noun: 'angle', kind: 'angle', value: mem.reflectAngle * DEG, hint: 'Degrees, counter-clockwise from the right' });
  const about = aboutRow(app, origin, 'The mirror line goes through this point of the selection');
  for (const ev of ['pointerdown', 'input']) af.nf.input.addEventListener(ev, () => { tilted.input.checked = true; }); // not on focus: see Scale
  const body = h('div.jdv-form',
    horizontal.el, vertical.el, tilted.el,
    h('div.jdv-nested', af.el),
    about.el);

  return !!(await transformDialog(app, {
    title: 'REFLECT',
    label: 'Reflect',
    body,
    onOpen: (box) => queueMicrotask(() => box.querySelector('input[type=radio]:checked')?.focus()), // the choice, not the angle field
    make: () => {
      const axis = horizontal.input.checked ? 'h' : vertical.input.checked ? 'v' : 'angle';
      let angle = 0;
      if (axis === 'angle') {
        const r = readFields([af]);
        if (!r.ok) {
          af.nf.input.classList.add('bad');
          return r;
        }
        angle = r.values.angle;
      }
      const pivot = about.origin();
      if (!pivot) return { ok: false, error: 'The selection has no size to reflect about' };
      return {
        ok: true,
        m: reflectMatrix(axis, angle, pivot),
        remember: { reflectAxis: axis, ...(axis === 'angle' ? { reflectAngle: angle / DEG } : {}) },
        after: () => about.ref && setReference(app, about.ref.value),
      };
    },
  }));
}

// ───────────────────────────── Shear ─────────────────────────────

/** Object > Transform > Shear…: a slant of so many degrees along a horizontal, vertical or tilted axis through the reference point (or `origin`). */
export async function openShear(app, { origin = null } = {}) {
  if (!guard(app, 'shear')) return false;
  const mem = memory(app);
  const sf = dlgField(app, { key: 'shear', label: 'Shear angle', noun: 'shear angle', kind: 'angle', value: mem.shearAngle * DEG, hint: 'Degrees. Along a horizontal axis a positive angle leans the top to the right' });
  const horizontal = radio('shear-axis', mem.shearAxis === 'h', 'Horizontal axis (the top slides sideways, the height stays)', 'h');
  const vertical = radio('shear-axis', mem.shearAxis === 'v', 'Vertical axis (the sides slide up or down, the width stays)', 'v');
  const tilted = radio('shear-axis', mem.shearAxis === 'angle', 'Angle', 'angle');
  const af = dlgField(app, { key: 'angle', label: 'Angle of the axis', noun: 'angle', kind: 'angle', value: mem.shearAxisAngle * DEG, hint: 'Degrees, counter-clockwise from the right' });
  const about = aboutRow(app, origin, 'The shear axis goes through this point of the selection');
  for (const ev of ['pointerdown', 'input']) af.nf.input.addEventListener(ev, () => { tilted.input.checked = true; }); // not on focus: see Scale
  const body = h('div.jdv-form',
    sf.el,
    horizontal.el, vertical.el, tilted.el,
    h('div.jdv-nested', af.el),
    about.el);

  return !!(await transformDialog(app, {
    title: 'SHEAR',
    label: 'Shear',
    body,
    make: () => {
      const axis = horizontal.input.checked ? 'h' : vertical.input.checked ? 'v' : 'angle';
      const r = readFields(axis === 'angle' ? [sf, af] : [sf]);
      if (!r.ok) {
        r.field.nf.input.classList.add('bad');
        return r;
      }
      const angle = r.values.shear;
      if (Math.abs(angle) >= (89.9 * Math.PI) / 180) return { ok: false, error: 'The shear angle must be less than 90 degrees either way' };
      const pivot = about.origin();
      if (!pivot) return { ok: false, error: 'The selection has no size to shear about' };
      const m = shearMatrix(shearAxisAngle(axis, axis === 'angle' ? r.values.angle : 0), angle, pivot);
      if (isNothing(m)) return { ok: false, error: 'A shear of 0 degrees would not change anything. Type an angle' };
      return {
        ok: true,
        m,
        remember: { shearAxis: axis, shearAngle: angle / DEG, ...(axis === 'angle' ? { shearAxisAngle: r.values.angle / DEG } : {}) },
        after: () => about.ref && setReference(app, about.ref.value),
      };
    },
  }));
}

/** The reference point chosen in a dialog becomes the Properties panel's too (one choice, shown in both places). */
function setReference(app, id) {
  if (id === app.refPoint) return;
  app.refPoint = id;
  app.emit('ui');
}

// ───────────────────────────── Transform Again ─────────────────────────────

/** Object > Transform > Transform Again (Ctrl+D): the last move, rotation, scale or reflection (a Copy too), on what is selected now. */
export function transformAgain(app) {
  const last = app.lastTransform;
  if (!last) {
    app.toast('There is nothing to repeat yet. Move, rotate, scale or reflect something first', 'warn');
    return false;
  }
  return app.run(last.id, { ...last.params }).ok;
}
