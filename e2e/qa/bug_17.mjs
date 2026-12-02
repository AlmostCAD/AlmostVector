// BUG 17 (ODD, trips people at 50 % zoom) - with a small part selected, a plain click on the sheet next to it keeps the small part selected.
// Repro: a 10" x 6" plate with a 1/2" square on it, zoom 50 %. Select the small part (its box is 18 px). Click the plate 7 px outside the corner of that box (no drag).
// Wrong now: the small part stays selected; the plate is not picked until the click is about 10 px outside the box (the rotate zone swallows plain clicks too).
// Correct: a click that does not move picks whatever is under it (the plate here); the rotate zone is for dragging only. (Or the zone is a few px wide.)
// Run: node e2e/qa/bug_17.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const [plate, hole] = await ed.addItems([rect(2, 2, 10, 6, '#cccccc'), rect(2.75, 6.75, 0.5, 0.5, '#e2574a')]); await ed.settle();
  await page.evaluate(() => { const a = window.jdvector.app; a.view.zoom = 0.5; a.view.ox = a.view.w / 2 - 7 * a.view.s; a.view.oy = a.view.h / 2 + 5 * a.view.s; a.view.changed(); });
  await ed.frames();
  await page.keyboard.press('v'); await ed.select([hole]); await ed.frames();
  const [x, y] = await ed.point([3, 7]);
  await page.mouse.click(x + 14, y + 14); await ed.frames();
  const s = (await ed.state()).selection;
  console.log(`click 14 px right/down of the hole centre (7 px outside the box corner): selected ${s} (plate ${plate}, hole ${hole})`);
  if (!s.includes(plate)) failed = `the click 7 px outside the small part's box did not pick the plate (selection ${s})`;
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 17): ${failed}`); process.exit(1); }
console.log('PASS (bug 17)');
process.exit(0);
