// L3 · SVG reader. Paths, rectangles, circles, ellipses, lines, polylines and polygons come in as path items in document
// inches, Y up (the SVG's top left corner is at (0, size.h)). Circles and circular arcs stay true arcs (A segments); a circle
// that another program drew as four cubics is recognised as a circle too (recognizeArcs).
//
//   importSVG(text, { recognizeArcs = true }) -> { items, warnings, size: { w, h } }       size in inches
//   openSVGAsDoc(text, opts)                  -> { doc, warnings }                          a new document the size of the page
//
// text may be a string or the raw bytes. Never throws: a file that cannot be read gives no items and a plain-words warning.
// openSVGAsDoc answers doc null (as parseJdv does) when nothing at all came in; the first warning then says why. That is
// the shape the app's file readers want: app.readers.set('svg', async (bytes) => openSVGAsDoc(bytes)).
//
// What is read: path (all commands, absolute and relative, implicit repeats, S and T reflections, Q as cubic, elliptical arcs:
// circular ones that stay circular under the file's transform are A segments, the others cubics), rect (equal rx and ry give
// corner arcs), circle (two half arcs), ellipse, line, polyline, polygon; nested svg and g; use with defs, symbol and svg;
// transform (matrix, translate, scale, rotate, skewX, skewY, nested); presentation attributes, style="", simple <style> rules
// (type, class, id, attribute selectors, descendant and child combinators); inheritance; display:none and visibility:hidden;
// colours (hex, rgb(), hsl(), the 148 CSS names, currentColor, none); lengths in px, pt, pc, in, mm, cm, q, em, ex and %.
// Left out and counted in the warnings: text, image, foreignObject and the like; clip-path, mask and filter on a shape are
// ignored; a gradient or pattern becomes one flat color.
//
// Layers: in openSVGAsDoc a top level <g> that has data-name (or a layer mark) is a layer of the new document, named by it.
// importSVG keeps every <g> as a group item.

import { XMLParser } from 'fast-xml-parser';
import SVG from '../../data/svg.json' with { type: 'json' };
import { createDoc, makePath, makeGroup, transformItem, itemBounds, LAYER_COLORS } from '../doc/model.js';
import { mul, translate, meanScale, isSimilarity } from '../geom/mat.js';
import { transformSubpath, circleOf, subpathBounds } from '../geom/path.js';
import { recognizeArcs as findArcs } from '../geom/arcfit.js';

const CFG = SVG.import;
const CSS_COLORS = SVG.colors;
const SVG_NS = 'http://www.w3.org/2000/svg';
const PX_PER_IN = 96;

/** The numbers the reader works with (src/data/svg.json "import"). */
export const SVG_IMPORT_DEFAULTS = Object.freeze({ ...CFG });

const TAU = Math.PI * 2;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const cp = (p) => [p[0], p[1]];
/** The value of a namespaced attribute by its local name, whatever the prefix an editor gave it (ed:label -> 'label'). */
const prefixedAttr = (el, local) => {
  for (const k of Object.keys(el.attrs)) if (k.endsWith(':' + local) && !k.startsWith('xmlns:') && !k.startsWith('xlink:')) return el.attrs[k];
  return undefined;
};

// ───────────────────────────── text in, XML tree ─────────────────────────────

/** The text of a string or of bytes (UTF-8, or UTF-16 with a byte order mark). null for anything else. */
function textOf(input) {
  if (typeof input === 'string') return input;
  let bytes = null;
  if (input instanceof Uint8Array) bytes = input;
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
  else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (!bytes) return null;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  return new TextDecoder('utf-8').decode(bytes);
}

function makeParser(entities) {
  return new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    allowBooleanAttributes: true,
    parseAttributeValue: false,
    parseTagValue: false,
    trimValues: false,
    ignoreDeclaration: true,
    ignorePiTags: true,
    htmlEntities: false,
    maxNestedTags: CFG.maxDepth + 50, // the reader itself cuts at maxDepth, with a warning
    processEntities: entities ? { enabled: true, maxEntitySize: 20000, maxTotalExpansions: 2000, maxExpandedLength: 400000, maxEntityCount: 200 } : false,
  });
}

/** Parses XML text; on a failure tries again without entities and without the DOCTYPE. Returns the parser's node list, or throws. */
function parseXml(text) {
  try {
    return makeParser(true).parse(text);
  } catch (err) {
    const plain = text.replace(/<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>/i, '');
    return makeParser(false).parse(plain);
  }
}

/**
 * The parser's node list as a tree of elements { tag, svg, attrs, children, text, parent, depth }. `tag` is the local name,
 * `svg` is true for elements of the SVG namespace (no prefix counts as SVG unless a default namespace says otherwise).
 * Iterative, so a deeply nested file cannot overflow the stack; deeper than maxDepth is cut off.
 */
function buildTree(nodes, st) {
  const roots = [];
  const baseScope = Object.create(null);
  const stack = [{ nodes, i: 0, parent: null, scope: baseScope, depth: 0 }];
  while (stack.length) {
    const top = stack[stack.length - 1];
    if (top.i >= top.nodes.length) {
      stack.pop();
      continue;
    }
    const node = top.nodes[top.i++];
    if (!node || typeof node !== 'object') continue;
    const key = Object.keys(node).find((k) => k !== ':@');
    if (key === undefined) continue;
    if (key === '#text') {
      const kids = node['#text'];
      if (top.parent && (typeof kids === 'string' || typeof kids === 'number')) top.parent.text += String(kids);
      continue;
    }
    if (key.startsWith('#') || key.startsWith('?') || key.startsWith('!')) continue;
    if (++st.nodes > CFG.maxElements) {
      st.tooBig = true;
      break;
    }
    if (top.depth >= CFG.maxDepth) {
      st.tooDeep++;
      continue;
    }
    const raw = node[':@'] || {};
    const attrs = Object.create(null);
    const scope = Object.create(top.scope);
    for (const a of Object.keys(raw)) {
      const name = a.startsWith('@_') ? a.slice(2) : a;
      const v = raw[a] === true ? '' : String(raw[a]);
      if (name === 'xmlns') scope[''] = v;
      else if (name.startsWith('xmlns:')) scope[name.slice(6)] = v;
      else attrs[name] = v;
    }
    if (attrs['xlink:href'] !== undefined && attrs.href === undefined) attrs.href = attrs['xlink:href'];
    const colon = key.indexOf(':');
    const prefix = colon < 0 ? '' : key.slice(0, colon);
    const tag = colon < 0 ? key : key.slice(colon + 1);
    const ns = scope[prefix];
    const svg = ns === undefined ? prefix === '' || prefix === 'svg' : ns === SVG_NS;
    const el = { tag, svg, attrs, children: [], text: '', parent: top.parent, depth: top.depth };
    if (top.parent) top.parent.children.push(el);
    else roots.push(el);
    const kids = node[key];
    if (Array.isArray(kids) && kids.length) stack.push({ nodes: kids, i: 0, parent: el, scope, depth: top.depth + 1 });
  }
  return roots;
}

// ───────────────────────────── numbers, lengths, colours ─────────────────────────────

const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

/** A list of numbers separated by spaces and commas; it stops at the first thing that is not a number. */
function numberList(s) {
  const out = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(s[i])) i++;
    if (i >= n) break;
    NUM.lastIndex = i;
    const m = NUM.exec(s);
    if (!m) break;
    out.push(Number(m[0]));
    i = NUM.lastIndex;
  }
  return out;
}

const LENGTH = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(px|pt|pc|in|mm|cm|q|em|ex|rem|%)?\s*$/i;

/**
 * A length as user units (1 unit = 1 CSS pixel): "10mm", "2em", "50%" (of `ref`), "7". NaN when it is not a length.
 * `fs` is the font size in pixels for em / ex.
 */
function userLength(s, fs, ref) {
  if (typeof s !== 'string') return NaN;
  const m = LENGTH.exec(s);
  if (!m) return NaN;
  const v = Number(m[1]);
  const u = (m[2] || 'px').toLowerCase();
  if (u === '%') return (v / 100) * ref;
  if (u === 'em' || u === 'rem') return v * fs;
  if (u === 'ex') return v * fs * CFG.exPerEm;
  return v * CFG.inchesPer[u] * PX_PER_IN;
}

const hex2 = (n) => Math.min(255, Math.max(0, Math.round(n))).toString(16).padStart(2, '0');

function hslToRgb(h, s, l) {
  const hh = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [f(hh + 1 / 3) * 255, f(hh) * 255, f(hh - 1 / 3) * 255];
}

