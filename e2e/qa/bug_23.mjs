// BUG 23 (blocks keyboard work) - the menu bar cannot be worked with the keyboard: no Left / Right between menus, no Alt+letter, no F10.
// Repro: click Select in the menu bar (the menu opens). Press Right, then Left. Close it. Press Alt+F; press F10.
// Wrong now: Right and Left leave the Select menu open (the neighbouring menu does not open); Alt+F, F10 and a lone Alt do nothing.
//            (Up / Down / Enter / Esc do work inside an open menu.)
// Correct: with a menu open, Right opens the next menu and Left the previous one (wrapping); Alt+F opens File; F10 (or Alt alone) puts the
//          keyboard on the menu bar, as in every desktop drawing program.
// Run: node e2e/qa/bug_23.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const open = () => page.evaluate(() => [...document.querySelectorAll('.jdv-menubtn')].filter((b) => b.classList.contains('open') || b.classList.contains('active') || b.getAttribute('aria-expanded') === 'true').map((b) => b.textContent));
  const closeAll = async () => { for (let i = 0; i < 4 && (await page.locator('.jdv-menu').count()); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(60); } };
  await ed.openMenu('Select');
  const start = (await open()).join();
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(150); const right = (await open()).join();
  await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(150); const left = (await open()).join();
  await closeAll();
  await page.keyboard.press('Alt+f'); await page.waitForTimeout(150); const altf = (await open()).join(); await closeAll();
  await page.keyboard.press('F10'); await page.waitForTimeout(150); const f10 = (await open()).join(); await closeAll();
  console.log(`open "${start}"; Right -> "${right}"; Left -> "${left}"; Alt+F -> "${altf}"; F10 -> "${f10}"`);
  const bad = [];
  if (right === start) bad.push('Right does not open the neighbouring menu');
  if (left === right) bad.push('Left does not move back');
  if (!/File/.test(altf)) bad.push('Alt+F does not open File');
  if (!f10) bad.push('F10 does not put the keyboard on the menu bar');
  if (bad.length) failed = bad.join('; ');
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 23): ${failed}`); process.exit(1); }
console.log('PASS (bug 23)');
process.exit(0);
