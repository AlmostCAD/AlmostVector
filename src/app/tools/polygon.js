/**
 * Polygon: drag from the centre out (the first corner follows the pointer, Shift keeps it upright); a click opens the size dialog
 * (Radius, Sides). The tool bar holds the number of sides. The gesture is in src/app/shapetool.js.
 */
import { registerShapeTool, memoField, SIDES } from '../shapetool.js';
import { polygonFromDrag } from '../shapes.js';

registerShapeTool({
  id: 'polygon',
  title: 'Polygon',
  key: null,
  icon: 'polygon',
  order: 90,
  kind: 'polygon',
  label: 'Polygon',
  hint: 'Drag out from the center (Shift keeps it upright), or click to type the radius and sides',
  tip: 'Click without dragging to type the radius and the number of sides. While dragging: Up and Down add and remove sides; Space moves the shape',
  make: (a, b, mods, memo) => polygonFromDrag(a, b, mods, { n: memo.polygonN }),
  fromDialog: (v) => v,
  remember: (v) => ({ polygonR: v.r, polygonN: v.n }),
  bar: (app) => memoField(app, { label: 'Sides', kind: 'int', key: 'polygonN', min: SIDES.min, max: SIDES.max }),
});
