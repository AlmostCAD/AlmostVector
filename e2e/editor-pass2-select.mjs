// Pass 2, selection extras, with the real mouse and keyboard at 100% zoom (72 px to the inch): select-behind through three stacked parts
// (Ctrl+Alt+click, Alt+click, Select > Next Object Above / Below), isolation (double-click a group, the bar, drawing into the group, Esc,
// Exit Isolation, Object > Isolate Selected Group), Ctrl in the Selection tool and in a drawing tool, the Group Selection tool, the Lasso,
// Select > Same / Reselect / Inverse, the bounding box that hides (Shift+Ctrl+B), and the numbers the INFO panel gets from a drag.
// The check messages carry the acceptance-test ids (ST-xx) so the coverage can be counted.
import { startEditor, check, noErrors, shotBoth, near, nearBox, rect, pickInStrip } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sel = async () => (await ed.state()).selection;
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const anchorsOf = async () => (await ed.tool()).anchors;
const bar = () => page.evaluate(() => {
  const el = document.querySelector('.jdv-isolation');
  if (!el || el.offsetParent === null) return null;
  const r = el.getBoundingClientRect();
  return { text: el.textContent, crumb: el.querySelector('.jdv-crumb')?.textContent ?? '', button: el.querySelector('button')?.textContent ?? '', top: r.top, bottom: r.bottom, width: r.width };
});
const optsBar = () => page.evaluate(() => {
  const el = [...document.querySelectorAll('.jdv-toolopts')].find((e) => !e.classList.contains('jdv-isolation'));
  return el ? el.getBoundingClientRect().bottom : 0;
});
const isolated = () => page.evaluate(() => !!document.querySelector('.jdv-isolation') && document.querySelector('.jdv-isolation').offsetParent !== null);
const insideGroup = async (gid) => (await ed.item(gid)).items.length;
const shotAt = (pt) => ed.pixel(pt);

