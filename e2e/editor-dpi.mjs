// The drawing area on screens that are not at 100 %: Windows at 125, 150 and 200 % gives the page 1.25, 1.5 and 2 device pixels per
// CSS pixel. The canvases must hold exactly that many pixels (a size that is a little off blurs everything), the mouse (CSS pixels)
// must still land on the right place of the drawing, what is drawn must be where the document says it is, and a window that is dragged
// to a screen with another scale must draw itself again without being touched.
import { startEditor, check, noErrors, shot } from './helpers/editor.mjs';

const RED = [226, 87, 74];
const close = (a, b, eps) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= eps);
const flat = (x, y, w, h, fill) => ({
  type: 'path',
  shape: { kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 },
  style: { fill: { color: fill }, stroke: null }, // no outline: the edge of the picture is the edge of the shape
});

/** The canvases as the page has them: the box in CSS pixels and the pixels it holds. */
const canvases = (page) => page.evaluate(() => {
  const a = window.jdvector.app;
  a.stage.drawNow();
  const q = (c) => {
    const r = c.getBoundingClientRect();
    return { css: [r.width, r.height], px: [c.width, c.height] };
  };
  return { ratio: window.devicePixelRatio, view: q(a.stage.canvas), h: q(a.stage.rulerH), v: q(a.stage.rulerV) };
});
const holdsExactly = (c, ratio) => c.px[0] === Math.round(c.css[0] * ratio) && c.px[1] === Math.round(c.css[1] * ratio);

/**
 * Where the red begins and ends along a line of the canvas, in device pixels: the first and the last pixel that is the shape's colour.
 * `axis` 'x' reads a row at doc y = `at`, 'y' reads a column at doc x = `at`.
 */
const redSpan = (page, axis, at) => page.evaluate(([ax, v, red]) => {
  const a = window.jdvector.app;
  a.stage.drawNow();
  const c = a.stage.canvas;
  const d = window.devicePixelRatio;
  const [sx, sy] = a.view.toScreen(ax === 'x' ? [0, v] : [v, 0]);
  const ctx = c.getContext('2d');
  const n = ax === 'x' ? c.width : c.height;
  const data = ax === 'x' ? ctx.getImageData(0, Math.round(sy * d), c.width, 1).data : ctx.getImageData(Math.round(sx * d), 0, 1, c.height).data;
  let first = -1;
  let last = -1;
  for (let i = 0; i < n; i++) {
    const hit = Math.abs(data[i * 4] - red[0]) < 10 && Math.abs(data[i * 4 + 1] - red[1]) < 10 && Math.abs(data[i * 4 + 2] - red[2]) < 10;
    if (hit) {
      if (first < 0) first = i;
      last = i;
    }
  }
  return [first, last + 1];
}, [axis, at, RED]);
/** Where the document says a point is, in device pixels of the main canvas. */
const devicePx = (page, pt) => page.evaluate((p) => {
  const [x, y] = window.jdvector.app.view.toScreen(p);
  return [x * window.devicePixelRatio, y * window.devicePixelRatio];
}, pt);

