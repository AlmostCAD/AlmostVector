// Spike 5 · the boolean engines behind one interface. Every engine takes the same shapes ({ subpaths, fillRule } in the core
// document form) and returns closed subpaths in the core form (+ the fill rule its output has to be read with). Nothing is
// loaded until createEngines() runs, so merely importing this file (node --test imports every file under test/) costs nothing.
import { createRequire } from 'node:module';
import { arcToCubics, arcInfo } from '../../src/core/geom/arc.js';
import { flattenSubpath } from '../../src/core/geom/path.js';
import { booleanOp } from '../../src/core/geom/boolean.js';

const require = createRequire(import.meta.url);

export const OPS = ['unite', 'minusFront', 'intersect', 'exclude'];

const cp = (p) => [p[0], p[1]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** A subpath as pieces with arcs turned into cubics: [{ to, c1?, c2? }] (a piece without c1 is a line). */
function pieces(sp) {
  const out = [];
  let p0 = sp.start;
  for (const s of sp.segs) {
    if (s.k === 'L') out.push({ to: s.p });
    else if (s.k === 'C') out.push({ c1: s.c1, c2: s.c2, to: s.p });
    else for (const c of arcToCubics(p0, s.p, s.b)) out.push({ c1: c.c1, c2: c.c2, to: c.p });
    p0 = s.p;
  }
  return out;
}

/** The bulge of an SVG-style circular arc (radius r, large and sweep flags) from p0 to p1, as the core stores it. */
function bulgeOfSvgArc(p0, p1, r, large, sweep) {
  const chord = dist(p0, p1);
  if (!(chord > 0)) return 0;
  const half = Math.asin(Math.min(1, chord / (2 * r)));
  const theta = large ? 2 * Math.PI - 2 * half : 2 * half; // |sweep|
  const b = Math.tan(theta / 4);
  return sweep ? b : -b;
}

/** Cuts a list of connected-or-not segments (each with a start and an end) into loops at every jump or return to the start. */
function loopsOf(items, startOf, endOf, makeSeg) {
  const loops = [];
  let cur = null;
  const finish = () => {
    if (!cur) return;
    loops.push(cur);
    cur = null;
  };
  for (const it of items) {
    const a = startOf(it);
    const b = endOf(it);
    if (cur && dist(cur.end, a) > 1e-7) finish();
    if (!cur) cur = { start: cp(a), end: cp(a), segs: [] };
    cur.segs.push(makeSeg(it, a));
    cur.end = cp(b);
    if (dist(b, cur.start) <= 1e-9) finish();
  }
  finish();
  return loops.map((l) => {
    const closed = dist(l.end, l.start) <= 1e-6;
    const segs = l.segs;
    if (closed && segs.length) segs[segs.length - 1].p = cp(l.start); // the core wants the last end exactly on the start
    return { closed, start: l.start, segs };
  });
}

// ---------------------------------------------------------------------------------------------------------------- path-bool

function pathBoolEngine(PB, arcMode) {
  const toPath = (shape) => {
    const path = [];
    for (const sp of shape.subpaths) {
      let p0 = sp.start;
      for (const s of sp.segs) {
        if (s.k === 'L') path.push(['L', cp(p0), cp(s.p)]);
        else if (s.k === 'C') path.push(['C', cp(p0), cp(s.c1), cp(s.c2), cp(s.p)]);
        else if (arcMode === 'cubic') {
          let q = p0;
          for (const c of arcToCubics(p0, s.p, s.b)) {
            path.push(['C', cp(q), cp(c.c1), cp(c.c2), cp(c.p)]);
            q = c.p;
          }
        } else {
          const info = arcInfo(p0, s.p, s.b);
          if (!info) path.push(['L', cp(p0), cp(s.p)]);
          else path.push(['A', cp(p0), info.r, info.r, 0, Math.abs(info.sweep) > Math.PI, info.sweep > 0, cp(s.p)]);
        }
        p0 = s.p;
      }
    }
    return path;
  };
  const opOf = { unite: PB.PathBooleanOperation.Union, minusFront: PB.PathBooleanOperation.Difference, intersect: PB.PathBooleanOperation.Intersection, exclude: PB.PathBooleanOperation.Exclusion };
  return {
    id: arcMode === 'arc' ? 'path-bool' : 'path-bool (cubics)',
    run(op, shapes) {
      const inputs = shapes.map((s) => ({ path: toPath(s), fillRule: s.fillRule === 'evenodd' ? PB.FillRule.EvenOdd : PB.FillRule.NonZero }));
      const res = new PB.PathBoolean(inputs).get(opOf[op]);
      const segs = res.flat();
      const loops = loopsOf(
        segs,
        (s) => s[1],
        (s) => s[s.length - 1],
        (s, a) => {
          const p = cp(s[s.length - 1]);
          if (s[0] === 'L') return { k: 'L', p };
          if (s[0] === 'C') return { k: 'C', c1: cp(s[2]), c2: cp(s[3]), p };
          if (s[0] === 'Q') {
            const q = s[2];
            return { k: 'C', c1: [a[0] + (2 / 3) * (q[0] - a[0]), a[1] + (2 / 3) * (q[1] - a[1])], c2: [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])], p };
          }
          const b = bulgeOfSvgArc(a, p, (s[2] + s[3]) / 2, s[5], s[6]);
          return b === 0 || !Number.isFinite(b) ? { k: 'L', p } : { k: 'A', p, b };
        },
      );
      return { subpaths: loops, fillRule: 'nonzero' };
    },
  };
}

