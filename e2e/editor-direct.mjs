// Direct Selection and Anchor Point, with the real mouse and keyboard: click and box-select anchor points (Shift adds), drag points (several
// paths in one step), drag a handle (a smooth point stays smooth, Alt breaks it), drag a segment (a line moves its ends, an ARC stays an arc
// with another bulge, a curve is reshaped), work inside a group, Delete removes points, the arrow keys nudge them, Escape drops a drag, snapping
// to another object's point (F3 turns it off). Anchor Point: a click turns a smooth point into a corner, a drag out of a corner makes
// it smooth, a handle can be moved alone.
import { startEditor, check, noErrors, shotBoth, poly, near } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const tol = 0.025; // 1 px is about 0.011 in at this zoom
const at = (p, q, eps = tol) => !!p && !!q && Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps;
const pref = (patch) => page.evaluate((p) => window.jdvector.app.setPrefs(p), patch);
const sel = async () => (await ed.tool()).anchors;
const bez = (q, t) => {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * q[0][k] + 3 * u * u * t * q[1][k] + 3 * u * t * t * q[2][k] + t * t * t * q[3][k]);
};
try {
  await pref({ smartGuides: false, snapPoints: false }); // exact numbers first; snapping has its own part at the end
  // a polyline, a circle (two true half arcs), a curve with a smooth point in the middle, a closed shape for the group
  const curve = { type: 'path', subpaths: [{ closed: false, start: [1, 2], segs: [{ k: 'C', c1: [2, 3], c2: [3, 3], p: [4, 2] }, { k: 'C', c1: [5, 1], c2: [5.5, 1.5], p: [6, 2] }] }], style: { fill: null, stroke: { color: '#222222', width: 1 / 72 } } };
  const circle = { type: 'path', shape: { kind: 'ellipse', cx: 8.5, cy: 6, rx: 1.2, ry: 1.2, rot: 0 }, style: { fill: { color: '#4a90e2' }, stroke: { color: '#222222', width: 1 / 72 } } };
  const [pa] = await ed.addItems([poly([[1, 5], [3, 6], [5, 5]])]);
  const [pc] = await ed.addItems([curve]);
  const [pk] = await ed.addItems([circle]);
  const [pg1, pg2] = await ed.addItems([poly([[6, 3.5], [7, 3.5], [7, 4.5]], { closed: true }), poly([[8, 3], [9, 3], [9, 2]])]);
  await ed.settle();

  // ---- the tool ----
  check((await page.locator('.jdv-tool[data-tool="direct"]').getAttribute('title')).split('\n')[0] === 'Direct Selection (A)', 'the strip button says "Direct Selection (A)"');
  await page.keyboard.press('a');
  let t = await ed.tool();
  check(t.id === 'direct' && /^Click an anchor or a segment/.test(t.hint), 'the A key picks Direct Selection');

  // ---- click: an anchor point of a path that was not selected; Shift adds and removes ----
  await ed.click([3, 6]);
  let st = await ed.state();
  check(st.selection.join() === pa && JSON.stringify(await sel()) === JSON.stringify({ [pa]: [[0, 1]] }), 'a click on an anchor point selects the path and that point');
  await ed.click([1, 5], { shift: true });
  check(JSON.stringify((await sel())[pa]) === JSON.stringify([[0, 1], [0, 0]]), 'Shift-click adds a point');
  await ed.click([1, 5], { shift: true });
  check(JSON.stringify((await sel())[pa]) === JSON.stringify([[0, 1]]), 'Shift-click on a selected point takes it out');
  await ed.click([9.5, 0.5]);
  check(st.steps === (await ed.state()).steps && Object.keys(await sel()).length === 0 && (await ed.state()).selection.length === 0, 'a click on empty paper deselects; none of this is a change to the drawing');

  // ---- a box selects every point inside it, on several paths ----
  await ed.drag([0.6, 4.6], [3.6, 6.4]);
  check(JSON.stringify((await sel())[pa]) === JSON.stringify([[0, 0], [0, 1]]), 'a box selects the points inside it');
  await ed.drag([0.5, 1.5], [10, 6.5], { shift: true });
  const many = await sel();
  check(many[pa].length === 3 && many[pc].length === 3 && many[pk].length === 2, `a bigger box with Shift adds the points of the other paths (${Object.keys(many).length} paths)`);
  await ed.click([9.5, 0.5]);

  // ---- drag a point: one command; several paths in one step ----
  await ed.click([3, 6]);
  let steps = (await ed.state()).steps;
  await ed.drag([3, 6], [3.5, 7]);
  st = await ed.state();
  let it = await ed.item(pa);
  check(at(it.subpaths[0].segs[0].p, [3.5, 7]) && at(it.subpaths[0].start, [1, 5]) && st.steps === steps + 1, `dragging a point moves it by the pointer's distance (ONE undo step): ${JSON.stringify(it.subpaths[0].segs[0].p)}`);
  check(st.undo === 'Move points', `the step is named: "${st.undo}"`);
  await page.keyboard.press('Control+z');
  check(at((await ed.item(pa)).subpaths[0].segs[0].p, [3, 6]), 'Ctrl+Z puts it back');
  // the points of several paths selected together move together, in ONE step
  await ed.drag([0.5, 1.5], [10, 6.5]);
  steps = (await ed.state()).steps;
  await ed.drag([9, 3], [9, 2.4]);
  st = await ed.state();
  const g2 = await ed.item(pg2);
  const a1 = await ed.item(pa);
  check(st.steps === steps + 1, 'points of several paths moved by ONE step');
  check(at(g2.subpaths[0].start, [8, 2.4]) && at(a1.subpaths[0].start, [1, 4.4]), 'every selected point moved by the same distance, on every path');
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 0.5]);
  // moving a point of a live shape turns it into a plain path (its arcs stay arcs)
  await ed.click([9.7, 6]);
  await ed.drag([9.7, 6], [10.2, 6.4]);
  it = await ed.item(pk);
  check(it.shape === null && it.subpaths[0].segs.every((s) => s.k === 'A') && at(it.subpaths[0].start, [10.2, 6.4]), 'moving a point of a live circle makes it a plain path whose arcs are still arcs');
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 0.5]);

  // ---- Escape drops a drag ----
  steps = (await ed.state()).steps;
  await ed.click([3, 6]);
  await ed.drag([3, 6], [4, 7], { hold: true });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  check((await ed.state()).steps === steps && at((await ed.item(pa)).subpaths[0].segs[0].p, [3, 6]), 'Escape during a drag: nothing changed');
  await ed.click([9.5, 0.5]);

  // ---- a handle: a smooth point stays smooth, Alt breaks it ----
  await ed.click([4, 2]);
  check(JSON.stringify(await sel()) === JSON.stringify({ [pc]: [[0, 1]] }), 'the smooth point of the curve is selected: its handles are shown');
  await ed.moveTo([9.5, 0.5]);
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-direct-select'));
  steps = (await ed.state()).steps;
  await ed.drag([5, 1], [5.5, 2.5]);
  it = await ed.item(pc);
  let [s1, s2] = it.subpaths[0].segs;
  const len = Math.SQRT2;
  const u = [1.5 / Math.hypot(1.5, 0.5), 0.5 / Math.hypot(1.5, 0.5)];
  check(at(s2.c1, [5.5, 2.5]) && (await ed.state()).steps === steps + 1, 'the dragged handle goes where the pointer went (one step)');
  check(at(s1.c2, [4 - len * u[0], 2 - len * u[1]], 0.03), `the other handle turns to stay in line and keeps its length: ${JSON.stringify(s1.c2)}`);
  check(JSON.stringify((await sel())[pc]) === JSON.stringify([[0, 1]]), 'the point stays selected after the handle moved');
  const kept = s1.c2;
  await ed.drag([5.5, 2.5], [4.5, 1], { alt: true });
  it = await ed.item(pc);
  [s1, s2] = it.subpaths[0].segs;
  check(at(s2.c1, [4.5, 1]) && at(s1.c2, kept, 1e-6), 'Alt: only the dragged handle moves, the other stays where it was (the point is a corner now)');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 0.5]);

  // ---- a segment: a line moves its ends ----
  steps = (await ed.state()).steps;
  await ed.drag([2, 5.5], [2, 4.5]);
  it = await ed.item(pa);
  check(at(it.subpaths[0].start, [1, 4]) && at(it.subpaths[0].segs[0].p, [3, 5]) && at(it.subpaths[0].segs[1].p, [5, 5]), 'dragging a straight segment moves both its end points, the rest stays');
  check((await ed.state()).steps === steps + 1, 'ONE step');
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 0.5]);

  // ---- a segment: an arc changes its bulge and stays an arc ----
  await ed.drag([8.5, 7.2], [8.5, 8.2]);
  it = await ed.item(pk);
  const arcs = it.subpaths[0].segs;
  check(arcs.length === 2 && arcs.every((s) => s.k === 'A'), `the circle's segments are still arcs after a segment was dragged: ${arcs.map((s) => s.k).join('')}`);
  check(arcs[0].b > 1 && near(arcs[1].b, 1, 1e-9) && it.shape === null, `the dragged arc has another bulge (${arcs[0].b.toFixed(3)}), the other half is as it was; the live shape became a plain path`);
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 0.5]);

  // ---- a segment: a curve is reshaped, its end points stay ----
  const seg = [[1, 2], [2, 3], [3, 3], [4, 2]];
  const mid = bez(seg, 0.5);
  await ed.drag(mid, [mid[0], mid[1] + 1]);
  it = await ed.item(pc);
  const c1 = it.subpaths[0].segs[0];
  const q = [[1, 2], c1.c1, c1.c2, c1.p];
  let best = 9;
  for (let k = 0; k <= 200; k++) best = Math.min(best, Math.hypot(...bez(q, k / 200).map((v, i) => v - [mid[0], mid[1] + 1][i])));
  check(c1.k === 'C' && at(c1.p, [4, 2], 1e-9) && it.subpaths[0].segs.length === 2 && best < 0.03, `a curve segment is reshaped: it passes through the pointer (${best.toFixed(3)} in away) and its ends stay`);
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 0.5]);

  // ---- inside a group ----
  await ed.select([pg1, pg2]);
  await ed.run('object.group', {});
  const grp = (await ed.state()).selection[0];
  await ed.click([9.5, 0.5]);
  await ed.click([7, 4.5]);
  st = await ed.state();
  check(st.selection.join() === pg1 && JSON.stringify(await sel()) === JSON.stringify({ [pg1]: [[0, 2]] }), 'a click on a point inside a group selects that point of that path (not the group)');
  await ed.drag([7, 4.5], [7.5, 5]);
  const inner = await ed.item(pg1);
  check(at(inner.subpaths[0].segs[1].p, [7.5, 5]) && (await ed.item(grp)).items.length === 2, 'it moves, and the group is untouched');
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 0.5]);

  // ---- arrow keys nudge the selected points; Delete removes them ----
  await ed.click([3, 6]);
  steps = (await ed.state()).steps;
  await page.keyboard.press('ArrowRight');
  it = await ed.item(pa);
  check(at(it.subpaths[0].segs[0].p, [3 + 1 / 16, 6], 1e-6) && (await ed.state()).steps === steps + 1, 'an arrow key nudges the selected point by the nudge distance (1/16 in)');
  await page.keyboard.press('Shift+ArrowUp');
  it = await ed.item(pa);
  check(at(it.subpaths[0].segs[0].p, [3 + 1 / 16, 6 + 10 / 16], 1e-6), 'Shift + arrow: ten nudges');
  await page.keyboard.press('Delete');
  it = await ed.item(pa);
  st = await ed.state();
  // spec change D153 (pen-paths ANC-5): Delete takes the point AND the two segments that met in it. A 3-point path has nothing left after that: the path goes.
  check(it === null && st.undo === 'Delete points', 'Delete removes the selected point and its two segments (D153): a 3-point path has nothing left, so it goes; one step, Delete points');
  await page.keyboard.press('Control+z');
  check((await ed.item(pa)).subpaths[0].segs.length === 2, 'Ctrl+Z puts the path back');
  await ed.click([9.5, 0.5]);
  // ---- snapping: a dragged point lands exactly on another object's point; Ctrl turns it off ----
  await pref({ smartGuides: true, snapPoints: true });
  await ed.click([9.5, 0.5]);
  await ed.click([5, 5]);
  await ed.drag([5, 5], [6.03, 3.54]); // 0.03 in right of and 0.04 in above the corner (6, 3.5) of the closed shape
  it = await ed.item(pa);
  check(at(it.subpaths[0].segs.at(-1).p, [6, 3.5], 1e-6), `the point snaps exactly onto the other path's point: ${JSON.stringify(it.subpaths[0].segs.at(-1).p)}`);
  await page.keyboard.press('Control+z');
  await ed.click([5, 5]);
  // spec change D150: Ctrl no longer turns snapping off; F3 (View > Snapping) does
  await ed.drag([5, 5], [6.03, 3.54], { ctrl: true });
  it = await ed.item(pa);
  check(at(it.subpaths[0].segs.at(-1).p, [6, 3.5], 1e-6), 'Ctrl does not turn snapping off any more (D150): the point still snaps');
  await page.keyboard.press('Control+z');
  await ed.click([5, 5]);
  await page.keyboard.press('F3');
  await ed.drag([5, 5], [6.03, 3.54]);
  it = await ed.item(pa);
  check(!at(it.subpaths[0].segs.at(-1).p, [6, 3.5], 0.01) && at(it.subpaths[0].segs.at(-1).p, [6.03, 3.54], 0.02), 'F3 turns snapping off: the point is where the pointer was');
  await page.keyboard.press('F3');
  await page.keyboard.press('Control+z');
  await pref({ smartGuides: false, snapPoints: false });
  await ed.click([9.5, 0.5]);

  // ================= Anchor Point =================
  await page.keyboard.press('Shift+C');
  t = await ed.tool();
  check(t.id === 'anchor-point' && (await page.locator('.jdv-tool[data-tool="anchor-point"]').getAttribute('title')).split('\n')[0] === 'Anchor Point (Shift+C)', 'Shift+C picks Anchor Point; the tooltip says so');
  // a click on a smooth point makes it a corner
  steps = (await ed.state()).steps;
  await ed.click([4, 2]);
  it = await ed.item(pc);
  st = await ed.state();
  check(st.steps === steps + 1 && st.undo === 'Convert anchor point' && at(it.subpaths[0].segs[0].c2, [4, 2], 1e-9) && at(it.subpaths[0].segs[1].c1, [4, 2], 1e-9), 'a click on a smooth point makes it a corner: both handles are drawn in onto the point');
  // a drag out of a corner makes it smooth
  await ed.drag([4, 2], [5, 1.5]);
  it = await ed.item(pc);
  [s1, s2] = it.subpaths[0].segs;
  check(at(s2.c1, [5, 1.5]) && at(s1.c2, [3, 2.5]), `a drag out of a corner makes it smooth: the handle goes to the pointer, its twin mirrors it ${JSON.stringify(s1.c2)}`);
  // one handle on its own
  steps = (await ed.state()).steps;
  await ed.drag([5, 1.5], [5, 0.5]);
  it = await ed.item(pc);
  [s1, s2] = it.subpaths[0].segs;
  check(at(s2.c1, [5, 0.5]) && at(s1.c2, [3, 2.5], 1e-6) && (await ed.state()).steps === steps + 1, 'a handle dragged alone moves alone: the other handle stays (one step)');
  console.log('shots', await shotBoth(page, 'jdvector-direct'));
  noErrors(errors);
} finally {
  await ed.close();
}
