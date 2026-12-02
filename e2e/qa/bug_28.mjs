// BUG 28 (a half-drawn path follows you to the other tab) - the Pen's first click starts a path; leaving the tab must take that lone point back in ITS drawing.
// Repro: two drawings, B open. Press P, click once on empty canvas (one-point path, undo step "Start path"), click another tab, then back to B.
// Wrong now: B keeps a one-point path and an extra undo step (unsaved), or the other tab is the one that got changed; only Escape or a tool change took it back.
// Correct: both drawings come back exactly as they were (same shapes, same undo steps), the same the other way round.
// Run: node e2e/qa/bug_28.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: { files: {}, recent: [] } });
let failed = null;
try {
  const { page } = ed;
  const wait = (ms = 300) => page.waitForTimeout(ms);
  const clickTab = (n) => page.locator('.jdv-doctab', { hasText: n }).first().click();
  const snap = async () => { const s = await ed.state(); return JSON.stringify({ steps: s.steps, dirty: s.dirty, undo: s.undo, items: s.layers.flatMap((l) => l.items.map((i) => i.id)) }); };
  await ed.addRects([{ x: 2, y: 2, w: 2, h: 2 }]);
  await page.locator('.jdv-doctab-add').click();
  await ed.waitDialog('NEW DOCUMENT'); await ed.dialogField('Name').fill('Bdoc'); await ed.pressButton('Create'); await ed.waitNoDialog(); await wait();
  await ed.addRects([{ x: 3, y: 3, w: 1, h: 1 }]);
  const b0 = await snap();
  await page.keyboard.press('p'); await ed.click([6, 6]);
  await clickTab('Untitled'); await wait();
  await clickTab('Bdoc'); await wait();
  const b1 = await snap();
  console.log(`B before ${b0}\nB after  ${b1}`);
  if (b1 !== b0) failed = 'drawing B kept the lone Pen point (or its undo step) after a tab switch';
  await clickTab('Untitled'); await wait();
  const a0 = await snap();
  await page.keyboard.press('p'); await ed.click([8, 6]);
  await clickTab('Bdoc'); await wait();
  const b2 = await snap();
  await clickTab('Untitled'); await wait();
  const a1 = await snap();
  console.log(`A before ${a0}\nA after  ${a1}`);
  if (!failed && a1 !== a0) failed = 'drawing A kept the lone Pen point after a tab switch';
  if (!failed && b2 !== b0) failed = 'drawing B changed while the point was drawn in A';
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 28): ${failed}`); process.exit(1); }
console.log('PASS (bug 28)');
process.exit(0);
