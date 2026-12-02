/**
 * What File > Export makes, apart from the dialogs: the artboards to choose from, the picture (PNG) and the words of the DXF report.
 * The files themselves are the core's (svg-export.js, dxf-export.js, pdf-export.js); only the PNG is made here, because it is a picture
 * of the window's own drawing code (renderDoc, src/app/render.js) on a canvas. Pure apart from the canvas: Node tests run the rest.
 *
 *   artboardsOf(doc)                              the artboards that can be exported ({ id, name, x, y, w, h })
 *   artboardLabel(ab, prefs)                      "Artboard 1 (11" x 8 1/2")"
 *   exportFileName(plainName, doc, artboardId)    "bracket.dxf", "bracket - Sheet 2.dxf" for the second of several artboards
 *   idsOnArtboard(doc, artboardId)                the objects that touch the artboard (ids), or null when there is only one artboard
 *   docOnArtboard(doc, artboardId)                the document with only those objects in it (for the PDF, which has no id list)
 *   pngSize(ab, ppi) / pngProblem(ab, ppi) / pngMatrix(ab, size)      the pixels, why they are too many, inches -> pixels
 *   defaultPpi(ab)                                the resolution the PNG dialog starts on: the largest of 300 / 150 / 72 pixels per inch that fits
 *   pdfPageProblem(ab, prefs)                     '' or the warning for a PDF page over 200 inches (14,400 points) on a side (sizes in the display unit)
 *   renderPngBytes(doc, { artboardId, ppi, background }, { makeCanvas })     -> Promise<Uint8Array> of a PNG that says its own ppi
 *   withDensity(pngBytes, ppi)                    the PNG with a pHYs chunk (the size it prints at)
 *   dxfSummary(report, { prefs, gapTol, scoped })  -> { rows: [[label, value]], notes: [{ severity, text }] }   scoped: only one artboard's objects were written
 */
import { renderDoc } from './render.js';
import { fmtLen } from './format.js';
import { safeFileName } from '../host.js';
import { itemBounds } from '../core/doc/model.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const commas = (n) => n.toLocaleString('en-US');

/** The artboards that can be written (a size above zero), in the document's order. */
export function artboardsOf(doc) {
  return (Array.isArray(doc?.artboards) ? doc.artboards : []).filter((a) => a && isNum(a.x) && isNum(a.y) && isNum(a.w) && isNum(a.h) && a.w > 0 && a.h > 0);
}

/** The artboard with that id, else the first. */
export function artboardOf(doc, id) {
  const boards = artboardsOf(doc);
  return boards.find((a) => a.id === id) || boards[0] || null;
}

/** "Artboard 1 (11" x 8 1/2")" for a list in a dialog. */
export function artboardLabel(ab, prefs) {
  return `${ab.name || 'Artboard'} (${fmtLen(ab.w, prefs)} x ${fmtLen(ab.h, prefs)})`;
}

/**
 * The Save dialog's starting name. `plainName` is the drawing's own ("bracket.dxf", from app.files.exportName); the second of several
 * artboards adds its name ("bracket - Sheet 2.dxf") so that two exports do not meet in one file.
 */
export function exportFileName(plainName, doc, artboardId) {
  const boards = artboardsOf(doc);
  const ab = boards.find((a) => a.id === artboardId);
  if (!(boards.length > 1 && ab && ab !== boards[0])) return plainName;
  const dot = plainName.lastIndexOf('.');
  const stem = dot > 0 ? plainName.slice(0, dot) : plainName;
  const ext = dot > 0 ? plainName.slice(dot) : '';
  return `${safeFileName(`${stem} - ${ab.name || 'Artboard'}`)}${ext}`;
}

/** Do the boxes [minx, miny, maxx, maxy] of an object and of an artboard touch (sharing an edge counts)? */
function touchesArtboard(box, ab) {
  const eps = 1e-9;
  return box[0] <= ab.x + ab.w + eps && box[2] >= ab.x - eps && box[1] <= ab.y + ab.h + eps && box[3] >= ab.y - eps;
}

/**
 * With several artboards a file holds what is on ONE of them: the top-level objects of the visible layers whose box touches the artboard
 * (a group counts as one object, and an object that reaches over the edge comes in whole). One artboard holds everything, so null (no
 * list: the exporters write every visible object). A plasma table cuts what the file holds, so a second sheet's parts must not be in the
 * first sheet's file.
 */
export function idsOnArtboard(doc, artboardId) {
  const boards = artboardsOf(doc);
  if (boards.length < 2) return null;
  const ab = artboardOf(doc, artboardId);
  const ids = [];
  for (const layer of doc.layers || []) {
    if (layer.visible === false) continue;
    for (const item of layer.items || []) {
      if (item.hidden) continue;
      const box = itemBounds(item);
      if (box && touchesArtboard(box, ab)) ids.push(item.id);
    }
  }
  return ids;
}

