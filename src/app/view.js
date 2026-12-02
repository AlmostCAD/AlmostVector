/**
 * The view: where the drawing sits in the window. The ONLY place that knows the screen is Y down while the document is Y up
 * (the document is in inches, Y up): everything else asks toScreen / toDoc / matrix.
 *
 *   zoom 1 = 100 % = 72 screen pixels per inch. Limits 3 % .. 6400 %.
 *   screen = CSS pixels from the top-left corner of the drawing area; document = inches, Y up.
 *     sx = ox + x * s          sy = oy - y * s          s = zoom * 72
 *
 * Pure math, no DOM: test/app-view.test.mjs runs it in Node. The view tells whoever listens (`onChange`) when it moves.
 */

export const PX_PER_IN = 72;
export const MIN_ZOOM = 0.03;
export const MAX_ZOOM = 64;
/** The levels Ctrl++ / Ctrl+- and the status bar menu step through (1 = 100 %). */
export const ZOOM_STEPS = [0.03, 0.06, 0.125, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];

const clampZoom = (z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export class View {
  constructor({ width = 800, height = 600, onChange } = {}) {
    this.w = width;
    this.h = height;
    this.zoom = 1;
    this.ox = width / 2; // screen position of the document origin (0, 0)
    this.oy = height / 2;
    this.onChange = onChange || null;
  }

  /** Screen pixels per inch. */
  get s() {
    return this.zoom * PX_PER_IN;
  }

  changed() {
    this.onChange?.(this);
  }

  /** document [x, y] (inches) -> screen [sx, sy] (CSS pixels) */
  toScreen(p) {
    const s = this.s;
    return [this.ox + p[0] * s, this.oy - p[1] * s];
  }

  /** screen [sx, sy] -> document [x, y] */
  toDoc(p) {
    const s = this.s;
    return [(p[0] - this.ox) / s, (this.oy - p[1]) / s];
  }

  /** Lengths: screen pixels <-> inches. */
  toDocLen(px) {
    return px / this.s;
  }
  toScreenLen(inches) {
    return inches * this.s;
  }

  /** The matrix [a, b, c, d, e, f] that maps document inches to canvas pixels (`dpr` = device pixels per CSS pixel). */
  matrix(dpr = 1) {
    const s = this.s * dpr;
    return [s, 0, 0, -s, this.ox * dpr, this.oy * dpr];
  }

  /** The visible part of the document: [minx, miny, maxx, maxy] in inches. */
  visibleBounds() {
    const a = this.toDoc([0, this.h]);
    const b = this.toDoc([this.w, 0]);
    return [a[0], a[1], b[0], b[1]];
  }

  /** The window changed size: keep the same document point in the middle. */
  resize(width, height) {
    if (width === this.w && height === this.h) return;
    this.ox += (width - this.w) / 2;
    this.oy += (height - this.h) / 2;
    this.w = width;
    this.h = height;
    this.changed();
  }

  /** Slides the drawing by (dx, dy) screen pixels. */
  panBy(dx, dy) {
    if (!dx && !dy) return;
    this.ox += dx;
    this.oy += dy;
    this.changed();
  }

  /** Sets the zoom, keeping the document point under screen point `at` (default: the middle) where it is. */
  setZoom(zoom, at) {
    const z = clampZoom(zoom);
    if (z === this.zoom) return z;
    const [ax, ay] = at || [this.w / 2, this.h / 2];
    const doc = this.toDoc([ax, ay]);
    this.zoom = z;
    const s = this.s;
    this.ox = ax - doc[0] * s;
    this.oy = ay + doc[1] * s;
    this.changed();
    return z;
  }

  /** Puts the view back as `v` ({ zoom, ox, oy }) was taken (the wheel gesture that turned out to be a pan). */
  restore(v) {
    this.zoom = v.zoom;
    this.ox = v.ox;
    this.oy = v.oy;
    this.changed();
  }

  /** Zooms by a factor about a screen point (the wheel). */
  zoomAt(factor, at) {
    return this.setZoom(this.zoom * factor, at);
  }

  /** The next preset level up (dir > 0) or down (dir < 0), about the middle or `at`. */
  step(dir, at) {
    const z = this.zoom;
    let next;
    if (dir > 0) next = ZOOM_STEPS.find((v) => v > z * 1.0001) ?? MAX_ZOOM;
    else next = [...ZOOM_STEPS].reverse().find((v) => v < z * 0.9999) ?? MIN_ZOOM;
    return this.setZoom(next, at);
  }

  /** Zooms and slides so that `bounds` ([minx, miny, maxx, maxy], inches) fills the window with `margin` pixels around it. */
  fit(bounds, margin = 48) {
    const [x0, y0, x1, y1] = bounds;
    const w = Math.max(x1 - x0, 1e-6);
    const h = Math.max(y1 - y0, 1e-6);
    const availW = Math.max(this.w - 2 * margin, 20);
    const availH = Math.max(this.h - 2 * margin, 20);
    this.zoom = clampZoom(Math.min(availW / (w * PX_PER_IN), availH / (h * PX_PER_IN)));
    const s = this.s;
    this.ox = this.w / 2 - ((x0 + x1) / 2) * s;
    this.oy = this.h / 2 + ((y0 + y1) / 2) * s;
    this.changed();
  }

  /** Like fit, for a rectangle dragged on the screen (the Zoom tool): [sx0, sy0, sx1, sy1] in screen pixels. */
  fitScreenRect(r) {
    const a = this.toDoc([Math.min(r[0], r[2]), Math.max(r[1], r[3])]);
    const b = this.toDoc([Math.max(r[0], r[2]), Math.min(r[1], r[3])]);
    this.fit([a[0], a[1], b[0], b[1]], 0);
  }

  /** 100 %, about the middle of the window or `at`. */
  actualSize(at) {
    this.setZoom(1, at);
  }

  /** Puts document point `p` in the middle of the window without changing the zoom. */
  centerOn(p) {
    const s = this.s;
    this.ox = this.w / 2 - p[0] * s;
    this.oy = this.h / 2 + p[1] * s;
    this.changed();
  }
}

/** "100%", "126%", "12.5%", "3%" - a zoom as the status bar shows it: whole percent from 100% up, one decimal (only if it is not .0) below. */
export function zoomText(zoom) {
  const pct = zoom * 100;
  if (pct >= 100) return `${Math.round(pct)}%`;
  return `${Math.round(pct * 10) / 10}%`;
}

// ───────────────────────────── the wheel: what a wheel event means ─────────────────────────────
//
// One `wheel` event comes from four different devices and the page cannot ask which: a mouse wheel (a notch is one event with a big
// delta), a touchpad two-finger swipe (a stream of small deltas, most often with a horizontal part), a touchpad pinch (Chromium sends
// it as a wheel event with ctrlKey set and a small, often fractional deltaY) and a real Ctrl+wheel (a notch with ctrlKey set). The
// classification below is a guess from the event stream, kept for the length of one gesture so that a swipe never starts to zoom half
// way, and a fast mouse wheel never starts to pan. Everything is pure (no DOM): test/pass1-workspace.test.mjs feeds it recorded-style
// sequences.
//
//   kind 'notch'  a mouse wheel notch (also the line / page modes of other browsers): one comfortable step, 1.0016^-deltaY (17 % at 100)
//   kind 'pad'    a touchpad swipe: pans, whatever the mouse wheel preference says
//   kind 'pinch'  a touchpad pinch (ctrlKey, small delta): zooms in proportion to deltaY, exp(-deltaY * PINCH_GAIN)
//
// How an event is told apart (deltaMode 0 = pixels):
//   - ctrlKey: a pinch, unless it is a notch (|deltaY| >= PINCH_MAX or a line / page delta). No gesture memory is needed: both zoom.
//   - deltaMode 1 or 2 (lines, pages): a mouse wheel (touchpads report pixels).
//   - a notch is a lone vertical event with |deltaY| >= NOTCH_MIN (40 px). Windows sends 100 or 120 a notch, and the page gets that divided
//     by the screen scale (80 at 125 %, 67 at 150 %, 50 at 200 %), which is why the test is "big", not "a multiple of 100 or 120".
//   - anything else is touchpad evidence: a horizontal part (a mouse tilt wheel sends a lone horizontal notch, which is not evidence),
//     or a small vertical delta (a swipe starts and ends with small values, a mouse wheel never sends one this small).
//   - The first event of a gesture decides; when the pause since the last event is under GESTURE_GAP_MS it is the same gesture. Inside
//     a gesture 'pad' sticks.
//   - A mouse notch must zoom AT ONCE (no delay waiting for a second event), so the first event of a gesture is applied as a notch
//     whenever it looks like one. A touchpad flick can start with one big event (about 96) and then shrink. So the tracker keeps the
//     first PROVE_EVENTS events of a gesture that began as a notch, and when one of them does not fit a mouse wheel it says so
//     (`flipped`): the caller puts the view back as it was before the gesture and applies all the gesture's deltas so far as a pan.
//     An event fits a mouse wheel when it is a big vertical delta (>= NOTCH_MIN, no horizontal part) and every delta of the gesture is a
//     whole multiple (within NOTCH_TOLERANCE) of the smallest one: 100, 100, 100 or 120, 240, 120 (a free-spinning wheel sends several
//     notches in one event) fit; 96, 70, 52 (shrinking) or 100, 12 (small) or 100, 133 do not. After PROVE_EVENTS events that all fitted the
//     gesture is a mouse wheel for good and nothing is ever taken back.
//   - Not told apart (known limits): a mouse with a high-resolution wheel that sends partial notches under 40 px pans instead of zooming
//     (the preference "Mouse wheel" does not help: use Ctrl+wheel or a pinch), a free-spinning wheel whose first event is a multiple that
//     the next ones do not divide (300 then 200) is taken for a touchpad, and a touchpad swipe of PROVE_EVENTS or more equal big events
//     is taken for a mouse. `wheelDeltaY` is not used: Chromium derives it from deltaY, so it adds nothing.
export const NOTCH_MIN = 40;
export const PINCH_MAX = 80;
export const GESTURE_GAP_MS = 150;
/** How many events of a gesture that began as a notch must all fit a mouse wheel before it is a mouse wheel for good. */
export const PROVE_EVENTS = 4;
/** A delta is a whole multiple of the notch size when it is within this share of it. */
export const NOTCH_TOLERANCE = 0.04;
/** A pinch of 70 units in all (a normal one) doubles the zoom. */
export const PINCH_GAIN = 0.01;
/** One notch zooms by 1.0016 ^ -deltaY (17 % at 100), at most a factor of 2 either way per event. */
export const NOTCH_BASE = 1.0016;

const LINE_PX = 33;
const PAGE_PX = 400;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The delta of an event in pixels (lines and pages of other browsers converted). */
function pixels(ev) {
  const k = ev.deltaMode === 1 ? LINE_PX : ev.deltaMode === 2 ? PAGE_PX : 1;
  return [num(ev.deltaX) * k, num(ev.deltaY) * k];
}

/** True when every number in `list` is a whole multiple (within NOTCH_TOLERANCE) of the smallest one. */
function wholeMultiples(list) {
  const unit = Math.min(...list);
  if (!(unit > 0)) return false;
  return list.every((m) => {
    const k = Math.max(1, Math.round(m / unit));
    return Math.abs(m - k * unit) <= NOTCH_TOLERANCE * m;
  });
}

/**
 * Remembers what the last wheel events were. `tracker.note(ev, now)` answers, for the event `ev`
 * ({ deltaX, deltaY, deltaMode, ctrlKey }) that happened at time `now` (milliseconds):
 *   { kind: 'notch' | 'pad' | 'pinch',
 *     start: true when this event begins a new gesture (the caller remembers the view from before it is applied),
 *     flipped: null, or the list of this gesture's earlier events when it turned out to be a touchpad swipe after all (see above):
 *              the caller restores the view of the gesture's start and pans by these events and this one }.
 * `tracker.kind(ev, now)` is the same without the extra answers.
 */
export function createWheelTracker() {
  let gesture = null; // { kind: 'notch' | 'pad', t, proving: boolean, seen: [event], mags: [|dy|] }
  const note = (ev, now) => {
    const mode = ev.deltaMode || 0;
    const dx = num(ev.deltaX);
    const dy = num(ev.deltaY);
    if (ev.ctrlKey) return { kind: mode !== 0 || Math.abs(dy) >= PINCH_MAX ? 'notch' : 'pinch', start: false, flipped: null };
    if (mode !== 0) {
      gesture = { kind: 'notch', t: now, proving: false, seen: [], mags: [] };
      return { kind: 'notch', start: true, flipped: null };
    }
    const lone = dx !== 0 && dy === 0 && Math.abs(dx) >= NOTCH_MIN; // a tilt wheel's notch
    const pad = (dx !== 0 && !lone) || (dy !== 0 && Math.abs(dy) < NOTCH_MIN);
    const same = gesture && now - gesture.t < GESTURE_GAP_MS;
    if (!same) {
      // a new gesture: a big vertical event is a notch and zooms at once; it is on trial for the next few events
      const kind = pad ? 'pad' : 'notch';
      const proving = kind === 'notch' && !lone;
      gesture = { kind, t: now, proving, seen: proving ? [{ deltaX: dx, deltaY: dy, deltaMode: 0 }] : [], mags: proving ? [Math.abs(dy)] : [] };
      return { kind, start: true, flipped: null };
    }
    gesture.t = now;
    let flipped = null;
    if (gesture.kind === 'notch') {
      if (pad) {
        if (gesture.proving) flipped = gesture.seen;
        gesture.kind = 'pad';
      } else if (gesture.proving) {
        const mags = [...gesture.mags, Math.abs(dy)];
        if (!wholeMultiples(mags)) {
          flipped = gesture.seen;
          gesture.kind = 'pad';
        } else {
          gesture.seen.push({ deltaX: dx, deltaY: dy, deltaMode: 0 });
          gesture.mags = mags;
          if (mags.length >= PROVE_EVENTS) { gesture.proving = false; gesture.seen = []; gesture.mags = []; }
        }
      }
      if (flipped) { gesture.proving = false; gesture.seen = []; gesture.mags = []; }
    }
    return { kind: gesture.kind, start: false, flipped };
  };
  return {
    note,
    kind: (ev, now) => note(ev, now).kind,
    reset() { gesture = null; },
  };
}

/**
 * What an event of this kind does, for the preference `wheel` ('zoom' | 'scroll'):
 *   { type: 'zoom', factor } | { type: 'pan', dx, dy } (screen pixels for View.panBy) | null (nothing to do).
 * Ctrl always zooms; a swipe always pans; for a mouse notch: Shift pans sideways, Alt pans up and down, and the plain wheel zooms
 * ('zoom') or pans up and down ('scroll', where a tilt wheel also pans sideways).
 */
export function wheelAction(ev, kind, wheelPref = 'zoom') {
  const [dx, dy] = pixels(ev);
  const neg = (v) => (v ? -v : 0); // never -0
  const clampFactor = (f) => Math.min(2, Math.max(0.5, f));
  if (kind === 'pinch') return dy ? { type: 'zoom', factor: clampFactor(Math.exp(-dy * PINCH_GAIN)) } : null;
  if (ev.ctrlKey) return dy ? { type: 'zoom', factor: clampFactor(Math.pow(NOTCH_BASE, -dy)) } : null;
  if (kind === 'pad') return dx || dy ? { type: 'pan', dx: neg(dx), dy: neg(dy) } : null;
  const main = Math.abs(dx) > Math.abs(dy) ? dx : dy; // some systems turn Shift+wheel into a horizontal delta, others leave it vertical
  if (ev.shiftKey) return main ? { type: 'pan', dx: neg(main), dy: 0 } : null;
  if (ev.altKey) return main ? { type: 'pan', dx: 0, dy: neg(main) } : null;
  if (wheelPref === 'scroll') return dx || dy ? { type: 'pan', dx: neg(dx), dy: neg(dy) } : null;
  return dy ? { type: 'zoom', factor: clampFactor(Math.pow(NOTCH_BASE, -dy)) } : dx ? { type: 'pan', dx: neg(dx), dy: 0 } : null;
}
