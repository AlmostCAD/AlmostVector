/**
 * Ellipse (L): drag across the box it fills (Alt from the centre, Shift for a circle); a click opens the size dialog (Width, Height).
 * A circle is two true half arcs, so the DXF gets a CIRCLE or two arcs, never a many-sided polygon. The gesture is in src/app/shapetool.js.
 */
import { registerShapeTool } from '../shapetool.js';
import { ellipseFromDrag } from '../shapes.js';

registerShapeTool({
  id: 'ellipse',
  title: 'Ellipse',
  key: 'l',
  icon: 'ellipse',
  order: 80,
  kind: 'ellipse',
  label: 'Ellipse',
  hint: 'Drag across the box (Alt from the center, Shift for a circle), or click to type the size',
  tip: 'Click without dragging to type the width and the height. While dragging: Space moves the shape',
  make: (a, b, mods) => ellipseFromDrag(a, b, mods),
  fromDialog: (v) => v,
  remember: (v) => ({ ellipseW: v.w, ellipseH: v.h }),
});