/** A CSS colour as { hex: '#rrggbb', a: 0..1 }, or null. */
function cssColor(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (s === 'transparent') return { hex: '#000000', a: 0 };
  if (Object.prototype.hasOwnProperty.call(CSS_COLORS, s)) return { hex: CSS_COLORS[s], a: 1 };
  let m = /^#([0-9a-f]{3,4})$/.exec(s);
  if (m) {
    const h = m[1];
    return { hex: `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`, a: h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1 };
  }
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
  if (m) return { hex: `#${m[1]}`, a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  m = /^(rgba?|hsla?)\(\s*([^)]*)\)$/.exec(s);
  if (m) {
    const parts = m[2].split(/\s*[,\s/]\s*/).filter((x) => x !== '');
    if (parts.length < 3 || parts.length > 4) return null;
    const alpha = parts[3] === undefined ? 1 : /%$/.test(parts[3]) ? Number.parseFloat(parts[3]) / 100 : Number(parts[3]);
    if (!Number.isFinite(alpha)) return null;
    if (m[1].startsWith('rgb')) {
      const ch = parts.slice(0, 3).map((p) => (/%$/.test(p) ? (Number.parseFloat(p) * 255) / 100 : Number(p)));
      if (!ch.every(Number.isFinite)) return null;
      return { hex: `#${hex2(ch[0])}${hex2(ch[1])}${hex2(ch[2])}`, a: clamp01(alpha) };
    }
    const hue = Number.parseFloat(parts[0]);
    const sat = Number.parseFloat(parts[1]) / 100;
    const lig = Number.parseFloat(parts[2]) / 100;
    if (![hue, sat, lig].every(Number.isFinite)) return null;
    const [r, g, b] = hslToRgb(hue, clamp01(sat), clamp01(lig));
    return { hex: `#${hex2(r)}${hex2(g)}${hex2(b)}`, a: clamp01(alpha) };
  }
  return null;
}

/** A paint: { t: 'none' } | { t: 'color', hex, a } | { t: 'current' } | { t: 'url', id, fb } | { t: 'inherit' } | null (not a paint). */
function parsePaint(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const low = s.toLowerCase();
  if (low === 'none') return { t: 'none' };
  if (low === 'currentcolor') return { t: 'current' };
  if (low === 'inherit') return { t: 'inherit' };
  if (low === 'context-fill' || low === 'context-stroke') return { t: 'none' };
  const u = /^url\(\s*["']?#([^)"'\s]+)["']?\s*\)\s*(.*)$/i.exec(s);
  if (u) return { t: 'url', id: u[1], fb: u[2] ? parsePaint(u[2]) : null };
  const c = cssColor(s);
  if (c) return c.a === 0 ? { t: 'none' } : { t: 'color', hex: c.hex, a: c.a };
  return null;
}

/** An opacity: number or percentage, clamped to 0..1; null when it is neither. */
function parseOpacity(v) {
  if (typeof v !== 'string') return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(%?)\s*$/.exec(v); // no space before the % (the renderers read "50 %" as nothing)
  if (!m) return null;
  return clamp01(Number(m[1]) / (m[2] ? 100 : 1));
}

// ───────────────────────────── transforms and view boxes ─────────────────────────────

/** The matrix of a transform attribute; unreadable parts are ignored (counted in st.badTransform). */
function parseTransform(s, st) {
  let m = [1, 0, 0, 1, 0, 0];
  if (typeof s !== 'string' || !s.trim()) return m;
  const re = /([A-Za-z]+)\s*\(([^)]*)\)/g;
  let any = false;
  let match;
  while ((match = re.exec(s))) {
    any = true;
    const a = numberList(match[2]);
    const rad = (d) => (d * Math.PI) / 180;
    let t = null;
    switch (match[1]) {
      case 'matrix':
        if (a.length === 6) t = a;
        break;
      case 'translate':
        if (a.length === 1 || a.length === 2) t = [1, 0, 0, 1, a[0], a[1] ?? 0];
        break;
      case 'scale':
        if (a.length === 1 || a.length === 2) t = [a[0], 0, 0, a[1] ?? a[0], 0, 0];
        break;
      case 'rotate':
        if (a.length === 1 || a.length === 3) {
          const c = Math.cos(rad(a[0]));
          const sn = Math.sin(rad(a[0]));
          t = [c, sn, -sn, c, 0, 0];
          if (a.length === 3) t = mul(mul(translate(a[1], a[2]), t), translate(-a[1], -a[2]));
        }
        break;
      case 'skewX':
        if (a.length === 1) t = [1, 0, Math.tan(rad(a[0])), 1, 0, 0];
        break;
      case 'skewY':
        if (a.length === 1) t = [1, Math.tan(rad(a[0])), 0, 1, 0, 0];
        break;
      default:
        break;
    }
    if (!t || !t.every(Number.isFinite)) st.badTransform++;
    else m = mul(m, t);
  }
  if (!any) st.badTransform++;
  return m;
}

/** viewBox attribute -> { x, y, w, h } or null. */
function parseViewBox(s) {
  if (typeof s !== 'string') return null;
  const a = numberList(s);
  if (a.length !== 4 || !(a[2] > 0) || !(a[3] > 0)) return null;
  return { x: a[0], y: a[1], w: a[2], h: a[3] };
}

/** The matrix that maps a view box onto a w x h viewport at the origin (preserveAspectRatio "xMidYMid meet" by default). */
function viewBoxMatrix(vb, par, w, h) {
  const sx = w / vb.w;
  const sy = h / vb.h;
  const words = String(par || '').trim().split(/\s+/).filter(Boolean);
  const align = words.find((x) => x !== 'defer' && x !== 'meet' && x !== 'slice') || 'xMidYMid';
  if (align === 'none') return [sx, 0, 0, sy, -vb.x * sx, -vb.y * sy];
  const s = words.includes('slice') ? Math.max(sx, sy) : Math.min(sx, sy);
  const fx = /^xMin/.test(align) ? 0 : /^xMax/.test(align) ? 1 : 0.5;
  const fy = /YMin$/.test(align) ? 0 : /YMax$/.test(align) ? 1 : 0.5;
  return [s, 0, 0, s, -vb.x * s + fx * (w - vb.w * s), -vb.y * s + fy * (h - vb.h * s)];
}

// ───────────────────────────── style sheets ─────────────────────────────

/** Declarations "a: b; c: d !important" -> [[name, value, important]]. Quotes and brackets may hold ";". */
function parseDeclarations(s) {
  const out = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  const flush = () => {
    const i = cur.indexOf(':');
    if (i > 0) {
      let name = cur.slice(0, i).trim().toLowerCase();
      let value = cur.slice(i + 1).trim();
      const imp = /\s*!\s*important\s*$/i.test(value);
      if (imp) value = value.replace(/\s*!\s*important\s*$/i, '');
      if (name && value) out.push([name, value, imp]);
    }
    cur = '';
  };
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return out;
}

/** One selector (no commas) -> { steps: [{ comb, tag, id, classes, attrs }], spec } or null when it uses something not supported. */
function parseSelector(sel) {
  const s = sel.trim();
  if (!s || /[:+~]/.test(s.replace(/\[[^\]]*\]/g, ''))) return null;
  const steps = [];
  let comb = null;
  let i = 0;
  const n = s.length;
  let spec = [0, 0, 0];
  while (i < n) {
    while (i < n && /\s/.test(s[i])) {
      i++;
      if (steps.length && comb === null) comb = ' ';
    }
    if (i < n && s[i] === '>') {
      comb = '>';
      i++;
      continue;
    }
    if (i >= n) break;
    const step = { comb: steps.length ? comb || ' ' : null, tag: null, id: null, classes: [], attrs: [] };
    comb = null;
    let any = false;
    while (i < n && !/[\s>]/.test(s[i])) {
      const c = s[i];
      if (c === '*') {
        i++;
        any = true;
      } else if (c === '#' || c === '.') {
        const m = /^[A-Za-z_ -￿][\w -￿-]*/.exec(s.slice(i + 1));
        if (!m) return null;
        if (c === '#') {
          step.id = m[0];
          spec[0]++;
        } else {
          step.classes.push(m[0]);
          spec[1]++;
        }
        i += 1 + m[0].length;
        any = true;
      } else if (c === '[') {
        const close = s.indexOf(']', i);
        if (close < 0) return null;
        const m = /^\s*([\w:-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]*)))?\s*$/.exec(s.slice(i + 1, close));
        if (!m) return null;
        step.attrs.push({ name: m[1], op: m[2] || null, value: m[3] ?? m[4] ?? m[5] ?? '' });
        spec[1]++;
        i = close + 1;
        any = true;
      } else {
        const m = /^[A-Za-z][\w-]*/.exec(s.slice(i));
        if (!m || step.tag !== null || any) return null;
        step.tag = m[0];
        spec[2]++;
        i += m[0].length;
        any = true;
      }
    }
    if (!any) return null;
    steps.push(step);
  }
  if (!steps.length) return null;
  return { steps, spec: spec[0] * 1e6 + spec[1] * 1e3 + spec[2] };
}

