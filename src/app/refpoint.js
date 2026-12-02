/**
 * The nine reference points of a box (top left ... bottom right): the grid in the Properties panel, and the point the Rotate, Scale
 * and Reflect dialogs work about. One table, so the panel and the dialogs always mean the same point.
 *
 *   refPointIn([minx, miny, maxx, maxy], 'tl')   -> [x, y]   (document inches, Y up: "top" is the larger y)
 */

export const REFS = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];
export const REF_NAMES = { tl: 'top left', t: 'top', tr: 'top right', l: 'left', c: 'center', r: 'right', bl: 'bottom left', b: 'bottom', br: 'bottom right' };
/** [fraction across from the left, fraction down from the top] of each reference point */
export const REF_XY = { tl: [0, 0], t: [0.5, 0], tr: [1, 0], l: [0, 0.5], c: [0.5, 0.5], r: [1, 0.5], bl: [0, 1], b: [0.5, 1], br: [1, 1] };

/** "Top Left": the name for a menu or a list (Title Case, as menu items are written). */
export const refTitle = (id) => (REF_NAMES[id] || REF_NAMES.c).replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** The point of `box` the id names (the centre for an id nobody knows). */
export function refPointIn(box, id = 'c') {
  const [fx, fy] = REF_XY[id] || REF_XY.c;
  return [box[0] + fx * (box[2] - box[0]), box[3] - fy * (box[3] - box[1])];
}
