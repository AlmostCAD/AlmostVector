// L2 · The Pathfinder beyond the four shape modes (Divide, Trim, Merge, Crop, Outline, Minus Back) and the faces the Shape Builder
// works with. Everything here is built on booleanOp (boolean.js), which keeps true arcs, so a circle that is cut stays made of arcs and
// the DXF gets ARC and CIRCLE entities, never short lines.
//
//   regions   one per input shape, back to front: the loops (outer counter-clockwise, holes clockwise, fill rule nonzero) of what the
//             shape fills; `regionOfInput` makes one from { subpaths, fillRule } (an open subpath counts as closed, like a fill does)
//   faces     the pieces the outlines of all the regions cut the plane into: { loops, members, box }, `members` = the indices of the
//             regions that cover the face (ascending, so the last one is the topmost), each face ONE connected piece (outer loop and
//             its holes). Two shapes that only touch along an edge give no face between them.
//
// How the faces are found: regions are added one at a time; every face so far is split into the part inside the new region and the
// part outside it, and what the new region covers that no face covered is a new face. Each step is one Intersect and one Minus Front
// of the engine, so the edges of neighbouring faces are the same exact lines and arcs.

import { booleanOp, regionOf, SLIVER_AREA } from './boolean.js';
import { subpathArea, subpathBounds, subpathWinding } from './path.js';
import { segIntersections, subpathIntersections } from './intersect.js';
import { segBounds, segPoint, segSplit } from './seg.js';

export const PATHFINDER_OPS = ['divide', 'trim', 'merge', 'crop', 'outline', 'minusBack'];

const cp = (p) => [p[0], p[1]];
const nz = (loops) => ({ subpaths: loops, fillRule: 'nonzero' });
const areaOf = (loops) => loops.reduce((a, l) => a + subpathArea(l), 0);

/** [minx, miny, maxx, maxy] of loops, null when there are none. */
export function boxOf(loops) {
  let b = null;
  for (const l of loops) {
    const q = subpathBounds(l);
    b = b ? [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[2]), Math.max(b[3], q[3])] : q;
  }
  return b;
}

const EPS = 1e-9;
const boxesMeet = (a, b) => !!a && !!b && a[0] <= b[2] + EPS && b[0] <= a[2] + EPS && a[1] <= b[3] + EPS && b[1] <= a[3] + EPS;

