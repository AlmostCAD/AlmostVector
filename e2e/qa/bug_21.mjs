// BUG 21 (blocks normal work) - with a part selected the INFO panel is below the fold of the right-hand panel column.
// Repro: new drawing, draw a rectangle, select it, look for the INFO panel (the live X / Y / W / H and distance / angle readout) in the panel column
//        at the usual 1500 x 940 window.
// Wrong now: INFO is laid out under Properties, Align and Layers, past the bottom edge of the scrolling column (it is cut off, or hidden behind the
//            column's footer), so the numbers that change while a part is dragged, scaled or rotated cannot be seen without scrolling the column.
// Correct: INFO is fully on screen when something is selected (it is the readout a person watches during the drag), at the default window size.
// Run: node e2e/qa/bug_21.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const [a] = await ed.addItems([rect(3, 3, 3, 2)]);
  await ed.settle(); await ed.select([a]); await ed.frames();
  const r = await page.evaluate(() => {
    const el = document.querySelector('.jdv-info');
    if (!el) return { missing: true };
    const q = el.getBoundingClientRect();
    const clips = [];
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (/auto|scroll|hidden/.test(getComputedStyle(p).overflowY)) { const pr = p.getBoundingClientRect(); clips.push([Math.round(pr.top), Math.round(pr.bottom)]); }
    }
    return { top: Math.round(q.top), bottom: Math.round(q.bottom), vh: innerHeight, clips };
  });
  if (r.missing) failed = 'no INFO panel in the page';
  else {
    console.log(`INFO at y ${r.top}-${r.bottom}, window ${r.vh} high, scrolling areas around it ${JSON.stringify(r.clips)}`);
    const inside = r.clips.every(([t, b]) => r.top >= t - 1 && r.bottom <= b + 1) && r.bottom <= r.vh;
    if (!inside) failed = `INFO (y ${r.top}-${r.bottom}) is cut off by its scrolling column ${JSON.stringify(r.clips)} in a ${r.vh} px high window`;
  }
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 21): ${failed}`); process.exit(1); }
console.log('PASS (bug 21)');
process.exit(0);
