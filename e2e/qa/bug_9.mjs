// BUG 9 (blocks normal work with stacked parts) - there is no way to select the object underneath (ST-22, SEL-18).
// Repro: two rectangles exactly on top of each other. Click them (front one is selected). Ctrl+Alt+click the same spot; also try a plain Alt+click.
// Wrong now: the front one stays selected every time; a part hidden behind another can only be reached by moving the front one away.
// Correct: Ctrl+Alt+click selects the one behind, and again selects the front one (cycles through the stack).
// Run: node e2e/qa/bug_9.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 9;
try {
  const { page } = ed;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const [back, front] = await ed.addItems([rect(4, 5, 2, 1.5, "#4a90e2"), rect(4, 5, 2, 1.5)]); await ed.settle();
  await page.keyboard.press("v");
  const S = async () => (await ed.state()).selection;
  await ed.click([5, 5.75]); const a = await S();
  await ed.click([5, 5.75], { ctrl: true, alt: true }); const b = await S();
  await ed.click([5, 5.75], { ctrl: true, alt: true }); const c = await S();
  console.log(`front ${front} back ${back}: click ${a} -> Ctrl+Alt+click ${b} -> again ${c}`);
  if (!(a[0] === front && b[0] === back && c[0] === front)) failed = `Ctrl+Alt+click does not select the object behind (click ${a}, then ${b}, then ${c})`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
