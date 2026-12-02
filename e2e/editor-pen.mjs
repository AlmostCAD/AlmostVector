// Pen tool, with the real mouse and keyboard: a corner click, a smooth drag, Alt breaking the handle, Shift holding 45 degrees (the point and
// the handle), closing by a click and by a drag, carrying on from either end of a path, adding and deleting a point by hovering, Escape,
// a lone point taken back, Undo taking the last point away while the Pen goes on, snapping onto another object's corner (F3 turns it off).
// Every click or drag is ONE command: the path grows one undo step at a time.
import { startEditor, check, noErrors, shotBoth, near } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const tol = 0.02; // 1 px is about 0.011 in at this zoom
const at = (p, q, eps = tol) => !!p && !!q && Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps;
const last = (it, s = 0) => it.subpaths[s].segs.at(-1);
const hoverHint = async (pt) => {
  await ed.moveTo(pt);
  await ed.frames();
  return ed.tool();
};
try {
  // ---- the tool: strip button, key, tooltip, words, cursor ----
  const penTip = await page.locator('.jdv-tool[data-tool="pen"]').getAttribute('title');
  check(penTip.split('\n')[0] === 'Pen (P)' && /carry on, the first point to close it/.test(penTip.split('\n')[1] || ''), `the strip button says "Pen (P)", and under it how to carry on a path and how to close it: "${penTip.split('\n')[1]}"`);
  await page.keyboard.press('p');
  let t = await ed.tool();
  check(t.id === 'pen' && /^Click to start a path/.test(t.hint), `the P key picks the Pen and the status bar says what it does: "${t.hint}"`);
  check(t.cursor.includes('data:image/svg+xml'), 'the pointer is the pen drawing');

  // ---- corner points: a click each ----
  await ed.click([2, 2]);
  await ed.click([4, 2]);
  await ed.click([4, 4]);
  let st = await ed.state();
  check(st.layers[0].items.length === 1, 'three clicks make ONE path');
  const id = st.layers[0].items[0].id;
  let it = await ed.item(id);
  check(it.subpaths[0].segs.length === 2 && it.subpaths[0].segs.every((s) => s.k === 'L'), 'corner points are joined by straight lines');
  check(at(it.subpaths[0].start, [2, 2]) && at(it.subpaths[0].segs[0].p, [4, 2]) && at(it.subpaths[0].segs[1].p, [4, 4]), 'the points are where the clicks were');
  check(st.steps === 3 && st.undo === 'Add point' && !it.subpaths[0].closed, 'one undo step per click (Start path, Add point, Add point), the path is open');
  check(st.selection.join() === id, 'the new path is selected');

  // ---- the ghost: where the next segment would run ----
  await ed.moveTo([6, 4]);
  await ed.frames();
  t = await ed.tool();
  check(t.preview?.extra === 1, 'while a path is being drawn a thin ghost shows the segment to the pointer');
  const ghost = await page.evaluate(() => JSON.parse(JSON.stringify(window.jdvector.app.preview.extra[0].item.subpaths[0])));
  check(at(ghost.start, [4, 4]) && ghost.segs[0].k === 'L' && at(ghost.segs[0].p, [6, 4]), 'the ghost runs from the last point to the pointer');
  check(/^Click for a corner, drag for a curve/.test(t.hint), 'the status bar explains clicks and drags while drawing');

  // ---- a smooth point: drag; the handle follows the pointer, its twin mirrors it ----
  await ed.drag([2, 4], [1, 5]);
  it = await ed.item(id);
  let seg = last(it);
  check(seg.k === 'C' && at(seg.p, [2, 4]) && at(seg.c2, [3, 3]), `a drag makes a smooth point: the in-handle is the mirror of the pointer: ${JSON.stringify(seg.c2)}`);
  check(at(it.subpaths[0].tail, [1, 5]), 'the out-handle (the path\'s tail) is where the pointer went');
  st = await ed.state();
  check(st.steps === 4 && st.undo === 'Add point', 'the drag was ONE undo step');
  t = await ed.tool();
  check(t.preview === null, 'no preview is left behind after the release');

  // ---- Alt during the drag breaks the twin ----
  await ed.moveTo([6, 4]);
  await page.mouse.down();
  await ed.moveTo([7, 4]);
  await page.keyboard.down('Alt');
  await ed.moveTo([6, 5]);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  it = await ed.item(id);
  seg = last(it);
  check(at(seg.p, [6, 4]) && at(it.subpaths[0].tail, [6, 5]), 'Alt: the out-handle follows the pointer to its end');
  check(at(seg.c2, [5, 4]), `Alt: the in-handle stays where it was when Alt went down (the mirror of the earlier pointer), not mirrored: ${JSON.stringify(seg.c2)}`);

  // ---- Shift: the point on a 45 degree line from the last point; the handle in 45 degree steps ----
  await ed.click([8, 4.4], { shift: true });
  it = await ed.item(id);
  seg = last(it);
  check(near(seg.p[1], 4, 1e-6) && near(seg.p[0], 8, tol), `Shift + click: the point lies on the horizontal line from the last point: ${JSON.stringify(seg.p)}`);
  await ed.drag([9, 3], [9.9, 3.1], { shift: true });
  it = await ed.item(id);
  seg = last(it);
  check(near(it.subpaths[0].tail[1], seg.p[1], 1e-6) && near(it.subpaths[0].tail[0], 9.9, tol), `Shift + drag: the handle is held to the horizontal: ${JSON.stringify(it.subpaths[0].tail)}`);
  check(near(seg.c2[1], seg.p[1], 1e-6), 'and its twin is on the same line');

  // ---- Escape ends the path; it stays selected ----
  await page.keyboard.press('Escape');
  st = await ed.state();
  check(st.layers[0].items.length === 1 && st.selection.join() === id, 'Escape ends the path and leaves it selected');
  t = await ed.tool();
  check(/^Click to start a path/.test(t.hint), 'the status bar is back to "start a path"');
  const stepsAfterFirst = st.steps;

  // ---- closing by a click on the first point ----
  await ed.click([1, 6]);
  await ed.click([3, 6]);
  await ed.click([3, 8]);
  st = await ed.state();
  check(st.layers[0].items.length === 2, 'the next click starts a second path (the first one was ended)');
  const id2 = st.layers[0].items[1].id;
  t = await hoverHint([1, 6]);
  check(/^Click to close the path/.test(t.hint), `over the first point the Pen offers to close: "${t.hint}"`);
  await ed.click([1, 6]);
  st = await ed.state();
  it = await ed.item(id2);
  check(it.subpaths[0].closed && it.subpaths[0].segs.length === 3 && st.undo === 'Close path', 'a click on the first point closes the path (one undo step, Close path)');
  check(last(it).k === 'L' && at(last(it).p, [1, 6]), 'the closing segment is a straight line back to the start');
  await ed.click([5, 6]);
  check((await ed.state()).layers[0].items.length === 3, 'after closing, the next click starts a new path');
  await ed.click([7, 6]);
  await ed.click([7, 8]);

  // ---- closing by a drag on the first point: the closing curve is shaped ----
  const id3 = (await ed.state()).layers[0].items[2].id;
  await ed.drag([5, 6], [4, 7]);
  it = await ed.item(id3);
  seg = last(it);
  check(it.subpaths[0].closed && seg.k === 'C' && at(seg.c2, [6, 5]) && at(seg.p, [5, 6]), `a drag on the first point closes with a curve: the end handle is the mirror of the pointer ${JSON.stringify(seg.c2)}`);
  await page.keyboard.press('Escape'); // nothing is being drawn: Escape clears the selection, as in the other tools
  st = await ed.state();
  check(st.selection.length === 0, 'with nothing being drawn, Escape deselects');

  // ---- carrying on from the end of a selected path ----
  await ed.select([id]);
  const endPt = last(await ed.item(id)).p;
  const stepsBefore = (await ed.state()).steps;
  t = await hoverHint(endPt);
  check(/^Click to carry on/.test(t.hint), `over the end of a selected open path: "${t.hint}"`);
  await ed.click(endPt);
  check((await ed.state()).steps === stepsBefore, 'the click that picks the end up changes nothing in the drawing');
  const anchorsBefore = (await ed.item(id)).subpaths[0].segs.length + 1;
  await ed.click([10.5, 2]);
  it = await ed.item(id);
  check(it.subpaths[0].segs.length + 1 === anchorsBefore + 1 && at(last(it).p, [10.5, 2]), 'the next click adds a point to the SAME path');
  await page.keyboard.press('Enter');
  check(!(await ed.tool()).hint.startsWith('Click for a corner'), 'Enter ends the path too');

  // ---- carrying on from the START of an open path turns it round first ----
  await ed.click([1, 1]);
  await ed.click([2, 1]);
  await page.keyboard.press('Escape');
  const id4 = (await ed.state()).selection[0];
  await ed.click([1, 1]);
  st = await ed.state();
  check(st.undo === 'Reverse direction', 'a click on the start of an open path turns the path round (Reverse direction) so the Pen can carry on');
  await ed.click([1, 2]);
  it = await ed.item(id4);
  check(at(it.subpaths[0].start, [2, 1]) && at(last(it).p, [1, 2]) && it.subpaths[0].segs.length === 2, 'the path now runs from the old end, round the old start, to the new point');
  await page.keyboard.press('Escape');

  // ---- add a point by hovering a segment; delete one by hovering a point ----
  await ed.select([id2]);
  t = await hoverHint([2, 6]);
  check(/^Click to add a point on this segment/.test(t.hint) && t.cursor.includes('data:image/svg+xml'), `over a segment of a selected path: "${t.hint}"`);
  let n = (await ed.item(id2)).subpaths[0].segs.length;
  await ed.click([2, 6]);
  it = await ed.item(id2);
  st = await ed.state();
  check(it.subpaths[0].segs.length === n + 1 && st.undo === 'Add anchor point', 'a click on the segment adds a point there (one undo step)');
  check(it.subpaths[0].segs.every((s) => s.k === 'L') && at(it.subpaths[0].segs[0].p, [2, 6]), 'and the path still has the same shape: the new point lies on the line');
  t = await hoverHint([3, 6]);
  check(/^Click to delete this point/.test(t.hint), `over a point of a selected path: "${t.hint}"`);
  n = (await ed.item(id2)).subpaths[0].segs.length;
  await ed.click([3, 6]);
  st = await ed.state();
  check((await ed.item(id2)).subpaths[0].segs.length === n - 1 && st.undo === 'Delete points', 'a click on the point deletes it');
  await page.keyboard.press('Escape');

  // ---- a lone point is taken back: Escape, and picking another tool ----
  await ed.settle(); // what is in the drawing now is the starting point: saved, nothing selected
  await page.keyboard.press('p');
  const count = (await ed.state()).layers[0].items.length;
  const base = await ed.state();
  await ed.click([9, 7]);
  check((await ed.state()).layers[0].items.length === count + 1, 'one click starts a path with a single point');
  await page.keyboard.press('Escape');
  st = await ed.state();
  check(st.layers[0].items.length === count, 'Escape takes the lone point back');
  check(st.steps === base.steps && st.undo === base.undo && st.redo === base.redo && st.dirty === false, `and it leaves no trace: no step in the history (${st.steps}), Undo still says "${st.undo}", nothing to redo, the drawing is not marked unsaved`);
  await ed.click([9, 7]);
  await page.keyboard.press('v');
  st = await ed.state();
  check(st.layers[0].items.length === count && st.tool === 'select', 'picking another tool takes it back too');
  check(st.steps === base.steps && st.undo === base.undo && st.dirty === false, 'with no trace either');
  await page.keyboard.press('p');

  // ---- a drag on the very first point: ONE undo step, and the handle is kept ----
  await ed.drag([9, 6], [10, 6.5]);
  st = await ed.state();
  const first = st.layers[0].items.at(-1);
  check(st.steps === base.steps + 1 && st.undo === 'Start path', `a drag on the very first point is ONE undo step (${st.undo})`);
  it = await ed.item(first.id);
  check(at(it.subpaths[0].start, [9, 6]) && at(it.subpaths[0].tail, [10, 6.5]), `the path starts at the press and keeps the dragged handle as its tail (${JSON.stringify(it.subpaths[0].tail)})`);
  await ed.click([11, 6]);
  it = await ed.item(first.id);
  check(it.subpaths[0].segs[0].k === 'C' && at(it.subpaths[0].segs[0].c1, [10, 6.5]), 'the next point is joined with a curve that leaves along that handle');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  st = await ed.state();
  check(st.steps === base.steps && st.layers[0].items.length === count, 'two undos take the whole path away: the drag was a single step');
  await page.keyboard.press('Escape');

  // ---- Undo takes the last point away and the Pen goes on from there ----
  await page.keyboard.press('p');
  await ed.click([1, 3]);
  await ed.click([2, 3.5]);
  await ed.click([3, 3]);
  const id5 = (await ed.state()).selection[0];
  await page.keyboard.press('Control+z');
  check((await ed.item(id5)).subpaths[0].segs.length === 1, 'Ctrl+Z takes the last point away');
  await ed.click([3, 4]);
  it = await ed.item(id5);
  check(it.subpaths[0].segs.length === 2 && at(last(it).p, [3, 4]), 'and the next click goes on with the same path');
  await page.keyboard.press('Escape');

  // ---- snapping: the first point lands exactly on another object's corner; F3 turns it off (D150: Ctrl is "grab points" now) ----
  const [box] = await ed.addRects([{ x: 6, y: 1, w: 2, h: 1 }]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('p');
  await ed.click([6.02, 1.02]);
  const p6 = (await ed.state()).selection[0];
  it = await ed.item(p6);
  check(near(it.subpaths[0].start[0], 6, 1e-9) && near(it.subpaths[0].start[1], 1, 1e-9), `the point snaps exactly onto the corner: ${JSON.stringify(it.subpaths[0].start)}`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('F3');
  await ed.click([8.02, 2.03]);
  it = await ed.item((await ed.state()).selection[0]);
  check(!near(it.subpaths[0].start[0], 8, 1e-3) && at(it.subpaths[0].start, [8.02, 2.03], 0.01), `F3 turns snapping off: the point is where the pointer was ${JSON.stringify(it.subpaths[0].start)}`);
  await page.keyboard.press('F3');
  await page.keyboard.press('Escape');
  void box;

  // ---- how it looks: a smooth point being dragged out ----
  await page.keyboard.press('Escape');
  await ed.click([1.5, 7.2]);
  await ed.click([3, 7.2]);
  await ed.drag([4.5, 7.8], [5.4, 7.2], { hold: true });
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-pen'));
  await page.mouse.up();
  await page.keyboard.press('Escape');

  noErrors(errors);
} finally {
  await ed.close();
}
