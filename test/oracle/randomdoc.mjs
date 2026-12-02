// Drawings for the file tests (SVG, PDF): small builders for subpaths and styles, a document builder that checks the result is
// valid, and a seeded generator of random drawings (lines, arcs of every size, cubics, open and closed contours, groups, layers,
// hidden things, odd names, every style). Test data, not an oracle: what the tests expect comes from elsewhere.
import assert from 'node:assert/strict';
import { makePath, makeGroup, validateDoc } from '../../src/core/doc/model.js';

export const TQ = Math.tan(Math.PI / 8); // the bulge of a quarter circle
export const kinds = (sp) => sp.segs.map((s) => s.k).join('');

export const L = (x, y) => ({ k: 'L', p: [x, y] });
export const A = (x, y, b) => ({ k: 'A', p: [x, y], b });
export const C = (c1, c2, p) => ({ k: 'C', c1, c2, p });
export const sub = (start, segs, closed = false) => ({ closed, start, segs });
/** A polygon (or polyline) through points; a closed one ends with an explicit line back to its start. */
export function poly(pts, closed = true) {
  const segs = pts.slice(1).map((p) => L(p[0], p[1]));
  if (closed) segs.push(L(pts[0][0], pts[0][1]));
  return sub([pts[0][0], pts[0][1]], segs, closed);
}
/** A circle as two half arcs, counter-clockwise from its rightmost point. */
export const circle = (cx, cy, r, ccw = true) => sub([cx + r, cy], [A(cx - r, cy, ccw ? 1 : -1), A(cx + r, cy, ccw ? 1 : -1)], true);

export const STROKE = (w = 0.06, extra = {}) => ({ color: '#000000', opacity: 1, width: w, cap: 'butt', join: 'miter', miter: 10, dash: null, ...extra });
export const INK = (w = 0.06, extra = {}) => ({ fill: null, stroke: STROKE(w, extra) }); // a stroked path, no fill
export const FILL = (color = '#cc3333', opacity = 1) => ({ fill: { color, opacity }, stroke: null });

/** A valid document from specs: artboards and layers [{ name, visible?, locked?, items }] (items without ids). */
export function buildDoc({ artboards = [{ id: 'ab1', name: 'Artboard 1', x: 0, y: 0, w: 4, h: 4 }], layers }) {
  let n = 1;
  const fix = (it) => {
    it.id = `${it.type === 'group' ? 'g' : 'p'}${n++}`;
    if (it.type === 'group') it.items.forEach(fix);
    return it;
  };
  const doc = {
    format: 'jdvector',
    version: 1,
    nextId: 1,
    artboards: artboards.map((a) => ({ ...a })),
    layers: layers.map((l, i) => ({ id: `L${100 + i}`, name: l.name ?? `Layer ${i + 1}`, color: '#4a90e2', visible: l.visible !== false, locked: !!l.locked, items: l.items.map(fix) })),
  };
  doc.nextId = n + 1000;
  assert.deepEqual(validateDoc(doc), [], 'the test document is valid');
  return doc;
}
export const pathItem = (subpaths, style, extra = {}) => makePath(subpaths, style, extra);
export const oneLayer = (items, ab) => buildDoc({ artboards: ab ? [ab] : undefined, layers: [{ items }] });

export const NAMES = ['', '', 'Plate', 'A "quoted" <name> & more', 'Ünï ☃ 𝄞', "it's", 'a&amp;b', '  spaced  '];
export const pickIn = (rng, a, b) => a + (b - a) * rng();
export const chooseIn = (rng, list) => list[Math.floor(rng() * list.length)];

