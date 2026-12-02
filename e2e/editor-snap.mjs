// Snapping and smart guides, with the real mouse and keyboard (the Pen, the shape tools and Direct Selection have their own checks of
// a corner or a point in editor-pen / editor-shapes / editor-direct; this one covers the rest of src/app/snap.js on screen):
//   - the Selection tool: a move pulls the centre of what moves onto the centre of another object (a marker and a word), a line through
//     another object's edge pulls one axis (a thin guide in the guide colour), a scale handle pulls the edge being dragged onto the
//     artboard's edge; Escape drops the gesture and the guide goes with it; F3 (View > Snapping) turns it all off;
//   - the switches: Ctrl+U (Smart Guides) and View > Snap to Point change what is pulled, the check marks follow;
//   - the distance: prefs.snapTolPx screen pixels (5 pixels away is caught, 9 is not, 12 pixels of tolerance catch 9);
//   - the Pen: a click lands exactly on a crossing of two paths, on another object's corner, on the artboard's centre, on the centre of a
//     true arc (a rounded corner), and shows the marker before the click;
//   - Snap to Grid (Ctrl+Shift+') pulls the corners of a new rectangle onto the grid lines, per axis.
// Both looks are photographed (scratch/jdvector-guides-*.png, jdvector-snap-pen-*.png, jdvector-snap-grid-*.png).
import { startEditor, check, noErrors, shotBoth, setTheme, near, nearBox, fmtBox, rect, poly, pickInStrip } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const pref = (patch) => page.evaluate((p) => window.jdvector.app.setPrefs(p), patch);
const prefs = async () => (await ed.state()).prefs;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const at = (p, q, eps = 1e-9) => !!p && !!q && Math.abs(p[0] - q[0]) <= eps && Math.abs(p[1] - q[1]) <= eps;
const luminance = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
// the colour the guides are drawn in: the canvas reads --orange when it draws, so ask a canvas to turn the same variable into RGBA
const guideColour = () => page.evaluate(() => {
  const c = document.createElement('canvas').getContext('2d');
  c.fillStyle = getComputedStyle(window.jdvector.app.stage.canvas).getPropertyValue('--orange').trim();
  c.fillRect(0, 0, 1, 1);
  return [...c.getImageData(0, 0, 1, 1).data];
});
const isGuide = async (pt) => same(await ed.pixel(pt), await guideColour());
const newest = async () => (await ed.paths()).at(-1);
const boundsOf = async (id) => ed.bounds(id);
const key = (k) => page.keyboard.press(k);
const viewMenuChecked = async (id) => (await ed.menuItems('View')).find((i) => i.id === id)?.checked;

