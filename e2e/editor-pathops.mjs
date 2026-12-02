// Object > Path > Offset Path… and the Pathfinder (panel and Object > Pathfinder), with the real mouse and keyboard.
// Offset: the dialog shows what OK would make on the drawing while it is open (a dry run of the very command), bad numbers and refusals are
// said in words on the dialog's error line, a circle offset stays made of arcs, the corner joins differ, a big shape gets the busy message.
// Pathfinder: ten icon buttons (pass 2: Divide, Trim, Merge, Crop, Outline, Minus Back join the four shape modes), greyed out until two shapes
// are selected, one command each, a refusal is an error message, arcs stay arcs. The new six are driven in e2e/editor-pass2-builder.mjs.
import { startEditor, check, noErrors, shotBoth, nearBox, fmtBox, near, poly } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const pref = (patch) => page.evaluate((p) => window.jdvector.app.setPrefs(p), patch);
const open = async () => {
  await ed.menu('Object', 'path.offset', 'Path');
  await ed.waitDialog('OFFSET PATH');
};
const fill = (label, text) => ed.dialogInput(label).fill(text);
const previewCount = () => page.evaluate(() => window.jdvector.app.preview?.extra?.length ?? 0);
const waitPreview = (n) => page.waitForFunction((k) => (window.jdvector.app.preview?.extra?.length ?? 0) === k, n, { timeout: 5000 });
const kinds = (p) => p.subpaths.map((sp) => sp.segs.map((s) => s.k).join('')).join('|');
const newest = async () => (await ed.paths()).at(-1);
/** What the last command selected: the path it made (an offset sits directly above the original, not at the top). */
const selected = async () => ed.item((await ed.state()).selection[0]);
const circleItem = (cx, cy, r, fill = '#e2574a') => ({ type: 'path', shape: { kind: 'ellipse', cx, cy, rx: r, ry: r, rot: 0 }, style: { fill: { color: fill }, stroke: { color: '#222222', width: 1 / 72 } } });
const ngon = (cx, cy, r, n) => poly(Array.from({ length: n }, (_, i) => [cx + r * Math.cos((i / n) * 2 * Math.PI), cy + r * Math.sin((i / n) * 2 * Math.PI)]), { closed: true, fill: '#e2574a' });

