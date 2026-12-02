// BUG 12 (blocks normal work on a touchpad) - a touchpad flick that starts with one big delta zooms instead of panning (NAV-06d).
// Repro: scroll two fingers fast on a touchpad: the first wheel event is large (about 96) and the following ones shrink (70, 52, 38 ... 2), all vertical, no Ctrl.
//   (Dispatched here as WheelEvents with those deltas, 16 ms apart.)
// Wrong now: the drawing zooms out (zoom 1 -> 0.71) because the lone first event with |dy| >= 40 is taken for a mouse notch.
// Correct: the flick pans (zoom stays 1); only an isolated event with no follow-up inside the gesture window counts as a notch.
// Run: node e2e/qa/bug_12.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 12;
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
  const [x, y] = await centre(); const v0 = await V();
  for (const d of [96, 70, 52, 38, 27, 19, 13, 9, 6, 4, 2]) { await fire(x, y, 0, d); await sleep(16); }
  await sleep(250); await ed.frames();
  const v1 = await V();
  console.log(`zoom ${v0.zoom} -> ${v1.zoom}; oy ${v0.oy} -> ${v1.oy}`);
  if (v1.zoom !== v0.zoom) failed = `a flick starting at 96 zoomed the drawing (zoom ${v0.zoom} -> ${v1.zoom.toFixed(4)}) instead of panning`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