for (const ratio of [1.25, 1.5, 2]) {
  const ed = await startEditor({ deviceScaleFactor: ratio });
  const { page, errors } = ed;
  const say = (text) => `${text} (screen at ${ratio * 100}%)`;
  try {
    const [id] = await ed.addItems([flat(2, 2, 3, 2, '#e2574a')]);
    await ed.settle();
    await ed.frames();

    // ═════════ the canvases hold exactly what the screen shows ═════════
    let c = await canvases(page);
    check(c.ratio === ratio, say(`the page really runs at ${ratio} device pixels per CSS pixel`));
    check(holdsExactly(c.view, ratio) && holdsExactly(c.h, ratio) && holdsExactly(c.v, ratio), say(`the drawing and both rulers hold ${ratio} pixels per CSS pixel exactly: ${c.view.px} for a box of ${c.view.css}`));

    // ═════════ what is drawn is where the document says ═════════
    const [l, r] = await redSpan(page, 'x', 3);
    const [wantL, wantR] = [(await devicePx(page, [2, 3]))[0], (await devicePx(page, [5, 3]))[0]];
    check(Math.abs(l - wantL) <= 1.5 && Math.abs(r - wantR) <= 1.5, say(`the left and right edges are where the document puts them: ${l} and ${r}, wanted ${wantL.toFixed(1)} and ${wantR.toFixed(1)}`));
    const [t, b] = await redSpan(page, 'y', 3.5);
    const [wantT, wantB] = [(await devicePx(page, [3.5, 4]))[1], (await devicePx(page, [3.5, 2]))[1]];
    check(Math.abs(t - wantT) <= 1.5 && Math.abs(b - wantB) <= 1.5, say(`the top and bottom edges as well: ${t} and ${b}, wanted ${wantT.toFixed(1)} and ${wantB.toFixed(1)}`));
    check(close(await ed.pixel([3.5, 3]), RED, 2) && close(await ed.pixel([1, 1]), [255, 255, 255], 2), say('inside the shape the pixel is its colour, beside it the paper'));

    // ═════════ the mouse lands on the right place ═════════
    await ed.click([3.5, 3]);
    check((await ed.state()).selection.join() === id, say('a click in the middle of the shape selects it'));
    const [edgeX, edgeY] = await ed.point([2, 3]);
    await page.mouse.click(edgeX - 12, edgeY);
    check((await ed.state()).selection.length === 0, say('a click twelve pixels outside it selects nothing'));
    await page.mouse.click(edgeX + 3, edgeY);
    check((await ed.state()).selection.join() === id, say('a click three pixels inside its edge selects it'));
    await ed.moveTo([3.5, 2.5]);
    await ed.frames();
    const coords = (await ed.statusText()).coords;
    check(/^X: 3 1\/2"\s+Y: 2 1\/2"$/.test(coords.trim()), say(`the status bar reads the pointer's place: "${coords.trim()}"`));

    // ═════════ a drag moves by what the mouse moved ═════════
    await ed.drag([3.5, 3], [4.5, 2.5]);
    const moved = await ed.bounds(id);
    check(Math.abs(moved[0] - 3) < 0.02 && Math.abs(moved[1] - 1.5) < 0.02 && Math.abs(moved[2] - 6) < 0.02 && Math.abs(moved[3] - 3.5) < 0.02, say(`dragging by 1 inch right and half an inch down moves it by that: ${moved.map((v) => v.toFixed(3))}`));
    check((await ed.state()).undo === 'Move', say('and it is one undo step named Move'));

    // ═════════ the wheel zooms toward the pointer ═════════
    const at = await ed.point([6, 3]);
    await page.mouse.move(at[0], at[1]);
    const before = await ed.docAt(at[0], at[1]);
    const zoom0 = (await ed.state()).zoom;
    await page.mouse.wheel(0, -200); // the page gets this divided by the screen's scale, so the zoom steps differ a little from screen to screen
    await ed.frames();
    const after = await ed.docAt(at[0], at[1]);
    const grew = (await ed.state()).zoom / zoom0;
    check(grew > 1.05 && Math.abs(after[0] - before[0]) < 0.01 && Math.abs(after[1] - before[1]) < 0.01, say(`the point under the pointer stays under it while the wheel zooms in (x${grew.toFixed(2)}): ${before.map((v) => v.toFixed(3))} then ${after.map((v) => v.toFixed(3))}`));
    c = await canvases(page);
    check(holdsExactly(c.view, ratio), say('and the canvas still holds exactly what the screen shows'));
    check(close(await ed.pixel([4.5, 2.5]), RED, 2), say('the shape is drawn where it was moved to'));

    if (ratio === 2) {
      // ═════════ the window is dragged to a screen with another scale ═════════
      await page.keyboard.press('Control+0');
      await ed.frames();
      await shot(page, 'jdvector-editor-dpi-200');
      const cdp = await page.context().newCDPSession(page);
      for (const next of [1, 1.5, 1.25]) {
        // a listener of the test's own: did the browser say the scale changed? (newer headless builds' screen emulation does not)
        await page.evaluate(() => {
          window.__ratioEvent = false;
          window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change', () => { window.__ratioEvent = true; }, { once: true });
        });
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 940, deviceScaleFactor: next, mobile: false });
        await page.waitForFunction((n) => window.devicePixelRatio === n, next, { timeout: 5000 });
        if (!(await page.waitForFunction(() => window.__ratioEvent, null, { timeout: 1500 }).then(() => true, () => false))) {
          console.log(`skip - moved to a screen at ${next * 100}%: this browser's screen emulation sends no scale change, so no page can notice it (a window moved to another screen does)`);
          continue;
        }
        let ok = true;
        try {
          // nothing is touched: the page has to notice by itself and draw again at the new scale
          await page.waitForFunction(() => {
            const a = window.jdvector.app;
            const k = (cv) => cv.width === Math.round(cv.getBoundingClientRect().width * window.devicePixelRatio) && cv.height === Math.round(cv.getBoundingClientRect().height * window.devicePixelRatio);
            return k(a.stage.canvas) && k(a.stage.rulerH) && k(a.stage.rulerV);
          }, null, { timeout: 3000 });
        } catch {
          ok = false;
        }
        c = await canvases(page);
        check(ok && holdsExactly(c.view, next) && holdsExactly(c.h, next) && holdsExactly(c.v, next), `moved to a screen at ${next * 100}%: the drawing and both rulers draw themselves again at the new scale (${c.view.px} for a box of ${c.view.css})`);
      }
      check(close(await ed.pixel([4.5, 2.5]), RED, 2), 'and the picture is the same one');
    }
    noErrors(errors);
  } finally {
    await ed.close();
  }
}
