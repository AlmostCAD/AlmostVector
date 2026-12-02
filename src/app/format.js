/**
 * Words and numbers as the program shows them (status bar, rulers, panels, dialogs). Pure: Node tests run these.
 * Lengths and coordinates always go through core/units.js, so a unit or coordinate-style setting changes every place at once.
 */
import { formatLength, formatPt, formatAngle, toDisplay } from '../core/units.js';
import { topLevelIds } from '../core/doc/model.js';
import { findById } from './docindex.js';

/** inches -> text in the display unit: `3 1/8"`, `79.375 mm` */
export const fmtLen = (inches, prefs) => formatLength(inches, { units: prefs?.units || 'frac' });

/** A document point -> ['3 1/8"', '4 1/2"'] read from the artboard's origin in the coordinate style of the preferences. */
export function fmtCoord(pt, artboard, prefs) {
  const [x, y] = toDisplay(pt, artboard, prefs);
  return [fmtLen(x, prefs), fmtLen(y, prefs)];
}

/** The finest fraction the pointer readout shows in fraction units (1/64 in), and the finest step in decimals before it grows with the zoom. */
const POINTER_DENOM = 64;
const PT_PER_IN = 72;

/**
 * Where the pointer is, for the status bar: rounded to what the screen can tell apart at this zoom, so a free pointer reads
 * `2 3/64"` or `2.014"` and not a long tail of digits. `zoom` is the view's zoom (1 = 100%). Fractions round to 1/64 until a
 * screen pixel is finer than 1/256 in (zoom beyond 350%), then the reading turns to decimals that grow a digit per tenfold.
 */
export function fmtPointer(pt, artboard, prefs, zoom = 1) {
  const [x, y] = toDisplay(pt, artboard, prefs);
  const px = 1 / (PT_PER_IN * Math.max(zoom, 1e-6)); // one screen pixel, in inches
  const units = prefs?.units || 'frac';
  const one = (v) => {
    if (units === 'frac' && px >= 1 / (POINTER_DENOM * 4)) return formatLength(Math.round(v * POINTER_DENOM) / POINTER_DENOM, { units: 'frac', denom: POINTER_DENOM });
    const perUnit = units === 'mm' ? 25.4 : units === 'pt' ? PT_PER_IN : 1;
    const places = Math.max(units === 'mm' || units === 'pt' ? 1 : 4, Math.ceil(-Math.log10(px * perUnit)) + 1);
    return formatLength(v, { units: units === 'frac' ? 'dec' : units, places: Math.min(6, places) });
  };
  return [one(x), one(y)];
}

export const fmtWeight = (inches) => formatPt(inches);
export const fmtAngle = (radians) => formatAngle(radians, { places: 2 });

const SHAPE_NAMES = { rect: 'Rectangle', ellipse: 'Ellipse', polygon: 'Polygon', star: 'Star', line: 'Line' };

/** What an object is called in lists and notes: its own name, else what it is ("Rectangle", "Group", "Compound path", "Path"). */
export function itemLabel(item) {
  if (item.name) return item.name;
  if (item.type === 'group') return 'Group';
  if (item.shape && SHAPE_NAMES[item.shape.kind]) return SHAPE_NAMES[item.shape.kind];
  return item.subpaths && item.subpaths.length > 1 ? 'Compound path' : 'Path';
}

/** "1 path", "2 paths", "1 group", "3 groups", "2 objects" (paths and groups together), "Nothing selected". */
export function selectionSummary(doc, selection) {
  const anchorCount = Object.values(selection?.anchors || {}).reduce((n, list) => n + list.length, 0);
  if (anchorCount) return `${anchorCount} ${anchorCount === 1 ? 'anchor' : 'anchors'}`;
  const ids = topLevelIds(doc, selection?.items || []);
  if (!ids.length) return 'Nothing selected';
  let paths = 0;
  let groups = 0;
  for (const id of ids) {
    const f = findById(doc, id);
    if (!f) continue;
    if (f.item.type === 'group') groups++;
    else paths++;
  }
  if (groups === 0) return `${paths} ${paths === 1 ? 'path' : 'paths'}`;
  if (paths === 0) return `${groups} ${groups === 1 ? 'group' : 'groups'}`;
  const n = paths + groups;
  return `${n} objects`;
}

/** A file's name without its folder: `C:\Jobs\bracket.jdv` -> `bracket.jdv`. */
export const baseName = (p) => String(p ?? '').split(/[\\/]/).pop();

/** `bracket.jdv` -> `bracket` (only a .jdv ending is taken off). */
export const stripJdv = (name) => String(name ?? '').replace(/\.jdv$/i, '');

/** The first path-like text of a message (for toasts): a long list is cut with "and N more". */
export function listWords(items, max = 3) {
  const a = [...items];
  if (a.length <= max) return a.join(', ');
  return `${a.slice(0, max).join(', ')} and ${a.length - max} more`;
}

/** What went wrong, as the sentence to show: a thrown error's message, else whatever was thrown, as text. */
export const errorText = (err) => (err && err.message ? String(err.message) : String(err));

/** A message as a toast or a status line wants it: no full stop at the end ("Could not read it." -> "Could not read it"); an ellipsis stays. */
export const noStop = (text) => String(text ?? '').replace(/\s+$/, '').replace(/(?<!\.)\.$/, '');
