// BUG 25 (small) - INFO while moving a part shows only dX and dY, not the distance and angle.
// Repro: draw a rectangle, select it, drag it by (+2, -1) with the Selection tool, and read the INFO panel before releasing.
// Wrong now: the rows read dX 2" and dY -1" only. The Info spec says INFO "shows the change and the angle" while moving.
// Correct: D (distance, 2.236") and Angle (-26.57 degrees) are shown as well, while the button is down.
// Run: node e2e/qa/bug_25.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const [a] = await ed.addItems([rect(3, 4, 3, 2)]);
  await ed.settle(); await page.keyboard.press('v'); await ed.select([a]); await ed.frames();
  await ed.drag([4.5, 5], [6.5, 4], { steps: 10, hold: true }); await ed.frames();
  const rows = await page.locator('.jdv-info .jdv-prow').evaluateAll((rs) => Object.fromEntries(rs.map((r) => [r.querySelector('.jdv-plabel')?.textContent ?? '', (r.querySelector('.jdv-pval')?.style.visibility === 'hidden' ? '' : r.querySelector('.jdv-pval')?.textContent) ?? '']).filter((x) => x[1])));
  await page.mouse.up(); await ed.frames();
  console.log(`INFO rows during the move: ${JSON.stringify(rows)}`);
  if (!(rows.D && rows.Angle)) failed = `INFO during a move shows ${JSON.stringify(rows)}: no D and no Angle`;
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 25): ${failed}`); process.exit(1); }
console.log('PASS (bug 25)');
process.exit(0);