// ----------------------------------------------------------------------------------------------------------------- paper.js

function paperEngine(paper) {
  const pathOf = (sp) => {
    const ps = pieces(sp);
    const anchors = [{ p: sp.start, hin: [0, 0], hout: [0, 0] }];
    ps.forEach((piece, i) => {
      const from = anchors[i];
      const last = i === ps.length - 1;
      if (piece.c1) from.hout = [piece.c1[0] - from.p[0], piece.c1[1] - from.p[1]];
      if (last) {
        if (piece.c2) anchors[0].hin = [piece.c2[0] - anchors[0].p[0], piece.c2[1] - anchors[0].p[1]];
      } else anchors.push({ p: piece.to, hin: piece.c2 ? [piece.c2[0] - piece.to[0], piece.c2[1] - piece.to[1]] : [0, 0], hout: [0, 0] });
    });
    return new paper.Path({ segments: anchors.map((a) => new paper.Segment(new paper.Point(a.p), new paper.Point(a.hin), new paper.Point(a.hout))), closed: true, insert: false });
  };
  const itemOf = (shape) => {
    const paths = shape.subpaths.map(pathOf);
    if (paths.length === 1) {
      paths[0].fillRule = shape.fillRule;
      return paths[0];
    }
    const c = new paper.CompoundPath({ children: paths, insert: false });
    c.fillRule = shape.fillRule;
    return c;
  };
  const method = { unite: 'unite', minusFront: 'subtract', intersect: 'intersect', exclude: 'exclude' };
  const read = (path) => {
    const sg = path.segments;
    if (!sg.length) return null;
    const n = sg.length;
    const segs = [];
    const count = path.closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const a = sg[i];
      const b = sg[(i + 1) % n];
      const p = path.closed && i === n - 1 ? cp([sg[0].point.x, sg[0].point.y]) : [b.point.x, b.point.y];
      const hasHandles = a.handleOut.x || a.handleOut.y || b.handleIn.x || b.handleIn.y;
      if (!hasHandles) segs.push({ k: 'L', p });
      else segs.push({ k: 'C', c1: [a.point.x + a.handleOut.x, a.point.y + a.handleOut.y], c2: [b.point.x + b.handleIn.x, b.point.y + b.handleIn.y], p });
    }
    return { closed: !!path.closed, start: [sg[0].point.x, sg[0].point.y], segs };
  };
  return {
    id: 'paper.js',
    run(op, shapes) {
      const [a, b] = shapes.map(itemOf);
      const res = a[method[op]](b, { insert: false });
      const kids = res.children ? res.children : [res];
      const subpaths = kids.map(read).filter(Boolean);
      return { subpaths, fillRule: 'nonzero' };
    },
  };
}

