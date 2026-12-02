// BUG 27 (confusing label) - the right-click menu on a part has a row called just "Make"; it makes a compound path.
// Repro: draw two rectangles, select both, right-click one of them. Look for the row between "Isolate Selected Group" and "Transform".
// Wrong now: the row reads "Make" (the Object menu's "Compound Path > Make" without its submenu name), and "Make Guides" is the last row of the same menu,
//            so a person cannot tell what "Make" makes (Ctrl+8 shortcut shown beside it).
// Correct: the row says what it makes, for example "Make Compound Path" (and Release Compound Path when one is selected).
// Run: node e2e/qa/bug_27.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const ids = await ed.addItems([rect(3, 4, 2, 2), rect(7, 4, 2, 2, '#4a90e2')]);
  await ed.settle(); await page.keyboard.press('v'); await ed.select(ids); await ed.frames();
  const [x, y] = await ed.point([4, 5]);
  await page.mouse.click(x, y, { button: 'right' }); await ed.settleUi();
  const labels = await page.evaluate(() => [...document.querySelectorAll('.jdv-menu:not(.sub) > .jdv-menu-item .jdv-menu-label')].map((l) => l.textContent));
  await page.keyboard.press('Escape');
  console.log(`menu rows: ${labels.join(' | ')}`);
  if (labels.includes('Make')) failed = 'a row is called just "Make" (it makes a compound path); say "Make Compound Path"';
  else if (!labels.some((l) => /compound/i.test(l))) failed = 'no row names the compound path';
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 27): ${failed}`); process.exit(1); }
console.log('PASS (bug 27)');
process.exit(0);
