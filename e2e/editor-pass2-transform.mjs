// Pass 2, the transform tools and dialogs, with the real mouse and keyboard: Rotate (R), Reflect (O), Scale (S) and Shear with a movable
// origin that snaps, Shift and Alt, Alt+click opening the tool's window about the clicked point, Preview in every transform window, Transform
// Again with the same origin (the flange with a bolt circle, W2 / AT-132), Transform Each, and Enter opening Move (ST-24) without taking
// Enter away from the Pen. The check messages carry the acceptance-test ids (ST-xx, AT-xxx) so the coverage can be counted.
import { startEditor, check, noErrors, shotBoth, near, nearBox, fmtBox, rect, pickInStrip } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const ellipse = (cx, cy, d, extra = {}) => ({
  type: 'path',
  shape: { kind: 'ellipse', cx, cy, rx: d / 2, ry: d / 2, rot: 0 },
  style: { fill: { color: '#ffffff' }, stroke: { color: '#222222', width: 1 / 72 } },
  ...extra,
});
const DEG = Math.PI / 180;
const key = (k) => page.keyboard.press(k);
const tool = () => page.evaluate(() => window.jdvector.app.tool.id);
const origin = () => page.evaluate(() => window.jdvector.app.tool.originPt?.() ?? null);
const previewBox = () => page.evaluate(() => {
  const p = window.jdvector.app.preview;
  const items = p && [...(p.replace ? p.replace.values() : []), ...(p.extra ? p.extra.map((x) => x.item) : [])];
  if (!items?.length) return null;
  const xs = [];
  const ys = [];
  for (const it of items) for (const sp of it.subpaths) for (const q of [sp.start, ...sp.segs.map((s) => s.p)]) { xs.push(q[0]); ys.push(q[1]); }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
});
const hasPreview = () => page.evaluate(() => !!window.jdvector.app.preview);
const count = async () => (await ed.state()).layers[0].items.length;
const centreOf = async (id) => { const b = await ed.bounds(id); return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; };
const fill = (label, text) => ed.dialogInput(label).fill(text);
const previewCheck = () => page.locator('.jdv-shade').last().locator('label.jdv-chk:has-text("Preview") input');
const openDialog = async (item, title) => {
  await ed.menu('Object', item, 'Transform');
  await ed.waitDialog(title);
};
const reset = async () => {
  await page.evaluate(() => {
    const a = window.jdvector.app;
    a.deselect();
    for (const l of a.doc.layers) a.session.execute('object.delete', { ids: l.items.map((i) => i.id) });
    a.lastTransform = null;
  });
};

