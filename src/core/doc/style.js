// L1 · Fill / stroke / opacity. A Style is plain JSON (see normalizeStyle below); these helpers make a valid one
// out of anything, apply a partial change, and describe a bad one in plain words.
//
//   Style  { fill: Paint | null, stroke: Stroke | null, opacity: 0..1 }
//   Paint  { color: '#rrggbb', opacity: 0..1 }
//   Stroke { color, opacity, width (inches), cap: 'butt'|'round'|'square', join: 'miter'|'round'|'bevel', miter, dash: null | [inches...] }

import { parseColor } from '../color.js';

export const CAPS = Object.freeze(['butt', 'round', 'square']);
export const JOINS = Object.freeze(['miter', 'round', 'bevel']);

/** 1 pt in inches: the default stroke width. */
export const DEFAULT_STROKE_WIDTH = 1 / 72;

const deepFreeze = (o) => {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
};

/** The fill a new shape gets when "fill: {...}" is applied to an item that has none. */
export const DEFAULT_FILL = deepFreeze({ color: '#ffffff', opacity: 1 });

/** The stroke a new shape gets (1 pt black, butt caps, miter joins, miter limit 10). */
export const DEFAULT_STROKE = deepFreeze({ color: '#000000', opacity: 1, width: DEFAULT_STROKE_WIDTH, cap: 'butt', join: 'miter', miter: 10, dash: null });

/** The usual style for new drawing: white fill, 1 pt black stroke, opacity 1. */
export const DEFAULT_STYLE = deepFreeze({ fill: { ...DEFAULT_FILL }, stroke: { ...DEFAULT_STROKE }, opacity: 1 });

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** A dash array cleaned up: null when absent / empty / all zero, else a fresh array of finite non-negative numbers. */
function cleanDash(d) {
  if (!Array.isArray(d) || !d.length) return null;
  const out = d.map((v) => (isNum(v) && v >= 0 ? v : 0));
  return out.some((v) => v > 0) ? out : null;
}

function cleanPaint(p, dflt) {
  if (p === null) return null;
  if (!p || typeof p !== 'object') return dflt ? { ...dflt } : null;
  return { color: parseColor(p.color) ?? (dflt ? dflt.color : '#000000'), opacity: isNum(p.opacity) ? clamp01(p.opacity) : 1 };
}

function cleanStroke(s, dflt) {
  if (s === null) return null;
  if (!s || typeof s !== 'object') return dflt ? { ...dflt, dash: dflt.dash ? [...dflt.dash] : null } : null;
  return {
    color: parseColor(s.color) ?? DEFAULT_STROKE.color,
    opacity: isNum(s.opacity) ? clamp01(s.opacity) : 1,
    width: isNum(s.width) && s.width >= 0 ? s.width : DEFAULT_STROKE.width,
    cap: CAPS.includes(s.cap) ? s.cap : DEFAULT_STROKE.cap,
    join: JOINS.includes(s.join) ? s.join : DEFAULT_STROKE.join,
    miter: isNum(s.miter) && s.miter >= 1 ? s.miter : DEFAULT_STROKE.miter,
    dash: cleanDash(s.dash),
  };
}

/**
 * Any value -> a complete, valid Style (fresh objects, nothing shared). Missing or bad fields take the defaults of
 * DEFAULT_STYLE; colours are normalised to '#rrggbb'; numbers are clamped (opacity 0-1). `fill: null` / `stroke: null`
 * (none) are kept; a missing fill / stroke key means "default", so a non-object input gives DEFAULT_STYLE.
 */
export function normalizeStyle(style) {
  const s = style && typeof style === 'object' ? style : {};
  return {
    fill: s.fill === null ? null : s.fill === undefined ? { ...DEFAULT_FILL } : cleanPaint(s.fill, DEFAULT_FILL),
    stroke: s.stroke === null ? null : s.stroke === undefined ? cleanStroke(DEFAULT_STROKE) : cleanStroke(s.stroke, DEFAULT_STROKE),
    opacity: isNum(s.opacity) ? clamp01(s.opacity) : 1,
  };
}

/** Plain-words problem with a value for one stroke / paint field, or null. */
function fieldProblem(where, key, v) {
  switch (key) {
    case 'color':
      return parseColor(v) ? null : `${where} color "${String(v)}" is not a color (use #rrggbb)`;
    case 'opacity':
      return isNum(v) && v >= 0 && v <= 1 ? null : `${where} opacity must be a number from 0 to 1`;
    case 'width':
      return isNum(v) && v >= 0 ? null : 'Stroke width must be a number of inches, zero or more';
    case 'cap':
      return CAPS.includes(v) ? null : `Stroke cap must be one of ${CAPS.join(', ')}`;
    case 'join':
      return JOINS.includes(v) ? null : `Stroke join must be one of ${JOINS.join(', ')}`;
    case 'miter':
      return isNum(v) && v >= 1 ? null : 'Miter limit must be a number, 1 or more';
    case 'dash':
      if (v === null) return null;
      return Array.isArray(v) && v.every((x) => isNum(x) && x >= 0) ? null : 'Dashes must be null or a list of lengths in inches';
    default:
      return null;
  }
}

