// BUG 13 (missing gesture) - Ctrl+Space + click does not zoom in, Ctrl+Alt+Space + click does not zoom out (NAV-10).
// Repro: with any tool (Rectangle here), hold Ctrl+Space and click the canvas; then hold Ctrl+Alt+Space and click.
// Wrong now: nothing happens; zoom stays 100 %.
// Correct: the first click zooms in one step about the click (the point under the pointer stays put), the second zooms out; the tool you had comes back.
// Run: node e2e/qa/bug_13.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 13;
try {
  const { page } = ed;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const V = () => page.evaluate(() => { const v = window.jdvector.app.view; return { zoom: v.zoom, ox: v.ox, oy: v.oy, s: v.s }; });
  const fire = (x, y, dx, dy, o = {}) => page.evaluate(([x, y, dx, dy, c, s, a]) => {
    window.jdvector.app.stage.canvas.dispatchEvent(new WheelEvent("wheel", { clientX: x, clientY: y, deltaX: dx, deltaY: dy, ctrlKey: c, shiftKey: s, altKey: a, bubbles: true, cancelable: true }));
  }, [x, y, dx, dy, !!o.ctrl, !!o.shift, !!o.alt]);
  const centre = () => page.evaluate(() => { const r = window.jdvector.app.stage.canvas.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  const setView = async (z, c) => { await page.evaluate(([z, p]) => { const a = window.jdvector.app; a.view.zoom = z; a.view.ox = a.view.w / 2 - p[0] * a.view.s; a.view.oy = a.view.h / 2 + p[1] * a.view.s; a.view.changed(); }, [z, c]); await ed.frames(); };

  await setView(1, [12, 8]); await page.keyboard.press("m"); await ed.frames();
  const [x, y] = await centre(); const v0 = await V();
  await page.mouse.move(x, y);
  await page.keyboard.down("Control"); await page.keyboard.down("Space"); await ed.frames();
  await page.mouse.click(x, y); await ed.frames();
  await page.keyboard.up("Space"); await page.keyboard.up("Control"); await ed.frames();
  const v1 = await V();
  await page.keyboard.down("Control"); await page.keyboard.down("Alt"); await page.keyboard.down("Space"); await ed.frames();
  await page.mouse.click(x, y); await ed.frames();
  await page.keyboard.up("Space"); await page.keyboard.up("Alt"); await page.keyboard.up("Control"); await ed.frames();
  const v2 = await V();
  const tool = await page.evaluate(() => window.jdvector.app.tool.id);
  console.log(`zoom ${v0.zoom} -> ${v1.zoom} -> ${v2.zoom}; tool ${tool}`);
  if (!(v1.zoom > v0.zoom && v2.zoom < v1.zoom)) failed = `Ctrl+Space+click / Ctrl+Alt+Space+click do not zoom (zoom ${v0.zoom} -> ${v1.zoom} -> ${v2.zoom})`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