/** The document with only the objects of idsOnArtboard in its layers (the same document when there is one artboard). */
export function docOnArtboard(doc, artboardId) {
  const ids = idsOnArtboard(doc, artboardId);
  if (!ids) return doc;
  const keep = new Set(ids);
  return { ...doc, layers: doc.layers.map((layer) => ({ ...layer, items: layer.items.filter((it) => keep.has(it.id)) })) };
}

// ───────────────────────────── PDF ─────────────────────────────

/** The largest page, on a side, that every PDF reader can be expected to show: 200 inches = 14,400 points (the format's own implementation limit). The file is written whatever the size. */
export const PDF_READER_LIMIT_PT = 14400;

/**
 * '' when a PDF of this artboard opens everywhere, else the warning to show after the file is written (says what the limit is). The sizes are
 * written in the display unit, joined with " x " like the artboard list; the points are the PDF's own measure and are added in brackets (not
 * when the display unit is points). One problem of a list: the box around it says the file was saved ("bracket.pdf was saved, but:").
 */
export function pdfPageProblem(ab, prefs) {
  if (!ab || !isNum(ab.w) || !isNum(ab.h)) return '';
  const pt = (inches) => Math.round(inches * 72);
  if (pt(ab.w) <= PDF_READER_LIMIT_PT && pt(ab.h) <= PDF_READER_LIMIT_PT) return '';
  const points = prefs?.units === 'pt' ? () => '' : (text) => ` (${text} points)`;
  const limit = PDF_READER_LIMIT_PT / 72;
  return `The page is ${fmtLen(ab.w, prefs)} x ${fmtLen(ab.h, prefs)}${points(`${commas(pt(ab.w))} x ${commas(pt(ab.h))}`)}. Some PDF readers cannot show a page larger than ${fmtLen(limit, prefs)}${points(commas(PDF_READER_LIMIT_PT))} on a side.`;
}

// ───────────────────────────── PNG ─────────────────────────────

/** The most a canvas of this program is asked for: Chromium refuses sides above 16384 pixels and memory gives out long before 100 million pixels. */
export const PNG_LIMITS = Object.freeze({ side: 16384, pixels: 100_000_000, ppi: 2400 });
export const PNG_PRESETS = Object.freeze([
  { ppi: 72, note: 'screen' },
  { ppi: 150, note: 'draft print' },
  { ppi: 300, note: 'print' },
]);

/** The picture's size in pixels for an artboard at `ppi` pixels to the inch. */
export function pngSize(ab, ppi) {
  return { w: Math.max(1, Math.round(ab.w * ppi)), h: Math.max(1, Math.round(ab.h * ppi)) };
}

/** '' when the picture can be made, else why not, in words that say what to do (no full stop at the end: it is the dialog's error line). */
export function pngProblem(ab, ppi) {
  if (!isNum(ppi) || ppi < 1 || ppi > PNG_LIMITS.ppi) return `The resolution must be a whole number from 1 to ${commas(PNG_LIMITS.ppi)} pixels per inch`;
  const { w, h } = pngSize(ab, ppi);
  if (w > PNG_LIMITS.side || h > PNG_LIMITS.side) return `That picture would be ${commas(w)} x ${commas(h)} pixels. A side can be ${commas(PNG_LIMITS.side)} pixels at the most, so use a lower resolution`;
  if (w * h > PNG_LIMITS.pixels) return `That picture would be ${commas(w)} x ${commas(h)} pixels, ${commas(Math.round((w * h) / 1e6))} million in all. ${commas(PNG_LIMITS.pixels / 1e6)} million is the most, so use a lower resolution`;
  return '';
}

/**
 * The resolution the PNG dialog starts on for an artboard: the largest of the presets (300, 150, 72 pixels per inch) whose picture can be
 * made, so a small plate comes out at 300 and a 5' x 10' sheet at the best the limits allow. When even 72 is too big, 72 (the dialog then
 * says why, and a lower custom resolution is one click away).
 */
export function defaultPpi(ab) {
  const presets = PNG_PRESETS.map((p) => p.ppi).sort((a, b) => b - a);
  return presets.find((ppi) => !pngProblem(ab, ppi)) ?? presets.at(-1);
}

/** Document inches (Y up) -> picture pixels (Y down) for the artboard `ab` drawn on a canvas of `size`: [a, b, c, d, e, f]. */
export function pngMatrix(ab, size) {
  const sx = size.w / ab.w;
  const sy = size.h / ab.h;
  return [sx, 0, 0, -sy, 0 - ab.x * sx, size.h + ab.y * sy]; // (0 - x, not -x: an artboard at 0 must not give a negative zero)
}

function defaultCanvas(w, h) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * The PNG of one artboard: the drawing as the window paints it (fills, strokes, opacity, arcs as true arcs), the artboard's area only,
 * on a transparent or white ground. The file says how many pixels make an inch (see withDensity), so it opens at the size it was made for.
 *   background   'transparent' | 'white'
 * Rejects with a plain sentence when the picture is too big or the browser cannot make it.
 */
