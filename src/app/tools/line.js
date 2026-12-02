/**
 * Line Segment (\): drag from the start to the end (Alt: the start is the middle, Shift: steps of 45 degrees); a click opens the size
 * dialog (Length, Angle). A live line shape: one straight segment. The gesture is in src/app/shapetool.js.
 */
import { registerShapeTool } from '../shapetool.js';
import { lineFromDrag } from '../shapes.js';

registerShapeTool({
  id: 'line',
  title: 'Line Segment',
  key: '\\',
  icon: 'line',
  order: 60,
  kind: 'line',
  label: 'Line segment',
  hint: 'Drag from start to end (Alt through the middle, Shift in 45° steps), or click to type it',
  tip: 'Click without dragging to type the length and the angle. While dragging: Space moves the line',
  make: (a, b, mods) => lineFromDrag(a, b, mods),
  fromDialog: (v) => v,
  remember: (v) => ({ lineLength: v.length, lineAngle: v.angle }),
});
