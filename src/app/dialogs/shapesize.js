/**
 * The size dialog a click without a drag opens for the shape tools (the usual way to draw a shape of an exact size): the numbers in
 * shop notation in the display unit. Rectangle: Width, Height, Corner radius; Ellipse: Width, Height; Polygon: Radius, Sides;
 * Star: Outer radius, Inner radius, Points; Line Segment: Length, Angle. A rectangle's corner radius is held to half the shorter side, the
 * most a corner can have, so the number the tool remembers is the radius that was drawn.
 *
 *   const v = await askShapeSize(app, 'rect', memory)   ->  { w, h, r } | null (Cancel)
 *
 * `memory` is what the tool remembers (src/app/shapetool.js): the dialog starts from it.
 */
import { h, dialog } from '../dom.js';
import { dlgField, validateFields, readFields } from './fields.js';

/** The fewest and the most sides of a polygon (points of a star): the size dialog, the tool bar and the Properties panel all hold to it. */
export const SIDES = { min: 3, max: 100 };

const SPECS = {
  rect: {
    title: 'RECTANGLE',
    fields: (m) => [
      { key: 'w', label: 'Width', kind: 'length', value: m.rectW, positive: true },
      { key: 'h', label: 'Height', kind: 'length', value: m.rectH, positive: true },
      { key: 'r', label: 'Corner radius', kind: 'length', value: m.rectR, min: 0, hint: '0 for square corners, at most half the shorter side; the corners are true arcs' },
    ],
  },
  ellipse: {
    title: 'ELLIPSE',
    fields: (m) => [
      { key: 'w', label: 'Width', kind: 'length', value: m.ellipseW, positive: true },
      { key: 'h', label: 'Height', kind: 'length', value: m.ellipseH, positive: true },
    ],
  },
  polygon: {
    title: 'POLYGON',
    fields: (m) => [
      { key: 'r', label: 'Radius', kind: 'length', value: m.polygonR, positive: true, hint: 'From the center to a corner' },
      { key: 'n', label: 'Sides', kind: 'int', value: m.polygonN, min: SIDES.min, max: SIDES.max },
    ],
  },
  star: {
    title: 'STAR',
    fields: (m) => [
      { key: 'r1', label: 'Outer radius', kind: 'length', value: m.starR1, positive: true, hint: 'To the tips' },
      { key: 'r2', label: 'Inner radius', kind: 'length', value: m.starR2, positive: true, hint: 'To the inner corners' },
      { key: 'n', label: 'Points', kind: 'int', value: m.starN, min: SIDES.min, max: SIDES.max },
    ],
  },
  line: {
    title: 'LINE SEGMENT',
    fields: (m) => [
      { key: 'length', label: 'Length', kind: 'length', value: m.lineLength, positive: true },
      { key: 'angle', label: 'Angle', kind: 'angle', value: m.lineAngle, hint: 'Degrees, counter-clockwise from the right' },
    ],
  },
};

/**
 * Clicking the word "Width" copies the Height into the Width field, and clicking "Height" copies the Width into the Height (a square or a
 * circle takes one number and two clicks). What is copied is the text as it stands in the field, typed or not.
 */
function linkSizeLabels(a, b) {
  for (const [to, from] of [[a, b], [b, a]]) {
    const word = to.el.querySelector(':scope > span');
    if (!word) continue;
    word.style.cursor = 'pointer';
    word.title = `Click to copy the ${from.label} here`;
    word.addEventListener('click', (e) => {
      e.preventDefault(); // the field that has the focus keeps it until the copy is made
      to.nf.input.value = from.nf.input.value;
      to.nf.input.classList.remove('bad');
      to.nf.input.focus();
    });
  }
}

export async function askShapeSize(app, kind, memory) {
  const spec = SPECS[kind];
  const fields = spec.fields(memory).map((f) => dlgField(app, f));
  const w = fields.find((f) => f.key === 'w');
  const hgt = fields.find((f) => f.key === 'h');
  if (w && hgt) linkSizeLabels(w, hgt);
  const ok = await dialog({
    title: spec.title,
    body: h('div.jdv-form', fields.map((f) => f.el)),
    width: 380,
    buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: null }],
    validate: validateFields(fields),
  });
  if (!ok) return null;
  const r = readFields(fields);
  if (!r.ok) return null;
  if (kind === 'rect') r.values.r = Math.min(r.values.r, Math.min(r.values.w, r.values.h) / 2); // a corner cannot be rounder than half the shorter side
  return r.values;
}
