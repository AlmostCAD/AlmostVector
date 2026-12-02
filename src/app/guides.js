/**
 * Guides and the ruler origin, the program's side (the document data and its commands are src/core/commands/guides.js).
 *
 * Guides: drag from the top ruler for a horizontal guide, from the left ruler for a vertical one (Shift: onto the ruler's ticks; a label
 * beside the pointer reads the position while the guide is dragged). With the Selection or Direct Selection tool a click on a guide
 * selects it (it turns the accent colour), a drag moves it, Delete removes it, and dropping it back on its ruler removes it. Hide Guides
 * and Lock Guides are view switches (View > Guides), kept with the program's settings; a locked guide cannot be picked or moved. Every
 * change of the guides themselves is a command ("Add guide", "Move guide", "Delete guide", "Clear guides", "Make guides"): one undo step.
 * Guides are drawn in the theme's green (selected: the accent colour) and snap with Snap to Point (snap.js `guideLines`).
 *
 * Ruler origin: drag from the square where the rulers meet and let go on the drawing to make that point 0, 0 on both rulers, in the X and
 * Y fields and in the status bar; double-click the square to put it back at the artboard corner. The origin is part of the document
 * (`doc.origin`, command `doc.setOrigin`). It works through `app.activeArtboard()`: installOrigin() makes that return an artboard
 * counted from the origin (with `ox`, `oy` = the origin itself, which the grid follows), and `app.baseArtboard()` is the artboard as it is.
 */
import { hitTest } from '../core/doc/select.js';
import { toDisplay, fromDisplay } from '../core/units.js';
import { isTypingTarget } from './keys.js';
import { dialogOpen } from './dom.js';
import { rulerTicks } from './rulers.js';
import { fmtLen } from './format.js';
import { createSnapper, drawTag, overlayColors } from './snap.js';

/** How near (screen pixels) the pointer must be to a guide to pick it. */
export const GUIDE_PX = 4;
/** The tools that pick and move guides (the others click through them: the Pen puts its point on a guide, it does not grab it). */
export const GUIDE_TOOLS = Object.freeze(['select', 'direct', 'group-select', 'groupselect']);
const MEMO_KEY = 'guides';

// ───────────────────────────── view state: shown, locked, selected ─────────────────────────────

/** { visible, locked, selected (a guide id or null), drag (a gesture in progress or null) }, made on first use, one per app. */
export function guideState(app) {
  if (!app.guidesUi) {
    const m = app.recall ? app.recall(MEMO_KEY, { visible: true, locked: false }) : { visible: true, locked: false };
    app.guidesUi = { visible: m.visible !== false, locked: m.locked === true, selected: null, drag: null };
  }
  return app.guidesUi;
}

const remember = (app) => {
  const u = guideState(app);
  app.remember?.(MEMO_KEY, { visible: u.visible, locked: u.locked });
};

export const guidesVisible = (app) => guideState(app).visible;
export const guidesLocked = (app) => guideState(app).locked;
export const guideList = (doc) => (Array.isArray(doc.guides) ? doc.guides : []);
export const hasGuides = (app) => guideList(app.doc).length > 0;

export function setGuidesVisible(app, on) {
  const u = guideState(app);
  u.visible = !!on;
  if (!u.visible) u.selected = null;
  remember(app);
  app.emit('ui');
}

export function setGuidesLocked(app, on) {
  const u = guideState(app);
  u.locked = !!on;
  if (u.locked) u.selected = null;
  remember(app);
  app.emit('ui');
}

/** Selecting a guide leaves the objects alone and clears nothing else; selecting an object lets go of the guide. */
export function selectGuide(app, id) {
  const u = guideState(app);
  if (u.selected === id) return;
  u.selected = id;
  app.emit('ui');
}

// ───────────────────────────── the ruler origin ─────────────────────────────

/** The point the rulers count from: `doc.origin`, else the artboard's bottom-left corner. */
export const originPoint = (doc, ab) => (Array.isArray(doc.origin) ? [doc.origin[0], doc.origin[1]] : [ab.x, ab.y]);

/**
 * The artboard as the numbers read it: the same size, placed so that toDisplay / fromDisplay (core/units.js) count from the origin in
 * either coordinate style (Y up: its corner IS the origin; Y down: its top-left is the origin, so y is the origin's less the height).
 * With no origin set it is `ab` itself. `ox`, `oy` = the origin (the grid follows it).
 */
export function displayArtboard(ab, doc, prefs) {
  if (!Array.isArray(doc.origin)) return ab;
  const [ox, oy] = doc.origin;
  return { ...ab, x: ox, y: prefs?.coords === 'down' ? oy - ab.h : oy, ox, oy };
}

