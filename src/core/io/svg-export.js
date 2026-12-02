// L3 · SVG writer. The document is Y up in inches; SVG is Y down: every point is flipped about the artboard, and the sweep
// flag of every arc is worked out for that flip (a counter-clockwise arc of the document is sweep-flag 0 in the file: the
// flip turns it clockwise in the numbers, the picture stays the same). Test: test/io-svg.test.mjs renders the files with
// resvg and checks the pixels.
//
//   exportSVG(doc, { artboardId, ids })  -> SVG text of one artboard (the first when artboardId is missing)
//   itemsToSVG(doc, ids)                 -> SVG text sized to the bounds of those items (what Copy puts on the clipboard); the items
//                                           stand on the page by themselves, in paint order, with no layer wrappers
//
// The page: viewBox in points ("0 0 W H", 72 points to an inch), width and height in inches. Layers are
// <g id="L1" data-name="Layer 1">, groups <g>, paths <path>. Arcs are exact elliptical-arc commands "A r r 0 large sweep x y",
// cubics C, lines L, a closed contour ends with Z. Fill, stroke, stroke-width (points), caps, joins, miter limit, dashes,
// opacities and fill-rule are attributes of the path. Hidden items and hidden layers are left out.
//
// Numbers keep 9 decimals (points; the page size in inches keeps 12): an arc that is nearly a half circle is only as accurate as its end points and radius, and
// the reader (svg-import.js) takes a radius within 1e-9 of half the chord as a half circle.
// Never throws: a contour with bad numbers is left out.

import SVG from '../../data/svg.json' with { type: 'json' };
import { visualBounds } from '../doc/model.js';

const X = SVG.export;
const PT = X.ptPerIn;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPt = (p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]);

/** A number as short decimal text: at most `decimals` places, no trailing zeros, no "-0" (from 1e21 up an exponent, as SVG numbers may have). */
function num(x, decimals = X.decimals) {
  if (!isNum(x)) return '0';
  // toFixed turns to exponent notation from 1e21 up, and the zero trimming below would eat the exponent's zeros ("1.5e+30" -> "1.5e+3")
  if (Math.abs(x) >= 1e21) return String(x);
  let s = x.toFixed(decimals);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' || s === '' ? '0' : s;
}

