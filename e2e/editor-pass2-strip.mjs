// Pass 2 integration (P2F): the grouped tool strip, with the real mouse and keyboard (TOOL-01..03, Q14, D160). One button per group, a corner triangle on a grouped button, the flyout (popupMenu) opened by the triangle, by
// a held press and by a right-click, the picked tool becomes the group's shown button, a tool key changes it too, every tool can be reached
// at 1500 x 940 and at 1280 x 720, tooltips stay "Name (Key)". Screenshots in both looks are in scratch/.
import { startEditor, check, noErrors, shotBoth, stripButton, openStripFlyout, pickInStrip } from './helpers/editor.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const ed = await startEditor({ width: 1500, height: 940 });
  const { page, errors } = ed;
  const tool = async () => (await ed.state()).tool;
  const info = (id) => page.evaluate((i) => {
    const b = document.querySelector(`.jdv-strip .jdv-tool[data-tool="${i}"], .jdv-strip .jdv-tool[data-tools~="${i}"]`);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { tool: b.dataset.tool, tools: b.dataset.tools || '', title: b.title, label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'), active: b.classList.contains('active'), split: b.classList.contains('split'), left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }, id);
  const flyout = () => page.evaluate(() => {
    const m = document.querySelector('.jdv-menu');
    if (!m) return null;
    const r = m.getBoundingClientRect();
    return { left: r.left, top: r.top, rows: [...m.querySelectorAll(':scope > .jdv-menu-item')].map((x) => ({ id: x.dataset.id, label: x.querySelector('.jdv-menu-label').textContent, keys: x.querySelector('.jdv-menu-keys').textContent, svg: !!x.querySelector('.jdv-menu-ico svg') })) };
  });
  const allIds = await page.evaluate(() => window.jdvector.app.toolList().map((t) => t.id));
  const strip = () => page.evaluate(() => {
    const box = document.querySelector('.jdv-strip').getBoundingClientRect();
    const tools = [...document.querySelectorAll('.jdv-strip .jdv-tool')];
    const fits = tools.every((t) => { const b = t.getBoundingClientRect(); return b.top >= box.top - 0.5 && b.bottom <= box.bottom + 0.5 && b.bottom <= innerHeight && b.right <= box.right + 0.5; });
    const hit = tools.every((t) => { const b = t.getBoundingClientRect(); const e = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return e === t || t.contains(e); });
    return { count: tools.length, fits, hit, scrolls: document.querySelector('.jdv-strip').scrollHeight > document.querySelector('.jdv-strip').clientHeight + 1, split: tools.filter((t) => t.classList.contains('split')).length };
  });

  try {
    await ed.settle();

    // ═════════ TOOL-01: groups, the corner mark, the strip fits ═════════
    const s0 = await strip();
    check(s0.count === 13 && s0.split === 6, `TOOL-01: one button per group, 13 buttons for ${allIds.length} tools, 6 of them grouped (${s0.count} / ${s0.split})`);
    check(s0.fits && s0.hit && !s0.scrolls, 'TOOL-01: at 1500 x 940 every button is inside the strip, on the screen, clickable, and the strip does not scroll');
    const grouped = await page.evaluate(() => [...document.querySelectorAll('.jdv-strip .jdv-tool')].map((b) => {
      const c = b.querySelector('.jdv-tool-caret');
      const after = c ? getComputedStyle(c, '::after') : null;
      return { id: b.dataset.tool, tools: b.dataset.tools || '', caret: !!c, mark: after ? after.borderBottomColor : '', width: c ? c.getBoundingClientRect().width : 0, atCorner: c ? (() => { const r = b.getBoundingClientRect(); const k = c.getBoundingClientRect(); return k.right <= r.right + 0.5 && k.bottom <= r.bottom + 0.5 && r.right - k.right < 3 && r.bottom - k.bottom < 3; })() : false };
    }));
    check(grouped.filter((g) => g.caret).length === 6 && grouped.filter((g) => !g.caret).every((g) => !g.tools), 'TOOL-01: the six grouped buttons show the corner triangle and the other seven do not');
    check(grouped.filter((g) => g.caret).every((g) => g.atCorner && g.mark && g.mark !== 'rgba(0, 0, 0, 0)'), 'TOOL-01: the triangle sits in the bottom-right corner of the button and is drawn');
    check(grouped.map((g) => g.id).join() === 'select,direct,pen,pencil,line,rect,rotate,scale,shapebuilder,scissors,eyedropper,hand,zoom', `the groups start on Selection, Direct Selection, Pen, Pencil, Line, Rectangle, Rotate, Scale, Shape Builder, Scissors, Eyedropper, Hand, Zoom (${grouped.map((g) => g.id)})`);
    const members = Object.fromEntries(grouped.filter((g) => g.tools).map((g) => [g.id, g.tools]));
    check(members.direct === 'direct group-select lasso' && members.pen === 'pen add-anchor delete-anchor anchor-point' && members.rect === 'rect ellipse polygon star' && members.rotate === 'rotate reflect' && members.scale === 'scale shear' && members.eyedropper === 'eyedropper measure', 'the groups are Direct / Group Selection / Lasso, the Pen and its three anchor tools, Rectangle / Ellipse / Polygon / Star, Rotate / Reflect, Scale / Shear, Eyedropper / Measure');
    check((await tool()) === 'select' && (await info('select')).active && (await info('select')).pressed === 'true', 'the active tool (Selection) has its button marked active');
    check((await info('pen')).active === false && (await info('pen')).pressed === 'false', 'the other buttons are not active');
    await shotBoth(page, 'p2f-strip-1500x940');

    // ═════════ the flyout by the triangle (Q14) ═════════
    await openStripFlyout(page, 'direct');
    let fl = await flyout();
    let btn = await info('direct');
    check(fl && fl.rows.map((r) => r.id).join() === 'tool.direct,tool.group-select,tool.lasso', `Q14: the triangle opens a flyout listing the group's tools (${fl?.rows.map((r) => r.label)})`);
    check(fl.rows.map((r) => `${r.label} ${r.keys}`.trim()).join('|') === 'Direct Selection A|Group Selection|Lasso Q', `Q14: each row has the tool's name and key ("${fl.rows.map((r) => r.label + ' ' + r.keys)}")`);
    check(fl.rows.every((r) => r.svg), 'Q14: each row has the tool\'s icon');
    check(fl.left >= btn.right && Math.abs(fl.top - btn.top) < 8, `Q14: the flyout opens to the right of the button (menu x ${Math.round(fl.left)}, button right ${Math.round(btn.right)})`);
    await shotBoth(page, 'p2f-strip-flyout-direct');
    await page.locator('.jdv-menu-item[data-id="tool.lasso"]').click();
    await ed.frames();
    btn = await info('lasso');
    check((await tool()) === 'lasso' && btn.tool === 'lasso' && btn.title.split('\n')[0] === 'Lasso (Q)' && btn.active && btn.label === 'Lasso', `Q14: picking Lasso from the flyout makes it the active tool and the group's shown button ("${btn.title.split('\n')[0]}")`);
    check(!(await flyout()), 'the flyout closes after the pick');
    check((await info('select')).active === false, 'Selection is no longer marked active');
    await page.locator('.jdv-strip .jdv-tool[data-tool="lasso"]').click(); // a click on the grouped button picks what it shows
    check((await tool()) === 'lasso' && !(await flyout()), 'a plain click on the grouped button picks the tool it shows and opens no flyout');
    await page.locator('.jdv-strip .jdv-tool[data-tool="select"]').click();
    check((await tool()) === 'select' && (await info('lasso')).tool === 'lasso' && !(await info('lasso')).active, 'the group remembers its shown tool (Lasso) while another tool is active, and is not marked active');

    // ═════════ a tool key changes the shown tool (any route) ═════════
    await page.keyboard.press('a');
    check((await tool()) === 'direct' && (await info('direct')).tool === 'direct' && (await info('direct')).active, 'the key A picks Direct Selection: the group shows it and is marked active');
    await page.keyboard.press('Shift+c');
    check((await tool()) === 'anchor-point' && (await info('pen')).tool === 'anchor-point' && (await info('pen')).active && (await info('pen')).title.split('\n')[0] === 'Anchor Point (Shift+C)', 'the key Shift+C picks the Anchor Point tool: the Pen\'s group shows it, active, tooltip "Anchor Point (Shift+C)"');
    await page.keyboard.press('Shift+=');
    check((await tool()) === 'add-anchor' && (await info('pen')).tool === 'add-anchor' && (await info('pen')).title.split('\n')[0] === 'Add Anchor Point (+)', `Shift+= (the plus key) picks Add Anchor Point and its tooltip reads "Add Anchor Point (+)" (${(await info('pen')).title.split('\n')[0]})`);
    await page.keyboard.press('-');
    check((await tool()) === 'delete-anchor' && (await info('pen')).title.split('\n')[0] === 'Delete Anchor Point (-)', 'the key - picks Delete Anchor Point, tooltip "Delete Anchor Point (-)"');
    await page.keyboard.press('p');
    check((await tool()) === 'pen' && (await info('pen')).tool === 'pen', 'P brings the Pen back to the group\'s button');
    await page.keyboard.press('l');
    check((await tool()) === 'ellipse' && (await info('rect')).tool === 'ellipse' && (await info('rect')).title.split('\n')[0] === 'Ellipse (L)', 'L picks Ellipse: the shapes group shows it, tooltip "Ellipse (L)"');
    // a menu route: Object > Transform ... is not a tool; the Edit menu has none; pick through the app like the status bar does
    await page.evaluate(() => window.jdvector.app.setTool('star'));
    check((await info('rect')).tool === 'star', 'a tool picked by any other route (the program itself) is shown too');
    await page.keyboard.press('v');

    // ═════════ press and hold (Q14) ═════════
    btn = await info('rect');
    const cx = (btn.left + btn.right) / 2;
    const cy = (btn.top + btn.bottom) / 2 - 5; // away from the triangle
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await sleep(120);
    check(!(await flyout()), 'Q14: a press held for 120 ms has not opened the flyout yet');
    await sleep(380);
    fl = await flyout();
    check(fl && fl.rows.length === 4 && fl.left >= btn.right, 'Q14: a press held for 500 ms opens the flyout (four shape tools) to the right of the button');
    await page.mouse.up();
    await ed.frames();
    check(!!(await flyout()) && (await tool()) === 'select', 'Q14: letting go after a hold leaves the flyout open and picks nothing');
    await page.locator('.jdv-menu-item[data-id="tool.polygon"]').click();
    await ed.frames();
    check((await tool()) === 'polygon' && (await info('rect')).tool === 'polygon' && (await info('rect')).title.split('\n')[0] === 'Polygon', 'Q14: Polygon (no key) picked from the held flyout becomes the shown button, tooltip "Polygon"');
    // a short press is a click, not a hold
    await page.keyboard.press('v');
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await sleep(60);
    await page.mouse.up();
    await sleep(450);
    check(!(await flyout()) && (await tool()) === 'polygon', 'Q14: a quick click picks the shown tool and no flyout opens afterwards');

    // ═════════ right-click opens it too, Escape closes it ═════════
    await page.keyboard.press('v');
    await page.locator('.jdv-strip .jdv-tool[data-tool="rotate"]').click({ button: 'right' });
    fl = await flyout();
    check(fl && fl.rows.map((r) => r.label).join() === 'Rotate,Reflect', 'a right-click on a grouped button opens its flyout (Rotate, Reflect)');
    check(fl.rows.map((r) => r.keys).join() === 'R,O', 'the rows show the keys R and O');
    await page.keyboard.press('Escape');
    check(!(await flyout()) && (await tool()) === 'select', 'Esc closes the flyout and changes nothing');
    await page.locator('.jdv-strip .jdv-tool[data-tool="select"]').click({ button: 'right' });
    check(!(await flyout()), 'a right-click on a button with no group opens nothing');

    // ═════════ every tool is reachable with the mouse ═════════
    const bad = [];
    for (const id of allIds) {
      await pickInStrip(page, id);
      await ed.frames();
      const b = await info(id);
      if ((await tool()) !== id || !b || b.tool !== id || !b.active || b.pressed !== 'true') bad.push(id);
    }
    check(bad.length === 0, `TOOL-01: all ${allIds.length} tools can be picked with the mouse from the strip or a flyout and each leaves its button shown and active ${bad.join()}`);
    const titles = await page.evaluate(() => window.jdvector.app.toolList().map((t) => t.id));
    const wrong = [];
    for (const id of titles) {
      await pickInStrip(page, id);
      const b = await info(id);
      const def = await page.evaluate((i) => { const t = window.jdvector.app.toolList().find((x) => x.id === i); return { title: t.title, key: t.key, keyLabel: t.keyLabel }; }, id);
      const first = b.title.split('\n')[0];
      if (!first.startsWith(def.title) || (def.key && !/\(.+\)$/.test(first)) || (!def.key && first !== def.title)) wrong.push(`${id}: ${first}`);
    }
    check(wrong.length === 0, `TOOL-02: every tooltip's first line is "Name (Key)" or just the name for a tool with no key ${wrong.join('; ')}`);

    // ═════════ a short window ═════════
    await page.keyboard.press('v');
    for (const [w, h] of [[1280, 720], [1050, 530], [800, 500]]) {
      await page.setViewportSize({ width: w, height: h });
      await ed.frames();
      const s = await strip();
      check(s.count === 13 && s.fits && s.hit, `${w} x ${h}: all 13 buttons are on the screen and can be clicked`);
      if (w === 1280) check(!s.scrolls, '1280 x 720: the strip does not scroll');
      await page.locator('.jdv-strip .jdv-tool').last().click();
      check((await tool()) === 'zoom', `${w} x ${h}: the last button, Zoom, can be picked with the mouse`);
      await openStripFlyout(page, 'star');
      fl = await flyout();
      const inside = await page.evaluate(() => { const r = document.querySelector('.jdv-menu').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
      check(fl && fl.rows.length === 4 && inside, `${w} x ${h}: the shapes flyout opens inside the window`);
      await page.keyboard.press('Escape');
      await page.keyboard.press('v');
      if (w === 1280) await shotBoth(page, 'p2f-strip-1280x720');
    }
    await page.setViewportSize({ width: 1500, height: 940 });
    await ed.frames();

    // ═════════ Space still pans after a pick (the button does not keep the keyboard) ═════════
    await openStripFlyout(page, 'pen');
    await page.locator('.jdv-menu-item[data-id="tool.add-anchor"]').click();
    const focused = await page.evaluate(() => document.activeElement?.closest?.('.jdv-tool') ? 'strip' : document.activeElement?.tagName);
    check(focused !== 'strip', `a tool picked from a flyout does not leave the strip button focused (${focused})`);

    noErrors(errors);
  } finally {
    await ed.close();
  }
}
await main();