try {
  // ---- the scene: R1 big blue box; M (red) is the one that moves; R2 (green) gets scaled; R3 has four true arc corners; L1 and L2 cross ----
  await pref({ smartGuides: true, snapPoints: true, snapGrid: false, showGrid: false, snapTolPx: 6, gridSize: 1, gridDivisions: 4 });
  const [r1, m, r2] = await ed.addRects([
    { x: 6, y: 5, w: 3, h: 2, fill: '#8fb8de' },
    { x: 1, y: 1, w: 2, h: 1, fill: '#e2574a' },
    { x: 9.5, y: 1, w: 1, h: 1, fill: '#8cc084' },
  ]);
  const [r3] = await ed.addItems([rect(9.25, 3.75, 1.5, 1.5, '#e6cf86', { shape: { kind: 'rect', cx: 10, cy: 4.5, w: 1.5, h: 1.5, r: 0.375, rot: 0 } })]);
  await ed.addItems([poly([[2.5, 5.25], [4.5, 7.25]]), poly([[2.5, 7], [5, 7]])]);
  await ed.settle();
  const S = await page.evaluate(() => window.jdvector.app.view.s); // pixels per inch on this screen
  const px = (n) => n / S;
  console.log(`scene ready, ${S.toFixed(2)} pixels per inch, a tolerance of 6 pixels is ${px(6).toFixed(4)} in`);
  check(S > 30 && S < 400, `the drawing is shown at a usable zoom (${S.toFixed(1)} pixels per inch)`);
  const r3arcs = (await ed.item(r3)).subpaths[0].segs.filter((s) => s.k === 'A').length;
  check(r3arcs === 4, 'R3 has four true arcs for its rounded corners (their centres are snap points no box shows)');
  await key('v');
  check((await ed.tool()).id === 'select', 'the Selection tool (V) is active');
  let st = await ed.state();
  let p;
  const base = st.steps;

  // ================= the Selection tool: moving =================
  // M's centre is (2, 1.5); R1's centre is (7.5, 6). Dropping M's centre 3 pixels off R1's centre pulls it exactly onto it.
  await ed.drag([2, 1.5], [7.5 + px(3), 6 - px(2)]);
  let b = await boundsOf(m);
  st = await ed.state();
  check(nearBox(b, [6.5, 5.5, 8.5, 6.5], 1e-9), `the centre of the moved box lands exactly on the centre of R1: ${fmtBox(b)}`);
  check(st.steps === base + 1 && /^Move/.test(st.undo), `ONE undo step, "${st.undo}"`);
  await key('Control+z');
  check(nearBox(await boundsOf(m), [1, 1, 3, 2], 1e-9) && (await ed.state()).steps === base, 'Undo puts it back');

  // F3 turns all of it off (D150: Ctrl no longer does): the box is where the pointer put it (to within the pixel)
  await key('F3');
  check((await prefs()).snapping === false, 'F3 switches Snapping off');
  await ed.drag([2, 1.5], [7.5 + px(3), 6 - px(2)]);
  b = await boundsOf(m);
  check(near(b[0], 6.5 + px(3), px(1)) && near(b[1], 5.5 - px(2), px(1)) && !near(b[0], 6.5, px(1.5)), `Snapping off: no snapping, the box is where the pointer left it ${fmtBox(b)}`);
  await key('Control+z');
  await key('F3');
  check((await prefs()).snapping === true, 'F3 again: Snapping is on');
  // D150 with a tool that does not take Ctrl (in the Selection tool Ctrl-drag is the temporary Direct Selection, ST-30): the Measure tool snaps
  // both ends with Ctrl held down, to the centres of R1 and R2
  await pickInStrip(page, 'measure');
  await ed.drag([7.5 + px(3), 6 - px(2)], [10 - px(2), 1.5 + px(3)], { ctrl: true });
  const meas = await page.evaluate(() => window.jdvector.app.tool.line);
  check(at(meas?.a, [7.5, 6]) && at(meas?.b, [10, 1.5]), `D150: Ctrl does not leave snapping off any more: both ends of a Measure drag with Ctrl held snap to the centres of R1 and R2 (${JSON.stringify(meas)})`);
  await key('v');
  check((await ed.state()).steps === base, 'and the measurement added nothing to the drawing');

  // what the screen shows while the box is held near the centre: a small square on the point caught, in the guide colour; the word beside it
  await ed.drag([2, 1.5], [7.5 + px(3), 6 - px(2)], { hold: true });
  await ed.frames();
  const [cx, cy] = await ed.point([7.5, 6]);
  const edge = await ed.docAt(cx - 4, cy); // the left side of the 8 pixel square drawn on the point caught
  const inside = await ed.docAt(cx - 2, cy); // inside the square: the label background of the look
  const top = await ed.docAt(cx - 2, cy - 4); // on its top side, off the lines that run through the point
  const dark = await guideColour();
  check(same(await ed.pixel(edge), dark) && same(await ed.pixel(top), dark) && luminance(await ed.pixel(inside)) < 90, `dark: a marker in the guide colour (${dark.join(', ')}) sits on R1's centre while the box is held there`);
  await setTheme(page, 'light');
  await ed.frames();
  check(same(await ed.pixel(edge), await guideColour()) && luminance(await ed.pixel(inside)) > 180, 'light: the same marker round a light background');
  await setTheme(page, 'dark');
  await ed.frames();
  // Escape drops the gesture: the marker goes, nothing is moved
  await key('Escape');
  await page.mouse.up();
  await ed.frames();
  check(!same(await ed.pixel(edge), dark) && nearBox(await boundsOf(m), [1, 1, 3, 2], 1e-9) && (await ed.state()).steps === base, 'Escape during the drag: the marker is gone and nothing moved');

  // ================= alignment guides: one axis at a time =================
  // M's left edge 3 pixels right of R1's left edge (x = 6), M well below R1: only the x axis lines up with something.
  const alignTo = [7 + px(3), 3.0];
  await ed.drag([2, 1.5], alignTo, { hold: true });
  await ed.frames();
  check(await isGuide([6, 4.0]), 'a thin guide in the guide colour runs up the line x = 6 between M and the corners of R1 it lines up with');
  check(!(await isGuide([6 + px(3), 4.0])) && !(await isGuide([6, 8.0])), 'and it is one line: not beside it, and not beyond the objects it joins');
  console.log('shots', await shotBoth(page, 'jdvector-guides'));
  await setTheme(page, 'light');
  await ed.frames();
  check(await isGuide([6, 4.0]), 'light: the guide has the same colour');
  await setTheme(page, 'dark');
  await page.mouse.up();
  b = await boundsOf(m);
  check(near(b[0], 6, 1e-9) && near(b[1], 2.5, px(1)) && near(b[2], 8, 1e-9), `the left edge is exactly on x = 6 and the other axis stays where the pointer put it: ${fmtBox(b)}`);
  await key('Control+z');

  // Smart Guides off with Ctrl+U: the same drag does not line up, and the menu says so
  await key('Control+u');
  check((await prefs()).smartGuides === false && (await viewMenuChecked('view.smartGuides')) === false, 'Ctrl+U switches Smart Guides off (the check mark in the View menu goes)');
  await ed.drag([2, 1.5], alignTo, { hold: true });
  await ed.frames();
  check(!(await isGuide([6, 4.0])), 'with Smart Guides off no guide is drawn');
  await page.mouse.up();
  b = await boundsOf(m);
  check(near(b[0], 6 + px(3), px(1)) && !near(b[0], 6, px(1.5)), `and the left edge stays where the pointer put it: ${fmtBox(b)}`);
  await key('Control+z');
  // Snap to Point still pulls a centre onto a centre
  await ed.drag([2, 1.5], [7.5 + px(3), 6 - px(2)]);
  check(nearBox(await boundsOf(m), [6.5, 5.5, 8.5, 6.5], 1e-9), 'Snap to Point alone still pulls centre to centre');
  await key('Control+z');
  await key('Control+u');
  check((await prefs()).smartGuides === true && (await viewMenuChecked('view.smartGuides')) === true, 'Ctrl+U again: Smart Guides are on (checked)');

  // Snap to Point off in the menu (with the mouse): the same landing, now by two lines (one per axis) and no marker
  await ed.menu('View', 'Snap to Point');
  check((await prefs()).snapPoints === false && (await viewMenuChecked('view.snapPoint')) === false, 'View > Snap to Point switches the points off');
  await ed.drag([2, 1.5], [7.5 + px(3), 6 - px(2)], { hold: true });
  await ed.frames();
  check((await isGuide([7.5, 6.8])) && (await isGuide([8.8, 6])), 'with only Smart Guides on, the centre is caught by two lines: up x = 7.5 and along y = 6');
  check(!same(await ed.pixel(top), dark), 'and there is no square marker on the point');
  await page.mouse.up();
  check(nearBox(await boundsOf(m), [6.5, 5.5, 8.5, 6.5], 1e-9), 'the box lands in the same place');
  await key('Control+z');
  await ed.menu('View', 'Snap to Point');
  check((await prefs()).snapPoints === true && (await viewMenuChecked('view.snapPoint')) === true, 'View > Snap to Point again: on');

  // both off: nothing at all
  await pref({ smartGuides: false, snapPoints: false });
  await ed.drag([2, 1.5], [7.5 + px(3), 6 - px(2)]);
  b = await boundsOf(m);
  check(near(b[0], 6.5 + px(3), px(1)) && !near(b[0], 6.5, px(1.5)), `with both off nothing is pulled ${fmtBox(b)}`);
  await key('Control+z');
  await pref({ smartGuides: true, snapPoints: true });

  // ================= the distance: snapTolPx screen pixels =================
  const edgeDrag = async (pixels) => {
    await ed.drag([2, 1.5], [7 + px(pixels), 3.0]);
    const got = await boundsOf(m);
    await key('Control+z');
    return got;
  };
  b = await edgeDrag(5);
  check(near(b[0], 6, 1e-9), `5 pixels away is caught (tolerance 6): the edge is on x = 6 ${fmtBox(b)}`);
  b = await edgeDrag(9);
  check(near(b[0], 6 + px(9), px(1)), `9 pixels away is not caught: ${fmtBox(b)}`);
  // the distance is set in Edit > Preferences (Ctrl+,), in a SNAPPING section
  await key('Control+,');
  await ed.waitDialog('PREFERENCES');
  let d = await ed.dialog();
  check(/SNAPPING\s*Snap distance \(pixels\)/.test(d.text), 'Preferences has a SNAPPING section with the snap distance in pixels');
  check((await ed.dialogField('Snap distance').inputValue()) === '6', 'it starts from the 6 pixels the program uses');
  console.log('shots', await shotBoth(page, 'jdvector-prefs-snapping'));
  const distance = ed.dialogField('Snap distance');
  for (const bad of ['abc', '0', '60']) {
    await distance.fill(bad);
    await distance.press('Tab');
    await ed.pressButton('OK');
    d = await ed.dialog();
    check(d !== null && d.title === 'PREFERENCES' && /^The snap distance must be a number of pixels from 1 to 50$/.test(d.error), `a snap distance of "${bad}" is refused in words and the dialog stays open: "${d?.error}"`);
  }
  await distance.fill('12');
  await distance.press('Tab');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check((await prefs()).snapTolPx === 12, 'OK with 12: the preference is 12 pixels');
  b = await edgeDrag(9);
  check(near(b[0], 6, 1e-9), `with a tolerance of 12 pixels, 9 pixels away is caught ${fmtBox(b)}`);
  const setDistance = async (text) => {
    await key('Control+,');
    await ed.waitDialog('PREFERENCES');
    await ed.dialogField('Snap distance').fill(text);
    await ed.dialogField('Snap distance').press('Tab');
    await ed.pressButton('OK');
    await ed.waitNoDialog();
  };
  await setDistance('3');
  b = await edgeDrag(5);
  check((await prefs()).snapTolPx === 3 && near(b[0], 6 + px(5), px(1)), `and with 3 pixels, 5 away is not caught ${fmtBox(b)}`);
  await setDistance('6');
  check((await prefs()).snapTolPx === 6, 'back to 6 pixels');

  // ================= the Selection tool: scaling =================
  // R2's right edge (x = 10.5) dragged to 3 pixels short of the artboard's right edge (x = 11): the edge lands exactly on it
  await ed.click([10, 1.5]); // selects R2 (its handles show)
  check((await ed.state()).selection.join() === r2, 'a click selects R2');
  await ed.drag([10.5, 1.5], [11 - px(3), 1.5]);
  b = await boundsOf(r2);
  check(near(b[2], 11, 1e-9) && near(b[0], 9.5, 1e-9) && near(b[1], 1, 1e-9) && near(b[3], 2, 1e-9), `scaling by the right handle: the edge snaps onto the artboard's edge (x = 11) and nothing else moves ${fmtBox(b)}`);
  await key('Control+z');
  await key('F3');
  await ed.drag([10.5, 1.5], [11 - px(3), 1.5]);
  b = await boundsOf(r2);
  check(near(b[2], 11 - px(3), px(1)) && !near(b[2], 11, px(1.5)), `Snapping off (F3): the edge is where the pointer put it ${fmtBox(b)}`);
  await key('F3');
  await key('Control+z');
  await ed.settle();

  // ================= Snap to Grid =================
  await pref({ smartGuides: false, snapPoints: false, showGrid: true, gridSize: 1, gridDivisions: 4 });
  await key('m');
  check((await ed.tool()).id === 'rect', 'M picks Rectangle');
  await key('Control+Shift+Quote');
  check((await prefs()).snapGrid === true && (await viewMenuChecked('view.snapGrid')) === true, "Ctrl+Shift+' switches Snap to Grid on (checked in the View menu)");
  // 4 pixels off the 1/4 inch lines: x = 3.25 and 5.25, y = 2.5 and 4.0
  await ed.drag([3.25 + px(4), 2.5 + px(4)], [5.25 - px(4), 4.0 - px(4)], { hold: true });
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-snap-grid'));
  await page.mouse.up();
  p = await newest();
  const box = [p.shape.cx - p.shape.w / 2, p.shape.cy - p.shape.h / 2, p.shape.cx + p.shape.w / 2, p.shape.cy + p.shape.h / 2];
  check(nearBox(box, [3.25, 2.5, 5.25, 4.0], 1e-9), `both corners land exactly on the grid lines (every 1/4 inch): ${fmtBox(box)}`);
  await key('Control+z');
  // one axis in reach, the other not: x is pulled, y (halfway between two lines) is where the pointer left it
  await ed.drag([3.25 + px(4), 2.375], [5.25 - px(4), 3.875]);
  p = await newest();
  const half = [p.shape.cx - p.shape.w / 2, p.shape.cy - p.shape.h / 2, p.shape.cx + p.shape.w / 2, p.shape.cy + p.shape.h / 2];
  check(near(half[0], 3.25, 1e-9) && near(half[2], 5.25, 1e-9) && near(half[1], 2.375, px(1)) && near(half[3], 3.875, px(1)), `each axis on its own: x pulled, y halfway between two lines is left alone ${fmtBox(half)}`);
  await key('Control+z');
  await key('Control+Shift+Quote');
  check((await prefs()).snapGrid === false && (await viewMenuChecked('view.snapGrid')) === false, "Ctrl+Shift+' again: Snap to Grid is off");
  await ed.drag([3.25 + px(4), 2.5 + px(4)], [5.25 - px(4), 4.0 - px(4)]);
  p = await newest();
  const free = [p.shape.cx - p.shape.w / 2, p.shape.cy - p.shape.h / 2, p.shape.cx + p.shape.w / 2, p.shape.cy + p.shape.h / 2];
  check(near(free[0], 3.25 + px(4), px(1)) && !near(free[0], 3.25, px(1.5)), `with Snap to Grid off the corner is where the pointer was ${fmtBox(free)}`);
  await key('Control+z');
  await pref({ showGrid: false, smartGuides: true, snapPoints: true });

  st = await ed.state();
  check(st.layers.flatMap((l) => l.items).length === 3 + 1 + 2 && st.steps === base, 'the undone shapes left nothing behind: the drawing is as it was set up');
  await ed.settle();

  // ================= the Pen =================
  await key('p');
  check((await ed.tool()).id === 'pen', 'P picks the Pen');
  // before any click the marker shows what a click would land on: the crossing of the two lines
  await ed.moveTo([4.25 + px(3), 7 - px(2)]);
  await ed.frames();
  const [ex, ey] = await ed.point([4.25, 7]);
  check(same(await ed.pixel(await ed.docAt(ex - 4, ey)), await guideColour()), 'the Pen shows the marker on the crossing of L1 and L2 before the click');
  console.log('shots', await shotBoth(page, 'jdvector-snap-pen'));
  // a path: the crossing, R1's corner, the centre of the artboard
  await ed.click([4.25 + px(3), 7 - px(2)]);
  await ed.click([9 + px(3), 7 + px(2)]);
  await ed.click([5.5 + px(2), 4.25 - px(3)]);
  await key('Enter');
  p = await newest();
  const sp = p.subpaths[0];
  check(at(sp.start, [4.25, 7]) && at(sp.segs[0].p, [9, 7]) && at(sp.segs[1].p, [5.5, 4.25]) && sp.segs.length === 2, `the three clicks land exactly on the crossing (4.25, 7), R1's corner (9, 7) and the artboard's centre (5.5, 4.25): ${JSON.stringify([sp.start, ...sp.segs.map((s) => s.p)])}`);
  await ed.settle();
  // the centres of the arcs of a rounded corner: two points that no box shows
  await ed.click([9.625 + px(2.5), 4.125 - px(2)]);
  await ed.click([10.375 - px(2), 4.875 + px(2.5)]);
  await key('Enter');
  p = await newest();
  check(at(p.subpaths[0].start, [9.625, 4.125]) && at(p.subpaths[0].segs[0].p, [10.375, 4.875]), `the Pen lands on the centres of two of R3's true arcs: ${JSON.stringify([p.subpaths[0].start, p.subpaths[0].segs[0].p])}`);
  await ed.settle();
  // Snapping off (F3): the click is where the pointer is
  await key('F3');
  await ed.click([9 + px(3), 7 + px(2)]);
  await ed.click([9.4, 7.6]);
  await key('Enter');
  p = await newest();
  check(at(p.subpaths[0].start, [9 + px(3), 7 + px(2)], px(1)) && !at(p.subpaths[0].start, [9, 7], px(1.5)), `Snapping off (F3): no snapping, the point is where the click was ${JSON.stringify(p.subpaths[0].start)}`);
  await key('F3');
  await ed.settle();
  // Smart Guides alone: a click 3 pixels off the line x = 6 (R1's left edge), far from everything else in y, lines up in x only
  await pref({ snapPoints: false });
  await ed.click([6 - px(3), 2.9]);
  await ed.click([5.2, 2.4]);
  await key('Enter');
  p = await newest();
  check(near(p.subpaths[0].start[0], 6, 1e-9) && near(p.subpaths[0].start[1], 2.9, px(1)) && near(p.subpaths[0].segs[0].p[0], 5.2, px(1)), `with Snap to Point off the guides still line a click up with x = 6 (and only x): ${JSON.stringify(p.subpaths[0].start)}`);
  await pref({ snapPoints: true });
  await ed.settle();
  st = await ed.state();
  check(st.layers.flatMap((l) => l.items).length === 3 + 1 + 2 + 4, 'four paths were drawn by the Pen, nothing else was added or lost');

  noErrors(errors);
} finally {
  await ed.close();
}
