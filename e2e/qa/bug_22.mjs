// BUG 22 (blocks normal work) - Group Selection: clicking quickly on a nested part dives into isolation and drops the selection.
// Repro: three parts, two of them grouped, that group grouped with the third. Pick Group Selection (strip flyout of the Direct Selection button).
//        Click the first part three times with about 150 ms between clicks (an ordinary click-click-click).
// Wrong now: the 1st click selects the part, the 2nd click is taken as a double click: isolation mode opens ("Layer 1 > Group  Exit Isolation") and the
//            selection is empty, the 3rd click selects the part again.
// Correct: clicks 1, 2, 3 select the part, its group, the outer group (the widening the tool is for) and no isolation opens; entering a group is
//          Selection-tool double-click, or the tool's double-click only when no click widened in between.
// Run: node e2e/qa/bug_22.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect, pickInStrip } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const sel = async () => (await ed.state()).selection;
  const bar = async () => { const l = page.locator('.jdv-isolation'); return (await l.count()) ? (await l.first().innerText()).replace(/\s+/g, ' ') : null; };
  const [a, b, c] = await ed.addItems([rect(3, 4, 2, 2, '#e2574a'), rect(6, 4, 2, 2, '#4a90e2'), rect(10, 4, 2, 2, '#58b368')]);
  await ed.settle(); await ed.select([a, b]); await page.keyboard.press('Control+g'); await ed.frames();
  const inner = (await sel())[0];
  await ed.select([inner, c]); await page.keyboard.press('Control+g'); await ed.frames();
  const outer = (await sel())[0];
  await page.keyboard.press('Control+Shift+a'); await ed.frames();
  await pickInStrip(page, 'group-select'); await ed.frames();
  const got = [];
  for (let i = 0; i < 3; i++) { if (i) await new Promise((r) => setTimeout(r, 150)); await ed.click([4, 5]); got.push(await sel()); }
  const iso = await bar();
  console.log(`clicks gave ${got.map((g) => '[' + g + ']').join(' ')}; isolation bar ${iso}; part ${a}, group ${inner}, outer ${outer}`);
  const ok = got[0].join() === String(a) && got[1].join() === String(inner) && got[2].join() === String(outer) && !iso;
  if (!ok) failed = `three quick clicks gave ${got.map((g) => '[' + g + ']').join(' ')} and isolation "${iso}" (wanted part, group, outer group, no isolation)`;
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 22): ${failed}`); process.exit(1); }
console.log('PASS (bug 22)');
process.exit(0);
