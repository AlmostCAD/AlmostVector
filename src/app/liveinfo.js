/**
 * Live numbers of a gesture in progress, for the INFO panel (and, later, labels on the canvas).
 *
 * A tool that is dragging calls setLiveInfo(app, { kind, dx, dy, w, h, angle, d, x, y }) on every move - every field optional, lengths in
 * document inches, angles in radians counter-clockwise - and setLiveInfo(app, null) when the gesture ends or is cancelled. Listeners use
 * app.on('liveinfo', (info) => ...). `kind` is a word for what is happening: 'move', 'scale', 'rotate', 'reflect', 'shear', 'measure',
 * 'draw'. A shape being drawn may give `r` (a radius). A scale may also give `sx` and `sy` (the factors, 1.5 = 150 %), shown as "Scale".
 *
 * What the INFO panel writes (infoRows below, pure, so Node tests run it): the rows a kind asks for, in the display unit and the coordinate
 * style of the preferences - dX, dY, D (a distance), Angle, W, H, Scale, X, Y - each only when the tool gave the number. When no gesture is
 * in progress the panel shows boxRows (the selection's X, Y, W, H) or pointerRows (where the pointer is).
 */
import { formatLength, formatAngle, toDisplay, toDisplayDelta } from '../core/units.js';
import { fmtPointer } from './format.js';
import { refPointIn } from './refpoint.js';

const live = new WeakMap();

export function setLiveInfo(app, info) {
  const next = info ? Object.freeze({ ...info }) : null;
  live.set(app, next);
  app.emit('liveinfo', next);
}

export function getLiveInfo(app) {
  return live.get(app) || null;
}

/** Which rows a kind shows, in order (a kind not listed shows every number it gave, in DEFAULT_ORDER). */
const ORDER = {
  move: ['dx', 'dy', 'd', 'angle'],
  measure: ['d', 'angle', 'dx', 'dy'],
  scale: ['w', 'h', 'scale'],
  rotate: ['angle'],
  reflect: ['angle'],
  shear: ['angle'],
  draw: ['x', 'y', 'w', 'h', 'r', 'd', 'angle'],
};
const DEFAULT_ORDER = ['x', 'y', 'w', 'h', 'r', 'dx', 'dy', 'd', 'angle', 'scale'];
const LABELS = { x: 'X', y: 'Y', w: 'W', h: 'H', r: 'Radius', dx: 'dX', dy: 'dY', d: 'D', angle: 'Angle', scale: 'Scale' };

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const unitsOf = (prefs) => prefs?.units || 'frac';
const len = (v, prefs) => formatLength(v, { units: unitsOf(prefs) });
const pct = (f) => `${Math.round(f * 10000) / 100}%`;

/**
 * The rows for a live gesture: [{ label, value }] with value the text the panel shows and copies. `ctx` = { artboard, prefs }.
 * Lengths are written as lengths (fractions of an inch to 1/64 in the default unit, or 4 decimals), the position and the changes of
 * position in the coordinate style of the preferences (Y down: moving up is a negative dY), an angle in degrees counted counter-clockwise.
 */
export function infoRows(info, { artboard, prefs } = {}) {
  if (!info) return [];
  const order = ORDER[info.kind] || DEFAULT_ORDER;
  const out = [];
  const add = (key, value) => out.push({ key, label: LABELS[key], value });
  for (const key of order) {
    if (key === 'x' || key === 'y') {
      if (!num(info.x) && !num(info.y)) continue;
      const [dx, dy] = artboard ? toDisplay([info.x ?? 0, info.y ?? 0], artboard, prefs) : [info.x ?? 0, info.y ?? 0];
      if (key === 'x' && num(info.x)) add('x', len(dx, prefs));
      if (key === 'y' && num(info.y)) add('y', len(dy, prefs));
    } else if (key === 'w' || key === 'h') {
      if (num(info[key])) add(key, len(Math.abs(info[key]), prefs));
    } else if (key === 'dx' || key === 'dy') {
      if (!num(info.dx) && !num(info.dy)) continue;
      const [ddx, ddy] = toDisplayDelta([info.dx ?? 0, info.dy ?? 0], prefs);
      if (key === 'dx' && num(info.dx)) add('dx', len(ddx, prefs));
      if (key === 'dy' && num(info.dy)) add('dy', len(ddy, prefs));
    } else if (key === 'r' || key === 'd') {
      if (num(info[key])) add(key, len(Math.abs(info[key]), prefs));
    } else if (key === 'angle') {
      if (num(info.angle)) add('angle', formatAngle(info.angle, { places: 2 }));
    } else if (key === 'scale') {
      if (num(info.sx) || num(info.sy)) {
        const sx = num(info.sx) ? info.sx : info.sy;
        const sy = num(info.sy) ? info.sy : info.sx;
        add('scale', Math.abs(sx - sy) < 1e-9 ? pct(sx) : `${pct(sx)} x ${pct(sy)}`);
      }
    }
  }
  return out;
}

/** The selection's rows: X and Y of the reference point (the one the Properties panel works from), W and H of its box. `box` = [minx, miny, maxx, maxy]. */
export function boxRows(box, refId, { artboard, prefs } = {}) {
  if (!box) return [];
  const [x, y] = toDisplay(refPointIn(box, refId), artboard, prefs);
  return [
    { key: 'x', label: 'X', value: len(x, prefs) },
    { key: 'y', label: 'Y', value: len(y, prefs) },
    { key: 'w', label: 'W', value: len(box[2] - box[0], prefs) },
    { key: 'h', label: 'H', value: len(box[3] - box[1], prefs) },
  ];
}

/** Where the pointer is: X and Y as the status bar reads them (rounded to what the screen can tell apart at this zoom). */
export function pointerRows(pt, zoom, { artboard, prefs } = {}) {
  if (!pt) return [];
  const [x, y] = fmtPointer(pt, artboard, prefs, zoom);
  return [{ key: 'x', label: 'X', value: x }, { key: 'y', label: 'Y', value: y }];
}