/** The rules of a style sheet text: [{ steps, spec, decls, order }]; counts rules it cannot use in st.badRules. */
function parseStyleSheet(css, st, rules) {
  let text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  text = text.replace(/<!--|-->/g, '');
  let i = 0;
  const n = text.length;
  while (i < n) {
    const open = text.indexOf('{', i);
    if (open < 0) break;
    const head = text.slice(i, open).trim();
    // the matching close brace (rules can nest inside @media)
    let depth = 1;
    let j = open + 1;
    while (j < n && depth > 0) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}') depth--;
      j++;
    }
    const body = text.slice(open + 1, depth === 0 ? j - 1 : n);
    i = j;
    if (head.startsWith('@')) continue; // @media, @font-face, @keyframes ...: not used
    const decls = parseDeclarations(body);
    for (const part of head.split(',')) {
      const sel = parseSelector(part);
      if (!sel) {
        if (part.trim()) st.badRules++;
        continue;
      }
      rules.push({ steps: sel.steps, spec: sel.spec, decls, order: rules.length });
    }
  }
}

function matchStep(el, step) {
  if (step.tag && step.tag !== el.tag) return false;
  if (step.id && el.attrs.id !== step.id) return false;
  if (step.classes.length) {
    const have = (el.attrs.class || '').split(/\s+/);
    for (const c of step.classes) if (!have.includes(c)) return false;
  }
  for (const a of step.attrs) {
    const v = el.attrs[a.name];
    if (v === undefined) return false;
    if (a.op === '=' && v !== a.value) return false;
    if (a.op === '~=' && !v.split(/\s+/).includes(a.value)) return false;
    if (a.op === '|=' && !(v === a.value || v.startsWith(`${a.value}-`))) return false;
    if (a.op === '^=' && !v.startsWith(a.value)) return false;
    if (a.op === '$=' && !v.endsWith(a.value)) return false;
    if (a.op === '*=' && !v.includes(a.value)) return false;
  }
  return true;
}

// Results of matchSteps per selector (steps array) -> element -> part index, so a descendant selector over deep nesting
// costs one test per element and part instead of every way of pairing the ancestors up.
const MATCH_MEMO = new WeakMap();

function matchSteps(el, steps, k) {
  if (!el) return false;
  let perEl = MATCH_MEMO.get(steps);
  if (!perEl) MATCH_MEMO.set(steps, (perEl = new WeakMap()));
  let row = perEl.get(el);
  if (!row) perEl.set(el, (row = []));
  if (row[k] !== undefined) return row[k];
  const r = matchStepsRaw(el, steps, k);
  row[k] = r;
  return r;
}

function matchStepsRaw(el, steps, k) {
  if (!matchStep(el, steps[k])) return false;
  if (k === 0) return true;
  const comb = steps[k].comb;
  if (comb === '>') return matchSteps(el.parent, steps, k - 1);
  for (let p = el.parent; p; p = p.parent) if (matchSteps(p, steps, k - 1)) return true;
  return false;
}

// Properties the reader looks at (presentation attributes, style sheets and style="").
const PROPS = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'fill-rule', 'fill-opacity', 'stroke-opacity', 'opacity', 'display', 'visibility', 'color', 'font-size', 'clip-path', 'mask', 'filter', 'stop-color'];
const PROP_SET = new Set(PROPS);

/** The cascade for one element: { property: value } from attributes < style sheet rules < style="" (important wins over all). */
function cascade(el, rules) {
  const best = new Map(); // name -> { value, weight }
  const put = (name, value, imp, origin, spec, order) => {
    if (!PROP_SET.has(name)) return;
    const w = [imp ? 1 : 0, origin, spec, order];
    const cur = best.get(name);
    if (cur) {
      for (let k = 0; k < 4; k++) {
        if (w[k] > cur.w[k]) break;
        if (w[k] < cur.w[k]) return;
      }
    }
    best.set(name, { value, w });
  };
  for (const p of PROPS) if (el.attrs[p] !== undefined) put(p, el.attrs[p], false, 0, 0, 0);
  for (const r of rules) {
    if (!matchSteps(el, r.steps, r.steps.length - 1)) continue;
    for (const [name, value, imp] of r.decls) put(name, value, imp, 1, r.spec, r.order);
  }
  if (el.attrs.style) for (const [name, value, imp] of parseDeclarations(el.attrs.style)) put(name, value, imp, 2, 0, 0);
  const out = Object.create(null);
  for (const [name, { value }] of best) out[name] = value;
  return out;
}

// ───────────────────────────── path data ─────────────────────────────

const ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/**
 * The cubic Bezier pieces of an elliptical arc from (x1, y1) to (x2, y2) (SVG arc parameters), in a list of C segments. The
 * endpoint-to-centre conversion and the scaling of radii that are too small follow the W3C's SVG 1.1 implementation notes, F.6.5 and
 * F.6.6 (ATTRIBUTION.md).
 */
function ellipseArcCubics(x1, y1, rx, ry, phiDeg, large, sweep, x2, y2) {
  const phi = (((phiDeg % 360) * Math.PI) / 180);
  const cphi = Math.cos(phi);
  const sphi = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cphi * dx + sphi * dy;
  const y1p = -sphi * dx + cphi * dy;
  let rxx = rx;
  let ryy = ry;
  const lam = (x1p * x1p) / (rxx * rxx) + (y1p * y1p) / (ryy * ryy);
  if (lam > 1) {
    const k = Math.sqrt(lam);
    rxx *= k;
    ryy *= k;
  }
  const num = rxx * rxx * ryy * ryy - rxx * rxx * y1p * y1p - ryy * ryy * x1p * x1p;
  const den = rxx * rxx * y1p * y1p + ryy * ryy * x1p * x1p;
  let coef = den > 0 ? Math.sqrt(Math.max(0, num / den)) : 0;
  if (!!large === !!sweep) coef = -coef;
  const cxp = (coef * rxx * y1p) / ryy;
  const cyp = (-coef * ryy * x1p) / rxx;
  const cx = cphi * cxp - sphi * cyp + (x1 + x2) / 2;
  const cy = sphi * cxp + cphi * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const th1 = ang(1, 0, (x1p - cxp) / rxx, (y1p - cyp) / ryy);
  let dth = ang((x1p - cxp) / rxx, (y1p - cyp) / ryy, (-x1p - cxp) / rxx, (-y1p - cyp) / ryy);
  if (!sweep && dth > 0) dth -= TAU;
  else if (sweep && dth < 0) dth += TAU;
  const n = Math.max(1, Math.ceil(Math.abs(dth) / (Math.PI / 4) - 1e-9));
  const step = dth / n;
  const t = (4 / 3) * Math.tan(step / 4);
  const out = [];
  const map = (ux, uy) => [cphi * rxx * ux - sphi * ryy * uy + cx, sphi * rxx * ux + cphi * ryy * uy + cy];
  for (let i = 0; i < n; i++) {
    const a0 = th1 + i * step;
    const a1 = th1 + (i + 1) * step;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    const p = i === n - 1 ? [x2, y2] : map(c1, s1);
    out.push({ k: 'C', c1: map(c0 - t * s0, s0 + t * c0), c2: map(c1 + t * s1, s1 - t * c1), p });
  }
  return out;
}

/** Two radii of an arc that count as the same (a circle). */
const sameRadius = (rx, ry) => Math.abs(Math.abs(rx) - Math.abs(ry)) <= 1e-9 * Math.max(Math.abs(rx), Math.abs(ry));

/**
 * The segments of an SVG arc from (x1, y1): [] when it has no length, one L when a radius is zero, one A when the arc is
 * circular (user space), else cubics.
 */