/**
 * Makes `app.activeArtboard()` (what the rulers, the X / Y fields, the status bar and the grid count from) follow the document's ruler
 * origin, and adds `app.baseArtboard()` = the artboard itself, for what is placed on the sheet (paste in place, Place, Document Setup).
 */
export function installOrigin(app) {
  if (app.activeArtboard.origin) return; // installed already
  let memo = null; // the answer for the last (artboard, origin, style): the status bar asks on every pointer move
  app.baseArtboard = () => app.doc.artboards[0];
  app.activeArtboard = () => {
    const ab = app.doc.artboards[0];
    const doc = app.doc;
    if (!Array.isArray(doc.origin)) return ab;
    const style = app.prefs.coords === 'down' ? 'down' : 'cad';
    if (!memo || memo.ab !== ab || memo.origin !== doc.origin || memo.style !== style) memo = { ab, origin: doc.origin, style, out: displayArtboard(ab, doc, app.prefs) };
    return memo.out;
  };
  app.activeArtboard.origin = true;
}

// ───────────────────────────── where a guide reads on the ruler ─────────────────────────────

/** A guide's position as the ruler reads it (inches from the origin, in the coordinate style of the preferences). */
export function guideReading(app, axis, at) {
  const ab = app.activeArtboard();
  return axis === 'h' ? toDisplay([0, at], ab, app.prefs)[1] : toDisplay([at, 0], ab, app.prefs)[0];
}

/** The document position of a ruler reading (the inverse of guideReading). */
export function guideAtReading(app, axis, reading) {
  const ab = app.activeArtboard();
  return axis === 'h' ? fromDisplay([0, reading], ab, app.prefs)[1] : fromDisplay([reading, 0], ab, app.prefs)[0];
}

/** The ruler's tick nearest to a reading (inches), at the zoom the ruler is drawn for; the reading itself when the ruler has no tick near. */
export function nearestTick(reading, { units = 'frac', pxPerIn }) {
  const pad = 40 / pxPerIn; // a tick within 40 pixels is looked for
  let best = reading;
  let bd = Infinity;
  for (const t of rulerTicks({ units, pxPerIn, lo: reading - pad, hi: reading + pad })) {
    const d = Math.abs(t.pos - reading);
    if (d < bd) {
      bd = d;
      best = t.pos;
    }
  }
  return bd === Infinity ? reading : Math.round(best * 1e9) / 1e9;
}

/** The guide whose line is within GUIDE_PX of screen point `sp` (the nearest), or null. Hidden guides are not there; `includeLocked` false leaves them out too. */
export function pickGuide(app, sp, { includeLocked = false } = {}) {
  const u = guideState(app);
  if (!u.visible || (u.locked && !includeLocked)) return null;
  let best = null;
  let bd = GUIDE_PX + 1e-9;
  for (const g of guideList(app.doc)) {
    const at = g.axis === 'h' ? app.view.toScreen([0, g.at])[1] : app.view.toScreen([g.at, 0])[0];
    const d = Math.abs(at - (g.axis === 'h' ? sp[1] : sp[0]));
    if (d <= bd) {
      bd = d;
      best = g;
    }
  }
  return best;
}

// ───────────────────────────── drawing ─────────────────────────────

/** Draws the guides across the drawing (CSS pixels), the one being dragged where it is dragged to, and the origin's cross-hair while it is dragged. */
export function drawGuides(ctx, app, view, colors) {
  const u = guideState(app);
  const drag = u.drag;
  const w = view.w;
  const hgt = view.h;
  const line = (axis, at, color) => {
    ctx.strokeStyle = color;
    ctx.beginPath();
    if (axis === 'h') {
      const y = Math.round(view.toScreen([0, at])[1]) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    } else {
      const x = Math.round(view.toScreen([at, 0])[0]) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, hgt);
    }
    ctx.stroke();
  };
  ctx.save();
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
  if (u.visible) {
    for (const g of guideList(app.doc)) {
      if (drag?.kind === 'move' && drag.id === g.id) continue; // drawn where it is dragged to
      line(g.axis, g.at, g.id === u.selected ? colors.accent : colors.green);
    }
  }
  if (drag && (drag.kind === 'new' || drag.kind === 'move') && drag.at != null && !drag.onRuler) {
    line(drag.axis, drag.at, colors.green);
    const text = fmtLen(guideReading(app, drag.axis, drag.at), app.prefs);
    drawTag(ctx, text, drag.sp[0], drag.sp[1], { ...overlayColors(ctx), guide: colors.green });
  }
  if (drag?.kind === 'origin' && drag.pt && !drag.onRuler) {
    line('v', drag.pt[0], colors.accent);
    line('h', drag.pt[1], colors.accent);
  }
  ctx.restore();
}

