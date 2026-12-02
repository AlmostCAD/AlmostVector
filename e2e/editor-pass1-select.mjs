// Pass 1, Selection tool, with the real mouse and keyboard at 100% zoom (72 px to the inch): a selected small part moves instead of
// scaling (a 1/2 inch hole, a 0.12 inch circle), a click just outside a selected corner deselects while a drag from there turns, a
// member of a group picked another way moves alone, anchors left from Direct Selection do not leak (Delete), Alt and Shift pressed in the
// middle of a drag take effect at once (preview and cursor), the undo words (Move, Copy, Scale, Rotate), the hover and the cursor.
// The check messages carry the acceptance-test ids (ST-xx) so the coverage can be counted.
import { startEditor, check, noErrors, shotBoth, near, nearBox, fmtBox, rect } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const P = 1 / 72; // one screen pixel in inches at 100%
const tol = 0.02;
const cursor = () => page.evaluate(() => window.jdvector.app.stage.canvas.style.cursor);
const hover = () => page.evaluate(() => window.jdvector.app.hoverId);
const previewBox = () => page.evaluate(() => {
  const p = window.jdvector.app.preview;
  const it = p && (p.replace?.size ? [...p.replace.values()][0] : p.extra?.[0]?.item);
  if (!it) return null;
  const pts = [it.subpaths[0].start, ...it.subpaths[0].segs.map((s) => s.p)];
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
});
/** The angle (degrees, 0..90) the first edge of a rectangle's outline makes with the horizontal. */
const tilt = async (id) => {
  const sp = (await ed.item(id)).subpaths[0];
  const a = (Math.atan2(sp.segs[0].p[1] - sp.start[1], sp.segs[0].p[0] - sp.start[0]) * 180) / Math.PI;
  return ((a % 90) + 90) % 90;
};
const ellipse = (cx, cy, d, extra = {}) => ({
  type: 'path',
  shape: { kind: 'ellipse', cx, cy, rx: d / 2, ry: d / 2, rot: 0 },
  style: { fill: { color: '#ffffff' }, stroke: { color: '#222222', width: 1 / 72 } },
  ...extra,
});

