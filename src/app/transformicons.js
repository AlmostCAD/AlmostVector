/**
 * The pictures of the four transform tools (Rotate, Reflect, Scale, Shear), drawn with the same builders as the rest of the set (icons.js
 * `draw`) on the same 32 grid and palette: blue = the object, orange = what moves, grey dashed = where it was or the axis. Importing this
 * file adds them (registerIcons keeps a name that exists, so importing it twice is harmless).
 */
import { registerIcons, draw } from './icons.js';

const { svg, pg, pa, ci, rc, ln, ar, arcAr, dt, colors } = draw;
const { K, S, B, O, BT, OT } = colors;
const DASH = 'stroke-dasharray="3 2.4"';

registerIcons({
  // Rotate: a square turning about its middle (the origin dot), a curved arrow round it
  'rotate': svg(rc(10.5, 10.5, 11, 11, BT, K, 1.4, 1) + arcAr(16, 16, 12.5, 25, 300, O, 2.2, 4.6) + ci(16, 16, 2.2, O, K, 1)),
  // Reflect: a triangle and its mirror image either side of a dashed axis
  'reflect': svg(pg([[13, 6], [13, 26], [4, 26]], BT, K, 1.4) + pg([[19, 6], [19, 26], [28, 26]], 'none', S, 1.4, DASH) + ln(16, 2.5, 16, 29.5, O, 1.8, DASH)),
  // Scale: the small square and the big one it grows into, from the corner that stays
  'scale': svg(rc(4, 16, 12, 12, BT, K, 1.4, 1) + rc(4, 4, 24, 24, 'none', S, 1.4, 1.5, DASH) + ar(11, 21, 25, 7, O, 2.2, 4.6) + dt(4, 28, O)),
  // Shear: a rectangle slanted into a parallelogram, the old outline dashed
  'shear': svg(rc(4, 8, 19, 16, 'none', S, 1.4, 1, DASH) + pg([[9, 8], [28, 8], [23, 24], [4, 24]], BT, K, 1.4) + ar(11, 5, 27, 5, O, 2, 4.4) + ln(2.5, 24, 29.5, 24, OT, 1.2)),
});