/** A random subpath on a W x H board: lines, arcs (small, large, half circles) and cubics; open or closed. */
export function randomSubpathIn(rng, ox, oy, W, H) {
  const P = () => [ox + pickIn(rng, 0.3, W - 0.3), oy + pickIn(rng, 0.3, H - 0.3)];
  const start = P();
  const closed = rng() < 0.45;
  const n = closed ? 2 + Math.floor(rng() * 4) : 1 + Math.floor(rng() * 5);
  const segs = [];
  let at = start;
  for (let i = 0; i < n; i++) {
    let to = closed && i === n - 1 ? start : P();
    while (Math.hypot(to[0] - at[0], to[1] - at[1]) < 0.05) to = P();
    if (closed && i === n - 1) to = start;
    const kind = rng();
    if (kind < 0.4) segs.push(L(to[0], to[1]));
    else if (kind < 0.75) {
      const r = rng();
      let b;
      if (r < 0.12) b = 1;
      else if (r < 0.2) b = TQ;
      else if (r < 0.55) b = pickIn(rng, 0.02, 0.97);
      else b = pickIn(rng, 1.03, 4);
      segs.push(A(to[0], to[1], rng() < 0.5 ? b : -b));
    } else segs.push(C([at[0] + pickIn(rng, -1.2, 1.2), at[1] + pickIn(rng, -1.2, 1.2)], [to[0] + pickIn(rng, -1.2, 1.2), to[1] + pickIn(rng, -1.2, 1.2)], to));
    at = to;
  }
  return sub(start, segs, closed);
}

export function randomStyleIn(rng) {
  const color = () => `#${[0, 1, 2].map(() => Math.floor(rng() * 256).toString(16).padStart(2, '0')).join('')}`;
  return {
    fill: rng() < 0.6 ? { color: color(), opacity: chooseIn(rng, [1, 1, 0.5, 0.25, 0.8]) } : null,
    stroke: rng() < 0.65
      ? { color: color(), opacity: chooseIn(rng, [1, 1, 0.6]), width: +pickIn(rng, 0.005, 0.2).toFixed(5), cap: chooseIn(rng, ['butt', 'round', 'square']), join: chooseIn(rng, ['miter', 'round', 'bevel']), miter: chooseIn(rng, [1, 2, 4, 10, 20]), dash: rng() < 0.3 ? [+pickIn(rng, 0.02, 0.3).toFixed(4), +pickIn(rng, 0.02, 0.3).toFixed(4)] : null }
      : null,
    opacity: chooseIn(rng, [1, 1, 1, 0.7]),
  };
}

export function randomItemsIn(rng, ox, oy, W, H, count, depth = 0) {
  const items = [];
  for (let j = 0; j < count; j++) {
    if (depth < 2 && rng() < 0.25) items.push(makeGroup(randomItemsIn(rng, ox, oy, W, H, 1 + Math.floor(rng() * 3), depth + 1), { name: chooseIn(rng, NAMES), hidden: rng() < 0.08 }));
    else {
      const subs = Array.from({ length: 1 + (rng() < 0.25 ? 1 + Math.floor(rng() * 2) : 0) }, () => randomSubpathIn(rng, ox, oy, W, H));
      items.push(pathItem(subs, randomStyleIn(rng), { name: chooseIn(rng, NAMES), fillRule: chooseIn(rng, ['nonzero', 'evenodd']), hidden: rng() < 0.1 }));
    }
  }
  return items;
}

export function randomDocIn(rng) {
  const ab = { id: 'ab1', name: 'Board', x: chooseIn(rng, [0, -3.5, 12.25]), y: chooseIn(rng, [0, 2, -7.125]), w: 8, h: 6 };
  const nl = 1 + Math.floor(rng() * 3);
  const layers = [];
  for (let i = 0; i < nl; i++) layers.push({ name: `${chooseIn(rng, ['Cut', 'Marks & notes', 'Ünï', 'Layer'])} ${i + 1}`, visible: rng() > 0.15, items: randomItemsIn(rng, ab.x, ab.y, ab.w, ab.h, Math.floor(rng() * 4) + (i === 0 ? 1 : 0)) });
  return buildDoc({ artboards: [ab], layers });
}

/** What the file should hold: visible layers, items that are not hidden, groups that still have something in them. */
export function visibleOf(items) {
  const out = [];
  for (const it of items) {
    if (it.hidden) continue;
    if (it.type === 'group') {
      const inner = visibleOf(it.items);
      if (inner.length) out.push({ ...it, items: inner });
    } else out.push(it);
  }
  return out;
}