export async function renderPngBytes(doc, { artboardId, ppi = 300, background = 'transparent' } = {}, { makeCanvas = defaultCanvas } = {}) {
  const ab = artboardOf(doc, artboardId);
  if (!ab) throw new Error('There is no artboard to make a picture of');
  const problem = pngProblem(ab, ppi);
  if (problem) throw new Error(problem);
  const size = pngSize(ab, ppi);
  const canvas = makeCanvas(size.w, size.h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This computer could not make a picture that large. Use a lower resolution');
  if (background === 'white') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size.w, size.h);
  }
  const m = pngMatrix(ab, size);
  renderDoc(ctx, doc, { transform: m, pxPerIn: m[0] });
  const blob = typeof canvas.convertToBlob === 'function'
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('This computer could not make a picture that large. Use a lower resolution');
  return withDensity(new Uint8Array(await blob.arrayBuffer()), ppi);
}

// A PNG is a signature and chunks: length (4 bytes), type (4), data, CRC (4) of type + data.
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 of the bytes (the one PNG chunks carry). */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * The PNG with a pHYs chunk saying `ppi` pixels per inch (pixels per metre in the file), so that other programs open it at the size it was
 * made for. A pHYs the file already has is replaced; bytes that are not a PNG come back unchanged.
 */
export function withDensity(png, ppi) {
  const ok = png.length >= 33 && PNG_SIGNATURE.every((b, i) => png[i] === b);
  if (!ok || !isNum(ppi) || ppi <= 0) return png;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const type = (at) => String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
  const perMetre = Math.round(ppi / 0.0254);
  const chunk = new Uint8Array(21);
  const cv = new DataView(chunk.buffer);
  cv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // 'pHYs'
  cv.setUint32(8, perMetre);
  cv.setUint32(12, perMetre);
  chunk[16] = 1; // unit: the metre
  cv.setUint32(17, crc32(chunk.subarray(4, 17)));
  // after IHDR (the first chunk, 25 bytes with its framing), dropping any pHYs that was there
  const out = [png.subarray(0, 33), chunk];
  let at = 33;
  while (at + 12 <= png.length) {
    const len = view.getUint32(at);
    const end = at + 12 + len;
    if (end > png.length) {
      out.push(png.subarray(at));
      at = png.length;
      break;
    }
    if (type(at) !== 'pHYs') out.push(png.subarray(at, end));
    at = end;
  }
  if (at < png.length) out.push(png.subarray(at)); // a damaged tail stays as it was
  const total = out.reduce((n, p) => n + p.length, 0);
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const p of out) {
    bytes.set(p, o);
    o += p.length;
  }
  return bytes;
}

// ───────────────────────────── the DXF report ─────────────────────────────

const trimZeros = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);

/** A small distance (the error of a fitted curve) with the digits it needs: 0.0008", 0.0203 mm. */
export function fmtSmall(inches, prefs) {
  const v = isNum(inches) ? inches : 0;
  if (prefs?.units === 'mm') return `${trimZeros((v * 25.4).toFixed(4))} mm`;
  if (prefs?.units === 'pt') return `${trimZeros((v * 72).toFixed(3))} pt`;
  return `${trimZeros(v.toFixed(5))}"`;
}

/**
 * The report shown after a DXF is written: what is in the file, in the words of the shop. `rows` are label / value pairs (a part that is
 * not in the file is left out, except the outline counts and the gaps, where nought is the good news); `notes` are the things to look at.
 */
export function dxfSummary(report, { prefs = null, gapTol = null, scoped = false } = {}) {
  const e = report?.entities || {};
  const rows = [];
  const add = (label, value) => rows.push([label, String(value)]);
  if (e.CIRCLE) add('Circles', e.CIRCLE);
  if (e.ARC) add('Arcs', e.ARC);
  if (e.LINE) add('Lines', e.LINE);
  if (e.POLYLINE) add('Polylines', e.POLYLINE);
  if (e.LWPOLYLINE) add('Light polylines', e.LWPOLYLINE);
  add('Closed outlines', report?.closedContours ?? 0);
  add('Open outlines', report?.openContours ?? 0);
  add('Gaps closed', report?.closedGaps ?? 0);
  if (report?.fittedCubics) {
    add('Curves cut into arcs and lines', report.fittedCubics);
    add('Largest curve deviation', fmtSmall(report.maxDeviation, prefs));
  }
  const notes = [];
  if (!report?.contours) {
    notes.push({
      severity: 'Note',
      text: scoped
        ? 'The file is empty: no visible object touches this artboard. Hidden layers and hidden objects are not exported.'
        : 'The file is empty: the drawing has no visible paths. Hidden layers and hidden objects are not exported.',
    });
  }
  if (report?.openContours) {
    const n = report.openContours;
    notes.push({
      severity: 'Note',
      text: `${n === 1 ? '1 outline is' : `${n} outlines are`} open: lines, not closed parts. Most cutting programs will not cut an open outline as a part. Close ${n === 1 ? 'it' : 'them'} with Object > Path > Close${gapTol === null ? '' : `, or raise Close gaps under (now ${fmtLen(gapTol, prefs)})`} and export again.`,
    });
  }
  for (const w of report?.warnings || []) notes.push({ severity: 'Warning', text: String(w) });
  return { rows, notes };
}
