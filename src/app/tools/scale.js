/**
 * Scale (S): click to put the fixed point anywhere (it starts at the middle of the selection and snaps to points), drag to scale about it: the
 * further the pointer is from the point compared with where the drag began, the bigger; across and up are separate, Shift keeps the proportions,
 * Alt scales a copy and leaves the original, Alt+click opens the SCALE window about that point. Line weights follow Preferences > Scale Strokes.
 * The gesture is registerTransformTool's.
 */
import { registerTransformTool } from '../transformtool.js';
import { scaleFromDrag, scaleMatrix } from '../transform.js';
import { openScale } from '../dialogs/transform.js';

const pct = (s) => `${Math.round(s * 1000) / 10}%`;

registerTransformTool({
  id: 'scale',
  title: 'Scale',
  key: 's',
  icon: 'scale',
  order: 26,
  hint: 'Click to set the center, drag to scale (Shift keeps shape, Alt to copy, Alt+click to type)',
  tip: 'Scales about the point you click. Line weights follow Preferences, Scale Strokes',
  verb: 'scale',
  label: 'Scale',
  openDialog: openScale,
  compute(d, mods, pt, app) {
    const { sx, sy } = scaleFromDrag(d.origin, d.start, pt, { shift: mods.shiftKey, minGap: app.view.toDocLen(3) });
    const w = d.box ? (d.box[2] - d.box[0]) * Math.abs(sx) : undefined;
    const h = d.box ? (d.box[3] - d.box[1]) * Math.abs(sy) : undefined;
    return { m: scaleMatrix(sx, sy, d.origin), tag: sx === sy ? pct(sx) : `${pct(sx)} x ${pct(sy)}`, info: { kind: 'scale', w, h }, guide: { kind: 'line', to: pt } };
  },
});