try {
  await page.evaluate(() => {
    window.jdvector.app.view.setZoom(1);
    window.jdvector.app.view.centerOn([8, 5]);
    window.jdvector.app.setPrefs({ smartGuides: false, snapPoints: false, snapGrid: false }); // the distances below are exact: nothing pulls them onto a neighbour
  });
  const [r1, r2, r3] = await ed.addRects([
    { x: 1, y: 5, w: 2, h: 1.5, fill: '#e2574a' },
    { x: 5, y: 5, w: 2, h: 1.5, fill: '#4ae27a' },
    { x: 3, y: 2, w: 2, h: 1, fill: '#4a90e2' },
  ]);
  const [hole, tiny] = await ed.addItems([ellipse(10, 6, 0.5), ellipse(12, 6, 0.12)]);
  await ed.settle();
  let st = await ed.state();
  const start = st.steps;
  check(Math.abs(st.zoom - 1) < 1e-9, `the flow runs at 100% zoom (${st.zoom})`);

  // ---- ST-01 / ST-05 / ST-06: clicks ----
  await ed.click([2, 5.75]);
  st = await ed.state();
  check(st.selection.join() === r1 && (await ed.statusText()).sel === '1 path' && st.steps === start, 'ST-01: a click in the middle of R1 selects exactly it, status "1 path", no undo step');
  await ed.click([3 + 80 * P, 6.5 + 80 * P]);
  check((await ed.state()).selection.length === 0, 'ST-05: a click 80 px from any object deselects');
  await ed.click([2, 5.75]);
  await ed.click([3 + 15 * P, 6.5 + 15 * P]);
  st = await ed.state();
  check(st.selection.length === 0 && st.steps === start, 'ST-06: a click 15 px diagonally outside the top right corner of the selection deselects (and starts no turn)');
  await ed.click([2, 5.75]);
  await ed.click([3 + 8 * P, 6.5 + 8 * P]);
  check((await ed.state()).selection.length === 0, 'ST-06: even a click 8 px outside the corner, inside the turning zone, deselects: only a drag from there turns');
  await ed.click([2, 5.75]);
  await ed.click([6, 5.75], { shift: true });
  await ed.click([2, 5.75], { shift: true });
  check((await ed.state()).selection.join() === r2, 'ST-07: Shift+click R2, then Shift+click R1: the selection is [R2]');
  await ed.select([r1, r2]);
  await ed.click([2, 5.75]);
  check((await ed.state()).selection.join() === r1, 'ST-08: a click on R1 with both selected narrows the selection to R1');
  await ed.click([9.5, 0.5]);

  // ---- ST-09 / ST-10: move ----
  const b0 = await ed.bounds(r1);
  await ed.drag([2, 5.75], [3, 5.25]);
  st = await ed.state();
  check(nearBox(await ed.bounds(r1), [b0[0] + 1, b0[1] - 0.5, b0[2] + 1, b0[3] - 0.5], tol) && st.selection.join() === r1, 'ST-09: dragging unselected R1 selects it and moves it by exactly (+1, -0.5)');
  check(st.undo === 'Move' && st.steps === start + 1, 'ST-09: one undo step, named Move');
  await page.keyboard.press('Control+z');
  await ed.drag([2, 5.75], [3.2, 6.05], { shift: true });
  let b = await ed.bounds(r1);
  check(near(b[0] - b0[0], 1.2, tol) && near(b[1] - b0[1], 0, tol), `ST-10: with Shift the move (+1.2, +0.3) is horizontal: ${fmtBox(b)}`);
  await page.keyboard.press('Control+z');

  // ---- CM-9 / ST-10 mid-drag Shift: pressed with the mouse standing still ----
  await ed.click([2, 5.75]);
  await ed.drag([2, 5.75], [3.2, 6.05], { hold: true });
  let pb = await previewBox();
  check(near(pb[1] - b0[1], 0.3, tol), `CM-9: while dragging free the preview is (+1.2, +0.3): ${fmtBox(pb)}`);
  await page.keyboard.down('Shift'); // no mouse move after this
  await ed.frames();
  pb = await previewBox();
  check(near(pb[0] - b0[0], 1.2, tol) && near(pb[1] - b0[1], 0, tol), `CM-9 ST-10: Shift pressed mid-drag holds the preview horizontal at once: ${fmtBox(pb)}`);
  await page.keyboard.up('Shift');
  await ed.frames();
  pb = await previewBox();
  check(near(pb[1] - b0[1], 0.3, tol), 'CM-9: Shift let go mid-drag frees it again at once');
  await page.keyboard.down('Shift');
  await page.mouse.up();
  await page.keyboard.up('Shift');
  b = await ed.bounds(r1);
  check(near(b[0] - b0[0], 1.2, tol) && near(b[1] - b0[1], 0, tol), 'ST-10: released with Shift held: the move is (+1.2, 0)');
  await page.keyboard.press('Control+z');

  // ---- ST-11 / ST-12 / ST-13: Alt, copy ----
  await ed.click([2, 5.75]);
  const n0 = (await ed.state()).layers[0].items.length;
  await ed.moveTo([2, 5.75]);
  await ed.frames();
  const cMove = await cursor();
  await page.keyboard.down('Alt');
  await ed.moveTo([2.01, 5.75]);
  await ed.frames();
  const cCopyHover = await cursor();
  await page.keyboard.up('Alt');
  check(cCopyHover !== cMove && cCopyHover.includes('data:image/svg+xml'), 'ST-13: over the selection with Alt held the cursor is a copy cursor before the press');
  await ed.moveTo([2, 5.75]);
  await page.mouse.down();
  await ed.moveTo([2.5, 5]);
  await ed.moveTo([3, 4]);
  let t = await ed.tool();
  check(t.preview?.replace === 1 && t.preview?.extra === 0, 'ST-12: with no Alt the original is what moves in the preview');
  const dragCur = await cursor();
  await page.keyboard.down('Alt'); // the mouse does NOT move
  await ed.frames();
  t = await ed.tool();
  check(t.preview?.replace === 0 && t.preview?.extra === 1, 'ST-12: Alt pressed, mouse still: the preview already holds the copy (extra 1) and the original stays (not replaced)');
  const altCur = await cursor();
  check(altCur !== dragCur && altCur === cCopyHover, 'ST-13: while Alt is held in the drag the cursor is the copy cursor, not the move cursor');
  await page.keyboard.up('Alt');
  await ed.frames();
  t = await ed.tool();
  check(t.preview?.replace === 1 && (await cursor()) === dragCur, 'CM-9: Alt let go mid-drag: back to moving the original, and the move cursor');
  await page.keyboard.down('Alt');
  console.log('shots', await shotBoth(page, 'jdvector-pass1-select-copy-drag'));
  await page.mouse.up(); // the mouse first, then the key
  await page.keyboard.up('Alt');
  st = await ed.state();
  check(st.layers[0].items.length === n0 + 1 && nearBox(await ed.bounds(r1), b0, tol), 'ST-11: the original stays and a copy was made');
  check(st.selection.length === 1 && st.selection[0] !== r1 && nearBox(await ed.bounds(st.selection[0]), [b0[0] + 1, b0[1] - 1.75, b0[2] + 1, b0[3] - 1.75], tol), 'ST-11: the copy moved by the drag and is the selection');
  check(st.steps === start + 1 && st.undo === 'Move', 'ST-11 CM-10: ONE undo step, named Move');
  await page.keyboard.press('Control+z');
  check((await ed.state()).layers[0].items.length === n0, 'undo removes the copy in one step');
  await ed.click([9.5, 0.5]);

  // ---- ST-27: Escape ----
  await ed.click([2, 5.75]);
  const stepsNow = (await ed.state()).steps;
  await ed.drag([2, 5.75], [5, 3], { hold: true });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  st = await ed.state();
  check(st.steps === stepsNow && nearBox(await ed.bounds(r1), b0, 1e-9), 'ST-27: Escape in the middle of a move leaves the drawing and the undo stack as they were');
  await ed.click([9.5, 0.5]);

  // ---- ST-16 / ST-17 / ST-18 / ST-19 / ST-32: the handles ----
  await ed.click([2, 5.75]);
  const w0 = b0[2] - b0[0];
  const h0 = b0[3] - b0[1];
  await ed.drag([b0[2], b0[1]], [b0[2] + 1, b0[1] - 1], { shift: true });
  b = await ed.bounds(r1);
  check(near((b[2] - b[0]) / (b[3] - b[1]), w0 / h0, 1e-4) && near(b[0], b0[0], tol) && near(b[3], b0[3], tol), `ST-16: Shift on the bottom right handle keeps the ratio and the top left corner stays: ${fmtBox(b)}`);
  check((await ed.state()).undo === 'Scale', 'ST-32: Undo Scale');
  await page.keyboard.press('Control+z');
  await ed.drag([b0[2], b0[1]], [b0[2] + 0.5, b0[1] - 0.25], { alt: true });
  b = await ed.bounds(r1);
  check(near((b[0] + b[2]) / 2, (b0[0] + b0[2]) / 2, tol) && near((b[1] + b[3]) / 2, (b0[1] + b0[3]) / 2, tol) && b[2] - b[0] > w0 + 0.5, `ST-17: Alt scales about the centre: ${fmtBox(b)}`);
  await page.keyboard.press('Control+z');
  await ed.drag([b0[2], (b0[1] + b0[3]) / 2], [b0[2] + 1, (b0[1] + b0[3]) / 2 + 0.3]);
  b = await ed.bounds(r1);
  check(near(b[2] - b[0], w0 + 1, tol) && near(b[3] - b[1], h0, 1e-6), `ST-18: the right-middle handle changes only the width: ${fmtBox(b)}`);
  await page.keyboard.press('Control+z');
  await ed.drag([b0[2], (b0[1] + b0[3]) / 2], [b0[0] - 1, (b0[1] + b0[3]) / 2]);
  b = await ed.bounds(r1);
  check(b[2] > b[0] && near(b[0], b0[0] - 1, tol) && near(b[2], b0[0], tol), `ST-19: the right handle dragged past the left edge flips the rectangle: ${fmtBox(b)}`);
  await page.keyboard.press('Control+z');
  // mid-drag Alt on a scale: about the middle at once
  await ed.drag([b0[2], b0[1]], [b0[2] + 0.5, b0[1]], { hold: true });
  pb = await previewBox();
  check(near(pb[0], b0[0], tol), 'CM-9: dragging a corner handle: the opposite corner stays');
  await page.keyboard.down('Alt');
  await ed.frames();
  pb = await previewBox();
  check(pb[0] < b0[0] - 0.4, `CM-9: Alt pressed mid-scale: about the middle at once: ${fmtBox(pb)}`);
  await page.keyboard.up('Alt');
  await page.mouse.up();
  await page.keyboard.press('Control+z');

  // ---- ST-20: rotate from 10 px outside a corner ----
  const c0 = [(b0[0] + b0[2]) / 2, (b0[1] + b0[3]) / 2];
  const dir = [b0[2] - c0[0], b0[3] - c0[1]];
  const dl = Math.hypot(...dir);
  const out = [b0[2] + (dir[0] / dl) * 10 * P, b0[3] + (dir[1] / dl) * 10 * P];
  const turned = (deg) => {
    const a = (deg * Math.PI) / 180;
    const vx = out[0] - c0[0];
    const vy = out[1] - c0[1];
    return [c0[0] + vx * Math.cos(a) - vy * Math.sin(a), c0[1] + vx * Math.sin(a) + vy * Math.cos(a)];
  };
  const spin = async (deg, mods = {}) => {
    await ed.moveTo(out);
    if (mods.shift) await page.keyboard.down('Shift');
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await ed.moveTo(turned((deg * i) / 10));
    await page.mouse.up();
    if (mods.shift) await page.keyboard.up('Shift');
  };
  await ed.moveTo(out);
  await ed.frames();
  const cTurn = await cursor();
  check(cTurn.includes('data:image/svg+xml') && cTurn !== cMove, 'SEL-15: 10 px outside the corner the cursor is the turning arrow');
  await ed.moveTo([b0[2] + 40 * P, b0[3] + 40 * P]);
  await ed.frames();
  check((await cursor()) !== cTurn, 'SEL-17: 40 px out the turning arrow is gone');
  await ed.moveTo([b0[2] + 12 * P, (b0[1] + b0[3]) / 2]);
  await ed.frames();
  check((await cursor()) !== cTurn, 'SEL-17: beside an edge, 12 px out, there is no turning arrow either');
  await spin(30);
  check(near(await tilt(r1), 30, 0.5), `ST-20: a drag from 10 px outside the corner turned R1 by 30 degrees (${(await tilt(r1)).toFixed(2)})`);
  b = await ed.bounds(r1);
  check(near((b[0] + b[2]) / 2, c0[0], tol) && near((b[1] + b[3]) / 2, c0[1], tol), 'ST-20: about the centre of its box');
  check((await ed.state()).undo === 'Rotate', 'ST-32: Undo Rotate');
  await page.keyboard.press('Control+z');
  await ed.click([2, 5.75]);
  await spin(50, { shift: true });
  check(near(await tilt(r1), 45, 0.5), `ST-20: with Shift a 50 degree drag lands on 45 (${(await tilt(r1)).toFixed(2)})`);
  await page.keyboard.press('Control+z');
  await ed.click([2, 5.75]);

  // ---- SEL-17: pressing in the turning zone on another object picks that object ----
  await ed.addRects([{ x: 3.15, y: 6.65, w: 1, h: 1, fill: '#bbbbbb' }]);
  const neighbour = (await ed.state()).selection[0];
  await ed.select([r1]);
  await ed.click([3.15 + 5 * P, 6.65 + 5 * P]);
  check((await ed.state()).selection.join() === neighbour, 'SEL-17: a click within 16 px of the corner but on another object selects that object (no turn starts)');
  await ed.run('object.delete', { ids: [neighbour] });
  await ed.settle();

  // ---- ST-21: small parts move ----
  await ed.select([hole]);
  const hb = await ed.bounds(hole);
  await ed.drag([10, 6], [10 + 50 * P, 6]);
  const hb2 = await ed.bounds(hole);
  check(near(hb2[0] - hb[0], 50 * P, tol) && near(hb2[2] - hb2[0], 0.5, 1e-6) && near(hb2[3] - hb2[1], 0.5, 1e-6), `ST-21: a selected 1/2 inch hole at 100%: a press at its centre and a 50 px drag moves it, same size: ${fmtBox(hb2)}`);
  check((await ed.state()).undo === 'Move', 'ST-21: and it is a Move');
  await page.keyboard.press('Control+z');
  await ed.drag([10 + 0.25, 6], [10 + 0.25 + 0.5, 6]); // the east handle square of the hole: that IS the scale handle
  const hb3 = await ed.bounds(hole);
  check(hb3[2] - hb3[0] > 0.5 + 0.3 && (await ed.state()).undo === 'Scale', 'SEL-16: the handle square itself still scales the 1/2 inch hole');
  await page.keyboard.press('Control+z');
  await ed.select([tiny]);
  const tb = await ed.bounds(tiny);
  await ed.drag([12, 6], [12 + 40 * P, 6 + 40 * P]);
  const tb2 = await ed.bounds(tiny);
  check(near(tb2[0] - tb[0], 40 * P, tol) && near(tb2[2] - tb2[0], 0.12, 1e-6), 'ST-21: a selected 0.12 inch circle (no handles drawn) moves from its centre');
  await page.keyboard.press('Control+z');
  await ed.drag([12 + 0.06, 6], [12 + 0.06, 6 + 30 * P]); // the edge where the old east handle zone was
  const tb3 = await ed.bounds(tiny);
  check(near(tb3[1] - tb[1], 30 * P, tol) && near(tb3[2] - tb3[0], 0.12, 1e-6), 'SEL-16: and from its edge, where the old 7 px handle zone used to swallow it');
  await page.keyboard.press('Control+z');
  await ed.click([9.5, 0.5]);

  // ---- ST-28: hover and the cursor ----
  await ed.moveTo([6, 5.75]);
  await ed.frames();
  check((await hover()) === r2, 'ST-28: the pointer over an unselected R2 hovers it');
  const cPick = await cursor();
  check(cPick.includes('data:image/svg+xml') && cPick !== cMove, 'ST-28: and the cursor says "pick this" (arrow with a solid square)');
  await ed.moveTo([9.5, 0.5]);
  await ed.frames();
  check((await hover()) === null, 'ST-28: over empty canvas the hover is empty');

  // ---- ST-14 / ST-15: marquee, locked and hidden ----
  await ed.run('object.setProps', { ids: [r3], locked: true });
  await ed.settle();
  await ed.drag([0.5, 7.2], [8.5, 1.5]);
  check((await ed.state()).selection.slice().sort().join() === [r1, r2].sort().join(), 'ST-14 ST-15: a box over R1, R2 and the locked R3 selects R1 and R2 only');
  await ed.drag([0.5, 1.5], [8, 0.2], { shift: true });
  check((await ed.state()).selection.length === 2, 'ST-15: a Shift box over the locked one adds nothing');
  await ed.click([4, 2.5]);
  check((await ed.state()).selection.length === 0, 'ST-33: a click on the locked R3 picks nothing');
  await ed.run('object.unlockAll', {});

  // ---- ST-25: a member of a group, picked from the Layers panel, moves alone ----
  const gid = (await ed.run('object.add', { items: [{ type: 'group', items: [
    { type: 'path', shape: { kind: 'rect', cx: 11, cy: 2.75, w: 2, h: 1.5, r: 0, rot: 0 }, style: { fill: { color: '#caa' }, stroke: null } },
    { type: 'path', shape: { kind: 'rect', cx: 14, cy: 2.75, w: 2, h: 1.5, r: 0, rot: 0 }, style: { fill: { color: '#acd' }, stroke: null } },
  ] }] })).selection.items[0];
  const [gm1, gm2] = (await ed.item(gid)).items.map((i) => i.id);
  await ed.settle();
  await ed.click([11, 2.75]);
  check((await ed.state()).selection.join() === gid, 'ST-02: a click on a member of a group selects the group');
  await ed.select([gm1]);
  const gb1 = await ed.bounds(gm1);
  const gb2 = await ed.bounds(gm2);
  await ed.drag([11, 2.75], [11, 3.75]);
  check(nearBox(await ed.bounds(gm1), [gb1[0], gb1[1] + 1, gb1[2], gb1[3] + 1], tol) && nearBox(await ed.bounds(gm2), gb2, 1e-9), 'ST-25: R1 picked on its own moved alone, its neighbour in the group did not');
  check((await ed.state()).selection.join() === gm1, 'ST-25: and the selection is still that one member, not the group');
  await page.keyboard.press('Control+z');
  await ed.run('object.delete', { ids: [gid] });
  await ed.settle();

  // ---- ST-26: anchors left by Direct Selection do not leak into the Selection tool ----
  await page.keyboard.press('a');
  await ed.click([1, 6.5]); // the two corners of R1's top edge
  await ed.click([3, 6.5], { shift: true });
  t = await ed.tool();
  check(t.id === 'direct' && Object.values(t.anchors).flat().length === 2, 'ST-26: Direct Selection on the two ends of the top edge: 2 anchors selected');
  await page.keyboard.press('v');
  t = await ed.tool();
  check(t.id === 'select' && Object.keys(t.anchors).length === 0, 'ST-26: going back to the Selection tool clears the anchor selection');
  await page.keyboard.press('Delete');
  st = await ed.state();
  check(!st.layers[0].items.some((i) => i.id === r1) && st.undo === 'Delete', 'ST-26: Delete deleted the object R1, not two anchors');
  await page.keyboard.press('Control+z');
  check((await ed.state()).layers[0].items.some((i) => i.id === r1), 'ST-26: and Undo brings R1 back whole');

  // ---- bug 17 (agent H): a click that does not move picks what is under it, even next to a small selection ----
  await ed.run('object.delete', { ids: (await ed.state()).layers.flatMap((l) => l.items.map((i) => i.id)) });
  await ed.settle();
  const [sheetPlate, smallPart] = await ed.addItems([rect(2, 2, 10, 6, '#cccccc'), rect(2.75, 6.75, 0.5, 0.5, '#e2574a')]);
  await ed.settle();
  await page.evaluate(() => { const a = window.jdvector.app; a.view.zoom = 0.5; a.view.ox = a.view.w / 2 - 7 * a.view.s; a.view.oy = a.view.h / 2 + 5 * a.view.s; a.view.changed(); });
  await ed.frames();
  await page.keyboard.press('v');
  const stepsBefore = (await ed.state()).steps;
  for (const off of [14, 16, 18, 20]) {
    await ed.select([smallPart]);
    await ed.frames();
    const [cx, cy] = await ed.point([3, 7]);
    await page.mouse.click(cx + off, cy + off);
    await ed.frames();
    check((await ed.state()).selection.join() === sheetPlate, `ST-06 SEL-17: a click with the 1/2 inch part selected, ${off} px right and below its middle (${off - 9} px outside its box), picks the plate under the pointer`);
  }
  check((await ed.state()).steps === stepsBefore, 'bug 17: those clicks changed nothing in the drawing');
  // a drag from 8 px out still turns, from 16 px out on each axis (past the band) it is a marquee that touches nothing
  await ed.select([sheetPlate]);
  await ed.frames();
  const [px0, py0] = await ed.point([2, 8]); // the sheetPlate's top left corner on screen
  const sb = await ed.bounds(sheetPlate);
  const [rx, ry] = await ed.point([sb[2], sb[3]]);
  await page.mouse.move(rx + 8, ry - 8);
  await page.mouse.down();
  await page.mouse.move(rx + 30, ry - 8, { steps: 6 });
  await page.mouse.up();
  await ed.frames();
  check((await ed.state()).undo === 'Rotate', 'SEL-17: a drag that starts 8 px out on both axes from a corner of the box turns the selection (undo says Rotate)');
  await page.keyboard.press('Control+z');
  await ed.select([sheetPlate]);
  await page.mouse.move(rx + 20, ry - 20);
  await page.mouse.down();
  await page.mouse.move(rx + 60, ry - 20, { steps: 6 });
  await page.mouse.up();
  await ed.frames();
  const after = await ed.state();
  check(after.undo !== 'Rotate' && after.selection.length === 0, 'SEL-17: a drag that starts 20 px out on both axes is a marquee (the band is 12 px wide), nothing turns');

  // ---- bug 8 (agent H): Undo while the button is down in a Selection drag changes nothing; the drag then ends as one Move ----
  await ed.select([smallPart]);
  await ed.frames();
  const s0 = (await ed.state()).steps;
  const hb0 = await ed.bounds(smallPart);
  const [hx, hy] = await ed.point([3, 7]);
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + 40, hy + 20, { steps: 6 });
  await page.keyboard.press('Control+z');
  await ed.frames();
  check((await ed.state()).steps === s0, 'bug 8: Ctrl+Z in the middle of a move drag does not undo an earlier step');
  await page.mouse.up();
  await ed.frames();
  st = await ed.state();
  check(st.steps === s0 + 1 && st.undo === 'Move' && !nearBox(await ed.bounds(smallPart), hb0, 1e-6), 'bug 8: and the drag ends as one Move');

  noErrors(errors);
} finally {
  await ed.close();
}