/** Text safe inside a double-quoted XML attribute (characters XML cannot hold are dropped). */
function esc(v) {
  return String(v)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** An id the file can hold (letters, digits, "_", "-", "."; starting with a letter or "_"). */
function xmlId(id) {
  const s = String(id ?? '').replace(/[^A-Za-z0-9_.-]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : s ? `i${s}` : '';
}

/**
 * The path data of subpaths. `px(x)` / `py(y)` map document inches to points on the page. Returns '' when nothing could be
 * written. A subpath with a non-finite number is left out.
 */
function pathData(subpaths, px, py) {
  const parts = [];
  for (const sp of subpaths || []) {
    if (!sp || !isPt(sp.start) || !Array.isArray(sp.segs)) continue;
    const ok = sp.segs.every((s) => s && (s.k === 'L' ? isPt(s.p) : s.k === 'A' ? isPt(s.p) && isNum(s.b) : s.k === 'C' ? isPt(s.c1) && isPt(s.c2) && isPt(s.p) : false));
    if (!ok) continue;
    const pt = (p) => `${num(px(p[0]))} ${num(py(p[1]))}`;
    let segs = sp.segs;
    // a closed contour that ends with a straight line back to its start: Z draws that line
    if (sp.closed && segs.length && segs[segs.length - 1].k === 'L' && segs[segs.length - 1].p[0] === sp.start[0] && segs[segs.length - 1].p[1] === sp.start[1]) segs = segs.slice(0, -1);
    let d = `M${pt(sp.start)}`;
    let p0 = sp.start;
    for (const s of segs) {
      if (s.k === 'L') d += `L${pt(s.p)}`;
      else if (s.k === 'C') d += `C${pt(s.c1)} ${pt(s.c2)} ${pt(s.p)}`;
      else if (Math.abs(s.b) < 1e-12) d += `L${pt(s.p)}`;
      else {
        const dist = Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
        if (dist > 0) {
          const r = (dist * (1 + s.b * s.b)) / (4 * Math.abs(s.b)); // inches
          const large = Math.abs(s.b) > 1 ? 1 : 0; // more than a half circle
          const sweep = s.b > 0 ? 0 : 1; // the Y flip turns the document's counter-clockwise (b > 0) into sweep-flag 0
          d += `A${num(r * PT)} ${num(r * PT)} 0 ${large} ${sweep} ${pt(s.p)}`;
        }
      }
      p0 = s.p;
    }
    if (sp.closed) d += 'Z';
    parts.push(d);
  }
  return parts.join('');
}

/** A colour the file can hold: #rrggbb as it is, anything else (a damaged document) black. */
const colorOf = (c) => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : '#000000');

/** The presentation attributes of a path item's style, as ' fill="..." stroke="..."' text. */
function paintAttrs(item) {
  const st = item.style && typeof item.style === 'object' ? item.style : {};
  let a = '';
  const f = st.fill;
  if (f && typeof f === 'object') {
    a += ` fill="${colorOf(f.color)}"`;
    if (item.fillRule === 'evenodd') a += ' fill-rule="evenodd"';
    if (isNum(f.opacity) && f.opacity < 1) a += ` fill-opacity="${num(f.opacity)}"`;
  } else a += ' fill="none"';
  const s = st.stroke;
  if (s && typeof s === 'object') {
    a += ` stroke="${colorOf(s.color)}"`;
    a += ` stroke-width="${num((isNum(s.width) ? s.width : 1 / 72) * PT)}"`;
    if (isNum(s.opacity) && s.opacity < 1) a += ` stroke-opacity="${num(s.opacity)}"`;
    if (s.cap && s.cap !== 'butt') a += ` stroke-linecap="${esc(s.cap)}"`;
    if (s.join && s.join !== 'miter') a += ` stroke-linejoin="${esc(s.join)}"`;
    if (isNum(s.miter) && s.miter !== 4) a += ` stroke-miterlimit="${num(s.miter)}"`; // the file's default is 4, the document's 10
    if (Array.isArray(s.dash) && s.dash.length && s.dash.every((v) => isNum(v) && v >= 0)) a += ` stroke-dasharray="${s.dash.map((v) => num(v * PT)).join(' ')}"`;
  }
  if (isNum(st.opacity) && st.opacity < 1) a += ` opacity="${num(st.opacity)}"`;
  return a;
}

const nameAttr = (item) => (typeof item.name === 'string' && item.name ? ` data-name="${esc(item.name)}"` : '');
const idAttr = (item) => {
  const id = xmlId(item.id);
  return id ? ` id="${esc(id)}"` : '';
};

/**
 * The lines of SVG for a list of items. `listed`: an ancestor group is in the id list, or there is no id list.
 * Returns an array of text lines (already indented by `depth`).
 */
function itemLines(items, listed, ids, px, py, depth) {
  const out = [];
  const pad = ' '.repeat(depth);
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== 'object' || item.hidden === true) continue;
    const here = !ids || listed || ids.has(item.id);
    if (item.type === 'group') {
      if (here) {
        const inner = itemLines(item.items, true, ids, px, py, depth + 1);
        if (inner.length) out.push(`${pad}<g${idAttr(item)}${nameAttr(item)}>`, ...inner, `${pad}</g>`);
      } else out.push(...itemLines(item.items, false, ids, px, py, depth));
    } else if (item.type === 'path' && here) {
      const d = pathData(item.subpaths, px, py);
      if (d) out.push(`${pad}<path${idAttr(item)}${nameAttr(item)} d="${d}"${paintAttrs(item)}/>`);
    }
  }
  return out;
}

// the page size in inches has more places than the points of the view box (12 against 9): an inch is 72 points, so the two
// then agree to 1e-12 and a reader that fits the view box into the page (preserveAspectRatio meet) has nothing to centre
function pageHead(w, h) {
  return [`<?xml version="1.0" encoding="UTF-8"?>`, `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w, X.pageDecimals)}in" height="${num(h, X.pageDecimals)}in" viewBox="0 0 ${num(w * PT)} ${num(h * PT)}">`];
}

