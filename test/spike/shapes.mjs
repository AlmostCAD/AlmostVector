// Spike 5 · seeded shape generators for the boolean-engine comparison. A shape is { name, subpaths, fillRule } in the core
// document form (closed subpaths of L / A / C segments, inches, Y up). Nothing here touches an engine.
import { prng } from '../helpers.mjs';
import { polylineSubpath } from '../../src/core/geom/path.js';

const cp = (p) => [p[0], p[1]];

/** A closed subpath through `pts` with straight sides. */
export const polygon = (pts) => polylineSubpath(pts, true);

/** A whole circle as two true half arcs (bulge +-1), counter-clockwise unless ccw is false. */
export function circle(cx, cy, r, ccw = true, a0 = 0) {
  const p0 = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)];
  const p1 = [cx - r * Math.cos(a0), cy - r * Math.sin(a0)];
  const b = ccw ? 1 : -1;
  return { closed: true, start: p0, segs: [{ k: 'A', p: p1, b }, { k: 'A', p: cp(p0), b }] };
}

/** An axis-aligned rectangle, counter-clockwise, optionally with true quarter-arc corners of radius r. */
export function rect(x0, y0, x1, y1, r = 0) {
  if (!(r > 0)) return polygon([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  const q = Math.tan(Math.PI / 8); // quarter arc bulge
  const segs = [
    { k: 'L', p: [x1 - r, y0] }, { k: 'A', p: [x1, y0 + r], b: q },
    { k: 'L', p: [x1, y1 - r] }, { k: 'A', p: [x1 - r, y1], b: q },
    { k: 'L', p: [x0 + r, y1] }, { k: 'A', p: [x0, y1 - r], b: q },
    { k: 'L', p: [x0, y0 + r] }, { k: 'A', p: [x0 + r, y0], b: q },
  ];
  return { closed: true, start: [x0 + r, y0], segs };
}

/** A smooth closed blob: Catmull-Rom cubics through n points around (cx, cy) with radius jitter. */
export function blob(rng, cx, cy, R, n = 5 + Math.floor(rng() * 4), jitter = 0.35) {
  const pts = [];
  const a0 = rng() * Math.PI * 2;
  for (let i = 0; i < n; i++) {
    const a = a0 + ((i + (rng() - 0.5) * 0.4) / n) * Math.PI * 2;
    const r = R * (1 - jitter + 2 * jitter * rng());
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  const segs = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    segs.push({
      k: 'C',
      c1: [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
      c2: [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
      p: i === n - 1 ? cp(pts[0]) : cp(p2),
    });
  }
  return { closed: true, start: cp(pts[0]), segs };
}

/** A star-shaped (never self-crossing) random polygon, concave in general. */
export function starPolygon(rng, cx, cy, R, n = 3 + Math.floor(rng() * 8)) {
  const angs = Array.from({ length: n }, () => rng() * Math.PI * 2).sort((a, b) => a - b);
  // make the angular gaps at least 0.15 rad so no two vertices coincide
  for (let i = 1; i < n; i++) if (angs[i] - angs[i - 1] < 0.15) angs[i] = angs[i - 1] + 0.15;
  const scale = angs[n - 1] - angs[0] < Math.PI * 2 - 0.15 ? 1 : 0.9;
  return polygon(angs.map((a) => {
    const r = R * (0.35 + 0.65 * rng());
    return [cx + r * Math.cos(a * scale), cy + r * Math.sin(a * scale)];
  }));
}

/** A figure eight: two cubic lobes crossing at (cx, cy). */
export function figureEight(cx, cy, R) {
  const k = R * 0.9;
  const segs = [
    { k: 'C', c1: [cx + k, cy + k * 0.2], c2: [cx + R * 1.1, cy + R], p: [cx + R * 0.5, cy + R * 0.9] },
    { k: 'C', c1: [cx + R * 0.1, cy + R * 0.8], c2: [cx - R * 0.5, cy + R * 0.4], p: [cx - R * 0.2, cy] },
    { k: 'C', c1: [cx - k, cy - R * 0.9], c2: [cx - R * 1.1, cy - R * 0.9], p: [cx - R * 0.5, cy - R * 0.9] },
    { k: 'C', c1: [cx, cy - R * 0.9], c2: [cx + k, cy - k * 0.2], p: [cx, cy] },
  ];
  return { closed: true, start: [cx, cy], segs };
}

/** The {n/k} star polygon (a pentagram for 5/2): self-crossing, hollow centre under even-odd. */
export function starN(cx, cy, R, n = 5, k = 2) {
  return polygon(Array.from({ length: n }, (_, i) => {
    const a = Math.PI / 2 + (i * k * 2 * Math.PI) / n;
    return [cx + R * Math.cos(a), cy + R * Math.sin(a)];
  }));
}

/** A closed polygon visiting random points in a random order: crossings everywhere. */
export function scrambled(rng, cx, cy, R, n = 5 + Math.floor(rng() * 4)) {
  return polygon(Array.from({ length: n }, () => [cx + R * (rng() * 2 - 1), cy + R * (rng() * 2 - 1)]));
}

const snap = (v, g) => Math.round(v / g) * g;

/** The list of generator kinds. */
export const KINDS = ['blob', 'poly', 'circle', 'ring', 'selfx', 'rect', 'rrect'];

/**
 * A random shape of the given kind near the origin. `grid` > 0 snaps the numbers to that grid so that edges coincide
 * with the edges of other shapes (shared edges, collinear overlaps, touching corners).
 */
export function makeShape(rng, kind, grid = 0) {
  const g = (v) => (grid > 0 ? snap(v, grid) : v);
  const cx = g((rng() - 0.5) * 3);
  const cy = g((rng() - 0.5) * 3);
  const R = grid > 0 ? Math.max(grid, g(0.8 + rng() * 1.6)) : 0.8 + rng() * 1.6;
  switch (kind) {
    case 'blob':
      return { name: 'blob', subpaths: [blob(rng, cx, cy, R)], fillRule: 'nonzero' };
    case 'poly': {
      if (grid > 0) {
        const n = 3 + Math.floor(rng() * 5);
        // a convex-ish grid polygon: corners of a jittered ring snapped to the grid, duplicates removed
        const pts = [];
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + 0.3;
          const q = [g(cx + R * Math.cos(a)), g(cy + R * Math.sin(a))];
          if (!pts.length || pts[pts.length - 1][0] !== q[0] || pts[pts.length - 1][1] !== q[1]) pts.push(q);
        }
        if (pts.length < 3) return { name: 'rect', subpaths: [rect(cx - R, cy - R, cx + R, cy + R)], fillRule: 'nonzero' };
        return { name: 'poly', subpaths: [polygon(pts)], fillRule: 'nonzero' };
      }
      return { name: 'poly', subpaths: [starPolygon(rng, cx, cy, R)], fillRule: 'nonzero' };
    }
    case 'circle':
      return { name: 'circle', subpaths: [circle(cx, cy, R, rng() < 0.8, grid > 0 ? 0 : rng() * 6)], fillRule: 'nonzero' };
    case 'rect':
      return { name: 'rect', subpaths: [rect(g(cx - R), g(cy - R * (0.5 + rng())), g(cx + R), g(cy + R * (0.5 + rng())))], fillRule: 'nonzero' };
    case 'rrect': {
      const x0 = g(cx - R);
      const x1 = g(cx + R);
      const y0 = g(cy - R * 0.8);
      const y1 = g(cy + R * 0.8);
      const r = Math.min(R * 0.3, (x1 - x0) / 2 - 1e-9, (y1 - y0) / 2 - 1e-9);
      return { name: 'rrect', subpaths: [rect(x0, y0, x1, y1, grid > 0 ? g(r) || grid : r)], fillRule: 'nonzero' };
    }
    case 'ring': {
      const even = rng() < 0.5;
      const outerKind = ['blob', 'circle', 'rect', 'poly'][Math.floor(rng() * 4)];
      const outer = makeShape(rng, outerKind, grid);
      const bb = bounds(outer.subpaths[0]);
      const ox = (bb[0] + bb[2]) / 2;
      const oy = (bb[1] + bb[3]) / 2;
      const rr = Math.min(bb[2] - bb[0], bb[3] - bb[1]) * (0.12 + 0.18 * rng());
      let hole = circle(g(ox + (rng() - 0.5) * rr * 0.5), g(oy + (rng() - 0.5) * rr * 0.5), grid > 0 ? Math.max(grid, g(rr)) : rr, even ? true : false);
      if (rng() < 0.4) hole = rect(g(ox - rr), g(oy - rr), g(ox + rr), g(oy + rr));
      return { name: 'ring', subpaths: [...outer.subpaths, even ? hole : reverseIf(hole, outer.subpaths[0])], fillRule: even ? 'evenodd' : 'nonzero' };
    }
    case 'selfx': {
      const pick = Math.floor(rng() * 4);
      const fillRule = rng() < 0.5 ? 'evenodd' : 'nonzero';
      if (pick === 0) return { name: 'figure8', subpaths: [figureEight(cx, cy, R)], fillRule };
      if (pick === 1) return { name: 'pentagram', subpaths: [starN(cx, cy, R, 5, 2)], fillRule };
      if (pick === 2) return { name: 'heptagram', subpaths: [starN(cx, cy, R, 7, rng() < 0.5 ? 2 : 3)], fillRule };
      return { name: 'scrambled', subpaths: [scrambled(rng, cx, cy, R)], fillRule };
    }
    default:
      throw new Error(`unknown kind ${kind}`);
  }
}

/** Reverses a closed subpath's direction when it runs the same way as `like` (so a hole is opposite to its outline). */
function reverseIf(sp, like) {
  const sameDir = signedArea(sp) * signedArea(like) > 0;
  return sameDir ? reverse(sp) : sp;
}

function signedArea(sp) {
  // coarse polygon area through the segment end points and arc / cubic mid points (only the sign matters)
  const pts = [sp.start];
  let p0 = sp.start;
  for (const s of sp.segs) {
    if (s.k === 'C') {
      for (let t = 0.25; t < 1; t += 0.25) {
        const u = 1 - t;
        pts.push([
          u * u * u * p0[0] + 3 * u * u * t * s.c1[0] + 3 * u * t * t * s.c2[0] + t * t * t * s.p[0],
          u * u * u * p0[1] + 3 * u * u * t * s.c1[1] + 3 * u * t * t * s.c2[1] + t * t * t * s.p[1],
        ]);
      }
    } else if (s.k === 'A') {
      const th = 4 * Math.atan(s.b);
      const d = [s.p[0] - p0[0], s.p[1] - p0[1]];
      const l = Math.hypot(d[0], d[1]);
      const r = l / (2 * Math.sin(Math.abs(th) / 2));
      const m = [(p0[0] + s.p[0]) / 2, (p0[1] + s.p[1]) / 2];
      const h = r * Math.cos(Math.abs(th) / 2) * Math.sign(s.b) * (Math.abs(th) > Math.PI ? -1 : 1);
      // sagitta apex on the right of a counter-clockwise chord
      const apex = [m[0] + (d[1] / l) * (r - Math.abs(h) * (Math.abs(th) > Math.PI ? -1 : 1)) * Math.sign(s.b), m[1] - (d[0] / l) * (r - Math.abs(h) * (Math.abs(th) > Math.PI ? -1 : 1)) * Math.sign(s.b)];
      pts.push(apex);
    }
    pts.push(s.p);
    p0 = s.p;
  }
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function reverse(sp) {
  // reverse by rebuilding the segment list backwards (closed subpath keeps its start)
  const starts = [sp.start, ...sp.segs.map((s) => s.p)];
  const n = sp.segs.length;
  const out = { closed: true, start: cp(sp.start), segs: [] };
  for (let i = n - 1; i >= 0; i--) {
    const s = sp.segs[i];
    const to = i === 0 ? sp.start : starts[i];
    if (s.k === 'L') out.segs.push({ k: 'L', p: cp(to) });
    else if (s.k === 'A') out.segs.push({ k: 'A', p: cp(to), b: -s.b });
    else out.segs.push({ k: 'C', c1: cp(s.c2), c2: cp(s.c1), p: cp(to) });
  }
  out.segs[n - 1].p = cp(sp.start);
  return out;
}

function bounds(sp) {
  // sample-based bounds, good enough to size a hole
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (p) => {
    b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])];
  };
  add(sp.start);
  let p0 = sp.start;
  for (const s of sp.segs) {
    if (s.k === 'C') for (let t = 0.1; t < 1; t += 0.1) {
      const u = 1 - t;
      add([u * u * u * p0[0] + 3 * u * u * t * s.c1[0] + 3 * u * t * t * s.c2[0] + t * t * t * s.p[0], u * u * u * p0[1] + 3 * u * u * t * s.c1[1] + 3 * u * t * t * s.c2[1] + t * t * t * s.p[1]]);
    }
    if (s.k === 'A') {
      const th = 4 * Math.atan(s.b);
      const d = Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
      const r = d / (2 * Math.sin(Math.abs(th) / 2));
      // box of the full circle through the arc (generous, still inside the shape for the hole sizing)
      const c = arcCentre(p0, s.p, s.b, r);
      add([c[0] - r, c[1] - r]);
      add([c[0] + r, c[1] + r]);
    }
    add(s.p);
    p0 = s.p;
  }
  return b;
}

function arcCentre(p0, p1, b, r) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const d = Math.hypot(dx, dy);
  const h = ((d / 2) * (1 - b * b)) / (2 * b);
  return [(p0[0] + p1[0]) / 2 - (dy / d) * h, (p0[1] + p1[1]) / 2 + (dx / d) * h];
}

/**
 * A pair of shapes for the random part of the spike: kinds drawn from KINDS, B moved and scaled so that the two overlap
 * most of the time. About a quarter of the pairs are snapped to a 1/4 inch grid (coincident edges and touching corners).
 */
export function makePair(seed) {
  const rng = prng(seed);
  const snapped = rng() < 0.25;
  const grid = snapped ? 0.25 : 0;
  const ka = KINDS[Math.floor(rng() * KINDS.length)];
  const kb = KINDS[Math.floor(rng() * KINDS.length)];
  const A = makeShape(rng, ka, grid);
  const B = makeShape(rng, kb, grid);
  return { seed, snapped, A, B, kinds: `${A.name}/${B.name}${snapped ? ' (grid)' : ''}` };
}
