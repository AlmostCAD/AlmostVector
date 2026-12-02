// BUG 5 (cosmetic) - the Corner radius field keeps showing a radius the shape does not have.
// Repro: Rectangle tool, click, Width 2, Height 1, Corner radius 5, OK; look at SHAPE > Corner radius in Properties.
// Wrong now: the rectangle is drawn as a stadium (corners limited to 1/2" = half the short side) but the Corner radius field says 5".
// Correct: the radius is limited where it is stored (field shows 1/2") or the entry is refused in words.
// Run: node e2e/qa/bug_5.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  await page.keyboard.press('m'); await ed.frames();
  await ed.click([3, 3]);
  await ed.waitDialog('RECTANGLE');
  const type = async (label, v) => { const f = ed.dialogInput(label); await f.click(); await f.fill(v); };
  await type('Width', '2'); await type('Height', '1'); await type('Corner radius', '5');
  await ed.pressButton('OK');
  await page.waitForTimeout(400);
  const d = await ed.dialog();
  if (d) { console.log(`refused in words: "${d.error}"`); }
  else {
    const ps = await ed.paths();
    const stored = ps[0]?.shape?.r;
    const shown = await page.locator('.jdv-props input[title="Corner radius"]').first().inputValue();
    const num = (t) => { const m = /^\s*(?:(\d+)\s+)?(\d+)\/(\d+)|^\s*(\d+(?:\.\d+)?)/.exec(t); if (!m) return NaN; return m[2] ? (m[1] ? +m[1] : 0) + +m[2] / +m[3] : +m[4]; };
    console.log(`2 x 1 rectangle with radius 5 typed: stored r ${stored}, Corner radius field "${shown}"`);
    if (!(num(shown) <= 0.5 + 1e-6 || stored <= 0.5 + 1e-6)) failed = `field says "${shown}" (stored ${stored}) but no corner can be bigger than 1/2"`;
  }
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 5): ${failed}`); process.exit(1); }
console.log('PASS (bug 5)');
process.exit(0);
