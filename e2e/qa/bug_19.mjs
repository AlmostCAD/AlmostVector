// BUG 19 (small) - Join and Average on two ends that already sit on one point gives no Corner / Smooth choice (AT-74b, OBJ-7).
// Repro: draw two open paths that meet at (4, 2) ((2,2)-(4,2) and (4,2)-(6,3)), Direct Selection, select the two end anchors at (4, 2) (marquee), press Ctrl+Alt+Shift+J.
// Wrong now: no dialog at all; the ends are joined into a corner without asking.
// Correct: when the ends coincide a dialog offers Corner or Smooth for the joined point (spec pen-paths.md AT-74).
// Run: node e2e/qa/bug_19.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  await ed.addItems([poly([[2, 2], [4, 2]], { stroke: '#222222' }), poly([[4, 2], [6, 3]], { stroke: '#222222' })]); await ed.settle();
  await page.keyboard.press('a'); await ed.frames();
  await ed.drag([3.6, 2.5], [4.4, 1.5]);
  const n = await page.evaluate(() => Object.values(window.jdvector.session.selection.anchors || {}).reduce((a, l) => a + l.length, 0));
  await page.keyboard.press('Control+Alt+Shift+j'); await new Promise((r) => setTimeout(r, 400));
  const d = await ed.dialog();
  console.log(`selected anchors ${n}; dialog after Ctrl+Alt+Shift+J: ${d ? d.title + ' / ' + d.text.replace(/\s+/g, ' ').slice(0, 80) : 'none'}`);
  if (!(d && /corner/i.test(d.text))) failed = `no Corner / Smooth dialog when the two ends coincide (${d ? d.title : 'no dialog'}; ${n} anchors were selected)`;
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 19): ${failed}`); process.exit(1); }
console.log('PASS (bug 19)');
process.exit(0);
