/**
 * PROPERTIES: what the selected objects are and look like, and the fields that change them.
 *
 *   TRANSFORM   reference point (3 x 3), X Y, W H (two to a row), Rotate - lengths in the display unit and coordinate style of the
 *                                                                    preferences; typed like any length (3-1/8, 25mm, 2'-6")
 *   SHAPE       only for ONE selected live shape, right under TRANSFORM: rectangle corner radius, ellipse size, polygon sides and
 *               radius, star points and radii
 *   APPEARANCE  Fill, Stroke (color picker), Weight (pt), Cap and Join (two to a row), Dash
 *   OPACITY     slider + percent
 *
 * Each section folds up and open again with the chevron at the left of its name; which ones are folded is remembered
 * (app.remember('properties', { closed: ['appearance', ...] })) and kept for the next run.
 *
 * Every edit is ONE command (object.move / object.transform / object.setStyle / object.setShape). A field that disagrees between
 * the selected objects shows "Mixed" and a swatch that is a mix; typing in it sets all of them. Rotate is "turn by": it starts at
 * 0 and turns the selection by what is typed, about the reference point.
 *
 * With nothing selected the fields stay where they are, switched off and empty, under the line "Nothing selected": the panels below
 * (Layers) must not jump when the selection starts or ends, or a double-click on a row would land on something else.
 */
import { registerPanel } from './registry.js';
import { h, ico, numberField } from '../dom.js';
import { openColorPicker } from '../colorpicker.js';
import { toDisplay, fromDisplay } from '../../core/units.js';
import { scale as mScale, rotate as mRotate } from '../../core/geom/mat.js';
import { selectedPaths } from '../catalog/helpers.js';
import { REFS, REF_NAMES, refPointIn } from '../refpoint.js';
import { selectionSummary } from '../format.js';
import { SIDES } from '../dialogs/shapesize.js';
import { ownFrame, ownResizeMatrix } from '../shapes.js';
import dashes from '../../data/dashes.json' with { type: 'json' };

const CAPS = [['butt', 'cap-butt', 'Flat End'], ['round', 'cap-round', 'Round End'], ['square', 'cap-square', 'Square End']];
const JOINS = [['miter', 'join-miter', 'Miter Corner'], ['round', 'join-round', 'Round Corner'], ['bevel', 'join-bevel', 'Bevel Corner']];
const PT = 1 / 72;

/** { value } when every item agrees, { mixed: true } when they do not, { none: true } when there is nothing. */
function agree(values, eq = (a, b) => a === b) {
  if (!values.length) return { none: true };
  return values.every((v) => eq(v, values[0])) ? { value: values[0] } : { mixed: true };
}
const sameDash = (a, b) => (a === null && b === null) || (!!a && !!b && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9));
const dashIndex = (dash) => dashes.findIndex((d) => sameDash(d.pt ? d.pt.map((v) => v * PT) : null, dash));

/** The fields of a live shape, by kind. `of`/`to` convert between the stored value and the field (an ellipse shows its width, not its radius). */
const SHAPE_FIELDS = {
  rect: [{ label: 'Corner radius', key: 'r', kind: 'length', min: 0 }],
  ellipse: [
    { label: 'Width', key: 'rx', kind: 'length', positive: true, of: (v) => v * 2, to: (v) => v / 2 },
    { label: 'Height', key: 'ry', kind: 'length', positive: true, of: (v) => v * 2, to: (v) => v / 2 },
  ],
  polygon: [{ label: 'Sides', key: 'n', kind: 'int', min: SIDES.min, max: SIDES.max }, { label: 'Radius', key: 'r', kind: 'length', positive: true }],
  star: [
    { label: 'Points', key: 'n', kind: 'int', min: SIDES.min, max: SIDES.max },
    { label: 'Outer radius', key: 'r1', kind: 'length', positive: true },
    { label: 'Inner radius', key: 'r2', kind: 'length', positive: true },
  ],
  line: [],
};

