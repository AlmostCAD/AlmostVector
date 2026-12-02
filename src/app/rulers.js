/**
 * Rulers: the tick marks along the top and left of the drawing area, in the display unit (`prefs.units`) and counted from the
 * origin the coordinate style names (`prefs.coords`: 'cad' = the artboard's bottom-left corner with Y up, 'down' = its top-left
 * corner with Y down), the way the X / Y fields and the status bar read.
 *
 * rulerTicks / rulerLabel are pure (test/app-rulers.test.mjs); drawRuler paints one ruler on a canvas context.
 */
import { formatLength } from '../core/units.js';

export const RULER_SIZE = 18;

const PER_IN = { frac: 1, dec: 1, mm: 25.4, pt: 72 };
const DECADES = (from, to) => { const out = []; for (let e = from; e <= to; e++) for (const m of [1, 2, 5]) out.push(m * 10 ** e); return out; };
/** Steps (in display units) a ruler may label or tick, smallest first. */
const STEPS = {
  frac: [1 / 64, 1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, ...DECADES(0, 5)],
  dec: [...DECADES(-3, 5)],
  mm: [...DECADES(-1, 6)],
  pt: [0.25, 0.5, ...DECADES(0, 6)],
};

/** Ticks for the visible stretch lo..hi (display values, in inches): [{ pos, level: 0 minor | 1 middle | 2 labelled, label? }] */
export function rulerTicks({ units = 'frac', pxPerIn, lo, hi, labelPx = 64, minorPx = 6 }) {
  const per = PER_IN[units] || 1;
  const steps = STEPS[units] || STEPS.frac;
  const pxPerUnit = pxPerIn / per; // screen pixels per display unit
  const label = steps.find((s) => s * pxPerUnit >= labelPx) ?? steps[steps.length - 1];
  const divides = (s) => Math.abs(label / s - Math.round(label / s)) < 1e-9;
  const minor = steps.find((s) => s <= label && divides(s) && s * pxPerUnit >= minorPx) ?? label;
  const mid = label / 2 >= minor && Math.abs(label / 2 / minor - Math.round(label / 2 / minor)) < 1e-9 ? label / 2 : null;
  const ticks = [];
  const first = Math.ceil((lo * per) / minor - 1e-9);
  const last = Math.floor((hi * per) / minor + 1e-9);
  if (last - first > 4000) return ticks; // far too dense to be useful: draw nothing rather than freeze
  for (let i = first; i <= last; i++) {
    const v = i * minor; // display units
    const isLabel = Math.abs(v / label - Math.round(v / label)) < 1e-9;
    const isMid = !isLabel && mid != null && Math.abs(v / mid - Math.round(v / mid)) < 1e-9;
    ticks.push({ pos: v / per, level: isLabel ? 2 : isMid ? 1 : 0, label: isLabel ? rulerLabel(units, v / per) : undefined });
  }
  return ticks;
}

/** The number on a labelled tick: the display unit without its sign (`3 1/8`, `2.5`, `79.375`, `225`); decimals are trimmed (a ruler says `2`, not `2.000`). */
export function rulerLabel(units, inches) {
  if (Math.abs(inches) < 1e-9) return '0';
  const text = formatLength(inches, { units, places: 3 }).replace(/"| mm| pt/g, '');
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

/**
 * Paints one ruler. `horizontal` true = the top ruler. `valueAt(screenCoord)` gives the display value (inches) at a screen
 * coordinate along the ruler and `screenAt(value)` the reverse; `cursor` = the pointer along the ruler in CSS pixels (or null).
 */
export function drawRuler(ctx, { horizontal, length, units, pxPerIn, valueAt, screenAt, cursor, colors }) {
  const size = RULER_SIZE;
  const w = horizontal ? length : size;
  const h = horizontal ? size : length;
  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, w, h);
  const a = valueAt(0);
  const b = valueAt(length);
  const ticks = rulerTicks({ units, pxPerIn, lo: Math.min(a, b), hi: Math.max(a, b) });
  ctx.strokeStyle = colors.tick;
  ctx.fillStyle = colors.text;
  ctx.font = '10px "Segoe UI", system-ui, sans-serif';
  ctx.textBaseline = 'top';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const t of ticks) {
    const p = Math.round(screenAt(t.pos)) + 0.5;
    if (p < -1 || p > length + 1) continue;
    const len = t.level === 2 ? size : t.level === 1 ? size * 0.55 : size * 0.3;
    if (horizontal) { ctx.moveTo(p, size); ctx.lineTo(p, size - len); } else { ctx.moveTo(size, p); ctx.lineTo(size - len, p); }
  }
  ctx.stroke();
  for (const t of ticks) {
    if (t.label === undefined) continue;
    const p = screenAt(t.pos);
    if (p < -40 || p > length + 40) continue;
    if (horizontal) {
      ctx.textAlign = 'left';
      ctx.fillText(t.label, p + 3, 1);
    } else {
      ctx.save();
      ctx.translate(1, p - 3);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'left';
      ctx.fillText(t.label, 0, 0);
      ctx.restore();
    }
  }
  // the pointer's mark
  if (cursor != null && cursor >= 0 && cursor <= length) {
    ctx.strokeStyle = colors.accent;
    ctx.beginPath();
    const c = Math.round(cursor) + 0.5;
    if (horizontal) { ctx.moveTo(c, 0); ctx.lineTo(c, size); } else { ctx.moveTo(0, c); ctx.lineTo(size, c); }
    ctx.stroke();
  }
  // edge toward the drawing
  ctx.strokeStyle = colors.edge;
  ctx.beginPath();
  if (horizontal) { ctx.moveTo(0, size - 0.5); ctx.lineTo(length, size - 0.5); } else { ctx.moveTo(size - 0.5, 0); ctx.lineTo(size - 0.5, length); }
  ctx.stroke();
}