function arcSegs(x1, y1, rx0, ry0, phi, large, sweep, x2, y2) {
  if (x1 === x2 && y1 === y2) return [];
  const rx = Math.abs(rx0);
  const ry = Math.abs(ry0);
  if (!(rx > 0) || !(ry > 0)) return [{ k: 'L', p: [x2, y2] }];
  if (sameRadius(rx, ry)) {
    const d = Math.hypot(x2 - x1, y2 - y1);
    const half = d / 2;
    const r = Math.max(rx, ry);
    const ratio = half / r;
    let theta;
    if (ratio >= 1 - CFG.halfCircleSnap) theta = Math.PI; // a radius within rounding of half the chord: a half circle
    else theta = 2 * Math.asin(ratio);
    if (large && theta < Math.PI) theta = TAU - theta;
    let b = theta === Math.PI ? 1 : Math.tan(theta / 4); // (tan of a quarter of pi is 0.9999999999999999)
    if (!sweep) b = -b;
    if (!Number.isFinite(b) || Math.abs(b) < 1e-12) return [{ k: 'L', p: [x2, y2] }];
    return [{ k: 'A', p: [x2, y2], b }];
  }
  return ellipseArcCubics(x1, y1, rx, ry, phi, large, sweep, x2, y2);
}

/**
 * Subpaths (user space) of path data. Stops at the first thing it cannot read, as the SVG rules say, keeping what came before;
 * `bad` is true then.
 */
function parsePathData(d) {
  const subs = [];
  let bad = false;
  if (typeof d !== 'string') return { subs, bad: false };
  const n = d.length;
  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let sub = null;
  let lastC2 = null; // second control point of the previous cubic (for S)
  let lastQ = null; // control point of the previous quadratic (for T)
  let prev = '';
  let first = true;
  let awaiting = false; // a command letter was read and its numbers have not come
  const finish = () => {
    if (sub && sub.segs.length) subs.push(sub);
    sub = null;
  };
  const ensure = () => {
    if (!sub) sub = { closed: false, start: [cx, cy], segs: [] };
  };
  const skipSep = () => {
    while (i < n && /[\s,]/.test(d[i])) i++;
  };
  const readNum = () => {
    skipSep();
    NUM.lastIndex = i;
    const m = NUM.exec(d);
    if (!m) return NaN;
    i = NUM.lastIndex;
    return Number(m[0]);
  };
  const readFlag = () => {
    skipSep();
    const c = d[i];
    if (c === '0' || c === '1') {
      i++;
      return Number(c);
    }
    return NaN;
  };
  const addLine = (x, y) => {
    ensure();
    if (x !== cx || y !== cy) sub.segs.push({ k: 'L', p: [x, y] });
    cx = x;
    cy = y;
  };
  while (true) {
    skipSep();
    if (i >= n) break;
    const c = d[i];
    if (/[A-Za-z]/.test(c)) {
      const up = c.toUpperCase();
      if (!(up in ARITY)) {
        bad = true;
        break;
      }
      i++;
      cmd = c;
      awaiting = up !== 'Z';
      if (first && up !== 'M') {
        bad = true;
        break;
      }
      if (up === 'Z') {
        if (sub) {
          const last = sub.segs[sub.segs.length - 1];
          if (cx !== sx || cy !== sy) {
            if (last && Math.hypot(cx - sx, cy - sy) <= 1e-9 * (1 + Math.abs(sx) + Math.abs(sy))) last.p = [sx, sy];
            else sub.segs.push({ k: 'L', p: [sx, sy] });
          }
          if (sub.segs.length) {
            sub.closed = true;
            subs.push(sub);
          }
          sub = null;
        }
        cx = sx;
        cy = sy;
        prev = 'Z';
        lastC2 = null;
        lastQ = null;
      }
      continue;
    }
    if (!cmd || /[Zz]/.test(cmd)) {
      bad = true;
      break;
    }
    // numbers for the current command (implicit repeat)
    const up = cmd.toUpperCase();
    const rel = cmd !== up;
    const args = [];
    for (let k = 0; k < ARITY[up]; k++) {
      const v = up === 'A' && (k === 3 || k === 4) ? readFlag() : readNum();
      if (!Number.isFinite(v)) {
        bad = true;
        break;
      }
      args.push(v);
    }
    if (bad) break;
    first = false;
    awaiting = false;
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    switch (up) {
      case 'M': {
        finish();
        cx = args[0] + ox;
        cy = args[1] + oy;
        sx = cx;
        sy = cy;
        sub = { closed: false, start: [cx, cy], segs: [] };
        cmd = rel ? 'l' : 'L'; // more pairs are lines
        lastC2 = null;
        lastQ = null;
        prev = 'M';
        break;
      }
      case 'L':
        addLine(args[0] + ox, args[1] + oy);
        lastC2 = null;
        lastQ = null;
        prev = 'L';
        break;
      case 'H':
        addLine(args[0] + ox, cy);
        lastC2 = null;
        lastQ = null;
        prev = 'H';
        break;
      case 'V':
        addLine(cx, args[0] + oy);
        lastC2 = null;
        lastQ = null;
        prev = 'V';
        break;
      case 'C':
      case 'S': {
        ensure();
        let c1;
        let c2;
        let p;
        if (up === 'C') {
          c1 = [args[0] + ox, args[1] + oy];
          c2 = [args[2] + ox, args[3] + oy];
          p = [args[4] + ox, args[5] + oy];
        } else {
          c1 = (prev === 'C' || prev === 'S') && lastC2 ? [2 * cx - lastC2[0], 2 * cy - lastC2[1]] : [cx, cy];
          c2 = [args[0] + ox, args[1] + oy];
          p = [args[2] + ox, args[3] + oy];
        }
        if (!(c1[0] === cx && c1[1] === cy && c2[0] === cx && c2[1] === cy && p[0] === cx && p[1] === cy)) sub.segs.push({ k: 'C', c1, c2, p });
        lastC2 = c2;
        lastQ = null;
        cx = p[0];
        cy = p[1];
        prev = up;
        break;
      }
      case 'Q':
      case 'T': {
        ensure();
        let q;
        let p;
        if (up === 'Q') {
          q = [args[0] + ox, args[1] + oy];
          p = [args[2] + ox, args[3] + oy];
        } else {
          q = (prev === 'Q' || prev === 'T') && lastQ ? [2 * cx - lastQ[0], 2 * cy - lastQ[1]] : [cx, cy];
          p = [args[0] + ox, args[1] + oy];
        }
        const c1 = [cx + (2 / 3) * (q[0] - cx), cy + (2 / 3) * (q[1] - cy)];
        const c2 = [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])];
        if (!(c1[0] === cx && c1[1] === cy && c2[0] === cx && c2[1] === cy && p[0] === cx && p[1] === cy)) sub.segs.push({ k: 'C', c1, c2, p });
        lastQ = q;
        lastC2 = null;
        cx = p[0];
        cy = p[1];
        prev = up;
        break;
      }
      case 'A': {
        ensure();
        const x = args[5] + ox;
        const y = args[6] + oy;
        if (!sameRadius(args[0], args[1])) sub.elliptic = true; // exact cubics: not for recognizeArcs
        for (const s of arcSegs(cx, cy, args[0], args[1], args[2], args[3], args[4], x, y)) sub.segs.push(s);
        cx = x;
        cy = y;
        lastC2 = null;
        lastQ = null;
        prev = 'A';
        break;
      }
      default:
        break;
    }
  }
  if (awaiting) bad = true; // the data ends in a command with no numbers
  finish();
  // a subpath of one point that was closed ("M 5 5 Z") has no segments and is not kept
  return { subs, bad };
}

