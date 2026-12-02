// BUG 11 (small, slows a common job) - Enter with a part selected does not open the Move dialog (ST-24, SEL-20).
// Repro: draw a rectangle, select it with the Selection tool (V), press Enter.
// Wrong now: nothing happens.
// Correct: the Move dialog opens (exact Horizontal / Vertical distance).
// Run: node e2e/qa/bug_11.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 11;
try {
  const { page } = ed;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const V = () => page.evaluate(() => { const v = window.jdvector.app.view; return { zoom: v.zoom, ox: v.ox, oy: v.oy, s: v.s }; });
  const fire = (x, y, dx, dy, o = {}) => page.evaluate(([x, y, dx, dy, c, s, a]) => {
    window.jdvector.app.stage.canvas.dispatchEvent(new WheelEvent("wheel", { clientX: x, clientY: y, deltaX: dx, deltaY: dy, ctrlKey: c, shiftKey: s, altKey: a, bubbles: true, cancelable: true }));
  }, [x, y, dx, dy, !!o.ctrl, !!o.shift, !!o.alt]);
  const centre = () => page.evaluate(() => { const r = window.jdvector.app.stage.canvas.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  const setView = async (z, c) => { await page.evaluate(([z, p]) => { const a = window.jdvector.app; a.view.zoom = z; a.view.ox = a.view.w / 2 - p[0] * a.view.s; a.view.oy = a.view.h / 2 + p[1] * a.view.s; a.view.changed(); }, [z, c]); await ed.frames(); };

  const [id] = await ed.addItems([rect(4, 5, 2, 1.5)]); await ed.settle();
  await page.keyboard.press("v"); await ed.select([id]); await ed.frames();
  await page.keyboard.press("Enter"); await sleep(300);
  const d = await ed.dialog();
  console.log(`dialog after Enter: ${d ? d.title : "none"}`);
  if (!(d && /move/i.test(d.title))) failed = `Enter on a selected part opens no Move dialog (${d ? d.title : "no dialog"})`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
