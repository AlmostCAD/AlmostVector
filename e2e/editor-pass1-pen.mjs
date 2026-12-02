// Pass 1, the Pen and snapping, with the real mouse and keyboard (acceptance tests AT-1, AT-8 to AT-13, AT-18,
// AT-19, AT-24, AT-25 and the workflow W1, named in the check messages; D150 for snapping):
//   - going from a curve back to a line: a click on the last point takes its handle back, a drag from it pulls one out (PEN-10, PEN-11);
//   - Alt over a point converts it (PEN-12); Ctrl is Direct Selection while it is down, Ctrl+click on empty space ends the path (PEN-13/14);
//   - Space moves the point being placed (PEN-15: needs the workspace to ask the tool first - the check says so if that is not in yet);
//   - Delete and Backspace take the last point back, Undo too (PEN-18/19); a click on the end of another path joins them (PEN-25);
//   - the cursors (PEN-1/32) and the hints; F3 / View > Snapping and the Preferences note; Ctrl no longer turns snapping off (D150);
//   - W1, the duct flange: lines, a curve, back to lines, closed.
import { startEditor, check, noErrors, shotBoth, near, poly } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const tol = 0.02; // 1 px is about 0.011 in at this zoom
const at = (p, q, eps = tol) => !!p && !!q && Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps;
const last = (it, s = 0) => it.subpaths[s].segs.at(-1);
const key = (k) => page.keyboard.press(k);
const prefs = async () => (await ed.state()).prefs;
const pathsNow = async () => (await ed.state()).layers.flatMap((l) => l.items);
const newest = async () => (await ed.paths()).at(-1);
/** Ends the path being drawn and clears the selection, so the next click starts afresh. */
const reset = async () => {
  await key('Escape');
  await key('Escape');
};
const hover = async (pt, opts) => {
  await ed.moveTo(pt, opts);
  await ed.frames();
  return ed.tool();
};
const cursors = new Map();
try {
  // ---- AT-1: the tool, the hint, the cursor with the new-path badge ----
  await key('p');
  let t = await ed.tool();
  check(t.id === 'pen' && /^Click to start a path/.test(t.hint), `AT-1: P picks the Pen, the hint says "${t.hint}"`);
  check(t.cursor.includes('data:image/svg+xml'), 'AT-1: the pointer is the pen drawing');
  t = await hover([9, 7.5]);
  cursors.set('new', t.cursor);
  check(t.cursor.includes('data:image/svg+xml'), 'AT-1: with nothing being drawn the pen has the new-path badge (the asterisk)');

  // ---- AT-8 PEN-10: a click on the last point after a smooth point takes the handle back ----
  await ed.click([1, 1]);
  await ed.drag([3, 1], [4, 2]);
  let id = (await ed.state()).selection[0];
  let it = await ed.item(id);
  check(at(it.subpaths[0].tail, [4, 2]), 'AT-8: after a drag the last point has an out-handle');
  t = await hover([3, 1]);
  cursors.set('convert', t.cursor);
  check(/take the handle back/.test(t.hint) && t.cursor !== cursors.get('new'), `AT-8: over the last point the cursor changes and the hint says "${t.hint}"`);
  let st = await ed.state();
  const steps8 = st.steps;
  await ed.click([3, 1]);
  st = await ed.state();
  it = await ed.item(id);
  check(it.subpaths[0].tail === undefined && it.subpaths[0].segs.length === 1, 'AT-8: the click took the handle back and added no point');
  check(st.steps === steps8 + 1 && st.undo === 'Convert anchor point', `AT-8: one undo step, "${st.undo}"`);
  await ed.click([6, 1]);
  it = await ed.item(id);
  check(last(it).k === 'L' && at(last(it).p, [6, 1]), `AT-8: the next click makes a straight segment (${last(it).k})`);
  await reset();

  // ---- AT-9 PEN-11: a drag from the last (corner) point pulls a handle out ----
  await ed.click([1, 3]);
  await ed.click([3, 3]);
  id = (await ed.state()).selection[0];
  st = await ed.state();
  const steps9 = st.steps;
  await ed.drag([3, 3], [4, 4]);
  it = await ed.item(id);
  st = await ed.state();
  check(it.subpaths[0].segs.length === 1 && at(it.subpaths[0].tail, [4, 4]), 'AT-9: no point was added; the last point has a handle where the pointer went');
  check(st.steps === steps9 + 1, 'AT-9: one undo step');
  await ed.click([6, 3]);
  it = await ed.item(id);
  check(last(it).k === 'C' && at(last(it).c1, [4, 4]), 'AT-9: the next segment is a curve that leaves along the handle');
  await reset();

  // ---- AT-10 PEN-12: Alt over a point converts it ----
  await ed.click([1, 5]);
  await ed.drag([3, 5], [4, 6]);
  await ed.click([6, 5]);
  id = (await ed.state()).selection[0];
  await page.keyboard.down('Alt');
  t = await hover([3, 5]);
  check(t.cursor !== cursors.get('new') && /make it a corner/.test(t.hint), `AT-10: Alt over a point of the path: the turn cursor, "${t.hint}"`);
  await page.keyboard.up('Alt');
  st = await ed.state();
  const steps10 = st.steps;
  await ed.click([3, 5], { alt: true });
  it = await ed.item(id);
  check(at(it.subpaths[0].segs[0].c2, [3, 5], 1e-6) && at(it.subpaths[0].segs[1].c1, [3, 5], 1e-6), 'AT-10: Alt+click on a smooth point retracts both handles');
  check((await ed.state()).steps === steps10 + 1 && it.subpaths[0].segs.length === 2, 'AT-10: one step, no point added');
  await ed.drag([3, 5], [4, 6.2], { alt: true });
  it = await ed.item(id);
  check(at(it.subpaths[0].segs[1].c1, [4, 6.2]) && at(it.subpaths[0].segs[0].c2, [2, 3.8]), 'AT-10: Alt+drag from the corner pulls two equal, opposite handles');
  await ed.drag([4, 6.2], [5, 7], { alt: true });
  it = await ed.item(id);
  check(at(it.subpaths[0].segs[1].c1, [5, 7]) && at(it.subpaths[0].segs[0].c2, [2, 3.8]), 'AT-10: Alt+drag a handle moves that handle alone');
  await reset();

  // ---- AT-11 PEN-13: Ctrl+drag moves a placed point; the drawing carries on from the end ----
  await ed.click([1, 2]);
  await ed.click([4, 2]);
  await ed.click([4, 4]);
  id = (await ed.state()).selection[0];
  st = await ed.state();
  const steps11 = st.steps;
  await page.keyboard.down('Control');
  t = await hover([4, 2]);
  check(![...cursors.values()].includes(t.cursor), `AT-11: Ctrl held: the pointer is the Direct Selection arrow, no longer the pen (${t.cursor.slice(0, 24)})`);
  check(/Drag a point, handle or segment/.test(t.hint), `AT-11: the hint says what Ctrl does: "${t.hint}"`);
  await page.keyboard.up('Control');
  await ed.drag([4, 2], [5, 2], { ctrl: true });
  st = await ed.state();
  it = await ed.item(id);
  check(at(it.subpaths[0].segs[0].p, [5, 2]) && it.subpaths[0].segs.length === 2, 'AT-11: the point moved 1 inch right and no point was added');
  check(st.steps === steps11 + 1 && /Move/.test(st.undo), `AT-11: the drag is ONE undo step ("${st.undo}")`);
  t = await ed.tool();
  check(/^Click for a corner,/.test(t.hint) && t.cursor.includes('data:image/svg+xml'), 'AT-11: Ctrl let go: the Pen again, still drawing');
  const count11 = (await pathsNow()).length;
  await ed.click([7, 4]);
  it = await ed.item(id);
  check(it.subpaths[0].segs.length === 3 && at(last(it).p, [7, 4]) && (await pathsNow()).length === count11, 'AT-11: the next click carries on drawing from the same end of the same path');
  await reset();

  // ---- AT-12 PEN-14: Ctrl+click on empty space ends the path ----
  await ed.click([1, 6]);
  await ed.click([3, 6]);
  await ed.click([3, 7]);
  st = await ed.state();
  const steps12 = st.steps;
  const count12 = (await pathsNow()).length;
  await ed.click([9, 1.5], { ctrl: true });
  st = await ed.state();
  check(st.steps === steps12 && (await pathsNow()).length === count12, 'AT-12: Ctrl+click on empty space adds no point and no step');
  check(st.selection.length === 0 && st.tool === 'pen', 'AT-12: the path is deselected and the Pen is still the tool');
  await ed.click([9, 1.5]);
  check((await pathsNow()).length === count12 + 1, 'AT-12: the next click starts a new path');
  await reset();

  // ---- AT-13 PEN-15: Space moves the point being placed ----
  await ed.click([1, 1.2]);
  const spaceBase = (await ed.state()).steps;
  await ed.moveTo([8, 2]);
  await page.mouse.down();
  await ed.moveTo([9, 3]);
  const zoom0 = (await ed.state()).zoom;
  await page.keyboard.down('Space');
  await ed.moveTo([9.5, 3]);
  await ed.moveTo([10, 3]);
  await page.keyboard.up('Space');
  await page.mouse.up();
  id = (await ed.state()).selection[0];
  it = await ed.item(id);
  const placed = it.subpaths[0].segs.at(-1)?.p;
  const panned = Math.abs((await ed.state()).zoom - zoom0) > 1e-9 || !at(await ed.docAt(...(await ed.point([1, 1.2]))), [1, 1.2], 1e-6);
  check(it.subpaths[0].segs.length === 1 && at(placed, [9, 2]) && !panned && (await ed.state()).steps === spaceBase + 1,
    `AT-13: the point is where it was put down plus the move made with Space held (+1, 0): ${JSON.stringify(placed)}, one step, the view did not pan (needs the workspace hook app.tool.onSpace)`);
  await reset();

  // ---- AT-18 PEN-18 / AT-19 PEN-19: Delete, Backspace, Undo while drawing ----
  await ed.click([1, 6]);
  await ed.click([3, 6]);
  await ed.click([3, 7.5]);
  await ed.click([5, 7.5]);
  id = (await ed.state()).selection[0];
  st = await ed.state();
  const steps18 = st.steps;
  await key('Delete');
  it = await ed.item(id);
  st = await ed.state();
  check(it.subpaths[0].segs.length === 2 && st.steps === steps18 + 1 && st.undo === 'Delete point', `AT-18: Delete takes the last point back (${it.subpaths[0].segs.length + 1} points left), one undo step "${st.undo}"`);
  await key('Backspace');
  it = await ed.item(id);
  check(it.subpaths[0].segs.length === 1, 'AT-18: Backspace does the same');
  t = await ed.tool();
  check(/^Click for a corner,/.test(t.hint), 'AT-18: the Pen is still drawing');
  const count18 = (await pathsNow()).length;
  await ed.click([6, 6]);
  it = await ed.item(id);
  check(it.subpaths[0].segs.length === 2 && at(last(it).p, [6, 6]) && (await pathsNow()).length === count18, 'AT-18: the next click adds to the same path');
  await key('Control+z');
  it = await ed.item(id);
  check(it.subpaths[0].segs.length === 1, 'AT-19: Ctrl+Z takes the last point back');
  await ed.click([2, 7.5]);
  it = await ed.item(id);
  check(it.subpaths[0].segs.length === 2 && at(last(it).p, [2, 7.5]), 'AT-19: drawing carries on from the new end');
  await reset();

  // ---- AT-24 PEN-25: a click on the end of another open path joins them ----
  await ed.settle();
  const [b] = await ed.addItems([poly([[8, 4], [10, 4], [10, 6]])]);
  await ed.settle();
  await ed.click([1, 4]);
  await ed.click([4, 5]);
  id = (await ed.state()).selection[0];
  st = await ed.state();
  const steps24 = st.steps;
  const count24 = (await pathsNow()).length;
  t = await hover([10, 6]);
  cursors.set('connect', t.cursor);
  check(![...cursors.entries()].some(([k, v]) => k !== 'connect' && v === t.cursor) && /join the path to this end/.test(t.hint), `AT-24: over the end of the other path the connect cursor shows and the hint says "${t.hint}"`);
  await ed.click([10, 6]);
  st = await ed.state();
  it = await ed.item(id);
  check((await pathsNow()).length === count24 - 1 && (await ed.item(b)) === null, 'AT-24: ONE path now: the other one is used up');
  check(it.subpaths[0].segs.length === 4 && at(it.subpaths[0].segs[1].p, [10, 6]) && at(it.subpaths[0].segs[3].p, [8, 4]), 'AT-24: both are in it, the clicked end is the joint (one anchor), the other path turned round');
  check(st.steps === steps24 + 1 && st.undo === 'Connect paths', `AT-24: one undo step "${st.undo}"`);
  await key('Control+z');
  check((await pathsNow()).length === count24, 'AT-24: Undo gives both paths back');
  await reset();

  // ---- AT-25 PEN-26: continuing a path, the other end closes it ----
  await ed.settle();
  await ed.click([1, 1]);
  await ed.click([3, 1]);
  await ed.click([3, 3]);
  await key('Escape');
  id = (await ed.state()).selection[0];
  t = await hover([3, 3]);
  check(/carry on/.test(t.hint), 'AT-25: over the end of the selected path the Pen offers to carry on');
  await ed.click([3, 3]);
  t = await hover([1, 1]);
  cursors.set('close', t.cursor);
  check(/^Click to close the path/.test(t.hint) && t.cursor !== cursors.get('new') && t.cursor !== cursors.get('connect'), `AT-25: while continuing, the other end shows the close badge: "${t.hint}"`);
  await ed.click([1, 1]);
  it = await ed.item(id);
  check(it.subpaths[0].closed && (await ed.state()).undo === 'Close path', 'AT-25: the click closes the path');
  await reset();

  // ---- the cursors are different pictures ----
  const seen = new Set([...cursors.values()]);
  check(seen.size === cursors.size, `PEN-32: new path, turn, connect and close are ${seen.size} different pictures`);

  // ---- D150: F3 / View > Snapping; Ctrl no longer turns snapping off ----
  await ed.settle();
  const [box] = await ed.addRects([{ x: 6, y: 2, w: 2, h: 2 }]);
  await ed.settle();
  void box;
  const items = await ed.menuItems('View');
  const snapItem = items.find((i) => i.id === 'view.snapping');
  check(!!snapItem && snapItem.label === 'Snapping' && snapItem.keys === 'F3' && snapItem.checked === true, `D150: View has "Snapping" (F3), checked: ${JSON.stringify(snapItem)}`);
  check(items.findIndex((i) => i.id === 'view.snapping') < items.findIndex((i) => i.id === 'view.smartGuides'), 'D150: it comes first in the snapping group');
  await ed.click([6.02, 2.02]);
  it = await newest();
  check(near(it.subpaths[0].start[0], 6, 1e-9) && near(it.subpaths[0].start[1], 2, 1e-9), 'D150: a Pen click lands exactly on the corner of the box');
  await reset();
  await ed.drag([1, 7], [2, 7]); // a path with a point to grab
  await ed.click([4, 7]);
  await key('Escape');
  const grabId = (await ed.state()).selection[0];
  await ed.drag([4, 7], [8.02, 4.02], { ctrl: true });
  it = await ed.item(grabId);
  check(at(it.subpaths[0].segs.at(-1).p, [8, 4], 1e-9), `D150: Ctrl+drag (grabbing a point) still snaps onto the box corner: ${JSON.stringify(last(it).p)}`);
  await key('Control+z');
  await key('F3');
  let toasts = await ed.toasts();
  check((await prefs()).snapping === false && toasts.some((x) => x.text === 'Snapping off'), `D150: F3 switches Snapping off and a toast says "Snapping off" (${JSON.stringify(toasts.map((x) => x.text))})`);
  check((await ed.menuItems('View')).find((i) => i.id === 'view.snapping').checked === false, 'D150: the check mark in the View menu goes');
  check((await prefs()).snapPoints === true && (await prefs()).smartGuides === true, 'D150: the three other switches keep their own state');
  await ed.drag([4, 7], [8.02, 4.02], { ctrl: true });
  it = await ed.item(grabId);
  check(at(it.subpaths[0].segs.at(-1).p, [8.02, 4.02], 0.012), `D150: Snapping off: the point is where the pointer was ${JSON.stringify(last(it).p)}`);
  await key('Control+z');
  await key('F3');
  toasts = await ed.toasts();
  check((await prefs()).snapping === true && toasts.some((x) => x.text === 'Snapping on'), 'D150: F3 again: Snapping on, with its toast');
  // F3 in the middle of a drag (the Selection tool moves a box: the centre is pulled onto the box\'s centre, then not)
  await reset();
  await key('v');
  const [mover] = await ed.addRects([{ x: 1, y: 1, w: 2, h: 1, fill: '#4aa0e2' }]);
  await ed.settle();
  await ed.drag([2, 1.5], [7 + 0.03, 3 - 0.02], { hold: true });
  await key('F3');
  await ed.moveTo([7 + 0.03, 3 - 0.021]);
  await page.mouse.up();
  const mb = await ed.bounds(mover);
  check(!near(mb[0], 6, 0.009) && near(mb[0], 6.03, 0.02) && (await prefs()).snapping === false, `D150: F3 in the middle of a drag takes effect at once: the box follows the pointer ${JSON.stringify(mb)}`);
  await key('Control+z');
  await key('F3');
  await key('p');
  // the Preferences note
  await key('Control+,');
  await ed.waitDialog('PREFERENCES');
  const d = await ed.dialog();
  check(/F3 switches snapping on and off\. Smart Guides, Snap to Point and Snap to Grid are switched in the View menu/.test(d.text) && !/Hold Ctrl/.test(d.text), 'D150: the Preferences note under the snap distance reads "F3 switches snapping on and off ..."');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();

  // ---- W1: a duct flange with lines, a curve, back to lines, closed ----
  await ed.run('object.delete', { ids: (await pathsNow()).map((x) => x.id) }); // a clean sheet: the earlier paths have ends the Pen would join
  await ed.settle();
  await key('p');
  const countW = (await pathsNow()).length;
  const stepsW = (await ed.state()).steps;
  await ed.click([1, 1.5]);
  await ed.click([4, 1.5]);
  await ed.drag([6, 1.5], [7, 1.5]);
  await ed.drag([6.5, 4], [5.5, 4]);
  await ed.click([6.5, 4]);
  await ed.click([1, 4]);
  await hover([1, 1.5]);
  await ed.click([1, 1.5]);
  const flange = await newest();
  const sp = flange.subpaths[0];
  const kinds = sp.segs.map((s) => s.k).join('');
  check(sp.closed && (await pathsNow()).length === countW + 1, 'W1: one closed path');
  check(kinds === 'LCCLL', `W1: a straight run, a curve (two curve segments, smooth points), then lines again, closed by a line: ${kinds}`);
  check(sp.segs.at(-1).k === 'L' && sp.segs.at(-2).k === 'L' && at(sp.segs.at(-2).p, [1, 4]), 'W1: the run after the curve and the closing run are straight (the handle was taken back with a click)');
  const stepsDone = (await ed.state()).steps - stepsW;
  check(stepsDone === 7, `W1: seven steps: start, 4 points (one a retract), close: ${stepsDone}`);
  // ---- bug 8 (agent H): Undo and Redo wait while the mouse button is down; the placed points stay ----
  await ed.run('object.delete', { ids: (await pathsNow()).map((x) => x.id) });
  await ed.settle();
  await key('p');
  await ed.click([2, 2]);
  await ed.click([4, 2]);
  const anchorsOf = async () => ((await newest())?.subpaths[0].segs.length ?? -1) + 1;
  await ed.drag([6, 2], [7, 3], { hold: true });
  const stepsMid = (await ed.state()).steps;
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+Shift+z');
  await ed.frames();
  check((await anchorsOf()) === 2 && (await ed.state()).steps === stepsMid, 'bug 8: Ctrl+Z and Ctrl+Shift+Z with the button down in a Pen drag change nothing in the drawing');
  await page.mouse.up();
  await ed.frames();
  check((await anchorsOf()) === 3, 'bug 8: after the release the third point is in, with the two clicked points');
  await key('Control+z');
  await ed.frames();
  check((await anchorsOf()) === 2, 'bug 8: with the button up Undo works as before (takes the third point back)');
  await reset();

  console.log('shots', await shotBoth(page, 'jdvector-pass1-pen'));

  noErrors(errors);
} finally {
  await ed.close();
}
