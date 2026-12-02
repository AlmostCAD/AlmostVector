// BUG 8 (loses work) - Ctrl+Z while a Pen anchor is being dragged removes an anchor that was already placed.
// Repro: Pen tool, click (2,2), click (4,2), press at (6,2) and drag out a handle to (7,3) WITHOUT releasing, press Ctrl+Z, release the mouse.
// Wrong now: Undo during the drag deletes the second anchor (2 anchors become 1 and stay 1 after the release).
// Correct: either Undo is ignored until the button is up, or it only drops the point being dragged; the two placed anchors stay.
// Run: node e2e/qa/bug_8.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 8;
try {
  const { page } = ed;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  await page.keyboard.press("p"); await ed.frames();
  await ed.click([2, 2]); await ed.click([4, 2]);
  const n = async () => { const ps = await ed.paths(); return ps[0] ? ps[0].subpaths[0].segs.length + 1 : 0; };
  const [x, y] = await ed.point([6, 2]); const [x2, y2] = await ed.point([7, 3]);
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(x + ((x2 - x) * i) / 6, y + ((y2 - y) * i) / 6);
  await ed.frames();
  const before = await n();
  await page.keyboard.press("Control+z"); await ed.frames();
  const during = await n();
  await page.mouse.up(); await ed.frames();
  const after = await n();
  console.log(`anchors: ${before} while dragging, ${during} after Ctrl+Z, ${after} after release`);
  if (during < 2 || after < 2) failed = `Ctrl+Z mid-drag removed a placed anchor (${before} -> ${during} -> ${after}, the two clicked anchors must stay)`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
