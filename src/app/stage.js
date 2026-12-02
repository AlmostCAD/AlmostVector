/**
 * The stage: the drawing area of the window. It owns the canvas (and the two rulers), turns mouse, pen and wheel events into
 * navigation (the mouse wheel zooms toward the pointer or scrolls, a touchpad swipe pans and a pinch zooms: view.js tells them apart;
 * Shift+wheel and Alt+wheel scroll; middle button pans, double middle click fits, Space held pans) or into calls on the active tool, and redraws on requestAnimationFrame only when something changed.
 *
 * Layout (inside the `.jdv-canvas` element the workspace gives it):
 *     corner | top ruler
 *     left ruler | .jdv-stage  (the canvas, the tool options bar)
 *
 * Drawing order: pasteboard, artboard(s) with their shadow and name, grid, the document (render.js), the guides (guides.js), hover outline, selection
 * outlines with anchors, the active tool's overlay, rulers.
 */
import { h } from './dom.js';
import { renderDoc, strokeOutline, addOutline, anchorPoints } from './render.js';
import { drawRuler, RULER_SIZE } from './rulers.js';
import { findById, boundsOf } from './docindex.js';
import { MIN_GRID_PX } from './snap.js';
import { createWheelTracker, wheelAction } from './view.js';
import { drawGuides, createGuideControls } from './guides.js';
import { openContextMenu, openRulerMenu } from './contextmenu.js';

const FIT_MARGIN = 48;
/** The little squares at the anchors of a selection: this many at most (a selection of thousands is shown by its outlines; every square is two drawing calls). */
const MAX_ANCHOR_SQUARES = 500;

