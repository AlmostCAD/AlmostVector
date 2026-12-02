// The shape tools, with the real mouse and keyboard: Rectangle, Ellipse, Polygon, Star and Line Segment, each by a drag (Alt from the centre,
// Shift square / circle / upright / 45 degrees), by a click that opens the size dialog (shop notation, Enter = OK, Escape cancels, bad
// text is refused in words), the options bar (corner radius, sides, points), live shapes with true arcs, one undo step per shape,
// Escape during a drag, and snapping a corner onto another object's corner.
import { startEditor, check, noErrors, shotBoth, setTheme, near, pickInStrip } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const tol = 0.02; // 1 px is about 0.011 in at this zoom
const at = (p, q, eps = tol) => !!p && !!q && Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps;
const pref = (patch) => page.evaluate((p) => window.jdvector.app.setPrefs(p), patch);
const newest = async () => {
  const all = await ed.paths();
  return all.at(-1);
};
const bar = () => page.locator('.jdv-toolopts');
const barField = (title) => bar().locator(`input[title^="${title}"]`);
try {
  await pref({ smartGuides: false, snapPoints: false });
  let st = await ed.state();
  const start = st.steps;

  // ---- Rectangle ----
  const rectTip = await page.locator('.jdv-tool[data-tool="rect"]').getAttribute('title');
  check(rectTip.split('\n')[0] === 'Rectangle (M)' && /^Click without dragging to type the width, the height and the corner radius\. While dragging: /.test(rectTip.split('\n')[1] || ''), `the strip button says "Rectangle (M)", and under it what the status bar has no room for: "${rectTip.split('\n')[1]}"`);
  await page.keyboard.press('m');
  let t = await ed.tool();
  check(t.id === 'rect' && /^Drag corner to corner/.test(t.hint), 'the M key picks Rectangle');
  check((await bar().isVisible()) && (await bar().innerText()).includes('Corner radius'), 'the options bar holds the corner radius');
  await ed.drag([1, 1], [3, 2.5]);
  let p = await newest();
  st = await ed.state();
  check(p.shape.kind === 'rect' && at([p.shape.cx, p.shape.cy], [2, 1.75]) && near(p.shape.w, 2, tol) && near(p.shape.h, 1.5, tol) && p.shape.r === 0, `AT-01 / C1: a drag from corner to corner makes a live rectangle: ${JSON.stringify(p.shape)}`);
  check(st.steps === start + 1 && st.undo === 'Rectangle' && st.selection.join() === p.id, 'AT-01 / C9: ONE undo step, named Rectangle, and the new rectangle is selected');
  check(p.style.fill.color === '#ffffff' && p.style.stroke.color === '#000000' && near(p.style.stroke.width, 1 / 72, 1e-9), 'it has the default look (white, black 1 pt line)');
  // the ghost while dragging
  await ed.drag([5, 1], [6, 2], { hold: true });
  t = await ed.tool();
  check(t.preview?.extra === 1, 'the rectangle is shown while the button is down');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  check((await ed.state()).steps === start + 1, 'AT-07 / C6: Escape during the drag: nothing is drawn');
  // Alt: from the centre
  await ed.drag([6, 2], [7, 3], { alt: true });
  p = await newest();
  check(at([p.shape.cx, p.shape.cy], [6, 2]) && near(p.shape.w, 2, tol) && near(p.shape.h, 2, tol), `AT-02 / C2: Alt: the start is the centre ${JSON.stringify([p.shape.cx, p.shape.cy, p.shape.w, p.shape.h])}`);
  // Shift: a square
  await ed.drag([8, 1], [9.5, 1.8], { shift: true });
  p = await newest();
  check(near(p.shape.w, p.shape.h, 1e-9) && near(p.shape.w, 1.5, tol) && at([p.shape.cx, p.shape.cy], [8.75, 1.75]), `AT-03 / C3: Shift: a square ${JSON.stringify([p.shape.w, p.shape.h])}`);
  // corner radius from the options bar: the corners are true arcs
  await barField('Corner radius').fill('1/8');
  await barField('Corner radius').press('Enter');
  await ed.drag([1, 4], [3, 5.5]);
  p = await newest();
  check(near(p.shape.r, 0.125, 1e-9) && p.subpaths[0].segs.filter((s) => s.k === 'A').length === 4, 'AT-14 / R4: the corner radius of the bar makes four true arcs');
  await barField('Corner radius').fill('0');
  await barField('Corner radius').press('Enter');

  // ---- the click opens the size dialog ----
  await ed.click([1, 6.5]);
  await ed.waitDialog('RECTANGLE');
  let d = await ed.dialog();
  check(d.buttons.join() === 'OK,Cancel' && d.primary === 'OK', 'the dialog has OK (first, primary) and Cancel');
  check(['Width', 'Height', 'Corner radius'].every((l) => d.text.includes(l)), 'AT-08 / R3: Width, Height, Corner radius');
  await ed.dialogField('Width').fill('abc');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(/^The width must be a length above zero/.test(d.error), `AT-10: a text that is not a length is refused in words: "${d.error}"`);
  await ed.dialogField('Width').fill('3-1/4');
  await ed.dialogField('Height').fill('50mm');
  await ed.dialogField('Corner radius').fill('1/4');
  console.log('shots', await shotBoth(page, 'jdvector-shape-dialog'));
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  p = await newest();
  check(near(p.shape.w, 3.25, 1e-9) && near(p.shape.h, 50 / 25.4, 1e-9) && near(p.shape.r, 0.25, 1e-9), `AT-136 / AT-08: shop notation: 3-1/4 and 50mm: ${JSON.stringify(p.shape)}`);
  check(at([p.shape.cx - p.shape.w / 2, p.shape.cy + p.shape.h / 2], [1, 6.5], 1e-6), 'AT-08: the click is the top left corner');
  st = await ed.state();
  check(st.undo === 'Rectangle', 'one undo step again');
  const steps = st.steps;
  await ed.click([6, 6.5]);
  await ed.waitDialog('RECTANGLE');
  d = await ed.dialog();
  check((await ed.dialogField('Width').inputValue()) === '3 1/4"', `AT-11: the dialog starts from the last size: "${await ed.dialogField('Width').inputValue()}"`);
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  check((await ed.state()).steps === steps, 'Escape: no rectangle');
  await ed.click([6, 6.5]);
  await ed.waitDialog('RECTANGLE');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  check((await ed.state()).steps === steps, 'Cancel: no rectangle');

  // ---- Ellipse ----
  await page.keyboard.press('l'); // Ellipse shares the Rectangle's strip button (Q14): its key makes the button show it
  check((await page.locator('.jdv-tool[data-tool="ellipse"]').getAttribute('title')).split('\n')[0] === 'Ellipse (L)', 'the strip button says "Ellipse (L)"');
  await ed.drag([1, 3], [3, 4]);
  p = await newest();
  check(p.shape.kind === 'ellipse' && near(p.shape.rx, 1, tol) && near(p.shape.ry, 0.5, tol) && at([p.shape.cx, p.shape.cy], [2, 3.5]) && (await ed.state()).undo === 'Ellipse', `AT-20 / E1: an ellipse fills the dragged box: ${JSON.stringify(p.shape)}`);
  await ed.drag([5, 3], [6.5, 4], { shift: true });
  p = await newest();
  check(near(p.shape.rx, p.shape.ry, 1e-9) && p.subpaths[0].segs.length === 2 && p.subpaths[0].segs.every((s) => s.k === 'A' && near(s.b, 1, 1e-9)), 'AT-21 / E3: Shift: a circle, made of two TRUE half arcs (the DXF gets arcs, not a polygon)');
  await ed.drag([8, 3.5], [9, 4], { alt: true });
  p = await newest();
  check(at([p.shape.cx, p.shape.cy], [8, 3.5]) && near(p.shape.rx, 1, tol) && near(p.shape.ry, 0.5, tol), 'AT-22: Alt: from the centre');
  await ed.click([1, 5]);
  await ed.waitDialog('ELLIPSE');
  check((await ed.dialog()).text.includes('Width') && (await ed.dialog()).text.includes('Height'), 'the Ellipse dialog asks Width and Height');
  await ed.dialogField('Width').fill('2');
  await ed.dialogField('Height').fill('2');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  p = await newest();
  check(near(p.shape.rx, 1, 1e-9) && near(p.shape.ry, 1, 1e-9) && at([p.shape.cx, p.shape.cy], [2, 4], 1e-6), 'AT-23: a 2 x 2 ellipse from the dialog is a circle with its top left at the click');

  // ---- Polygon (no key) ----
  await pickInStrip(page, 'polygon'); // Polygon is in the Rectangle group's flyout (Q14)
  t = await ed.tool();
  check(t.id === 'polygon' && (await page.locator('.jdv-tool[data-tool="polygon"]').getAttribute('title')).split('\n')[0] === 'Polygon', 'the strip button picks Polygon (it has no key)');
  check((await bar().innerText()).includes('Sides'), 'the options bar holds the number of sides');
  await ed.drag([6, 6], [6, 7]);
  p = await newest();
  check(p.shape.kind === 'polygon' && p.shape.n === 6 && near(p.shape.r, 1, tol) && near(p.shape.rot, 0, 1e-6) && at([p.shape.cx, p.shape.cy], [6, 6]), `AT-24 / P1: a drag from the centre: a hexagon with a corner on the pointer ${JSON.stringify(p.shape)}`);
  await ed.drag([8, 6], [9, 6.01]);
  p = await newest();
  check(near(p.shape.rot, -Math.PI / 2, 0.02), `the first corner follows the pointer: rot ${p.shape.rot.toFixed(3)}`);
  await ed.drag([10, 6], [10.5, 6.5], { shift: true });
  p = await newest();
  check(near(p.shape.rot, 0, 1e-9) && near(p.shape.r, Math.hypot(0.5, 0.5), tol), 'AT-25: Shift: upright');
  await barField('Sides').fill('5');
  await barField('Sides').press('Enter');
  await ed.drag([2, 7], [2, 7.8]);
  p = await newest();
  check(p.shape.n === 5 && p.subpaths[0].segs.length === 5, 'the Sides field sets the number of sides for the next one');
  await ed.click([4, 7.5]);
  await ed.waitDialog('POLYGON');
  check(/Radius/.test((await ed.dialog()).text) && /Sides/.test((await ed.dialog()).text), 'the Polygon dialog asks Radius and Sides');
  await ed.dialogField('Radius').fill('3/4');
  await ed.dialogField('Sides').fill('8');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  p = await newest();
  check(p.shape.n === 8 && near(p.shape.r, 0.75, 1e-9) && at([p.shape.cx, p.shape.cy], [4, 7.5], 1e-6), 'AT-27 / P2: an octagon of radius 3/4 centred on the click');
  check((await barField('Sides').inputValue()) === '8', `the options bar shows the sides the dialog just set: ${await barField('Sides').inputValue()}`);
  await ed.click([4, 7.5]);
  await ed.waitDialog('POLYGON');
  await ed.dialogField('Sides').fill('2');
  await ed.pressButton('OK');
  check(/whole number.*3.*100/.test((await ed.dialog()).error), `fewer than 3 sides is refused in words: "${(await ed.dialog()).error}"`);
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();

  // ---- Star (no key) ----
  await pickInStrip(page, 'star');
  check((await bar().innerText()).includes('Points') && (await bar().innerText()).includes('Inner ratio'), 'the options bar holds the points and the inner ratio (a percentage; the two lengths are Outer radius and Inner radius everywhere else)');
  await ed.drag([6, 4], [6, 5]);
  p = await newest();
  check(p.shape.kind === 'star' && p.shape.n === 5 && near(p.shape.r1, 1, tol) && near(p.shape.r2, 0.382, 0.01) && near(p.shape.rot, 0, 1e-6), `AT-28 / S1s: a star from the centre out to a tip ${JSON.stringify(p.shape)}`);
  await barField('Points').fill('7');
  await barField('Points').press('Enter');
  await barField('Inner ratio').fill('60');
  await barField('Inner ratio').press('Enter');
  await ed.drag([9, 4], [9, 5]);
  p = await newest();
  check(p.shape.n === 7 && near(p.shape.r2 / p.shape.r1, 0.6, 1e-6), 'Points and Inner ratio of the bar');
  await ed.click([1.5, 6]);
  await ed.waitDialog('STAR');
  const sd = await ed.dialog();
  check(['Outer radius', 'Inner radius', 'Points'].every((l) => sd.text.includes(l)), 'AT-30 / S2s: the Star dialog asks Outer radius, Inner radius, Points');
  await ed.dialogField('Outer radius').fill('1');
  await ed.dialogField('Inner radius').fill('1/2');
  await ed.dialogField('Points').fill('6');
  console.log('shots', await shotBoth(page, 'jdvector-shape-dialog-star'));
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  p = await newest();
  check(p.shape.n === 6 && near(p.shape.r1, 1, 1e-9) && near(p.shape.r2, 0.5, 1e-9) && p.subpaths[0].segs.length === 12, 'a six pointed star from the dialog');
  check((await barField('Points').inputValue()) === '6', 'the options bar shows the points the dialog just set');

  // ---- Line Segment ----
  check((await page.locator('.jdv-tool[data-tool="line"]').getAttribute('title')).split('\n')[0] === 'Line Segment (\\)', 'the strip button says "Line Segment (\\)"');
  await page.keyboard.press('\\');
  t = await ed.tool();
  check(t.id === 'line', 'the backslash key picks Line Segment');
  await ed.drag([1, 1], [4, 3]);
  p = await newest();
  check(p.shape.kind === 'line' && at([p.shape.x1, p.shape.y1], [1, 1]) && at([p.shape.x2, p.shape.y2], [4, 3]) && p.subpaths[0].segs.length === 1 && !p.subpaths[0].closed, `AT-31 / L1: a line from the press to the release: ${JSON.stringify(p.shape)}`);
  check((await ed.state()).undo === 'Line segment', 'ONE undo step, named Line segment');
  await ed.drag([5, 1], [8, 1.7], { shift: true });
  p = await newest();
  check(near(p.shape.y2, p.shape.y1, 1e-9) && near(p.shape.x2, 8, tol), 'AT-31: Shift: held to a 45 degree step (here horizontal)');
  await ed.drag([9, 2], [10, 2.4], { alt: true });
  p = await newest();
  check(at([(p.shape.x1 + p.shape.x2) / 2, (p.shape.y1 + p.shape.y2) / 2], [9, 2]), 'AT-31: Alt: the press is the middle of the line');
  await ed.click([2, 6]);
  await ed.waitDialog('LINE SEGMENT');
  check(/Length/.test((await ed.dialog()).text) && /Angle/.test((await ed.dialog()).text), 'the Line dialog asks Length and Angle');
  await ed.dialogField('Length').fill('3');
  await ed.dialogField('Angle').fill('90');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  p = await newest();
  check(at([p.shape.x1, p.shape.y1], [2, 6], 1e-6) && at([p.shape.x2, p.shape.y2], [2, 9], 1e-6), `AT-32 / L2: a 3 inch line at 90 degrees from the click: ${JSON.stringify(p.shape)}`);
  await ed.click([4, 7], { alt: true });
  await ed.waitDialog('LINE SEGMENT');
  await ed.dialogField('Length').fill('3');
  await ed.dialogField('Angle').fill('90');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  p = await newest();
  check(at([p.shape.x1, p.shape.y1], [4, 5.5], 1e-6) && at([p.shape.x2, p.shape.y2], [4, 8.5], 1e-6), `Alt on the click: the click is the middle of the line and the length typed is the whole length (3 inches): ${JSON.stringify(p.shape)}`);

  // ---- Undo takes the shapes away one by one ----
  const before = (await ed.state()).steps;
  await page.keyboard.press('Control+z');
  check((await ed.state()).steps === before - 1 && (await ed.state()).redo === 'Line segment', 'Ctrl+Z takes the last shape away');
  await page.keyboard.press('Control+Shift+z');

  // ---- snapping: a corner lands exactly on another object's corner; F3 turns it off, not Ctrl (D150) ----
  await pref({ smartGuides: true, snapPoints: true });
  await page.keyboard.press('m');
  await ed.addRects([{ x: 9.5, y: 6, w: 1, h: 1 }]);
  await ed.drag([8.4, 5], [9.53, 6.03]);
  p = await newest();
  check(at([p.shape.cx + p.shape.w / 2, p.shape.cy + p.shape.h / 2], [9.5, 6], 1e-6), `the dragged corner snaps exactly onto the corner of the other rectangle: ${JSON.stringify(p.shape)}`);
  await page.keyboard.press('Control+z');
  // how the guides look while the corner is held near the other corner: a small square on the point caught and the word beside it,
  // drawn in the theme's guide colour in both schemes (the canvas reads --orange when it draws)
  await ed.drag([8.4, 5], [9.53, 6.03], { hold: true });
  await ed.frames();
  const guideColour = () => page.evaluate(() => {
    const c = document.createElement('canvas').getContext('2d');
    c.fillStyle = getComputedStyle(window.jdvector.app.stage.canvas).getPropertyValue('--orange').trim();
    c.fillRect(0, 0, 1, 1);
    return [...c.getImageData(0, 0, 1, 1).data];
  });
  const [caughtX, caughtY] = await ed.point([9.5, 6]);
  const markerEdge = await ed.docAt(caughtX - 4, caughtY); // the left side of the 8 pixel square drawn on the point
  const markerInside = await ed.docAt(caughtX - 2, caughtY); // inside it: the label background of the scheme
  const luminance = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
  const darkGuide = await guideColour();
  const darkInside = await ed.pixel(markerInside);
  check(JSON.stringify(await ed.pixel(markerEdge)) === JSON.stringify(darkGuide) && luminance(darkInside) < 90, `dark: the marker on the caught corner has the guide colour (${darkGuide.join(', ')}) round a dark label background (${darkInside.join(', ')})`);
  await setTheme(page, 'light');
  await ed.frames();
  const lightInside = await ed.pixel(markerInside);
  check(JSON.stringify(await ed.pixel(markerEdge)) === JSON.stringify(await guideColour()) && luminance(lightInside) > 180, `light: the same marker round a light label background (${lightInside.join(', ')})`);
  await setTheme(page, 'dark');
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-snap'));
  await page.mouse.up();
  await page.keyboard.press('Control+z');
  // pass 1 (D150, AT-17): Ctrl no longer turns snapping off anywhere, F3 is the switch (in a drawing tool Ctrl is the temporary Selection tool,
  // TOOL-06, so the switch is what is tried here; editor-snap.mjs holds Ctrl in the Measure tool)
  const corner = () => [p.shape.cx + p.shape.w / 2, p.shape.cy + p.shape.h / 2];
  await page.keyboard.press('F3');
  await ed.drag([8.4, 5], [9.53, 6.03]);
  p = await newest();
  check(at(corner(), [9.53, 6.03], 0.02) && !at(corner(), [9.5, 6], 0.015), 'D150: F3 turns snapping off: the corner stays where the pointer put it');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('F3');
  await ed.drag([8.4, 5], [9.53, 6.03]);
  p = await newest();
  check(at(corner(), [9.5, 6], 0.02), 'D150: F3 again: the corner snaps onto the other corner');
  await page.keyboard.press('Control+z');
  await pref({ smartGuides: false, snapPoints: false });

  // ---- how they look: a clean sheet with one of each shape, then a rectangle held in the middle of its drag ----
  await page.keyboard.press('Escape');
  await page.keyboard.press('v');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  check((await ed.paths()).length === 0, 'the sheet is cleared for the pictures (Select All, Delete)');
  await page.keyboard.press('m');
  await barField('Corner radius').fill('1/4');
  await barField('Corner radius').press('Enter');
  await ed.drag([0.8, 5], [3, 7]);
  await barField('Corner radius').fill('0');
  await barField('Corner radius').press('Enter');
  await page.keyboard.press('l');
  await ed.drag([3.6, 5], [5.8, 7]);
  await pickInStrip(page, 'polygon'); // Polygon is in the Rectangle group's flyout (Q14)
  await barField('Sides').fill('6');
  await barField('Sides').press('Enter');
  await ed.drag([7.2, 6], [7.2, 7]);
  await pickInStrip(page, 'star');
  await barField('Points').fill('5');
  await barField('Points').press('Enter');
  await barField('Inner ratio').fill('38');
  await barField('Inner ratio').press('Enter');
  await ed.drag([9.4, 5.9], [9.4, 7.05]);
  await page.keyboard.press('\\');
  await ed.drag([0.8, 2], [3, 3.8]);
  await page.keyboard.press('l');
  await ed.drag([3.6, 2], [5.4, 3.8], { shift: true });
  await page.keyboard.press('m');
  await ed.drag([7.2, 2.9], [8.2, 3.7], { alt: true });
  check((await ed.paths()).length === 7, 'one of each shape is on the sheet: rounded rectangle, ellipse, hexagon, star, line, circle, rectangle');
  await page.keyboard.press('v');
  await ed.click([10.5, 0.5]);
  await page.keyboard.press('m');
  await ed.drag([8.9, 1.4], [10.2, 2.4], { hold: true });
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-shapes'));
  await page.mouse.up();
  noErrors(errors);
} finally {
  await ed.close();
}