// --------------------------------------------------------------------------------------------------------------- CanvasKit

async function canvasKitEngine() {
  const CKInit = require('canvaskit-wasm');
  const wasmDir = new URL('../../node_modules/canvaskit-wasm/bin/', import.meta.url).pathname;
  const load = () => CKInit({ locateFile: (f) => wasmDir + f });
  let CK = await load();
  const pathOf = (shape) => {
    const b = new CK.PathBuilder();
    b.setFillType(shape.fillRule === 'evenodd' ? CK.FillType.EvenOdd : CK.FillType.Winding);
    for (const sp of shape.subpaths) {
      b.moveTo(sp.start[0], sp.start[1]);
      for (const piece of pieces(sp)) {
        if (piece.c1) b.cubicTo(piece.c1[0], piece.c1[1], piece.c2[0], piece.c2[1], piece.to[0], piece.to[1]);
        else b.lineTo(piece.to[0], piece.to[1]);
      }
      b.close();
    }
    return b.detachAndDelete();
  };
  const opOf = () => ({ unite: CK.PathOp.Union, minusFront: CK.PathOp.Difference, intersect: CK.PathOp.Intersect, exclude: CK.PathOp.XOR });
  return {
    id: 'CanvasKit PathOps',
    async reset() {
      CK = await load();
    },
    run(op, shapes) {
      const [a, b] = shapes.map(pathOf);
      let res = null;
      try {
        res = CK.Path.MakeFromOp(a, b, opOf()[op]);
      } finally {
        a.delete();
        b.delete();
      }
      if (!res) throw new Error('PathOps returned no path');
      const cmds = Array.from(res.toCmds());
      const rule = res.getFillType().value === CK.FillType.EvenOdd.value ? 'evenodd' : 'nonzero';
      res.delete();
      const subpaths = [];
      let cur = null;
      let at = [0, 0];
      for (let i = 0; i < cmds.length; ) {
        const v = cmds[i++];
        if (v === 0) {
          if (cur && cur.segs.length) subpaths.push(cur);
          at = [cmds[i++], cmds[i++]];
          cur = { closed: false, start: cp(at), segs: [] };
        } else if (v === 1) {
          at = [cmds[i++], cmds[i++]];
          cur.segs.push({ k: 'L', p: cp(at) });
        } else if (v === 2) {
          const q = [cmds[i++], cmds[i++]];
          const p = [cmds[i++], cmds[i++]];
          cur.segs.push({ k: 'C', c1: [at[0] + (2 / 3) * (q[0] - at[0]), at[1] + (2 / 3) * (q[1] - at[1])], c2: [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])], p });
          at = p;
        } else if (v === 3) {
          // conic (never produced for line and cubic inputs): sampled into 16 straight pieces
          const q = [cmds[i++], cmds[i++]];
          const p = [cmds[i++], cmds[i++]];
          const w = cmds[i++];
          const n = 16;
          for (let k = 1; k <= n; k++) {
            const t = k / n;
            const u = 1 - t;
            const den = u * u + 2 * w * u * t + t * t;
            cur.segs.push({ k: 'L', p: k === n ? cp(p) : [(u * u * at[0] + 2 * w * u * t * q[0] + t * t * p[0]) / den, (u * u * at[1] + 2 * w * u * t * q[1] + t * t * p[1]) / den] });
          }
          at = p;
        } else if (v === 4) {
          const c1 = [cmds[i++], cmds[i++]];
          const c2 = [cmds[i++], cmds[i++]];
          const p = [cmds[i++], cmds[i++]];
          cur.segs.push({ k: 'C', c1, c2, p });
          at = p;
        } else if (v === 5) {
          if (cur) {
            const end = cur.segs.length ? cur.segs[cur.segs.length - 1].p : cur.start;
            if (dist(end, cur.start) > 1e-12) cur.segs.push({ k: 'L', p: cp(cur.start) });
            else if (cur.segs.length) cur.segs[cur.segs.length - 1].p = cp(cur.start);
            cur.closed = true;
            subpaths.push(cur);
            at = cp(cur.start);
            cur = { closed: false, start: cp(at), segs: [] };
          }
        } else throw new Error(`unknown CanvasKit verb ${v}`);
      }
      if (cur && cur.segs.length) subpaths.push(cur);
      return { subpaths, fillRule: rule };
    },
  };
}

