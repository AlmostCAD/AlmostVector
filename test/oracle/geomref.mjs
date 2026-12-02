// Reference geometry for the file-format tests (DXF / SVG / PDF). Written from first principles and importing NOTHING from
// src/: the tests compare what the writers produced with this, never with the writers' own helpers.
//
// Reference segments (all inches, Y up):
//   { t: 'line',  a: [x, y], b: [x, y] }
//   { t: 'arc',   c: [x, y], r, a0, sweep }         radians, sweep signed (counter-clockwise positive)
//   { t: 'circle', c: [x, y], r }
//   { t: 'cubic', p0, c1, c2, p }
// This file has no tests; node --test runs it as an (empty) test file because it lives under test/.

const TAU = Math.PI * 2;

/** The arc of a bulge segment, from the geometry of a circle: centre, radius, start angle, signed sweep. */
export function arcRef(p0, p1, b) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const d = Math.hypot(dx, dy);
  const sweep = 4 * Math.atan(b);
  const r = (d / 2) / Math.abs(Math.sin(sweep / 2));
  // the centre is on the perpendicular bisector; for a counter-clockwise arc it lies to the left of p0 -> p1 when |sweep| < pi
  const h = (d * (1 - b * b)) / (4 * b);
  const c = [(p0[0] + p1[0]) / 2 - (dy / d) * h, (p0[1] + p1[1]) / 2 + (dx / d) * h];
  const a0 = Math.atan2(p0[1] - c[1], p0[0] - c[0]);
  return { t: 'arc', c, r, a0, sweep };
}

/** Reference segments of a subpath of the document (L, A, C segs). */
export function subpathRef(sp) {
  const out = [];
  let p0 = sp.start;
  for (const s of sp.segs) {
    if (s.k === 'L') out.push({ t: 'line', a: p0, b: s.p });
    else if (s.k === 'A') out.push(arcRef(p0, s.p, s.b));
    else out.push({ t: 'cubic', p0, c1: s.c1, c2: s.c2, p: s.p });
    p0 = s.p;
  }
  if (!sp.closed && sp.segs.length === 0) out.push({ t: 'line', a: sp.start, b: sp.start });
  return out;
}

const wrap = (a) => ((a % TAU) + TAU) % TAU;

/** Reference segment of a DXF ARC / CIRCLE / LINE entity as read by the oracle script (degrees counter-clockwise). */
export function dxfSegmentRef(s) {
  if (s.t === 'line') return { t: 'line', a: s.a, b: s.b };
  if (s.t === 'circle') return { t: 'circle', c: s.c, r: s.r };
  if (s.t === 'arc') {
    const a0 = (s.a0 * Math.PI) / 180;
    let sweep = wrap(((s.a1 - s.a0) * Math.PI) / 180);
    if (sweep === 0) sweep = TAU;
    return { t: 'arc', c: s.c, r: s.r, a0, sweep };
  }
  if (s.t === 'poly') {
    const out = [];
    for (let i = 0; i + 1 < s.pts.length; i++) out.push({ t: 'line', a: s.pts[i], b: s.pts[i + 1] });
    return out;
  }
  throw new Error(`unknown segment ${s.t}`);
}