/** Subpaths of the basic shapes, in user space (empty when the shape draws nothing). `len(name, ref)` reads a length attribute. */
function shapeSubpaths(el, len) {
  const a = el.attrs;
  const half = Math.PI / 4;
  const bq = Math.tan(half / 2); // bulge of a quarter circle, tan(pi/8)
  switch (el.tag) {
    case 'rect': {
      const x = len('x', 'x') || 0;
      const y = len('y', 'y') || 0;
      const w = len('width', 'x');
      const h = len('height', 'y');
      if (!(w > 0) || !(h > 0)) return [];
      let rx = a.rx !== undefined && a.rx !== 'auto' ? len('rx', 'x') : NaN;
      let ry = a.ry !== undefined && a.ry !== 'auto' ? len('ry', 'y') : NaN;
      if (!(rx >= 0)) rx = NaN;
      if (!(ry >= 0)) ry = NaN;
      if (Number.isNaN(rx) && Number.isNaN(ry)) rx = ry = 0;
      else if (Number.isNaN(rx)) rx = ry;
      else if (Number.isNaN(ry)) ry = rx;
      rx = Math.min(rx, w / 2);
      ry = Math.min(ry, h / 2);
      if (!(rx > 0) || !(ry > 0)) {
        return [{ closed: true, start: [x, y], segs: [{ k: 'L', p: [x + w, y] }, { k: 'L', p: [x + w, y + h] }, { k: 'L', p: [x, y + h] }, { k: 'L', p: [x, y] }] }];
      }
      const corner = (x1, y1, x2, y2) => arcSegs(x1, y1, rx, ry, 0, 0, 1, x2, y2);
      const segs = [];
      const push = (list) => list.forEach((s) => segs.push(s));
      const line = (px, py, qx, qy) => {
        if (px !== qx || py !== qy) segs.push({ k: 'L', p: [qx, qy] });
      };
      line(x + rx, y, x + w - rx, y);
      push(corner(x + w - rx, y, x + w, y + ry));
      line(x + w, y + ry, x + w, y + h - ry);
      push(corner(x + w, y + h - ry, x + w - rx, y + h));
      line(x + w - rx, y + h, x + rx, y + h);
      push(corner(x + rx, y + h, x, y + h - ry));
      line(x, y + h - ry, x, y + ry);
      push(corner(x, y + ry, x + rx, y));
      segs[segs.length - 1].p = [x + rx, y];
      return [{ closed: true, start: [x + rx, y], segs, elliptic: !sameRadius(rx, ry) }];
    }
    case 'circle':
    case 'ellipse': {
      const cxv = len('cx', 'x') || 0;
      const cyv = len('cy', 'y') || 0;
      let rx;
      let ry;
      if (el.tag === 'circle') {
        rx = len('r', 'd');
        ry = rx;
      } else {
        rx = a.rx !== undefined && a.rx !== 'auto' ? len('rx', 'x') : NaN;
        ry = a.ry !== undefined && a.ry !== 'auto' ? len('ry', 'y') : NaN;
        if (Number.isNaN(rx) && !Number.isNaN(ry)) rx = ry;
        if (Number.isNaN(ry) && !Number.isNaN(rx)) ry = rx;
      }
      if (!(rx > 0) || !(ry > 0)) return [];
      const start = [cxv + rx, cyv];
      if (Math.abs(rx - ry) <= 1e-9 * Math.max(rx, ry)) {
        return [{ closed: true, start, segs: [{ k: 'A', p: [cxv - rx, cyv], b: 1 }, { k: 'A', p: cp(start), b: 1 }] }];
      }
      const segs = [...ellipseArcCubics(cxv + rx, cyv, rx, ry, 0, 0, 1, cxv - rx, cyv), ...ellipseArcCubics(cxv - rx, cyv, rx, ry, 0, 0, 1, cxv + rx, cyv)];
      segs[segs.length - 1].p = cp(start);
      return [{ closed: true, start, segs, elliptic: true }];
    }
    case 'line': {
      const p0 = [len('x1', 'x') || 0, len('y1', 'y') || 0];
      const p1 = [len('x2', 'x') || 0, len('y2', 'y') || 0];
      if (p0[0] === p1[0] && p0[1] === p1[1]) return [];
      return [{ closed: false, start: p0, segs: [{ k: 'L', p: p1 }] }];
    }
    case 'polyline':
    case 'polygon': {
      const v = numberList(a.points || '');
      const pts = [];
      for (let i = 0; i + 1 < v.length; i += 2) pts.push([v[i], v[i + 1]]);
      if (pts.length < 2) return [];
      const closed = el.tag === 'polygon';
      const segs = [];
      for (let i = 1; i < pts.length; i++) if (pts[i][0] !== pts[i - 1][0] || pts[i][1] !== pts[i - 1][1]) segs.push({ k: 'L', p: cp(pts[i]) });
      if (closed) {
        const last = segs.length ? segs[segs.length - 1].p : pts[0];
        if (last[0] !== pts[0][0] || last[1] !== pts[0][1]) segs.push({ k: 'L', p: cp(pts[0]) });
        else if (segs.length) segs[segs.length - 1].p = cp(pts[0]);
      }
      if (!segs.length) return [];
      return [{ closed, start: cp(pts[0]), segs }];
    }
    default:
      return [];
  }
}

// ───────────────────────────── the walk ─────────────────────────────

const SKIPPED_DRAWABLE = new Set(['text', 'image', 'foreignObject', 'video', 'audio', 'canvas', 'iframe', 'a-text']);
const NOT_DRAWN = new Set(['defs', 'style', 'title', 'desc', 'metadata', 'script', 'clipPath', 'mask', 'marker', 'pattern', 'linearGradient', 'radialGradient', 'meshgradient', 'filter', 'symbol', 'font', 'font-face', 'view', 'cursor', 'namedview', 'tspan', 'textPath', 'stop', 'set', 'animate', 'animateTransform', 'animateMotion', 'discard']);
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const CONTAINERS = new Set(['g', 'a', 'switch']);

const INITIAL = Object.freeze({ fill: { t: 'color', hex: '#000000', a: 1 }, stroke: { t: 'none' }, sw: 1, cap: 'butt', join: 'miter', miter: CFG.miterLimit, dash: null, rule: 'nonzero', fo: 1, so: 1, vis: 'visible', color: '#000000', fs: CFG.fontSizePx });

/** The inherited properties of a child: the parent's bag with the element's own values on top. */
function derive(inh, props, st, vp) {
  const out = { ...inh };
  const has = (name) => props[name] !== undefined && props[name].trim().toLowerCase() !== 'inherit';
  if (has('font-size')) {
    const v = userLength(props['font-size'], inh.fs, inh.fs);
    if (v > 0) out.fs = v;
  }
  if (has('color')) {
    const c = cssColor(props.color);
    if (c) out.color = c.hex;
  }
  if (has('fill')) {
    const p = parsePaint(props.fill);
    if (p && p.t !== 'inherit') out.fill = p;
  }
  if (has('stroke')) {
    const p = parsePaint(props.stroke);
    if (p && p.t !== 'inherit') out.stroke = p;
  }
  if (has('stroke-width')) {
    const v = userLength(props['stroke-width'], out.fs, Math.sqrt((vp.w * vp.w + vp.h * vp.h) / 2));
    if (v >= 0) out.sw = v;
  }
  if (has('stroke-linecap') && ['butt', 'round', 'square'].includes(props['stroke-linecap'].trim())) out.cap = props['stroke-linecap'].trim();
  if (has('stroke-linejoin')) {
    const j = props['stroke-linejoin'].trim();
    if (['miter', 'round', 'bevel'].includes(j)) out.join = j;
    else if (j === 'miter-clip' || j === 'arcs') out.join = 'miter';
  }
  if (has('stroke-miterlimit')) {
    const v = Number(props['stroke-miterlimit']);
    if (Number.isFinite(v) && v >= 1) out.miter = v;
  }
  if (has('stroke-dasharray')) {
    const s = props['stroke-dasharray'].trim();
    if (s.toLowerCase() === 'none') out.dash = null;
    else {
      const parts = s.split(/[\s,]+/).filter(Boolean).map((x) => userLength(x, out.fs, Math.sqrt((vp.w * vp.w + vp.h * vp.h) / 2)));
      if (parts.length && parts.every((v) => Number.isFinite(v) && v >= 0) && parts.some((v) => v > 0)) out.dash = parts.length % 2 ? [...parts, ...parts] : parts;
      else out.dash = null;
    }
  }
  if (has('fill-rule') && ['nonzero', 'evenodd'].includes(props['fill-rule'].trim())) out.rule = props['fill-rule'].trim();
  if (has('fill-opacity')) {
    const v = parseOpacity(props['fill-opacity']);
    if (v !== null) out.fo = v;
  }
  if (has('stroke-opacity')) {
    const v = parseOpacity(props['stroke-opacity']);
    if (v !== null) out.so = v;
  }
  if (has('visibility')) {
    const v = props.visibility.trim();
    if (v === 'visible' || v === 'hidden' || v === 'collapse') out.vis = v;
  }
  return out;
}

/**
 * Conditional processing attributes: systemLanguage lists languages (English passes), requiredExtensions never passes (no
 * extensions are supported; files use it to send their fallback to readers like this one).
 */
function conditionsPass(el) {
  const a = el.attrs;
  if (a.requiredExtensions !== undefined) return false;
  if (a.systemLanguage !== undefined) return a.systemLanguage.split(',').some((l) => /^en(?:-|$)/i.test(l.trim()));
  return true;
}

/** A group item holding `items` itself (makeGroup would copy them, and deep nests would be copied once per level). */
function groupOf(items, name) {
  const g = makeGroup([], { name });
  g.items = items;
  return g;
}

/** How many path items are in a list of items (groups counted through). */
function countPaths(items) {
  let n = 0;
  const stack = [...items];
  while (stack.length) {
    const it = stack.pop();
    if (it.type === 'group') stack.push(...it.items);
    else n++;
  }
  return n;
}