try {
  await pref({ smartGuides: false, snapPoints: false });
  const [circle, square] = await ed.addItems([circleItem(4, 4, 1), {
    type: 'path', shape: { kind: 'rect', cx: 9, cy: 4, w: 2, h: 1, r: 0, rot: 0 }, style: { fill: { color: '#4a90e2' }, stroke: { color: '#222222', width: 1 / 72 } },
  }]);
  await ed.settle();

  // ================= Offset Path =================
  const top = await ed.menuItems('Object');
  check(top.find((i) => i.label === 'Path')?.disabled, 'with nothing selected Object > Path (Offset Path… is in it) is greyed out');
  await ed.click([4, 4]);
  const pathMenu = await ed.menuItems('Object', 'Path');
  check(pathMenu.map((i) => i.label).join('|') === 'Join|Average…|Join and Average|Close|Reverse Path Direction|Offset Path…|Outline Stroke' && !pathMenu.find((i) => i.label === 'Offset Path…').disabled, `Object > Path lists ${pathMenu.map((i) => i.label).join(' | ')}`);
  check((await ed.state()).selection.join() === circle, 'a click selects the circle');
  const baseSteps = (await ed.state()).steps;
  await open();
  let d = await ed.dialog();
  check(d.buttons.join() === 'OK,Cancel' && d.primary === 'OK' && ['Offset', 'Joins', 'Miter limit', 'Preview'].every((l) => d.text.includes(l)), `OFFSET PATH asks Offset, Joins, Miter limit and has Preview: ${d.buttons.join(', ')}`);
  check((await ed.dialogInput('Offset').inputValue()) === '1/8"' && (await ed.dialogInput('Joins').inputValue()) === 'round', 'it starts at 1/8" with Round joins');
  check(await ed.dialogInput('Miter limit').isDisabled(), 'the Miter limit is for Miter joins only: greyed out for Round');
  const opts = await ed.dialogInput('Joins').evaluate((s) => [...s.options].map((o) => o.textContent));
  check(opts.join() === 'Round,Miter,Bevel', `the joins are ${opts.join(', ')}`);
  // the preview: the circle's ring from radius 1 to 1 1/8 turns red on the drawing
  await waitPreview(1);
  await ed.frames();
  const ringPx = async (dx) => (await ed.pixel([4 + dx, 4]));
  const isRed = (px) => px[0] > 180 && px[1] < 140 && px[2] < 120;
  const isPaper = (px) => px[0] > 240 && px[1] > 240 && px[2] > 240;
  check(isRed(await ringPx(1.06)) && isPaper(await ringPx(1.3)), 'while the dialog is open the drawing shows the new outline (the ring out to 1 1/8" is filled)');
  console.log('shots', await shotBoth(page, 'jdvector-offset'));
  await fill('Offset', '1/4');
  const until = async (test, ms = 3000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      await ed.frames();
      if (await test()) return true;
    }
    return false;
  };
  check(await until(async () => isRed(await ringPx(1.2)) && isPaper(await ringPx(1.4))), 'typing a new distance moves the preview (now out to 1 1/4")');
  await fill('Offset', 'abc');
  await page.waitForTimeout(300);
  check((await previewCount()) === 0 && (await ed.dialog()).error === '', 'a half typed number shows no preview and says nothing yet');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /offset must be a length/.test(d.error), `OK on a bad number says what is wrong: "${d?.error}"`);
  await fill('Offset', '0');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /offset of zero changes nothing/.test(d.error), `an offset of zero is refused in words: "${d?.error}"`);
  await fill('Offset', '-5');
  await page.waitForTimeout(400);
  d = await ed.dialog();
  check(!!d && /Nothing would be left/.test(d.error) && (await previewCount()) === 0, `shrinking the circle away says so as you type: "${d?.error}"`);
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /Nothing would be left/.test(d.error), 'and OK says so too, with the dialog still open');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  check((await previewCount()) === 0 && (await ed.state()).steps === baseSteps, 'Escape cancels: no preview left on the drawing, nothing added');

  // outward: ONE step, the result selected, a circle stays arcs
  await open();
  await fill('Offset', '1/4');
  const stepsBefore = (await ed.state()).steps;
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  let st = await ed.state();
  let made = await selected();
  check(st.steps === stepsBefore + 1 && st.undo === 'Offset path' && st.selection.join() === made.id && made.id !== circle, 'OK makes ONE step, "Offset path", and selects the new path');
  check(nearBox(await ed.bounds(made.id), [2.75, 2.75, 5.25, 5.25], 1e-6), `the circle grew by 1/4": ${fmtBox(await ed.bounds(made.id))}`);
  check(made.subpaths[0].closed && made.subpaths[0].segs.every((s) => s.k === 'A') && made.shape === null, `a circle offset stays true arcs: ${kinds(made)}`);
  await page.evaluate(() => window.jdvector.app.deselect()); // the selection outline is drawn in blue, look at the fill
  check(isRed(await ed.pixel([4 + 1.2, 4])) && (await previewCount()) === 0, `the new path is on the drawing and the preview is gone: ${JSON.stringify(await ed.pixel([4 + 1.2, 4]))} ${await previewCount()}`);
  await ed.select([made.id]);
  // inward on the same dialog, remembered values
  await page.keyboard.press('Control+z');
  await open();
  check((await ed.dialogInput('Offset').inputValue()) === '1/4"', 'the dialog remembers the last distance');
  await fill('Offset', '-1/4');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  made = await selected();
  check(nearBox(await ed.bounds(made.id), [3.25, 3.25, 4.75, 4.75], 1e-6) && made.subpaths[0].segs.every((s) => s.k === 'A'), `a negative distance shrinks it: ${fmtBox(await ed.bounds(made.id))}, still arcs ${kinds(made)}`);
  await page.keyboard.press('Control+z');

  // the joins: a rectangle grown by 1/8"
  await ed.click([9, 4]);
  for (const [join, expect] of [['miter', 'LLLL'], ['bevel', 'LLLLLLLL'], ['round', 'LALALALA']]) {
    await open();
    await ed.dialogInput('Joins').selectOption(join);
    check((await ed.dialogInput('Miter limit').isDisabled()) === (join !== 'miter'), `Miter limit is ${join === 'miter' ? 'available' : 'greyed out'} for ${join} joins`);
    await fill('Offset', '1/8');
    await ed.pressButton('OK');
    await ed.waitNoDialog();
    made = await selected();
    const k = kinds(made);
    const sorted = (t) => [...t].sort().join('');
    check(sorted(k) === sorted(expect) && made.subpaths.length === 1, `a rectangle offset with ${join} joins has the segments ${k}`);
    if (join === 'miter') check(nearBox(await ed.bounds(made.id), [7.875, 3.375, 10.125, 4.625], 1e-6), `a mitre keeps the corners sharp: ${fmtBox(await ed.bounds(made.id))}`);
    await page.keyboard.press('Control+z');
  }
  await open();
  await ed.dialogInput('Joins').selectOption('miter');
  await fill('Miter limit', '0.5');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /miter limit must be a number of 1 or more/.test(d.error), `a Miter limit under 1 is refused in words: "${d?.error}"`);
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();

  // Preview off: nothing drawn until OK
  await open();
  await page.locator('.jdv-shade').last().locator('label.jdv-chk input[type=checkbox]').uncheck();
  await fill('Offset', '1/2');
  await page.waitForTimeout(400);
  check((await previewCount()) === 0, 'with Preview unticked nothing is drawn while typing');
  await page.locator('.jdv-shade').last().locator('label.jdv-chk input[type=checkbox]').check();
  await waitPreview(1);
  check((await previewCount()) === 1, 'ticking Preview shows it again');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();

  // a group, and several paths: one new path for each
  await ed.select([circle, square]);
  await open();
  await fill('Offset', '1/8');
  await waitPreview(2);
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.selection.length === 2 && (await ed.paths()).length === 4, 'two selected paths: two new ones, both selected, ONE step');
  await page.keyboard.press('Control+z');

  // a big shape: the busy message, and no preview above 3000 segments
  await ed.run('object.delete', { ids: [circle, square] });
  const [big] = await ed.addItems([ngon(5, 4, 2, 450)]);
  await ed.select([big]);
  await open();
  d = await ed.dialog();
  check(/big shape/.test(d.text), 'a shape of 450 segments is called big in the dialog');
  await fill('Offset', '1/16');
  await waitPreview(1);
  const busySeen = page.waitForSelector('.jdv-busy', { state: 'attached', timeout: 8000 });
  await ed.pressButton('OK');
  await busySeen;
  await ed.waitNoDialog();
  check((await ed.paths()).length === 2 && (await page.locator('.jdv-busy').count()) === 0, 'the busy message showed while it worked and is gone again; the offset is made');
  await page.keyboard.press('Control+z');
  await ed.run('object.delete', { ids: [big] });
  const [huge] = await ed.addItems([ngon(5, 4, 2, 3200)]);
  await ed.select([huge]);
  await open();
  d = await ed.dialog();
  check(/no preview/.test(d.text) && (await page.locator('.jdv-shade').last().locator('label.jdv-chk input[type=checkbox]').isDisabled()), 'above 3000 segments there is no preview, and the box says so by being greyed out');
  await fill('Offset', '1/16');
  await page.waitForTimeout(500);
  check((await previewCount()) === 0, 'nothing is drawn for it');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  await ed.run('object.delete', { ids: [huge] });

  // ================= Pathfinder =================
  const [r1, r2] = await ed.addRects([{ x: 2, y: 2, w: 3, h: 3, fill: '#e2574a' }, { x: 4, y: 3, w: 3, h: 3, fill: '#4a90e2' }]);
  await ed.settle();
  const panel = page.locator('section[data-panel="pathfinder"]');
  check(await panel.isVisible() && (await panel.locator('.jdv-panel-title').textContent()) === 'PATHFINDER', 'the PATHFINDER panel is in the right column');
  const panels = await page.locator('.jdv-fpanel .jdv-panel-title').allTextContents();
  check(panels.indexOf('ALIGN') < panels.indexOf('PATHFINDER') && panels.indexOf('PATHFINDER') < panels.indexOf('LAYERS') && panels.at(-1) === 'LAYERS', `the panels run ${panels.join(', ')}`); // other panels (Info) may sit between; Pathfinder stays between Align and Layers
  const btns = panel.locator('.jdv-srow button.jdv-iconbtn');
  check((await btns.count()) === 10 && (await btns.evaluateAll((b) => b.map((x) => x.title))).join() === 'Unite,Minus Front,Intersect,Exclude,Divide,Trim,Merge,Crop,Outline,Minus Back', 'ten buttons: the four shape modes, then Divide, Trim, Merge, Crop, Outline, Minus Back (the title is the name)');
  check((await btns.evaluateAll((b) => b.map((x) => Math.round(x.getBoundingClientRect().width)))).every((w) => w === 22), 'each button is 22 px wide');
  const heightOf = async () => Math.round((await panel.boundingBox()).height);
  const heights = [await heightOf()];
  check((await btns.evaluateAll((b) => b.every((x) => x.disabled))), 'nothing selected: all ten are greyed out');
  await ed.select([r1]);
  heights.push(await heightOf());
  check((await btns.evaluateAll((b) => b.every((x) => x.disabled))), 'one shape selected: still greyed out');
  await ed.select([r1, r2]);
  heights.push(await heightOf());
  check((await btns.evaluateAll((b) => b.every((x) => !x.disabled))), 'two shapes selected: all ten can be used');
  check((await panel.locator('.jdv-note').textContent()).length > 0, 'a line of words under the buttons says what they do');
  for (let i = 0; i < 10; i++) {
    await btns.nth(i).hover();
    heights.push(await heightOf());
  }
  await page.mouse.move(700, 80);
  heights.push(await heightOf());
  check(heights.every((v) => v === heights[0]), `the panel keeps its height whatever is selected and whichever button the pointer is on, so nothing below it jumps (${heights.join(', ')} px)`);
  await btns.nth(2).hover();
  check(/^Intersect: only the part where the shapes overlap is kept\.$/.test(await panel.locator('.jdv-note').textContent()), 'pointing at a button says what it does, as a panel note does: a sentence with its full stop');
  console.log('shots', await shotBoth(page, 'jdvector-pathfinder'));
  const ops = [['Unite', 'Unite', 'unite'], ['Minus Front', 'Minus front', 'minusFront'], ['Intersect', 'Intersect', 'intersect'], ['Exclude', 'Exclude', 'exclude']];
  for (const [title, undo] of ops) {
    await ed.select([r1, r2]);
    const before = (await ed.state()).steps;
    await panel.locator(`button[title="${title}"]`).click();
    st = await ed.state();
    const paths = await ed.paths();
    check(st.steps === before + 1 && st.undo === undo && st.selection.length === 1, `${title}: ONE step named "${undo}", the result is selected`);
    if (title === 'Unite') check(paths.length === 1 && paths[0].subpaths.length === 1 && nearBox(await ed.bounds(paths[0].id), [2, 2, 7, 6]), `Unite: one outline round both: ${fmtBox(await ed.bounds(paths[0].id))}`);
    if (title === 'Minus Front') check(paths.length === 1 && nearBox(await ed.bounds(paths[0].id), [2, 2, 5, 5]) && paths[0].style.fill.color === '#e2574a', 'Minus Front: the back shape less the front one, with the back one\'s look');
    if (title === 'Intersect') check(paths.length === 1 && nearBox(await ed.bounds(paths[0].id), [4, 3, 5, 5]), `Intersect: only where they overlap: ${fmtBox(await ed.bounds(paths[0].id))}`);
    if (title === 'Exclude') check(paths.length === 1 && paths[0].subpaths.length >= 2, 'Exclude: the overlap is cut out of both');
    await page.keyboard.press('Control+z');
  }
  check((await ed.paths()).length === 2, 'Undo gives both shapes back');
  // arcs stay arcs
  await ed.run('object.delete', { ids: [r1, r2] });
  const [c1, c2] = await ed.addItems([circleItem(4, 4, 1), circleItem(5, 4, 1, '#4a90e2')]);
  await ed.select([c1, c2]);
  await panel.locator('button[title="Unite"]').click();
  const united = await newest();
  check(united.subpaths[0].segs.length >= 2 && united.subpaths[0].segs.every((s) => s.k === 'A'), `two circles united stay arcs: ${kinds(united)}`);
  await page.keyboard.press('Control+z');
  // a refusal is an error message in the command's words, and changes nothing
  await ed.run('object.delete', { ids: [c1, c2] });
  const [f1, f2] = await ed.addRects([{ x: 1, y: 1, w: 1, h: 1 }, { x: 5, y: 5, w: 1, h: 1 }]);
  await ed.select([f1, f2]);
  const before = (await ed.state()).steps;
  await panel.locator('button[title="Intersect"]').click();
  const toasts = await ed.toasts();
  check(toasts.some((t) => t.kind === 'error' && t.text === 'The shapes do not overlap') && (await ed.state()).steps === before, `shapes that do not overlap: "${toasts.map((t) => t.text).join(' | ')}" and nothing changes`);
  // the menu does the same
  await ed.select([f1, f2]);
  const pf = await ed.menuItems('Object', 'Pathfinder');
  check(pf.map((i) => i.label).join('|') === 'Unite|Minus Front|Intersect|Exclude|Divide|Trim|Merge|Crop|Outline|Minus Back' && pf.every((i) => !i.disabled), 'Object > Pathfinder lists the same ten');
  await ed.menu('Object', 'pathfinder.unite', 'Pathfinder');
  st = await ed.state();
  check(st.undo === 'Unite' && st.selection.length === 1 && (await ed.paths()).length === 1, 'Object > Pathfinder > Unite does what the button does');
  await page.keyboard.press('Control+z');
  await ed.select([f1]);
  const pf1 = await ed.menuItems('Object');
  check(pf1.find((i) => i.label === 'Pathfinder').disabled, 'with one shape selected Object > Pathfinder is greyed out');
  // the Window menu
  const win = await ed.menuItems('Window');
  check(win.some((i) => i.label === 'Pathfinder' && i.checked), 'Window > Pathfinder is ticked');
  await ed.menu('Window', 'window.panel.pathfinder');
  check(!(await panel.isVisible()), 'choosing it hides the panel');
  await ed.menu('Window', 'window.panel.pathfinder');
  check(await panel.isVisible(), 'and shows it again');
  noErrors(errors);
} finally {
  await ed.close();
}
void near;
