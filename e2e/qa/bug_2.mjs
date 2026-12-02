// BUG 2 (annoyance) - right-hand column layout: controls the shop needs every day are hidden under the Layers panel.
// Repro: window 1500 x 940; draw a rounded rectangle and select it. Properties shows a "SHAPE" heading, but its Corner radius field is under
//   the Layers panel (which is pinned over the bottom of the column); Align and Pathfinder are further down, reachable only by scrolling the
//   column. On a 1920 x 1000 screen the Corner radius field is visible but Align and Pathfinder are still hidden under Layers.
// Correct: with a live rectangle selected, the Corner radius field and the Align buttons can be seen and clicked without scrolling
//   (the Layers panel scrolls with the column, or gives room, or the column is arranged so nothing is covered).
// Run: node e2e/qa/bug_2.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, rect } from '../helpers/editor.mjs';

const ed = await startEditor({ width: 1500, height: 940, fakeHost: {} });
let problems = [];
try {
  const { page } = ed;
  const ids = await ed.addItems([{ ...rect(2, 2, 3, 2, '#e2574a'), shape: { kind: 'rect', cx: 3.5, cy: 3, w: 3, h: 2, r: 0.25, rot: 0 } }]);
  await ed.select(ids); await ed.frames();
  const hit = (sel) => page.evaluate((s) => {
    const e = [...document.querySelectorAll(s)].find((x) => x.getBoundingClientRect().width > 0);
    if (!e) return { found: false };
    const b = e.getBoundingClientRect(); const cx = b.x + b.width / 2; const cy = b.y + b.height / 2;
    const top = document.elementFromPoint(cx, cy);
    return { found: true, inView: cy > 0 && cy < innerHeight && cx > 0 && cx < innerWidth, ok: top === e || e.contains(top), coveredBy: top && (top.closest('.jdv-panel')?.querySelector('.jdv-panel-title')?.textContent || top.className) };
  }, sel);
  const check = async (label, sel, size) => {
    await page.setViewportSize(size); await new Promise((r) => setTimeout(r, 300));
    await ed.select(ids); await ed.frames();
    const r = await hit(sel);
    const ok = r.found && r.inView && r.ok;
    console.log(`${size.width}x${size.height} ${label}: ${r.found ? (ok ? 'clickable' : `NOT clickable (covered by ${r.coveredBy})`) : 'not found'}`);
    if (!ok) problems.push(`${size.width}x${size.height}: ${label} is not reachable without scrolling${r.coveredBy ? ` (under ${r.coveredBy})` : ''}`);
  };
  await check('Corner radius field', '.jdv-props input[title="Corner radius"]', { width: 1500, height: 940 });
  await check('Align Left button', 'button[data-kind="align"][data-how="left"]', { width: 1920, height: 1000 });
} catch (e) { problems.push(`script error: ${e && e.message}`); }
await ed.close();
if (problems.length) { console.log(`FAIL (bug 2): ${problems.join(' ; ')}`); process.exit(1); }
console.log('PASS (bug 2)');
process.exit(0);