class Reader {
  constructor(roots, opts) {
    this.roots = roots;
    this.opts = opts;
    this.recognize = opts.recognizeArcs !== false;
    this.ids = new Map();
    this.rules = [];
    this.st = { nodes: 0, tooBig: false, tooDeep: 0, badTransform: 0, badRules: 0 };
    this.counts = { skipped: new Map(), clipped: 0, gradients: 0, patterns: 0, brokenPath: 0, missingRef: 0, groupOpacity: 0, elements: 0, deep: 0, full: false, nested: 0, loops: 0, uneven: 0 };
    this.useStack = [];
    this.instances = 0;
  }

  skip(name) {
    this.counts.skipped.set(name, (this.counts.skipped.get(name) || 0) + 1);
  }

  /** Index ids and read style sheets (one pass over the tree). */
  prepare(rootEl) {
    const stack = [rootEl];
    while (stack.length) {
      const el = stack.pop();
      if (el.attrs.id !== undefined && !this.ids.has(el.attrs.id)) this.ids.set(el.attrs.id, el);
      if (el.svg && el.tag === 'style' && (!el.attrs.type || /css/i.test(el.attrs.type))) parseStyleSheet(el.text, this.st, this.rules);
      for (let k = el.children.length - 1; k >= 0; k--) stack.push(el.children[k]);
    }
  }

  /** A length attribute of an element in user units; NaN when absent or unreadable. `axis`: x, y or d (for percentages). */
  lengthOf(el, name, axis, ctx) {
    const v = el.attrs[name];
    if (v === undefined) return NaN;
    const ref = axis === 'x' ? ctx.vp.w : axis === 'y' ? ctx.vp.h : Math.sqrt((ctx.vp.w * ctx.vp.w + ctx.vp.h * ctx.vp.h) / 2);
    return userLength(v, ctx.inh.fs, ref);
  }

  /** Flat colour { hex, a } standing in for a gradient or pattern (the mean of its stops), or null. */
  paintServerColor(el) {
    const seen = new Set();
    let cur = el;
    for (let hops = 0; cur && hops < 8 && !seen.has(cur); hops++) {
      seen.add(cur);
      const stops = cur.children.filter((c) => c.svg && c.tag === 'stop');
      if (stops.length) {
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (const s of stops) {
          const props = cascade(s, this.rules);
          const c = cssColor(props['stop-color'] ?? '#000000');
          if (!c) continue;
          r += parseInt(c.hex.slice(1, 3), 16);
          g += parseInt(c.hex.slice(3, 5), 16);
          b += parseInt(c.hex.slice(5, 7), 16);
          n++;
        }
        if (n) return { hex: `#${hex2(r / n)}${hex2(g / n)}${hex2(b / n)}`, a: 1 };
      }
      const ref = cur.attrs.href && cur.attrs.href.startsWith('#') ? this.ids.get(cur.attrs.href.slice(1)) : null;
      cur = ref || null;
    }
    return null;
  }

  /** A paint as the document's { color, opacity }, or null for none. */
  resolvePaint(p, inh, extraOpacity) {
    if (!p || p.t === 'none') return null;
    if (p.t === 'color') return { color: p.hex, opacity: clamp01(p.a * extraOpacity) };
    if (p.t === 'current') return { color: inh.color, opacity: clamp01(extraOpacity) };
    if (p.t === 'url') {
      const target = this.ids.get(p.id);
      if (!target) {
        if (p.fb) return this.resolvePaint(p.fb, inh, extraOpacity);
        this.counts.missingRef++;
        return null;
      }
      if (target.tag === 'linearGradient' || target.tag === 'radialGradient') {
        this.counts.gradients++;
        const c = this.paintServerColor(target) || cssColor(CFG.fillFallback);
        return { color: c.hex, opacity: clamp01(c.a * extraOpacity) };
      }
      this.counts.patterns++;
      return { color: CFG.fillFallback, opacity: clamp01(extraOpacity) };
    }
    return null;
  }

  /** The path item for a shape, or null. `userSubs` are in user space; `m` maps user space to the document. */
  makeItem(el, userSubs, ctx, props) {
    if (!userSubs.length || ctx.inh.vis !== 'visible') return null;
    const inh = ctx.inh;
    const scale = meanScale(ctx.m);
    // curves are only tested for circle pieces when the file's matrix keeps circles round (a stretched circle is an ellipse)
    const round = isSimilarity(ctx.m, CFG.roundTol) !== null;
    const sps = [];
    for (const u of userSubs) {
      if (!u.segs.length) continue;
      let sp = transformSubpath(u, ctx.m);
      if (this.recognize && round && !u.elliptic) sp = this.arcs(sp);
      if (sp.segs.every((s) => (s.k === 'L' ? true : s.k === 'A' ? isNum(s.b) && s.b !== 0 : s.c1.every(isNum) && s.c2.every(isNum))) && [sp.start, ...sp.segs.map((s) => s.p)].every((p) => isNum(p[0]) && isNum(p[1]))) sps.push(sp);
    }
    if (!sps.length) return null;
    const fill = this.resolvePaint(inh.fill, inh, inh.fo);
    const strokePaint = inh.sw > 0 ? this.resolvePaint(inh.stroke, inh, inh.so) : null;
    const stroke = strokePaint
      ? { ...strokePaint, width: inh.sw * scale, cap: inh.cap, join: inh.join, miter: inh.miter, dash: inh.dash ? inh.dash.map((v) => v * scale) : null }
      : null;
    if (stroke && !round) this.counts.uneven++;
    const item = makePath(sps, { fill, stroke, opacity: ctx.opacity }, { fillRule: inh.rule, name: this.nameOf(el) });
    if (props['clip-path'] && props['clip-path'] !== 'none') this.counts.clipped++;
    else if (props.mask && props.mask !== 'none') this.counts.clipped++;
    else if (props.filter && props.filter !== 'none') this.counts.clipped++;
    return item;
  }

  nameOf(el) {
    return el.attrs['data-name'] || prefixedAttr(el, 'label') || '';
  }

  /** recognizeArcs for one subpath, with a tolerance that grows with a circle's size (four-cubic circles are off by 2.7e-4 r). */
  arcs(sp) {
    let out = findArcs(sp, CFG.recognizeTol);
    if (sp.closed && sp.segs.length >= 2 && sp.segs.length <= 16 && sp.segs.every((s) => s.k === 'C') && !circleOf(out, 1e-6)) {
      const b = subpathBounds(sp);
      const w = b[2] - b[0];
      const h = b[3] - b[1];
      if (Math.abs(w - h) <= 0.05 * Math.max(w, h)) {
        const bigger = findArcs(sp, CFG.recognizeTol + CFG.recognizeRadiusFactor * (Math.max(w, h) / 2));
        if (circleOf(bigger, 1e-6)) out = bigger;
      }
    }
    return out;
  }

  /** Items for an element and what is inside it. */
  walk(el, ctx) {
    if (this.counts.full) return [];
    if (!el.svg || el.tag === undefined) return [];
    const tag = el.tag;
    if (SKIPPED_DRAWABLE.has(tag)) {
      this.skip(tag);
      return [];
    }
    if (NOT_DRAWN.has(tag)) {
      if (tag === 'clipPath' || tag === 'mask' || tag === 'filter') this.skip(tag);
      return [];
    }
    const isShape = SHAPES.has(tag);
    const isContainer = CONTAINERS.has(tag) || tag === 'svg' || tag === 'use';
    if (!isShape && !isContainer) return [];
    if (++this.counts.elements > CFG.maxElements) {
      this.counts.full = true;
      return [];
    }
    if (ctx.depth > CFG.maxDepth) {
      this.counts.deep++;
      return [];
    }
    if (!conditionsPass(el)) return [];
    const props = cascade(el, this.rules);
    if (props.display !== undefined && props.display.trim().toLowerCase() === 'none') return [];
    const inh = derive(ctx.inh, props, this.st, ctx.vp);
    let opacity = ctx.opacity;
    if (props.opacity !== undefined) {
      const o = parseOpacity(props.opacity);
      if (o !== null) opacity *= o;
    }
    let m = ctx.m;
    if (el.attrs.transform !== undefined) m = mul(m, parseTransform(el.attrs.transform, this.st));
    const here = { ...ctx, inh, opacity, m, depth: ctx.depth + 1 };

    if (isShape) {
      let subs;
      if (tag === 'path') {
        const r = parsePathData(el.attrs.d);
        if (r.bad) this.counts.brokenPath++;
        subs = r.subs;
      } else subs = shapeSubpaths(el, (name, axis) => this.lengthOf(el, name, axis, here));
      const item = this.makeItem(el, subs, here, props);
      return item ? [item] : [];
    }

    if (tag === 'use') return this.use(el, here);

    if (tag === 'switch') {
      const first = el.children.find((c) => c.svg && (SHAPES.has(c.tag) || CONTAINERS.has(c.tag) || c.tag === 'svg' || c.tag === 'use' || SKIPPED_DRAWABLE.has(c.tag)) && conditionsPass(c));
      return first ? this.group(el, [first], here, props) : [];
    }
    if (tag === 'svg') {
      const inner = this.viewport(el, here, NaN, NaN);
      return this.group(el, el.children, inner, props);
    }
    return this.group(el, el.children, here, props);
  }

