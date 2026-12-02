// L2 · path.* commands: the Pen, anchor and handle editing, scissors, join, close, reverse, compound paths, Pencil.
// (path.offset and path.boolean live in pathops.js.) See registry.js for how a command is defined. Any edit of the outline of a
// live shape makes it a plain path (shape: null). Anchors are addressed as [subpath, anchor]; anchor numbers follow
// the Subpath shape in src/core/geom/path.js.

import { defineCommand, CommandError } from './registry.js';
import {
  needParams, needNumber, needPoint, needInt, needChoice, needBool, nameOf, mustFindPath, mustBeEditable, resolveIds,
  inPaintOrder, siblingsOf, removeItem, pathsUnder, drawingLayer, selectionOf, paintIndex,
} from './util.js';
import * as E from './pathedit.js';
import { anchorPoint } from '../geom/path.js';
import { findItem, newId, cloneJson, makePath } from '../doc/model.js';
import { stylePatchProblem } from '../doc/style.js';
import { anchorCount, reverseSubpath, subpathClone, subpathEnd, closeSubpath } from '../geom/path.js';
import { segNearest, segPoint } from '../geom/seg.js';
import { arcThrough } from '../geom/arc.js';
import { fitPoints } from '../geom/fit.js';

const hasIds = (doc, sel, params) => (params && Array.isArray(params.ids) ? params.ids : sel.items).length > 0;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The path and subpath a command addresses, checked: { f, item, sp, s }. */
function target(draft, p) {
  const f = mustFindPath(draft, p.id);
  mustBeEditable(draft, p.id);
  const s = needInt(p.s, 's', 0);
  const sp = f.item.subpaths[s];
  if (!sp) throw new CommandError(`${nameOf(f.item)} has no subpath ${s} (it has ${f.item.subpaths.length})`);
  return { f, item: f.item, sp, s };
}

/** A [subpath, anchor] pair checked against the path. */
function needAnchor(item, pair, what = 'An anchor') {
  if (!Array.isArray(pair) || pair.length !== 2 || !Number.isInteger(pair[0]) || !Number.isInteger(pair[1])) throw new CommandError(`${what} must be a pair [subpath, anchor] of whole numbers`);
  const [s, a] = pair;
  const sp = item.subpaths[s];
  if (!sp) throw new CommandError(`${nameOf(item)} has no subpath ${s} (it has ${item.subpaths.length})`);
  if (a < 0 || a >= anchorCount(sp)) throw new CommandError(`Subpath ${s} has no anchor ${a} (it has ${anchorCount(sp)})`);
  return [s, a];
}

/**
 * The anchors a command acts on, checked: [{ item, bySub: Map(subpath -> Set(anchor)) }]. One path: { id, anchors: [[s, a], ...] }.
 * Several paths in ONE step (a Direct Selection drag, the Delete key): { anchors: { [pathId]: [[s, a], ...] } }.
 */
function anchorTargets(draft, p) {
  const asked = Array.isArray(p.anchors) ? [[p.id, p.anchors]] : p.anchors && typeof p.anchors === 'object' ? Object.entries(p.anchors) : [];
  if (!asked.length) throw new CommandError('anchors must be a list of [subpath, anchor] pairs, at least one');
  return asked.map(([id, list]) => {
    const f = mustFindPath(draft, id);
    mustBeEditable(draft, id);
    if (!Array.isArray(list) || !list.length) throw new CommandError('anchors must be a list of [subpath, anchor] pairs, at least one');
    const bySub = new Map();
    for (const pair of list) {
      const [s, a] = needAnchor(f.item, pair);
      if (!bySub.has(s)) bySub.set(s, new Set());
      bySub.get(s).add(a);
    }
    return { item: f.item, bySub };
  });
}

/** Replaces subpath s of the path item and drops the live shape. */
function putSubpath(item, s, sp) {
  item.subpaths[s] = sp;
  item.shape = null;
}

// ---------------------------------------------------------------------------------------------------------------
// the Pen

defineCommand({
  id: 'path.create',
  label: 'Start path',
  run(draft, params, ctx) {
    const p = needParams(params);
    const start = needPoint(p.start, 'start');
    if (p.style !== undefined) {
      const problem = stylePatchProblem(p.style);
      if (problem) throw new CommandError(problem);
    }
    const outH = p.outH === undefined ? null : needPoint(p.outH, 'outH');
    const layer = drawingLayer(draft, p, ctx);
    const sp = { closed: false, start, segs: [] };
    if (outH && dist(outH, start) >= 1e-12) sp.tail = [outH[0], outH[1]]; // a drag on the first click: the handle the next segment leaves by
    const item = makePath([sp], p.style);
    item.id = newId(draft, 'p');
    layer.items.push(item);
    return { selection: selectionOf([item.id], { [item.id]: [[0, 0]] }) };
  },
});

