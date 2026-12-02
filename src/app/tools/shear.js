/**
 * Shear (no key): click to put the point the slant leaves in place anywhere (it starts at the middle of the selection and snaps to points), then
 * press and drag along the slant: a sideways drag is a horizontal shear (the height stays), an up and down drag a vertical one (the width stays);
 * a slanted drag gives a slanted axis through the point (within 10 degrees of horizontal or vertical it counts as exactly that). Shift always puts
 * the axis on the nearest horizontal or vertical line. Alt shears a copy, Alt+click opens the SHEAR window about that point, a double-click on the
 * strip button opens it about the selection's reference point. The gesture is registerTransformTool's.
 */
import { registerTransformTool, angleTag } from '../transformtool.js';
import { shearFromDrag, shearMatrix } from '../transform.js';
import { openShear } from '../dialogs/transform.js';

registerTransformTool({
  id: 'shear',
  title: 'Shear',
  icon: 'shear',
  order: 27,
  hint: 'Click to set the point, drag to shear (Shift keeps height, Alt to copy, Alt+click to type)',
  tip: 'Drag sideways for a horizontal shear, up or down for a vertical one; Shift keeps the axis horizontal or vertical',
  verb: 'shear',
  label: 'Shear',
  openDialog: openShear,
  compute(d, mods, pt) {
    const sh = shearFromDrag(d.origin, d.start, pt, { shift: mods.shiftKey });
    if (!sh) return null;
    return { m: shearMatrix(sh.axisAngle, sh.angle, d.origin), tag: angleTag(sh.angle), info: { kind: 'shear', angle: sh.angle }, guide: { kind: 'axis', angle: sh.axisAngle } };
  },
});