/** All reference segments of the oracle's entity list. */
export function entitiesRef(entities) {
  const out = [];
  for (const e of entities) {
    for (const s of e.segments) {
      const r = dxfSegmentRef(s);
      if (Array.isArray(r)) out.push(...r);
      else out.push(r);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------

function distLine(q, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]);
}

function arcEnds(s) {
  return [
    [s.c[0] + s.r * Math.cos(s.a0), s.c[1] + s.r * Math.sin(s.a0)],
    [s.c[0] + s.r * Math.cos(s.a0 + s.sweep), s.c[1] + s.r * Math.sin(s.a0 + s.sweep)],
  ];
}

function distArc(q, s) {
  const ang = Math.atan2(q[1] - s.c[1], q[0] - s.c[0]);
  const along = s.sweep >= 0 ? wrap(ang - s.a0) : wrap(s.a0 - ang);
  if (along <= Math.abs(s.sweep)) return Math.abs(Math.hypot(q[0] - s.c[0], q[1] - s.c[1]) - s.r);
  const [e0, e1] = arcEnds(s);
  return Math.min(Math.hypot(q[0] - e0[0], q[1] - e0[1]), Math.hypot(q[0] - e1[0], q[1] - e1[1]));
}

export function cubicAtRef(s, t) {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return [w0 * s.p0[0] + w1 * s.c1[0] + w2 * s.c2[0] + w3 * s.p[0], w0 * s.p0[1] + w1 * s.c1[1] + w2 * s.c2[1] + w3 * s.p[1]];
}

function cubicBox(s) {
  const xs = [s.p0[0], s.c1[0], s.c2[0], s.p[0]];
  const ys = [s.p0[1], s.c1[1], s.c2[1], s.p[1]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function distCubic(q, s) {
  const [x0, y0, x1, y1] = s.box || (s.box = cubicBox(s));
  const lb = Math.hypot(Math.max(x0 - q[0], 0, q[0] - x1), Math.max(y0 - q[1], 0, q[1] - y1));
  if (lb > distCubic.limit) return lb; // cannot beat the best so far
  const N = 96;
  const d2 = [];
  for (let i = 0; i <= N; i++) {
    const p = cubicAtRef(s, i / N);
    d2.push((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2);
  }
  let best = Infinity;
  for (let i = 0; i <= N; i++) {
    if (!((i === 0 || d2[i] <= d2[i - 1]) && (i === N || d2[i] <= d2[i + 1]))) continue;
    let lo = Math.max(0, (i - 1) / N);
    let hi = Math.min(1, (i + 1) / N);
    for (let it = 0; it < 60; it++) {
      const m1 = lo + (hi - lo) / 3;
      const m2 = hi - (hi - lo) / 3;
      const p1 = cubicAtRef(s, m1);
      const p2 = cubicAtRef(s, m2);
      if ((p1[0] - q[0]) ** 2 + (p1[1] - q[1]) ** 2 < (p2[0] - q[0]) ** 2 + (p2[1] - q[1]) ** 2) hi = m2;
      else lo = m1;
    }
    const p = cubicAtRef(s, (lo + hi) / 2);
    best = Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1]));
  }
  return best;
}
distCubic.limit = Infinity;

/** Distance from point q to the union of reference segments. */
export function distToRef(segs, q) {
  let best = Infinity;
  for (const s of segs) {
    let d;
    if (s.t === 'line') d = distLine(q, s.a, s.b);
    else if (s.t === 'circle') d = Math.abs(Math.hypot(q[0] - s.c[0], q[1] - s.c[1]) - s.r);
    else if (s.t === 'arc') d = distArc(q, s);
    else {
      distCubic.limit = best;
      d = distCubic(q, s);
    }
    if (d < best) best = d;
  }
  distCubic.limit = Infinity;
  return best;
}

/** Sample points along reference segments, about `spacing` inches apart (at least 8 per arc / cubic, ends included). */
export function sampleRef(segs, spacing = 0.05) {
  const pts = [];
  for (const s of segs) {
    if (s.t === 'line') {
      const n = Math.max(1, Math.ceil(Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) / spacing));
      for (let i = 0; i <= n; i++) pts.push([s.a[0] + ((s.b[0] - s.a[0]) * i) / n, s.a[1] + ((s.b[1] - s.a[1]) * i) / n]);
    } else if (s.t === 'circle' || s.t === 'arc') {
      const sweep = s.t === 'circle' ? TAU : s.sweep;
      const a0 = s.t === 'circle' ? 0 : s.a0;
      const n = Math.max(8, Math.ceil((Math.abs(sweep) * s.r) / spacing));
      for (let i = 0; i <= n; i++) pts.push([s.c[0] + s.r * Math.cos(a0 + (sweep * i) / n), s.c[1] + s.r * Math.sin(a0 + (sweep * i) / n)]);
    } else {
      const ctl = Math.hypot(s.c1[0] - s.p0[0], s.c1[1] - s.p0[1]) + Math.hypot(s.c2[0] - s.c1[0], s.c2[1] - s.c1[1]) + Math.hypot(s.p[0] - s.c2[0], s.p[1] - s.c2[1]);
      const n = Math.max(8, Math.ceil(ctl / spacing));
      for (let i = 0; i <= n; i++) pts.push(cubicAtRef(s, i / n));
    }
  }
  return pts;
}

/**
 * Two-sided deviation between two sets of reference segments: the largest distance from a sample of one to the other,
 * both ways. Returns { ab, ba, max }.
 */
export function deviation(a, b, spacing = 0.05) {
  let ab = 0;
  for (const q of sampleRef(a, spacing)) ab = Math.max(ab, distToRef(b, q));
  let ba = 0;
  for (const q of sampleRef(b, spacing)) ba = Math.max(ba, distToRef(a, q));
  return { ab, ba, max: Math.max(ab, ba) };
}