/**
 * What is wrong with a style PATCH, in plain words, or null when it is fine. A patch is { fill?, stroke?, opacity? };
 * fill / stroke may be null (none) or an object with any of their fields. Unknown keys are not an error (they are ignored).
 */
export function stylePatchProblem(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return 'The style change must be an object';
  if ('opacity' in patch && patch.opacity !== undefined) {
    const p = fieldProblem('Object', 'opacity', patch.opacity);
    if (p) return p;
  }
  for (const [part, keys] of [['fill', ['color', 'opacity']], ['stroke', ['color', 'opacity', 'width', 'cap', 'join', 'miter', 'dash']]]) {
    const v = patch[part];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'object' || Array.isArray(v)) return `The ${part} must be null (none) or an object`;
    for (const k of keys) {
      if (k in v && v[k] !== undefined) {
        const p = fieldProblem(part === 'fill' ? 'Fill' : 'Stroke', k, v[k]);
        if (p) return p;
      }
    }
  }
  return null;
}

/**
 * The style with a partial change applied (a new object; the input is not touched):
 *  - `opacity` replaces the object opacity;
 *  - `fill: null` removes the fill; `fill: { color?, opacity? }` merges into the existing fill, or into DEFAULT_FILL
 *    when there is none;
 *  - `stroke: null` removes the stroke; `stroke: { ... }` merges into the existing stroke, or into DEFAULT_STROKE when
 *    there is none (`dash: null` clears the dashes).
 * Bad field values are ignored (the old value stays); use stylePatchProblem first to report them.
 */
export function applyStylePatch(style, patch) {
  const base = normalizeStyle(style);
  if (!patch || typeof patch !== 'object') return base;
  const out = { fill: base.fill, stroke: base.stroke, opacity: base.opacity };
  if (patch.opacity !== undefined && fieldProblem('Object', 'opacity', patch.opacity) === null) out.opacity = patch.opacity;
  if (patch.fill === null) out.fill = null;
  else if (patch.fill && typeof patch.fill === 'object') {
    const merged = { ...(base.fill ?? DEFAULT_FILL) };
    for (const k of ['color', 'opacity']) {
      if (patch.fill[k] !== undefined && fieldProblem('Fill', k, patch.fill[k]) === null) merged[k] = k === 'color' ? parseColor(patch.fill[k]) : patch.fill[k];
    }
    out.fill = merged;
  }
  if (patch.stroke === null) out.stroke = null;
  else if (patch.stroke && typeof patch.stroke === 'object') {
    const merged = { ...(base.stroke ?? DEFAULT_STROKE) };
    for (const k of ['color', 'opacity', 'width', 'cap', 'join', 'miter', 'dash']) {
      const v = patch.stroke[k];
      if (v === undefined || fieldProblem('Stroke', k, v) !== null) continue;
      merged[k] = k === 'color' ? parseColor(v) : k === 'dash' ? cleanDash(v) : v;
    }
    out.stroke = { ...merged, dash: merged.dash ? [...merged.dash] : null };
  }
  return out;
}

/** The style with the stroke width and dash lengths multiplied by k (Scale Strokes). A new object. */
export function scaleStyle(style, k) {
  const out = normalizeStyle(style);
  if (out.stroke && isNum(k) && k > 0) {
    out.stroke.width *= k;
    if (out.stroke.dash) out.stroke.dash = out.stroke.dash.map((d) => d * k);
  }
  return out;
}

/** What is wrong with a stored style (not a patch), in plain words, or null when it is valid as it stands. */
export function styleProblem(style) {
  if (!style || typeof style !== 'object') return 'Style is missing';
  if (!isNum(style.opacity) || style.opacity < 0 || style.opacity > 1) return 'Style opacity must be a number from 0 to 1';
  if (style.fill !== null) {
    if (!style.fill || typeof style.fill !== 'object') return 'Fill must be null or an object';
    if (!/^#[0-9a-f]{6}$/.test(String(style.fill.color))) return `Fill color "${String(style.fill.color)}" is not #rrggbb`;
    const p = fieldProblem('Fill', 'opacity', style.fill.opacity);
    if (p) return p;
  }
  if (style.stroke !== null) {
    const s = style.stroke;
    if (!s || typeof s !== 'object') return 'Stroke must be null or an object';
    if (!/^#[0-9a-f]{6}$/.test(String(s.color))) return `Stroke color "${String(s.color)}" is not #rrggbb`;
    for (const k of ['opacity', 'width', 'cap', 'join', 'miter', 'dash']) {
      const p = fieldProblem('Stroke', k, s[k]);
      if (p) return p;
    }
    if (s.dash !== null && s.dash.length === 0) return 'Dashes must be null or a non-empty list';
  }
  return null;
}
