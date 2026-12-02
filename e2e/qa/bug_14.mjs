// BUG 14 (missing feature in the status bar) - the zoom readout cannot be typed into (NAV-17).
// Repro: look at the zoom readout at the right of the status bar (100%). Click it: a list of levels opens (that works). Close it, click the readout
//   again, type 250 and press Enter.
// Wrong now: the readout is a plain button; typing goes nowhere useful and the zoom does not become 250 %.
// Correct: a typed value such as 250 sets the zoom to 250 % (the list may stay as well).
// Run: node e2e/qa/bug_14.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 14;
try {
  const { page } = ed;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const V = () => page.evaluate(() => { const v = window.jdvector.app.view; return { zoom: v.zoom, ox: v.ox, oy: v.oy, s: v.s }; });
  const fire = (x, y, dx, dy, o = {}) => page.evaluate(([x, y, dx, dy, c, s, a]) => {
    window.jdvector.app.stage.canvas.dispatchEvent(new WheelEvent("wheel", { clientX: x, clientY: y, deltaX: dx, deltaY: dy, ctrlKey: c, shiftKey: s, altKey: a, bubbles: true, cancelable: true }));
  }, [x, y, dx, dy, !!o.ctrl, !!o.shift, !!o.alt]);
  const centre = () => page.evaluate(() => { const r = window.jdvector.app.stage.canvas.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  const setView = async (z, c) => { await page.evaluate(([z, p]) => { const a = window.jdvector.app; a.view.zoom = z; a.view.ox = a.view.w / 2 - p[0] * a.view.s; a.view.oy = a.view.h / 2 + p[1] * a.view.s; a.view.changed(); }, [z, c]); await ed.frames(); };

  await setView(1, [12, 8]);
  const z = page.locator(".jdv-st-zoom");
  await z.click(); await sleep(150); await page.keyboard.press("Escape"); await sleep(100);
  await z.click(); await sleep(150);
  const input = page.locator(".jdv-st-zoom input, .jdv-menu input");
  if (await input.count()) { await input.first().fill("250"); await input.first().press("Enter"); }
  else { await page.keyboard.type("250"); await page.keyboard.press("Enter"); }
  await ed.frames(); await sleep(150);
  const v = await V();
  console.log(`zoom after typing 250 into the readout: ${v.zoom}`);
  if (Math.abs(v.zoom - 2.5) > 0.001) failed = `typing 250 in the zoom readout leaves zoom at ${v.zoom} (want 2.5)`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
