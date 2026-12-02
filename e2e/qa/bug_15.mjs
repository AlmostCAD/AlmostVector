// BUG 15 (missing command) - Shift+Ctrl+B does not hide the bounding box (ST-31, SEL-24).
// Repro: select a rectangle with the Selection tool, press Shift+Ctrl+B, then drag the top-right corner handle outward.
// Wrong now: the handles are still there and the part is scaled.
// Correct: the bounding box and its handles are hidden and do not respond (the drag moves the part or does nothing); the same keys bring them back.
// Run: node e2e/qa/bug_15.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 15;
try {
  const { page } = ed;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const V = () => page.evaluate(() => { const v = window.jdvector.app.view; return { zoom: v.zoom, ox: v.ox, oy: v.oy, s: v.s }; });
  const fire = (x, y, dx, dy, o = {}) => page.evaluate(([x, y, dx, dy, c, s, a]) => {
    window.jdvector.app.stage.canvas.dispatchEvent(new WheelEvent("wheel", { clientX: x, clientY: y, deltaX: dx, deltaY: dy, ctrlKey: c, shiftKey: s, altKey: a, bubbles: true, cancelable: true }));
  }, [x, y, dx, dy, !!o.ctrl, !!o.shift, !!o.alt]);
  const centre = () => page.evaluate(() => { const r = window.jdvector.app.stage.canvas.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  const setView = async (z, c) => { await page.evaluate(([z, p]) => { const a = window.jdvector.app; a.view.zoom = z; a.view.ox = a.view.w / 2 - p[0] * a.view.s; a.view.oy = a.view.h / 2 + p[1] * a.view.s; a.view.changed(); }, [z, c]); await ed.frames(); };

  const [id] = await ed.addItems([rect(2, 6, 2, 1.5)]); await ed.settle();
  await page.keyboard.press("v"); await ed.select([id]); await ed.frames();
  await page.keyboard.press("Control+Shift+b"); await ed.frames();
  const b0 = await ed.bounds(id);
  await ed.drag([b0[2], b0[3]], [b0[2] + 1, b0[3] + 1]);
  const b = await ed.bounds(id);
  console.log(`bounds ${b0.map((n) => +n.toFixed(3))} -> ${b.map((n) => +n.toFixed(3))}`);
  if (Math.abs((b[2] - b[0]) - (b0[2] - b0[0])) > 0.01) failed = `the corner handle still scales the part with the box hidden (width ${(b0[2]-b0[0]).toFixed(2)} -> ${(b[2]-b[0]).toFixed(2)})`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
