/**
 * PATHFINDER: two rows of buttons that combine or cut the selected shapes (path.boolean, one command, one undo step each).
 *   Shape Modes   Unite, Minus Front, Intersect, Exclude: the shapes become one
 *   Pathfinders   Divide, Trim, Merge, Crop, Outline, Minus Back: the shapes are cut apart or cut to each other
 * The buttons are greyed out until two or more shapes are selected (the command's own rule), and a refusal ("The shapes do not
 * overlap") comes up as an error message in the command's own words. The arcs of the shapes stay arcs.
 *
 * The same ten are in Object > Pathfinder (src/app/catalog/path.js and pathops.js).
 */
import { registerPanel } from './registry.js';
import { registerIcons, draw } from '../icons.js';
import { h, ico } from '../dom.js';

const { svg, pa, rc, colors } = draw;
const { K, S, B, BT, OT } = colors;

// a back square (4..20) and a front square (12..28); the six new buttons in the same drawing as the four old ones
const BACK_ONLY = 'M4,4H20V12H12V20H4Z';
const FRONT_ONLY = 'M28,28H12V20H20V12H28Z';
registerIcons({
  'pf-divide': svg(pa(BACK_ONLY, BT, K, 1.4) + rc(12, 12, 8, 8, B, K, 1.4) + pa(FRONT_ONLY, OT, K, 1.4)),
  'pf-trim': svg(pa(BACK_ONLY, BT, K, 1.4) + rc(12, 12, 16, 16, OT, K, 1.4)),
  'pf-merge': svg(pa('M4,4H20V12H28V28H12V20H4Z', B, K, 1.4) + pa('M12,12H20M12,12V20', 'none', S, 1.2, 'stroke-dasharray="2 2"')),
  'pf-crop': svg(pa(BACK_ONLY, 'none', S, 1.3, 'stroke-dasharray="3 2.4"') + rc(12, 12, 8, 8, B, K, 1.4) + rc(12, 12, 16, 16, 'none', K, 1.4)),
  'pf-outline': svg(rc(4, 4, 16, 16, 'none', B, 1.8) + rc(12, 12, 16, 16, 'none', K, 1.8)),
  'pf-minusback': svg(pa(FRONT_ONLY, B, K, 1.4) + rc(4, 4, 16, 16, 'none', S, 1.3, 0, 'stroke-dasharray="3 2.4"')),
});

// the last column is what the note under the buttons says while one is pointed at: a panel note, like the two it takes turns with
// (see refresh), so it keeps its full stop
const MODES = [
  ['unite', 'pf-unite', 'Unite', 'Unite: all the shapes become one outline.'],
  ['minusFront', 'pf-minus', 'Minus Front', 'Minus Front: the shapes in front are cut out of the one at the back.'],
  ['intersect', 'pf-intersect', 'Intersect', 'Intersect: only the part where the shapes overlap is kept.'],
  ['exclude', 'pf-exclude', 'Exclude', 'Exclude: the parts where the shapes overlap are cut out.'],
];
const FINDERS = [
  ['divide', 'pf-divide', 'Divide', 'Divide: the shapes are cut apart along their outlines into pieces.'],
  ['trim', 'pf-trim', 'Trim', 'Trim: what a front shape hides is cut away; fills stay, strokes go.'],
  ['merge', 'pf-merge', 'Merge', 'Merge: like Trim, and touching pieces of one fill become one.'],
  ['crop', 'pf-crop', 'Crop', 'Crop: the top shape cuts all the others to its own outline.'],
  ['outline', 'pf-outline', 'Outline', 'Outline: all the edges become lines in the colors of the fills.'],
  ['minusBack', 'pf-minusback', 'Minus Back', 'Minus Back: the shapes behind are cut out of the one in front.'],
];

registerPanel({
  id: 'pathfinder',
  title: 'PATHFINDER',
  order: 40,
  build(app) {
    const note = h('div.jdv-note.tall');
    const buttons = [];
    const row = (list) => h('div.jdv-srow', list.map(([op, icon, title, words]) => {
      const b = h('button.jdv-iconbtn', { type: 'button', title, 'aria-label': title, dataset: { op } }, ico(icon));
      b.addEventListener('click', () => app.run('path.boolean', { op })); // a refusal is shown as an error message by app.run
      b.addEventListener('pointerenter', () => { note.textContent = words; });
      b.addEventListener('focus', () => { note.textContent = words; });
      b.addEventListener('pointerleave', () => refresh());
      b.addEventListener('blur', () => refresh());
      buttons.push({ b, op });
      return b;
    }));
    const el = h('div.jdv-pathfinder', h('div.jdv-psec', 'Shape Modes'), row(MODES), h('div.jdv-psec', 'Pathfinders'), row(FINDERS), note);

    function refresh() {
      let any = false;
      for (const { b, op } of buttons) {
        b.disabled = !app.can('path.boolean', { op });
        any ||= !b.disabled;
      }
      note.textContent = any ? 'Combines or cuts the selected shapes.' : 'Select two or more shapes to combine them.';
    }
    const offs = ['selection', 'change', 'session'].map((t) => app.on(t, refresh));
    refresh();
    return { el, refresh, destroy: () => offs.forEach((o) => o()) };
  },
});
