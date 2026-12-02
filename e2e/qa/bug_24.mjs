// BUG 24 (annoying) - double-clicking the Rotate / Scale button in the strip does not open the dialog.
// Repro: draw a rectangle, select it. Double-click the Rotate button in the tool strip (then the same for Scale).
// Wrong now: no dialog opens (the double click only picks the tool); the dialog is reachable only through Alt+click on the canvas or Object > Transform.
// Correct: double-clicking a transform tool's button opens its dialog, about the centre of the selection (the double-click on those buttons is the
//          habit of every vector-drawing program).
// Run: node e2e/qa/bug_24.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const [a] = await ed.addItems([rect(3, 3, 3, 2)]);
  await ed.settle(); await ed.select([a]); await ed.frames();
  const res = {};
  for (const id of ['rotate', 'scale']) {
    await page.locator(`.jdv-strip .jdv-tool[data-tools~="${id}"]`).first().dblclick();
    await page.waitForTimeout(400);
    const d = await ed.dialog();
    res[id] = d ? d.title : 'none';
    if (d) await ed.pressButton('Cancel');
    await ed.waitNoDialog();
    await page.keyboard.press('v'); await ed.frames();
  }
  console.log(`double-click Rotate button -> dialog ${res.rotate}; Scale button -> dialog ${res.scale}`);
  if (res.rotate !== 'ROTATE' || res.scale !== 'SCALE') failed = `no dialog from the strip button double click (Rotate: ${res.rotate}, Scale: ${res.scale})`;
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 24): ${failed}`); process.exit(1); }
console.log('PASS (bug 24)');
process.exit(0);
