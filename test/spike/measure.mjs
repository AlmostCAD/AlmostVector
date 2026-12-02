// Spike 5 · what is measured for every engine on every case. Side-effect free: importing it does nothing.
import { flattenSubpath, subpathArea, subpathBounds, subpathLength } from '../../src/core/geom/path.js';
import { OPS } from './engines.mjs';

export const REL = 1e-4; // relative area error that counts as a failure (identities and agreement with the reference)

/** Size of a drawing: the larger side of the box around every subpath of every input. */
export function extentOf(shapes) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of shapes) {
    for (const sp of s.subpaths) {
      const q = subpathBounds(sp);
      if (q) b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[2]), Math.max(b[3], q[3])];
    }
  }
  const e = Math.max(b[2] - b[0], b[3] - b[1]);
  return Number.isFinite(e) && e > 0 ? e : 1;
}

/**
 * Tolerances that follow the size of the drawing: `tol` flattens curves for areas (2e-7 of the size), `scale` is the integer
 * grid of the Clipper polygons (about 4e7 steps across), `crossTol` / `crossEps` are for the crossing test.
 */
export function paramsFor(shapes) {
  const extent = extentOf(shapes);
  // the drawing may sit far from the origin (a 96 inch sheet): the grid has to cover coordinates, not just the size
  let far = 0;
  for (const s of shapes) for (const sp of s.subpaths) {
    const q = subpathBounds(sp);
    if (q) far = Math.max(far, Math.abs(q[0]), Math.abs(q[1]), Math.abs(q[2]), Math.abs(q[3]));
  }
  const span = Math.max(extent, far);
  return { extent, tol: 2e-7 * extent, scale: 4e7 / span, crossTol: 1e-5 * extent, crossEps: 2.5e-5 * extent };
}

const finite = (p) => Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** True when any number of a subpath is not finite. */
export function hasNaN(sp) {
  if (!finite(sp.start)) return true;
  for (const s of sp.segs) {
    if (!finite(s.p)) return true;
    if (s.k === 'C' && (!finite(s.c1) || !finite(s.c2))) return true;
    if (s.k === 'A' && !Number.isFinite(s.b)) return true;
  }
  return false;
}

/** Number of proper crossings (segments that go through each other, not touch) among closed polylines. */
export function crossingCount(loops, eps, cap = 99) {
  const segs = [];
  loops.forEach((pts, li) => {
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      segs.push({ a, b, li, i, n, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) });
    }
  });
  segs.sort((p, q) => p.x0 - q.x0);
  const side = (p, a, b) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy);
    return l > 0 ? ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / l : 0;
  };
  let count = 0;
  for (let i = 0; i < segs.length && count < cap; i++) {
    const s = segs[i];
    for (let j = i + 1; j < segs.length && segs[j].x0 <= s.x1 + eps; j++) {
      const t = segs[j];
      if (t.y0 > s.y1 + eps || t.y1 < s.y0 - eps) continue;
      if (s.li === t.li) {
        const d = Math.abs(s.i - t.i);
        if (d === 1 || d === s.n - 1) continue; // neighbours share an end point
      }
      const d1 = side(s.a, t.a, t.b);
      const d2 = side(s.b, t.a, t.b);
      if (!(d1 * d2 < 0 && Math.abs(d1) > eps && Math.abs(d2) > eps)) continue;
      const d3 = side(t.a, s.a, s.b);
      const d4 = side(t.b, s.a, s.b);
      if (d3 * d4 < 0 && Math.abs(d3) > eps && Math.abs(d4) > eps) count++;
    }
  }
  return count;
}

/** The structural checks of one engine output. */
export function inspect(kit, out, P) {
  const r = { nan: false, open: false, crossings: 0, slivers: 0, loops: out.subpaths.length, area: 0 };
  if (out.subpaths.some(hasNaN)) {
    r.nan = true;
    return r;
  }
  for (const sp of out.subpaths) {
    const end = sp.segs.length ? sp.segs[sp.segs.length - 1].p : sp.start;
    if (!sp.closed || Math.hypot(end[0] - sp.start[0], end[1] - sp.start[1]) > 1e-6) r.open = true;
    if (Math.abs(subpathArea(sp)) < 1e-9) r.slivers++;
  }
  const loops = out.subpaths.map((sp) => {
    const pts = flattenSubpath(sp, P.crossTol);
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    return pts;
  });
  r.crossings = crossingCount(loops.filter((l) => l.length >= 3), P.crossEps);
  r.area = kit.outputArea(out, P.tol, P.scale);
  return r;
}

