// Pass 1, shapes, with the real mouse and keyboard (each check names its acceptance test):
// the W1 plate (10 x 6, 1/2 corners, 1 pt line) resized by a box handle, by the W and H fields and by the Scale dialog stays a LIVE rectangle
// with radius 1/2 and a 1 pt line; turned 30 degrees and resized along its own sides; an ellipse stays an ellipse; Space in a drag moves the
// shape instead of panning; Up / Down change the sides of a polygon, the points of a star and the radius of a rectangle while dragging;
// Alt, Shift and Ctrl take effect mid-drag; the arrow keys nudge the selection with a shape tool active.
import { startEditor, check, noErrors, shotBoth, near, pickInStrip } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const tol = 0.02; // 1 px is about 0.011 in at this zoom
const PT = 1 / 72;
const pref = (patch) => page.evaluate((p) => window.jdvector.app.setPrefs(p), patch);
const newest = async () => (await ed.paths()).at(-1);
const steps = async () => (await ed.state()).steps;
const arcs = (p) => p.subpaths[0].segs.filter((s) => s.k === 'A').length;
const noCubics = (p) => p.subpaths[0].segs.every((s) => s.k !== 'C');
const preview = () => page.evaluate(() => JSON.parse(JSON.stringify(window.jdvector.app.preview?.extra?.[0]?.item?.shape ?? null)));
const bar = () => page.locator('.jdv-toolopts');
const tool = (id) => pickInStrip(page, id); // a tool of a group is picked from the group's flyout (Q14)
try {
  await pref({ smartGuides: false, snapPoints: false });
  const start = await steps();

  // ═════════ the W1 plate, drawn by the dialog (AT-08) ═════════
  await page.keyboard.press('m');
  await ed.click([0.5, 7.5]);
  await ed.waitDialog('RECTANGLE');
  await ed.dialogField('Width').fill('10');
  await ed.dialogField('Height').fill('6');
  await ed.dialogField('Corner radius').fill('1/2');
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  let p = await newest();
  const id = p.id;
  check(p.shape.kind === 'rect' && near(p.shape.w, 10, 1e-9) && near(p.shape.h, 6, 1e-9) && near(p.shape.r, 0.5, 1e-9) && near(p.shape.cx, 5.5, tol) && near(p.shape.cy, 4.5, tol), `AT-08: the plate is 10 x 6 with 1/2 corners, its top left on the click: ${JSON.stringify(p.shape)}`);
  check(near(p.style.stroke.width, PT, 1e-9) && arcs(p) === 4, 'AT-08: a 1 pt line and four true arcs');

  // ═════════ LS7: by a box handle ═════════
  await page.keyboard.press('v');
  await ed.select([id]);
  await ed.drag([10.5, 4.5], [11.5, 4.5]); // the east handle, 1 inch out
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.w, 11, tol) && near(p.shape.h, 6, 1e-9) && near(p.shape.r, 0.5, 1e-9), `LS7 / AT-58: the east handle makes it 11 wide, the corner radius stays 1/2: ${JSON.stringify(p.shape)}`);
  check(arcs(p) === 4 && noCubics(p), 'LS7: the corners are still four true arcs, not stretched into ellipses');
  check(near(p.style.stroke.width, PT, 1e-9), 'LS7: the line is still 1 pt (Scale Strokes is off)');
  check((await ed.propRow('Corner radius').count()) === 1 && (await ed.propText('Corner radius')) === '1/2"', 'LS7: the Shape section is still there and says Corner radius 1/2"');
  await ed.drag([6, 7.5], [6, 6.5]); // the north handle: 1 inch down
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.h, 5, tol) && near(p.shape.w, 11, tol) && near(p.shape.r, 0.5, 1e-9), `LS7: the north handle makes it 5 high, radius still 1/2: ${JSON.stringify(p.shape)}`);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  p = await newest();
  check(near(p.shape.w, 10, 1e-9) && near(p.shape.h, 6, 1e-9) && near(p.shape.r, 0.5, 1e-9), 'two Undo give the 10 x 6 plate back');

  // ═════════ LS7: by the W and H fields ═════════
  const s0 = await steps();
  await ed.setProp('W', '20');
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.w, 20, 1e-9) && near(p.shape.h, 6, 1e-9) && near(p.shape.r, 0.5, 1e-9), `AT-57: W typed as 20: 20 x 6, radius 1/2, still a live rectangle: ${JSON.stringify(p.shape)}`);
  check(arcs(p) === 4 && noCubics(p) && near(p.style.stroke.width, PT, 1e-9), 'AT-57: four arcs (not cubics) and the stroke is 1 pt');
  check((await steps()) === s0 + 1 && (await ed.state()).undo === 'Scale', 'AT-57: one undo step, named Scale');
  await ed.setProp('H', '3');
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.h, 3, 1e-9) && near(p.shape.r, 0.5, 1e-9), `AT-57: H typed as 3: 20 x 3, radius 1/2: ${JSON.stringify(p.shape)}`);
  await ed.setProp('H', '0.6');
  p = await newest();
  check(near(p.shape.h, 0.6, 1e-9) && near(p.shape.r, 0.3, 1e-9) && arcs(p) === 4, `LS2: squeezed to 0.6 high the radius is held to half of it: ${p.shape.r}`);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  p = await newest();
  check(near(p.shape.w, 10, 1e-9) && near(p.shape.h, 6, 1e-9) && (await steps()) === s0, 'three Undo give the plate back');

  // ═════════ AT-58 / LS7: Scale corners on ═════════
  check((await ed.state()).prefs.scaleCorners === false, 'AT-58: Scale corners starts off');
  await pref({ scaleCorners: true });
  await ed.drag([10.5, 4.5], [11.5, 4.5]); // the east handle again: the factors are 1.1 and 1, the smaller one is 1
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.w, 11, tol) && near(p.shape.r, 0.55, 2e-3), `AT-58: Scale corners on, east handle: 11 wide, the radius grows by the same factor to 0.55: ${JSON.stringify(p.shape)}`);
  await page.keyboard.press('Control+z');
  await ed.drag([10.5, 7.5], [15.5, 10.5], { shift: true }); // the north-east handle with Shift: 150% both ways
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.w, 15, tol) && near(p.shape.h, 9, tol) && near(p.shape.r, 0.75, 1e-6), `AT-58: Scale corners on, corner handle with Shift (150%): 15 x 9 and the radius 3/4: ${JSON.stringify(p.shape)}`);
  check(arcs(p) === 4 && noCubics(p) && near(p.style.stroke.width, PT, 1e-9), 'AT-58: still four true arcs and a 1 pt line');
  check((await ed.state()).undo === 'Scale', 'AT-58: one undo step, named Scale');
  await page.keyboard.press('Control+z');
  await pref({ scaleCorners: false });
  await ed.drag([10.5, 7.5], [15.5, 10.5], { shift: true });
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.w, 15, tol) && near(p.shape.h, 9, tol) && near(p.shape.r, 0.5, 1e-9), `AT-58: the same drag with Scale corners off: 15 x 9, the radius stays 1/2: ${JSON.stringify(p.shape)}`);
  await page.keyboard.press('Control+z');
  p = await newest();
  check(near(p.shape.w, 10, 1e-9) && near(p.shape.h, 6, 1e-9) && (await steps()) === s0, 'the plate is back as it was');

  // ═════════ LS7: by the Scale dialog ═════════
  await ed.menu('Object', 'object.scale', 'Transform');
  await ed.waitDialog('SCALE');
  await ed.dialogInput('Horizontal').fill('150');
  await ed.dialogInput('Vertical').fill('100');
  const strokesOn = await page.locator('.jdv-shade').last().locator('label.jdv-chk', { hasText: 'Scale strokes' }).locator('input[type=checkbox]').isChecked();
  check(!strokesOn, 'D154: Scale strokes starts off');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.w, 15, 1e-9) && near(p.shape.h, 6, 1e-9) && near(p.shape.r, 0.5, 1e-9) && near(p.style.stroke.width, PT, 1e-9) && arcs(p) === 4 && noCubics(p),
    `LS7: Scale 150% across: 15 x 6, radius 1/2, 1 pt line, four arcs: ${JSON.stringify(p.shape)}`);
  await page.keyboard.press('Control+z');
  // a uniform scale keeps the corners too while Scale corners is off (the spec: LS7 holds in every case)
  await ed.menu('Object', 'object.scale', 'Transform');
  await ed.waitDialog('SCALE');
  await page.locator('.jdv-shade').last().locator('input[type=radio][value=uniform]').check();
  await ed.dialogInput('Scale').fill('200');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.w, 20, 1e-9) && near(p.shape.r, 0.5, 1e-9) && near(p.style.stroke.width, PT, 1e-9), `LS7: a uniform 200% makes it 20 wide and keeps the radius 1/2 (Scale corners is off) and the 1 pt line: ${JSON.stringify(p.shape)}`);
  await page.keyboard.press('Control+z');

  // Scale corners in the Scale dialog: the box is the preference, and an uneven scale uses the smaller factor
  await ed.menu('Object', 'object.scale', 'Transform');
  await ed.waitDialog('SCALE');
  const cornersBox = page.locator('.jdv-shade').last().locator('label.jdv-chk', { hasText: 'Scale corners' }).locator('input[type=checkbox]');
  check(!(await cornersBox.isChecked()), 'AT-58: the Scale box has Scale corners, under Scale strokes, off to begin with');
  check(/Rounded corners grow and shrink with the shape/.test(await page.locator('.jdv-shade').last().innerText()), 'AT-58: with its sentence under it');
  await ed.dialogInput('Horizontal').fill('150');
  await ed.dialogInput('Vertical').fill('200');
  await cornersBox.check();
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.w, 15, 1e-9) && near(p.shape.h, 12, 1e-9) && near(p.shape.r, 1, 1e-9) && arcs(p) === 4 && noCubics(p), `AT-58: Scale 150% x 200% with Scale corners: 15 x 12, radius 1/2 x 2 = 1 (the bigger change): ${JSON.stringify(p.shape)}`);
  check((await ed.state()).prefs.scaleCorners === true, 'AT-58: the box is the preference: Scale corners is on there too');
  await page.keyboard.press('Control+z');
  await pref({ scaleCorners: false });

  // ═════════ LS7 / LS8: turned 30 degrees, then resized ═════════
  await ed.setProp('Rotate', '30');
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.rot, Math.PI / 6, 1e-9) && near(p.shape.r, 0.5, 1e-9) && near(p.shape.w, 10, 1e-9), `AT-59: turned 30 degrees it is still a live rectangle with rot 30: ${JSON.stringify(p.shape)}`);
  check((await ed.propText('W')) === '10"' && (await ed.propText('H')) === '6"', 'LS8: W and H of the turned plate read its own sides, 10" x 6"');
  await ed.setProp('W', '14');
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.w, 14, 1e-9) && near(p.shape.h, 6, 1e-9) && near(p.shape.r, 0.5, 1e-9) && near(p.shape.rot, Math.PI / 6, 1e-9) && arcs(p) === 4 && noCubics(p),
    `LS7: turned 30 then W 14: 14 x 6, radius 1/2, still 30 degrees, four arcs: ${JSON.stringify(p.shape)}`);
  check((await ed.propText('W')) === '14"' && near(p.style.stroke.width, PT, 1e-9), 'the W field reads 14" and the line is 1 pt');
  await ed.setProp('H', '2');
  p = await newest();
  check(p.shape?.kind === 'rect' && near(p.shape.h, 2, 1e-9) && near(p.shape.w, 14, 1e-9) && near(p.shape.r, 0.5, 1e-9), 'LS7: turned 30 then H 2: still live, w 14, radius 1/2');
  console.log('shots', await shotBoth(page, 'jdvector-pass1-turned-plate'));
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');

  // ═════════ an ellipse stays an ellipse ═════════
  await ed.run('object.delete', { ids: [id] });
  // -- the dialog: Alt on the click centres it (AT-09), a radius beyond half the shorter side is held (AT-12), the dialog starts from the last sizes (AT-11)
  await tool('rect');
  await ed.click([5, 5], { alt: true });
  await ed.waitDialog('RECTANGLE');
  check((await ed.dialogField('Width').inputValue()) === '10"' && (await ed.dialogField('Height').inputValue()) === '6"' && (await ed.dialogField('Corner radius').inputValue()) === '1/2"', 'AT-11: the dialog starts from the last sizes, 10", 6", 1/2"');
  await ed.dialogField('Width').fill('2');
  await ed.dialogField('Height').fill('1');
  await ed.dialogField('Corner radius').fill('5');
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  p = await newest();
  check(near(p.shape.cx, 5, tol) && near(p.shape.cy, 5, tol) && near(p.shape.w, 2, 1e-9), `AT-09: Alt on the click: the rectangle is centred on it ${JSON.stringify([p.shape.cx, p.shape.cy])}`);
  check(near(p.shape.r, 0.5, 1e-9), 'AT-12: a radius of 5 on a 2 x 1 rectangle is held to 1/2');
  await page.keyboard.press('Control+z');
  await tool('ellipse');
  await ed.click([1, 8]);
  await ed.waitDialog('ELLIPSE');
  await ed.dialogField('Width').fill('2');
  await ed.dialogField('Height').fill('2');
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  p = await newest();
  check(p.shape.kind === 'ellipse' && near(p.shape.rx, 1, 1e-9) && p.subpaths[0].segs.length === 2 && arcs(p) === 2, 'AT-23: a circle of two true half arcs');
  await ed.setProp('W', '6');
  p = await newest();
  check(p.shape?.kind === 'ellipse' && near(p.shape.rx, 3, 1e-9) && near(p.shape.ry, 1, 1e-9) && near(p.style.stroke.width, PT, 1e-9), `LS7: W 6 on the circle: a live ellipse 6 x 2: ${JSON.stringify(p.shape)}`);
  check((await ed.propRow('Width').count()) >= 1, 'the ellipse keeps its Width / Height fields');

  // ═════════ the keys in a drag ═════════
  await page.keyboard.press('Escape');
  // -- Polygon: Up / Down are the sides (AT-26)
  await tool('polygon');
  await ed.drag([6, 6], [6, 7.5], { hold: true });
  check((await preview())?.n === 6, 'AT-24: default polygon, 6 sides');
  await page.keyboard.press('ArrowUp');
  check((await preview())?.n === 7, 'AT-26 / P3: Up once: 7 sides, live in the preview');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
  check((await preview())?.n === 3, 'AT-26: Down four times: 3');
  await page.keyboard.press('ArrowDown');
  check((await preview())?.n === 3, 'AT-26: a further Down changes nothing');
  check((await bar().innerText()).includes('Sides') && (await bar().locator('input').first().inputValue()) === '3', 'the options bar shows Sides 3');
  const before = await steps();
  await page.mouse.up();
  p = await newest();
  check(p.shape.kind === 'polygon' && p.shape.n === 3 && near(p.shape.cy, 6, tol) && (await steps()) === before + 1, 'the triangle is drawn on release, ONE undo step, and the arrows did not nudge anything');
  await page.keyboard.press('Escape');
  // -- Star: Up / Down points, Ctrl keeps the inner radius, Alt makes the sides straight (AT-29)
  await tool('star');
  await ed.drag([9, 6], [9, 7], { hold: true });
  let sh = await preview();
  check(sh.n === 5 && near(sh.r1, 1, tol) && near(sh.r2 / sh.r1, 0.382, 1e-3), `AT-28: star of 5 points, inner/outer 0.382: ${JSON.stringify(sh)}`);
  await page.keyboard.press('ArrowUp');
  sh = await preview();
  check(sh.n === 6, 'AT-29 / S3s: Up: 6 points');
  const r2 = sh.r2;
  await page.keyboard.down('Control');
  await ed.moveTo([9, 8]);
  sh = await preview();
  check(near(sh.r2, r2, 1e-9) && near(sh.r1, 2, tol), `AT-29 / S4s: Ctrl held while the pointer moves: the inner radius stays ${r2.toFixed(4)} (outer ${sh.r1.toFixed(3)})`);
  await page.keyboard.up('Control');
  sh = await preview();
  check(near(sh.r2 / sh.r1, 0.382, 1e-3), 'Ctrl let go: the ratio is back');
  await page.keyboard.down('Alt');
  sh = await preview();
  check(near(sh.r2 / sh.r1, Math.cos((2 * Math.PI) / 6) / Math.cos(Math.PI / 6), 1e-6), `AT-29 / S4s: Alt: cos(2 pi / n) / cos(pi / n) = ${(sh.r2 / sh.r1).toFixed(4)}`);
  await page.keyboard.up('Alt');
  await page.mouse.up();
  p = await newest();
  check(p.shape.kind === 'star' && p.shape.n === 6, 'the 6-point star is drawn');
  await page.keyboard.press('Escape');
  // -- Rectangle: Up / Down raise and lower the radius, Right = the most, Left = 0 (AT-15)
  await tool('rect');
  await bar().locator('input').first().fill('0'); // the plate's 1/2" is remembered by the bar
  await bar().locator('input').first().press('Enter');
  await ed.drag([1, 2], [4, 4], { hold: true });
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  sh = await preview();
  check(near(sh.r, 2 / 16, 1e-9), `AT-15 / R5: Up twice: two steps of 1/16": ${sh.r}`);
  await page.keyboard.press('ArrowRight');
  sh = await preview();
  check(near(sh.r, 1, tol), 'AT-15: Right: the most the 3 x 2 box allows, 1"');
  await page.keyboard.press('ArrowLeft');
  check((await preview()).r === 0, 'AT-15: Left: square corners');
  await page.keyboard.press('ArrowUp');
  await page.mouse.up();
  p = await newest();
  check(near(p.shape.r, 1 / 16, 1e-9) && arcs(p) === 4, 'the rectangle is drawn with radius 1/16 and four arcs');
  check((await bar().locator('input').first().inputValue()) === '1/16"', 'the options bar shows the Corner radius 1/16"');
  await bar().locator('input').first().fill('0');
  await bar().locator('input').first().press('Enter');
  await page.keyboard.press('Escape');
  // -- Alt and Shift in the middle of a drag, without the mouse moving (AT-05)
  await ed.drag([6, 2.5], [7, 3.5], { hold: true });
  sh = await preview();
  check(near(sh.cx, 6.5, tol) && near(sh.w, 1, tol), 'AT-05: corner to corner');
  await page.keyboard.down('Alt');
  sh = await preview();
  check(near(sh.cx, 6, tol) && near(sh.cy, 2.5, tol) && near(sh.w, 2, tol), `AT-05: Alt pressed mid-drag: centred at once ${JSON.stringify([sh.cx, sh.cy, sh.w])}`);
  await page.keyboard.up('Alt');
  sh = await preview();
  check(near(sh.cx, 6.5, tol) && near(sh.w, 1, tol), 'AT-05: Alt released: corner to corner again');
  await page.keyboard.down('Shift');
  await page.keyboard.down('Alt');
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.keyboard.up('Shift');
  p = await newest();
  check(near(p.shape.w, p.shape.h, 1e-6) && near(p.shape.cx, 6, tol) && near(p.shape.cy, 2.5, tol), `AT-05 / AT-04: the keys at the release count: a centred square ${JSON.stringify([p.shape.cx, p.shape.cy, p.shape.w, p.shape.h])}`);

  // ═════════ the arrow keys nudge the selection with a shape tool active (gap 16) ═════════
  const here = await newest();
  const s1 = await steps();
  await page.keyboard.press('ArrowRight');
  let moved = await newest();
  check(near(moved.shape.cx, here.shape.cx + 1 / 16, 1e-9) && (await steps()) === s1 + 1 && (await ed.state()).undo === 'Move', 'gap 16: Right with the Rectangle tool active nudges the selection 1/16", one step named Move');
  await page.keyboard.press('Shift+ArrowUp');
  moved = await newest();
  check(near(moved.shape.cy, here.shape.cy + 10 / 16, 1e-9), 'Shift+Up: ten steps');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  check((await ed.state()).tool === 'rect', 'the tool stays the Rectangle tool');

  // ═════════ C4 / AT-06: Space in a drag moves the shape ═════════
  await page.keyboard.press('Escape');
  const zoom0 = (await ed.state()).zoom;
  const origin0 = await ed.point([0, 0]);
  await ed.drag([8, 1], [9, 2], { hold: true }); // a 1 x 1 square
  await page.keyboard.down('Space');
  const [mx, my] = await ed.point([10, 3]);
  await page.mouse.move(mx, my, { steps: 6 });
  sh = await preview();
  check(near(sh.w, 1, tol) && near(sh.h, 1, tol) && near(sh.cx, 9.5, tol) && near(sh.cy, 2.5, tol), `AT-06 / C4: Space held: the 1 x 1 shape moved with the pointer, now (9,2)-(10,3): ${JSON.stringify([sh.cx, sh.cy, sh.w, sh.h])}`);
  const t = await ed.tool();
  check(!/grab|hand/.test(t.cursor), `C13: no hand cursor while Space moves the shape (cursor ${t.cursor.slice(0, 30)})`);
  await page.keyboard.up('Space');
  const [ex, ey] = await ed.point([11, 4]);
  await page.mouse.move(ex, ey, { steps: 6 });
  await page.mouse.up();
  p = await newest();
  check(near(p.shape.cx, 10, tol) && near(p.shape.cy, 3, tol) && near(p.shape.w, 2, tol) && near(p.shape.h, 2, tol), `AT-06: Space released, the pointer on to (11,4): the rectangle spans (9,2)-(11,4): ${JSON.stringify([p.shape.cx, p.shape.cy, p.shape.w, p.shape.h])}`);
  const origin1 = await ed.point([0, 0]);
  check((await ed.state()).zoom === zoom0 && Math.abs(origin0[0] - origin1[0]) < 0.5 && Math.abs(origin0[1] - origin1[1]) < 0.5, 'AT-06: the view did not pan or zoom');
  // before a press, Space still pans
  const pan0 = await ed.point([0, 0]);
  await page.keyboard.down('Space');
  const [qx, qy] = await ed.point([6, 5]);
  await page.mouse.move(qx, qy);
  await page.mouse.down();
  await page.mouse.move(qx + 60, qy + 30, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  const pan1 = await ed.point([0, 0]);
  check(Math.abs(pan1[0] - pan0[0] - 60) < 2 && Math.abs(pan1[1] - pan0[1] - 30) < 2, `Space before the press still pans the view (${Math.round(pan1[0] - pan0[0])}, ${Math.round(pan1[1] - pan0[1])} px)`);

  // ═════════ Escape in a drag, after the new keys ═════════
  const s2 = await steps();
  await ed.drag([1, 5], [2, 6], { hold: true });
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  check((await steps()) === s2, 'AT-07: Escape in a drag, after an arrow key: nothing is drawn');

  // ═════════ bug 4 (agent H): Up / Down with no drag are nudges, never sides or points ═════════
  await page.keyboard.press('Escape');
  for (const [id, label] of [['polygon', 'Sides'], ['star', 'Points']]) {
    await tool(id);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    const field0 = await bar().locator('input').first().inputValue();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowDown');
    await ed.frames();
    check((await bar().locator('input').first().inputValue()) === field0, `gap 16 / C11: ${id} tool, Up Up Down with nothing selected and no drag: ${label} stays ${field0}`);
    await ed.drag([3, 3], [3, 4]);
    p = await newest();
    check(p.shape.n === Number(field0), `C11: the next ${id} has ${field0}, as the bar says (${p.shape.n})`);
    const ys = p.shape.cy;
    await page.keyboard.press('ArrowUp');
    check(near((await newest()).shape.cy, ys + 1 / 16, 1e-9) && (await newest()).shape.n === Number(field0), `gap 16: Up with the new ${id} selected and no drag nudges it 1/16", ${label} stays ${field0}`);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
  }

  // ═════════ bug 8 (agent H): Undo while the button is down in a shape drag does nothing to the drawing ═════════
  await tool('rect');
  await ed.drag([1, 1], [2, 2]);
  const s3 = await steps();
  await ed.drag([4, 4], [6, 5], { hold: true });
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+Shift+z');
  check((await steps()) === s3 && (await preview())?.w !== undefined, 'bug 8: Ctrl+Z and Ctrl+Shift+Z with the button down in a rectangle drag change nothing, the preview stays');
  await page.mouse.up();
  check((await steps()) === s3 + 1 && (await ed.state()).undo === 'Rectangle', 'bug 8: and the release draws the rectangle as one step');

  noErrors(errors);
} finally {
  await ed.close();
}
