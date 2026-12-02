/**
 * The icons of part B: the drawing tools and the Pathfinder buttons, drawn with the same builders as the rest of the set (icons.js
 * `draw`), on the same 32 grid and with the same palette (blue = selection and length, orange = what is being added, red = removing).
 * Importing this file adds them (registerIcons keeps a name that exists, so importing it twice is harmless).
 */
import { registerIcons, draw } from './icons.js';

const { svg, pg, pl, pa, ci, el, rc, ln, grp, penG, dt, colors } = draw;
const { K, L, M, S, B, O, R, W, PAPER, BT, OT, Y, YT } = colors;

/** The points of a regular polygon or a star on the 32 grid: `n` corners, the first straight up, radii alternating between `radii`. */
const ring = (cx, cy, n, radii) => {
  const count = n * radii.length;
  return Array.from({ length: count }, (_, k) => {
    const a = -Math.PI / 2 + (k * 2 * Math.PI) / count;
    const r = radii[k % radii.length];
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
};
/** A small hollow square: an anchor point. */
const anchor = (x, y, c = B) => rc(x - 2.2, y - 2.2, 4.4, 4.4, W, c, 1.4);
/** The same, filled: a selected anchor point. */
const anchorOn = (x, y, c = B) => rc(x - 2.2, y - 2.2, 4.4, 4.4, c, K, 1);

registerIcons({
  // ---------------------------------------------------------------- tools
  // Direct Selection: the open arrow, and a path with its anchors (one selected)
  'direct': svg(pa('M3.5,22C6,8 17,5 26,12', 'none', S, 1.8) + anchor(3.5, 22) + anchorOn(26, 12) +
    pg([[14.5, 14], [14.5, 28.5], [18.2, 25.3], [21, 30.8], [23.3, 29.7], [20.5, 24.3], [25.6, 24.3]], W, K, 1.4)),
  // Pen: the nib, with the slit and the hole
  'pen': svg(pa('M10,3.5H22L25,12.5L16,29L7,12.5Z', L, K, 1.4) + rc(10, 3.5, 12, 4, M, K, 1.2, 1) + ln(16, 17, 16, 28.4, K, 1.3) + ci(16, 14.6, 2.1, W, K, 1.3)),
  // Anchor Point: a corner that turns smooth (the handles)
  'anchor-point': svg(pl([[4, 25], [16, 9], [28, 25]], S, 2.2) + ln(7, 9, 25, 9, B, 1.4) + dt(7, 9) + dt(25, 9) + anchorOn(16, 9)),
  // Pencil: a pencil leaning right, and a free line under it
  'pencil': svg(pa('M3.5,29C6.5,24.5 9,30.5 13.5,26.5', 'none', S, 1.7) + penG(14.5, 24, 38, Y, OT, 21)),
  // Line Segment: top left to bottom right (the key is the backslash), an anchor at each end
  'line': svg(ln(6.5, 6.5, 25.5, 25.5, K, 2.4) + anchor(6.5, 6.5) + anchor(25.5, 25.5)),
  'rect': svg(rc(4, 8, 24, 16, BT, K, 1.5, 0.8)),
  'ellipse': svg(el(16, 16, 12.5, 9, BT, K, 1.5)),
  'polygon': svg(pg(ring(16, 16.5, 6, [12.5]), BT, K, 1.5)),
  'star': svg(pg(ring(16, 17, 5, [14, 5.8]), YT, K, 1.5)),
  // Scissors: two crossing blades and two rings (red: it cuts)
  'scissors': svg(ln(9, 3.5, 19.5, 19.5, K, 2.2) + ln(23, 3.5, 12.5, 19.5, K, 2.2) + ci(21.5, 24.6, 4.2, 'none', R, 2.2) + ci(10.5, 24.6, 4.2, 'none', R, 2.2) + ci(16, 13.2, 1.3, W, K, 1)),
  // Eyedropper: a glass pipette with a drop of colour in it, the tip lower left
  'eyedropper': svg(grp(rc(-3.6, -26, 7.2, 8.4, B, K, 1.3, 3) + rc(-5.2, -18.4, 10.4, 3, M, K, 1.2, 1) + pg([[-3.2, -15.4], [3.2, -15.4], [3.2, -3.4], [0, 3], [-3.2, -3.4]], PAPER, K, 1.3) +
    pg([[-2.2, -8.4], [2.2, -8.4], [2.2, -3.4], [0, 0.8], [-2.2, -3.4]], O, 'none', 0), 'translate(7.5 27.5) rotate(45)')),

  // ---------------------------------------------------------------- Pathfinder (a back square and a front square; the result in blue)
  'pf-unite': svg(pa('M4,4H20V12H28V28H12V20H4Z', B, K, 1.4)),
  'pf-minus': svg(pa('M4,4H20V12H12V20H4Z', B, K, 1.4) + rc(12, 12, 16, 16, 'none', S, 1.3, 0, 'stroke-dasharray="3 2.4"')),
  'pf-intersect': svg(rc(4, 4, 16, 16, 'none', S, 1.3) + rc(12, 12, 16, 16, 'none', S, 1.3) + rc(12, 12, 8, 8, B, K, 1.4)),
  'pf-exclude': svg(pa('M4,4H20V12H12V20H4Z', B, K, 1.4) + pa('M28,28H12V20H20V12H28Z', B, K, 1.4)),
});