/**
 * The error of an area against a reference, relative to the larger of the reference and a thousandth of the input areas, and
 * whether it counts as a failure: more than REL of that, plus the noise of flattening curves (two different polygons for the
 * same circle differ by about 2 x tolerance x length).
 */
function areaError(a, ref, scale, noise) {
  const den = Math.max(Math.abs(ref), 1e-3 * scale, 1e-12);
  const err = Math.abs(a - ref);
  return { rel: err / den, bad: err > REL * den + noise };
}

/** Error of an area identity (the difference of its two sides) against the size of the result, and whether it counts. */
const idErr = (e, den0, scale, noise) => {
  const den = Math.max(den0, 1e-3 * scale, 1e-12);
  return { err: Math.abs(e) / den, bad: Math.abs(e) > REL * den + 3 * noise };
};

/**
 * Runs every engine on one case (shapes = [A, B]) for the four operations and returns the measurements:
 * { ref: {areaA, areaB, unite, minusFront, intersect, exclude}, engines: { [id]: { ops: {op: {...}}, identity: [..] } } }.
 */
export async function evalCase(kit, engines, shapes, { expected } = {}) {
  const P = paramsFor(shapes);
  const regs = shapes.map((s) => kit.region(s, P.tol, P.scale));
  const areaA = kit.area(regs[0], P.scale);
  const areaB = kit.area(regs[1], P.scale);
  const scale = areaA + areaB;
  const noise = 2 * P.tol * shapes.reduce((t, sh) => t + sh.subpaths.reduce((u, sp) => u + subpathLength(sp), 0), 0);
  const ref = { areaA, areaB };
  for (const op of OPS) ref[op] = kit.area(kit.combine(op, regs[0], regs[1]), P.scale);
  const exp = expected ? expected(areaA, areaB) : null;
  const res = {};
  for (const eng of engines) {
    const rec = { ops: {}, identity: [] };
    for (const op of OPS) {
      const o = { ms: 0 };
      const t0 = performance.now();
      let out = null;
      try {
        out = await eng.run(op, shapes);
      } catch (e) {
        o.exception = String((e && e.message) || e).slice(0, 80);
        if (eng.reset && /abort|RuntimeError|memory|unreachable/i.test(String(e))) await eng.reset();
      }
      o.ms = performance.now() - t0;
      if (out) {
        Object.assign(o, inspect(kit, out, P));
        if (!o.nan) {
          const r = areaError(o.area, ref[op], scale, noise);
          o.refErr = r.rel;
          o.refBad = r.bad;
          if (exp && exp[op] !== undefined) {
            const w = areaError(o.area, exp[op], scale, noise);
            o.expErr = w.rel;
            o.expBad = w.bad;
          }
        }
      }
      rec.ops[op] = o;
    }
    const a = (op) => rec.ops[op];
    const ok = (op) => a(op) && a(op).exception === undefined && !a(op).nan;
    if (ok('unite') && ok('intersect')) {
      const e = a('unite').area - (areaA + areaB - a('intersect').area);
      rec.identity.push({ id: 'U=A+B-I', ...idErr(e, a('unite').area, scale, noise) });
    }
    if (ok('minusFront') && ok('intersect')) {
      const e = a('minusFront').area - (areaA - a('intersect').area);
      rec.identity.push({ id: 'D=A-I', ...idErr(e, areaA, scale, noise) });
    }
    if (ok('exclude') && ok('unite') && ok('intersect')) {
      const e = a('exclude').area - (a('unite').area - a('intersect').area);
      rec.identity.push({ id: 'X=U-I', ...idErr(e, a('unite').area, scale, noise) });
    }
    rec.identityBad = rec.identity.filter((x) => x.bad).map((x) => x.id);
    res[eng.id] = rec;
  }
  // a reference that three engines disagree with is suspect itself: list those runs
  const suspect = [];
  for (const op of OPS) {
    const others = engines.filter((e) => e.id !== 'Clipper2 (polygons)').map((e) => res[e.id].ops[op]).filter((o) => o && o.area !== undefined && !o.nan);
    const bad = others.filter((o) => o.refBad);
    if (others.length >= 3 && bad.length >= 3) {
      const spread = Math.max(...bad.map((o) => o.area)) - Math.min(...bad.map((o) => o.area));
      if (spread / Math.max(Math.abs(bad[0].area), 1e-3 * scale) < REL) suspect.push(op);
    }
  }
  return { P, ref, expected: exp, engines: res, suspect };
}

