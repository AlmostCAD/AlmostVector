/**
 * Rectangle (M): drag from one corner to the opposite one (Alt from the centre, Shift for a square); a click opens the size dialog
 * (Width, Height, Corner radius). A live shape: its rounded corners are true arcs, the DXF gets them as arcs. The tool bar holds the corner radius.
 * The gesture is in src/app/shapetool.js.
 */
import { registerShapeTool, memoField } from '../shapetool.js';
import { rectFromDrag } from '../shapes.js';

registerShapeTool({
  id: 'rect',
  title: 'Rectangle',
  key: 'm',
  icon: 'rect',
  order: 70,
  kind: 'rect',
  label: 'Rectangle',
  hint: 'Drag corner to corner (Alt from the center, Shift for a square), or click to type the size',
  tip: 'Click without dragging to type the width, the height and the corner radius. While dragging: Up and Down change the corner radius, Left makes it 0, Right the most; Space moves the shape',
  make: (a, b, mods, memo) => rectFromDrag(a, b, mods, { r: memo.rectR }),
  fromDialog: (v) => v,
  remember: (v) => ({ rectW: v.w, rectH: v.h, rectR: v.r }),
  bar: (app) => memoField(app, { label: 'Corner radius', kind: 'length', key: 'rectR', min: 0 }),
});