defineCommand({
  id: 'path.penAdd',
  label: 'Add point',
  run(draft, params) {
    const p = needParams(params);
    const { item, sp, s } = target(draft, p);
    if (sp.closed) throw new CommandError('That subpath is closed; points can only be added to the end of an open path');
    const pt = needPoint(p.p, 'p');
    const outH = p.outH === undefined ? null : needPoint(p.outH, 'outH');
    let inH = p.inH === undefined ? null : needPoint(p.inH, 'inH');
    if (!inH && outH) inH = [2 * pt[0] - outH[0], 2 * pt[1] - outH[1]];
    const out = subpathClone(sp);
    const prev = subpathEnd(sp);
    if (sp.tail || inH) out.segs.push({ k: 'C', c1: sp.tail ? [sp.tail[0], sp.tail[1]] : [prev[0], prev[1]], c2: inH ? [inH[0], inH[1]] : [pt[0], pt[1]], p: pt });
    else {
      if (dist(prev, pt) < 1e-12) throw new CommandError('That point is on top of the last point');
      out.segs.push({ k: 'L', p: pt });
    }
    delete out.tail;
    if (outH) out.tail = [outH[0], outH[1]];
    putSubpath(item, s, out);
    return { selection: selectionOf([item.id], { [item.id]: [[s, anchorCount(out) - 1]] }) };
  },
});

defineCommand({
  id: 'path.penClose',
  label: 'Close path',
  run(draft, params) {
    const p = needParams(params);
    const { item, sp, s } = target(draft, p);
    if (sp.closed) throw new CommandError('That subpath is already closed');
    const inH = p.inH === undefined ? undefined : needPoint(p.inH, 'inH');
    const out = E.closeOpen(sp, { inH });
    if (!out) throw new CommandError('Add a second point before closing the path');
    putSubpath(item, s, out);
    return { selection: selectionOf([item.id], { [item.id]: [[s, 0]] }) };
  },
});

// A click on the Pen's last point takes its out-handle back (the next segment is straight), a drag from it pulls a new one (the next
// segment curves) - the point itself stays where it is and so does the curve that arrives at it.
defineCommand({
  id: 'path.penHandle',
  label: 'Convert anchor point',
  run(draft, params) {
    const p = needParams(params);
    const { item, sp, s } = target(draft, p);
    if (sp.closed) throw new CommandError('That subpath is closed; only the last point of an open path has an open handle');
    const outH = p.outH === undefined || p.outH === null ? null : needPoint(p.outH, 'outH');
    const end = subpathEnd(sp);
    const out = subpathClone(sp);
    if (outH && dist(outH, end) >= 1e-12) out.tail = [outH[0], outH[1]];
    else delete out.tail;
    if (!out.tail && !sp.tail) return undefined; // no handle before, none asked for: nothing changes
    putSubpath(item, s, out);
    return { selection: selectionOf([item.id], { [item.id]: [[s, anchorCount(out) - 1]] }) };
  },
});

// Delete / Backspace while the Pen draws: the last point goes and the drawing carries on from the one before it, which gets back the
// out-handle it had before the point was added (the same state Undo gives, without touching the history of other work).
defineCommand({
  id: 'path.penBack',
  label: 'Delete point',
  run(draft, params) {
    const p = needParams(params);
    const { item, sp, s } = target(draft, p);
    if (sp.closed) throw new CommandError('That subpath is closed; points can only be taken back from the end of an open path');
    if (!sp.segs.length) throw new CommandError('There is no point to take back');
    const out = subpathClone(sp);
    const gone = out.segs.pop();
    const prev = subpathEnd(out);
    delete out.tail;
    if (gone.k === 'C' && dist(gone.c1, prev) >= 1e-12) out.tail = [gone.c1[0], gone.c1[1]];
    putSubpath(item, s, out);
    return { selection: selectionOf([item.id], { [item.id]: [[s, anchorCount(out) - 1]] }) };
  },
});

