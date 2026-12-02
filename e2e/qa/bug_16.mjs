// BUG 16 (confusing label) - clicking the "Width" label in the Rectangle dialog does not copy the Height into it (AT-13, C12, P2).
// Repro: Rectangle tool, click the sheet (dialog opens). Type 7 in Height. Click the word "Width".
// Wrong now: Width keeps its old value (4"); the label is only a label.
// Correct: clicking the Width label copies the Height value into Width (and the Height label copies Width), so a square needs one number.
// Run: node e2e/qa/bug_16.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 16;
try {
  const { page } = ed;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const V = () => page.evaluate(() => { const v = window.jdvector.app.view; return { zoom: v.zoom, ox: v.ox, oy: v.oy, s: v.s }; });
  const fire = (x, y, dx, dy, o = {}) => page.evaluate(([x, y, dx, dy, c, s, a]) => {
    window.jdvector.app.stage.canvas.dispatchEvent(new WheelEvent("wheel", { clientX: x, clientY: y, deltaX: dx, deltaY: dy, ctrlKey: c, shiftKey: s, altKey: a, bubbles: true, cancelable: true }));
  }, [x, y, dx, dy, !!o.ctrl, !!o.shift, !!o.alt]);
  const centre = () => page.evaluate(() => { const r = window.jdvector.app.stage.canvas.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  const setView = async (z, c) => { await page.evaluate(([z, p]) => { const a = window.jdvector.app; a.view.zoom = z; a.view.ox = a.view.w / 2 - p[0] * a.view.s; a.view.oy = a.view.h / 2 + p[1] * a.view.s; a.view.changed(); }, [z, c]); await ed.frames(); };

  await page.keyboard.press("m"); await ed.frames();
  await ed.click([5, 5]); await ed.waitDialog("RECTANGLE");
  const h = ed.dialogInput("Height"); await h.click(); await h.fill("7");
  await page.locator(".jdv-shade").last().locator("label.jdv-field > span:text-is(\"Width\")").click();
  const w = await ed.dialogInput("Width").inputValue();
  console.log(`Width after clicking its label: ${w}`);
  if (w.replace(/[^0-9.\/]/g, "") !== "7") failed = `Width is "${w}" after clicking its label (want 7)`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
