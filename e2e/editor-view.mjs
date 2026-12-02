// The view: the way around the drawing and the ways to look at it. Wheel (forward = in, toward the pointer), the zoom keys, the
// limits (3 % .. 6400 %), pan with the middle button, with Space held and with the Hand, double middle click and F6 to fit, the
// Zoom tool (click, Alt+click and Shift+click, a dragged box, Escape), the status bar's list of levels, Outline view (what it shows, what it
// picks), rulers and grid (what is drawn, kept across a restart), a window that changes size, dark and light.
// Everything goes through real mouse and keyboard events; the drawing's pixels are read back from the canvas.
import { startEditor, check, noErrors, shot, setTheme, near } from './helpers/editor.mjs';

const ed = await startEditor({ width: 1500, height: 940 });
const { page, errors } = ed;

const view = () => page.evaluate(() => {
  const v = window.jdvector.app.view;
  return { zoom: v.zoom, ox: v.ox, oy: v.oy, w: v.w, h: v.h };
});
const canvasBox = () => page.locator('.jdv-view').boundingBox();
/** The zoom that shows the whole 11" x 8.5" artboard with the 48 px margin (view.fit). */
const fitZoom = (v) => Math.min((v.w - 96) / (11 * 72), (v.h - 96) / (8.5 * 72));
const zoomText = async () => (await ed.statusText()).zoom;
const cursor = () => page.evaluate(() => document.querySelector('.jdv-view').style.cursor);
/** The smallest distance (0 = exact) between `rgb` and a pixel within `r` pixels of document point `pt`. */
const nearColor = (pt, rgb, r = 3) => page.evaluate(([p, want, rad]) => {
  const a = window.jdvector.app;
  a.stage.drawNow();
  const c = a.stage.canvas;
  const [sx, sy] = a.view.toScreen(p);
  const d = window.devicePixelRatio || 1;
  const x0 = Math.round(sx * d) - rad;
  const y0 = Math.round(sy * d) - rad;
  const n = 2 * rad + 1;
  const data = c.getContext('2d').getImageData(x0, y0, n, n).data;
  let best = Infinity;
  for (let i = 0; i < data.length; i += 4) best = Math.min(best, Math.hypot(data[i] - want[0], data[i + 1] - want[1], data[i + 2] - want[2]));
  return best;
}, [pt, rgb, r]);
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
const WHITE = [255, 255, 255];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pointer = async (pt) => ed.moveTo(pt);
/** The pointer to the middle of the drawing area (a menu that was just used leaves it somewhere else). */
const toCanvas = async () => {
  const b = await canvasBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
};
/** Presses a mouse button (default left) at `from`, moves in steps by (dx, dy) pixels and releases. */
async function dragPixels(from, dx, dy, { button = 'left', steps = 6 } = {}) {
  const [x, y] = from;
  await page.mouse.move(x, y);
  await page.mouse.down({ button });
  for (let i = 1; i <= steps; i++) await page.mouse.move(x + (dx * i) / steps, y + (dy * i) / steps);
  await page.mouse.up({ button });
}
const shifted = (a, b) => [b[0] - a[0], b[1] - a[1]];

