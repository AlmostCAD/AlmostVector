// BUG 6 (blocks the live-shape corner edit) - a selected live rectangle has no corner-radius widgets (AT-50/51, LS1).
// Repro: draw a 4" x 2" Rectangle (live shape, radius 0), select it with the Selection tool, press about 10 px inside its top-left corner and drag
// 0.25" toward the middle.
// Wrong now: no widget is there; the press moves the whole rectangle (radius stays 0, the shape slides by the drag).
// Correct: a small widget sits just inside each corner; dragging it sets the corner radius on all four corners (r 0.25), one undo step "Change shape".
// Run: node e2e/qa/bug_6.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 6;
try {
  const { page } = ed;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const [id] = await ed.addItems([rect(4, 4, 4, 2)]); await ed.settle();
  await page.keyboard.press("v"); await ed.select([id]); await ed.frames();
  const [cx, cy] = await ed.point([4, 6]);
  const b0 = await ed.bounds(id);
  let got = null;
  for (const off of [10, 7, 12, 14]) {
    await page.mouse.move(cx + off, cy + off); await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(cx + off + (21.6 * i) / 6, cy + off + (21.6 * i) / 6);
    await page.mouse.up(); await ed.frames();
    const it = await ed.item(id);
    if (it.shape && it.shape.r > 0) { got = it.shape.r; break; }
    await page.keyboard.press("Control+z"); await ed.frames();
  }
  const b1 = await ed.bounds(id);
  console.log(`radius after dragging a corner widget: ${got}; bounds ${b0.join(",")} -> ${b1.join(",")}`);
  if (!(got > 0.2 && got < 0.3)) failed = `no corner widget: radius stays 0 (the press at 7-14 px inside the corner moves the shape instead)`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
