// L3 · PDF writer: one artboard becomes one page, for printing and for sending a picture of the drawing to someone. The page is
// the artboard in points (72 to the inch), the drawing sits on it exactly as in the document (both are Y up, so nothing is
// turned over), paths are painted in the document's order (layers bottom to top, hidden things left out). PDF has no arcs, so
// an arc is cut into cubic curves of at most 30 degrees each (radial error under 4e-7 of the radius); the cutting is
// arcToCubics of the core. For the machine, the DXF (dxf-export.js) is the file with true arcs; this one is a picture.
// Test: test/io-pdf.test.mjs reads the files with pdf.js, pikepdf and qpdf and draws them with poppler.
//
//   exportPDF(doc, { artboardId, date }) -> Promise<Uint8Array>     artboardId: which artboard (default the first); date: the
//                                                                    creation date written in the file (default now)
//   minimalPDF()                         -> Uint8Array              the empty one-inch page exportPDF falls back on
//
// What is written for a path: fill (nonzero or even-odd rule) and stroke (width, cap, join, miter limit, dashes) as two separate
// paint operations, the stroke over the fill, as SVG does; colours in DeviceRGB; opacities as graphics states (fill opacity and
// stroke opacity of the style, and the item's own opacity). An item with both a fill and a stroke and an opacity below 1 is
// painted as a transparency group, so that the opacity covers the item as one picture (the stroke does not let the fill show
// through) exactly as `opacity` of an SVG element does. Never rejects: whatever the document looks like, the answer is a valid PDF.

import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import SVG from '../../data/svg.json' with { type: 'json' };
import { arcToCubics } from '../geom/arc.js';

const P = SVG.pdf;
const PT = P.ptPerIn;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPt = (p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]);
const isObj = (v) => v !== null && typeof v === 'object';

/** A number as short decimal text: at most `decimals` places, no exponent (toFixed gives one from 1e21 up: beyond MAX, the end of the page's world, a number is cut), no trailing zeros, no "-0". */
function n(x, decimals = P.decimals) {
  if (!isNum(x)) return '0';
  let s = Math.min(P.maxCoordinate, Math.max(-P.maxCoordinate, x)).toFixed(decimals);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' || s === '' ? '0' : s;
}

/** Opacity as a number from 0 to 1 (anything else is 1: fully opaque). */
const alphaOf = (v) => (isNum(v) ? Math.min(1, Math.max(0, v)) : 1);

