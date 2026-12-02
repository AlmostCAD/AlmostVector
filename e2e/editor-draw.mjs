// Pencil, Scissors and Eyedropper, with the real mouse and keyboard.
// Pencil: a freehand stroke becomes ONE fitted path (far fewer points than the pointer made), Fidelity changes the fit, Alt at the end of
// the stroke (or ending on its own start) closes it, a click draws nothing, Escape drops a stroke. Scissors: a click cuts an open path in
// two, a closed one into one open path, near a point it cuts at the point, the ends of a path are refused in words. Eyedropper: a click copies
// the look of an object onto the selection (one step), Shift copies only the colour under the pointer, nothing selected says what to do.
import { startEditor, check, noErrors, shotBoth, poly, near } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const tol = 0.025;
const at = (p, q, eps = tol) => !!p && !!q && Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps;
const pref = (patch) => page.evaluate((p) => window.jdvector.app.setPrefs(p), patch);
const newest = async () => (await ed.paths()).at(-1);
const wave = (x0, x1, y, amp, n) => Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y + amp * Math.sin((i / n) * Math.PI * 4)]);
const jitter = (pts, a) => pts.map(([x, y], i) => [x, y + (i % 2 ? a : -a)]);
const circle = (cx, cy, r, n, a0 = 0, a1 = 2 * Math.PI) => Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos(a0 + ((a1 - a0) * i) / n), cy + r * Math.sin(a0 + ((a1 - a0) * i) / n)]);
const toasts = async () => (await ed.toasts()).map((x) => `${x.kind}:${x.text}`);
try {
  await pref({ smartGuides: false, snapPoints: false });
  let st = await ed.state();

  // ================= Pencil =================
  check((await page.locator('.jdv-tool[data-tool="pencil"]').getAttribute('title')) === 'Pencil (N)', 'the strip button says "Pencil (N)"');
  await page.keyboard.press('n');
  let t = await ed.tool();
  check(t.id === 'pencil' && /^Drag to draw a freehand line/.test(t.hint), 'the N key picks the Pencil');
  const bar = page.locator('.jdv-toolopts');
  check((await bar.innerText()).includes('Fidelity'), 'the options bar holds the Fidelity');
  const fid = bar.locator('input[title^="Fidelity"]');
  check((await fid.inputValue()) === '2', 'Fidelity starts at the preference (2 px)');

  const track = wave(1, 5, 7, 0.5, 80);
  let steps = st.steps;
  await ed.stroke(track);
  let p = await newest();
  st = await ed.state();
  check(st.steps === steps + 1 && st.undo === 'Draw path' && st.selection.join() === p.id, 'a stroke is ONE path, ONE undo step (Draw path), and it is selected');
  check(p.subpaths[0].segs.length >= 2 && p.subpaths[0].segs.length < 20, `the track of 80 points is fitted with ${p.subpaths[0].segs.length} segments`);
  check(at(p.subpaths[0].start, track[0]) && at(p.subpaths[0].segs.at(-1).p, track.at(-1)) && !p.subpaths[0].closed, 'it starts and ends where the pointer did, and is open');
  check(p.style.fill === null && p.style.stroke.color === '#000000', 'a pencil line has a stroke and no fill');
  // Fidelity: a high number is smoother (fewer segments), a low one follows the pointer closely. The same shaky track twice.
  const shaky = jitter(wave(1, 5, 5.5, 0.5, 80), 0.07);
  await ed.stroke(shaky);
  p = await newest();
  const accurate = p.subpaths[0].segs.length;
  await fid.fill('12');
  await fid.press('Enter');
  check((await page.evaluate(() => window.jdvector.app.prefs.pencilTol)) === 12, 'the Fidelity field sets the preference');
  await ed.stroke(jitter(wave(1, 5, 4, 0.5, 80), 0.07));
  p = await newest();
  const smooth = p.subpaths[0].segs.length;
  check(smooth < accurate, `Fidelity 12 gives fewer segments (${smooth}) than 2 (${accurate}) for the same shaky line`);
  await fid.fill('2');
  await fid.press('Enter');
  // a click draws nothing
  steps = (await ed.state()).steps;
  await ed.click([8, 7]);
  check((await ed.state()).steps === steps, 'a click without a drag draws nothing');
  // Escape drops the stroke
  const [x0, y0] = await ed.point([7, 7]);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x0 + 40, y0 + 30);
  await page.mouse.move(x0 + 80, y0 + 10);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  check((await ed.state()).steps === steps, 'Escape during a stroke: nothing is drawn');
  // Alt at the end closes the path
  await ed.stroke(circle(8.5, 5.5, 0.8, 40, 0, Math.PI * 1.5), { alt: true });
  p = await newest();
  check(p.subpaths[0].closed, 'Alt held at the end closes the path');
  // ending on the start closes it too
  await ed.stroke(circle(3, 4, 0.8, 60, 0, Math.PI * 2 - 0.01));
  p = await newest();
  check(p.subpaths[0].closed, 'a stroke that ends on its own start closes the path');
  // an open stroke stays open
  await ed.stroke(circle(6, 4, 0.8, 40, 0, Math.PI * 1.5));
  p = await newest();
  check(!p.subpaths[0].closed, 'a stroke that ends elsewhere stays open');
  await ed.moveTo([10.4, 0.6]);
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-pencil'));
  await page.keyboard.press('Control+z');

  // ================= Scissors =================
  await page.keyboard.press('v');
  await ed.click([10.5, 0.4]);
  // clear the pencil work: undo it all, keep the document small and known
  while ((await ed.state()).steps > 0) await page.keyboard.press('Control+z');
  const [rc] = await ed.addRects([{ x: 1, y: 5, w: 3, h: 2 }]);
  const [open1] = await ed.addItems([poly([[5, 5], [8, 5], [10, 5]])]);
  const [open2] = await ed.addItems([poly([[5, 3], [7, 3], [9, 3]])]);
  await ed.settle();
  check((await page.locator('.jdv-tool[data-tool="scissors"]').getAttribute('title')) === 'Scissors (C)', 'the strip button says "Scissors (C)"');
  await page.keyboard.press('c');
  t = await ed.tool();
  check(t.id === 'scissors' && /^Click on the outline of a path/.test(t.hint), 'the C key picks Scissors');
  // an open path becomes two
  steps = (await ed.state()).steps;
  await ed.click([6.5, 5]);
  st = await ed.state();
  const paths = await ed.paths();
  const left = paths.find((q) => q.id === open1);
  check(paths.length === 4 && left.subpaths[0].segs.length === 1, 'a click on an open path cuts it into two paths (one more path in the drawing)');
  check(at(left.subpaths[0].segs.at(-1).p, [6.5, 5]) && st.steps === steps + 1 && st.undo === 'Cut path', 'the first piece ends at the cut; ONE undo step, named Cut path');
  check(paths.some((q) => at(q.subpaths[0].start, [6.5, 5]) && at(q.subpaths[0].segs.at(-1).p, [10, 5])), 'the second piece starts at the cut and runs on');
  // a closed path becomes one open path that starts and ends at the cut
  await ed.click([2.5, 7]);
  const cutRect = (await ed.item(rc));
  check(!cutRect.subpaths[0].closed && at(cutRect.subpaths[0].start, [2.5, 7]) && at(cutRect.subpaths[0].segs.at(-1).p, [2.5, 7]) && cutRect.shape === null, 'a closed path becomes ONE open path that starts and ends at the cut (the live shape is a plain path now)');
  // near a point: cut at the point
  await ed.click([7.03, 3.02]);
  const parts = (await ed.paths()).filter((q) => [5, 3].includes(Math.round(q.subpaths[0].start[1])) && q.subpaths[0].start[1] === 3 && q.subpaths[0].segs.length === 1);
  check(parts.some((q) => at(q.subpaths[0].segs.at(-1).p, [7, 3], 1e-9)) && parts.some((q) => at(q.subpaths[0].start, [7, 3], 1e-9)), 'a click near a point cuts at that point exactly');
  // the end of a path cannot be cut
  steps = (await ed.state()).steps;
  await ed.click([5, 3]);
  check((await ed.state()).steps === steps && (await toasts()).some((x) => /^error:Cut inside the path/.test(x)), `a cut at the end of a path says why not: ${(await toasts()).join(' | ')}`);
  // nothing there: nothing happens
  steps = (await ed.state()).steps;
  await ed.click([9, 7.5]);
  check((await ed.state()).steps === steps, 'a click away from every outline does nothing');
  await ed.moveTo([6, 5]);
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-scissors'));

  // ================= Eyedropper =================
  await page.keyboard.press('v');
  await ed.click([10.5, 0.4]);
  const [ra, rb, rcc, rd] = await ed.addRects([
    { x: 1, y: 1, w: 2, h: 1.5, fill: '#e2574a' },
    { x: 4, y: 1, w: 2, h: 1.5, fill: '#4ae27a' },
    { x: 7, y: 1, w: 2, h: 1.5, fill: '#4a90e2' },
    { x: 1, y: 3, w: 2, h: 1.5, fill: '#fafa00', extra: { style: { fill: { color: '#fafa00' }, stroke: { color: '#aa00aa', width: 0.1 } } } },
  ]);
  await page.keyboard.press('Escape');
  await ed.settle();
  check((await page.locator('.jdv-tool[data-tool="eyedropper"]').getAttribute('title')).split('\n')[0] === 'Eyedropper (I)', 'the strip button says "Eyedropper (I)"');
  await page.keyboard.press('i');
  t = await ed.tool();
  check(t.id === 'eyedropper' && /^Select what to paint/.test(t.hint), 'the I key picks the Eyedropper');
  steps = (await ed.state()).steps;
  await ed.click([2, 1.7]);
  check((await ed.state()).steps === steps && (await toasts()).some((x) => /^warn:Select the objects to paint first/.test(x)), 'with nothing selected it says what to do');
  await ed.select([rb]);
  await ed.click([2, 1.7]);
  st = await ed.state();
  const b = await ed.item(rb);
  const a = await ed.item(ra);
  check(b.style.fill.color === '#e2574a' && b.style.stroke.color === a.style.stroke.color && st.steps === steps + 1 && st.undo === 'Change appearance', 'a click on an object copies its look onto the selection (ONE undo step, Change appearance)');
  check(JSON.stringify(b.subpaths) === JSON.stringify((await ed.item(rb)).subpaths) && st.selection.join() === rb, 'the selection stays, nothing else changed');
  // Shift: only the colour under the pointer, as the fill
  await ed.select([rcc]);
  steps = (await ed.state()).steps;
  await ed.click([2, 1.7], { shift: true });
  let c = await ed.item(rcc);
  check(c.style.fill.color === '#e2574a' && c.style.stroke.color === '#222222' && (await ed.state()).steps === steps + 1 && (await ed.state()).undo === 'Change fill', `Shift-click on a fill copies only that colour as the fill: ${c.style.fill.color}`);
  await ed.click([1, 3.75], { shift: true }); // the line of the yellow rectangle (purple, 0.1 in wide)
  c = await ed.item(rcc);
  check(c.style.fill.color === '#aa00aa' && c.style.stroke.color === '#222222', `Shift-click on a line copies the line's colour (as the fill): ${c.style.fill.color}`);
  void rd;
  console.log('shots', await shotBoth(page, 'jdvector-eyedropper'));
  noErrors(errors);
} finally {
  await ed.close();
}
