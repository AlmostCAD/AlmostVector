/**
 * The icons of the selection extras: Group Selection and Lasso, drawn with the same builders (icons.js `draw`), on the same 32 grid and with
 * the same palette as the Selection and Direct Selection icons. Importing this file adds them (registerIcons keeps a name that exists).
 */
import { registerIcons, draw } from './icons.js';

const { svg, pg, pa, ci, rc, grp, colors } = draw;
const { K, S, B, W, BT, L } = colors;

registerIcons({
  // Group Selection: the open arrow, and a group (dashed frame) with one member picked (blue) and a plus: the next click takes the group
  'group-select': svg(
    rc(3.5, 3.5, 21, 21, 'none', S, 1.3, 1.5, 'stroke-dasharray="3 2.4"') + rc(7, 7.5, 8, 8, B, K, 1.3, 1) + rc(13, 13, 9, 8, L, K, 1.3, 1) +
    pg([[15.5, 15.5], [15.5, 29.5], [19.2, 26.3], [22, 31.5], [24.3, 30.5], [21.5, 25.3], [26.6, 25.3]], W, K, 1.4) +
    pa('M24,6.5V14M20.2,10.2H27.8', 'none', B, 1.8),
  ),
  // Lasso: a loose loop with a tail, and two points picked inside it
  'lasso': svg(
    pa('M9,22C3,20 3,10 12,6.5C20,3.5 29,7 28,14C27,20 19,22 13.5,20.5', BT, B, 1.6) +
    pa('M9,22C11,25 11,28 8,29.5', 'none', K, 1.4) + ci(7.5, 29.8, 1.6, W, K, 1.2) +
    rc(11.2, 9.8, 4.4, 4.4, W, B, 1.4) + rc(19.4, 12.6, 4.4, 4.4, B, K, 1),
  ),
});
