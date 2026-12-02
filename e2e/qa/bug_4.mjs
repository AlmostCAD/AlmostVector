// BUG 4 (cosmetic) - an absurd size typed into a Properties field is accepted AND complained about.
// Repro: draw a rectangle, select it, type 1000000000000000000000 (1e21) in W and press Enter.
// Wrong now: the width becomes 1e21 inches, the field shows 1e+21", and a red message says "1e+21"" is not a length." - the program both
//   accepted the value and rejected its own text (the message appears because the field text can not be read back).
// Correct: either refuse an absurd size in words (width unchanged, one message), or accept it with no error message and a field text that
//   reads back. (Sizes are limited to about 227 inches.)
// Run: node e2e/qa/bug_4.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const ids = await ed.addItems([rect(2, 2, 2, 1)]);
  await ed.select(ids); await ed.frames();
  const f = ed.propInput('W');
  await f.click(); await f.fill('1000000000000000000000'); await f.press('Enter');
  await page.waitForTimeout(500);
  const toasts = (await ed.toasts()).map((t) => t.text);
  const b = await ed.bounds(ids[0]);
  const width = b[2] - b[0];
  const text = await f.inputValue();
  const complained = toasts.some((t) => /not a length/i.test(t));
  const accepted = width > 100;
  console.log(`W = 1e21: width now ${width}, field "${text}", messages ${JSON.stringify(toasts)}`);
  if (accepted && complained) failed = `the width was accepted (${width}) and the program also said ${JSON.stringify(toasts.find((t) => /not a length/i.test(t)))}`;
  else if (!accepted && !toasts.length) failed = 'the value was silently ignored: no message';
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 4): ${failed}`); process.exit(1); }
console.log('PASS (bug 4)');
process.exit(0);
