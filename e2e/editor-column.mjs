// The right-hand column and the short window, found by the QA round (bugs 2 and the tool strip):
//   - at 1500 x 940 and 1920 x 1000 nothing the shop needs every day sits under the Layers panel: a rounded rectangle's Corner radius can be
//     clicked without scrolling, the rest of the upper stack (the Align buttons, Opacity, Pathfinder) by scrolling it, and the Layers
//     footer buttons are always on the screen
//   - every label of the Properties column is read whole on one line ("Reference point" is the longest), for a rounded rectangle, a polygon and a star;
//     the Align panel's row has the same 96 px label column (one column across the right column)
//   - the splitter between the two: drag, arrow keys, double-click for the usual 30 %, never below 120 px either side, remembered
//   - Properties sections fold (and stay folded after a restart); SHAPE comes right after TRANSFORM
//   - panel heads: title first, chevron at the right end; the Layers footer buttons have an icon and their words
//   - a short window (1050 x 530, 800 x 500): all fourteen tools can be reached, and a dialog never hides its own OK button
// Screenshots: scratch/jdvector-column-1500x940-{dark,light}.png, scratch/jdvector-short-1050x530-{dark,light}.png
import { startEditor, check, noErrors, shotBoth, rect } from './helpers/editor.mjs';

const ed = await startEditor({ width: 1500, height: 940, fakeHost: {} });
const { page, errors } = ed;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const until = async (read, what, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v) return v;
    if (Date.now() > end) throw new Error(`FAIL: timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 80));
  }
};

/** Where the parts of the column are, in pixels. */
const geo = () => page.evaluate(() => {
  const box = (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, h: b.height, left: b.left, right: b.right }; };
  const right = document.querySelector('.jdv-right');
  const main = right.querySelector('.jdv-right-main');
  return {
    column: box(right), main: box(main), split: box(right.querySelector('.jdv-hsplit')), dock: box(right.querySelector('.jdv-right-dock')),
    mainScrolls: main.scrollHeight > main.clientHeight + 1,
    infoH: box(right.querySelector('.jdv-fpanel[data-panel="info"]')).h, // INFO sits in the dock above Layers (bug 21): Layers keeps its 120 px beside it
  };
});

/** Is this control on the screen and the thing a click at its middle would land on? (scroll: bring it into view of its scrolling part first) */
const reach = (selector, { scroll = false } = {}) => page.evaluate(([sel, doScroll]) => {
  const e = [...document.querySelectorAll(sel)].find((x) => x.getBoundingClientRect().width > 0 || x.getClientRects().length);
  if (!e) return { found: false };
  if (doScroll) e.scrollIntoView({ block: 'nearest' });
  const b = e.getBoundingClientRect();
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const top = document.elementFromPoint(cx, cy);
  return { found: true, onScreen: cy > 0 && cy < innerHeight && cx > 0 && cx < innerWidth, hit: top === e || e.contains(top) };
}, [selector, scroll]);

const dragSplitter = async (dy) => {
  const g = await geo();
  const x = (g.dock.left + g.dock.right) / 2;
  const y = (g.split.top + g.split.bottom) / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy / 2, { steps: 4 });
  await page.mouse.move(x, y + dy, { steps: 4 });
  await page.mouse.up();
  await ed.frames();
};
const remembered = async () => (await ed.host.prefs()).jdvector?.memo;

const roundedRect = () => ({ ...rect(2, 2, 3, 2, '#e2574a'), shape: { kind: 'rect', cx: 3.5, cy: 3, w: 3, h: 2, r: 0.25, rot: 0 } });

try {
  const ids = await ed.addItems([roundedRect(), rect(6, 2, 2, 2, '#4ae27a')]);
  await ed.select([ids[0]]);
  await ed.settle();
  await ed.select([ids[0]]);
  await ed.frames();

  // ═════════ the parts of the column ═════════
  const frames = await page.evaluate(() => ({
    main: [...document.querySelectorAll('.jdv-right-main > .jdv-panel')].map((p) => p.dataset.panel),
    dock: [...document.querySelectorAll('.jdv-right-dock > .jdv-panel')].map((p) => p.dataset.panel),
  }));
  check(same(frames.main, ['properties', 'align', 'pathfinder']) && same(frames.dock, ['info', 'layers']), `Properties, Align and Pathfinder scroll together above the splitter; Info and Layers are docked below it (bug 21) (${frames.main.join(', ')} | ${frames.dock.join(', ')})`);
  const head = await page.evaluate(() => [...document.querySelectorAll('.jdv-panel-head')].map((hd) => ({
    title: hd.querySelector('.jdv-panel-title').textContent, titleLeft: hd.querySelector('.jdv-panel-title').getBoundingClientRect().left,
    chevLeft: hd.querySelector('.jdv-chev').getBoundingClientRect().left, chevRight: hd.querySelector('.jdv-chev').getBoundingClientRect().right,
    headRight: hd.getBoundingClientRect().right, last: hd.lastElementChild.classList.contains('jdv-chev'),
  })));
  check(same(head.map((x) => x.title), ['PROPERTIES', 'ALIGN', 'PATHFINDER', 'INFO', 'LAYERS']), 'the panel titles are in capitals');
  check(head.every((x) => x.titleLeft < x.chevLeft && x.last && x.headRight - x.chevRight < 12), 'every panel head has its title first and the collapse chevron at the right end');

  // ═════════ nothing under the Layers panel ═════════
  let g = await geo();
  check(g.main.bottom <= g.split.top + 0.5 && g.split.bottom <= g.dock.top + 0.5, 'the scrolling part ends where the splitter starts, and the splitter where Layers starts: nothing is covered');
  check(Math.abs(g.dock.h - 0.3 * g.column.h) <= 2.5 && g.dock.h >= 120, `Layers has about 30 % of the column until the splitter is used (${Math.round(g.dock.h)} of ${Math.round(g.column.h)} px)`);
  let r = await reach('.jdv-props input[title="Corner radius"]');
  check(r.found && r.onScreen && r.hit, '1500 x 940: the Corner radius field of a rounded rectangle is on the screen and clickable without scrolling');
  r = await reach('button[data-kind="align"][data-how="left"]', { scroll: true });
  check(r.found && r.onScreen && r.hit, '1500 x 940: the Align buttons are reached by scrolling the upper part, and nothing is over them');
  r = await reach('.jdv-panel[data-panel="layers"] .jdv-panel-foot button');
  check(r.found && r.onScreen && r.hit, 'the Layers footer buttons are on the screen');
  for (const [what, sel] of [['the Opacity field', '.jdv-props .jdv-oprow input.jdv-input'], ['Pathfinder: Unite', '.jdv-panel[data-panel="pathfinder"] button']]) {
    r = await reach(sel, { scroll: true });
    check(r.found && r.onScreen && r.hit, `${what} can be brought into view by scrolling the upper part (and is not under Layers)`);
  }
  await page.setViewportSize({ width: 1920, height: 1000 });
  await ed.frames();
  await ed.select([ids[0]]);
  await page.evaluate(() => { document.querySelector('.jdv-right-main').scrollTop = 0; }); // the scrolling above left it scrolled; with INFO in the column it no longer falls back by itself
  await ed.frames();
  r = await reach('.jdv-props input[title="Corner radius"]');
  const r2 = await reach('button[data-kind="align"][data-how="left"]');
  const r3 = await reach('.jdv-panel[data-panel="pathfinder"] button', { scroll: true });
  check(r.found && r.onScreen && r.hit && r2.found && r2.onScreen && r2.hit && r3.found && r3.hit, '1920 x 1000: Corner radius and Align Left are clickable without scrolling, Pathfinder after a scroll');
  await page.setViewportSize({ width: 1500, height: 940 });
  await ed.frames();

  // ═════════ Properties: the order of the sections, and folding ═════════
  const sections = () => page.evaluate(() => [...document.querySelectorAll('.jdv-props .jdv-pgroup')].map((s) => ({ id: s.dataset.section, title: s.querySelector('.jdv-pfold').textContent, open: !s.querySelector('.jdv-pbody').hidden })));
  let secs = await sections();
  check(same(secs.map((s) => s.id), ['transform', 'shape', 'appearance', 'opacity']) && same(secs.map((s) => s.title), ['Transform', 'Shape', 'Appearance', 'Opacity']), 'Properties: TRANSFORM, then SHAPE (right under it), APPEARANCE, OPACITY');
  check(secs.every((s) => s.open), 'every section starts open');
  const radiusBox = () => page.locator('.jdv-props input[title="Corner radius"]').boundingBox();
  await page.evaluate(() => { document.querySelector('.jdv-right-main').scrollTop = 0; }); // the checks above scrolled it
  await ed.frames();
  const radiusY = (await radiusBox()).y;
  const foldBtn = (id) => page.locator(`.jdv-props .jdv-pgroup[data-section="${id}"] > .jdv-pfold`);
  await foldBtn('transform').click();
  secs = await sections();
  check(!secs[0].open && secs.slice(1).every((s) => s.open), 'a click on the name of TRANSFORM folds it; the others stay open');
  check((await foldBtn('transform').getAttribute('aria-expanded')) === 'false' && (await radiusBox()).y < radiusY - 40, 'it says it is folded (aria-expanded) and the rows below move up');
  await foldBtn('appearance').click();
  check(!(await sections()).find((s) => s.id === 'appearance').open && (await ed.propRow('Fill').count()) === 1 && !(await ed.propRow('Fill').isVisible()), 'APPEARANCE folds too: its rows are gone from the screen');
  await until(async () => same((await remembered())?.properties?.closed?.slice().sort(), ['appearance', 'transform']), 'the folded sections to be saved with the preferences');
  check(true, 'the folded sections are kept with the preferences (memo.properties)');
  await ed.reload();
  await ed.select([]);
  await ed.addItems([roundedRect()]);
  await ed.frames();
  secs = await sections();
  check(same(secs.filter((s) => !s.open).map((s) => s.id), ['transform', 'appearance']), 'after the program is started again TRANSFORM and APPEARANCE are still folded');
  await foldBtn('transform').click();
  await foldBtn('appearance').click();
  secs = await sections();
  check(secs.every((s) => s.open), 'a second click opens them again');
  await until(async () => same((await remembered())?.properties?.closed, []), 'the open sections to be saved');

  // ═════════ the Layers footer ═════════
  const foot = await page.evaluate(() => [...document.querySelectorAll('.jdv-panel[data-panel="layers"] .jdv-panel-foot button')].map((b) => ({ text: b.textContent.trim(), icon: !!b.querySelector('svg') })));
  check(same(foot, [{ text: 'New Layer', icon: true }, { text: 'Delete Layer', icon: true }]), 'the Layers footer has two buttons with an icon and their words: New Layer, Delete Layer');

  // ═════════ the splitter ═════════
  await ed.select([]);
  await ed.addItems([roundedRect()]);
  await ed.frames();
  g = await geo();
  const before = g.dock.h;
  await dragSplitter(-100);
  g = await geo();
  check(Math.abs(g.dock.h - (before + 100)) <= 1.5, `dragging the splitter up 100 px makes Layers 100 px taller (${Math.round(before)} -> ${Math.round(g.dock.h)} px)`);
  await until(async () => Math.abs(((await remembered())?.column?.dock ?? 0) - g.dock.h) <= 1, 'the height to be saved with the preferences');
  check(true, 'and the height is kept with the preferences (memo.column.dock)');
  const chosen = g.dock.h;
  await dragSplitter(2000);
  g = await geo();
  check(Math.abs(g.dock.h - (120 + g.infoH)) <= 1.5, `dragging it far down stops at 120 px for Layers plus the ${Math.round(g.infoH)} px of INFO above it (${Math.round(g.dock.h)})`);
  await dragSplitter(-3000);
  g = await geo();
  check(g.main.h >= 119 && g.dock.h >= 120, `dragging it far up leaves 120 px for the part above (${Math.round(g.main.h)} px) and Layers its own`);
  check(g.main.bottom <= g.split.top + 0.5 && g.split.bottom <= g.dock.top + 0.5, 'and nothing overlaps');
  // the keys, on the splitter itself
  await dragSplitter(3000);
  await page.locator('.jdv-hsplit').focus();
  g = await geo();
  const start = g.dock.h;
  await page.keyboard.press('ArrowUp');
  g = await geo();
  check(Math.abs(g.dock.h - (start + 16)) <= 1.5, `Up on the splitter makes Layers 16 px taller (${Math.round(start)} -> ${Math.round(g.dock.h)})`);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  g = await geo();
  check(g.dock.h >= 119 + g.infoH && Math.abs(g.dock.h - Math.max(120 + g.infoH, start - 16)) <= 1.5, 'Down makes it shorter, never below 120 px for Layers (INFO above it takes its own)');
  check((await page.locator('.jdv-hsplit').getAttribute('aria-valuemin')) === String(120 + Math.round(g.infoH)) && Number(await page.locator('.jdv-hsplit').getAttribute('aria-valuenow')) === Math.round(g.dock.h), 'the splitter says its range and value (aria-valuemin / aria-valuenow)');
  // remembered after a restart
  await dragSplitter(-(chosen - g.dock.h));
  g = await geo();
  const kept = Math.round(g.dock.h);
  await until(async () => (await remembered())?.column?.dock === kept, 'the height to be saved');
  await ed.reload();
  await ed.frames();
  g = await geo();
  check(Math.abs(g.dock.h - kept) <= 1.5, `after the program is started again Layers is as tall as it was left (${kept} px, now ${Math.round(g.dock.h)})`);
  await page.locator('.jdv-hsplit').dblclick();
  await ed.frames();
  g = await geo();
  check(Math.abs(g.dock.h - 0.3 * g.column.h) <= 2.5, `a double-click on the splitter goes back to 30 % (${Math.round(g.dock.h)} of ${Math.round(g.column.h)} px)`);
  await until(async () => (await remembered())?.column?.dock === undefined, 'the usual height to be saved');
  check(true, 'and that is what is kept');
  // a smaller window keeps both parts at least 120 px, whatever was chosen
  await dragSplitter(-3000);
  await page.setViewportSize({ width: 1500, height: 560 });
  await ed.frames();
  g = await geo();
  check(g.main.h >= 119 && g.dock.h >= 119 && g.main.bottom <= g.split.top + 0.5, `a lower window keeps 120 px for each part (${Math.round(g.main.h)} / ${Math.round(g.dock.h)} px)`);
  await page.setViewportSize({ width: 1500, height: 940 });
  await page.locator('.jdv-hsplit').dblclick();
  await ed.frames();

  // a folded Layers panel gives its room back; a hidden one too
  await page.locator('.jdv-panel[data-panel="layers"] .jdv-panel-head').click();
  g = await geo();
  check(g.dock.h < 40 + g.infoH && (await page.locator('.jdv-hsplit').isHidden()), `with Layers folded only its head (and INFO above it, ${Math.round(g.infoH)} px) stays at the bottom and the splitter is gone`);
  await page.locator('.jdv-panel[data-panel="layers"] .jdv-panel-head').click();
  check(await page.locator('.jdv-hsplit').isVisible(), 'and it is there again when Layers opens');

  // the column as it looks with a rounded rectangle selected (the page was started again above: put the drawing back)
  await ed.select([]);
  const again = await ed.addItems([roundedRect(), rect(6, 2, 2, 2, '#4ae27a')]);
  await ed.select([again[0]]);
  await ed.frames();
  // every label of the Properties column is read whole, on one line, whatever is selected ("Reference point" is the longest of them)
  const labelsFit = () => page.evaluate(() => [...document.querySelectorAll('.jdv-props .jdv-plabel')].filter((l) => l.getClientRects().length).map((l) => {
    const cs = getComputedStyle(l);
    const lineH = Math.max(parseFloat(cs.lineHeight) || 0, parseFloat(cs.fontSize) * 1.2);
    return { text: l.textContent, wraps: l.getBoundingClientRect().height > lineH * 1.5, cut: l.scrollWidth > l.clientWidth + 0.5, nowrap: cs.whiteSpace };
  }));
  const roundedLabels = await labelsFit();
  check(roundedLabels.length >= 8 && roundedLabels.some((l) => l.text === 'Reference point') && roundedLabels.every((l) => !l.wraps && !l.cut && l.nowrap === 'nowrap'),
    `with a rounded rectangle selected all ${roundedLabels.length} labels of Properties fit on one line, "Reference point" too: ${roundedLabels.map((l) => l.text).join(', ')}`);
  // ONE label column across the right column: the widest Properties label does not fit JD PDF's 84 px, so Properties has 96 px, and the
  // Align panel's row has the same 96 px: its field starts at the x where the Properties fields start
  const widest = await page.evaluate(() => [...document.querySelectorAll('.jdv-props .jdv-plabel')].filter((l) => l.getClientRects().length).map((l) => {
    const probe = l.cloneNode(true);
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;overflow:visible;width:auto';
    l.parentNode.append(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    return [l.textContent, Math.round(w * 10) / 10];
  }).sort((p, q) => q[1] - p[1])[0]);
  check(widest[1] > 84 && widest[1] <= 96, `the widest Properties label, "${widest[0]}", is ${widest[1]} px wide on one line: 84 px (JD PDF's column) would cut it, 96 px holds it`);
  const cols = await page.evaluate(() => {
    const track = (el) => getComputedStyle(el).gridTemplateColumns.split(' ')[0];
    const alignRow = document.querySelector('.jdv-panel[data-panel="align"] .jdv-prow');
    const propRows = [...document.querySelectorAll('.jdv-props .jdv-prow')].filter((r) => r.getClientRects().length);
    const refRow = propRows.find((r) => r.querySelector('.jdv-plabel')?.textContent === 'Reference point');
    const label = alignRow.querySelector('.jdv-plabel');
    return {
      alignLabel: label.textContent, alignTrack: track(alignRow), propTracks: [...new Set(propRows.filter((r) => !r.closest('.jdv-ppair') && !r.classList.contains('jdv-oprow')).map(track))],
      alignX: alignRow.querySelector('select').getBoundingClientRect().left, propX: refRow.querySelector('.jdv-refgrid').getBoundingClientRect().left,
      alignOneLine: label.scrollWidth <= label.clientWidth + 0.5 && label.getBoundingClientRect().height < 20,
    };
  });
  check(cols.alignTrack === '96px' && same(cols.propTracks, ['96px']) && Math.abs(cols.alignX - cols.propX) < 0.6 && cols.alignOneLine,
    `one label column across the right column: the Align panel's "${cols.alignLabel}" row has the Properties panel's 96 px, so its list starts at x = ${Math.round(cols.alignX)} like the Properties fields (${Math.round(cols.propX)})`);
  await shotBoth(page, 'jdvector-column-1500x940');

  // ═════════ a short window ═════════
  const strip = () => page.evaluate(() => {
    const box = document.querySelector('.jdv-strip').getBoundingClientRect();
    const tools = [...document.querySelectorAll('.jdv-strip .jdv-tool')];
    return {
      count: tools.length,
      reachable: tools.every((t) => { const b = t.getBoundingClientRect(); return b.top >= box.top - 0.5 && b.bottom <= box.bottom + 0.5 && b.bottom <= innerHeight && b.right <= box.right + 0.5; }),
      hit: tools.every((t) => { const b = t.getBoundingClientRect(); const e = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return e === t || t.contains(e); }),
    };
  });
  // the strip is one button per tool GROUP (pass 2, D160 / Q14): the buttons are counted, and every tool must be a button or in a flyout
  const toolCount = await page.evaluate(() => window.jdvector.app.toolList().length);
  const groupCount = await page.evaluate(() => document.querySelectorAll('.jdv-strip .jdv-tool').length);
  const toolsMissing = () => page.evaluate(() => {
    const own = new Set([...document.querySelectorAll('.jdv-strip .jdv-tool')].flatMap((b) => (b.dataset.tools ? b.dataset.tools.split(' ') : [b.dataset.tool])));
    return window.jdvector.app.toolList().filter((t) => !own.has(t.id)).map((t) => t.id);
  });
  const tall = await strip();
  check(tall.count === groupCount && groupCount < toolCount && tall.reachable && (await toolsMissing()).length === 0, `the tool strip has all ${toolCount} tools in ${groupCount} buttons (grouped ones open a flyout) and every button is on the screen at 1500 x 940`);
  for (const [w, hgt] of [[1280, 720], [1050, 530], [800, 500]]) {
    await page.setViewportSize({ width: w, height: hgt });
    await ed.frames();
    const s = await strip();
    check(s.count === groupCount && s.reachable && s.hit && (await toolsMissing()).length === 0, `${w} x ${hgt}: all ${groupCount} strip buttons (${toolCount} tools) are on the screen and can be clicked`);
    // the last tool of the strip (Zoom, below the separator), picked with the mouse
    await page.locator('.jdv-strip .jdv-tool').last().click();
    check((await ed.state()).tool === 'zoom', `${w} x ${hgt}: the last tool of the strip, Zoom, can be picked with the mouse`);
    await page.keyboard.press('v');
  }
  // a dialog never hides its own OK button
  await page.setViewportSize({ width: 1050, height: 530 });
  await ed.frames();
  const closeAll = async () => { for (let i = 0; i < 4 && (await ed.dialogCount()); i++) { await page.keyboard.press('Escape'); await ed.frames(); } };
  const wanted = [['Edit', 'edit.preferences', 'PREFERENCES'], ['File', 'file.setup', 'DOCUMENT SETUP'], ['Help', 'help.shortcuts', 'KEYBOARD SHORTCUTS'], ['Help', 'help.about', 'ABOUT ALMOSTVECTOR']];
  for (const size of [{ width: 1050, height: 530 }, { width: 800, height: 500 }]) {
    await page.setViewportSize(size);
    await ed.frames();
    for (const [menu, id, title] of wanted) {
      await ed.menu(menu, id);
      await ed.waitDialog(title);
      const d = await ed.dialog();
      check(d.buttonsInView && d.height <= size.height, `${size.width} x ${size.height}: ${title} fits the window and its OK button is in view (${d.height} px high)`);
      await closeAll();
    }
  }
  // the licenses box (opened from About) is the tallest text there is: its list scrolls inside it, and OK stays in view
  for (const size of [{ width: 1050, height: 530 }, { width: 800, height: 500 }]) {
    await page.setViewportSize(size);
    await ed.frames();
    await ed.menu('Help', 'help.about');
    await ed.waitDialog('ABOUT ALMOSTVECTOR');
    await page.locator('.jdv-shade').last().locator('.jdv-about button.jdv-btn').click();
    await ed.waitDialog('OPEN-SOURCE LICENSES');
    const d = await ed.dialog();
    const box = await page.evaluate(() => { const e = [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('.jdv-licenses'); return { scrolls: e.scrollHeight > e.clientHeight + 20, h: Math.round(e.getBoundingClientRect().height) }; });
    check(d.buttonsInView && d.height <= size.height && box.scrolls, `${size.width} x ${size.height}: OPEN-SOURCE LICENSES fits the window, its text scrolls inside a ${box.h} px area and OK is in view (${d.height} px high)`);
    await closeAll();
  }
  await page.setViewportSize({ width: 1050, height: 530 });
  await ed.frames();
  await ed.menu('Edit', 'edit.preferences');
  await ed.waitDialog('PREFERENCES');
  await shotBoth(page, 'jdvector-short-1050x530');
  await closeAll();

  // the labels of a polygon and of a star (Sides, Points, Outer radius, Inner radius) fit as well
  await page.setViewportSize({ width: 1500, height: 940 });
  await ed.frames();
  const [pgon, pstar] = await ed.addItems([
    { type: 'path', shape: { kind: 'polygon', cx: 9, cy: 6, r: 1, n: 5, rot: 0 }, style: { fill: { color: '#999999' }, stroke: { color: '#222222', width: 1 / 24 } } },
    { type: 'path', shape: { kind: 'star', cx: 9, cy: 9, r1: 0.8, r2: 0.4, n: 5, rot: 0 }, style: { fill: { color: '#999999' }, stroke: null } },
  ]);
  for (const id of [pgon, pstar]) {
    await ed.select([id]);
    await ed.frames();
    const labels = await labelsFit();
    check(labels.length >= 8 && labels.every((l) => !l.wraps && !l.cut), `a ${id === pgon ? 'polygon' : 'star'}: its ${labels.length} labels fit too (${labels.map((l) => l.text).join(', ')})`);
  }

  noErrors(errors);
} finally {
  await ed.close();
}
