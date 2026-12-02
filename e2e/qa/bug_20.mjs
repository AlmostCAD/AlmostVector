// BUG 20 (ODD, you cannot see the size you are making) - no distance is shown while a part is dragged (ST-29, CM-11).
// Repro: draw a rectangle, Selection tool, press on it and drag about 1" without releasing; look at the status bar and the canvas.
// Wrong now: the status bar only repeats the tool hint and the pointer X / Y; no distance, W x H or angle is shown anywhere until the button is released.
// Correct: while the drag is in progress the status bar (or a label by the pointer) shows the distance moved (dx, dy or length).
// Run: node e2e/qa/bug_20.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const [id] = await ed.addItems([rect(3, 6, 2, 1.5)]); await ed.settle();
  await page.keyboard.press('v'); await ed.frames();
  const [x, y] = await ed.point([3.5, 6.75]);
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + 9 * i, y - 4 * i);
  await ed.frames();
  const st = await ed.statusText();
  await page.mouse.up(); await ed.frames();
  console.log(`status during the drag: hint "${st.hint}" / coords "${st.coords}"`);
  const digits = (t) => (t.match(/\d+/g) || []).length;
  // the pointer coordinates always have digits; a measurement must be something besides X / Y of the pointer
  if (!/(dx|dy|distance|d:|Δ|\bW\b|\bH\b|length|angle|°)/i.test(`${st.hint} ${st.coords.replace(/X:|Y:/g, '')}`) && digits(st.hint) === 0) failed = `no distance / size / angle while dragging (hint "${st.hint}", coords "${st.coords}")`;
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 20): ${failed}`); process.exit(1); }
console.log('PASS (bug 20)');
process.exit(0);
