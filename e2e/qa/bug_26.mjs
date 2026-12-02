// BUG 26 (surprising) - Shear tool: a plain horizontal drag does not give a horizontal shear.
// Repro: a 3 x 2 rectangle at 6,6, select it. Pick Shear (flyout of the Scale button), click the lower-left corner (6,6) as the origin, drag
//        horizontally from (7.5,8) to (8.5,8) with no modifier.
// Wrong now: the rectangle is skewed about an oblique axis (the top and bottom edges both tilt, corner heights change); a person dragging along the
//            axis they want to slant along gets a diagonal skew. Only Shift gives the horizontal shear.
// Correct: a horizontal drag shears horizontally (bottom edge stays at y 6, top edge slides to y 8 with the same height, area unchanged); the
//          plain drag follows the dominant direction, Shift constrains, as in the spec.
// Run: node e2e/qa/bug_26.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, pickInStrip } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const [a] = await ed.addItems([rect(6, 6, 3, 2)]);
  await ed.settle(); await page.keyboard.press('v'); await ed.select([a]); await ed.frames();
  await pickInStrip(page, 'shear'); await ed.frames();
  await ed.click([6, 6]);
  await ed.drag([7.5, 8], [8.5, 8], { steps: 8 }); await ed.frames();
  const p = (await ed.paths())[0];
  const sp = p.subpaths[0]; const c = [sp.start, ...sp.segs.map((s) => s.p)].slice(0, 4);
  console.log(`corners ${c.map((q) => `(${q[0].toFixed(3)}, ${q[1].toFixed(3)})`).join(' ')}`);
  const horiz = c.filter((q) => Math.abs(q[1] - 6) < 1e-3).length === 2 && c.filter((q) => Math.abs(q[1] - 8) < 1e-3).length === 2;
  if (!horiz) failed = 'a plain horizontal drag skews both axes (corner heights changed); expected a horizontal shear with the bottom at y 6 and the top at y 8';
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 26): ${failed}`); process.exit(1); }
console.log('PASS (bug 26)');
process.exit(0);
