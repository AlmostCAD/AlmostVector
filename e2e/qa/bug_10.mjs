// BUG 10 (blocks editing inside groups) - there is no isolation mode: double-clicking a group does nothing (ST-23, SEL-19, ISO-1).
// Repro: two rectangles side by side, select both, Ctrl+G, deselect, double-click one of them, then click it once.
// Wrong now: nothing changes (no breadcrumb, no dimming, no status text) and the single click selects the whole group again.
// Correct: double-click enters the group (a breadcrumb or status line says so, the rest is dimmed) and a click then selects one member alone.
// Run: node e2e/qa/bug_10.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 10;
try {
  const { page } = ed;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const [r1, r2] = await ed.addItems([rect(2, 6, 2, 1.5), rect(6, 6, 2, 1.5, "#4a90e2")]); await ed.settle();
  await page.keyboard.press("v"); await ed.select([r1, r2]); await page.keyboard.press("Control+g"); await ed.frames();
  await page.keyboard.press("Control+Shift+a"); await ed.frames();
  const [x, y] = await ed.point([3, 6.75]);
  await page.mouse.dblclick(x, y); await ed.frames(); await sleep(200);
  const crumb = await page.evaluate(() => !!document.querySelector(".jdv-crumb, .jdv-isolation, [class*=isolat], [class*=bread]"));
  const st = await ed.statusText();
  await ed.click([3, 6.75]);
  const s = (await ed.state()).selection;
  console.log(`breadcrumb ${crumb}; status "${st.hint}" / "${st.sel}"; selected after a click: ${s}`);
  if (!(crumb || /isolat/i.test(`${st.hint}${st.sel}`)) || s.length !== 1 || s[0] !== r1) failed = `double-click on a group member does not isolate it (breadcrumb ${crumb}, status "${st.sel}", selection ${s})`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
