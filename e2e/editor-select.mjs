// Selection tool, with the real mouse and keyboard: click, Shift-click, marquee, move (Shift keeps a 45 degree direction, Alt copies),
// scale (Shift keeps the shape, Alt works from the middle), rotate (Shift in 45 degree steps), arrow-key nudges, Escape, Delete,
// Undo / Redo. Every gesture is ONE undo step (one command run on release). Also the status bar (pointer, selection) and the hover.
import { startEditor, check, noErrors, shotBoth, nearBox, near, fmtBox } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const tol = 0.02; // a drag is measured in whole or half screen pixels: 1 px is about 0.011 in at this zoom
try {
  const [a, b, c] = await ed.addRects([
    { x: 1, y: 5, w: 2, h: 1.5, fill: '#e2574a' },
    { x: 5, y: 5, w: 2, h: 1.5, fill: '#4ae27a' },
    { x: 3, y: 1.5, w: 2, h: 1, fill: '#4a90e2' },
  ]);
  await ed.settle(); // the set-up is the starting point: from here on, "unsaved" means the gestures below changed something
  let st = await ed.state();
  const start = st.steps;
  check(st.layers[0].items.length === 3 && st.selection.length === 0, 'three rectangles on the layer, nothing selected');

  // ---- click, Shift-click, click on nothing ----
  await ed.click([2, 5.75]);
  st = await ed.state();
  check(st.selection.join() === a, 'a click picks the rectangle under the pointer');
  check((await ed.statusText()).sel === '1 path', 'status bar says "1 path"');
  await ed.click([6, 5.75], { shift: true });
  st = await ed.state();
  check(st.selection.join() === [a, b].join(), 'Shift-click adds the second one');
  check((await ed.statusText()).sel === '2 paths', 'status bar says "2 paths"');
  await ed.click([2, 5.75], { shift: true });
  st = await ed.state();
  check(st.selection.join() === b, 'Shift-click on a selected one takes it out again');
  await ed.click([9.5, 1]);
  st = await ed.state();
  check(st.selection.length === 0 && (await ed.statusText()).sel === 'Nothing selected', 'a click on empty paper deselects');
  check(st.steps === start && !st.dirty, 'selecting is not a change to the drawing: no undo step, not dirty');

  // ---- marquee ----
  await ed.drag([0.5, 4.5], [3.5, 7.2]);
  st = await ed.state();
  check(st.selection.join() === a, `a box over the left rectangle selects only it (${st.selection})`);
  await ed.drag([0.5, 4.5], [8, 7.2], {});
  st = await ed.state();
  check(st.selection.join() === [a, b].join(), 'a wider box selects both');
  await ed.drag([4, 3], [6, 0.5], { shift: true });
  st = await ed.state();
  check([a, b, c].every((id) => st.selection.includes(id)), 'Shift + box adds to the selection');
  console.log('shots', await shotBoth(page, 'jdvector-editor-select'));
  await ed.click([9.5, 1]);

  // ---- hover and the pointer position ----
  await ed.moveTo([2, 5.75]);
  await ed.frames();
  check((await page.evaluate(() => window.jdvector.app.hoverId)) === a, 'the pointer over a rectangle hovers it');
  const coords = (await ed.statusText()).coords;
  check(/^X: 2"\s+Y: 5 3\/4"$/.test(coords), `status bar shows the pointer in the display unit: "${coords}"`);
  await ed.moveTo([9.5, 1]);
  check((await page.evaluate(() => window.jdvector.app.hoverId)) === null, 'nothing hovered over empty paper');

  // ---- move: one drag = one undo step ----
  await ed.click([2, 5.75]);
  const before = await ed.bounds(a);
  await ed.drag([2, 5.75], [3.5, 5]);
  st = await ed.state();
  let box = await ed.bounds(a);
  check(nearBox(box, [before[0] + 1.5, before[1] - 0.75, before[2] + 1.5, before[3] - 0.75], tol), `drag moves the rectangle by the mouse distance: ${fmtBox(box)}`);
  check(st.steps === start + 1 && st.undo === 'Move' && st.dirty, 'ONE undo step named Move, and the drawing is now unsaved');
  check(st.title.startsWith('• Untitled'), `the window title carries the unsaved mark: "${st.title}"`);
  await page.keyboard.press('Control+z');
  st = await ed.state();
  check(nearBox(await ed.bounds(a), before) && !st.dirty && st.redo === 'Move', 'Ctrl+Z puts it back (and it is saved-clean again)');
  await page.keyboard.press('Control+Shift+z');
  check(nearBox(await ed.bounds(a), box), 'Ctrl+Shift+Z does it again');
  await page.keyboard.press('Control+z');

  // Shift keeps a 45 degree direction: a drag of (1.2, 0.3) becomes a horizontal move
  await ed.drag([2, 5.75], [3.2, 5.45], { shift: true });
  box = await ed.bounds(a);
  check(near(box[0], 1 + 1.2, tol) && near(box[1], 5, tol), `Shift constrains the move to a straight direction: ${fmtBox(box)}`);
  await page.keyboard.press('Control+z');

  // Alt moves a copy and leaves the original
  const count0 = (await ed.state()).layers[0].items.length;
  await ed.drag([2, 5.75], [2, 3.5], { alt: true });
  st = await ed.state();
  check(st.layers[0].items.length === count0 + 1, 'Alt + drag makes a copy');
  check(nearBox(await ed.bounds(a), before), 'the original stays where it was');
  check(st.steps === start + 1 && st.undo === 'Move', 'the copy is one undo step named Move');
  check(st.selection.length === 1 && st.selection[0] !== a, 'the copy is what is selected');
  await page.keyboard.press('Control+z');
  check((await ed.state()).layers[0].items.length === count0, 'undo removes the copy');
  await ed.click([2, 5.75]);

  // ---- scale ----
  const w0 = before[2] - before[0];
  const h0 = before[3] - before[1];
  const cx0 = (before[0] + before[2]) / 2;
  const cy0 = (before[1] + before[3]) / 2;
  await ed.drag([before[2], cy0], [before[2] + 1, cy0]); // east handle
  box = await ed.bounds(a);
  check(near(box[2] - box[0], w0 + 1, tol) && near(box[0], before[0], tol) && near(box[3] - box[1], h0, 1e-6), `the east handle widens it from the left edge: ${fmtBox(box)}`);
  check((await ed.state()).undo === 'Scale', 'one undo step named Scale');
  await page.keyboard.press('Control+z');
  await ed.drag([before[2], before[1]], [before[2] + 1, before[1] - 0.2], { shift: true }); // south-east corner, Shift
  box = await ed.bounds(a);
  check(near((box[2] - box[0]) / (box[3] - box[1]), w0 / h0, 1e-4) && box[2] - box[0] > w0 + 0.5, `Shift on a corner keeps the shape: ${fmtBox(box)}`);
  await page.keyboard.press('Control+z');
  await ed.drag([before[2], cy0], [before[2] + 1, cy0], { alt: true }); // Alt: from the middle
  box = await ed.bounds(a);
  check(near((box[0] + box[2]) / 2, cx0, tol) && near(box[2] - box[0], w0 + 2, tol), `Alt scales about the middle: ${fmtBox(box)}`);
  await page.keyboard.press('Control+z');
  check(nearBox(await ed.bounds(a), before), 'everything undone: the rectangle is as it was');

  // ---- rotate: a drag just outside a corner turns the selection about its middle ----
  const corner = [before[2], before[3]];
  const [px, py] = await ed.point(corner);
  const [pcx, pcy] = await ed.point([cx0, cy0]);
  const len = Math.hypot(px - pcx, py - pcy);
  const [sx, sy] = [px + ((px - pcx) / len) * 9, py + ((py - pcy) / len) * 9]; // 9 px outside the corner, on the diagonal: past the handle, inside the turning zone (agent H: 9, was 14, the band is 12 px wide now)
  const rot = (angle) => {
    const dx = sx - pcx;
    const dy = sy - pcy;
    return [pcx + dx * Math.cos(angle) - dy * Math.sin(angle), pcy + dx * Math.sin(angle) + dy * Math.cos(angle)];
  };
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    const t = i / 10;
    const [mx, my] = rot((-Math.PI / 2) * t);
    await page.mouse.move(mx, my);
  }
  await page.mouse.up();
  box = await ed.bounds(a);
  check(near(box[2] - box[0], h0, tol) && near(box[3] - box[1], w0, tol) && near((box[0] + box[2]) / 2, cx0, tol), `a quarter turn swaps width and height about the middle: ${fmtBox(box)}`);
  check((await ed.state()).undo === 'Rotate', 'rotating is one undo step named Rotate');
  await page.keyboard.press('Control+z');
  // Shift: 45 degree steps (a drag of about 50 degrees lands on 45)
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.keyboard.down('Shift');
  for (let i = 1; i <= 10; i++) {
    const [mx, my] = rot((-(50 * Math.PI) / 180) * (i / 10));
    await page.mouse.move(mx, my);
  }
  await page.mouse.up();
  await page.keyboard.up('Shift');
  box = await ed.bounds(a);
  check(near(box[2] - box[0], (w0 + h0) / Math.SQRT2, tol), `Shift turns in 45 degree steps: width ${(box[2] - box[0]).toFixed(4)}`);
  await page.keyboard.press('Control+z');

  // ---- keys: nudge, Escape, Delete ----
  await ed.click([2, 5.75]);
  await page.keyboard.press('ArrowRight');
  box = await ed.bounds(a);
  check(near(box[0], before[0] + 1 / 16, 1e-9), 'the arrow key nudges by the nudge distance (1/16 in)');
  await page.keyboard.press('Shift+ArrowUp');
  box = await ed.bounds(a);
  check(near(box[1], before[1] + 10 / 16, 1e-9), 'Shift + arrow nudges ten times as far');
  check((await ed.state()).undo === 'Move', 'a nudge is one undo step too');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  check(nearBox(await ed.bounds(a), before), 'two nudges, two undos');

  // Escape while dragging drops the drag; Escape when idle deselects
  const stepsNow = (await ed.state()).steps;
  await ed.drag([2, 5.75], [4, 3], { hold: true });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  st = await ed.state();
  check(st.steps === stepsNow && nearBox(await ed.bounds(a), before), 'Escape during a drag cancels it: nothing changed');
  check(st.selection.join() === a, 'and the selection is kept');
  await page.keyboard.press('Escape');
  check((await ed.state()).selection.length === 0, 'Escape again deselects');

  // Delete and Backspace
  await ed.click([2, 5.75]);
  await page.keyboard.press('Delete');
  st = await ed.state();
  check(st.layers[0].items.length === 2 && st.undo === 'Delete', 'Delete removes the selection (one undo step named Delete)');
  await page.keyboard.press('Control+z');
  check((await ed.state()).layers[0].items.length === 3, 'Ctrl+Z brings it back');
  await ed.click([6, 5.75]);
  await page.keyboard.press('Backspace');
  check((await ed.state()).layers[0].items.length === 2, 'Backspace deletes too');
  await page.keyboard.press('Control+z');

  // the Edit menu says what Undo and Redo would do
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z'); // (nothing left to undo at the start: harmless)
  const edit = await ed.menuItems('Edit');
  check(edit[0].label.startsWith('Undo') && edit[1].label.startsWith('Redo'), `Edit menu: "${edit[0].label}", "${edit[1].label}"`);

  noErrors(errors);
} finally {
  await ed.close();
}