try {
  await page.evaluate(() => {
    window.jdvector.app.view.setZoom(1);
    window.jdvector.app.view.centerOn([8, 5]);
    window.jdvector.app.setPrefs({ smartGuides: false, snapPoints: false, snapGrid: false });
  });

  // ---- ST-22 / SEL-18: select-behind through three parts lying on each other ----
  const [s1, s2, s3] = await ed.addRects([
    { x: 1, y: 1, w: 3, h: 2, fill: '#e2574a' },
    { x: 1, y: 1, w: 3, h: 2, fill: '#4a90e2' },
    { x: 1, y: 1, w: 3, h: 2, fill: '#44aa55' },
  ]);
  await ed.settle();
  await page.keyboard.press('v');
  await ed.click([2.5, 2]);
  check(same(await sel(), [s3]), 'ST-22: a click on three exactly stacked parts picks the front one');
  await ed.click([2.5, 2], { ctrl: true, alt: true });
  check(same(await sel(), [s2]), 'ST-22 FEED-07: Ctrl+Alt+click picks the part behind the selected one');
  await ed.click([2.5, 2], { ctrl: true, alt: true });
  check(same(await sel(), [s1]), 'ST-22: Ctrl+Alt+click again picks the next one down');
  await ed.click([2.5, 2], { ctrl: true, alt: true });
  check(same(await sel(), [s3]), 'ST-22: and from the back it goes round to the front');
  await ed.click([2.5, 2], { alt: true });
  check(same(await sel(), [s2]), 'ST-22: Alt+click on the selected part does the same');
  await page.keyboard.press('Control+Alt+]');
  check(same(await sel(), [s3]), 'ST-94 MNU-6: Select > Next Object Above (Ctrl+Alt+]) moves up the stacking order');
  await page.keyboard.press('Control+Alt+[');
  await page.keyboard.press('Control+Alt+[');
  check(same(await sel(), [s1]), 'ST-94 MNU-6: Select > Next Object Below (Ctrl+Alt+[) twice reaches the back one');
  const sTop = (await ed.menuItems('Select')).map((i) => i.label);
  check(['Next Object Above', 'Next Object Below', 'Reselect', 'Inverse', 'Same'].every((l) => sTop.includes(l)), `ST-92: the Select menu lists Reselect, Inverse, Same, Next Object Above and Below (${sTop.join(', ')})`);

  // ---- ST-23 / ISO-1..5: isolation ----
  await ed.run('object.delete', { ids: [s1, s2, s3] });
  const [g1, g2] = await ed.addRects([
    { x: 6, y: 1, w: 2, h: 1.5, fill: '#e2574a' },
    { x: 9, y: 1, w: 2, h: 1.5, fill: '#4a90e2' },
  ]);
  const [out] = await ed.addRects([{ x: 13, y: 1, w: 2, h: 1.5, fill: '#44aa55' }]);
  await ed.select([g1, g2]);
  await page.keyboard.press('Control+g');
  const grp = (await sel())[0];
  await page.keyboard.press('Control+Shift+a');
  await ed.frames();
  check(!(await isolated()), 'ST-23: no isolation bar before the double-click');
  const [dx, dy] = await ed.point([7, 1.75]);
  await page.mouse.dblclick(dx, dy);
  await ed.frames();
  await sleep(150);
  const b1 = await bar();
  check(b1 && /Layer 1 > Group/.test(b1.crumb) && b1.button === 'Exit Isolation', `ST-23 ISO-1: a double-click on a group opens the bar "${b1 && b1.crumb}" with Exit Isolation`);
  check(b1 && b1.top >= (await optsBar()) - 1, 'Q9: the bar sits under the tool options bar');
  const faded = await shotAt([14, 1.75]);
  const full = await shotAt([7, 1.75]);
  check(faded[0] !== full[0] || faded[1] !== full[1] || faded[2] !== full[2], 'ISO-2: what is outside the group is drawn faded');
  await ed.click([7, 1.75]);
  check(same(await sel(), [g1]), 'ST-23: a click now picks one member alone');
  await ed.click([14, 1.75]);
  check((await sel()).length === 0, 'ISO-2: what is outside the group cannot be picked');
  // drawing goes into the group
  const before = await insideGroup(grp);
  await page.keyboard.press('m');
  await ed.drag([7, 3.5], [8.5, 4.5]);
  await ed.frames();
  check((await insideGroup(grp)) === before + 1, 'ISO-3: a rectangle drawn while the group is isolated goes into the group');
  check((await ed.state()).undo === 'Rectangle' || /Rect/.test((await ed.state()).undo), `ISO-3: one undo step with its own words (${(await ed.state()).undo})`);
  // Ctrl in a drawing tool is the Selection tool (TOOL-06)
  await ed.click([10, 1.75], { ctrl: true });
  check(same(await sel(), [g2]) && (await ed.state()).tool === 'rect', 'TOOL-06: Ctrl+click with Rectangle active selects the object, Rectangle stays the tool');
  // Esc leaves (the drawing tool has no use for it)
  await page.keyboard.press('Escape');
  await ed.frames();
  check(!(await isolated()), 'ST-97 ISO-5: Esc leaves the group');
  check(same(await sel(), [grp]), 'and the group is selected');
  await page.keyboard.press('v');
  // Object > Isolate Selected Group and the Exit Isolation button
  await ed.menu('Object', 'Isolate Selected Group');
  await ed.frames();
  check(await isolated(), 'D158: Object > Isolate Selected Group enters the group');
  await page.click('.jdv-isolation button');
  await ed.frames();
  check(!(await isolated()), 'ST-97: the Exit Isolation button leaves');
  // double-click on empty canvas leaves
  await ed.select([grp]);
  await ed.menu('Object', 'Isolate Selected Group');
  const [ex, ey] = await ed.point([12, 6]);
  await page.mouse.dblclick(ex, ey);
  await ed.frames();
  check(!(await isolated()), 'ISO-5: a double-click on empty canvas leaves');
  await shotBoth(page, 'pass2-select-isolation').catch(() => {});

  // ---- ST-30 / CM-8: Ctrl in the Selection tool is Direct Selection ----
  await page.keyboard.press('v');
  const [c1] = await ed.addItems([rect(1, 6, 3, 2, '#f2c14e')]);
  await ed.settle();
  await ed.click([2.5, 7]);
  check(same(await sel(), [c1]), 'setup: the yellow part is selected');
  const hint = (await ed.statusText()).hint;
  check(/Ctrl/.test(hint) && hint.length <= 91, `ST-30: the hint names Ctrl (${hint.length} characters)`);
  const steps0 = (await ed.state()).steps;
  await ed.drag([4, 6], [4.5, 5.5], { ctrl: true });
  await ed.frames();
  let st = await ed.state();
  const moved = await ed.item(c1);
  const pts = [moved.subpaths[0].start, ...moved.subpaths[0].segs.map((s) => s.p)];
  check(st.steps === steps0 + 1 && pts.some((p) => near(p[0], 4.5, 0.02) && near(p[1], 5.5, 0.02)) && pts.some((p) => near(p[0], 1, 1e-6) && near(p[1], 6, 1e-6)), 'ST-30: Ctrl+drag on a corner moves that one point, in one undo step');
  await ed.click([2.5, 7]);
  check(Object.keys(await anchorsOf()).length === 0, 'a plain click afterwards puts the points down');

  // ---- ST-31 / SEL-24: Hide / Show Bounding Box ----
  await ed.select([c1]);
  await ed.frames();
  const items = await ed.menuItems('View');
  const bbItem = items.find((i) => /Bounding Box/.test(i.label));
  check(bbItem && bbItem.label === 'Hide Bounding Box' && /Ctrl\+Shift\+B|Shift\+Ctrl\+B/i.test(bbItem.keys.replace(/\s/g, '')), `ST-31: View lists "${bbItem && bbItem.label}" ${bbItem && bbItem.keys}`);
  await page.keyboard.press('Control+Shift+b');
  await ed.frames();
  const hid = await ed.menuItems('View');
  check(hid.find((i) => /Bounding Box/.test(i.label)).label === 'Show Bounding Box', 'ST-31: Shift+Ctrl+B hides the box; the entry now says Show Bounding Box');
  const bb0 = await ed.bounds(c1);
  await ed.drag([3.9, 7.9], [4.9, 8.9]); // near the top right corner, (4, 8)
  const bb1 = await ed.bounds(c1);
  check(near(bb1[2] - bb1[0], bb0[2] - bb0[0], 1e-6) && near(bb1[0], bb0[0] + 1, 0.02), 'ST-31: with the box hidden a drag at the corner moves the part, it does not scale it');
  await page.keyboard.press('Control+Shift+b');
  await ed.frames();
  await ed.run('object.delete', { ids: [c1] });

  // ---- ST-60 GRP: Group Selection ----
  const [n1, n2, n3] = await ed.addRects([
    { x: 1, y: 7, w: 2, h: 1.5, fill: '#e2574a' },
    { x: 4, y: 7, w: 2, h: 1.5, fill: '#4a90e2' },
    { x: 7, y: 7, w: 2, h: 1.5, fill: '#44aa55' },
  ]);
  await ed.select([n1, n2]);
  await page.keyboard.press('Control+g');
  const inner = (await sel())[0];
  await ed.select([inner, n3]);
  await page.keyboard.press('Control+g');
  const outer = (await sel())[0];
  await page.keyboard.press('Control+Shift+a');
  await pickInStrip(page, 'group-select'); // in the Direct Selection group's flyout (Q14)
  check((await ed.state()).tool === 'group-select', 'ST-60: the Group Selection tool is in the tool strip');
  await ed.click([2, 7.75]);
  check(same(await sel(), [n1]), 'ST-60 GRP-1: the first click picks the object inside the groups');
  await sleep(450);
  await ed.click([2, 7.75]);
  check(same(await sel(), [inner]), 'ST-60 GRP-2: the second click on it adds its group');
  await sleep(450);
  await ed.click([2, 7.75]);
  check(same(await sel(), [outer]), 'ST-60: the third takes in the outer group');
  await sleep(450);
  await ed.click([2, 7.75]);
  check(same(await sel(), [outer]), 'ST-60 GRP-3: and it stays at the outermost');
  await ed.click([8, 7.75]);
  check(same(await sel(), [n3]), 'ST-60: another object starts again at the object');
  await ed.click([2, 7.75], { shift: true });
  check((await sel()).length === 2, 'Shift adds');
  await ed.run('object.ungroup', { ids: [outer] }).catch(() => {});

  // ---- ST-61 LAS: the Lasso ----
  await ed.settle();
  const all = await ed.paths();
  const lassoIds = await ed.addItems([rect(12, 7, 1.5, 1.5, '#8e44ad'), rect(15, 7, 1.5, 1.5, '#16a085')]);
  await ed.settle();
  await page.keyboard.press('q');
  check((await ed.state()).tool === 'lasso', 'ST-61: Q is the Lasso');
  // a loop that holds the top right corner of the first and the top left corner of the second
  await ed.stroke([[13.2, 9.3], [15.8, 9.3], [15.8, 8.2], [13.2, 8.2], [13.2, 9.3]]);
  await ed.frames();
  let anchors = await anchorsOf();
  const count = Object.values(anchors).flat().length;
  check(count === 2 && Object.keys(anchors).length === 2, `ST-61 LAS-1: a loop around two points of two parts picks those points (${count})`);
  await ed.stroke([[11.8, 8.2], [12.3, 8.2], [12.3, 8.8], [11.8, 8.8], [11.8, 8.2]], { shift: true }); // the upper left corner of the first
  await ed.frames();
  anchors = await anchorsOf();
  check(Object.values(anchors).flat().length === 3, `LAS-2: Shift adds a third point to the two (${Object.values(anchors).flat().length})`);
  await ed.stroke([[14.7, 8.2], [15.3, 8.2], [15.3, 8.8], [14.7, 8.8], [14.7, 8.2]], { alt: true });
  await ed.frames();
  anchors = await anchorsOf();
  check(Object.values(anchors).flat().length === 2, `LAS-3: Alt takes the point inside the loop out (${Object.values(anchors).flat().length})`);
  await ed.run('object.delete', { ids: lassoIds });

  // ---- ST-92 / ST-93 / ST-95: Select > Same, Reselect, Inverse ----
  await page.keyboard.press('v');
  await ed.run('object.delete', { ids: (await ed.state()).layers.flatMap((l) => l.items.map((i) => i.id)) }); // a clean sheet
  const [f1, f2, f3, f4] = await ed.addRects([
    { x: 1, y: 3, w: 1, h: 1, fill: '#e2574a' },
    { x: 3, y: 3, w: 1, h: 1, fill: '#4a90e2' },
    { x: 5, y: 3, w: 1, h: 1, fill: '#e2574a' },
    { x: 7, y: 3, w: 1, h: 1, fill: '#4a90e2' },
  ]);
  await ed.settle();
  await ed.click([1.5, 3.5]);
  await ed.menu('Select', 'Fill Color', 'Same');
  await ed.frames();
  check(same([...(await sel())].sort(), [f1, f3].sort()), 'ST-95 MNU-7: Select > Same > Fill Color picks the parts with the same fill');
  await ed.click([3.5, 3.5]);
  await ed.click([12, 6]);
  check((await sel()).length === 0, 'setup: clicked away');
  await page.keyboard.press('Control+6');
  await ed.frames();
  check(same([...(await sel())].sort(), [f1, f3].sort()), 'ST-92 MNU-4: Reselect (Ctrl+6) makes the last Select-menu choice again');
  await ed.menu('Select', 'Inverse');
  await ed.frames();
  check((await sel()).includes(f2) && (await sel()).includes(f4) && !(await sel()).includes(f1), 'ST-93: Inverse takes the others');

  // ---- CM-11 / ST-29: the numbers a drag gives the INFO panel ----
  await ed.select([f2]);
  await page.evaluate(() => { window.__live = []; window.jdvector.app.on('liveinfo', (info) => window.__live.push(info ? JSON.parse(JSON.stringify(info)) : null)); });
  await ed.drag([3.5, 3.5], [4.5, 4.5], { steps: 5 });
  const live = await page.evaluate(() => window.__live);
  check(live.length >= 3 && live.slice(0, -1).some((l) => l && l.kind === 'move' && near(l.dx, 1, 0.05)) && live.at(-1) === null, `CM-11 ST-29: a drag sends the distance on every move and null when it ends (${live.length} events)`);

  noErrors(errors);
} finally {
  await ed.close();
}