/** A blank statistics object per engine. */
export function newStats() {
  return { cases: 0, runs: 0, exceptions: 0, nan: 0, open: 0, crossings: 0, refBad: 0, expBad: 0, identityBad: 0, clean: 0, slivers: 0, ms: [], samples: {} };
}

const note = (st, key, label) => {
  const list = (st.samples[key] ||= []);
  if (list.length < 12) list.push(label);
};

/** Adds one evalCase result for one engine to its statistics; `label` names the case (seed or name) in the samples. */
export function addToStats(st, rec, label) {
  st.cases++;
  if (rec.identityBad.length) {
    st.identityBad++;
    note(st, 'identity', `${label} ${rec.identityBad.join(',')}`);
  }
  let allClean = rec.identityBad.length === 0;
  for (const [op, o] of Object.entries(rec.ops)) {
    st.runs++;
    st.ms.push(o.ms);
    let clean = true;
    if (o.exception !== undefined) {
      st.exceptions++;
      note(st, 'exception', `${label} ${op}: ${o.exception}`);
      clean = false;
    } else if (o.nan) {
      st.nan++;
      note(st, 'nan', `${label} ${op}`);
      clean = false;
    } else {
      if (o.open) {
        st.open++;
        note(st, 'open', `${label} ${op}`);
        clean = false;
      }
      if (o.crossings) {
        st.crossings++;
        note(st, 'crossings', `${label} ${op} (${o.crossings})`);
        clean = false;
      }
      if (o.refBad) {
        st.refBad++;
        note(st, 'ref', `${label} ${op} err ${o.refErr.toExponential(1)}`);
        clean = false;
      }
      if (o.expBad) {
        st.expBad++;
        note(st, 'expected', `${label} ${op} err ${o.expErr.toExponential(1)}`);
        clean = false;
      }
      if (o.slivers) st.slivers++;
    }
    if (!clean) allClean = false;
  }
  if (allClean) st.clean++;
}

/** Merges the statistics of several shards. */
export function mergeStats(list) {
  const out = newStats();
  for (const s of list) {
    for (const k of ['cases', 'runs', 'exceptions', 'nan', 'open', 'crossings', 'refBad', 'expBad', 'identityBad', 'clean', 'slivers']) out[k] += s[k];
    out.ms.push(...s.ms);
    for (const [k, v] of Object.entries(s.samples)) for (const x of v) note(out, k, x);
  }
  return out;
}

const pct = (xs, q) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

/** The markdown table of a set of statistics ({ [engine id]: stats }). */
export function statsTable(byEngine) {
  const ids = Object.keys(byEngine);
  const row = (label, f) => `| ${label} | ${ids.map((id) => f(byEngine[id])).join(' | ')} |`;
  const lines = [
    `| | ${ids.join(' | ')} |`,
    `|---|${ids.map(() => '---:').join('|')}|`,
    row('cases', (s) => s.cases),
    row('operations run (4 per case)', (s) => s.runs),
    row('exceptions / no result', (s) => s.exceptions),
    row('output with NaN', (s) => s.nan),
    row('output not closed', (s) => s.open),
    row('output crosses itself', (s) => s.crossings),
    row('area differs from the polygon reference (> 1e-4)', (s) => s.refBad),
    row('cases breaking an area identity (> 1e-4)', (s) => s.identityBad),
    row('wrong against the exact area (hand-made cases)', (s) => s.expBad),
    row('cases fully clean', (s) => `${s.clean} (${((100 * s.clean) / Math.max(1, s.cases)).toFixed(1)} %)`),
    row('median time per operation (ms)', (s) => pct(s.ms, 0.5).toFixed(2)),
    row('95th percentile (ms)', (s) => pct(s.ms, 0.95).toFixed(1)),
    row('slowest (ms)', (s) => Math.max(0, ...s.ms).toFixed(0)),
    row('total time (s)', (s) => (s.ms.reduce((a, b) => a + b, 0) / 1000).toFixed(1)),
  ];
  return lines.join('\n');
}