try {
  await page.evaluate(() => {
    window.__wheel = [];
    addEventListener('wheel', (e) => window.__wheel.push([e.deltaY, e.deltaMode]), true);
  });
  const [aId] = await ed.addRects([{ x: 2, y: 2, w: 4, h: 3, fill: '#e2574a' }, { x: 8, y: 1, w: 2, h: 1, fill: '#2f6fe2' }]);
  await ed.settle();
  let st = await ed.state();
  const layerRgb = hex(st.layers[0].color);
  const steps0 = st.steps; // what it took to set the drawing up: looking must not add to it

  // ═════════ a new window shows the whole artboard ═════════
  let v = await view();
  const FIT = fitZoom(v);
  check(near(v.zoom, FIT, 1e-9), `the artboard fills the window with a 48 px margin: ${(v.zoom * 100).toFixed(1)}%`);
  const cb = await canvasBox();
  const p0 = await ed.point([0, 0]);
  const p1 = await ed.point([11, 8.5]);
  const marginX = Math.min(p0[0] - cb.x, cb.x + cb.width - p1[0]);
  const marginY = Math.min(p1[1] - cb.y, cb.y + cb.height - p0[1]);
  check(Math.min(marginX, marginY) > 47.5 && Math.min(marginX, marginY) < 48.5 && near(p0[0] - cb.x, cb.x + cb.width - p1[0], 1) && near(p1[1] - cb.y, cb.y + cb.height - p0[1], 1), `the margin is 48 px on the tight side and the artboard is centred (${marginX.toFixed(1)} px sideways, ${marginY.toFixed(1)} px up and down)`);
  check((await zoomText()) === `${Math.round(v.zoom * 100)}%`, `the status bar says ${await zoomText()}`);

  // ═════════ the wheel ═════════
  const wheel = async (dy) => {
    await page.mouse.wheel(0, dy);
    await ed.frames();
  };
  await pointer([3, 2]);
  const [px, py] = await ed.point([3, 2]);
  let z0 = (await view()).zoom;
  await wheel(-240);
  v = await view();
  const dyUsed = await page.evaluate(() => window.__wheel.at(-1));
  check(dyUsed[0] === -240 && dyUsed[1] === 0, `the wheel turned forward by ${dyUsed[0]}`);
  check(near(v.zoom / z0, Math.pow(1.0016, 240), 1e-9), `forward zooms in: ${(z0 * 100).toFixed(1)}% to ${(v.zoom * 100).toFixed(1)}%`);
  // (a wheel event carries whole pixels: "did not move" is tested in screen pixels, half a pixel of slack)
  const stays = async (pt, [x, y]) => {
    const now = await ed.point(pt);
    return Math.hypot(now[0] - x, now[1] - y) <= 0.75;
  };
  check(await stays([3, 2], [px, py]), 'the point under the pointer did not move: the zoom is toward the pointer');
  await wheel(240);
  v = await view();
  check(near(v.zoom, z0, 1e-9) && (await stays([3, 2], [px, py])), 'backward zooms out by the same amount, back to where it was');
  await pointer([9.5, 1]);
  const [qx, qy] = await ed.point([9.5, 1]);
  await wheel(-500);
  check(await stays([9.5, 1], [qx, qy]), 'with the pointer somewhere else the zoom goes toward that point');
  st = await ed.state();
  check(!st.dirty && st.steps === steps0, 'looking at the drawing changes nothing in it');

  // the limits
  for (let i = 0; i < 12; i++) await wheel(-1500);
  v = await view();
  check(v.zoom === 64 && (await zoomText()) === '6400%', `the top: 6400% (one wheel step is never more than twice)`);
  let zi = (await ed.menuItems('View')).find((i) => i.id === 'view.zoomIn');
  check(zi.disabled, 'View > Zoom In is greyed out there');
  await toCanvas();
  for (let i = 0; i < 24; i++) await wheel(1500);
  v = await view();
  check(v.zoom === 0.03 && (await zoomText()) === '3%', 'the bottom: 3%');
  const zo = (await ed.menuItems('View')).find((i) => i.id === 'view.zoomOut');
  check(zo.disabled && !(await ed.menuItems('View')).find((i) => i.id === 'view.zoomIn').disabled, 'View > Zoom Out is greyed out there and Zoom In is not');

  // ═════════ the keys ═════════
  await page.keyboard.press('Control+0');
  v = await view();
  check(near(v.zoom, FIT, 1e-9) && near((await ed.point([5.5, 4.25]))[0], cb.x + cb.width / 2, 0.6), 'Ctrl+0 fits the artboard in the window again');
  await page.keyboard.press('Control+1');
  v = await view();
  const mid = [cb.x + cb.width / 2, cb.y + cb.height / 2];
  check(v.zoom === 1 && (await zoomText()) === '100%', 'Ctrl+1: actual size, 100%');
  const centre = await ed.docAt(mid[0], mid[1]);
  await page.keyboard.press('Control+Equal');
  v = await view();
  const centre2 = await ed.docAt(mid[0], mid[1]);
  check(v.zoom === 1.5 && (await zoomText()) === '150%' && near(centre[0], centre2[0], 1e-6) && near(centre[1], centre2[1], 1e-6), 'Ctrl++: the next level up, 150%, about the middle of the window');
  await page.keyboard.press('Control+Equal');
  check((await view()).zoom === 2, 'and again: 200%');
  await page.keyboard.press('Control+Minus');
  await page.keyboard.press('Control+Minus');
  check((await view()).zoom === 1, 'Ctrl+- twice: back to 100%');
  await page.keyboard.press('Control+Minus');
  check((await view()).zoom === 0.75, 'and one more: 75% (the levels are 3, 6, 12.5, 25, 50, 75, 100, 150, 200 ... 6400)');
  await page.keyboard.press('F6');
  check(near((await view()).zoom, FIT, 1e-9), 'F6 fits the artboard too');

  // ═════════ moving the drawing around ═════════
  await page.keyboard.press('Control+1');
  await ed.select([aId]);
  const sel0 = (await ed.state()).selection;
  const a0 = await ed.point([5, 3.5]);
  await dragPixels(a0, 120, 60, { button: 'middle' });
  await ed.frames();
  let a1 = await ed.point([5, 3.5]);
  let d = shifted(a0, a1);
  check(near(d[0], 120, 0.5) && near(d[1], 60, 0.5) && (await view()).zoom === 1, `middle button drag: the drawing follows the pointer exactly (${d[0].toFixed(1)}, ${d[1].toFixed(1)} px), zoom unchanged`);
  st = await ed.state();
  check(same(st.selection, sel0) && !st.dirty && st.steps === steps0, 'and nothing was selected, moved or changed');
  await page.keyboard.down('Space');
  check((await cursor()) === 'grab', 'Space held: the pointer is a hand');
  const a2 = await ed.point([5, 3.5]);
  await dragPixels(a2, -80, 40);
  await page.keyboard.up('Space');
  await ed.frames();
  a1 = await ed.point([5, 3.5]);
  d = shifted(a2, a1);
  check(near(d[0], -80, 0.5) && near(d[1], 40, 0.5), `Space + drag with the left button moves the drawing (${d[0].toFixed(1)}, ${d[1].toFixed(1)} px)`);
  st = await ed.state();
  check(same(st.selection, sel0) && !st.dirty && st.steps === steps0 && st.tool === 'select', 'with any tool: the Selection tool did not move or deselect anything, and is still the tool');
  check((await cursor()) !== 'grab', 'letting go of Space gives the tool its pointer back');
  await page.keyboard.press('h');
  st = await ed.state();
  check(st.tool === 'hand' && (await cursor()) === 'grab', 'H: the Hand tool, with an open hand');
  const a3 = await ed.point([5, 3.5]);
  await dragPixels(a3, 30, -50);
  await ed.frames();
  d = shifted(a3, await ed.point([5, 3.5]));
  check(near(d[0], 30, 0.5) && near(d[1], -50, 0.5) && !(await ed.state()).dirty, 'the Hand drags the drawing (and only moves what you look at)');
  await page.keyboard.press('v');
  await page.mouse.move(mid[0], mid[1]);
  await page.mouse.click(a3[0] + 30 + 500, a3[1] - 50 + 300); // an empty spot (deselects)
  await page.keyboard.press('Control+1');
  const far = await ed.point([5, 3.5]);
  await dragPixels(far, 220, 140, { button: 'middle' });
  await page.mouse.click(far[0] + 220, far[1] + 140, { button: 'middle' });
  await page.mouse.click(far[0] + 220, far[1] + 140, { button: 'middle' });
  await ed.frames();
  check(near((await view()).zoom, FIT, 1e-9), 'a double click with the middle button fits the artboard in the window');

  // ═════════ the Zoom tool ═════════
  await page.keyboard.press('Control+1');
  await page.keyboard.press('z');
  st = await ed.state();
  check(st.tool === 'zoom' && (await cursor()) === 'zoom-in', 'Z: the Zoom tool, with a magnifier that has a plus');
  const [zx, zy] = await ed.point([4, 3]);
  await ed.click([4, 3]);
  v = await view();
  check(v.zoom === 1.5 && (await stays([4, 3], [zx, zy])), 'a click zooms in one level (150%) about the click');
  await page.keyboard.down('Alt');
  check((await cursor()) === 'zoom-out', 'Alt held: the magnifier has a minus');
  await page.keyboard.up('Alt');
  await ed.click([4, 3], { alt: true });
  v = await view();
  check(v.zoom === 1 && (await stays([4, 3], [zx, zy])), 'Alt+click zooms out one level, about the click');
  // Shift+click does the same (the family's way), and the status bar names Alt
  check(/Alt\+click to zoom out/.test((await ed.statusText()).hint), `the hint names Alt: "${(await ed.statusText()).hint}"`);
  await ed.click([4, 3]);
  await page.keyboard.down('Shift');
  check((await cursor()) === 'zoom-out', 'Shift held: the magnifier has a minus too');
  await page.keyboard.up('Shift');
  await ed.click([4, 3], { shift: true });
  v = await view();
  check(v.zoom === 1 && (await stays([4, 3], [zx, zy])), 'Shift+click zooms out one level as well');
  // a dragged box
  await page.keyboard.press('Control+1');
  const box = [[1, 1], [4, 3]]; // inches: 3" x 2"
  await ed.drag(box[0], box[1]);
  await ed.frames();
  v = await view();
  const want = Math.min(v.w / (3 * 72), v.h / (2 * 72));
  const bl = await ed.point(box[0]);
  const tr = await ed.point(box[1]);
  const cb2 = await canvasBox();
  check(near(v.zoom, want, 1e-9), `a dragged box: the zoom that fits it (${(v.zoom * 100).toFixed(0)}%)`);
  check(near(tr[0] - bl[0], cb2.width, 0.6) || near(bl[1] - tr[1], cb2.height, 0.6), 'the box fills the window on its tight side');
  check(near(((bl[0] + tr[0]) / 2) - cb2.x, cb2.width / 2, 0.6) && near(((bl[1] + tr[1]) / 2) - cb2.y, cb2.height / 2, 0.6), 'and it is in the middle');
  await page.keyboard.press('Control+1');
  const zBefore = await view();
  await ed.drag([1, 1], [4, 3], { hold: true });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await ed.frames();
  const zAfter = await view();
  check(zAfter.zoom === zBefore.zoom && near(zAfter.ox, zBefore.ox, 1e-9) && near(zAfter.oy, zBefore.oy, 1e-9), 'Escape while the box is being dragged: nothing zooms');
  st = await ed.state();
  check(!st.dirty && st.steps === steps0 && same(st.selection, []), 'the Zoom tool selected nothing and changed nothing, even on top of an object');
  await page.keyboard.press('v');

  // ═════════ the list of levels in the status bar ═════════
  await page.keyboard.press('Control+1');
  await page.click('.jdv-st-zoom button'); // the arrow next to the zoom field (NAV-17: the field itself is typed in)
  await page.waitForSelector('.jdv-menu');
  await ed.settleUi();
  const levels = await page.evaluate(() => [...document.querySelectorAll('.jdv-menu .jdv-menu-item')].map((i) => ({ label: i.querySelector('.jdv-menu-label').textContent, checked: i.getAttribute('aria-checked') === 'true' })));
  check(same(levels.map((l) => l.label), ['6400%', '4800%', '3200%', '2400%', '1600%', '1200%', '800%', '600%', '400%', '300%', '200%', '150%', '100%', '75%', '50%', '25%', '12.5%', '6%', '3%', 'Fit Artboard in Window']), `the list: ${levels.map((l) => l.label).join(', ')}`);
  check(same(levels.filter((l) => l.checked).map((l) => l.label), ['100%']), 'the current level (100%) is checked');
  await page.click('.jdv-menu .jdv-menu-item:has(.jdv-menu-label:text-is("200%"))');
  check((await view()).zoom === 2 && (await zoomText()) === '200%', 'choosing 200% sets it');
  await page.click('.jdv-st-zoom button'); // the arrow next to the zoom field (NAV-17: the field itself is typed in)
  await page.waitForSelector('.jdv-menu');
  await ed.settleUi();
  await page.click('.jdv-menu .jdv-menu-item:has(.jdv-menu-label:text-is("Fit Artboard in Window"))');
  check(near((await view()).zoom, FIT, 1e-9), 'and "Fit Artboard in Window" fits');

  // ═════════ Outline view ═════════
  await page.keyboard.press('Control+1');
  await ed.moveTo([12, 9]); // out of the way
  const inside = [4, 3.5];
  const edge = [2, 3.5];
  const red = hex('#e2574a');
  check((await nearColor(inside, red, 0)) < 3 && !(await ed.state()).outline, 'normal view: the rectangle is filled red');
  await page.keyboard.press('Control+y');
  st = await ed.state();
  check(st.outline === true, 'Ctrl+Y: Outline view');
  check((await ed.menuItems('View')).find((i) => i.id === 'view.outline').checked, 'View > Outline has its tick');
  check((await nearColor(inside, WHITE, 0)) === 0, 'in Outline view the inside is empty: the paper shows');
  const full = Math.hypot(layerRgb[0] - 255, layerRgb[1] - 255, layerRgb[2] - 255); // white to the layer colour
  check((await nearColor(edge, layerRgb, 2)) < full * 0.6, 'and the outline is a thin line in the colour of its layer (a pixel wide, so half-way blended where it falls between pixels)');
  await ed.click(inside);
  check(same((await ed.state()).selection, []) && (await ed.statusText()).sel === 'Nothing selected', 'a click inside an outline selects nothing: only the line can be picked');
  await ed.click(edge);
  st = await ed.state();
  check(same(st.selection, [aId]), 'a click on the line selects the rectangle');
  await ed.click([12, 9]);
  await shot(page, 'jdvector-editor-view-outline');
  await page.keyboard.press('Control+y');
  check(!(await ed.state()).outline && (await nearColor(inside, red, 0)) < 3, 'Ctrl+Y again: back to the filled view');
  await ed.click(inside);
  check(same((await ed.state()).selection, [aId]), 'and a click inside selects it');
  await ed.click([12, 9]);

  // ═════════ rulers ═════════
  const rulerBox = async () => ({ h: await page.locator('.jdv-ruler.h').boundingBox(), v: await page.locator('.jdv-ruler.v').boundingBox() });
  let rb = await rulerBox();
  check(rb.h && rb.v && near(rb.h.height, 18, 0.5) && near(rb.v.width, 18, 0.5), 'rulers: on to begin with, 18 px');
  const accent = hex(await page.evaluate(() => getComputedStyle(document.querySelector('.jdv-root')).getPropertyValue('--accent').trim()));
  await ed.moveTo([7, 6]);
  await ed.frames();
  const [mx] = await ed.point([7, 6]);
  const markH = await page.evaluate(([x, rb2]) => {
    const c = document.querySelector('.jdv-ruler.h');
    const r = c.getBoundingClientRect();
    const d = window.devicePixelRatio || 1;
    const px = Math.round((x - r.left) * d);
    const data = c.getContext('2d').getImageData(px - 1, 9 * d, 3, 1).data;
    return [0, 1, 2].map((i) => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]);
  }, [mx]);
  check(markH.some((c) => Math.hypot(c[0] - accent[0], c[1] - accent[1], c[2] - accent[2]) < 12), 'the pointer has a mark on the top ruler, in the accent colour');
  const sBox = await canvasBox();
  await page.keyboard.press('Control+r');
  st = await ed.state();
  const hidden = await page.evaluate(() => getComputedStyle(document.querySelector('.jdv-ruler.h')).display);
  const sBox2 = await canvasBox();
  check(st.rulers === false && hidden === 'none' && near(sBox.x - sBox2.x, 18, 0.5) && near(sBox.y - sBox2.y, 18, 0.5), 'Ctrl+R hides both rulers, and the drawing area takes their 18 px');
  check(!(await ed.menuItems('View')).find((i) => i.id === 'view.rulers').checked, 'View > Rulers has lost its tick');
  await ed.reload();
  st = await ed.state();
  check(st.rulers === false, 'after a restart the rulers are still off');
  await page.keyboard.press('Control+r');
  rb = await rulerBox();
  check((await ed.state()).rulers === true && rb.h && near(rb.h.height, 18, 0.5), 'Ctrl+R shows them again');

  // ═════════ grid ═════════
  await page.keyboard.press('Control+1');
  await ed.moveTo([12, 9]);
  const onLine = [7, 6.0625]; // x = 7" is a major line (grid 1"); the height is halfway between two of the eighths
  const between = [7.0625, 6.0625]; // halfway between that line and the next division: nothing there
  const base = await ed.pixel(onLine);
  check(same(base, await ed.pixel(between)) && !(await ed.state()).prefs.showGrid, 'the grid is off: paper everywhere');
  await page.keyboard.press("Control+'");
  st = await ed.state();
  const onGrid = await ed.pixel(onLine);
  const offGrid = await ed.pixel(between);
  check(st.prefs.showGrid === true && !same(onGrid, offGrid) && same(offGrid, base), "Ctrl+': the grid is on: a line at 7\", the paper between");
  check((await ed.menuItems('View')).find((i) => i.id === 'view.grid').checked, 'View > Grid has its tick');
  const eighth = await ed.pixel([7.125, 6.0625]);
  check(!same(eighth, offGrid) && !same(eighth, onGrid) && eighth[2] > onGrid[2], 'the eighths are fainter lines between the inches');
  await page.keyboard.press('Control+1');
  await shot(page, 'jdvector-editor-view-grid');
  await ed.reload();
  check((await ed.state()).prefs.showGrid === true, 'after a restart the grid is still on');
  await page.keyboard.press("Control+'");
  check((await ed.state()).prefs.showGrid === false, "Ctrl+' turns it off again");

  // ═════════ the window changes size ═════════
  await page.keyboard.press('Control+1');
  const cbA = await canvasBox();
  const midA = await ed.docAt(cbA.x + cbA.width / 2, cbA.y + cbA.height / 2);
  await page.setViewportSize({ width: 1200, height: 760 });
  await ed.frames();
  await page.waitForTimeout(100);
  const cbB = await canvasBox();
  const midB = await ed.docAt(cbB.x + cbB.width / 2, cbB.y + cbB.height / 2);
  check(cbB.width < cbA.width && near(midA[0], midB[0], 0.02) && near(midA[1], midB[1], 0.02), 'a smaller window keeps the same point of the drawing in the middle');
  const sized = await page.evaluate(() => {
    const c = document.querySelector('.jdv-view');
    const r = c.getBoundingClientRect();
    return [c.width, c.height, Math.round(r.width * (window.devicePixelRatio || 1)), Math.round(r.height * (window.devicePixelRatio || 1))];
  });
  check(sized[0] === sized[2] && sized[1] === sized[3], 'and the picture is drawn at the new size (no stretching)');
  await page.setViewportSize({ width: 1500, height: 940 });
  await ed.frames();
  await page.waitForTimeout(100);

  // ═════════ dark and light ═════════
  const [rA, rB] = await ed.addRects([{ x: 2, y: 2, w: 4, h: 3, fill: '#e2574a' }, { x: 8, y: 1, w: 2, h: 1, fill: '#2f6fe2' }]); // the restarts above began a new drawing
  await page.keyboard.press('Control+0');
  await ed.select([rA, rB]);
  await ed.moveTo([12, 9]);
  const pasteboard = async () => ed.pixel([-0.4, 4]); // left of the artboard, in the pasteboard
  const dark = await pasteboard();
  await shot(page, 'jdvector-editor-view-dark');
  await setTheme(page, 'light');
  await ed.frames();
  const light = await pasteboard();
  check(!same(dark, light) && light[0] > dark[0], `the pasteboard follows Windows: dark ${dark.slice(0, 3)} and light ${light.slice(0, 3)}`);
  check((await nearColor([4, 3.5], red, 0)) < 3, 'the drawing itself is the same colours in both');
  await shot(page, 'jdvector-editor-view-light');
  await setTheme(page, 'dark');

  // ═════════ what is out of sight is not drawn, and nothing that is in sight goes missing ═════════
  // The same picture is drawn twice by the stage itself, once with the visible area it really has and once with a window as big as the
  // world (so nothing is left out); the two must be the same pixels, and the first must cost fewer drawing calls when most is out of sight.
  // moving the pointer over empty paper moves the markers on the rulers and does not draw the drawing again
  await page.evaluate(() => {
    const P = CanvasRenderingContext2D.prototype;
    const main = window.jdvector.app.stage.canvas;
    window.__drawn = { main: 0, rulers: 0 };
    for (const name of ['fill', 'stroke', 'fillRect', 'strokeRect']) {
      const orig = P[name];
      P[name] = function (...args) {
        window.__drawn[this.canvas === main ? 'main' : 'rulers']++;
        return orig.apply(this, args);
      };
      P[name].__orig = orig;
    }
  });
  const rulerPixels = () => page.evaluate(() => {
    const a = window.jdvector.app;
    const grab = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const sum = (d) => { let n = 0; for (let i = 0; i < d.length; i += 4) n = (n * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) % 1000003; return n; };
    return [sum(grab(a.stage.rulerH)), sum(grab(a.stage.rulerV))];
  });
  await page.keyboard.press('Control+0');
  await ed.moveTo([0.2, 0.2]); // paper, below and left of the two rectangles
  await ed.frames();
  const rulers0 = await rulerPixels();
  await page.evaluate(() => { window.__drawn.main = 0; window.__drawn.rulers = 0; });
  for (const pt of [[0.5, 0.4], [0.9, 0.7], [1.2, 1.0], [1.6, 0.6]]) {
    await ed.moveTo(pt);
    await ed.frames();
  }
  const moved = await page.evaluate(() => ({ ...window.__drawn }));
  const rulers1 = await rulerPixels();
  check(moved.main === 0 && moved.rulers > 0 && rulers0.join() !== rulers1.join(), `the pointer moves over empty paper: the markers on the rulers follow (${moved.rulers} drawing calls) and the drawing is not drawn again (${moved.main})`);
  await page.evaluate(() => {
    const P = CanvasRenderingContext2D.prototype;
    for (const name of ['fill', 'stroke', 'fillRect', 'strokeRect']) if (P[name].__orig) P[name] = P[name].__orig;
  });

  const scene = [];
  const cubic = (x, y, k) => ({ type: 'path', subpaths: [{ closed: false, start: [x, y], segs: [{ k: 'C', c1: [x + 0.4 * k, y + 1.2], c2: [x + 0.9 * k, y - 0.8], p: [x + 1.4 * k, y + 0.3] }] }], style: { fill: null, stroke: { color: '#222222', width: 0.18 } } });
  const arc = (x, y) => ({ type: 'path', subpaths: [{ closed: false, start: [x, y], segs: [{ k: 'A', p: [x + 1, y + 1], b: 0.6 }] }], style: { fill: null, stroke: { color: '#cc2288', width: 0.12 } } });
  for (let i = 0; i < 18; i++) {
    for (let j = 0; j < 14; j++) {
      const x = -8 + i * 1.6;
      const y = -5 + j * 1.3;
      const kind = (i + j) % 4;
      if (kind === 0) scene.push({ type: 'path', shape: { kind: 'rect', cx: x + 0.5, cy: y + 0.4, w: 1, h: 0.8, r: 0, rot: 0.3 }, style: { fill: { color: '#4488cc' }, stroke: { color: '#112233', width: 0.3 } } });
      else if (kind === 1) scene.push({ type: 'path', shape: { kind: 'ellipse', cx: x + 0.5, cy: y + 0.4, rx: 0.6, ry: 0.35, rot: 0.5 }, style: { fill: { color: '#e2574a' }, stroke: null } });
      else if (kind === 2) scene.push(cubic(x, y, 1));
      else scene.push(arc(x, y));
    }
  }
  const count = async () => (await ed.state()).layers.reduce((n, l) => n + l.items.length, 0);
  const before = await count();
  await ed.run('object.add', { items: scene });
  await ed.settle();
  const probe = () => page.evaluate(() => {
    const a = window.jdvector.app;
    const v = a.view;
    const P = CanvasRenderingContext2D.prototype;
    const fill = P.fill;
    const stroke = P.stroke;
    let calls = 0;
    P.fill = function (...args) { calls++; return fill.apply(this, args); };
    P.stroke = function (...args) { calls++; return stroke.apply(this, args); };
    const grab = () => {
      calls = 0;
      a.stage.drawNow();
      const c = a.stage.canvas;
      return { data: c.getContext('2d').getImageData(0, 0, c.width, c.height).data, calls };
    };
    let out;
    try {
      v.visibleBounds = () => [-1e9, -1e9, 1e9, 1e9]; // an instance property over the method: the window as big as the world
      const whole = grab();
      delete v.visibleBounds;
      const seen = grab();
      let diff = 0;
      for (let i = 0; i < whole.data.length; i++) if (whole.data[i] !== seen.data[i]) diff++;
      out = { diff, whole: whole.calls, seen: seen.calls };
    } finally {
      delete v.visibleBounds;
      P.fill = fill;
      P.stroke = stroke;
    }
    return out;
  });
  const total = await count();
  await page.keyboard.press('Control+0');
  let r = await probe();
  check(total === before + scene.length && r.diff === 0 && r.whole >= scene.length, `the whole sheet in view: ${total} objects, both drawings are the same pixels (${r.whole} drawing calls, ${r.seen} with the visible area)`);
  await ed.moveTo([0.5, 0.5]);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -300);
  await ed.frames();
  r = await probe();
  check(r.diff === 0 && r.seen < r.whole / 2, `zoomed in on one corner: the same pixels, and ${r.seen} drawing calls instead of ${r.whole}`);
  const cbM = await canvasBox();
  await page.mouse.move(cbM.x + cbM.width / 2, cbM.y + cbM.height / 2);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cbM.x + cbM.width / 2 + 330, cbM.y + cbM.height / 2 - 170, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
  await ed.frames();
  r = await probe();
  check(r.diff === 0 && r.seen < r.whole, `slid with the middle button, objects cut by the edge of the window: the same pixels, ${r.seen} drawing calls instead of ${r.whole}`);
  await page.keyboard.press('Control+0');
  const plain = await probe();
  await page.keyboard.press('Control+a');
  await ed.frames();
  check((await ed.state()).selection.length === before + scene.length, `Ctrl+A selects all ${before + scene.length} objects`);
  r = await probe();
  check(r.diff === 0 && r.seen - plain.seen <= 6, `everything selected and the whole sheet in view: the same pixels, and the selection adds ${r.seen - plain.seen} drawing calls, not one per object (they are stroked once per layer colour)`);
  const cbS = await canvasBox();
  await page.mouse.move(cbS.x + cbS.width / 2, cbS.y + cbS.height / 2);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -300);
  await ed.frames();
  r = await probe();
  check(r.diff === 0 && r.seen < r.whole, `everything selected and zoomed in: the same pixels (outlines and little squares only where they can be seen), ${r.seen} drawing calls instead of ${r.whole}`);
  await page.keyboard.press('Control+Shift+a');
  await page.keyboard.press('Control+y');
  await ed.frames();
  check((await ed.state()).outline === true, 'Ctrl+Y: Outline view');
  r = await probe();
  check(r.diff === 0 && r.seen < r.whole, `in Outline view as well: the same pixels, ${r.seen} drawing calls instead of ${r.whole}`);
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Control+0');

  noErrors(errors);
} finally {
  await ed.close();
}