/** What a shape { subpaths, fillRule } fills, as clean loops (nonzero). Empty when it fills nothing (a line, a point). */
export function regionOfInput(inp) {
  return regionOf(inp.subpaths, inp.fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
}

/** The part of `a` inside `b` (loops), [] when they do not overlap. */
export function regionIntersect(a, b) {
  if (!a.length || !b.length || !boxesMeet(boxOf(a), boxOf(b))) return [];
  return booleanOp('intersect', [nz(a), nz(b)]);
}

/** `a` less everything in `others` (a list of loops lists). */
export function regionMinus(a, others) {
  if (!a.length) return [];
  const ba = boxOf(a);
  const near = others.filter((o) => o.length && boxesMeet(boxOf(o), ba));
  if (!near.length) return a;
  return booleanOp('minusFront', [nz(a), ...near.map(nz)]);
}

/** Everything in the lists united (loops). */
export function regionUnion(lists) {
  const some = lists.filter((l) => l.length);
  if (!some.length) return [];
  return booleanOp('unite', some.map(nz));
}

/**
 * The loops cut into connected pieces: [[loops]], each an outer loop (counter-clockwise) followed by the holes inside it
 * (clockwise). Loops of a result never cross, so a hole belongs to the smallest outer loop around a point of its outline.
 */
export function splitComponents(loops) {
  const outers = [];
  const holes = [];
  for (const l of loops) (subpathArea(l) >= 0 ? outers : holes).push(l);
  if (outers.length <= 1) return outers.length ? [[...outers, ...holes]] : [];
  const parts = outers.map((o) => [o]);
  const areas = outers.map((o) => subpathArea(o));
  for (const h of holes) {
    const probe = longestMiddle(h);
    let best = -1;
    outers.forEach((o, k) => {
      if (subpathWinding(o, probe) !== 0 && (best < 0 || areas[k] < areas[best])) best = k;
    });
    if (best >= 0) parts[best].push(h);
  }
  return parts;
}

/** The middle of the longest-looking segment of a loop: a point on its outline that is not near a corner. */
function longestMiddle(loop) {
  let best = null;
  let bestLen = -1;
  let p0 = loop.start;
  for (const s of loop.segs) {
    const len = Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
    if (len > bestLen) {
      bestLen = len;
      best = segPoint(p0, s, 0.5);
    }
    p0 = s.p;
  }
  return best || cp(loop.start);
}

// ----------------------------------------------------------------------------------------------------------- the faces

/**
 * The faces of a list of regions (back to front): [{ loops, members, box }] (see the top of the file). Pieces covered by the same
 * regions but not connected are separate faces. A face smaller than SLIVER_AREA is dropped.
 */
export function dividePieces(regions) {
  let faces = [];
  regions.forEach((R, i) => {
    if (!R.length) return;
    const boxR = boxOf(R);
    const next = [];
    const hit = [];
    for (const F of faces) {
      if (!boxesMeet(F.box, boxR)) {
        next.push(F);
        continue;
      }
      hit.push(F);
      const inside = regionIntersect(F.loops, R);
      const inArea = areaOf(inside);
      const fArea = areaOf(F.loops);
      if (inArea <= SLIVER_AREA) next.push(F); // not under the new region
      else if (fArea - inArea <= Math.max(SLIVER_AREA, 1e-9 * fArea)) next.push({ ...F, members: [...F.members, i] }); // wholly under it
      else {
        next.push({ loops: inside, box: boxOf(inside), members: [...F.members, i] });
        const outside = regionMinus(F.loops, [R]);
        if (areaOf(outside) > SLIVER_AREA) next.push({ loops: outside, box: boxOf(outside), members: F.members });
      }
    }
    const rest = hit.length ? regionMinus(R, hit.map((f) => f.loops)) : R;
    if (areaOf(rest) > SLIVER_AREA) next.push({ loops: rest, box: boxOf(rest), members: [i] });
    faces = next;
  });
  const out = [];
  for (const F of faces) {
    for (const part of splitComponents(F.loops)) {
      if (areaOf(part) > SLIVER_AREA) out.push({ loops: part, box: boxOf(part), members: F.members });
    }
  }
  return out;
}

/** Is the point inside the face? */
export function faceContains(face, pt) {
  if (!face.box || pt[0] < face.box[0] - EPS || pt[0] > face.box[2] + EPS || pt[1] < face.box[1] - EPS || pt[1] > face.box[3] + EPS) return false;
  let w = 0;
  for (const l of face.loops) w += subpathWinding(l, pt);
  return w !== 0;
}

/** Index of the face under the point, -1 when it is over none. */
export function faceIndexAt(faces, pt) {
  for (let k = 0; k < faces.length; k++) if (faceContains(faces[k], pt)) return k;
  return -1;
}

const lineSeg = (p) => ({ k: 'L', p: cp(p) });

/** Does the straight stretch a-b cross the outline of the face (or lie inside it)? */
function stretchTouches(face, a, b) {
  const sb = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  if (!boxesMeet(face.box, sb)) return false;
  const s = lineSeg(b);
  for (const l of face.loops) {
    let p0 = l.start;
    for (const g of l.segs) {
      const gb = segBounds(p0, g);
      if (boxesMeet(gb, sb) && segIntersections(a, s, p0, g).length) return true;
      p0 = g.p;
    }
  }
  return false;
}

/**
 * The faces a drag touches: the indices of the faces with a point of the path inside them, or that the path crosses. `path` is the
 * points the pointer went through (a single point is a click).
 */
export function facesTouchedByPath(faces, path) {
  const out = [];
  if (!path.length) return out;
  faces.forEach((F, k) => {
    if (path.some((p) => faceContains(F, p))) out.push(k);
    else {
      for (let j = 1; j < path.length; j++) {
        if (stretchTouches(F, path[j - 1], path[j])) {
          out.push(k);
          break;
        }
      }
    }
  });
  return out;
}

/** The faces a rectangle [x0, y0, x1, y1] touches: it covers a point of the face, or its edges cross the face's outline. */
export function facesTouchedByRect(faces, rect) {
  const [x0, y0, x1, y1] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  const out = [];
  faces.forEach((F, k) => {
    if (!boxesMeet(F.box, [x0, y0, x1, y1])) return;
    const vertexIn = F.loops.some((l) => l.start[0] >= x0 && l.start[0] <= x1 && l.start[1] >= y0 && l.start[1] <= y1);
    if (vertexIn || corners.some((p) => faceContains(F, p)) || corners.slice(1).some((p, j) => stretchTouches(F, corners[j], p))) out.push(k);
  });
  return out;
}

// ------------------------------------------------------------------------------------------------------- trim, crop, merge

/** Trim: what each region keeps after everything in front of it is taken away. [loops] per region (empty when it is hidden). */
export function trimPieces(regions) {
  return regions.map((R, i) => regionMinus(R, regions.slice(i + 1)));
}

/** Crop: the last region is the cutter; every other region is cut to it. [loops] per region (the cutter's own slot is empty). */
export function cropPieces(regions) {
  const cutter = regions[regions.length - 1];
  return regions.map((R, i) => (i === regions.length - 1 ? [] : regionIntersect(R, cutter)));
}

/**
 * Merge, after Trim: pieces with the same key (the same fill) that touch or overlap are united. `items` = [{ loops, key }] (a null
 * key never merges). Returns [{ loops, key, from: [item indices] }]: a piece that merged with others comes back one connected
 * part at a time, the others come back as they are.
 */
export function mergeLikePieces(items) {
  const out = [];
  const groups = new Map();
  items.forEach((it, k) => {
    if (!it.loops.length) return;
    if (it.key === null || it.key === undefined) {
      out.push({ loops: it.loops, key: it.key, from: [k] });
      return;
    }
    if (!groups.has(it.key)) groups.set(it.key, []);
    groups.get(it.key).push(k);
  });
  for (const [key, ks] of groups) {
    if (ks.length === 1) {
      out.push({ loops: items[ks[0]].loops, key, from: ks });
      continue;
    }
    const united = regionUnion(ks.map((k) => items[k].loops));
    for (const part of splitComponents(united)) {
      const box = boxOf(part);
      out.push({ loops: part, key, from: ks.filter((k) => boxesMeet(boxOf(items[k].loops), box)) });
    }
  }
  return out.sort((a, b) => Math.min(...a.from) - Math.min(...b.from));
}

// ---------------------------------------------------------------------------------------------------------------- outline

/**
 * The subpath cut at the given places ([{ i, t }]: segment i at parameter t) into open pieces. Closed subpaths come back as
 * pieces too (the one that crosses the start is joined up); a subpath nothing cuts comes back as it is, in a list of one.
 */
export function cutSubpath(sp, cuts) {
  const n = sp.segs.length;
  const E = 1e-9;
  const byseg = Array.from({ length: n }, () => []);
  for (const c of cuts) if (c.i >= 0 && c.i < n) byseg[c.i].push(c.t);
  const atoms = []; // { p0, seg, before } before: a cut lies in front of this piece of segment
  let pending = false;
  let p0 = sp.start;
  for (let i = 0; i < n; i++) {
    const s = sp.segs[i];
    const ts = [...new Set(byseg[i].filter((t) => t > E && t < 1 - E))].sort((a, b) => a - b);
    const first = byseg[i].some((t) => t <= E);
    const last = byseg[i].some((t) => t >= 1 - E);
    let rest = s;
    let rp0 = p0;
    let prevT = 0;
    let before = pending || first;
    for (const t of ts) {
      const [a, b] = segSplit(rp0, rest, (t - prevT) / (1 - prevT));
      atoms.push({ p0: rp0, seg: a, before });
      before = true;
      rp0 = a.p;
      rest = b;
      prevT = t;
    }
    atoms.push({ p0: rp0, seg: rest, before });
    pending = last;
    p0 = s.p;
  }
  if (sp.closed && pending && atoms.length) atoms[0].before = true;
  const cutsAt = atoms.map((a, k) => (a.before && (sp.closed || k > 0) ? k : -1)).filter((k) => k >= 0);
  if (!cutsAt.length || (sp.closed && cutsAt.length === 1 && cutsAt[0] === 0)) return [sp];
  const runs = [];
  let cur = null;
  atoms.forEach((a, k) => {
    if (!cur || (a.before && k > 0)) {
      cur = [];
      runs.push(cur);
    }
    cur.push(a);
  });
  if (sp.closed && !atoms[0].before && runs.length > 1) {
    const tail = runs.pop();
    runs[0] = [...tail, ...runs[0]];
  }
  return runs.map((run) => ({ closed: false, start: cp(run[0].p0), segs: run.map((a) => ({ ...a.seg })) }));
}

/**
 * Outline: the outlines of the shapes cut into pieces at every place where one shape's outline crosses another's.
 * `inputs` = [{ subpaths }] back to front; returns [{ index, subpath }] (index = which input the piece comes from): open pieces, and
 * closed subpaths that nothing crosses.
 */
export function outlinePieces(inputs) {
  const out = [];
  inputs.forEach((inp, a) => {
    for (const spA of inp.subpaths) {
      if (!spA.segs.length) continue;
      const cuts = [];
      inputs.forEach((other, b) => {
        if (a === b) return;
        for (const spB of other.subpaths) {
          if (!spB.segs.length) continue;
          if (!boxesMeet(subpathBounds(spA), subpathBounds(spB))) continue;
          for (const h of subpathIntersections(spA, spB)) cuts.push({ i: h.i, t: h.ta });
        }
      });
      for (const piece of cutSubpath(spA, cuts)) out.push({ index: a, subpath: piece });
    }
  });
  return out;
}