  /** The children of a container as items; a group item when there is anything inside. */
  group(el, children, ctx, props) {
    const items = [];
    for (const c of children) for (const it of this.walk(c, ctx)) items.push(it);
    if (!items.length) return [];
    // transparency of a group is applied to each shape in it (the document has no group style): shapes that overlap look different
    const own = props.opacity === undefined ? null : parseOpacity(props.opacity);
    if (own !== null && own < 1 && countPaths(items) > 1) this.counts.groupOpacity++;
    if (props['clip-path'] && props['clip-path'] !== 'none') this.counts.clipped++;
    else if (props.mask && props.mask !== 'none') this.counts.clipped++;
    else if (props.filter && props.filter !== 'none') this.counts.clipped++;
    return [groupOf(items, this.nameOf(el))];
  }

  /** The context inside a nested svg / symbol: its viewport and view box. `w` / `h` override the element's own size (from use). */
  viewport(el, ctx, w, h) {
    const x = this.lengthOf(el, 'x', 'x', ctx) || 0;
    const y = this.lengthOf(el, 'y', 'y', ctx) || 0;
    let vw = Number.isNaN(w) ? this.lengthOf(el, 'width', 'x', ctx) : w;
    let vh = Number.isNaN(h) ? this.lengthOf(el, 'height', 'y', ctx) : h;
    const vb = parseViewBox(el.attrs.viewBox);
    if (!(vw > 0)) vw = vb ? vb.w : ctx.vp.w;
    if (!(vh > 0)) vh = vb ? vb.h : ctx.vp.h;
    let m = mul(ctx.m, translate(x, y));
    let vp = { w: vw, h: vh };
    if (vb) {
      m = mul(m, viewBoxMatrix(vb, el.attrs.preserveAspectRatio, vw, vh));
      vp = { w: vb.w, h: vb.h };
    }
    this.counts.nested++;
    return { ...ctx, m, vp };
  }

  use(el, ctx) {
    const href = el.attrs.href;
    if (typeof href !== 'string' || !href.startsWith('#')) {
      this.counts.missingRef++;
      return [];
    }
    const id = href.slice(1);
    const target = this.ids.get(id);
    if (!target) {
      this.counts.missingRef++;
      return [];
    }
    // a use of something that contains it (an ancestor, or an element already being drawn through another use) is a loop
    let loops = this.useStack.includes(id);
    for (let p = el.parent; p && !loops; p = p.parent) if (p === target) loops = true;
    if (loops) {
      this.counts.loops++;
      return [];
    }
    if (this.useStack.length >= CFG.maxUseDepth) {
      this.counts.deep++;
      return [];
    }
    if (++this.instances > CFG.maxInstances) {
      this.counts.full = true;
      return [];
    }
    // a use is placed by x and y after its own transform (already in ctx.m)
    const x = this.lengthOf(el, 'x', 'x', ctx) || 0;
    const y = this.lengthOf(el, 'y', 'y', ctx) || 0;
    let inner = { ...ctx, m: mul(ctx.m, translate(x, y)) };
    this.useStack.push(id);
    let items;
    try {
      if (target.tag === 'symbol' || target.tag === 'svg') {
        const w = this.lengthOf(el, 'width', 'x', ctx);
        const h = this.lengthOf(el, 'height', 'y', ctx);
        inner = this.viewport(target, inner, w, h);
        // the symbol's own presentation properties apply to what is inside
        const props = cascade(target, this.rules);
        inner = { ...inner, inh: derive(inner.inh, props, this.st, inner.vp) };
        items = this.group(target, target.children, inner, props);
      } else items = this.walkInstance(target, inner);
    } finally {
      this.useStack.pop();
    }
    if (!items.length) return [];
    return [groupOf(items, this.nameOf(el))];
  }

  /** An element reached through use: drawn even when it sits in defs. */
  walkInstance(target, ctx) {
    return this.walk(target, ctx);
  }
}

// ───────────────────────────── public API ─────────────────────────────

const MAX_PAGE_PX = CFG.maxPageIn * PX_PER_IN;
/** A page side the reader can use: a finite length above zero and not absurdly large. */
const usableSide = (px) => typeof px === 'number' && Number.isFinite(px) && px > 0 && px <= MAX_PAGE_PX;