// ───────────────────────────── the mouse and the keys ─────────────────────────────

/**
 * Wires the rulers, the square where they meet and the drawing to the guides. Listeners on the drawing are added BEFORE the stage's own
 * (call this first), so a press on a guide never reaches the tool. `requestRender()` redraws the stage. Returns { cursor(), destroy() }.
 */
export function createGuideControls(app, { canvas, rulerH, rulerV, corner, screenPoint, requestRender }) {
  const u = guideState(app);
  installOrigin(app);
  const view = app.view;
  const offs = [];
  const on = (el, type, fn, opts) => {
    el.addEventListener(type, fn, opts);
    offs.push(() => el.removeEventListener(type, fn, opts));
  };
  let hover = null; // the guide under the pointer that a press would pick up

  const readingOf = (sp, axis) => {
    const pt = view.toDoc(sp);
    return axis === 'h' ? pt[1] : pt[0];
  };
  const onRuler = (sp, axis) => (axis === 'h' ? sp[1] < 0 : sp[0] < 0);

  /** Updates a guide drag to the pointer in `e`. */
  function follow(e) {
    const d = u.drag;
    const sp = screenPoint(e);
    d.sp = sp;
    if (d.kind === 'origin') {
      d.onRuler = sp[0] < 0 || sp[1] < 0;
      let pt = view.toDoc(sp);
      d.snap ||= createSnapper(app, {});
      if (!d.onRuler) pt = d.snap.point(pt, e);
      d.pt = pt;
    } else {
      d.onRuler = onRuler(sp, d.axis);
      let at = readingOf(sp, d.axis) + (d.offset || 0); // a guide picked up keeps the distance between the pointer and its line
      if (e.shiftKey) {
        const reading = nearestTick(guideReading(app, d.axis, at), { units: app.prefs.units, pxPerIn: view.s });
        at = guideAtReading(app, d.axis, reading);
      }
      d.at = Math.round(at * 1e9) / 1e9;
      if (d.kind === 'move' && Math.hypot(sp[0] - d.start[0], sp[1] - d.start[1]) > 3) d.moved = true;
    }
    app.setPointer({ doc: view.toDoc(sp), screen: sp });
    requestRender();
  }

  function finish(e, cancel = false) {
    const d = u.drag;
    if (!d) return;
    u.drag = null;
    try { d.el.releasePointerCapture(d.pid); } catch { /* released */ }
    if (d.el !== canvas) d.el.style.cursor = '';
    if (!cancel) apply(d, e);
    requestRender();
    app.emit('ui');
  }
  /** The drag ends: run the command it asks for. */
  function apply(d, e) {
    const sp = screenPoint(e);
    d.sp = sp;
    if (d.kind === 'origin') {
      if (sp[0] >= 0 && sp[1] >= 0 && d.pt) app.run('doc.setOrigin', { origin: d.pt }, { quiet: true });
      return;
    }
    if (d.kind === 'new') {
      if (!onRuler(sp, d.axis) && d.at != null) app.run('guide.add', { axis: d.axis, at: d.at }, { quiet: true });
      return;
    }
    // a guide that was picked up
    if (onRuler(sp, d.axis)) {
      if (d.moved) {
        app.run('guide.delete', { id: d.id }, { quiet: true });
        u.selected = null;
      }
      return;
    }
    if (d.moved && d.at != null && Math.abs(d.at - d.startAt) > 1e-9) app.run('guide.move', { id: d.id, at: d.at }, { quiet: true });
    selectGuide(app, d.id);
  }

  function begin(e, drag) {
    e.preventDefault();
    u.drag = { pid: e.pointerId, el: e.currentTarget, ...drag };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ }
    // a captured pointer shows the cursor of the element that holds it (a ruler), not of the drawing it is over; the drawing's own is the stage's
    if (e.currentTarget !== canvas) e.currentTarget.style.cursor = drag.kind === 'origin' ? 'crosshair' : drag.axis === 'h' ? 'ns-resize' : 'ew-resize';
    if (drag.kind === 'move') requestRender(); // the guide stays where it is until the pointer has moved
    else follow(e);
  }

  // dragging a new guide out of a ruler
  for (const [el, axis] of [[rulerH, 'h'], [rulerV, 'v']]) {
    on(el, 'pointerdown', (e) => {
      if (e.button !== 0) return;
      if (!u.visible) setGuidesVisible(app, true); // a guide that is made is a guide that is seen
      begin(e, { kind: 'new', axis, id: null, at: null });
    });
    on(el, 'pointermove', (e) => { if (u.drag?.el === el && e.pointerId === u.drag.pid) follow(e); });
    on(el, 'pointerup', (e) => { if (u.drag?.el === el && e.pointerId === u.drag.pid && e.button === 0) finish(e); });
    on(el, 'pointercancel', (e) => { if (u.drag?.el === el) finish(e, true); });
  }

  // the square where the rulers meet: drag = the new zero point, double-click = back to the artboard corner
  on(corner, 'pointerdown', (e) => {
    if (e.button !== 0) return;
    begin(e, { kind: 'origin', pt: null });
  });
  on(corner, 'pointermove', (e) => { if (u.drag?.el === corner && e.pointerId === u.drag.pid) follow(e); });
  on(corner, 'pointerup', (e) => { if (u.drag?.el === corner && e.pointerId === u.drag.pid && e.button === 0) finish(e); });
  on(corner, 'pointercancel', (e) => { if (u.drag?.el === corner) finish(e, true); });
  on(corner, 'dblclick', () => { app.run('doc.setOrigin', { origin: null }, { quiet: true }); });

  // picking up a guide that is on the drawing
  const guideTool = () => GUIDE_TOOLS.includes(app.tool?.id);
  const objectUnder = (sp) => {
    const tol = view.toDocLen(4);
    return hitTest(app.doc, view.toDoc(sp), tol, { mode: 'object', outline: app.outline });
  };
  on(canvas, 'pointerdown', (e) => {
    if (e.button !== 0 || app.spaceDown || !guideTool()) return;
    const sp = screenPoint(e);
    const g = pickGuide(app, sp);
    if (g && !objectUnder(sp)) {
      e.stopImmediatePropagation();
      app.deselect(); // the guide is the one thing selected: Delete takes it, not the part behind
      u.selected = g.id;
      begin(e, { kind: 'move', axis: g.axis, id: g.id, at: g.at, startAt: g.at, start: sp, moved: false, offset: g.at - readingOf(sp, g.axis), sp });
      return;
    }
    if (u.selected) selectGuide(app, null); // a press anywhere else lets go of it
  });
  on(canvas, 'pointermove', (e) => {
    const d = u.drag;
    if (d && d.el === canvas && e.pointerId === d.pid) {
      e.stopImmediatePropagation();
      follow(e);
      return;
    }
    if (!d && guideTool() && !e.buttons) {
      const g = pickGuide(app, screenPoint(e));
      const next = g && !objectUnder(screenPoint(e)) ? g : null;
      if (next?.id !== hover?.id) {
        hover = next;
        app.requestRender?.(); // (the stage asks cursor() when it sets the cursor)
      }
    }
  });
  const upOrCancel = (cancel) => (e) => {
    const d = u.drag;
    if (!d || d.el !== canvas || e.pointerId !== d.pid) return;
    e.stopImmediatePropagation();
    finish(e, cancel);
  };
  on(canvas, 'pointerup', upOrCancel(false));
  on(canvas, 'pointercancel', upOrCancel(true));

  // Delete takes the selected guide; Escape drops a drag. Before the program's own keys (capture), so the part behind is left alone.
  on(document, 'keydown', (e) => {
    if (!app.guidesUi || dialogOpen() || isTypingTarget(e.target)) return;
    if (e.key === 'Escape' && u.drag) {
      e.preventDefault();
      e.stopPropagation();
      finish(e, true);
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && u.selected && !u.drag && !e.ctrlKey && !e.metaKey && !e.altKey && !u.locked) {
      const id = u.selected;
      e.preventDefault();
      e.stopPropagation();
      u.selected = null;
      app.run('guide.delete', { id }, { quiet: true });
      app.emit('ui');
    }
  }, true);

  // keeping the view state tidy
  offs.push(app.on('selection', () => { if (u.selected && app.selection.items.length) selectGuide(app, null); }));
  offs.push(app.on('change', () => {
    if (u.selected && !guideList(app.doc).some((g) => g.id === u.selected)) u.selected = null;
  }));
  offs.push(app.on('session', () => { u.selected = null; u.drag = null; }));

  return {
    /** The CSS cursor the guides ask for now (over a guide, or while one is dragged), or '' for the tool's own. */
    cursor() {
      const d = u.drag;
      if (d && (d.kind === 'new' || d.kind === 'move')) return d.axis === 'h' ? 'ns-resize' : 'ew-resize';
      if (d?.kind === 'origin') return 'crosshair';
      return hover ? (hover.axis === 'h' ? 'ns-resize' : 'ew-resize') : '';
    },
    destroy() {
      offs.forEach((o) => o());
    },
  };
}