export function createStage(app, host) {
  const view = app.view;
  const canvas = h('canvas.jdv-view', { tabindex: -1, 'aria-label': 'Drawing' });
  const rulerH = h('canvas.jdv-ruler.h', { 'aria-hidden': 'true' });
  const rulerV = h('canvas.jdv-ruler.v', { 'aria-hidden': 'true' });
  const corner = h('div.jdv-ruler-corner', { title: 'Drag onto the drawing to set 0, 0 for the rulers and fields (double-click to put it back). Exports still count from the artboard corner' });
  const opts = h('div.jdv-toolopts', { hidden: true });
  const stage = h('div.jdv-stage', canvas, opts);
  host.append(corner, rulerH, rulerV, stage);
  const ctx = canvas.getContext('2d');
  const ctxH = rulerH.getContext('2d');
  const ctxV = rulerV.getContext('2d');

  let dirty = true;
  let rulersDirty = false;
  let frame = 0;
  let colors = null;
  let pan = null; // { x, y, id } while the view is being dragged
  let lastMiddle = null;
  let fitted = false;
  let destroyed = false;
  let guideCtl = null; // the rulers' guides and the ruler origin (guides.js)
  const wheelTracker = createWheelTracker();
  let held = null; // pointer id of a tool's mouse-button gesture in progress (a drag): Undo and Redo wait until it ends
  let wheelStart = null; // { zoom, ox, oy } from before the wheel gesture in progress
  let altWheeled = false; // Alt+wheel was used since Alt went down: its release must not open the menu bar

  // ───────────────────────────── colours (from the theme variables; re-read when the theme changes) ─────────────────────────────

  function readColors() {
    const cs = getComputedStyle(host);
    const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
    colors = {
      pasteboard: v('--canvas-bot', '#05070b'),
      sheet: '#ffffff',
      accent: v('--accent', '#2f8fd8'),
      text: v('--text-dim', '#95a5b9'),
      faint: v('--text-faint', '#617288'),
      bar: v('--bar-bg', '#090c12'),
      border: v('--border', '#1b2330'),
      orange: v('--orange', '#f08a24'),
      green: v('--green', '#3aa655'),
    };
  }
  const themeColors = () => colors || (readColors(), colors);

  // ───────────────────────────── redraw ─────────────────────────────

  function requestRender() {
    dirty = true;
    if (!frame && !destroyed) frame = requestAnimationFrame(draw);
  }

  /** Only the markers that follow the pointer along the rulers moved: the drawing itself is not drawn again for that. */
  function requestRulers() {
    rulersDirty = true;
    if (!frame && !destroyed) frame = requestAnimationFrame(draw);
  }

  function sizeCanvas(c, w, hgt, dpr) {
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(hgt * dpr));
    if (c.width !== pw) c.width = pw;
    if (c.height !== ph) c.height = ph;
  }

  function draw() {
    frame = 0;
    if (destroyed) return;
    if (!dirty) {
      if (rulersDirty) {
        rulersDirty = false;
        drawRulers(themeColors(), window.devicePixelRatio || 1);
      }
      return;
    }
    dirty = false;
    rulersDirty = false;
    const dpr = window.devicePixelRatio || 1;
    const w = view.w;
    const hgt = view.h;
    if (w < 2 || hgt < 2) return;
    sizeCanvas(canvas, w, hgt, dpr);
    const c = themeColors();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = c.pasteboard;
    ctx.fillRect(0, 0, w, hgt);
    drawArtboards(c);
    if (app.prefs.showGrid) drawGrid(c);
    const prev = app.preview;
    renderDoc(ctx, app.doc, { transform: view.matrix(dpr), outline: app.outline, pxPerIn: view.s * dpr, replace: prev?.replace, extra: prev?.extra, hide: prev?.hide, clip: view.visibleBounds() });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawGuides(ctx, app, view, c);
    drawHover(c, dpr);
    drawSelection(c, dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    app.tool?.drawOverlay?.(ctx, view);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawRulers(c, dpr);
  }

  function drawArtboards(c) {
    ctx.font = '11px "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'alphabetic';
    for (const ab of app.doc.artboards) {
      const [x0, y0] = view.toScreen([ab.x, ab.y + ab.h]);
      const [x1, y1] = view.toScreen([ab.x + ab.w, ab.y]);
      if (x1 < 0 || y1 < 0 || x0 > view.w || y0 > view.h) continue;
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 3;
      ctx.fillStyle = c.sheet;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.restore();
      ctx.fillStyle = c.text;
      ctx.fillText(ab.name, Math.max(x0, 0) + 1, y0 - 6);
    }
  }

  function drawGrid(c) {
    const ab = app.activeArtboard();
    const gx = ab.ox ?? ab.x; // the grid counts from the ruler origin (guides.js)
    const gy = ab.oy ?? ab.y;
    const size = app.prefs.gridSize;
    const div = Math.max(1, Math.round(app.prefs.gridDivisions));
    if (!(size > 0)) return;
    const [vx0, vy0, vx1, vy1] = view.visibleBounds();
    const lines = (step, alpha) => {
      const px = step * view.s;
      if (px < MIN_GRID_PX) return; // finer than this the lines would be a gray wash (and the snap grid is off too: snap.js)
      const i0 = Math.ceil((vx0 - gx) / step);
      const i1 = Math.floor((vx1 - gx) / step);
      const j0 = Math.ceil((vy0 - gy) / step);
      const j1 = Math.floor((vy1 - gy) / step);
      if (i1 - i0 > 1500 || j1 - j0 > 1500) return;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) {
        const x = Math.round(view.toScreen([gx + i * step, 0])[0]) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, view.h);
      }
      for (let j = j0; j <= j1; j++) {
        const y = Math.round(view.toScreen([0, gy + j * step])[1]) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(view.w, y);
      }
      ctx.stroke();
    };
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = c.accent;
    if (div > 1) lines(size / div, 0.12);
    lines(size, 0.3);
    ctx.restore();
  }

  function layerColor(id) {
    return findById(app.doc, id)?.layer?.color || '#2f8fd8';
  }

  function drawHover(c, dpr) {
    const id = app.hoverId;
    if (!id || app.selection.items.includes(id) || app.preview) return;
    const f = findById(app.doc, id);
    if (!f || f.item.hidden) return;
    ctx.save();
    ctx.setTransform(...view.matrix(dpr));
    ctx.strokeStyle = f.layer.color;
    ctx.lineWidth = 1.5 / view.s;
    ctx.setLineDash([]);
    strokeOutline(ctx, f.item);
    ctx.restore();
  }

  function drawSelection(c, dpr) {
    const ids = app.selection.items;
    if (!ids.length) return;
    const shown = [];
    for (const id of ids) {
      const f = findById(app.doc, id);
      if (!f) continue;
      const item = app.preview?.replace?.get(id) || f.item;
      shown.push({ item, color: f.layer.color, id });
    }
    const clip = view.visibleBounds(); // a big selection costs what is in sight: the rest is not drawn
    const reach = 4 / view.s; // the lines and the little squares reach a few pixels past the path
    ctx.save();
    ctx.setTransform(...view.matrix(dpr));
    ctx.lineWidth = 1 / view.s;
    ctx.setLineDash([]);
    const byColor = new Map(); // one stroke per layer colour, not one per selected path
    for (const s of shown) {
      let p = byColor.get(s.color);
      if (!p) byColor.set(s.color, (p = new Path2D()));
      addOutline(p, s.item, clip, reach);
    }
    for (const [color, p] of byColor) {
      ctx.strokeStyle = color;
      ctx.stroke(p);
    }
    ctx.restore();
    // anchors: small hollow squares in the layer colour
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 1;
    ctx.fillStyle = '#ffffff';
    let drawn = 0;
    for (const s of shown) {
      if (drawn >= MAX_ANCHOR_SQUARES) break; // a huge selection: the outlines are enough
      ctx.strokeStyle = s.color;
      for (const p of anchorPoints(s.item, clip, reach)) {
        const [x, y] = view.toScreen(p);
        if (x < -4 || y < -4 || x > view.w + 4 || y > view.h + 4) continue;
        if (++drawn > MAX_ANCHOR_SQUARES) break; // only the squares that can be seen count
        ctx.fillRect(Math.round(x) - 2.5, Math.round(y) - 2.5, 5, 5);
        ctx.strokeRect(Math.round(x) - 2.5, Math.round(y) - 2.5, 5, 5);
      }
    }
    ctx.restore();
  }

  function drawRulers(c, dpr) {
    if (!app.rulers) return;
    const ab = app.activeArtboard();
    const { units, coords } = app.prefs;
    const colors2 = { bg: c.bar, tick: c.faint, text: c.text, accent: c.accent, edge: c.border };
    sizeCanvas(rulerH, view.w, RULER_SIZE, dpr);
    sizeCanvas(rulerV, RULER_SIZE, view.h, dpr);
    ctxH.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctxV.setTransform(dpr, 0, 0, dpr, 0, 0);
    const p = app.pointer?.screen || null;
    drawRuler(ctxH, {
      horizontal: true, length: view.w, units, pxPerIn: view.s,
      valueAt: (sx) => view.toDoc([sx, 0])[0] - ab.x,
      screenAt: (v) => view.toScreen([ab.x + v, 0])[0],
      cursor: p ? p[0] : null, colors: colors2,
    });
    const down = coords === 'down';
    drawRuler(ctxV, {
      horizontal: false, length: view.h, units, pxPerIn: view.s,
      valueAt: (sy) => (down ? ab.y + ab.h - view.toDoc([0, sy])[1] : view.toDoc([0, sy])[1] - ab.y),
      screenAt: (v) => view.toScreen([0, down ? ab.y + ab.h - v : ab.y + v])[1],
      cursor: p ? p[1] : null, colors: colors2,
    });
  }

  // ───────────────────────────── size, fit ─────────────────────────────

  const union = (a, b) => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

  /** The box around every artboard: [minx, miny, maxx, maxy], or null. */
  function artboardBounds() {
    let b = null;
    for (const ab of app.doc.artboards) b = union(b, [ab.x, ab.y, ab.x + ab.w, ab.y + ab.h]);
    return b;
  }

  /** Zooms and slides so the artboard fills the window (Ctrl+0, F6, double middle click). */
  function fitArtboard() {
    const b = artboardBounds();
    if (b) view.fit(b, FIT_MARGIN);
  }

  /** Zooms and slides so the selection fills the window (View > Zoom to Selection); with nothing selected it fits the artboard. */
  function fitSelection() {
    const b = app.selectionBounds();
    if (!b) return fitArtboard();
    view.fit(b, FIT_MARGIN);
  }

  /**
   * Zooms and slides so that everything is in the window: every artboard and every object that is drawn (not hidden, on a layer that is
   * shown), also the ones that lie off the artboard (View > Fit All in Window, Alt+Ctrl+0). This is how a part drawn far from the
   * artboard is found again.
   */
  function fitAll() {
    let b = artboardBounds();
    for (const layer of app.doc.layers) {
      if (layer.visible === false) continue;
      for (const item of layer.items) if (!item.hidden) b = union(b, boundsOf(item));
    }
    if (b) view.fit(b, FIT_MARGIN);
  }

  const ro = new ResizeObserver(() => {
    const r = stage.getBoundingClientRect();
    const w = Math.round(r.width);
    const hgt = Math.round(r.height);
    if (w < 2 || hgt < 2) return;
    if (!fitted) {
      view.w = w;
      view.h = hgt;
      fitted = true;
      fitArtboard();
    } else view.resize(w, hgt);
    requestRender();
  });
  ro.observe(stage);

  // ───────────────────────────── pointer, wheel ─────────────────────────────

  const screenPoint = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  // before the listeners below: a press on a guide never reaches the tool
  guideCtl = createGuideControls(app, { canvas, rulerH, rulerV, corner, screenPoint, requestRender });

  function updateCursor() {
    let cur;
    if (pan) cur = 'grabbing';
    else if (app.spaceDown) cur = 'grab';
    else if (guideCtl?.cursor()) cur = guideCtl.cursor();
    else {
      const t = app.tool;
      cur = typeof t?.cursor === 'function' ? t.cursor() : t?.cursor || 'default';
    }
    if (canvas.style.cursor !== cur) canvas.style.cursor = cur;
  }

  function startPan(e) {
    pan = { x: e.clientX, y: e.clientY, id: e.pointerId };
    try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
    updateCursor();
  }

  canvas.addEventListener('pointerdown', (e) => {
    const ae = document.activeElement;
    if (ae && ae !== document.body && ae !== canvas && typeof ae.blur === 'function') ae.blur(); // a field being edited commits before the drag starts
    if (e.button === 1) {
      e.preventDefault();
      const now = performance.now();
      if (lastMiddle && now - lastMiddle.t < 450 && Math.hypot(e.clientX - lastMiddle.x, e.clientY - lastMiddle.y) < 6) {
        lastMiddle = null;
        fitArtboard();
        return;
      }
      lastMiddle = { t: now, x: e.clientX, y: e.clientY };
      startPan(e);
      return;
    }
    if (e.button !== 0) return;
    if (app.spaceDown) {
      startPan(e);
      return;
    }
    try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
    const pt = view.toDoc(screenPoint(e));
    held = e.pointerId;
    app.tool?.onPointerDown?.(e, pt);
    updateCursor();
  });

  canvas.addEventListener('pointermove', (e) => {
    const sp = screenPoint(e);
    const pt = view.toDoc(sp);
    app.setPointer({ doc: pt, screen: sp });
    if (pan && e.pointerId === pan.id) {
      view.panBy(e.clientX - pan.x, e.clientY - pan.y);
      pan.x = e.clientX;
      pan.y = e.clientY;
      return;
    }
    if (held !== null && e.pointerId === held && !e.buttons) held = null; // the release got lost (the window lost the pointer): no gesture is in progress
    app.tool?.onPointerMove?.(e, pt);
    updateCursor();
  });

  const end = (e) => {
    if (pan && e.pointerId === pan.id) {
      pan = null;
      try { canvas.releasePointerCapture(e.pointerId); } catch { /* released */ }
      updateCursor();
      return;
    }
    if (e.button !== 0 && e.type === 'pointerup') return;
    if (e.pointerId === held) held = null;
    const pt = view.toDoc(screenPoint(e));
    if (e.type === 'pointercancel') app.tool?.cancel?.();
    else app.tool?.onPointerUp?.(e, pt);
    updateCursor();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => {
    if (pan) return;
    app.setPointer(null);
    app.tool?.onPointerLeave?.();
  });
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openContextMenu(app, e, screenPoint(e));
  });
  for (const [el, axis] of [[rulerH, 'h'], [rulerV, 'v']]) {
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openRulerMenu(app, e, axis);
    });
  }
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.altKey) altWheeled = true;
    const n = wheelTracker.note(e, performance.now());
    if (n.start) wheelStart = { zoom: view.zoom, ox: view.ox, oy: view.oy }; // the view before this gesture (view.js: a flick can start like a notch)
    if (n.flipped && wheelStart) {
      // the gesture that began with a big event is a touchpad swipe: take the zoom back, pan by everything it sent so far
      view.restore(wheelStart);
      for (const prev of [...n.flipped, e]) {
        const back = wheelAction(prev, 'pad', app.prefs.wheel);
        if (back) view.panBy(back.dx, back.dy);
      }
      return;
    }
    const act = wheelAction(e, n.kind, app.prefs.wheel);
    if (!act) return;
    if (act.type === 'zoom') view.zoomAt(act.factor, screenPoint(e));
    else view.panBy(act.dx, act.dy);
  }, { passive: false });

  // ───────────────────────────── keeping the picture in step ─────────────────────────────

  const offs = ['session', 'change', 'selection', 'view', 'tool', 'prefs', 'ui', 'hover', 'preview'].map((t) => app.on(t, requestRender));
  offs.push(app.on('pointer', requestRulers)); // a tool whose overlay follows the pointer asks for its own redraw (app.requestRender())
  offs.push(app.on('tool', () => {
    updateCursor();
    const o = app.tool?.options;
    opts.replaceChildren();
    if (o?.build) {
      const built = o.build(app);
      opts.append(...[].concat(built ?? []).filter((n) => n != null && n !== false)); // one element, or a list laid out side by side
      opts.hidden = false;
    } else opts.hidden = true;
  }));
  offs.push(app.on('ui', () => {
    host.classList.toggle('no-rulers', !app.rulers);
  }));
  offs.push(app.on('session', () => { if (fitted) fitArtboard(); })); // before the first layout the resize observer does the first fit
  host.classList.toggle('no-rulers', !app.rulers);

  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  const onTheme = () => { colors = null; requestRender(); };
  mq?.addEventListener?.('change', onTheme);
  const mo = new MutationObserver(onTheme);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  // The window moved to a screen with another scale (125 %, 200 % ...): the page's size in CSS pixels may not change, so nothing else
  // would draw it again, and it would stay blurry. A "resolution" query only matches the ratio it was made for, so each change makes the next.
  let dprQuery = null;
  const onRatio = () => { watchRatio(); requestRender(); };
  function watchRatio() {
    dprQuery?.removeEventListener?.('change', onRatio);
    dprQuery = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`) || null;
    dprQuery?.addEventListener?.('change', onRatio);
  }
  watchRatio();

  requestRender();

  return {
    canvas, el: stage, optionsEl: opts, rulerH, rulerV,
    requestRender, fitArtboard, fitAll, fitSelection, updateCursor, screenPoint,
    setSpace(on) {
      if (app.spaceDown === on) return;
      app.spaceDown = on;
      updateCursor();
    },
    /** True while the mouse button is down on the drawing for a tool (a drag, the Pen placing a point): Undo and Redo must not run then. */
    get gestureActive() { return held !== null; },
    /** True while a pan is being dragged (Space, the middle button): a Space release then must not press the control that has the focus. */
    get panning() { return !!pan; },
    /** Alt went up: true when it was used with the wheel since it went down (the release must not open the menu bar); forgets that. */
    takeAltWheeled() {
      const was = altWheeled;
      altWheeled = false;
      return was;
    },
    /** The picture as it is now, for tests: draws at once. */
    drawNow() { dirty = true; draw(); },
    destroy() {
      destroyed = true;
      guideCtl?.destroy();
      if (frame) cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
      mq?.removeEventListener?.('change', onTheme);
      dprQuery?.removeEventListener?.('change', onRatio);
      offs.forEach((o) => o());
    },
  };
}
