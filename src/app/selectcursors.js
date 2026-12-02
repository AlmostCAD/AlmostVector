/**
 * The mouse cursors of the Lasso: a loop with a tail (the hot spot is where the tail meets the pointer), and the same with a small plus (Shift
 * adds) or minus (Alt takes away). Drawn here as CSS data URLs like src/app/cursors.js does it: a white halo under a dark line, so they read on the white sheet and on
 * the dark pasteboard.
 */
const HALO = '#fff';
const INK = '#111';
const cache = new Map();

/** The CSS cursor for the Lasso; `badge` is null, 'add' or 'del'. */
export function lassoCursor(badge = null) {
  const key = badge || '';
  if (cache.has(key)) return cache.get(key);
  const stroke = (d, extra = '') => `<path d="${d}" fill="none" stroke="${HALO}" stroke-width="4" ${extra}/><path d="${d}" fill="none" stroke="${INK}" stroke-width="1.5" ${extra}/>`;
  const loop = 'M7 21C1 19 1 9 10 5.5C18 2.5 27 6 26 13C25 19 17 21 11.5 19.5';
  const tail = 'M7 21C9 24 9 27 6 29';
  const mark = badge === 'add' ? 'M26 21.5v9M21.5 26h9' : badge === 'del' ? 'M21.5 26h9' : '';
  const body = `<g stroke-linecap="round" stroke-linejoin="round">${stroke(loop)}${stroke(tail)}${mark ? stroke(mark) : ''}</g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${body}</svg>`;
  const css = `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 6 29, crosshair`;
  cache.set(key, css);
  return css;
}