// Pen: a click (or drag) on the end of ANOTHER open path while drawing joins the two into one path: the drawn path keeps its place and
// look, the other one is used up. The new segment runs from the drawn path's last point to the clicked end (a curve when the last point
// has an out-handle, or when `inH` shapes the arrival); the clicked end becomes the joint, one anchor.
defineCommand({
  id: 'path.penConnect',
  label: 'Connect paths',
  run(draft, params) {
    const p = needParams(params);
    const { item, sp, s } = target(draft, p);
    if (sp.closed) throw new CommandError('That subpath is closed; only an open path can be connected');
    const f2 = mustFindPath(draft, p.other);
    mustBeEditable(draft, p.other);
    const os = needInt(p.os, 'os', 0);
    const osp = f2.item.subpaths[os];
    if (!osp) throw new CommandError(`${nameOf(f2.item)} has no subpath ${os} (it has ${f2.item.subpaths.length})`);
    if (f2.item === item && os === s) throw new CommandError('A path cannot be connected to itself: click its first point to close it');
    if (osp.closed) throw new CommandError('A closed path has no ends to connect to');
    if (!osp.segs.length) throw new CommandError('That path has only one point');
    const end = needChoice(p.end, ['start', 'end'], 'end');
    const inH = p.inH === undefined ? null : needPoint(p.inH, 'inH');
    const follow = end === 'start' ? subpathClone(osp) : reverseSubpath(osp);
    if (inH) follow.head = [inH[0], inH[1]];
    const joined = E.joinOpen(sp, follow, JOIN_TOL);
    const joint = anchorCount(joined) - anchorCount(follow); // the first anchor that came from the other path
    item.subpaths[s] = joined;
    item.shape = null;
    let at = s;
    if (f2.item === item) {
      item.subpaths.splice(os, 1);
      if (os < s) at = s - 1;
    } else {
      f2.item.subpaths.splice(os, 1);
      f2.item.shape = null;
      if (!f2.item.subpaths.length) removeItem(draft, f2.item.id);
    }
    return { selection: selectionOf([item.id], { [item.id]: [[at, joint]] }) };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// anchors and handles

defineCommand({
  id: 'path.moveAnchors',
  label: 'Move points',
  run(draft, params) {
    const p = needParams(params);
    const dx = needNumber(p.dx, 'dx');
    const dy = needNumber(p.dy, 'dy');
    const targets = anchorTargets(draft, p);
    if (dx === 0 && dy === 0) return undefined;
    for (const { item, bySub } of targets) {
      for (const [s, set] of bySub) item.subpaths[s] = E.moveAnchors(item.subpaths[s], set, dx, dy);
      item.shape = null;
    }
    return undefined;
  },
});

defineCommand({
  id: 'path.moveHandle',
  label: 'Move handle',
  run(draft, params, ctx) {
    const p = needParams(params);
    const { item, sp, s } = target(draft, p);
    const a = needInt(p.a, 'a', 0, anchorCount(sp) - 1);
    const which = needChoice(p.which, ['in', 'out'], 'which');
    const to = needPoint(p.to, 'to');
    const linked = p.linked === undefined ? false : needBool(p.linked, 'linked');
    putSubpath(item, s, E.moveHandle(sp, a, which, to, linked));
    // arcs next to the handle may have turned into several cubics: the anchor numbers of this subpath may have moved
    const anchors = { ...ctx.selection.anchors };
    delete anchors[item.id];
    return { selection: { items: [...ctx.selection.items], anchors } };
  },
});

defineCommand({
  id: 'path.moveSegment',
  label: 'Reshape segment',
  run(draft, params) {
    const p = needParams(params);
    const { item, sp, s } = target(draft, p);
    const i = needInt(p.i, 'i', 0, sp.segs.length - 1);
    const to = needPoint(p.to, 'to');
    const seg = sp.segs[i];
    const p0 = i === 0 ? sp.start : sp.segs[i - 1].p;
    if (seg.k === 'A') {
      const b = arcThrough(p0, to, seg.p);
      if (Number.isNaN(b)) throw new CommandError('The arc cannot pass through that point');
      const out = subpathClone(sp);
      out.segs[i] = Math.abs(b) < 1e-12 ? { k: 'L', p: [seg.p[0], seg.p[1]] } : { k: 'A', p: [seg.p[0], seg.p[1]], b };
      putSubpath(item, s, out);
      return undefined;
    }
    const from = needPoint(p.from, 'from');
    if (seg.k === 'L') {
      const n = anchorCount(sp);
      const set = new Set([i, sp.closed ? (i + 1) % n : i + 1]);
      putSubpath(item, s, E.moveAnchors(sp, set, to[0] - from[0], to[1] - from[1]));
      return undefined;
    }
    // a cubic: move the two control points so that the curve, at the parameter where `from` lies, passes through `to`
    const t = Math.min(0.98, Math.max(0.02, segNearest(p0, seg, from).t));
    const here = segPoint(p0, seg, t);
    const v = 1 - t;
    const w1 = 3 * v * v * t;
    const w2 = 3 * v * t * t;
    const k = 1 / (w1 * w1 + w2 * w2);
    const d = [to[0] - here[0], to[1] - here[1]];
    const out = subpathClone(sp);
    const c = out.segs[i];
    c.c1 = [c.c1[0] + d[0] * w1 * k, c.c1[1] + d[1] * w1 * k];
    c.c2 = [c.c2[0] + d[0] * w2 * k, c.c2[1] + d[1] * w2 * k];
    putSubpath(item, s, out);
    return undefined;
  },
});

defineCommand({
  id: 'path.insertAnchor',
  label: 'Add anchor point',
  run(draft, params) {
    const p = needParams(params);
    const { item, sp, s } = target(draft, p);
    const i = needInt(p.i, 'i', 0, sp.segs.length - 1);
    const t = needNumber(p.t, 't');
    if (!(t > 0 && t < 1)) throw new CommandError('t must be between 0 and 1, not 0 or 1 (those are the existing anchors)');
    putSubpath(item, s, E.insertAnchor(sp, i, t));
    return { selection: selectionOf([item.id], { [item.id]: [[s, i + 1]] }) };
  },
});

defineCommand({
  id: 'path.deleteAnchors',
  label: 'Delete points', // the Delete Anchor Point tool and the Pen's minus: the gap is bridged. The Delete key is path.deletePoints
  run(draft, params, ctx) {
    const p = needParams(params);
    const targets = anchorTargets(draft, p);
    for (const { item, bySub } of targets) {
      const next = item.subpaths.map((sp, s) => (bySub.has(s) ? E.deleteAnchors(sp, bySub.get(s)) : subpathClone(sp)));
      const kept = next.filter((sp) => sp !== null);
      item.shape = null;
      if (!kept.length) removeItem(draft, item.id);
      else item.subpaths = kept;
    }
    // the anchors after a deleted one are renumbered, so none of these paths' selected anchors can be trusted any more
    const anchors = { ...ctx.selection.anchors };
    for (const { item } of targets) delete anchors[item.id];
    return { selection: { items: [...ctx.selection.items], anchors } };
  },
});

defineCommand({
  id: 'path.convertAnchor',
  label: 'Convert anchor point',
  run(draft, params) {
    const p = needParams(params);
    const { item, sp, s } = target(draft, p);
    const a = needInt(p.a, 'a', 0, anchorCount(sp) - 1);
    const to = needChoice(p.to, ['corner', 'smooth'], 'to');
    const outH = p.outH === undefined ? undefined : needPoint(p.outH, 'outH');
    const r = E.convertAnchor(sp, a, to, outH);
    if (!r) throw new CommandError('Drag out a handle (give outH) to make an end point smooth');
    putSubpath(item, s, r.sp);
    return { selection: selectionOf([item.id], { [item.id]: [[s, r.a]] }) };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// scissors, join, close, reverse

defineCommand({
  id: 'path.split',
  label: 'Cut path',
  run(draft, params) {
    const p = needParams(params);
    const { f, item, sp, s } = target(draft, p);
    const i = needInt(p.i, 'i', 0, sp.segs.length - 1);
    const t = needNumber(p.t, 't');
    if (!(t >= 0 && t <= 1)) throw new CommandError('t must be between 0 and 1');
    const cut = E.splitSubpath(sp, i, t);
    if (!cut) throw new CommandError('Cut inside the path, not at one of its ends');
    const anchors = {};
    if (cut.parts.length === 1) {
      putSubpath(item, s, cut.parts[0]);
      anchors[item.id] = cut.ends.map(([, a]) => [s, a]);
      return { selection: selectionOf([item.id], anchors) };
    }
    const copy = cloneJson(item);
    copy.id = newId(draft, 'p');
    copy.subpaths = [cut.parts[1]];
    copy.shape = null;
    putSubpath(item, s, cut.parts[0]);
    siblingsOf(f).splice(f.index + 1, 0, copy);
    anchors[item.id] = [[s, cut.ends[0][1]]];
    anchors[copy.id] = [[0, 0]];
    return { selection: selectionOf([item.id, copy.id], anchors) };
  },
});

const JOIN_TOL = 0.001;

defineCommand({
  id: 'path.join',
  label: 'Join',
  enabled: hasIds,
  run(draft, params, ctx) {
    const p = needParams(params);
    const plan = joinPlan(draft, p, ctx);
    const keepId = joinEnds(draft, plan.a, plan.b, false);
    return { selection: joinSelection(draft, plan.base, keepId) };
  },
});

defineCommand({
  id: 'path.average',
  label: 'Average',
  enabled: (doc, sel) => Object.values(sel.anchors || {}).reduce((n, list) => n + list.length, 0) >= 2,
  run(draft, params, ctx) {
    const p = needParams(params);
    const axis = p.axis === undefined ? 'both' : needChoice(p.axis, ['horizontal', 'vertical', 'both'], 'axis');
    const map = pairMap(p, 'anchors', ctx.selection.anchors);
    const targets = anchorTargets(draft, { anchors: map });
    const all = [];
    for (const { item, bySub } of targets) for (const [s, set] of bySub) for (const a of set) all.push({ item, s, a, at: anchorPoint(item.subpaths[s], a) });
    if (all.length < 2) throw new CommandError('Select two or more points to average');
    const mean = [all.reduce((n, q) => n + q.at[0], 0) / all.length, all.reduce((n, q) => n + q.at[1], 0) / all.length];
    // Horizontal puts the points on one horizontal line (the same height), Vertical on one vertical line, Both on one spot
    for (const q of all) {
      const dx = axis === 'horizontal' ? 0 : mean[0] - q.at[0];
      const dy = axis === 'vertical' ? 0 : mean[1] - q.at[1];
      if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) continue;
      q.item.subpaths[q.s] = E.moveAnchors(q.item.subpaths[q.s], [q.a], dx, dy);
      q.item.shape = null;
    }
    return undefined;
  },
});

defineCommand({
  id: 'path.joinAverage',
  label: 'Join and average',
  enabled: hasIds,
  run(draft, params, ctx) {
    const p = needParams(params);
    const plan = joinPlan(draft, p, ctx);
    const keepId = joinEnds(draft, plan.a, plan.b, true);
    return { selection: joinSelection(draft, plan.base, keepId) };
  },
});

// Delete on points and segments: the path breaks where they were, nothing bridges the gap

/** { [pathId]: [[s, n], ...] } from `{ id, <key>: [[s, n], ...] }` or `{ <key>: { [pathId]: [[s, n], ...] } }`; `fallback` when the key is not given. */
function pairMap(p, key, fallback = {}) {
  const v = p[key];
  if (v === undefined) return fallback || {};
  if (Array.isArray(v)) return p.id === undefined ? {} : { [p.id]: v };
  return v && typeof v === 'object' ? v : {};
}

/**
 * Takes anchors and / or segments out of paths and leaves the gaps (E.breakSubpath). The path keeps its id and its place with its first
 * piece; every other piece of a one-subpath path is a new path just above it with the same look (a compound path keeps its pieces as
 * subpaths of itself); a path with nothing left is deleted. The selection afterwards is the paths that are left, with no points.
 */
function breakPaths(draft, ctx, anchorMap, segMap) {
  const ids = [...new Set([...Object.keys(anchorMap), ...Object.keys(segMap)])];
  if (!ids.length) throw new CommandError('Select points or a segment to delete first');
  const made = [];
  for (const id of ids) {
    const f = mustFindPath(draft, id);
    mustBeEditable(draft, id);
    const item = f.item;
    const bySub = (map, what) => {
      const out = new Map();
      for (const pair of map[id] || []) {
        if (!Array.isArray(pair) || pair.length !== 2 || !Number.isInteger(pair[0]) || !Number.isInteger(pair[1])) throw new CommandError(`${what} must be a pair [subpath, number] of whole numbers`);
        const sp = item.subpaths[pair[0]];
        const limit = what === 'A segment' ? (sp ? sp.segs.length : 0) : sp ? anchorCount(sp) : 0;
        if (!sp || pair[1] < 0 || pair[1] >= limit) throw new CommandError(`${nameOf(item)} has no ${what === 'A segment' ? 'segment' : 'anchor'} ${pair[1]} in subpath ${pair[0]}`);
        if (!out.has(pair[0])) out.set(pair[0], new Set());
        out.get(pair[0]).add(pair[1]);
      }
      return out;
    };
    const A = bySub(anchorMap, 'An anchor');
    const S = bySub(segMap, 'A segment');
    const pieces = item.subpaths.map((sp, s) => (A.has(s) || S.has(s) ? E.breakSubpath(sp, A.get(s) || [], S.get(s) || []) : [subpathClone(sp)]));
    if (item.subpaths.length === 1) {
      const list = pieces[0];
      if (!list.length) {
        removeItem(draft, id);
        continue;
      }
      const extras = list.slice(1).map((sp) => {
        const copy = cloneJson(item);
        copy.id = newId(draft, 'p');
        copy.subpaths = [sp];
        copy.shape = null;
        return copy;
      });
      item.subpaths = [list[0]];
      item.shape = null;
      if (extras.length) {
        const at = findItem(draft, id);
        siblingsOf(at).splice(at.index + 1, 0, ...extras);
        for (const c of extras) made.push(c.id);
      }
    } else {
      const flat = pieces.flat();
      if (!flat.length) {
        removeItem(draft, id);
        continue;
      }
      item.subpaths = flat;
      item.shape = null;
    }
  }
  const items = ctx.selection.items.filter((id) => findItem(draft, id));
  for (const id of ids) if (!items.includes(id) && findItem(draft, id)) items.push(id);
  const anchors = {};
  for (const [id, list] of Object.entries(ctx.selection.anchors || {})) if (!ids.includes(id)) anchors[id] = list;
  return { selection: selectionOf([...items, ...made], anchors) };
}

defineCommand({
  id: 'path.deletePoints',
  label: 'Delete points',
  run(draft, params, ctx) {
    const p = needParams(params);
    const anchors = pairMap(p, 'anchors');
    const segments = pairMap(p, 'segments');
    if (!Object.values(anchors).some((l) => l.length) && !Object.values(segments).some((l) => l.length)) throw new CommandError('anchors must be a list of [subpath, anchor] pairs, at least one');
    return breakPaths(draft, ctx, anchors, segments);
  },
});

defineCommand({
  id: 'path.deleteSegments',
  label: 'Delete segment',
  run(draft, params, ctx) {
    const p = needParams(params);
    const segments = pairMap(p, 'segments');
    if (!Object.values(segments).some((l) => l.length)) throw new CommandError('segments must be a list of [subpath, segment] pairs, at least one');
    return breakPaths(draft, ctx, {}, segments);
  },
});

// Join: which two ends, and how they meet

/** The end anchors among selected anchors: [{ id, s, end: 'start' | 'end' }] (open subpaths with a segment only; others are skipped). */
function selectedEnds(draft, anchorMap) {
  const out = [];
  for (const [id, list] of Object.entries(anchorMap || {})) {
    const f = findItem(draft, id);
    if (!f || f.item.type !== 'path' || !Array.isArray(list)) continue;
    for (const pair of list) {
      if (!Array.isArray(pair)) continue;
      const [s, a] = pair;
      const sp = f.item.subpaths[s];
      if (!sp || sp.closed || !sp.segs.length) continue;
      const end = a === 0 ? 'start' : a === sp.segs.length ? 'end' : null;
      if (end && !out.some((q) => q.id === id && q.s === s && q.end === end)) out.push({ id, s, end });
    }
  }
  return out;
}

const endPoint = (draft, q) => {
  const sp = findItem(draft, q.id).item.subpaths[q.s];
  return q.end === 'start' ? sp.start : subpathEnd(sp);
};

/**
 * Which two ends path.join / path.joinAverage work on: { a, b, base } (a, b = { id, s, end }; base = the ids that stay selected).
 *  - `anchors` given (or, with neither `ids` nor `anchors` in the params, two or more end anchors selected): exactly those ends; with
 *    more than two, the nearest pair on different subpaths. Two ends of one subpath close it.
 *  - else the open subpaths of the paths (`ids`, else the selection): the nearest two ends of two different subpaths; one open subpath
 *    closes.
 */
function joinPlan(draft, p, ctx) {
  const explicit = p.anchors !== undefined;
  const ends = explicit ? selectedEnds(draft, pairMap(p, 'anchors')) : p.ids === undefined ? selectedEnds(draft, ctx.selection.anchors) : [];
  if (ends.length >= 2) {
    for (const q of ends) mustBeEditable(draft, q.id);
    const base = [...ctx.selection.items];
    if (ends.length === 2) return { a: ends[0], b: ends[1], base };
    let best = null;
    for (let x = 0; x < ends.length; x++) {
      for (let y = x + 1; y < ends.length; y++) {
        if (ends[x].id === ends[y].id && ends[x].s === ends[y].s) continue;
        const d = dist(endPoint(draft, ends[x]), endPoint(draft, ends[y]));
        if (!best || d < best.d) best = { d, a: ends[x], b: ends[y] };
      }
    }
    if (!best) throw new CommandError('Select the end points of two open paths to join');
    return { a: best.a, b: best.b, base };
  }
  if (explicit) throw new CommandError('Select the end points of two open paths to join');
  const ids = resolveIds(draft, p, ctx);
  const open = []; // every open subpath with at least one segment
  for (const id of ids) {
    for (const path of pathsUnder(findItem(draft, id).item)) {
      path.subpaths.forEach((sp, s) => {
        if (!sp.closed && sp.segs.length) open.push({ id: path.id, s });
      });
    }
  }
  if (!open.length) throw new CommandError('There is no open path to join');
  if (open.length === 1) return { a: { ...open[0], end: 'end' }, b: { ...open[0], end: 'start' }, base: ids };
  // the two nearest ends of two different open subpaths
  let best = null;
  for (let x = 0; x < open.length; x++) {
    for (let y = x + 1; y < open.length; y++) {
      for (const ea of ['start', 'end']) {
        for (const eb of ['start', 'end']) {
          const d = dist(endPoint(draft, { ...open[x], end: ea }), endPoint(draft, { ...open[y], end: eb }));
          if (!best || d < best.d) best = { d, a: { ...open[x], end: ea }, b: { ...open[y], end: eb } };
        }
      }
    }
  }
  return { a: best.a, b: best.b, base: ids };
}

/**
 * Joins end `a` to end `b` ({ id, s, end }) and returns the id of the path that holds the result. The ends of one subpath close it. With
 * `average` both ends first move to the middle between them, so they meet in one corner point. The topmost of two paths keeps the result
 * and its look; the other loses that subpath (and is deleted when nothing is left of it).
 */
function joinEnds(draft, a, b, average) {
  const fa = findItem(draft, a.id);
  const fb = findItem(draft, b.id);
  let A = fa.item.subpaths[a.s];
  let B = fb.item.subpaths[b.s];
  const same = a.id === b.id && a.s === b.s;
  if (average) {
    const pa = a.end === 'start' ? A.start : subpathEnd(A);
    const pb = b.end === 'start' ? (same ? A : B).start : subpathEnd(same ? A : B);
    const mid = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
    const nudge = (sp, end, from) => E.moveAnchors(sp, [end === 'start' ? 0 : sp.segs.length], mid[0] - from[0], mid[1] - from[1]);
    A = nudge(A, a.end, pa);
    if (same) A = nudge(A, b.end, pb);
    else B = nudge(B, b.end, pb);
  }
  if (same) {
    const closed = E.closeOpen(A, { tol: JOIN_TOL });
    if (!closed) throw new CommandError('That path is too short to close');
    putSubpath(fa.item, a.s, closed);
    return a.id;
  }
  // arrange so that the end of `lead` meets the start of `follow`
  let lead;
  let follow;
  if (a.end === 'end' && b.end === 'start') [lead, follow] = [A, B];
  else if (a.end === 'end' && b.end === 'end') [lead, follow] = [A, reverseSubpath(B)];
  else if (a.end === 'start' && b.end === 'start') [lead, follow] = [reverseSubpath(A), B];
  else [lead, follow] = [B, A];
  const joined = E.joinOpen(lead, follow, JOIN_TOL);
  const order = paintIndex(draft);
  const keep = order.get(a.id) >= order.get(b.id) ? a : b;
  const other = keep === a ? b : a;
  const keepItem = findItem(draft, keep.id).item;
  const otherItem = findItem(draft, other.id).item;
  keepItem.subpaths[keep.s] = joined;
  keepItem.shape = null;
  if (otherItem === keepItem || other.id === keep.id) {
    keepItem.subpaths.splice(other.s, 1);
  } else {
    otherItem.subpaths.splice(other.s, 1);
    otherItem.shape = null;
    if (!otherItem.subpaths.length) removeItem(draft, other.id);
  }
  return keep.id;
}

/** What stays selected after a join: the paths that were, with the one that holds the result, and no points. */
function joinSelection(draft, base, keepId) {
  const items = base.filter((id) => findItem(draft, id));
  const keep = findItem(draft, keepId);
  if (keep && !items.includes(keepId) && !keep.chain.some((g) => items.includes(g.id))) items.push(keepId);
  return selectionOf(items);
}

defineCommand({
  id: 'path.close',
  label: 'Close path',
  enabled: hasIds,
  run(draft, params, ctx) {
    const p = needParams(params);
    const ids = resolveIds(draft, p, ctx);
    let n = 0;
    for (const id of ids) {
      for (const path of pathsUnder(findItem(draft, id).item)) {
        path.subpaths.forEach((sp, s) => {
          if (sp.closed || !sp.segs.length) return;
          path.subpaths[s] = closeSubpath(sp);
          path.shape = null;
          n++;
        });
      }
    }
    if (!n) throw new CommandError('There is no open path to close');
    return undefined;
  },
});

defineCommand({
  id: 'path.reverse',
  label: 'Reverse direction',
  enabled: hasIds,
  run(draft, params, ctx) {
    const p = needParams(params);
    const ids = resolveIds(draft, p, ctx);
    const anchors = { ...ctx.selection.anchors };
    let n = 0;
    for (const id of ids) {
      for (const path of pathsUnder(findItem(draft, id).item)) {
        const before = path.subpaths.map((sp) => ({ closed: sp.closed, count: anchorCount(sp) }));
        path.subpaths = path.subpaths.map((sp) => reverseSubpath(sp));
        path.shape = null;
        n++;
        if (anchors[path.id]) {
          anchors[path.id] = anchors[path.id].map(([s, a]) => [s, before[s].closed ? (before[s].count - a) % before[s].count : before[s].count - 1 - a]);
        }
      }
    }
    if (!n) throw new CommandError('There is no path to reverse');
    return { selection: { items: [...ctx.selection.items], anchors } };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// compound paths

defineCommand({
  id: 'path.makeCompound',
  label: 'Make compound path',
  enabled: (doc, sel, params) => (params && Array.isArray(params.ids) ? params.ids : sel.items).length >= 2,
  run(draft, params, ctx) {
    const p = needParams(params);
    const ids = inPaintOrder(draft, resolveIds(draft, p, ctx));
    if (ids.length < 2) throw new CommandError('Pick at least two paths to combine');
    for (const id of ids) {
      const item = findItem(draft, id).item;
      if (item.type !== 'path') throw new CommandError(`${nameOf(item)} is a group: ungroup it first`);
    }
    const back = findItem(draft, ids[0]).item; // the compound looks like the backmost path (the usual rule)
    const topId = ids[ids.length - 1]; // and sits where the topmost one was
    const compound = cloneJson(back);
    compound.id = newId(draft, 'p');
    compound.subpaths = [];
    compound.shape = null;
    compound.fillRule = 'evenodd';
    for (const id of ids) for (const sp of findItem(draft, id).item.subpaths) compound.subpaths.push(subpathClone(sp));
    const ft = findItem(draft, topId);
    siblingsOf(ft)[ft.index] = compound;
    for (const id of ids) if (id !== topId) removeItem(draft, id);
    return { selection: selectionOf([compound.id]) };
  },
});

defineCommand({
  id: 'path.releaseCompound',
  label: 'Release compound path',
  enabled: hasIds,
  run(draft, params, ctx) {
    const p = needParams(params);
    const ids = resolveIds(draft, p, ctx);
    const selected = [];
    let n = 0;
    for (const id of ids) {
      const top = findItem(draft, id).item;
      const pieceIds = [];
      for (const path of pathsUnder(top)) {
        if (path.subpaths.length < 2) continue;
        const f = findItem(draft, path.id);
        const pieces = path.subpaths.map((sp, k) => {
          const piece = cloneJson(path);
          piece.id = k === 0 ? path.id : newId(draft, 'p');
          piece.subpaths = [subpathClone(sp)];
          piece.fillRule = 'nonzero';
          piece.shape = null;
          return piece;
        });
        siblingsOf(f).splice(f.index, 1, ...pieces);
        for (const piece of pieces) pieceIds.push(piece.id);
        n++;
      }
      // a path stands for its pieces in the selection; a group stays selected as the one thing it is
      if (top.type === 'path' && pieceIds.length) selected.push(...pieceIds);
      else selected.push(id);
    }
    if (!n) throw new CommandError('There is no compound path to release');
    return { selection: selectionOf(selected) };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// the Pencil

defineCommand({
  id: 'path.fromPoints',
  label: 'Draw path',
  run(draft, params, ctx) {
    const p = needParams(params);
    if (!Array.isArray(p.points) || p.points.length < 2) throw new CommandError('points must be a list of at least two points');
    const points = p.points.map((q, i) => needPoint(q, `Point ${i + 1}`));
    const closed = p.closed === undefined ? false : needBool(p.closed, 'closed');
    const tol = needNumber(p.tol, 'tol');
    if (!(tol > 0)) throw new CommandError('tol (the fit tolerance, in inches) must be above zero');
    if (p.style !== undefined) {
      const problem = stylePatchProblem(p.style);
      if (problem) throw new CommandError(problem);
    }
    const layer = drawingLayer(draft, p, ctx);
    const segs = fitPoints(points, tol, { closed });
    if (!segs.length) throw new CommandError('Those points are all in one place: there is no line to draw');
    const item = makePath([{ closed, start: points[0], segs }], p.style);
    item.id = newId(draft, 'p');
    layer.items.push(item);
    return { selection: selectionOf([item.id]) };
  },
});