/** '#rrggbb' (or '#rgb') as the three components of DeviceRGB, from 0 to 1, in text; black for anything else. */
function rgbText(color) {
  let h = typeof color === 'string' ? color.trim().toLowerCase() : '';
  if (/^#[0-9a-f]{3}$/.test(h)) h = `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}`;
  if (!/^#[0-9a-f]{6}$/.test(h)) return '0 0 0';
  return [1, 3, 5].map((i) => n(parseInt(h.slice(i, i + 2), 16) / 255)).join(' ');
}

// ───────────────────────────── paths ─────────────────────────────

/**
 * The path-construction operators of subpaths in page points. A subpath with a number that is not finite is left out. A closed
 * subpath ends with `h`; its last straight line, when it only runs back to the start, is left to `h` (a closed contour
 * joins at its start like any other corner). Returns '' when nothing could be written.
 */
function pathText(subpaths, X, Y) {
  const out = [];
  for (const sp of Array.isArray(subpaths) ? subpaths : []) {
    if (!isObj(sp) || !isPt(sp.start) || !Array.isArray(sp.segs) || !sp.segs.length) continue;
    const ok = sp.segs.every((s) => isObj(s) && (s.k === 'L' ? isPt(s.p) : s.k === 'A' ? isPt(s.p) && isNum(s.b) : s.k === 'C' ? isPt(s.c1) && isPt(s.c2) && isPt(s.p) : false));
    if (!ok) continue;
    const pt = (p) => `${n(X(p[0]))} ${n(Y(p[1]))}`;
    let segs = sp.segs;
    const last = segs[segs.length - 1];
    if (sp.closed && last.k === 'L' && last.p[0] === sp.start[0] && last.p[1] === sp.start[1]) segs = segs.slice(0, -1);
    let d = `${pt(sp.start)} m\n`;
    let at = sp.start;
    let drawn = 0;
    for (const s of segs) {
      if (s.k === 'L') {
        d += `${pt(s.p)} l\n`;
        drawn++;
      } else if (s.k === 'C') {
        d += `${pt(s.c1)} ${pt(s.c2)} ${pt(s.p)} c\n`;
        drawn++;
      } else if (Math.abs(s.b) < 1e-12) {
        d += `${pt(s.p)} l\n`;
        drawn++;
      } else if (s.p[0] !== at[0] || s.p[1] !== at[1]) {
        for (const c of arcToCubics(at, s.p, s.b, P.maxSweep)) {
          d += `${pt(c.c1)} ${pt(c.c2)} ${pt(c.p)} c\n`;
          drawn++;
        }
      }
      at = s.p;
    }
    if (!drawn) continue; // a lone move (an arc from a point to itself, a closed contour that only runs back to its start) paints nothing
    if (sp.closed) d += 'h\n';
    out.push(d);
  }
  return out.join('');
}

// ───────────────────────────── painting ─────────────────────────────

const CAPS = { butt: 0, round: 1, square: 2 };
const JOINS = { miter: 0, round: 1, bevel: 2 };

/** The stroke state operators (width, cap, join, miter limit, dash) in text; '' when the stroke is not drawable. */
function strokeState(s) {
  const width = n((isNum(s.width) ? s.width : 1 / PT) * PT);
  if (width === '0') return ''; // a width of 0 would be PDF's hairline: a stroke too thin to see is no stroke
  let dash = '[] 0 d';
  if (Array.isArray(s.dash) && s.dash.length && s.dash.every((v) => isNum(v) && v >= 0)) {
    // an odd list is used twice over (the rule of SVG and of PDF alike, written out so that every reader agrees)
    const list = (s.dash.length % 2 ? [...s.dash, ...s.dash] : s.dash).map((v) => n(v * PT));
    if (list.some((v) => v !== '0')) dash = `[${list.join(' ')}] 0 d`; // all zeros: a solid line (PDF calls it an error)
  }
  const cap = CAPS[s.cap] ?? 0;
  const join = JOINS[s.join] ?? 0;
  const miter = isNum(s.miter) ? Math.max(1, s.miter) : 10;
  return `${width} w ${cap} J ${join} j ${n(miter)} M ${dash}\n`;
}

/**
 * Everything that paints one path item. `gs(ca, CA)` hands back the name of a graphics state with those alphas, `group(content)`
 * the name of a transparency group form holding that content.
 */
function itemText(item, X, Y, gs, group) {
  const style = isObj(item.style) ? item.style : {};
  const f = isObj(style.fill) ? style.fill : null;
  const s = isObj(style.stroke) ? style.stroke : null;
  const body = pathText(item.subpaths, X, Y);
  if (!body) return '';
  const stroking = s ? strokeState(s) : '';
  if (!f && !stroking) return '';
  const opacity = alphaOf(style.opacity);
  const fa = f ? alphaOf(f.opacity) : 1;
  const sa = s ? alphaOf(s.opacity) : 1;
  // the paint operations at the alphas given (the item's own opacity is applied outside, by the group, or here). `explicit`: the
  // alphas are always written, 1 included, so that a reader that lets a group inherit the alpha of the page still gets it right
  const paint = (extra, explicit) => {
    let t = '';
    if (f) {
      const a = fa * extra;
      if (a < 1 || explicit) t += `/${gs(a, 1)} gs\n`;
      t += `${rgbText(f.color)} rg\n${body}${item.fillRule === 'evenodd' ? 'f*' : 'f'}\n`;
    }
    if (stroking) {
      const a = sa * extra;
      if (a < 1 || explicit) t += `/${gs(1, a)} gs\n`;
      t += `${rgbText(s.color)} RG\n${stroking}${body}S\n`;
    }
    return t;
  };
  if (f && stroking && opacity < 1) {
    // one picture made of fill and stroke, then made transparent as a whole
    const name = group(paint(1, true));
    return `q\n/${gs(opacity, opacity)} gs\n/${name} Do\nQ\n`;
  }
  return `q\n${paint(opacity, false)}Q\n`;
}

// ───────────────────────────── the file ─────────────────────────────

/** An empty one-inch page, written by hand: what comes out when even the library fails. */
export function minimalPDF() {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PT} ${PT}] >>`,
  ];
  let text = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(text.length);
    text += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = text.length;
  text += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  text += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(text);
}

async function build(d, o) {
  const boards = Array.isArray(d.artboards) ? d.artboards.filter((a) => isObj(a) && isNum(a.x) && isNum(a.y) && isNum(a.w) && isNum(a.h) && a.w > 0 && a.h > 0) : [];
  const ab = boards.find((a) => a.id === o.artboardId) || boards[0] || { x: 0, y: 0, w: 1, h: 1, name: '' };
  const W = ab.w * PT;
  const H = ab.h * PT;
  const X = (x) => (x - ab.x) * PT;
  const Y = (y) => (y - ab.y) * PT;

  // graphics states and transparency groups are collected while the page is written, and filed afterwards
  const states = new Map(); // 'ca|CA' -> { name, ca, CA }
  const gs = (ca, CA) => {
    const key = `${n(ca)}|${n(CA)}`;
    let e = states.get(key);
    if (!e) {
      e = { name: `G${states.size}`, ca: Number(n(ca)), CA: Number(n(CA)) };
      states.set(key, e);
    }
    return e.name;
  };
  const groups = []; // { name, text }
  const group = (text) => {
    const name = `T${groups.length}`;
    groups.push({ name, text });
    return name;
  };

  const parts = [];
  const walk = (items) => {
    for (const item of Array.isArray(items) ? items : []) {
      if (!isObj(item) || item.hidden === true) continue;
      if (item.type === 'group') walk(item.items);
      else if (item.type === 'path') parts.push(itemText(item, X, Y, gs, group));
    }
  };
  try {
    for (const layer of Array.isArray(d.layers) ? d.layers : []) {
      if (!isObj(layer) || layer.visible === false) continue;
      walk(layer.items);
    }
  } catch (err) {
    // a drawing that cannot be walked (groups nested beyond the stack): the page is still the artboard's, left empty
    parts.length = 0;
    groups.length = 0;
    states.clear();
  }

  const pdf = await PDFDocument.create({ updateMetadata: false });
  const date = o.date instanceof Date && Number.isFinite(o.date.getTime()) ? o.date : new Date();
  pdf.setProducer(P.producer);
  pdf.setCreator(P.producer);
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  if (typeof ab.name === 'string' && ab.name) pdf.setTitle(ab.name);
  const page = pdf.addPage([W, H]);
  const ctx = pdf.context;

  const extGState = ctx.obj({});
  for (const e of states.values()) extGState.set(PDFName.of(e.name), ctx.register(ctx.obj({ Type: 'ExtGState', ca: e.ca, CA: e.CA })));
  const xObject = ctx.obj({});
  for (const g of groups) {
    const form = ctx.flateStream(g.text, {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, W, H],
      Group: { S: 'Transparency', CS: 'DeviceRGB', I: true, K: false },
      Resources: { ExtGState: extGState },
    });
    xObject.set(PDFName.of(g.name), ctx.register(form));
  }
  const resources = ctx.obj({ ExtGState: extGState });
  if (groups.length) resources.set(PDFName.of('XObject'), xObject);
  page.node.set(PDFName.of('Resources'), resources);
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(parts.join(''))));
  return pdf.save({ useObjectStreams: false });
}

/**
 * The PDF of one artboard of the document. Never rejects.
 * @param {object} doc
 * @param {{ artboardId?: string, date?: Date }} [opts]
 * @returns {Promise<Uint8Array>}
 */
export async function exportPDF(doc, opts = {}) {
  try {
    return await build(isObj(doc) ? doc : {}, isObj(opts) ? opts : {});
  } catch (err) {
    try {
      return await build({}, {});
    } catch (err2) {
      return minimalPDF();
    }
  }
}
