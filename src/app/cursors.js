/**
 * Cursors of the drawing tools: small pictures drawn here (CSS data URLs, so there is no file to load), in the usual style of such cursors:
 * a white halo under a dark line, so they read on the white sheet and on the dark pasteboard. A badge in the corner says what a click will
 * do when it is not the plain thing: + adds an anchor point, - deletes one, o closes the path, / carries on from the end of a path.
 *
 *   cursorFor('pen')            the Pen
 *   cursorFor('pen', 'add')     the Pen over a segment of a selected path
 * Names: pen, pencil, anchor, scissors, eyedropper, select, direct; badges: add, del, close, cont, new, convert, connect (the Pen) and pick, move, copy (the Selection tool:
 * over an object it can pick up, over one that is selected, and the same with Alt held) and anchor, path (Direct Selection, the hollow arrow: over a
 * point or handle a hollow square, over a path a solid one). Anything else gives the crosshair.
 */
const HALO = '#fff';
const INK = '#111';

const GLYPHS = {
  // nib: the tip is the hot spot (lower left); kite body, the slit and the hole
  pen: { hot: [4, 28], shapes: [{ d: 'M4 28L9 14L16 8L24 15L18 22Z', fill: true }, { d: 'M4 28L13.6 16.4' }, { d: 'M12.4 15a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0' }] },
  pencil: { hot: [4, 28], shapes: [{ d: 'M4 28L7 17L10 20Z', fill: true }, { d: 'M7 17L19 5L25 11L10 20Z', fill: true }, { d: 'M19 5L22 2L28 8L25 11' }] },
  // a corner: the caret of the Convert Anchor Point tool, its hot spot at the top
  anchor: { hot: [12, 8], shapes: [{ d: 'M3 26L12 8L21 26' }, { d: 'M9.5 8h5v-4h-5z', fill: true }] },
  // two blades crossing at the hot spot, two rings below
  scissors: { hot: [14, 14], shapes: [{ d: 'M6 3L19 22' }, { d: 'M22 3L9 22' }, { d: 'M3.5 25.5a3 3 0 1 0 6 0a3 3 0 1 0-6 0' }, { d: 'M18.5 25.5a3 3 0 1 0 6 0a3 3 0 1 0-6 0' }] },
  // pipette with its tip (the hot spot) lower left
  eyedropper: { hot: [3, 29], shapes: [{ d: 'M3 29L6 21L21 6L26 11L11 26Z', fill: true }, { d: 'M21 6L25 2L30 7L26 11', fill: true }] },
  // the Selection tool's black arrow, its tip the hot spot; the badges go to its lower right
  select: { hot: [4, 3], fallback: 'default', shapes: [{ d: 'M4 3L4 18.2L8 14.6L10.8 21.4L13.2 20.4L10.4 13.8L15.6 13.8Z', ink: true }] },
  // Direct Selection's hollow (white) arrow, the same outline as the Selection tool's, its tip the hot spot; the badges go to its lower right
  direct: { hot: [4, 3], fallback: 'default', shapes: [{ d: 'M4 3L4 18.2L8 14.6L10.8 21.4L13.2 20.4L10.4 13.8L15.6 13.8Z', fill: true }] },
};
const BADGES = {
  add: [{ d: 'M26 21.5v9M21.5 26h9' }],
  del: [{ d: 'M21.5 26h9' }],
  close: [{ d: 'M22 26a4 4 0 1 0 8 0a4 4 0 1 0-8 0' }],
  cont: [{ d: 'M22 30L30 22' }],
  new: [{ d: 'M26 21.5v9M22.1 23.75l7.8 4.5M22.1 28.25l7.8-4.5' }], // an asterisk: a click starts a new path
  convert: [{ d: 'M21.5 30L26 22.5L30.5 30' }], // a caret: a click or drag turns the point
  connect: [{ d: 'M22 22L26 26L30 22M26 26V31' }], // a merge mark: a click joins two paths
  pick: [{ d: 'M19 17h8v8h-8z', ink: true }], // a solid square: there is an object here to pick
  move: [{ d: 'M23 16v13M16.5 22.5h13M21 18l2-2 2 2M21 27l2 2 2-2M18.5 20.5l-2 2 2 2M27.5 20.5l2 2-2 2' }], // four arrows: a press picks this up
  anchor: [{ d: 'M19 17h8v8h-8z', fill: true }], // a hollow square: a click takes this point or handle
  path: [{ d: 'M19 17h8v8h-8z', ink: true }], // a solid square: a click takes this path or segment
  copy: [{ d: 'M17 15L17 26L20 23.4L22 28.4L23.8 27.7L21.8 22.8L25.6 22.8Z', fill: true }], // a second arrow: the drag leaves a copy
};

const draw = (shapes) => {
  // fill: true = white inside; ink: true = solid dark inside
  const path = (s, stroke, w, fill) => `<path d="${s.d}" fill="${s.ink ? INK : s.fill ? fill : 'none'}" stroke="${stroke}" stroke-width="${w}"/>`;
  return shapes.map((s) => path(s, HALO, 4, HALO)).join('') + shapes.map((s) => path(s, INK, 1.5, HALO)).join('');
};

const cache = new Map();

/** The CSS cursor value for a tool (and a badge), e.g. `url("data:image/svg+xml;...") 4 28, crosshair`. */
export function cursorFor(name, badge = null) {
  const key = `${name}/${badge || ''}`;
  if (cache.has(key)) return cache.get(key);
  const g = GLYPHS[name];
  let css = 'crosshair';
  if (g) {
    const body = `<g stroke-linecap="round" stroke-linejoin="round">${draw(g.shapes)}${badge && BADGES[badge] ? draw(BADGES[badge]) : ''}</g>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${body}</svg>`;
    css = `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") ${g.hot[0]} ${g.hot[1]}, ${g.fallback || 'crosshair'}`;
  }
  cache.set(key, css);
  return css;
}
