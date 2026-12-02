// Pass 1, point editing (agent C), with the real mouse and keyboard: Direct Selection picks a SEGMENT (drawn thick, its points stay hollow),
// the Delete key breaks the path where the points or the segment were (a closed path opens, an open one falls in two), hovering shows what a
// press would take, a selected point shows the handles of its neighbours too, Alt+click / Alt+drag, Join of exactly the chosen ends,
// Average… (the AVERAGE dialog, Ctrl+Alt+J) and Join and Average (Ctrl+Alt+Shift+J). The check messages name the acceptance tests:
// AT-nn are the acceptance-test ids of the Pen checks, ST-nn those of the selection checks.
import { startEditor, check, noErrors, shotBoth, poly } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const tol = 0.025; // 1 px is about 0.011 in at this zoom
const at = (p, q, eps = tol) => !!p && !!q && Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps;
const pref = (patch) => page.evaluate((p) => window.jdvector.app.setPrefs(p), patch);
const sel = async () => (await ed.tool()).anchors;
const segs = () => page.evaluate(() => JSON.parse(JSON.stringify(window.jdvector.app.toolInstances.get('direct').selectedSegments())));
const zoom = () => page.evaluate(() => window.jdvector.app.view.s); // pixels per inch
const ids = async () => (await ed.paths()).map((p) => p.id);
const pts = (it, s = 0) => [it.subpaths[s].start, ...it.subpaths[s].segs.map((g) => g.p)];
const anchorsOf = (it) => it.subpaths.reduce((n, sp) => n + (sp.closed ? sp.segs.length : sp.segs.length + 1), 0);
/** Is there ink in the layer's colour within `r` px of the document point? (the overlay draws on the same canvas as the stage) */
const ink = (pt, color, r = 1, tol = 60) => page.evaluate(([p, c, rad, tolerance]) => {
  const a = window.jdvector.app;
  a.stage.drawNow();
  const cv = a.stage.canvas;
  const d = window.devicePixelRatio || 1;
  const [sx, sy] = a.view.toScreen(p);
  const x0 = Math.round(sx * d) - rad;
  const y0 = Math.round(sy * d) - rad;
  const w = 2 * rad + 1;
  const data = cv.getContext('2d').getImageData(x0, y0, w, w).data;
  const want = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  for (let i = 0; i < data.length; i += 4) {
    if (Math.abs(data[i] - want[0]) + Math.abs(data[i + 1] - want[1]) + Math.abs(data[i + 2] - want[2]) < tolerance) return true;
  }
  return false;
}, [pt, color, r, tol]);
/** Takes everything out of the drawing and puts the items in; resolves their ids. */
async function scene(items) {
  const all = await ids();
  if (all.length) await ed.run('object.delete', { ids: all });
  const made = await ed.addItems(items);
  await ed.settle();
  return made;
}
const STROKE = { stroke: '#222222' };
try {
  await pref({ smartGuides: false, snapPoints: false }); // exact numbers
  const color = (await ed.state()).layers[0].color;
  await page.keyboard.press('a');

  // ================= a segment is selected, not its two points =================
  const [rid] = await scene([poly([[2, 5], [6, 5], [6, 7.5], [2, 7.5]], { closed: true, fill: '#e9edf5', ...STROKE })]);
  let steps = (await ed.state()).steps;
  await ed.click([4, 5]);
  let st = await ed.state();
  check(st.selection.join() === rid && JSON.stringify(await sel()) === '{}', 'ST-42 / AT-67 (DSL-11): a click on a side selects the path with NO point selected (its four squares stay hollow)');
  check(JSON.stringify(await segs()) === JSON.stringify({ [rid]: [[0, 0]] }), 'ST-42 / AT-67: ... and that one segment is the selected one');
  check(st.steps === steps, 'selecting a segment is not a step in the history');
  const off = 1 / (await zoom());
  check(await ink([4, 5 + off], color, 0), 'AT-67: the selected segment is drawn thick in the layer color (a pixel 1 px beside it is ink)');
  check(!(await ink([6 + off, 6.25], color, 0)), 'AT-67: ... and the other sides are not');
  await ed.moveTo([9.5, 1]);
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-pass1-segment-selected'));
  // Shift adds a second segment, Shift again takes it out
  await ed.click([6, 6.25], { shift: true });
  check(JSON.stringify((await segs())[rid]) === JSON.stringify([[0, 0], [0, 1]]), 'DSL-11: Shift+click adds a second segment');
  await ed.click([6, 6.25], { shift: true });
  check(JSON.stringify((await segs())[rid]) === JSON.stringify([[0, 0]]), 'DSL-11: Shift+click on a selected segment takes it out');

  // ---- Delete removes that segment only ----
  steps = (await ed.state()).steps;
  await page.keyboard.press('Delete');
  st = await ed.state();
  let it = await ed.item(rid);
  check(it && it.subpaths[0].closed === false && it.subpaths[0].segs.length === 3 && anchorsOf(it) === 4, 'AT-36 (ANC-5/6): Delete on a selected side: an open path with 4 anchors and 3 segments is left');
  check(at(it.subpaths[0].start, [6, 5]) && at(it.subpaths[0].segs.at(-1).p, [2, 5]), 'AT-36: the gap is where the side was (the path runs from (6,5) round to (2,5))');
  check(st.steps === steps + 1 && st.undo === 'Delete segment', `AT-36: one undo step named "${st.undo}"`);
  check(st.selection.join() === rid, 'the path stays selected');
  await page.keyboard.press('Control+z');
  it = await ed.item(rid);
  check(it.subpaths[0].closed === true && it.subpaths[0].segs.length === 4, 'AT-36: Ctrl+Z closes it again');
  await ed.click([9.5, 1]);

  // ---- Delete on a corner takes the corner AND the two sides that met there ----
  await ed.click([6, 5]);
  check(JSON.stringify(await sel()) === JSON.stringify({ [rid]: [[0, 1]] }), 'ST-40 (DIR-01): a click on a corner selects that point');
  steps = (await ed.state()).steps;
  await page.keyboard.press('Delete');
  st = await ed.state();
  it = await ed.item(rid);
  check(it && it.subpaths[0].closed === false && it.subpaths[0].segs.length === 2 && anchorsOf(it) === 3, 'ST-48 (DIR-09) / AT-37 (ANC-5): Delete on a corner: the path opens, the two sides that met in the corner are gone, two are left');
  check(JSON.stringify(pts(it)) === JSON.stringify([[6, 7.5], [2, 7.5], [2, 5]]), `the two sides that are left, in path order: ${JSON.stringify(pts(it))}`);
  check(st.steps === steps + 1 && st.undo === 'Delete points', `ST-48: one undo step named "${st.undo}"`);
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 1]);

  // ---- two sides together (a click, then Shift+click) ----
  await ed.click([4, 5]);
  await ed.click([6, 6.25], { shift: true });
  await page.keyboard.press('Delete');
  it = await ed.item(rid);
  check(it && it.subpaths[0].closed === false && it.subpaths[0].segs.length === 2 && anchorsOf(it) === 3, 'ANC-5/6: two sides selected (Shift) go together: one open path of the other two sides, one step');
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 1]);

  // ---- Alt+click selects the whole path's points; Alt+drag moves a copy ----
  await ed.click([4, 7.5], { alt: true });
  const all = (await sel())[rid] || [];
  check(all.length === 4 && JSON.stringify(await segs()) === '{}', 'DSL-15 (DIR-11): Alt+click on a path selects all its points');
  await ed.click([9.5, 1]);
  steps = (await ed.state()).steps;
  await ed.drag([4, 7.5], [7, 7.5], { alt: true });
  st = await ed.state();
  const rects = await ed.paths();
  check(rects.length === 2 && st.steps === steps + 1, 'DSL-15: Alt+drag leaves the original and makes a copy, in ONE step');
  const orig = rects.find((p) => p.id === rid);
  const copy = rects.find((p) => p.id !== rid);
  check(at(orig.subpaths[0].start, [2, 5]) && at(copy.subpaths[0].start, [5, 5]), `DSL-15: the copy moved by the drag (3 in right), the original did not: ${JSON.stringify(copy.subpaths[0].start)}`);
  check(st.undo === 'Move', `the step is named "${st.undo}"`);
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 1]);

  // ================= hover: what a press would take =================
  await ed.moveTo([9.5, 1]);
  await ed.frames();
  const idle = (await ed.tool()).cursor;
  check(!(await ink([6, 5], color, 1)), 'AT-61 / DIR-10: nothing is drawn on an unselected path\'s corner while the pointer is elsewhere');
  await ed.moveTo([6.02, 5.01]);
  await ed.frames();
  let t = await ed.tool();
  check(await ink([6, 5], color, 1), 'ST-49 (DIR-10): the point under the pointer grows and fills in the layer color');
  check(t.cursor !== idle && t.cursor !== 'move', `ST-49: the cursor over a point is not the idle one nor the generic move cursor: ${t.cursor.slice(0, 40)}`);
  await ed.moveTo([4, 5 + 0.0]);
  await ed.frames();
  check(await ink([4, 5 + off], color, 0), 'DIR-10: the segment under the pointer is drawn thick');
  check(!(await ink([6 + off, 6.25], color, 0)), 'DIR-10: the other sides are not');
  console.log('shots', await shotBoth(page, 'jdvector-pass1-hover-segment'));
  await ed.moveTo([9.5, 1]);
  await ed.frames();
  check(!(await ink([4, 5 + off], color, 0)) && (await ed.tool()).cursor === idle, 'leaving the path clears the highlight and the cursor');

  // ================= an open path falls in two =================
  const [oid] = await scene([poly([[1, 3], [3, 3.6], [5, 3], [7, 3.6], [9, 3]], { fill: null, stroke: '#00aa00' })]);
  await ed.click([5, 3]);
  steps = (await ed.state()).steps;
  await page.keyboard.press('Delete');
  st = await ed.state();
  const pieces = await ed.paths();
  check(pieces.length === 2 && st.steps === steps + 1, 'AT-37 (ANC-5): Delete on the middle point of an open path: two paths, one step');
  check(pieces[0].id === oid && pieces[1].id !== oid && pieces.every((p) => p.style.stroke.color === '#00aa00'), 'AT-37: the first piece keeps the id, the second is a new path with the same look');
  check(at(pts(pieces[0]).at(-1), [3, 3.6]) && at(pts(pieces[1])[0], [7, 3.6]), 'AT-37: the middle point and the two segments that met in it are gone; the other points are where they were');
  check(st.selection.length === 2, 'both pieces are selected');
  await page.keyboard.press('Control+z');
  check((await ed.paths()).length === 1 && anchorsOf(await ed.item(oid)) === 5, 'AT-37: Ctrl+Z puts the one path back');
  // every point selected: the path goes
  await ed.drag([0.5, 2.4], [9.6, 4.2]);
  await page.keyboard.press('Delete');
  check((await ed.paths()).length === 0, 'ANC-5: Delete with every point selected deletes the path');
  await page.keyboard.press('Control+z');

  // ================= handles of the neighbours (DISP-3) =================
  const bez = { type: 'path', subpaths: [{ closed: false, start: [1, 1.2], segs: [
    { k: 'C', c1: [2, 2.2], c2: [4, 2.2], p: [5, 1.2] },
    { k: 'C', c1: [6, 0.2], c2: [8, 0.2], p: [9, 1.2] },
    { k: 'C', c1: [10, 2.2], c2: [10.4, 2.4], p: [10.6, 1.2] },
  ] }], style: { fill: null, stroke: { color: '#222222', width: 1 / 72 } } };
  const [bid] = await scene([bez]);
  await ed.moveTo([9.5, 7]);
  await ed.click([9.3, 5]); // empty paper
  await ed.click([5, 1.2]);
  check(JSON.stringify(await sel()) === JSON.stringify({ [bid]: [[0, 1]] }), 'DISP-1/2: the middle point is selected');
  const r3 = 3 / (await zoom());
  check(await ink([4 + r3, 2.2], color, 2, 110) || await ink([4 - r3, 2.2], color, 2, 110), 'AT-62 (DISP-3): the selected point shows its own in-handle');
  check(await ink([2 + r3, 2.2], color, 2, 110) || await ink([2 - r3, 2.2], color, 2, 110), 'AT-62 (DISP-3): and the handle of the point before it that belongs to the segment between them');
  check(await ink([8 + r3, 0.2], color, 2, 110) || await ink([8 - r3, 0.2], color, 2, 110), 'AT-62 (DISP-3): and the handle of the point after it that belongs to the segment between them');
  check(!(await ink([10 + r3, 2.2], color, 2, 110) || await ink([10 - r3, 2.2], color, 2, 110)), 'AT-62: but not the handle of a segment that does not touch it');
  await ed.moveTo([9.5, 7]);
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-pass1-neighbour-handles'));

  // ================= Join: exactly the chosen ends (AT-68) =================
  // A runs (1,2)-(4,2); B runs (9,2)-(1.5,2): the nearest ends are A.start and B.end, the chosen ones are A.end and B.start
  const [ja, jb] = await scene([poly([[1, 2], [4, 2]], { fill: null, stroke: '#111111' }), poly([[9, 2], [1.5, 2]], { fill: null, stroke: '#222222' })]);
  await ed.drag([3.6, 1.6], [4.4, 2.4]);
  await ed.drag([8.6, 1.6], [9.4, 2.4], { shift: true });
  check(JSON.stringify(await sel()) === JSON.stringify({ [ja]: [[0, 1]], [jb]: [[0, 0]] }), 'AT-68: two end points on two paths are selected with boxes');
  steps = (await ed.state()).steps;
  await page.keyboard.press('Control+j');
  st = await ed.state();
  let one = await ed.paths();
  check(one.length === 1 && one[0].subpaths[0].closed === false, 'AT-68 (OBJ-1): Ctrl+J: ONE open path');
  check(JSON.stringify(pts(one[0])) === JSON.stringify([[1, 2], [4, 2], [9, 2], [1.5, 2]]), `AT-68: the chosen ends met (A.end to B.start), not the nearer pair: ${JSON.stringify(pts(one[0]))}`);
  check(st.steps === steps + 1 && st.undo === 'Join', `AT-68: one undo step named "${st.undo}"`);
  await page.keyboard.press('Control+z');
  check((await ed.paths()).length === 2, 'Ctrl+Z gives the two paths back');
  // whole paths with the Selection tool: the nearest ends (AT-69)
  await page.keyboard.press('v');
  await ed.select([ja, jb]);
  await page.keyboard.press('Control+j');
  one = await ed.paths();
  check(one.length === 1 && JSON.stringify(pts(one[0])).includes('[1.5,2],[1,2]'), `AT-69 (OBJ-2): two paths selected with V: joined at the nearest ends: ${JSON.stringify(pts(one[0]))}`);
  check(one[0].style.stroke.color === '#222222', 'AT-71 (OBJ-4): the joined path has the look of the topmost');
  // a single open path closes (AT-70)
  await page.keyboard.press('Control+j');
  check((await ed.paths())[0].subpaths[0].closed === true, 'AT-70 (OBJ-3): Ctrl+J on the one open path closes it');
  // nothing to join (AT-72)
  steps = (await ed.state()).steps;
  await page.keyboard.press('Control+j');
  const jitems = await ed.menuItems('Object', 'Path');
  check(jitems.find((i) => i.id === 'path.join')?.disabled === true && (await ed.state()).steps === steps, 'AT-72 (OBJ-5): a closed path only: Join is greyed out and Ctrl+J changes nothing');
  await page.keyboard.press('a');

  // ================= Average and Join and Average =================
  const [pa, pb] = await scene([poly([[1, 3], [3, 3.5]], { fill: null, stroke: '#111111' }), poly([[5, 4.5], [8, 4]], { fill: null, stroke: '#222222' })]);
  const ends = async () => {
    await ed.click([9.5, 7]);
    await ed.click([3, 3.5]);
    await ed.click([5, 4.5], { shift: true });
  };
  await ends();
  check(JSON.stringify(await sel()) === JSON.stringify({ [pa]: [[0, 1]], [pb]: [[0, 0]] }), 'two end points selected, one on each path');
  const items = await ed.menuItems('Object', 'Path');
  const avg = items.find((i) => i.id === 'path.average');
  const jav = items.find((i) => i.id === 'path.joinAverage');
  check(avg && avg.label === 'Average…' && avg.keys === 'Ctrl+Alt+J' && !avg.disabled, `OBJ-6: Object > Path has "${avg?.label}" with ${avg?.keys}`);
  check(jav && jav.label === 'Join and Average' && jav.keys === 'Ctrl+Alt+Shift+J' && !jav.disabled, `OBJ-7: ... and "${jav?.label}" with ${jav?.keys}`);
  await ed.menu('Object', 'path.average', 'Path');
  await ed.waitDialog('AVERAGE');
  let dlg = await ed.dialog();
  check(dlg.title === 'AVERAGE' && /Horizontal \(the points line up at one height\)/.test(dlg.text) && /Vertical \(the points line up one above the other\)/.test(dlg.text) && /Both \(the points meet in one spot\)/.test(dlg.text), `OBJ-6: the AVERAGE dialog offers the three choices: ${JSON.stringify(dlg.text)}`);
  check(await page.locator('.jdv-shade input[type=radio]:checked').evaluate((el) => el.value) === 'both', 'OBJ-6: Both is the default');
  console.log('shots', await shotBoth(page, 'jdvector-pass1-average-dialog'));
  steps = (await ed.state()).steps;
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  let p1 = await ed.item(pa);
  let p2 = await ed.item(pb);
  check(at(p1.subpaths[0].segs[0].p, [4, 4]) && at(p2.subpaths[0].start, [4, 4]), `AT-73 (OBJ-6): Both: the two end points meet at their middle (4, 4): ${JSON.stringify([p1.subpaths[0].segs[0].p, p2.subpaths[0].start])}`);
  check(at(p1.subpaths[0].start, [1, 3]) && at(p2.subpaths[0].segs[0].p, [8, 4]), 'AT-73: the other points did not move');
  check(st.steps === steps + 1 && st.undo === 'Average', `AT-73: one undo step named "${st.undo}"`);
  await page.keyboard.press('Control+z');
  // the key, and the other choices
  await ends();
  await page.keyboard.press('Control+Alt+j');
  await ed.waitDialog('AVERAGE');
  await page.locator('.jdv-shade').last().locator('label:has-text("Horizontal (the points line up") input').check();
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  p1 = await ed.item(pa);
  p2 = await ed.item(pb);
  check(at(p1.subpaths[0].segs[0].p, [3, 4]) && at(p2.subpaths[0].start, [5, 4]), `AT-73 (OBJ-6): Ctrl+Alt+J and Horizontal: both points at the same height (4), each keeping its left-right place: ${JSON.stringify([p1.subpaths[0].segs[0].p, p2.subpaths[0].start])}`);
  await page.keyboard.press('Control+z');
  await ends();
  await page.keyboard.press('Control+Alt+j');
  await ed.waitDialog('AVERAGE');
  check(await page.locator('.jdv-shade input[type=radio]:checked').evaluate((el) => el.value) === 'horizontal', 'OBJ-6: the dialog remembers the last choice');
  await page.locator('.jdv-shade').last().locator('label:has-text("Vertical (the points line up") input').check();
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  p1 = await ed.item(pa);
  p2 = await ed.item(pb);
  check(at(p1.subpaths[0].segs[0].p, [4, 3.5]) && at(p2.subpaths[0].start, [4, 4.5]), 'AT-73 (OBJ-6): Vertical: both at the same left-right place (4), each keeping its height');
  await page.keyboard.press('Control+z');
  // Cancel changes nothing
  await ends();
  steps = (await ed.state()).steps;
  await page.keyboard.press('Control+Alt+j');
  await ed.waitDialog('AVERAGE');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  check((await ed.state()).steps === steps, 'Cancel changes nothing');
  // Join and Average (AT-74)
  await page.keyboard.press('Control+Alt+Shift+j');
  st = await ed.state();
  one = await ed.paths();
  check(one.length === 1 && one[0].subpaths[0].closed === false && anchorsOf(one[0]) === 3, 'AT-74 (OBJ-7): Ctrl+Alt+Shift+J on two end points: ONE path with the two ends made one point');
  check(at(pts(one[0])[1], [4, 4]) && at(pts(one[0])[0], [1, 3]) && at(pts(one[0])[2], [8, 4]), `AT-74: the joint is at the middle of the two ends: ${JSON.stringify(pts(one[0]))}`);
  check(one[0].subpaths[0].segs.every((s) => s.k === 'L'), 'AT-74: a corner point (no handles)');
  check(st.steps === steps + 1 && st.undo === 'Join and average', `AT-74: ONE undo step named "${st.undo}"`);
  await page.keyboard.press('Control+z');
  check((await ed.paths()).length === 2 && at((await ed.item(pa)).subpaths[0].segs[0].p, [3, 3.5]), 'AT-74: Ctrl+Z puts both paths back where they were');
  // Average is greyed out with fewer than two points
  await ed.click([9.5, 7]);
  await ed.click([3, 3.5]);
  const less = (await ed.menuItems('Object', 'Path')).find((i) => i.id === 'path.average');
  check(less.disabled === true, 'OBJ-15: Average… is greyed out with one point selected');

  console.log('shots', await shotBoth(page, 'jdvector-pass1-paths'));
  noErrors(errors);
} finally {
  await ed.close();
}