const idSet = (ids) => (Array.isArray(ids) ? new Set(ids) : ids instanceof Set ? ids : null);

/**
 * The page of one artboard. `flat`: no layer wrappers, just the items (bottom layer first), as the clipboard wants them: pasted
 * into another program the items should arrive as themselves, not inside a group named after a layer.
 */
function writePage(d, o, flat) {
  const boards = Array.isArray(d.artboards) ? d.artboards.filter((a) => a && isNum(a.x) && isNum(a.y) && isNum(a.w) && isNum(a.h) && a.w > 0 && a.h > 0) : [];
  const ab = boards.find((a) => a.id === o.artboardId) || boards[0] || { x: 0, y: 0, w: 1, h: 1 };
  const px = (x) => (x - ab.x) * PT;
  const py = (y) => (ab.y + ab.h - y) * PT;
  const ids = idSet(o.ids);
  const lines = pageHead(ab.w, ab.h);
  for (const layer of Array.isArray(d.layers) ? d.layers : []) {
    if (!layer || typeof layer !== 'object' || layer.visible === false) continue;
    const inner = itemLines(layer.items, false, ids, px, py, flat ? 1 : 2);
    if (flat) {
      lines.push(...inner);
      continue;
    }
    if (ids && !inner.length) continue;
    const head = ` <g${idAttr(layer)}${typeof layer.name === 'string' ? ` data-name="${esc(layer.name)}"` : ''}`;
    if (inner.length) lines.push(`${head}>`, ...inner, ' </g>');
    else lines.push(`${head}/>`);
  }
  lines.push('</svg>', '');
  return lines.join('\n');
}

/**
 * SVG text for one artboard of the document. Never throws.
 * @param {object} doc
 * @param {{ artboardId?: string, ids?: string[] }} [opts] artboardId: which artboard (default the first); ids: only these items
 *   (and everything inside the groups listed)
 * @returns {string}
 */
export function exportSVG(doc, opts = {}) {
  try {
    return writePage(doc && typeof doc === 'object' ? doc : {}, opts && typeof opts === 'object' ? opts : {}, false);
  } catch (err) {
    return `${pageHead(1, 1).join('\n')}\n</svg>\n`;
  }
}

/**
 * SVG text sized to the bounds of the listed items, stroke included (what Copy puts on the clipboard): the page starts at the
 * top left of the items, and the items stand on it in paint order without layer wrappers (a group stays a group). An id list
 * that finds nothing gives an empty 1 x 1 inch page. Never throws.
 * @param {object} doc
 * @param {string[]} ids the items to write (a group takes everything inside it)
 * @returns {string}
 */
export function itemsToSVG(doc, ids) {
  try {
    const d = doc && typeof doc === 'object' ? doc : {};
    const wanted = idSet(ids) ?? new Set();
    // the items that will be written, to size the page
    let box = null;
    const grow = (b) => {
      if (b && b.every(isNum)) box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b;
    };
    const find = (items, listed) => {
      for (const item of Array.isArray(items) ? items : []) {
        if (!item || typeof item !== 'object' || item.hidden === true) continue;
        const here = listed || wanted.has(item.id);
        if (item.type === 'group' && !here) find(item.items, false);
        else if (here) {
          try {
            grow(visualBounds(item));
          } catch (err) {
            // an item with bad numbers has no bounds: it will be left out of the file too
          }
        }
      }
    };
    for (const layer of Array.isArray(d.layers) ? d.layers : []) if (layer && layer.visible !== false) find(layer.items, false);
    if (!box) return `${pageHead(1, 1).join('\n')}\n</svg>\n`;
    const w = Math.max(box[2] - box[0], 1 / PT);
    const h = Math.max(box[3] - box[1], 1 / PT);
    return writePage({ ...d, artboards: [{ id: 'items', name: 'Items', x: box[0], y: box[1], w, h }] }, { artboardId: 'items', ids: [...wanted] }, true);
  } catch (err) {
    return `${pageHead(1, 1).join('\n')}\n</svg>\n`;
  }
}