try {
  await page.evaluate(() => {
    window.jdvector.app.view.setZoom(0.65);
    window.jdvector.app.view.centerOn([6, 6]);
  });

  // ------------------------------------------------------------------ the strip, the keys, the words
  const strip = await page.evaluate(() => window.jdvector.app.toolList().map((t) => ({ id: t.id, key: t.key || null, title: t.title, hint: t.hint, tip: t.tip })));
  const ids = strip.map((t) => t.id);
  check(['rotate', 'reflect', 'scale', 'shear'].every((i) => ids.includes(i)), 'Q3: Rotate, Reflect, Scale and Shear are in the tool strip');
  check(ids.indexOf('select') < ids.indexOf('rotate') && ids.indexOf('scale') < ids.indexOf('shear') && ids.indexOf('shear') < ids.indexOf('pen'), 'Q3: they stand after the Selection tools and before the Pen, in the order Rotate, Reflect, Scale, Shear');
  check(strip.find((t) => t.id === 'rotate').key === 'r' && strip.find((t) => t.id === 'reflect').key === 'o' && strip.find((t) => t.id === 'scale').key === 's' && !strip.find((t) => t.id === 'shear').key, 'D159: Rotate R, Reflect O, Scale S, Shear no key');
  check(strip.filter((t) => ['rotate', 'reflect', 'scale', 'shear'].includes(t.id)).every((t) => t.hint.length <= 91 && !/[.]$/.test(t.hint) && t.tip), 'Q3: every hint is at most 91 characters with no final stop, and every tool has a tip');
  const titles = []; // Rotate / Reflect and Scale / Shear share two strip buttons (Q14): each is picked from its flyout and its button's title read
  for (const id of ['rotate', 'reflect', 'scale', 'shear']) {
    await pickInStrip(page, id);
    titles.push([id, await page.locator(`.jdv-strip [data-tool="${id}"]`).getAttribute('title')]);
  }
  await page.keyboard.press('v');
  check(titles.find(([i]) => i === 'rotate')[1].startsWith('Rotate (R)') && titles.find(([i]) => i === 'scale')[1].startsWith('Scale (S)') && titles.find(([i]) => i === 'shear')[1].startsWith('Shear'), `Q3: the buttons are titled "Rotate (R)", "Scale (S)", "Shear": ${JSON.stringify(titles.filter(([i]) => ['rotate', 'reflect', 'scale', 'shear'].includes(i)))}`);

  // ------------------------------------------------------------------ the flange (W2, AT-132, ST-77)
  const [flange] = await ed.addItems([ellipse(6, 6, 12)]);
  const [hole] = await ed.addItems([ellipse(6, 11.5, 0.375)]);
  await ed.settle();
  await ed.select([hole]);
  await key('r');
  check((await tool()) === 'rotate', 'ST-70: the R key picks the Rotate tool');
  const o0 = await origin();
  check(near(o0[0], 6, 1e-6) && near(o0[1], 11.5, 1e-6), `TRF-1: with a selection the origin starts at its centre (${o0})`);
  let steps0 = (await ed.state()).steps;
  await ed.click([6.02, 6.02]); // the flange centre, a pixel or so off: the origin snaps to the centre of the circle
  let o1 = await origin();
  check(near(o1[0], 6, 1e-9) && near(o1[1], 6, 1e-9), `ST-70 TRF-2: a click near the flange centre puts the origin exactly on it (snap): ${o1}`);
  check((await ed.state()).steps === steps0, 'ST-70: a click changes nothing, no undo step');
  const st1 = await ed.state();
  check(st1.selection.join() === hole, 'ST-70: the hole stays selected');
  // Shift+Alt drag 45 degrees counter-clockwise: a copy
  await ed.drag([6, 11.5], [6 - 4, 6 + 4], { shift: true, alt: true });
  let st = await ed.state();
  check(st.steps === steps0 + 1 && st.undo === 'Rotate' && (await count()) === 3, `ST-73 ST-74: Alt+Shift drag turns a COPY by a multiple of 45, one step named Rotate (${st.undo}, ${await count()} items)`);
  const c1 = await centreOf(st.selection[0]);
  check(near(c1[0], 6 - 5.5 * Math.SQRT1_2, 1e-6) && near(c1[1], 6 + 5.5 * Math.SQRT1_2, 1e-6), `ST-74 AT-132: the copy is exactly 45 degrees round the flange centre: ${c1}`);
  check(near(Math.hypot(...(await centreOf(hole)).map((v, i) => v - [6, 6][i])), 5.5, 1e-6), 'ST-73: the original hole stays where it was');
  for (let i = 0; i < 6; i++) await key('Control+d');
  st = await ed.state();
  check((await count()) === 9 && st.undo === 'Rotate', `ST-77 AT-132: Ctrl+D six more times: 8 holes and the flange (${await count()} items), each step named Rotate`);
  let worst = 0;
  const seen = [];
  for (const it of st.layers[0].items.slice(1)) {
    const c = await centreOf(it.id);
    const r = Math.hypot(c[0] - 6, c[1] - 6);
    const ang = ((Math.atan2(c[1] - 6, c[0] - 6) / DEG) + 360) % 360;
    worst = Math.max(worst, Math.abs(r - 5.5));
    seen.push(Math.round(ang));
  }
  check(worst < 1e-6 && seen.sort((a, b) => a - b).join() === '0,45,90,135,180,225,270,315', `AT-132: the eight holes are on the 5.5" radius, at 45-degree steps (worst error ${worst.toExponential(1)}; angles ${seen.join(' ')})`);
  const holeBox = await ed.bounds(st.selection[0]);
  check(near(holeBox[2] - holeBox[0], 0.375, 1e-9), 'AT-132: the holes are still 3/8" circles');
  check((await ed.item(st.layers[0].items[1].id)).shape?.kind === 'ellipse', 'AT-132: a turned hole is still a live circle (one CIRCLE in the DXF)');
  console.log('shots', await shotBoth(page, 'jdvector-bolt-circle'));
  for (let i = 0; i < 7; i++) await key('Control+z');
  check((await count()) === 2, 'ST-77: seven Undo take the seven copies away, one step each');

  // ------------------------------------------------------------------ Rotate: origin, drag, Shift, Alt+click (ST-70 .. ST-76)
  await reset();
  await page.evaluate(() => window.jdvector.app.setPrefs({ smartGuides: false, snapPoints: false, snapGrid: false })); // exact numbers: nothing pulls
  const [r1] = await ed.addRects([{ x: 3, y: 3, w: 2, h: 1 }]); // centre (4, 3.5)
  await ed.settle();
  await page.evaluate(() => { window.__live = []; window.jdvector.app.on('liveinfo', (i) => window.__live.push(i)); });
  await ed.select([r1]);
  await key('r');
  steps0 = (await ed.state()).steps;
  await ed.click([5, 5]);
  o1 = await origin();
  check(near(o1[0], 5, 1e-6) && near(o1[1], 5, 1e-6) && (await ed.state()).steps === steps0, `ST-70: a click at (5", 5") puts the origin there and changes nothing (${o1})`);
  await ed.drag([7, 5], [5, 7], { steps: 12 });
  st = await ed.state();
  let c = await centreOf(r1);
  check(st.steps === steps0 + 1 && st.undo === 'Rotate' && near(c[0], 6.5, 0.05) && near(c[1], 4, 0.05), `ST-71: a quarter circle round (5, 5) turns R1 by 90 degrees about it, one step "Rotate" (${st.undo}; centre ${c})`);
  const live = await page.evaluate(() => window.__live.filter(Boolean).at(-1));
  check(live && live.kind === 'rotate' && near(live.angle, Math.PI / 2, 0.02) && near(live.x, 5, 1e-6), `CM-11: the INFO numbers were sent while dragging (kind ${live?.kind}, angle ${live && Math.round(live.angle / DEG)})`);
  check((await page.evaluate(() => window.__live.at(-1))) === null, 'CM-11: and cleared at the end');
  await key('Control+z');
  // Shift: 45 degree steps
  await ed.drag([7, 5], [5 + 2 * Math.cos(50 * DEG), 5 + 2 * Math.sin(50 * DEG)], { shift: true, steps: 12 });
  const sp = (await ed.item(r1)).shape;
  check(near(((sp.rot / DEG) + 360) % 360, 45, 1e-6), `ST-74: Shift with a drag to 50 degrees turns by exactly 45 (shape rot ${Math.round((sp.rot / DEG) * 1e6) / 1e6})`);
  await key('Control+z');
  // Alt+click opens ROTATE about the click
  await ed.click([5, 5], { alt: true });
  await ed.waitDialog('ROTATE');
  let d = await ed.dialog();
  check(!/Reference point/.test(d.text) && /About the point you clicked/.test(d.text), `ST-72: Alt+click opens ROTATE with the point in place of the Reference point list ("${d.text.replace(/\n/g, ' | ')}")`);
  await fill('Angle', '90');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  c = await centreOf(r1);
  st = await ed.state();
  check(near(c[0], 6.5, 1e-6) && near(c[1], 4, 1e-6) && st.undo === 'Rotate', `ST-72 ST-76: 90 degrees about (5, 5) (counter-clockwise for a positive angle): centre ${c}`);
  await key('Control+z');
  // Escape drops a drag
  steps0 = (await ed.state()).steps;
  await ed.drag([7, 5], [5, 7], { hold: true });
  check(await hasPreview(), 'CM-10: a drag shows a live preview');
  await key('Escape');
  await page.mouse.up();
  check(!(await hasPreview()) && (await ed.state()).steps === steps0, 'CM-6: Escape drops the drag: nothing changed');
  // Alt pressed in the middle of the drag turns it into a copy (CM-9)
  await ed.drag([7, 5], [5, 7], { hold: true });
  await page.keyboard.down('Alt');
  await ed.frames();
  const pv = await page.evaluate(() => ({ replace: window.jdvector.app.preview?.replace?.size ?? 0, extra: window.jdvector.app.preview?.extra?.length ?? 0 }));
  check(pv.extra === 1 && pv.replace === 0, `ST-73 CM-9: Alt pressed in the middle of the drag makes the preview a copy (${JSON.stringify(pv)})`);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  check((await count()) === 2 && (await ed.state()).undo === 'Rotate', 'ST-73: and the release makes the copy: R1 stays');
  await key('Control+z');

  // nothing selected
  await ed.select([]);
  await ed.click([5, 5]);
  check((await ed.toasts()).some((t) => /Select what to rotate first/.test(t.text)), 'a press with nothing selected says what to do');
  await ed.select([r1]);

  // ------------------------------------------------------------------ Reflect (ST-78)
  await ed.select([r1]); // [3, 3, 5, 4]
  await key('o');
  check((await tool()) === 'reflect', 'D159: the O key picks the Reflect tool');
  await ed.click([5, 5]);
  steps0 = (await ed.state()).steps;
  await ed.drag([6, 5], [5.3, 8], { shift: true, steps: 10 });
  st = await ed.state();
  check(nearBox(await ed.bounds(r1), [5, 3, 7, 4], 1e-6) && st.undo === 'Reflect' && st.steps === steps0 + 1, `ST-78: Shift drag to a near-vertical line makes a vertical mirror line through the point: R1 swaps sides (${fmtBox(await ed.bounds(r1))}, "${st.undo}")`);
  await key('Control+z');
  await ed.click([5, 5], { alt: true });
  await ed.waitDialog('REFLECT');
  d = await ed.dialog();
  check(!/Reference point/.test(d.text), 'ST-72: Alt+click with Reflect opens REFLECT about the point');
  await ed.pressButton('Copy');
  await ed.waitNoDialog();
  st = await ed.state();
  check((await count()) === 2 && nearBox(await ed.bounds(r1), [3, 3, 5, 4], 1e-6) && nearBox(await ed.bounds(st.selection[0]), [5, 3, 7, 4], 1e-6), 'ST-78: the Vertical axis with Copy keeps the original and selects the mirrored copy');
  await key('Control+z');

  // ------------------------------------------------------------------ Scale (ST-79)
  await ed.select([r1]);
  await key('s');
  check((await tool()) === 'scale', 'D159: the S key picks the Scale tool');
  await ed.click([3, 3]); // the lower left corner stays
  await ed.drag([5, 4], [7, 5], { shift: true, steps: 10 });
  st = await ed.state();
  check(nearBox(await ed.bounds(r1), [3, 3, 7, 5], 1e-4) && st.undo === 'Scale', `ST-79: Shift keeps the proportions: a drag out twice as far doubles R1 about the corner (${fmtBox(await ed.bounds(r1))}, "${st.undo}")`);
  await key('Control+z');
  await ed.drag([5, 4], [5, 6], { steps: 10 });
  check(nearBox(await ed.bounds(r1), [3, 3, 5, 6], 1e-4), `ST-79: without Shift across and up scale separately (${fmtBox(await ed.bounds(r1))})`);
  await key('Control+z');
  await ed.click([3, 3], { alt: true });
  await ed.waitDialog('SCALE');
  await fill('Scale', '50%');
  const sw0 = (await ed.item(r1)).style.stroke.width;
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check(nearBox(await ed.bounds(r1), [3, 3, 4, 3.5], 1e-6) && near((await ed.item(r1)).style.stroke.width, sw0, 1e-12), `ST-79: Alt+click at a corner, 50% uniform: half size, that corner fixed, line weight unchanged (${fmtBox(await ed.bounds(r1))})`);
  await key('Control+z');
  await ed.click([3, 3], { alt: true });
  await ed.waitDialog('SCALE');
  await page.locator('.jdv-shade').last().locator('input[type=radio][value=odd]').check();
  await fill('Horizontal', '50%');
  await fill('Vertical', '100%');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check(nearBox(await ed.bounds(r1), [3, 3, 4, 4], 1e-5), 'ST-79: non-uniform 50 / 100 changes only the width');
  await key('Control+z');

  // ------------------------------------------------------------------ Shear (ST-80)
  await ed.select([r1]);
  await openDialog('object.shear', 'SHEAR');
  d = await ed.dialog();
  check(d.buttons.join() === 'OK,Copy,Cancel' && ['Shear angle', 'Horizontal axis', 'Vertical axis', 'Angle', 'Reference point', 'Preview'].every((l) => d.text.includes(l)), `Q4: SHEAR asks Shear angle, the Axis (Horizontal / Vertical / Angle), Reference point, Preview; Copy / OK / Cancel (${d.text.replace(/\n/g, ' | ')})`);
  await fill('Shear angle', '30');
  await ed.dialogInput('Reference point').selectOption('bl');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  const sh = await ed.item(r1);
  const pts = [sh.subpaths[0].start, ...sh.subpaths[0].segs.map((q) => q.p)];
  const topXs = pts.filter((q) => near(q[1], 4, 1e-9)).map((q) => q[0]).sort((a, b) => a - b);
  const botXs = pts.filter((q) => near(q[1], 3, 1e-9)).map((q) => q[0]).sort((a, b) => a - b);
  const area = Math.abs(pts.reduce((a2, q, i) => a2 + (q[0] * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * q[1]), 0)) / 2;
  check(near(topXs[0], 3 + Math.tan(30 * DEG), 1e-9) && near(topXs.at(-1), 5 + Math.tan(30 * DEG), 1e-9) && near(botXs[0], 3, 1e-9) && near(botXs.at(-1), 5, 1e-9) && near(area, 2, 1e-9) && sh.shape === null && (await ed.state()).undo === 'Shear',
    `ST-80: 30 degrees horizontal: the top edge moved by h tan 30, the bottom edge stayed, the area is unchanged, the live rectangle is now a plain path, one step "Shear" (top ${topXs[0].toFixed(4)}..${topXs.at(-1).toFixed(4)}, area ${area})`);
  await key('Control+z');
  // Vertical axis and the Angle axis
  await openDialog('object.shear', 'SHEAR');
  await fill('Shear angle', '30');
  await page.locator('.jdv-shade').last().locator('input[type=radio][value=v]').check();
  await ed.dialogInput('Reference point').selectOption('bl');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  const bv = await ed.bounds(r1);
  check(near(bv[0], 3, 1e-9) && near(bv[2], 5, 1e-9) && near(bv[3] - bv[1], 1 + 2 * Math.tan(30 * DEG), 1e-9), `ST-80: a vertical axis keeps the width and slides the sides (${fmtBox(bv)})`);
  await key('Control+z');
  // the Shear tool: press above the point, drag sideways
  await key('Escape');
  await ed.select([r1]);
  await page.evaluate(() => window.jdvector.app.setTool('shear'));
  await ed.drag([4, 6], [5.25, 6], { steps: 10 });
  const b2 = await ed.bounds(r1);
  st = await ed.state();
  check(nearBox(b2, [2.75, 3, 5.25, 4], 1e-3) && st.undo === 'Shear', `SHR: the Shear tool, press above the middle and drag 1 1/4" sideways: the top slides 1/4" (${fmtBox(b2)}, "${st.undo}")`);
  await key('Control+z');
  // Shift: keeps the height (the axis goes horizontal even for a press that is not straight above the origin)
  await ed.drag([4.6, 5.5], [5.6, 5.6], { shift: true, steps: 10 });
  const b3 = await ed.bounds(r1);
  check(near(b3[3] - b3[1], 1, 1e-9), `TRF-6: Shift puts the shear axis on a horizontal line: the height stays 1" (${fmtBox(b3)})`);
  await key('Control+z');

  // ------------------------------------------------------------------ origin: it goes back to the middle with a new selection or tool
  await ed.select([r1]);
  await page.evaluate(() => window.jdvector.app.setTool('rotate'));
  await ed.click([5, 5]);
  const [r2] = await ed.addRects([{ x: 8, y: 3, w: 2, h: 1 }]);
  o1 = await origin();
  check(near(o1[0], 9, 1e-6) && near(o1[1], 3.5, 1e-6), `TRF-10: a new selection puts the origin back at its middle (${o1})`);
  await ed.click([5, 5]);
  await page.evaluate(() => { window.jdvector.app.setTool('select'); window.jdvector.app.setTool('rotate'); });
  o1 = await origin();
  check(near(o1[0], 9, 1e-6), `TRF-10: picking the tool again puts it back too (${o1})`);
  await key('Control+z'); // takes r2 away again
  await ed.select([r1]);

  // ------------------------------------------------------------------ Preview in every transform window (Q4)
  await page.evaluate(() => { window.jdvector.app.refPoint = 'c'; window.jdvector.app.emit('ui'); }); // the Shear window above left the Reference point at Bottom Left
  const previews = [
    ['object.move', 'MOVE', async () => { await fill('Horizontal', '2'); await fill('Vertical', '1'); }, [5, 4, 7, 5]],
    ['object.rotate', 'ROTATE', async () => { await fill('Angle', '90'); }, [3.5, 2.5, 4.5, 4.5]],
    ['object.scale', 'SCALE', async () => { await fill('Scale', '200%'); }, [2, 2.5, 6, 4.5]],
    ['object.reflect', 'REFLECT', async () => { await page.locator('.jdv-shade').last().locator('input[type=radio][value=h]').check(); }, [3, 3, 5, 4]],
    ['object.shear', 'SHEAR', async () => { await page.locator('.jdv-shade').last().locator('input[type=radio][value=h]').check(); await fill('Shear angle', '45'); }, [2.5, 3, 5.5, 4]],
  ];
  for (const [item, title, type, want] of previews) {
    await ed.select([r1]); // R1 is [3, 3, 5, 4]
    await openDialog(item, title);
    d = await ed.dialog();
    check(/Preview/.test(d.text) && d.text.trim().endsWith('Preview'), `Q4: ${title} has a Preview box as the last row of its body`);
    const box0 = await ed.bounds(r1);
    const stepsP = (await ed.state()).steps;
    await type();
    await ed.frames();
    const pb = await previewBox();
    check(pb && nearBox(pb, item === 'object.reflect' ? [3, 3, 5, 4] : want, 1e-6), `ST-75 Q4: ${title} with Preview on shows the result on the canvas before OK: ${pb && fmtBox(pb)}`);
    check(nearBox(await ed.bounds(r1), box0, 1e-9) && (await ed.state()).steps === stepsP, `Q4: ${title}: the drawing itself is not changed by the preview`);
    await previewCheck().uncheck();
    check(!(await hasPreview()), `Q4: ${title}: Preview off takes the picture away`);
    await previewCheck().check();
    check(await hasPreview(), `Q4: ${title}: Preview on again brings it back`);
    await ed.pressButton('Cancel');
    await ed.waitNoDialog();
    check(!(await hasPreview()) && nearBox(await ed.bounds(r1), box0, 1e-9) && (await ed.state()).steps === stepsP, `ST-75 Q4: ${title}: Cancel leaves nothing: no picture, no step`);
  }
  // Preview is remembered; OK commits ONE step; Copy keeps the original
  await openDialog('object.rotate', 'ROTATE');
  await fill('Angle', '45');
  await previewCheck().uncheck();
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  await openDialog('object.rotate', 'ROTATE');
  check(!(await previewCheck().isChecked()), 'Q4: the Preview choice is remembered from one window to the next');
  await previewCheck().check();
  await fill('Angle', '45');
  steps0 = (await ed.state()).steps;
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.steps === steps0 + 1 && st.undo === 'Rotate' && !(await hasPreview()), 'ST-75: OK makes one step named Rotate and the preview is gone');
  await key('Control+z');
  await openDialog('object.rotate', 'ROTATE');
  await fill('Angle', '45');
  await ed.pressButton('Copy');
  await ed.waitNoDialog();
  st = await ed.state();
  check((await count()) === 2 && st.selection[0] !== r1 && nearBox(await ed.bounds(r1), [3, 3, 5, 4], 1e-9), 'ST-75: Copy leaves R1 and adds a rotated copy, selected');
  await key('Control+z');
  // a half-typed number shows no picture and no complaint
  await openDialog('object.rotate', 'ROTATE');
  await fill('Angle', '4x');
  await ed.frames();
  d = await ed.dialog();
  check(!(await hasPreview()) && d.error === '', 'Q4: a half-typed number shows no preview and says nothing until OK');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();

  // ------------------------------------------------------------------ Transform Again: nothing yet, then the origin of the last gesture (ST-82)
  await reset();
  const [t1] = await ed.addRects([{ x: 3, y: 3, w: 2, h: 1 }]);
  await ed.settle();
  await ed.select([t1]);
  const again = (await ed.menuItems('Object', 'Transform')).find((i) => i.label === 'Transform Again');
  check(again.disabled, 'ST-82: Transform Again with nothing done yet is greyed out');
  steps0 = (await ed.state()).steps;
  await key('Control+d');
  check((await ed.state()).steps === steps0 && (await ed.dialogCount()) === 0, 'ST-82: Ctrl+D with nothing to repeat does nothing');
  const items = (await ed.menuItems('Object', 'Transform')).map((i) => [i.label, i.keys]);
  check(JSON.stringify(items) === JSON.stringify([['Move…', 'Ctrl+Shift+M'], ['Rotate…', ''], ['Reflect…', ''], ['Scale…', ''], ['Shear…', ''], ['Transform Again', 'Ctrl+D'], ['Transform Each…', 'Ctrl+Alt+Shift+D']]), `TEA-1 SHR: Shear… and Transform Each… (Ctrl+Alt+Shift+D) are in Object > Transform: ${JSON.stringify(items)}`);

  // ------------------------------------------------------------------ Transform Each (ST-81)
  await reset();
  const [e1, e2] = await ed.addRects([{ x: 2, y: 2, w: 4, h: 2 }, { x: 9, y: 2, w: 2, h: 2, fill: '#4a90e2' }]);
  await ed.settle();
  await ed.select([e1, e2]);
  await key('Control+Alt+Shift+d');
  await ed.waitDialog('TRANSFORM EACH');
  d = await ed.dialog();
  check(d.buttons.join() === 'OK,Copy,Cancel' && ['Scale', 'Move', 'Rotate', 'Reflect X', 'Reflect Y', 'Reference point', 'Random', 'Preview'].every((l) => d.text.toLowerCase().includes(l.toLowerCase())), `TEA-1: the window has Scale, Move, Rotate, Reflect X / Y, Reference point, Random, Preview (${d.text.replace(/\n/g, ' | ')})`);
  await fill('Angle', '90');
  await ed.frames();
  const pbe = await previewBox();
  check(pbe && nearBox(pbe, [3, 1, 11, 5], 1e-6), `TEA-1: the preview turns each about its own centre: ${pbe && fmtBox(pbe)}`);
  steps0 = (await ed.state()).steps;
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  const ce1 = await centreOf(e1);
  const ce2 = await centreOf(e2);
  check(st.steps === steps0 + 1 && st.undo === 'Transform each' && near(ce1[0], 4, 1e-9) && near(ce1[1], 3, 1e-9) && near(ce2[0], 10, 1e-9) && near(ce2[1], 3, 1e-9) && nearBox(await ed.bounds(e1), [3, 1, 5, 5], 1e-9) && nearBox(await ed.bounds(e2), [9, 2, 11, 4], 1e-9),
    `ST-81: Transform Each, rotate 90: each turned about its own centre, their centres unchanged, ONE step (${fmtBox(await ed.bounds(e1))}, ${fmtBox(await ed.bounds(e2))})`);
  await key('Control+d');
  check(nearBox(await ed.bounds(e1), [2, 2, 6, 4], 1e-9), `TAG-1: Transform Again repeats Transform Each (e1 is flat again): ${fmtBox(await ed.bounds(e1))}`);
  await key('Control+z');
  await key('Control+z');
  // Reflect X, scale about the top left and move
  await ed.select([e1, e2]);
  await key('Control+Alt+Shift+d');
  await ed.waitDialog('TRANSFORM EACH');
  await fill('Angle', '0');
  await page.locator('.jdv-shade').last().locator('label.jdv-chk:has-text("Reflect X") input').check();
  await ed.pressButton('Copy');
  await ed.waitNoDialog();
  check((await count()) === 4 && (await ed.state()).selection.length === 2, 'TEA-1: Copy leaves the originals and selects the two transformed copies');
  await key('Control+z');
  // Random: each gets its own share, one step, centres unchanged
  await key('Control+Alt+Shift+d');
  await ed.waitDialog('TRANSFORM EACH');
  await fill('Angle', '90');
  await page.locator('.jdv-shade').last().locator('label.jdv-chk:has-text("Random") input').check();
  await ed.frames();
  steps0 = (await ed.state()).steps;
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check((await ed.state()).steps === steps0 + 1, 'TEA-1: Random is one step too');
  await key('Control+z');
  await key('Control+Alt+Shift+d');
  await ed.waitDialog('TRANSFORM EACH');
  await fill('Angle', '0');
  for (const l of ['Reflect X', 'Reflect Y', 'Random']) await page.locator('.jdv-shade').last().locator(`label.jdv-chk:has-text("${l}") input`).uncheck();
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /would not change anything/.test(d.error), `TEA-1: numbers that change nothing are refused in words: "${d?.error}"`);
  await key('Escape');
  await ed.waitNoDialog();

  // ------------------------------------------------------------------ Enter opens Move (ST-24); the Pen keeps Enter
  await reset();
  const [m1] = await ed.addRects([{ x: 3, y: 3, w: 2, h: 1 }]);
  await ed.settle();
  await page.evaluate(() => window.jdvector.app.setTool('select'));
  await ed.select([m1]);
  await page.locator('.jdv-canvas canvas.jdv-view').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {});
  await ed.select([m1]);
  await key('Enter');
  await ed.waitDialog('MOVE');
  check(true, 'ST-24 SEL-20: Enter with something selected opens the Move window');
  await key('Escape');
  await ed.waitNoDialog();
  await ed.select([]);
  await key('Enter');
  check((await ed.dialogCount()) === 0, 'ST-24: Enter with nothing selected does nothing');
  // in the Pen: Enter ends the path being drawn instead of opening Move
  await page.evaluate(() => window.jdvector.app.setTool('pen'));
  await ed.click([8, 8]);
  await ed.click([10, 8]);
  await ed.click([10, 10]);
  steps0 = (await ed.state()).steps;
  await key('Enter');
  st = await ed.state();
  check((await ed.dialogCount()) === 0 && st.layers[0].items.length === 2, `ST-24: Enter in the Pen ends the path (a 3-point path was made) and does not open Move (${st.layers[0].items.length} items, ${await ed.dialogCount()} windows)`);
  // Enter inside a dialog is still OK (a field) and does not open another Move
  await page.evaluate(() => window.jdvector.app.setTool('select'));
  await ed.select([m1]);
  await key('Control+Shift+m');
  await ed.waitDialog('MOVE');
  await fill('Horizontal', '1');
  await fill('Vertical', '0');
  await key('Enter');
  await ed.waitNoDialog();
  check((await ed.dialogCount()) === 0 && nearBox(await ed.bounds(m1), [4, 3, 6, 4], 1e-9), 'ST-24: Enter in the Move window is still OK and opens no second window');
  const keysRow = await page.evaluate(() => window.jdvector.app.catalog.entries.get('object.move').alsoKeys);
  check(keysRow?.join() === 'Enter', 'ST-24: the Move entry lists Enter as its other key (Help > Keyboard Shortcuts says so)');

  noErrors(errors);
} finally {
  await ed.close();
}
