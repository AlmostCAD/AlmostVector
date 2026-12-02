/**
 * Reflect (O): click to put a point of the mirror line anywhere (it starts at the middle of the selection and snaps to points), drag to turn the
 * mirror line, which runs from that point through the pointer; Shift puts the line on a horizontal, vertical or 45 degree line, Alt reflects a
 * copy and leaves the original, Alt+click opens the REFLECT window about that point. The gesture is registerTransformTool's.
 */
import { registerTransformTool, angleTag } from '../transformtool.js';
import { reflectFromDrag, reflectMatrix } from '../transform.js';
import { openReflect } from '../dialogs/transform.js';

registerTransformTool({
  id: 'reflect',
  title: 'Reflect',
  key: 'o',
  icon: 'reflect',
  order: 25,
  hint: 'Click to set a point of the mirror line, drag to turn it (Shift for 45°, Alt to copy)',
  tip: 'The mirror line runs through the point and the pointer. Alt+click opens the window with that point',
  verb: 'reflect',
  label: 'Reflect',
  openDialog: openReflect,
  compute(d, mods, pt) {
    const axis = reflectFromDrag(d.origin, pt, { shift: mods.shiftKey });
    if (axis === null) return null;
    return { m: reflectMatrix('angle', axis, d.origin), tag: angleTag(axis), info: { kind: 'reflect', angle: axis }, guide: { kind: 'axis', angle: axis } };
  },
});