registerPanel({
  id: 'properties',
  title: 'PROPERTIES',
  order: 10,
  build(app) {
    const units = () => app.prefs.units;
    const err = (m) => app.toast(m, 'error');
    const prow = (label, ...controls) => h('div.jdv-prow', h('span.jdv-plabel', label), ...controls);
    const field = (opts) => numberField({ units, onError: err, ...opts });

    // ───────────────────────────── transform ─────────────────────────────
    const refButtons = REFS.map((id) => h('button.jdv-refpt', { type: 'button', title: `Work from the ${REF_NAMES[id]}`, 'aria-label': `Reference point: ${REF_NAMES[id]}`, dataset: { ref: id }, onclick: () => { app.refPoint = id; app.emit('ui'); } }));
    const refGrid = h('div.jdv-refgrid', { role: 'group', 'aria-label': 'Reference point' }, refButtons);

    const xf = field({ title: 'Position across, from the artboard origin', onCommit: (v) => setX(v) });
    const yf = field({ title: 'Position up or down, from the artboard origin', onCommit: (v) => setY(v) });
    const wf = field({ title: 'Width of the selection', positive: true, onCommit: (v) => setSize('w', v) });
    const hf = field({ title: 'Height of the selection', positive: true, onCommit: (v) => setSize('h', v) });
    const rf = field({ kind: 'angle', value: 0, title: 'Turn the selection by this many degrees (counter-clockwise is positive)', onCommit: (v) => turn(v) });

    /** The selection's geometry: ids, box, and the reference point in document inches. */
    function geometry() {
      const ids = app.selectedIds();
      if (!ids.length) return null;
      const b = app.selectionBounds(ids);
      if (!b) return null;
      const ref = refPointIn(b, app.refPoint);
      return { ids, b, ref, w: b[2] - b[0], h: b[3] - b[1], own: ownShape(ids) };
    }

    /** The one selected live rectangle / ellipse that is turned off the square: W and H are then its own sides (core: ownFrame), not the box of the turned shape. */
    function ownShape(ids) {
      if (ids.length !== 1) return null;
      const paths = selectedPaths(app);
      return paths.length === 1 && paths[0].id === ids[0] && ownFrame(paths[0].shape) ? paths[0].shape : null;
    }

    function setX(v) {
      const g = geometry();
      if (!g) return;
      const ab = app.activeArtboard();
      const disp = toDisplay(g.ref, ab, app.prefs);
      const to = fromDisplay([v, disp[1]], ab, app.prefs);
      app.run('object.move', { ids: g.ids, dx: to[0] - g.ref[0], dy: 0 });
    }
    function setY(v) {
      const g = geometry();
      if (!g) return;
      const ab = app.activeArtboard();
      const disp = toDisplay(g.ref, ab, app.prefs);
      const to = fromDisplay([disp[0], v], ab, app.prefs);
      app.run('object.move', { ids: g.ids, dx: 0, dy: to[1] - g.ref[1] });
    }
    function setSize(which, v) {
      const g = geometry();
      if (!g) return;
      const own = g.own ? ownFrame(g.own) : null;
      const cur = own ? (which === 'w' ? own.w : own.h) : which === 'w' ? g.w : g.h;
      if (cur < 1e-9) {
        err(`This selection has no ${which === 'w' ? 'width' : 'height'} to change`);
        refresh();
        return;
      }
      // a live shape stays live: a turned rectangle / ellipse is stretched along its own sides, every other resize is a plain scale of the box
      const m = (g.own && ownResizeMatrix(g.own, which, v, g.ref)) || (which === 'w' ? mScale(v / cur, 1, g.ref) : mScale(1, v / cur, g.ref));
      app.run('object.transform', { ids: g.ids, m, label: 'Scale' });
    }
    function turn(rad) {
      const g = geometry();
      if (!g || Math.abs(rad) < 1e-12) return;
      app.run('object.transform', { ids: g.ids, m: mRotate(rad, g.ref), label: 'Rotate' });
    }

    // ───────────────────────────── appearance ─────────────────────────────
    const paintBtn = (what) => h('button.jdv-sw.jdv-paintbtn', { type: 'button', title: `${what} color`, 'aria-label': `${what} color` });
    const fillBtn = paintBtn('Fill');
    const strokeBtn = paintBtn('Stroke');
    const fillText = h('span.jdv-pval.jdv-paintname');
    const strokeText = h('span.jdv-pval.jdv-paintname');
    let paintState = { fill: null, stroke: null };

    const setStyle = (style) => {
      const ids = app.selectedIds();
      if (ids.length) app.run('object.setStyle', { ids, style });
    };
    fillBtn.addEventListener('click', () => openColorPicker({ anchor: fillBtn, color: paintState.fill, allowNone: true, onCommit: (c) => setStyle({ fill: c === null ? null : { color: c } }) }));
    strokeBtn.addEventListener('click', () => openColorPicker({ anchor: strokeBtn, color: paintState.stroke, allowNone: true, onCommit: (c) => setStyle({ stroke: c === null ? null : { color: c } }) }));

    const weight = field({ kind: 'pt', title: 'Stroke weight in points', onCommit: (v) => setStyle({ stroke: { width: v } }), min: 0 });
    const capBtns = CAPS.map(([v, icon, title]) => h('button.jdv-iconbtn.jdv-tog', { type: 'button', title, 'aria-label': title, 'aria-pressed': 'false', dataset: { value: v }, onclick: () => setStyle({ stroke: { cap: v } }) }, ico(icon)));
    const joinBtns = JOINS.map(([v, icon, title]) => h('button.jdv-iconbtn.jdv-tog', { type: 'button', title, 'aria-label': title, 'aria-pressed': 'false', dataset: { value: v }, onclick: () => setStyle({ stroke: { join: v } }) }, ico(icon)));
    const dashSel = h('select.jdv-input', { 'aria-label': 'Dash', title: 'Dash pattern of the stroke' },
      dashes.map((d, i) => h('option', { value: String(i) }, d.name)),
      h('option', { value: 'custom', hidden: true }, 'Custom'),
      h('option', { value: 'mixed', hidden: true }, 'Mixed'),
      h('option', { value: 'blank', hidden: true }, ''));
    dashSel.addEventListener('change', () => {
      const d = dashes[Number(dashSel.value)];
      if (d) setStyle({ stroke: { dash: d.pt ? d.pt.map((v) => v * PT) : null } });
    });

    // ───────────────────────────── opacity ─────────────────────────────
    const opacityRange = h('input.jdv-range', { type: 'range', min: 0, max: 100, step: 1, 'aria-label': 'Opacity', title: 'How solid the object is' });
    const opacityText = field({ kind: 'percent', min: 0, max: 1, cls: 'jdv-pct', title: 'Opacity in percent', onCommit: (v) => setStyle({ opacity: v }) });
    opacityRange.addEventListener('input', () => opacityText.set(Number(opacityRange.value) / 100));
    opacityRange.addEventListener('change', () => setStyle({ opacity: Number(opacityRange.value) / 100 }));

    // ───────────────────────────── live shape ─────────────────────────────
    const shapeBox = h('div.jdv-shapefields');
    let shapeKind = null;
    let shapeInputs = [];
    function buildShapeFields(kind) {
      shapeBox.replaceChildren();
      shapeInputs = [];
      for (const f of SHAPE_FIELDS[kind] || []) {
        const nf = field({
          kind: f.kind, min: f.min, max: f.max, positive: f.positive, title: f.label,
          onCommit: (v) => {
            const ids = app.selectedIds();
            if (ids.length === 1) app.run('object.setShape', { id: ids[0], shape: { [f.key]: f.to ? f.to(v) : v } });
          },
        });
        shapeInputs.push({ f, nf });
        shapeBox.append(h('div.jdv-prow', h('span.jdv-plabel', f.label), nf.el));
      }
      shapeKind = kind;
    }

    // ───────────────────────────── layout ─────────────────────────────
    const empty = h('div.jdv-panel-empty', 'Nothing selected');
    /** Two rows side by side in one line (X and Y, W and H, Cap and Join). */
    const pair = (cls, a, b) => h(`div.jdv-ppair${cls}`, a, b);

    // A section: its name (a button that folds it) and its rows. Which sections are folded is remembered between runs.
    const folded = new Set(app.recall('properties', { closed: [] }).closed);
    const section = (id, title, ...rows) => {
      const body = h('div.jdv-pbody', ...rows);
      const head = h('button.jdv-psec.jdv-pfold', { type: 'button' }, ico('chevron-down'), title);
      const showFold = () => {
        const open = !folded.has(id);
        body.hidden = !open;
        head.setAttribute('aria-expanded', String(open));
        head.title = open ? 'Collapse' : 'Open';
      };
      head.addEventListener('click', () => {
        if (folded.has(id)) folded.delete(id);
        else folded.add(id);
        showFold();
        app.remember('properties', { closed: [...folded] });
      });
      showFold();
      return h('div.jdv-pgroup', { dataset: { section: id } }, head, body);
    };
    const secTransform = section('transform', 'Transform',
      prow('Reference point', refGrid),
      pair('', prow('X', xf.el), prow('Y', yf.el)),
      pair('', prow('W', wf.el), prow('H', hf.el)),
      prow('Rotate', rf.el));
    const secShape = section('shape', 'Shape', shapeBox);
    const secAppearance = section('appearance', 'Appearance',
      prow('Fill', fillBtn, fillText),
      prow('Stroke', strokeBtn, strokeText),
      prow('Weight', weight.el),
      pair('.wide', prow('Cap', h('div.jdv-srow.jdv-togs', capBtns)), prow('Join', h('div.jdv-srow.jdv-togs', joinBtns))),
      prow('Dash', dashSel));
    const secOpacity = section('opacity', 'Opacity', h('div.jdv-prow.jdv-oprow', opacityRange, opacityText.el));
    const el = h('div.jdv-props', empty, secTransform, secShape, secAppearance, secOpacity);

    // ───────────────────────────── showing the selection ─────────────────────────────
    /** Shows a paint on its swatch button; returns what the picker should start from ('#rrggbb', null or 'mixed'). */
    function paintLook(btn, text, a) {
      btn.classList.remove('none', 'mixed');
      btn.style.background = '';
      if (a.none || (a.value === null && !a.mixed)) {
        btn.classList.add('none');
        text.textContent = 'None';
        return null;
      }
      if (a.mixed) {
        btn.classList.add('mixed');
        text.textContent = 'Mixed';
        return 'mixed';
      }
      btn.style.background = a.value;
      text.textContent = a.value;
      return a.value;
    }

    /** Switches the fields that need a selection on or off. */
    function setEnabled(on) {
      for (const c of [...refButtons, xf.input, yf.input, wf.input, hf.input, rf.input, fillBtn, strokeBtn, opacityRange, opacityText.input]) c.disabled = !on;
    }

    /** Nothing is selected: every field empty and off, in the places they have when something is. */
    function blank() {
      for (const f of [xf, yf, wf, hf, rf]) f.set(NaN);
      for (const [btn, text] of [[fillBtn, fillText], [strokeBtn, strokeText]]) {
        btn.classList.remove('none', 'mixed');
        btn.style.background = '';
        text.textContent = '';
      }
      paintState = { fill: null, stroke: null };
      weight.set(NaN);
      for (const b of [...capBtns, ...joinBtns]) {
        b.classList.remove('on');
        b.setAttribute('aria-pressed', 'false');
        b.disabled = true;
      }
      weight.input.disabled = true;
      dashSel.value = 'blank';
      dashSel.disabled = true;
      opacityText.set(NaN);
      opacityRange.value = '100';
    }

    function refresh() {
      const g = geometry();
      empty.textContent = g ? selectionSummary(app.doc, app.selection) : 'Nothing selected';
      secShape.hidden = true;
      setEnabled(!!g);
      refButtons.forEach((b) => {
        const on = b.dataset.ref === app.refPoint;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      });
      if (!g) {
        blank();
        return;
      }

      const ab = app.activeArtboard();
      const disp = toDisplay(g.ref, ab, app.prefs);
      xf.set(disp[0]);
      yf.set(disp[1]);
      const own = g.own ? ownFrame(g.own) : null;
      wf.set(own ? own.w : g.w);
      hf.set(own ? own.h : g.h);
      rf.set(0);

      const paths = selectedPaths(app);
      const fills = agree(paths.map((p) => (p.style.fill ? p.style.fill.color : null)));
      const strokes = agree(paths.map((p) => (p.style.stroke ? p.style.stroke.color : null)));
      paintState = { fill: paintLook(fillBtn, fillText, fills), stroke: paintLook(strokeBtn, strokeText, strokes) };
      const stroked = paths.filter((p) => p.style.stroke).map((p) => p.style.stroke);
      const w = agree(stroked.map((s) => s.width), (a, b) => Math.abs(a - b) < 1e-9);
      weight.set(w.value ?? NaN, !!w.mixed);
      const cap = agree(stroked.map((s) => s.cap));
      const join = agree(stroked.map((s) => s.join));
      capBtns.forEach((b) => { const on = cap.value === b.dataset.value; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      joinBtns.forEach((b) => { const on = join.value === b.dataset.value; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      const dash = agree(stroked.map((s) => s.dash), sameDash);
      if (dash.mixed) dashSel.value = 'mixed';
      else if (dash.none) dashSel.value = '0';
      else {
        const i = dashIndex(dash.value);
        dashSel.value = i >= 0 ? String(i) : 'custom';
      }
      const strokeControls = [weight.input, dashSel, ...capBtns, ...joinBtns];
      for (const c of strokeControls) c.disabled = !stroked.length;

      const op = agree(paths.map((p) => p.style.opacity), (a, b) => Math.abs(a - b) < 1e-9);
      if (op.mixed) {
        opacityText.set(NaN, true);
        opacityRange.value = '100';
      } else {
        opacityText.set(op.value ?? 1);
        opacityRange.value = String(Math.round((op.value ?? 1) * 100));
      }

      // a live shape: only when the selection is exactly one
      const ids = g.ids;
      const one = ids.length === 1 && paths.length === 1 && paths[0].shape ? paths[0] : null;
      if (one && SHAPE_FIELDS[one.shape.kind]?.length) {
        if (shapeKind !== one.shape.kind) buildShapeFields(one.shape.kind);
        secShape.hidden = false;
        for (const { f, nf } of shapeInputs) {
          const stored = one.shape[f.key] ?? 0;
          nf.set(f.of ? f.of(stored) : stored);
        }
      }
    }

    const offs = ['selection', 'change', 'session', 'ui', 'prefs'].map((t) => app.on(t, refresh));
    refresh();
    return { el, refresh, destroy: () => offs.forEach((o) => o()) };
  },
});
