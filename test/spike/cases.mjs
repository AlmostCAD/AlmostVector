// Spike 5 · the cases: seeded random pairs (shapes.mjs) and hand-made degenerate pairs with exact areas where there are some.
import { prng } from '../helpers.mjs';
import { transformSubpath, reverseSubpath } from '../../src/core/geom/path.js';
import { polygon, circle, rect, blob, makePair, starN } from './shapes.mjs';

const PI = Math.PI;
const nz = (...subpaths) => ({ subpaths, fillRule: 'nonzero' });
const eo = (...subpaths) => ({ subpaths, fillRule: 'evenodd' });
const q = Math.tan(Math.PI / 8);

/** A shape moved and scaled (a similarity: arcs stay arcs). */
export function moved(shape, s, dx, dy) {
  return { ...shape, subpaths: shape.subpaths.map((sp) => transformSubpath(sp, [s, 0, 0, s, dx, dy])) };
}

/**
 * Random case number `seed`: a makePair pair; 10 % are scaled to the size of a small part or a whole sheet, 25 % are moved to
 * where an artboard sits (tens of inches from the origin).
 */
export function randomCase(seed) {
  const { A, B, kinds, snapped } = makePair(seed);
  const r = prng(seed * 7919 + 13);
  const roll = r();
  const s = roll < 0.04 ? 0.02 : roll < 0.07 ? 0.1 : roll < 0.085 ? 10 : roll < 0.1 ? 40 : 1;
  const far = r() < 0.25;
  const dx = far ? 20 + r() * 70 : 0;
  const dy = far ? 10 + r() * 50 : 0;
  const shapes = s === 1 && !far ? [A, B] : [moved(A, s, dx, dy), moved(B, s, dx, dy)];
  return { name: `#${seed} ${kinds}${s !== 1 ? ` x${s}` : ''}${far ? ' far' : ''}`, seed, shapes };
}

