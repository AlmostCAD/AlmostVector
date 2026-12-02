/**
 * Rotate (R): click to put the center of the turn anywhere (it starts at the middle of the selection and snaps to points: a circle's center,
 * a polygon's center, an anchor), drag to turn the selection about it, Shift in 45 degree steps, Alt to leave the original and turn a copy,
 * Alt+click to type the angle (the ROTATE window, about that point). Ctrl+D repeats the turn, a copy too: a hole, a copy 45 degrees about the
 * flange center, Ctrl+D six times is a bolt circle. The gesture is registerTransformTool's (src/app/transformtool.js).
 */
import { registerTransformTool, angleTag } from '../transformtool.js';
import { rotateFromDrag, rotateMatrix } from '../transform.js';
import { openRotate } from '../dialogs/transform.js';

registerTransformTool({
  id: 'rotate',
  title: 'Rotate',
  key: 'r',
  icon: 'rotate',
  order: 24,
  hint: 'Click to set the center, drag to rotate (Shift for 45°, Alt to copy, Alt+click to type)',
  tip: 'The center snaps to points: a circle center, a polygon center, an anchor. Ctrl+D repeats the turn, a copy too',
  verb: 'rotate',
  label: 'Rotate',
  openDialog: openRotate,
  compute(d, mods, pt) {
    const delta = rotateFromDrag(d.origin, d.start, pt, { shift: mods.shiftKey });
    return { m: rotateMatrix(delta, d.origin), tag: angleTag(delta), info: { kind: 'rotate', angle: delta }, guide: { kind: 'line', to: pt } };
  },
});