// ------------------------------------------------------------------------------------------------------------------ Clipper2

/**
 * The polygon reference: every curve flattened to `tol` inches, integer coordinates of 1/scale inch. `scale` and `tol` come from
 * the caller (they depend on the size of the drawing). The same helpers measure the area of any engine's output.
 */
export function clipperKit(C2) {
  const { Clipper, FillRule, Point64, Path64, Paths64 } = C2;
  const rule = (r) => (r === 'evenodd' ? FillRule.EvenOdd : FillRule.NonZero);
  const polygons = (subpaths, tol, scale) => {
    const out = new Paths64();
    for (const sp of subpaths) {
      const pts = flattenSubpath(sp, tol);
      if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
      if (pts.length < 3) continue;
      const path = new Path64();
      for (const p of pts) path.push(new Point64(Math.round(p[0] * scale), Math.round(p[1] * scale)));
      out.push(path);
    }
    return out;
  };
  const region = (shape, tol, scale) => Clipper.Union(polygons(shape.subpaths, tol, scale), undefined, rule(shape.fillRule));
  const combine = (op, a, b) => {
    if (op === 'unite') return Clipper.Union(a, b, FillRule.NonZero);
    if (op === 'minusFront') return Clipper.Difference(a, b, FillRule.NonZero);
    if (op === 'intersect') return Clipper.Intersect(a, b, FillRule.NonZero);
    return Clipper.Xor(a, b, FillRule.NonZero);
  };
  const area = (paths, scale) => Clipper.areaPaths(paths) / (scale * scale);
  /** Area of an engine's output read with its own fill rule. */
  const outputArea = (out, tol, scale) => {
    const p = polygons(out.subpaths, tol, scale);
    if (!p.length) return 0;
    return area(Clipper.Union(p, undefined, rule(out.fillRule)), scale);
  };
  const toSubpaths = (paths, scale) =>
    paths.map((path) => {
      const pts = path.map((q) => [q.x / scale, q.y / scale]);
      return { closed: true, start: cp(pts[0]), segs: pts.slice(1).map((p) => ({ k: 'L', p: cp(p) })).concat([{ k: 'L', p: cp(pts[0]) }]) };
    });
  return { Clipper, FillRule, polygons, region, combine, area, outputArea, toSubpaths };
}

function clipperEngine(kit, params) {
  return {
    id: 'Clipper2 (polygons)',
    run(op, shapes) {
      const { tol, scale } = params();
      const regs = shapes.map((s) => kit.region(s, tol, scale));
      const res = regs.slice(1).reduce((acc, r) => kit.combine(op, acc, r), regs[0]);
      return { subpaths: kit.toSubpaths(res, scale), fillRule: 'nonzero' };
    },
  };
}

/**
 * All engines of the spike. `params()` must return { tol, scale } for the case being run (the Clipper engine needs the
 * flattening tolerance and integer scale of the drawing). Returns { engines, kit, dispose }.
 */
export async function createEngines(params = () => ({ tol: 2e-6, scale: 4e6 })) {
  const PB = await import('path-bool');
  const paper = require('paper');
  paper.setup(new paper.Size(100, 100));
  const C2 = await import('clipper2-js');
  const kit = clipperKit(C2);
  const ck = await canvasKitEngine();
  const adapter = { id: 'booleanOp (shipped)', run: (op, shapes) => ({ subpaths: booleanOp(op, shapes), fillRule: 'nonzero' }) };
  const engines = [pathBoolEngine(PB, 'arc'), pathBoolEngine(PB, 'cubic'), adapter, paperEngine(paper), ck, clipperEngine(kit, params)];
  return { engines, kit, dispose() {} };
}
