// Pass 2 · P2C, in the real page with the real mouse and keyboard: the ten Pathfinder buttons on two and three overlapping shapes (AT-80..87),
// the Shape Builder (AT-70..79: hover, click, drag, Alt, Shift box, Esc, options), Outline Stroke, Expand and the fill rule (AT-100..103,
// AT-113) and W3, the slotted plate, to DXF read back by ezdxf (test/oracle/dxf_check.py): the slot is 2 LINE + 2 ARC, the corners ARCs.
// Areas are computed here from the paths the page holds (shoelace plus the circular segment of every arc) against textbook formulas.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startEditor, check, noErrors, shotBoth, near, nearBox, fmtBox, poly } from './helpers/editor.mjs';
import { ROOT } from './lib.mjs';

const PI = Math.PI;
const OUT = path.join(ROOT, 'scratch', 'pass2-builder-check');
fs.mkdirSync(OUT, { recursive: true });

// ------------------------------------------------------------------------------------------------------------------ oracles
const area = (sp) => {
  let a = 0;
  let p0 = sp.start;
  for (const s of sp.segs) {
    a += (p0[0] * s.p[1] - s.p[0] * p0[1]) / 2;
    if (s.k === 'A') {
      const th = 4 * Math.atan(s.b);
      const chord = Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
      const r = chord / (2 * Math.sin(Math.abs(th) / 2));
      a += (r * r * (th - Math.sin(th))) / 2;
    } else if (s.k !== 'L') throw new Error(`FAIL: a ${s.k} segment where only lines and arcs belong`);
    p0 = s.p;
  }
  return a;
};
const areaOf = (p) => p.subpaths.reduce((t, sp) => t + area(sp), 0);
const lens = (r, d) => 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);
const kinds = (p) => p.subpaths.map((sp) => sp.segs.map((s) => s.k).join('')).join('|');
const onlyArcs = (p) => p.subpaths.every((sp) => sp.segs.every((s) => s.k === 'A'));
const sortedKinds = (sp) => [...sp.segs.map((s) => s.k)].sort().join('');
const isPaper = (px) => px[0] > 245 && px[1] > 245 && px[2] > 245;
const colorOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const closeTo = (px, hex, e = 12) => colorOf(hex).every((v, i) => Math.abs(px[i] - v) <= e);
const eps = 1e-6; // arcs recovered by the boolean engine are exact to about 1e-8

const ed = await startEditor({ fakeHost: {} });
const { page, errors, host } = ed;

const style = (fill, stroke = '#222222', width = 1 / 72) => ({ fill: fill ? { color: fill } : null, stroke: stroke ? { color: stroke, width } : null });
const circ = (cx, cy, r, fill = '#e2574a', stroke = '#222222') => ({ type: 'path', shape: { kind: 'ellipse', cx, cy, rx: r, ry: r, rot: 0 }, style: style(fill, stroke) });
const roundRect = (x, y, w, h, r, fill = '#4a90e2', stroke = '#222222') => ({ type: 'path', shape: { kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r, rot: 0 }, style: style(fill, stroke) });
const clear = async () => {
  const st = await ed.state();
  const ids = st.layers.flatMap((l) => l.items.map((i) => i.id));
  if (ids.length) await ed.run('object.delete', { ids });
  await page.evaluate(() => window.jdvector.app.deselect());
};
const btn = (op) => page.locator(`section[data-panel="pathfinder"] button[data-op="${op}"]`);
const press = async (op) => {
  await btn(op).click();
  await ed.frames();
};
const topLevel = async () => (await ed.state()).layers.flatMap((l) => l.items);
const groupPaths = async () => {
  const items = await topLevel();
  const g = items.find((i) => i.type === 'group');
  return g ? Promise.all(g.items.map((i) => ed.item(i.id))) : [];
};
const pixelAt = async (pt) => {
  await page.evaluate(() => window.jdvector.app.deselect());
  await page.mouse.move(5, 5);
  await ed.frames();
  return ed.pixel(pt);
};
const toolButton = page.locator('.jdv-tool[data-tool="shapebuilder"]');