const sq = (x0, y0, x1, y1) => polygon([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const lensArea = (r, d) => 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(Math.max(0, 4 * r * r - d * d));

/** An expected-area function from the four areas (undefined entries are not checked). */
const exp = (U, I, D, X) => () => ({ unite: U, intersect: I, minusFront: D, exclude: X });

/** A pie slice: the arc of radius r from angle 0 to 90 degrees plus the two radii, counter-clockwise. */
function pie(cx, cy, r) {
  return { closed: true, start: [cx, cy], segs: [{ k: 'L', p: [cx + r, cy] }, { k: 'A', p: [cx, cy + r], b: q }, { k: 'L', p: [cx, cy] }] };
}

/** The hand-made degenerate cases: { name, shapes: [A, B], expected?(areaA, areaB) -> { unite, intersect, minusFront, exclude } }. */
export function degenerateCases() {
  const cases = [];
  const add = (name, A, B, expected) => cases.push({ name, shapes: [A, B], expected });
  const lens = (g) => lensArea(1, 2 + g); // unit circles whose centres are 2 + g apart (g < 0: they overlap)

  add('shared edge (two squares side by side)', nz(sq(0, 0, 1, 1)), nz(sq(1, 0, 2, 1)), exp(2, 0, 1, 2));
  add('touch at one corner (two squares)', nz(sq(0, 0, 1, 1)), nz(sq(1, 1, 2, 2)), exp(2, 0, 1, 2));
  add('circle touching a square side at one point', nz(sq(-1, -1, 1, 1)), nz(circle(2, 0, 1)), exp(4 + PI, 0, 4, 4 + PI));
  add('T junction (one edge part of another)', nz(sq(0, 0, 2, 2)), nz(sq(2, 0.5, 3, 1.5)), exp(5, 0, 4, 5));
  add('collinear overlap, edges on one line', nz(rect(0, 0, 2, 1)), nz(rect(1, 1, 3, 2)), exp(4, 0, 2, 4));
  add('collinear overlap, same direction', nz(rect(0, 0, 2, 2)), nz(rect(1, 0, 3, 2)), exp(6, 2, 2, 4));
  add('plus sign (two crossing bars)', nz(rect(0, 1, 3, 2)), nz(rect(1, 0, 2, 3)), exp(5, 1, 2, 4));
  add('identical squares', nz(sq(0, 0, 1, 1)), nz(sq(0, 0, 1, 1)), exp(1, 1, 0, 0));
  add('identical circles', nz(circle(0, 0, 1)), nz(circle(0, 0, 1)), exp(PI, PI, 0, 0));
  add('identical circles, other start point', nz(circle(0, 0, 1)), nz(circle(0, 0, 1, true, 1.1)), exp(PI, PI, 0, 0));
  add('identical circles, opposite directions', nz(circle(0, 0, 1)), nz(circle(0, 0, 1, false)), exp(PI, PI, 0, 0));
  add('circle and a rounded rectangle that is the same circle', nz(circle(0, 0, 1)), nz(rect(-1, -1, 1, 1, 1)), exp(PI, PI, 0, 0));
  const bl = blob(prng(5), 0, 0, 1.5, 6);
  add('identical blobs (cubics)', nz(bl), nz(bl), (a) => ({ unite: a, intersect: a, minusFront: 0, exclude: 0 }));
  add('blob and its reversed copy', nz(bl), nz(reverseSubpath(bl)), (a) => ({ unite: a, intersect: a, minusFront: 0, exclude: 0 }));
  add('one square inside another', nz(sq(0, 0, 4, 4)), nz(sq(1, 1, 2, 2)), exp(16, 1, 15, 15));
  add('square inside another, sharing a corner', nz(sq(0, 0, 4, 4)), nz(sq(0, 0, 1, 1)), exp(16, 1, 15, 15));
  add('square inside another, sharing part of a side', nz(sq(0, 0, 4, 4)), nz(sq(0, 1, 2, 3)), exp(16, 4, 12, 12));
  add('concentric circles', nz(circle(0, 0, 2)), nz(circle(0, 0, 1)), exp(4 * PI, PI, 3 * PI, 3 * PI));
  add('circle inside circle, touching inside', nz(circle(0, 0, 2)), nz(circle(1, 0, 1)), exp(4 * PI, PI, 3 * PI, 3 * PI));
  add('circle and a pie slice sharing its arc', nz(circle(0, 0, 1)), nz(pie(0, 0, 1)), exp(PI, PI / 4, (3 * PI) / 4, (3 * PI) / 4));
  add('two overlapping circles (lens)', nz(circle(0, 0, 1)), nz(circle(1, 0, 1)), exp(2 * PI - lens(-1), lens(-1), PI - lens(-1), 2 * PI - 2 * lens(-1)));
  add('circles exactly touching outside', nz(circle(0, 0, 1)), nz(circle(2, 0, 1)), exp(2 * PI, 0, PI, 2 * PI));
  for (const g of [1e-3, 1e-5, 1e-7, 1e-9]) {
    add(`circles ${g.toExponential(0)} apart`, nz(circle(0, 0, 1)), nz(circle(2 + g, 0, 1)), exp(2 * PI, 0, PI, 2 * PI));
  }
  for (const g of [-1e-9, -1e-7, -1e-5, -1e-3]) {
    add(`circles overlapping by ${(-g).toExponential(0)}`, nz(circle(0, 0, 1)), nz(circle(2 + g, 0, 1)), exp(2 * PI - lens(g), lens(g), PI - lens(g), 2 * PI - 2 * lens(g)));
  }
  for (const g of [-1e-3, -1e-6, -1e-9]) {
    // the inner circle (radius 1) sits deeper than touching: still inside
    add(`inner circle ${(-g).toExponential(0)} short of touching`, nz(circle(0, 0, 2)), nz(circle(1 + g, 0, 1)), exp(4 * PI, PI, 3 * PI, 3 * PI));
  }
  for (const g of [1e-9, 1e-6, 1e-3]) add(`inner circle ${g.toExponential(0)} past touching`, nz(circle(0, 0, 2)), nz(circle(1 + g, 0, 1)));
  add('sliver overlap 1e-7 wide', nz(sq(0, 0, 1, 1)), nz(sq(1 - 1e-7, 0, 2, 1)), exp(2 - 1e-7, 1e-7, 1 - 1e-7, 2 - 2e-7));
  add('sliver gap 1e-7 wide', nz(sq(0, 0, 1, 1)), nz(sq(1 + 1e-7, 0, 2, 1)), exp(2, 0, 1, 2));
  add('thin bar 1e-6 across a square', nz(sq(0, 0, 2, 2)), nz(sq(-1, 1, 3, 1 + 1e-6)), exp(4 + 2e-6, 2e-6, 4 - 2e-6, 4));
  for (const d of [1e-3, 1e-5, 1e-7, 1e-9]) add(`blob and itself moved ${d.toExponential(0)}`, nz(bl), nz(moved({ subpaths: [bl] }, 1, d, 0).subpaths[0]));
  for (const d of [1e-5, 1e-7, 1e-9]) {
    const sqp = sq(0, 0, 1, 1);
    const wob = polygon([[d, -d], [1 - d, d], [1 + d, 1 - d], [-d, 1 + d]]);
    add(`square and a copy with corners moved ${d.toExponential(0)}`, nz(sqp), nz(wob));
  }
  add('far apart', nz(circle(0, 0, 1)), nz(circle(30, 0, 1)), exp(2 * PI, 0, PI, 2 * PI));
  add('plus sign of rounded bars', nz(rect(0, 1, 3, 2, 0.5)), nz(rect(1, 0, 2, 3, 0.5)));
  add('two squares in one path, even-odd (cancel out)', eo(sq(0, 0, 1, 1), sq(0, 0, 1, 1)), nz(sq(0.5, 0.5, 2, 2)), exp(2.25, 0, 0, 2.25));
  add('two squares in one path, non-zero (count once)', nz(sq(0, 0, 1, 1), sq(0, 0, 1, 1)), nz(sq(0.5, 0.5, 2, 2)), exp(1 + 2.25 - 0.25, 0.25, 0.75, 3 - 0.25));
  const spur = polygon([[0, 0], [2, 0], [2, 1], [3, 1], [2, 1], [2, 2], [0, 2]]);
  add('square with a zero-width spike', nz(spur), nz(sq(1, 1, 3, 3)), exp(4 + 4 - 1, 1, 3, 6));
  const dup = { closed: true, start: [0, 0], segs: [{ k: 'L', p: [0, 0] }, { k: 'L', p: [1, 0] }, { k: 'L', p: [1, 0] }, { k: 'L', p: [1, 1] }, { k: 'L', p: [0, 1] }, { k: 'L', p: [0, 0] }] };
  add('square with zero-length sides', nz(dup), nz(sq(0.5, 0.5, 1.5, 1.5)), exp(1.75, 0.25, 0.75, 1.5));
  const cusp = { closed: true, start: [0, 0], segs: [{ k: 'C', c1: [0, 0], c2: [2, 0], p: [2, 0] }, { k: 'C', c1: [2, 0], c2: [2, 2], p: [2, 2] }, { k: 'C', c1: [2, 2], c2: [0, 2], p: [0, 2] }, { k: 'C', c1: [0, 2], c2: [0, 0], p: [0, 0] }] };
  add('square drawn with cubics that have retracted handles', nz(cusp), nz(sq(1, 1, 3, 3)), exp(7, 1, 3, 6));
  const ring = nz(sq(-2, -2, 2, 2), circle(0, 0, 1, false));
  add('square with a round hole and a disc that exactly fills the hole', ring, nz(circle(0, 0, 1)), exp(16, 0, 16 - PI, 16));
  add('ring and a disc inside the hole', ring, nz(circle(0, 0, 0.5)), exp(16 - PI + PI * 0.25, 0, 16 - PI, 16 - PI + PI * 0.25));
  add('ring and a concentric disc across the ring', ring, nz(circle(0, 0, 1.5)), exp(16, PI * 1.25, 16 - PI * 2.25, 16 - PI * 1.25));
  add('pentagram (even-odd) and a circle through its tips', eo(starN(0, 0, 1, 5, 2)), nz(circle(0, 0, 1)));
  add('pentagram (non-zero) and a pentagram turned 36 degrees', nz(starN(0, 0, 1, 5, 2)), nz(polygon(Array.from({ length: 5 }, (_, i) => [Math.cos(PI / 2 + PI / 5 + (i * 4 * PI) / 5), Math.sin(PI / 2 + PI / 5 + (i * 4 * PI) / 5)]))));
  add('cubic circle and a square touching it', nz({ closed: true, start: [1, 0], segs: [
    { k: 'C', c1: [1, 0.5522847498], c2: [0.5522847498, 1], p: [0, 1] }, { k: 'C', c1: [-0.5522847498, 1], c2: [-1, 0.5522847498], p: [-1, 0] },
    { k: 'C', c1: [-1, -0.5522847498], c2: [-0.5522847498, -1], p: [0, -1] }, { k: 'C', c1: [0.5522847498, -1], c2: [1, -0.5522847498], p: [1, 0] }] }), nz(sq(1, -1, 3, 1)));
  return cases;
}
