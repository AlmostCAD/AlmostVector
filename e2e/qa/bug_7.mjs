// BUG 7 (wrong number shown, wrong result on a second entry) - the Properties Rotate field is relative, not absolute (AT-59, LS8).
// Repro: draw a rectangle, select it, type 30 in Properties > Rotate, Enter. Type 30 again, Enter. Select something else and reselect it.
// Wrong now: the first entry turns the shape 30, the second turns it to 60 (it adds); the field reads 0 every time, and typing 0 changes nothing.
//   The field's own tooltip says "Turn the selection by this many degrees".
// Correct: the field shows the shape's angle (30 after the first entry), typing 30 again changes nothing, typing 0 puts it back square.
// Run: node e2e/qa/bug_7.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
const BUG = 7;
try {
  const { page } = ed;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const [id] = await ed.addItems([rect(4, 5, 2, 1.5)]); await ed.settle();
  await page.keyboard.press("v"); await ed.select([id]); await ed.frames();
  const deg = async () => (((await ed.item(id)).shape?.rot ?? 0) * 180) / Math.PI;
  await ed.setProp("Rotate", "30"); const a = await deg(); const fa = await ed.propText("Rotate");
  await ed.setProp("Rotate", "30"); const b = await deg(); const fb = await ed.propText("Rotate");
  console.log(`typed 30: angle ${a.toFixed(2)}, field "${fa}"; typed 30 again: angle ${b.toFixed(2)}, field "${fb}"`);
  if (Math.abs(b - 30) > 0.01) failed = `typing 30 twice gives ${b.toFixed(2)} degrees (it adds); field reads "${fb}"`;
  else if (!/^30/.test(fb)) failed = `the field reads "${fb}" for a shape turned 30 degrees`;

} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug ${BUG}): ${failed}`); process.exit(1); }
console.log(`PASS (bug ${BUG})`);
process.exit(0);