try {
  await page.evaluate(() => window.jdvector.app.setPrefs({ smartGuides: false, snapPoints: false, snapping: false }));

  // ================================================================ Pathfinder: the panel and the ten buttons
  const panel = page.locator('section[data-panel="pathfinder"]');
  const [a1, b1] = await ed.addItems([circ(4, 4, 1, '#e2574a', '#111111'), circ(5, 4, 1, '#4a90e2', '#333333')]);
  await ed.select([a1]);
  check((await btn('divide').isDisabled()) && (await btn('unite').isDisabled()) && /Select two or more shapes/.test(await panel.locator('.jdv-note').textContent()),
    'AT-80: one shape selected, every Pathfinder button is greyed out and the note says to select two or more');
  check((await panel.locator('.jdv-psec').allTextContents()).join() === 'Shape Modes,Pathfinders', 'PF panel: two sections, Shape Modes and Pathfinders (per the checklist, Q6)');
  await ed.select([a1, b1]);
  const L = lens(1, 1);

  // the four shape modes, each on two overlapping circles: areas, arcs, one step, the look of the front (or back) shape
  const modes = [
    ['unite', 'Unite', 2 * PI - L, '#4a90e2'],
    ['minusFront', 'Minus front', PI - L, '#e2574a'],
    ['intersect', 'Intersect', L, '#4a90e2'],
    ['exclude', 'Exclude', 2 * PI - 2 * L, '#4a90e2'],
  ];
  for (const [op, label, want, fill] of modes) {
    await ed.select([a1, b1]);
    const before = (await ed.state()).steps;
    await press(op);
    const st = await ed.state();
    const ps = await ed.paths();
    check(st.steps === before + 1 && st.undo === label && ps.length === 1 && st.selection.length === 1, `PF ${op}: one step "${label}", one path, selected`);
    check(near(areaOf(ps[0]), want, eps) && onlyArcs(ps[0]) && ps[0].style.fill.color === fill, `PF ${op}: area ${areaOf(ps[0]).toFixed(6)} is ${want.toFixed(6)}, only true arcs (${kinds(ps[0])}), look ${ps[0].style.fill.color}`);
    await page.keyboard.press('Control+z');
    check((await ed.paths()).length === 2 && (await ed.paths()).every((p) => p.shape?.kind === 'ellipse'), `PF ${op}: undo gives both circles back as live shapes`);
  }

  // Divide: three pieces, grouped, each with fill and stroke of its own (AT-85)
  await ed.select([a1, b1]);
  await press('divide');
  let st = await ed.state();
  let top = await topLevel();
  check(st.undo === 'Divide' && top.length === 1 && top[0].type === 'group' && top[0].items.length === 3 && st.selection.join() === top[0].id, 'AT-85 Divide: ONE step, one group of three pieces, the group selected');
  let pieces = await groupPaths();
  const piece = (fn) => pieces.find(fn);
  const lensPiece = piece((p) => near(areaOf(p), L, eps));
  check(!!lensPiece && lensPiece.style.fill.color === '#4a90e2' && lensPiece.style.stroke.color === '#333333', 'AT-85 Divide: the lens has the front circle\'s fill and stroke');
  check(pieces.filter((p) => near(areaOf(p), PI - L, eps)).length === 2 && pieces.every((p) => onlyArcs(p) && p.style.stroke && p.style.fill), 'AT-85 Divide: two crescents, every piece has a fill and a stroke, all edges arcs');
  await page.keyboard.press('Control+z');

  // Trim (AT-85): hidden parts cut away, strokes removed, no merging
  await ed.select([a1, b1]);
  await press('trim');
  let ps = await ed.paths();
  const back = ps.find((p) => p.style.fill.color === '#e2574a');
  const front = ps.find((p) => p.style.fill.color === '#4a90e2');
  check((await ed.state()).undo === 'Trim' && ps.length === 2 && ps.every((p) => p.style.stroke === null && onlyArcs(p)), 'AT-85 Trim: one step "Trim", two paths, strokes removed');
  check(near(areaOf(back), PI - L, eps) && near(areaOf(front), PI, eps), 'AT-85 Trim: the back circle lost what the front one hides, the front one is whole');
  await page.keyboard.press('Control+z');

  // Crop: the top shape cuts the rest to its outline and is itself removed
  await ed.select([a1, b1]);
  await press('crop');
  ps = await ed.paths();
  check((await ed.state()).undo === 'Crop' && ps.length === 1 && near(areaOf(ps[0]), L, eps) && ps[0].style.fill.color === '#e2574a', 'AT-85 Crop: only what is inside the top shape is kept, with the back circle\'s look');
  await page.keyboard.press('Control+z');

  // Outline: the edges become open lines in the fill colors, no fills
  await ed.select([a1, b1]);
  await press('outline');
  top = await topLevel();
  pieces = await groupPaths();
  check((await ed.state()).undo === 'Outline' && top.length === 1 && top[0].type === 'group' && pieces.length === 4, 'AT-85 Outline: ONE step, a group of four edge pieces (each circle cut in two arcs)');
  const arcLen = (p) => p.subpaths.reduce((t, sp) => t + sp.segs.reduce((u, g, i) => {
    const p0 = i ? sp.segs[i - 1].p : sp.start;
    const th = 4 * Math.atan(g.b);
    return u + Math.abs(th) * (Math.hypot(g.p[0] - p0[0], g.p[1] - p0[1]) / (2 * Math.sin(Math.abs(th) / 2)));
  }, 0), 0);
  const lengthOf = (color) => pieces.filter((p) => p.style.stroke.color === color).reduce((t, p) => t + arcLen(p), 0);
  check(pieces.every((p) => p.style.fill === null && p.style.stroke && p.subpaths.every((sp) => !sp.closed && sp.segs.every((g) => g.k === 'A'))) &&
    pieces.map((p) => p.style.stroke.color).sort().join() === ['#4a90e2', '#4a90e2', '#e2574a', '#e2574a'].join(), 'AT-85 Outline: strokes in the colors of the fills, no fills, every edge an open arc');
  check(near(lengthOf('#e2574a'), 2 * PI, 1e-6) && near(lengthOf('#4a90e2'), 2 * PI, 1e-6), 'AT-85 Outline: each circle\'s two pieces add up to its whole circumference');
  await page.keyboard.press('Control+z');

  // Minus Back keeps the FRONT shape's look (AT-85)
  await ed.select([a1, b1]);
  await press('minusBack');
  ps = await ed.paths();
  check((await ed.state()).undo === 'Minus back' && ps.length === 1 && near(areaOf(ps[0]), PI - L, eps) && ps[0].style.fill.color === '#4a90e2' && onlyArcs(ps[0]), 'AT-85 Minus Back: the front circle less the one behind it, with the FRONT shape\'s look');
  await page.keyboard.press('Control+z');

  // Merge with three circles: the two blue ones that touch become one
  await clear();
  const [ma, mb, mc] = await ed.addItems([circ(4, 4, 1, '#e2574a'), circ(5, 4, 1, '#4a90e2'), circ(4.5, 4.8, 1, '#4a90e2')]);
  await ed.select([ma, mb, mc]);
  await press('merge');
  ps = await ed.paths();
  const blue = ps.find((p) => p.style.fill.color === '#4a90e2');
  check((await ed.state()).undo === 'Merge' && ps.length === 2 && near(areaOf(blue), 2 * PI - lens(1, Math.hypot(0.5, 0.8)), eps) && blue.subpaths.length === 1,
    'AT-85 Merge: pieces of the same fill that touch become one (the two blue circles are one outline), the red one stays apart');
  await page.keyboard.press('Control+z');

  // Divide with three circles: seven pieces that tile the union
  await ed.select([ma, mb, mc]);
  await press('divide');
  pieces = await groupPaths();
  const tiled = pieces.reduce((t, p) => t + areaOf(p), 0);
  await page.keyboard.press('Control+z');
  await ed.select([ma, mb, mc]);
  await press('unite');
  const uni = areaOf((await ed.paths())[0]);
  check(pieces.length === 7 && near(tiled, uni, 1e-6) && pieces.every(onlyArcs), `PF Divide: three circles make seven pieces (${pieces.length}) that tile the union (${tiled.toFixed(6)} against ${uni.toFixed(6)})`);
  await page.keyboard.press('Control+z');

  // Exclude on three circles (AT-84): covered by one or three filled, covered by two empty
  await ed.select([ma, mb, mc]);
  await press('exclude');
  const ex = await ed.paths();
  check(ex.length === 1, 'AT-84: Exclude of three circles gives one path');
  const probes = [['one circle', [3.3, 3.9], true], ['two circles', [4.5, 3.3], false], ['three circles', [4.5, 4.4], true], ['outside', [8, 7], false]];
  for (const [what, pt, filled] of probes) {
    const px = await pixelAt(pt);
    check(isPaper(px) === !filled, `AT-84: a point covered by ${what} is ${filled ? 'filled' : 'empty'} (${px.slice(0, 3)})`);
  }
  await page.keyboard.press('Control+z');

  // AT-82: a rounded plate and four circles in front, Minus Front
  await clear();
  const plateAndHoles = [roundRect(1, 1, 8, 5, 0.5, '#e2574a'), circ(2.5, 2.5, 0.4, '#4a90e2'), circ(7.5, 2.5, 0.4, '#4a90e2'), circ(2.5, 4.5, 0.4, '#4a90e2'), circ(7.5, 4.5, 0.4, '#4a90e2')];
  const ph = await ed.addItems(plateAndHoles);
  await ed.select(ph);
  await press('minusFront');
  ps = await ed.paths();
  check(ps.length === 1 && ps[0].subpaths.length === 5 && ps[0].style.fill.color === '#e2574a' && near(areaOf(ps[0]), 8 * 5 - (4 - PI) * 0.25 - 4 * PI * 0.16, eps), 'AT-82: a rounded plate and four circles in front, Minus Front: ONE path, the plate\'s look, 5 loops');
  check(ps[0].subpaths.filter((sp) => sp.segs.length === 2 && sp.segs.every((s) => s.k === 'A')).length === 4 && ps[0].subpaths.some((sp) => sortedKinds(sp) === 'AAAALLLL'), 'AT-82: four of the loops are circles of two arcs, the plate keeps its four corner arcs');
  await page.keyboard.press('Control+z');

  // a refusal and the menu (AT-83, AT-87)
  await clear();
  const [f1, f2] = await ed.addItems([circ(2, 2, 0.5), circ(7, 5, 0.5, '#4a90e2')]);
  await ed.select([f1, f2]);
  let before = (await ed.state()).steps;
  await press('intersect');
  check((await ed.toasts()).some((t) => t.kind.includes('error') && t.text === 'The shapes do not overlap') && (await ed.state()).steps === before, 'AT-83: Intersect on shapes that do not overlap: the error message "The shapes do not overlap", nothing changes');
  await ed.select([f1, f2]);
  const labels = [['pathfinder.unite', 'Unite'], ['pathfinder.minusFront', 'Minus Front'], ['pathfinder.intersect', 'Intersect'], ['pathfinder.exclude', 'Exclude'], ['pathfinder.divide', 'Divide'], ['pathfinder.trim', 'Trim'], ['pathfinder.merge', 'Merge'], ['pathfinder.crop', 'Crop'], ['pathfinder.outline', 'Outline'], ['pathfinder.minusBack', 'Minus Back']];
  const pf = await ed.menuItems('Object', 'Pathfinder');
  check(pf.map((i) => i.label).join() === labels.map((l) => l[1]).join() && pf.every((i) => !i.disabled), 'AT-87: Object > Pathfinder lists the same ten as the panel, in the same order');
  const titles = await panel.locator('.jdv-srow button.jdv-iconbtn').evaluateAll((b) => b.map((x) => x.title));
  check(titles.join() === labels.map((l) => l[1]).join(), 'AT-87: the panel buttons carry the same names');
  await ed.menu('Object', 'pathfinder.divide', 'Pathfinder');
  check((await ed.state()).undo === 'Divide' && (await topLevel()).length === 1, 'AT-87: Object > Pathfinder > Divide does what the button does');
  await page.keyboard.press('Control+z');
  await btn('trim').hover();
  check(/^Trim: /.test(await panel.locator('.jdv-note').textContent()), 'pointing at a button says what it does');
  console.log('shots', await shotBoth(page, 'jdvector-pathfinder-ten'));

  // ================================================================ the Shape Builder
  await clear();
  const [sa, sb] = await ed.addItems([circ(4, 4, 1, '#e2574a'), circ(5, 4, 1, '#4a90e2')]);
  await ed.select([sa, sb]);
  await page.keyboard.press('Shift+M');
  let t = await ed.tool();
  check(t.id === 'shapebuilder' && /Alt to delete/.test(t.hint) && t.hint.length <= 91, `AT-70: Shift+M picks the Shape Builder, the status bar names the gestures: "${t.hint}"`);
  check((await toolButton.getAttribute('title')).split('\n')[0] === 'Shape Builder (Shift+M)', 'AT-16: the strip button says "Shape Builder (Shift+M)"');
  const cursorMerge = t.cursor;
  check(!!cursorMerge && cursorMerge !== 'default', 'AT-70: the cursor is the merge (plus) cursor');

  // hover (AT-71): the face under the pointer is tinted, the others are not
  await page.mouse.move(5, 5);
  await ed.frames();
  const lensBefore = await ed.pixel([4.5, 4]);
  const crescentBefore = await ed.pixel([3.4, 4]);
  await ed.moveTo([4.5, 4]);
  await ed.frames();
  const lensHover = await ed.pixel([4.5, 4]);
  const crescentHover = await ed.pixel([3.4, 4]);
  const differs = (p, q) => p.slice(0, 3).some((v, i) => Math.abs(v - q[i]) > 6);
  check(differs(lensBefore, lensHover) && !differs(crescentBefore, crescentHover), `AT-71: hovering the overlap tints it (${lensBefore.slice(0, 3)} to ${lensHover.slice(0, 3)}) and no other region`);
  await ed.moveTo([3.4, 4]);
  await ed.frames();
  check(differs(crescentBefore, await ed.pixel([3.4, 4])) && !differs(lensBefore, await ed.pixel([4.5, 4])), 'AT-71: moving to circle A\'s own region tints that one instead');
  console.log('shots', await shotBoth(page, 'jdvector-shapebuilder-hover'));

  // click the overlap (AT-73)
  let steps = (await ed.state()).steps;
  await ed.click([4.5, 4]);
  st = await ed.state();
  ps = await ed.paths();
  check(st.steps === steps + 1 && st.undo === 'Shape builder' && ps.length === 3, 'AT-73: clicking the overlap alone is ONE step "Shape builder" and makes three regions');
  const areas = ps.map(areaOf).sort((x, y) => x - y);
  check(near(areas[0], L, eps) && near(areas[1], PI - L, eps) && near(areas[2], PI - L, eps) && ps.every(onlyArcs), 'AT-73: the lens and two crescents, true arcs only');
  check(ps.find((p) => near(areaOf(p), L, eps)).style.fill.color === '#4a90e2', 'AT-73: the lens looks like the front shape where it was clicked');
  await page.keyboard.press('Control+z');
  check((await ed.paths()).length === 2, 'AT-73: undo is one step back');

  // drag from A's own region through the overlap into B's own region (AT-72)
  await ed.select([sa, sb]);
  steps = (await ed.state()).steps;
  await ed.drag([3.4, 4], [5.6, 4]);
  st = await ed.state();
  ps = await ed.paths();
  check(st.steps === steps + 1 && st.undo === 'Shape builder' && ps.length === 1, 'AT-72: a drag from A\'s region across the overlap into B\'s region: ONE path, ONE step');
  check(near(areaOf(ps[0]), 2 * PI - L, eps) && onlyArcs(ps[0]) && ps[0].style.fill.color === '#e2574a' && ps[0].subpaths.length === 1, `AT-72: the union (area ${areaOf(ps[0]).toFixed(6)}), true arcs, the look of A where the drag started`);
  check(st.selection.join() === ps[0].id, 'AT-72: the new path is selected');
  await page.keyboard.press('Control+z');

  // the drag that starts in B takes B's look
  await ed.select([sa, sb]);
  await ed.drag([5.6, 4], [3.4, 4]);
  ps = await ed.paths();
  check(ps.length === 1 && ps[0].style.fill.color === '#4a90e2', 'SB: dragging the other way takes the look of B, where the drag started');
  await page.keyboard.press('Control+z');

  // a drag over two of the three regions merges those two only
  await ed.select([sa, sb]);
  await ed.drag([3.4, 4], [4.5, 4]);
  ps = await ed.paths();
  check(ps.length === 2 && ps.map(areaOf).sort((x, y) => x - y).every((v, i) => near(v, [PI - L, PI][i], eps)), 'SB: a drag over A\'s region and the overlap makes circle A whole again, B keeps only its own region');
  await page.keyboard.press('Control+z');

  // Alt: delete (AT-74, AT-75)
  await ed.select([sa, sb]);
  await page.keyboard.down('Alt');
  await ed.moveTo([4.6, 4.05]);
  await ed.frames();
  const cursorDel = (await ed.tool()).cursor;
  check(cursorDel && cursorDel !== cursorMerge, 'AT-74: holding Alt changes the cursor to the minus (delete) cursor');
  await page.keyboard.up('Alt');
  steps = (await ed.state()).steps;
  await ed.click([4.5, 4], { alt: true });
  ps = await ed.paths();
  check((await ed.state()).steps === steps + 1 && ps.length === 2 && ps.every((p) => near(areaOf(p), PI - L, eps) && onlyArcs(p)), 'AT-74: Alt+click on the overlap deletes it from both circles: two crescents, one step');
  check(ps.map((p) => p.id).sort().join() === [sa, sb].sort().join(), 'AT-74: the circles keep their places (the same two paths)');
  await page.keyboard.press('Control+z');
  await ed.select([sa, sb]);
  steps = (await ed.state()).steps;
  await ed.drag([3.4, 4], [4.5, 4], { alt: true });
  ps = await ed.paths();
  check((await ed.state()).steps === steps + 1 && ps.length === 1 && near(areaOf(ps[0]), PI - L, eps), 'AT-75: Alt+drag across two regions deletes both in ONE step (circle A is gone, B is a crescent)');
  await page.keyboard.press('Control+z');

  // Shift + drag a box (AT-76)
  await ed.select([sa, sb]);
  steps = (await ed.state()).steps;
  await ed.drag([3.2, 3.6], [4.5, 4.4], { shift: true });
  ps = await ed.paths();
  check((await ed.state()).steps === steps + 1 && ps.length === 2 && ps.map(areaOf).sort((x, y) => x - y).every((v, i) => near(v, [PI - L, PI][i], eps)), 'AT-76: Shift+drag a box merges every region it touches (A\'s region and the overlap), one step');
  await page.keyboard.press('Control+z');

  // Esc during a drag changes nothing (AT-77); a click on nothing does nothing
  await ed.select([sa, sb]);
  steps = (await ed.state()).steps;
  await ed.drag([3.4, 4], [5.6, 4], { hold: true });
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-shapebuilder-drag'));
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await ed.frames();
  check((await ed.state()).steps === steps && (await ed.paths()).length === 2, 'AT-77: Esc during a drag changes nothing');
  await ed.click([8, 7]);
  check((await ed.state()).steps === steps && (await ed.paths()).length === 2, 'SB: a click on empty paper does nothing');

  // options (AT-78)
  await toolButton.dblclick();
  await ed.waitDialog('SHAPE BUILDER TOOL OPTIONS');
  const dlg = await ed.dialog();
  check(/Consider open filled paths as closed/.test(dlg.text) && /Show the drag path/.test(dlg.text) && dlg.buttons.join() === 'OK,Cancel', 'AT-78: a double click on the strip button opens SHAPE BUILDER TOOL OPTIONS with its check boxes');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();

  // fewer than two shapes: the status bar says what to do
  await ed.select([sa]);
  await ed.frames();
  check(/Select two or more overlapping shapes first/.test((await ed.tool()).hint), 'SB: with one shape selected the status bar says to select two or more');
  await page.keyboard.press('v');
  await ed.select([sa, sb]);

  // ================================================================ Outline Stroke, Expand, the fill rule
  await clear();
  const [line] = await ed.addItems([poly([[1, 1], [3, 1]], { extra: { style: { fill: null, stroke: { color: '#0000ff', width: 0.5, cap: 'round', join: 'round' } } } })]);
  await ed.select([line]);
  check((await ed.menuItems('Object', 'Path')).some((i) => i.label === 'Outline Stroke' && !i.disabled), 'OS: Object > Path > Outline Stroke is there and can be used on a stroked line');
  steps = (await ed.state()).steps;
  await ed.menu('Object', 'path.outlineStroke', 'Path');
  st = await ed.state();
  ps = await ed.paths();
  check(st.steps === steps + 1 && st.undo === 'Outline stroke' && ps.length === 1, 'AT-100: Outline Stroke is ONE step "Outline stroke", one path');
  check(nearBox(await ed.bounds(ps[0].id), [0.75, 0.75, 3.25, 1.25], 1e-6) && ps[0].subpaths.length === 1 && sortedKinds(ps[0].subpaths[0]) === 'AALL' && ps[0].style.stroke === null && ps[0].style.fill.color === '#0000ff',
    `AT-100: a 1/2" round-capped line becomes one closed path of 2 lines and 2 arcs (${kinds(ps[0])}), box ${fmtBox(await ed.bounds(ps[0].id))}, no stroke, the old stroke color as the fill`);
  check(near(areaOf(ps[0]), 2 * 0.5 + PI * 0.0625, eps), 'AT-100: its area is the slot\'s, 2 x 1/2 plus a full circle of radius 1/4');
  await page.keyboard.press('Control+z');

  // a filled rectangle with a 4 pt stroke: the fill and a frame, grouped (AT-101)
  await clear();
  const [fr] = await ed.addItems([{ type: 'path', subpaths: [{ closed: true, start: [1, 1], segs: [{ k: 'L', p: [5, 1] }, { k: 'L', p: [5, 3] }, { k: 'L', p: [1, 3] }, { k: 'L', p: [1, 1] }] }], style: style('#4a90e2', '#112233', 4 / 72) }]);
  await ed.select([fr]);
  await ed.menu('Object', 'path.outlineStroke', 'Path');
  top = await topLevel();
  pieces = await groupPaths();
  const w = 4 / 72;
  check(top.length === 1 && top[0].type === 'group' && pieces.length === 2 && pieces[0].style.fill.color === '#4a90e2' && pieces[0].style.stroke === null, 'AT-101: a rectangle with a fill and a 4 pt stroke becomes a group: the fill path, then the stroke path');
  check(pieces[1].subpaths.length === 2 && pieces[1].style.fill.color === '#112233' && near(areaOf(pieces[1]), (4 + w) * (2 + w) - (4 - w) * (2 - w), eps), 'AT-101: the stroke path is a frame (outer and inner loop) filled with the old stroke color, its area exact');
  await page.keyboard.press('Control+z');

  // Expand… (AT-102) on a live rounded rectangle with a stroke; Expand Appearance does not exist (AT-103)
  await clear();
  const [live] = await ed.addItems([roundRect(1, 1, 4, 2, 0.25, '#4a90e2', '#000000')]);
  await ed.select([live]);
  const objMenu = await ed.menuItems('Object');
  check(objMenu.some((i) => i.label === 'Expand…' && !i.disabled) && !objMenu.some((i) => /Expand Appearance/.test(i.label)), 'AT-103: Object > Expand… is there; there is no Expand Appearance (nothing in the program has an effect to expand)');
  await ed.menu('Object', 'object.expand');
  await ed.waitDialog('EXPAND');
  let d = await ed.dialog();
  check(/Object/.test(d.text) && /Stroke/.test(d.text) && d.buttons.join() === 'OK,Cancel', 'AT-102: Object > Expand… opens EXPAND with Object and Stroke (both apply to a live shape with a stroke)');
  const dlgChecks = page.locator('.jdv-shade').last().locator('label.jdv-chk');
  await dlgChecks.filter({ hasText: /^Stroke$/ }).locator('input').uncheck();
  steps = (await ed.state()).steps;
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  let item = await ed.item(live);
  check((await ed.state()).steps === steps + 1 && (await ed.state()).undo === 'Expand' && item.shape === null && item.style.stroke?.color === '#000000' && item.subpaths.length === 1, 'AT-102: with Object checked the shape becomes a plain path (the stroke is still a stroke), one step "Expand"');
  await page.keyboard.press('Control+z');
  await ed.select([live]);
  await ed.menu('Object', 'object.expand');
  await ed.waitDialog('EXPAND');
  await dlgChecks.filter({ hasText: /^Object$/ }).locator('input').uncheck();
  await dlgChecks.filter({ hasText: /^Stroke$/ }).locator('input').check();
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  top = await topLevel();
  check(top.length === 1 && top[0].type === 'group' && (await groupPaths()).every((p) => p.shape?.kind === 'rect' || p.style.stroke === null), 'AT-102: with Stroke checked the stroke is outlined (a group of the fill and the frame)');
  await page.keyboard.press('Control+z');
  await ed.select([live]);
  await ed.menu('Object', 'object.expand');
  await ed.waitDialog('EXPAND');
  await dlgChecks.filter({ hasText: /^Object$/ }).locator('input').uncheck();
  await dlgChecks.filter({ hasText: /^Stroke$/ }).locator('input').uncheck();
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /Choose what to expand/.test(d.error), `AT-102: with nothing ticked OK says so on the dialog's error line: "${d?.error}"`);
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();

  // the fill rule of a compound path (AT-113): the check marks and the change
  await clear();
  const [sq, ci] = await ed.addItems([{ type: 'path', subpaths: [{ closed: true, start: [1, 1], segs: [{ k: 'L', p: [5, 1] }, { k: 'L', p: [5, 5] }, { k: 'L', p: [1, 5] }, { k: 'L', p: [1, 1] }] }], style: style('#e2574a') }, circ(3, 3, 1, '#4a90e2')]);
  await ed.select([sq, ci]);
  await page.keyboard.press('Control+8');
  const cp = (await ed.paths())[0];
  const fillMenu = async () => (await ed.menuItems('Object', 'Compound Path')).filter((i) => /Fill Rule/.test(i.label));
  let fm = await fillMenu();
  check(cp.fillRule === 'evenodd' && fm.map((i) => `${i.label}:${i.checked}`).join() === 'Non-Zero Fill Rule:false,Even-Odd Fill Rule:true', `AT-113: Object > Compound Path shows the rule in use (${fm.map((i) => `${i.label}:${i.checked}`).join(', ')})`);
  check(isPaper(await pixelAt([3, 3])), 'AT-110: the circle is a hole in the compound (a point inside it is not filled)');
  await ed.select([cp.id]);
  await ed.menu('Object', 'path.fillNonzero', 'Compound Path');
  fm = await fillMenu();
  check((await ed.state()).undo === 'Non-zero fill rule' && fm.map((i) => `${i.label}:${i.checked}`).join() === 'Non-Zero Fill Rule:true,Even-Odd Fill Rule:false', 'AT-113: choosing Non-Zero Fill Rule changes it (one step), and the check mark moves');
  check(!isPaper(await pixelAt([3, 3])), 'AT-113: loops that run the same way have no hole under the non-zero rule');
  await ed.select([cp.id]);
  await page.keyboard.press('Control+z');
  await ed.select([cp.id]);
  await page.keyboard.press('Control+z');

  // ================================================================ W3: the slotted plate, to DXF
  const dxfOf = async (name) => {
    await ed.menu('File', 'file.exportDxf', 'Export');
    await ed.waitDialog('EXPORT DXF');
    await host.next({ save: [`C:\\Out\\${name}.dxf`] });
    await page.keyboard.press('Enter');
    await ed.waitDialog('DXF REPORT');
    await page.keyboard.press('Enter');
    await ed.waitNoDialog();
    const bytes = await host.file(`C:\\Out\\${name}.dxf`);
    if (!bytes) throw new Error(`FAIL: nothing was written to C:\\Out\\${name}.dxf`);
    const file = path.join(OUT, `${name}.dxf`);
    fs.writeFileSync(file, bytes);
    const r = spawnSync('python3', ['-I', path.join(ROOT, 'test/oracle/dxf_check.py'), file], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) throw new Error(`FAIL: dxf_check.py: ${r.stderr}`);
    return JSON.parse(r.stdout)[file];
  };
  const count = (info) => info.entities.reduce((m, e) => ((m[e.type] = (m[e.type] || 0) + 1), m), {});
  const radii = (info, r) => info.entities.filter((e) => e.type === 'ARC' && Math.abs(e.segments[0].r - r) < 1e-6).length;

  // way 1: a round-capped line, Outline Stroke, Minus Front
  await clear();
  const [plate, wire] = await ed.addItems([roundRect(0.5, 1, 10, 6, 0.5, '#e2574a'), poly([[4, 4], [7, 4]], { extra: { style: { fill: null, stroke: { color: '#0000ff', width: 0.5, cap: 'round', join: 'round' } } } })]);
  await ed.select([wire]);
  await ed.menu('Object', 'path.outlineStroke', 'Path');
  const slot = (await ed.state()).selection[0];
  check(sortedKinds((await ed.item(slot)).subpaths[0]) === 'AALL' && nearBox(await ed.bounds(slot), [3.75, 3.75, 7.25, 4.25], 1e-6), 'W3: the 3 x 1/2 slot is made by Outline Stroke of a round-capped line: 2 lines and 2 arcs');
  await ed.select([plate, slot]);
  await press('minusFront');
  ps = await ed.paths();
  check(ps.length === 1 && ps[0].subpaths.length === 2 && ps[0].style.fill.color === '#e2574a' && near(areaOf(ps[0]), 60 - (4 - PI) * 0.25 - (3 * 0.5 + PI * 0.0625), eps), 'W3: Minus Front leaves ONE compound path with the slot hole, the plate\'s look, area exact');
  console.log('shots', await shotBoth(page, 'jdvector-w3-slotted-plate'));
  let info = await dxfOf('w3-minus-front');
  check(info.ok && info.audit_errors.length === 0 && info.insunits === 1, 'W3: ezdxf reads the DXF, inches, no audit errors');
  let counts = count(info);
  check(counts.LINE === 6 && counts.ARC === 6 && Object.keys(counts).length === 2, `W3: plate 4 LINE + 4 ARC, slot 2 LINE + 2 ARC, nothing else (no polylines): ${JSON.stringify(counts)}`);
  check(radii(info, 0.25) === 2 && radii(info, 0.5) === 4, 'W3: the slot ends are two arcs of radius 1/4, the plate corners four arcs of radius 1/2');
  check(nearBox([...info.extmin, ...info.extmax].map((v) => Math.round(v * 1e4) / 1e4), [0.5, 1, 10.5, 7], 0.01), `W3: the extents are the plate's: ${fmtBox([...info.extmin, ...info.extmax])}`);
  await page.keyboard.press('Control+z');

  // way 2: the Shape Builder, Alt+click on a slot-shaped rectangle on the plate (AT-79)
  await clear();
  const [plate2, slot2] = await ed.addItems([roundRect(0.5, 1, 10, 6, 0.5, '#e2574a'), roundRect(3.5, 3.75, 3, 0.5, 0.25, '#4a90e2')]);
  await ed.select([plate2, slot2]);
  await page.keyboard.press('Shift+M');
  steps = (await ed.state()).steps;
  await ed.click([5, 4], { alt: true });
  ps = await ed.paths();
  check((await ed.state()).steps === steps + 1 && (await ed.state()).undo === 'Shape builder' && ps.length === 1 && ps[0].subpaths.length === 2, 'AT-79: Alt+click on the slot leaves ONE path with a slot hole, in one step "Shape builder"');
  const hole = ps[0].subpaths.find((sp) => sp.segs.length === 4);
  check(!!hole && hole.segs.filter((s) => s.k === 'A').length === 2 && hole.segs.filter((s) => s.k === 'L').length === 2, `AT-79: the slot's end arcs are still A segments (${hole && hole.segs.map((s) => s.k).join('')})`);
  info = await dxfOf('w3-shape-builder');
  counts = count(info);
  check(info.ok && info.audit_errors.length === 0 && counts.LINE === 6 && counts.ARC === 6 && Object.keys(counts).length === 2 && radii(info, 0.25) === 2 && radii(info, 0.5) === 4, `W3 by the Shape Builder: the same DXF, 6 LINE + 6 ARC, the slot ends r 1/4, the corners r 1/2: ${JSON.stringify(counts)}`);
  await page.keyboard.press('v');

  noErrors(errors);
} finally {
  await ed.close();
}