/** Lengths of the root: { w, h } in CSS pixels, or null per side when the file does not give one; bad: one was given but cannot be used. */
function rootSize(attrs, st) {
  let bad = false;
  const read = (name) => {
    const v = attrs[name];
    if (v === undefined || /%\s*$/.test(v) || v.trim() === 'auto') return null;
    const px = userLength(v, CFG.fontSizePx, 0);
    if (usableSide(px)) return px;
    bad = true;
    return null;
  };
  const w = read('width');
  const h = read('height');
  return { w, h, bad };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Reads the file: { entries: [{ item, layerName }], warnings, size, ok }. See importSVG. */
function readSVG(input, opts) {
  const warnings = [];
  const result = { entries: [], warnings, size: { w: CFG.defaultSizeIn.w, h: CFG.defaultSizeIn.h }, ok: false };
  try {
    const text0 = textOf(input);
    if (text0 === null) {
      warnings.push('The file could not be read as text, so nothing was imported.');
      return result;
    }
    let text = text0.charCodeAt(0) === 0xfeff ? text0.slice(1) : text0;
    if (!text.trim()) {
      warnings.push('The file is empty, so there is nothing to import.');
      return result;
    }
    if (text.length > CFG.maxInputChars) {
      warnings.push('The file is too large to read.');
      return result;
    }
    text = text.trimEnd(); // white space after the last tag means nothing; a file padded to the size limit then costs the parser nothing
    if (text.includes('\u0000')) {
      warnings.push('This does not look like an SVG file, so nothing was imported.');
      return result;
    }
    let nodes;
    try {
      nodes = parseXml(text);
    } catch (err) {
      warnings.push(/nested/i.test(String(err && err.message)) ? 'The shapes in this file are nested far too deeply to be read, so nothing was imported.' : 'This file is damaged and could not be read as SVG, so nothing was imported.');
      return result;
    }
    text = '';
    const treeState = { nodes: 0, tooBig: false, tooDeep: 0 };
    const roots = buildTree(Array.isArray(nodes) ? nodes : [], treeState);
    const reader = new Reader(roots, opts);
    reader.st.nodes = treeState.nodes;
    // the root: the first <svg>, else the loose elements are treated as the contents of one
    let rootEl = roots.find((e) => e.svg && e.tag === 'svg');
    let implicit = false;
    if (!rootEl) {
      const drawable = roots.filter((e) => e.svg && (SHAPES.has(e.tag) || CONTAINERS.has(e.tag) || e.tag === 'use'));
      if (!drawable.length) {
        warnings.push('This does not look like an SVG file, so nothing was imported.');
        return result;
      }
      rootEl = { tag: 'svg', svg: true, attrs: Object.create(null), children: roots.filter((e) => e.svg), text: '', parent: null, depth: 0 };
      for (const c of rootEl.children) c.parent = rootEl;
      implicit = true;
    }
    for (const r of implicit ? [rootEl] : roots) reader.prepare(r);

    // page size and the matrix from user space to inches (Y down); the Y flip is added once the height is known
    const vb = parseViewBox(rootEl.attrs.viewBox);
    const given = rootSize(rootEl.attrs, reader.st);
    let wPx = given.w;
    let hPx = given.h;
    if (vb) {
      if (wPx === null && hPx === null) {
        wPx = vb.w;
        hPx = vb.h;
      } else if (wPx === null) wPx = (hPx * vb.w) / vb.h;
      else if (hPx === null) hPx = (wPx * vb.h) / vb.w;
    }
    let badSize = given.bad;
    if ((wPx !== null && !usableSide(wPx)) || (hPx !== null && !usableSide(hPx))) {
      wPx = null;
      hPx = null;
      badSize = true;
    }
    const sized = wPx !== null && hPx !== null;
    let U;
    let vp;
    if (vb && sized) {
      U = mul([1 / PX_PER_IN, 0, 0, 1 / PX_PER_IN, 0, 0], viewBoxMatrix(vb, rootEl.attrs.preserveAspectRatio, wPx, hPx));
      vp = { w: vb.w, h: vb.h };
    } else {
      U = [1 / PX_PER_IN, 0, 0, 1 / PX_PER_IN, 0, 0];
      vp = { w: wPx ?? (CFG.defaultSizeIn.w * PX_PER_IN), h: hPx ?? (CFG.defaultSizeIn.h * PX_PER_IN) };
    }
    const flip0 = [1, 0, 0, -1, 0, 0];
    const baseCtx = { m: mul(flip0, U), inh: INITIAL, opacity: 1, vp, depth: 0 };

    // the root's own style (fill, stroke ... on the <svg>) is inherited by everything
    const rootProps = cascade(rootEl, reader.rules);
    const ctx0 = { ...baseCtx, inh: derive(INITIAL, rootProps, reader.st, vp) };
    if (rootProps.opacity !== undefined) {
      const o = parseOpacity(rootProps.opacity);
      if (o !== null) ctx0.opacity = o;
    }
    if (rootProps.display && rootProps.display.trim().toLowerCase() === 'none') {
      warnings.push('The drawing is marked as not displayed, so nothing was imported.');
      return result;
    }
    if (rootEl.attrs.transform !== undefined) ctx0.m = mul(ctx0.m, parseTransform(rootEl.attrs.transform, reader.st));

    const entries = [];
    for (const child of rootEl.children) {
      const layerLike = child.svg && child.tag === 'g' && (child.attrs['data-name'] !== undefined || prefixedAttr(child, 'groupmode') === 'layer');
      const items = reader.walk(child, ctx0);
      const layerName = layerLike ? child.attrs['data-name'] ?? prefixedAttr(child, 'label') ?? child.attrs.id ?? '' : null;
      for (const item of items) entries.push({ item, layerName: layerName !== null && item.type === 'group' ? layerName : null });
      // a layer with nothing in it is still a layer (unless it is switched off)
      if (layerLike && !items.length) {
        const shown = cascade(child, reader.rules).display;
        if (!(shown !== undefined && shown.trim().toLowerCase() === 'none')) entries.push({ item: null, layerName });
      }
    }

    // size and placement. Document y = size.h - (distance from the top); entries now have y = -(distance from the top).
    let wIn;
    let hIn;
    if (sized) {
      wIn = wPx / PX_PER_IN;
      hIn = hPx / PX_PER_IN;
    } else {
      let box = null;
      for (const e of entries) {
        const b = e.item ? itemBounds(e.item) : null;
        if (b) box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b;
      }
      if (box) {
        wIn = Math.min(Math.max(box[2], 1 / PX_PER_IN), CFG.maxPageIn);
        hIn = Math.min(Math.max(-box[1], 1 / PX_PER_IN), CFG.maxPageIn);
      } else {
        wIn = CFG.defaultSizeIn.w;
        hIn = CFG.defaultSizeIn.h;
      }
      if (box) warnings.push(badSize ? 'The page size in the file cannot be used, so the page was sized to fit the drawing.' : 'The file does not say how big the page is, so the page was sized to fit the drawing.');
    }
    const lift = translate(0, hIn);
    for (const e of entries) if (e.item) e.item = transformItem(e.item, lift, { scaleStrokes: false });
    result.entries = entries;
    result.size = { w: wIn, h: hIn };
    result.ok = true;

    // words about what was left out or changed
    const c = reader.counts;
    if (c.skipped.size) {
      const list = [...c.skipped.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, v]) => `${v} ${k}`);
      warnings.push(`Left out because they cannot be drawn as lines and curves: ${list.join(', ')}.`);
    }
    if (c.clipped) warnings.push(`${plural(c.clipped, 'shape')} had a clip, mask or filter; ${c.clipped === 1 ? 'it was' : 'they were'} ignored and the shape is drawn whole.`);
    if (c.gradients) warnings.push(`${c.gradients} gradient ${c.gradients === 1 ? 'fill or stroke was' : 'fills or strokes were'} replaced by one flat color.`);
    if (c.patterns) warnings.push(`${c.patterns} pattern ${c.patterns === 1 ? 'fill or stroke was' : 'fills or strokes were'} replaced by a gray.`);
    if (c.uneven) warnings.push(`${plural(c.uneven, 'shape')} with an outline ${c.uneven === 1 ? 'was' : 'were'} stretched more one way than the other; the outline is drawn with one width, the average.`);
    if (c.groupOpacity) warnings.push(`${plural(c.groupOpacity, 'group')} had transparency; it was applied to each shape in the group separately.`);
    if (c.brokenPath) warnings.push(`${plural(c.brokenPath, 'path')} had damaged path data; what could be read before the damage was used.`);
    if (c.missingRef) warnings.push(`${plural(c.missingRef, 'reference')} pointed at something that is not in the file and ${c.missingRef === 1 ? 'was' : 'were'} left out.`);
    if (reader.st.badTransform) warnings.push(`${plural(reader.st.badTransform, 'transform')} could not be read and ${reader.st.badTransform === 1 ? 'was' : 'were'} ignored.`);
    if (reader.st.badRules) warnings.push(`${plural(reader.st.badRules, 'style rule')} used selectors this reader does not know and ${reader.st.badRules === 1 ? 'was' : 'were'} ignored.`);
    if (c.loops) warnings.push(`${plural(c.loops, 'reference')} pointed back at something that contains it and ${c.loops === 1 ? 'was' : 'were'} left out.`);
    if (treeState.tooDeep || c.deep) warnings.push('Parts nested very deeply were left out.');
    if (treeState.tooBig || c.full) warnings.push('The drawing is very large; reading stopped early and only part of it was imported.');
    if (!entries.some((e) => e.item)) warnings.unshift(warnings.length ? 'Nothing could be imported: the file has no shapes this reader draws.' : 'Nothing to import: the file has no shapes this reader draws.');
    return result;
  } catch (err) {
    warnings.push(`The file could not be read (${err && err.message ? err.message : 'unknown problem'}).`);
    return result;
  }
}

/**
 * Reads an SVG file into path items (document inches, Y up, the page's top left at (0, size.h)). Never throws.
 * @param {string | Uint8Array | ArrayBuffer} text the file
 * @param {{ recognizeArcs?: boolean }} [opts] recognizeArcs (default true): curves that are circle pieces become true arcs
 * @returns {{ items: object[], warnings: string[], size: { w: number, h: number } }} items are paths and groups with id '' (the command that adds
 *   them gives ids); size is the page in inches
 */
export function importSVG(text, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const r = readSVG(text, o);
  return { items: r.entries.map((e) => e.item).filter(Boolean), warnings: r.warnings, size: r.size };
}

/**
 * A new document from an SVG file: the artboard is the page (at 0, 0), a top level <g> with a data-name (or marked as a layer)
 * becomes a layer of that name, everything else goes on 'Layer 1'. Never throws. The document is valid, or null when the file
 * gave no shape at all (it is empty, damaged, not an SVG, or holds only things this reader leaves out): then the first warning
 * says why, as with parseJdv.
 * @returns {{ doc: object | null, warnings: string[] }}
 */
export function openSVGAsDoc(text, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const r = readSVG(text, o);
  if (!r.entries.some((e) => e.item)) return { doc: null, warnings: r.warnings };
  let doc;
  try {
    doc = createDoc({ w: r.size.w, h: r.size.h });
  } catch (err) {
    doc = createDoc({});
  }
  let n = doc.nextId;
  const fresh = (it) => {
    it.id = `${it.type === 'group' ? 'g' : 'p'}${n++}`;
    if (it.type === 'group') for (const c of it.items) fresh(c);
    return it;
  };
  // layers in file order (the first is the bottom one, as painted); loose shapes between them make a layer of their own
  const all = [];
  let loose = null;
  for (const e of r.entries) {
    if (e.layerName !== null && (e.item === null || e.item.type === 'group')) {
      loose = null;
      all.push({ name: e.layerName || `Layer ${all.length + 1}`, items: e.item ? e.item.items : [] });
    } else {
      if (!loose) {
        loose = { name: `Layer ${all.length + 1}`, items: [] };
        all.push(loose);
      }
      loose.items.push(e.item);
    }
  }
  if (!all.length) all.push({ name: 'Layer 1', items: [] });
  doc.layers = all.map((l, i) => ({ id: i === 0 ? 'L1' : `L${n++}`, name: l.name, color: LAYER_COLORS[i % LAYER_COLORS.length], visible: true, locked: false, items: l.items.map(fresh) }));
  doc.nextId = n;
  return { doc, warnings: r.warnings };
}
