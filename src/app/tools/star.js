/**
 * Star: drag from the center out to a tip (the first tip follows the pointer, Shift keeps it upright); a click opens the size dialog
 * (Outer radius to the tips, Inner radius to the inner corners, Points). The tool bar holds the number of points and the Inner ratio: the
 * inner radius as a percentage of the outer one (the two lengths themselves are Outer radius and Inner radius everywhere else). The
 * gesture is in src/app/shapetool.js.
 */
import { registerShapeTool, memoField, getShapeMemo, SIDES } from '../shapetool.js';
import { starFromDrag } from '../shapes.js';

registerShapeTool({
  id: 'star',
  title: 'Star',
  key: null,
  icon: 'star',
  order: 100,
  kind: 'star',
  label: 'Star',
  hint: 'Drag out from the center (Shift keeps it upright), or click to type the radii and points',
  tip: 'Click without dragging to type both radii and the number of points. While dragging: Up and Down add and remove points, Ctrl keeps the inner radius, Alt makes the sides straight; Space moves the shape',
  make: (a, b, mods, memo) => starFromDrag(a, b, mods, { n: memo.starN, ratio: memo.starR2 / memo.starR1 }),
  fromDialog: (v) => v,
  remember: (v) => ({ starR1: v.r1, starR2: v.r2, starN: v.n }),
  bar: (app) => [
    ...memoField(app, { label: 'Points', kind: 'int', key: 'starN', min: SIDES.min, max: SIDES.max }),
    ...memoField(app, {
      label: 'Inner ratio', kind: 'percent', key: 'starR2', min: 0.01, max: 1,
      fromStored: (r2) => r2 / getShapeMemo(app).starR1,
      toStored: (ratio) => ratio * getShapeMemo(app).starR1,
      title: 'Inner ratio, as a percentage of the outer radius',
    }),
  ],
});
