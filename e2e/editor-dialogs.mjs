// The dialogs with the real keyboard and mouse: About, Keyboard Shortcuts, Preferences (what it offers, what it refuses, that it is
// kept between runs), Document Setup (the shop's sizes either way round, shop notation, Swap, refusals, Escape / Cancel / Enter),
// New Document, and how every dialog behaves (modal, Escape cancels, the buttons stay in view in a short window, the title drags).
// About also names the libraries and opens Open-Source Licenses: the text of dist/third-party-licenses.txt in an area that scrolls and can be selected.
// Dark and light screenshots go to scratch/.
import fs from 'node:fs';
import path from 'node:path';
import { startEditor, check, noErrors, shot, setTheme, near } from './helpers/editor.mjs';
import { DIST } from './lib.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const steps = async () => (await ed.state()).steps;
const sel = async () => (await ed.state()).selection;
const field = (title) => page.locator(`.jdv-dlg [title="${title}"]`);
const labelled = (label) => page.locator(`.jdv-dlg [aria-label="${label}"]`);
const sizeText = () => page.$eval('.jdv-dlg select[aria-label="Size"]', (s) => s.selectedOptions[0].textContent);
/** A length field's text as inches (the dialogs show fractions when it is an exact 1/64, decimals otherwise). */
const fieldInches = async (title) => {
  const t = (await field(title).inputValue()).replace(/"/g, '').trim();
  const m = /^(?:(\d+)\s+)?(\d+)\/(\d+)$/.exec(t);
  if (m) return Number(m[1] || 0) + Number(m[2]) / Number(m[3]);
  return Number(t);
};
const typeIn = async (loc, text, key = 'Tab') => {
  await loc.click();
  await loc.fill(text);
  await loc.press(key);
};
const closeByEscape = async () => {
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
};

try {
  const [a, b] = await ed.addRects([
    { x: 1, y: 5, w: 2, h: 1.5, fill: '#e2574a' },
    { x: 5, y: 5, w: 2, h: 1.5, fill: '#4ae27a' },
  ]);
  await ed.settle();
  let st = await ed.state();
  const start = st.steps;

  // ═════════ About ═════════
  await ed.menu('Help', 'help.about');
  await ed.waitDialog('ABOUT ALMOSTVECTOR');
  let d = await ed.dialog();
  check(same(d.buttons, ['OK']) && d.primary === 'OK', 'About has one button, OK');
  check(/Vector drawing for the sheet metal shop/.test(d.text) && /Part of the AlmostCAD suite\./.test(d.text) && !/undefined|null|NaN/.test(d.text), `About says what the program is: "${d.text.replace(/\s+/g, ' ').trim()}"`);
  check(/primary/.test(d.focus), 'the keyboard starts on OK');
  const aboutLook = await page.evaluate(() => {
    const box = [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('.jdv-about');
    const logo = box.querySelector('.jdv-about-logo');
    return { logo: !!logo, oldLogo: !!document.querySelector('.jdv-empty-logo'), pick: getComputedStyle(box).userSelect, centred: getComputedStyle(box).textAlign, logoSize: logo ? getComputedStyle(logo).fontSize : '' };
  });
  check(aboutLook.logo && !aboutLook.oldLogo && aboutLook.pick === 'text' && aboutLook.centred === 'center' && aboutLook.logoSize === '36px', `the About box has its own logo class (.jdv-about-logo, 36 px), centred, and its words can be selected: ${JSON.stringify(aboutLook)}`);
  // the lines are paragraphs, as in JD PDF's About, with room between them; one line names the libraries; a button opens the licenses
  const aboutParas = await page.evaluate(() => {
    const box = [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('.jdv-about');
    const ps = [...box.querySelectorAll(':scope > p')];
    const rects = ps.map((p) => p.getBoundingClientRect());
    return {
      texts: ps.map((p) => p.textContent),
      bareLines: [...box.children].filter((c) => c.tagName === 'DIV' && !c.classList.contains('jdv-about-logo')).length,
      gaps: rects.slice(1).map((r, i) => Math.round(r.top - rects[i].bottom)),
      logoGap: Math.round(rects[0].top - box.querySelector('.jdv-about-logo').getBoundingClientRect().bottom),
      fits: box.scrollWidth <= box.clientWidth,
    };
  });
  check(aboutParas.bareLines === 0 && same(aboutParas.texts, ['Vector drawing for the sheet metal shop', 'Part of the AlmostCAD suite.', 'Built with open-source libraries. The full list, with each license, is under Open-Source Licenses.', 'Open-Source Licenses']),
    `the About lines are paragraphs, not bare divs, and one names the libraries: ${JSON.stringify(aboutParas.texts)}`);
  check(aboutParas.gaps.every((g) => g >= 8 && g <= 16) && aboutParas.logoGap >= 6 && aboutParas.fits, `with paragraph spacing between them, as in JD PDF's About (gaps ${aboutParas.gaps.join(', ')} px, under the logo ${aboutParas.logoGap} px), nothing cut off`);
  const licensesBtn = page.locator('.jdv-shade').last().locator('.jdv-about button.jdv-btn');
  check((await licensesBtn.count()) === 1 && (await licensesBtn.textContent()) === 'Open-Source Licenses' && !(await licensesBtn.evaluate((b) => b.classList.contains('primary'))), 'a button "Open-Source Licenses" sits in the About box (OK stays the main button)');
  await licensesBtn.dblclick(); // a double click must not open two boxes
  await ed.waitDialog('OPEN-SOURCE LICENSES');
  await ed.frames();
  d = await ed.dialog();
  check((await ed.dialogCount()) === 2 && d.title === 'OPEN-SOURCE LICENSES' && same(d.buttons, ['OK']) && d.primary === 'OK' && d.buttonsInView, `the licenses open in a box of their own on top of About (one box, titled in capitals, with OK): "${d.title}"`);
  const licensesFile = fs.readFileSync(path.join(DIST, 'third-party-licenses.txt'), 'utf8');
  const lic = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('.jdv-licenses');
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { text: el.textContent, scrolls: el.scrollHeight > el.clientHeight + 20, overflowY: cs.overflowY, userSelect: cs.userSelect, tabindex: el.getAttribute('tabindex'), height: Math.round(r.height), width: Math.round(r.width), mono: /mono|consolas|courier/i.test(cs.fontFamily) };
  });
  check(lic.text === licensesFile.trim(), `the box shows the whole of dist/third-party-licenses.txt (${lic.text.length} characters)`);
  check(/^AlmostVector: open-source licenses\n/.test(lic.text) && ['immer', 'path-bool', '@cantoo/pdf-lib', 'fast-xml-parser', 'Permission is hereby granted, free of charge'].every((w) => lic.text.includes(w)), 'it names the packages and carries the MIT text');
  check(lic.scrolls && lic.overflowY === 'auto' && lic.height <= 360 && lic.height >= 200 && lic.userSelect === 'text' && lic.tabindex === '0', `the text sits in an area that scrolls (${lic.height} px high) and can be selected and reached with the keyboard`);
  // the area scrolls with the wheel and the keys, and its words can be selected with the mouse
  const area = page.locator('.jdv-shade').last().locator('.jdv-licenses');
  await area.hover();
  await page.mouse.wheel(0, 400);
  await ed.frames();
  const wheeled = await area.evaluate((e) => e.scrollTop);
  await area.focus();
  await page.keyboard.press('PageDown');
  await ed.frames();
  const paged = await area.evaluate((e) => e.scrollTop);
  check(wheeled > 100 && paged > wheeled, `the wheel scrolls it (${wheeled} px) and so does Page Down (${paged} px)`);
  // back to the top, and wait until it stays there (a wheel scroll may still be gliding when it is reset)
  for (let i = 0; i < 40; i++) {
    await area.evaluate((e) => { e.scrollTop = 0; });
    await page.waitForTimeout(50);
    if ((await area.evaluate((e) => e.scrollTop)) === 0) break;
  }
  await area.click({ position: { x: 24, y: 8 }, clickCount: 3 });
  const picked = await page.evaluate(() => window.getSelection().toString());
  check(picked.trim().length > 20 && licensesFile.includes(picked.trim()), `a triple click selects text of it, to copy: "${picked.trim().slice(0, 40)}"`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelectorAll('.jdv-shade').length === 1, null, { timeout: 8000 });
  d = await ed.dialog();
  check(d.title === 'ABOUT ALMOSTVECTOR', 'Escape closes the licenses and leaves About open');
  // the file cannot be read (a page that was not made by build.mjs): said in words, no empty box
  await page.route('**/third-party-licenses.txt', (route) => route.fulfill({ status: 404, body: 'not found' }));
  await licensesBtn.click();
  await page.waitForFunction(() => !!document.querySelector('.jdv-toast.error'), null, { timeout: 8000 });
  await ed.frames();
  const noFile = (await ed.toasts()).filter((t) => t.text === 'The license list could not be read');
  check(noFile.length === 1 && noFile[0].kind === 'error' && (await ed.dialogCount()) === 1, `without the file: an error message "${noFile[0] && noFile[0].text}" and no empty box`);
  await page.unroute('**/third-party-licenses.txt');
  for (let i = errors.length - 1; i >= 0; i--) if (/third-party-licenses/.test(errors[i])) errors.splice(i, 1); // the 404 made on purpose
  // modal: the keyboard and the mouse stay out of the drawing
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await ed.click([2, 5.75]);
  check((await sel()).length === 0 && (await ed.state()).layers[0].items.length === 2, 'while a dialog is open the drawing does not react to the keyboard or the mouse');
  await closeByEscape();
  check((await ed.dialogCount()) === 0, 'Escape closes About');
  await ed.menu('Help', 'help.about');
  await ed.waitDialog('ABOUT ALMOSTVECTOR');
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  check(true, 'Enter closes it too (OK is the main button)');
  await ed.menu('Help', 'help.about');
  await ed.waitDialog('ABOUT ALMOSTVECTOR');
  await page.click('.jdv-dlg-x');
  await ed.waitNoDialog();
  check(true, 'and so does the X');

  // ═════════ Keyboard Shortcuts ═════════
  await ed.menu('Help', 'help.shortcuts');
  await ed.waitDialog('KEYBOARD SHORTCUTS');
  d = await ed.dialog();
  const heads = await page.$$eval('.jdv-dlg .jdv-psec', (els) => els.map((e) => e.textContent));
  check(same(heads, ['File', 'Edit', 'Object', 'Select', 'View', 'Window', 'Tools', 'Mouse, touchpad and navigation', 'While drawing with the Pen']), `the groups: ${heads.join(', ')} (Help has no shortcut keys; Window has Next / Previous Drawing)`);
  const rowsText = await page.$$eval('.jdv-dlg .jdv-linerow', (els) => els.map((e) => [e.children[0].textContent, e.children[1].textContent]));
  const find = (name) => rowsText.find((r) => r[0] === name);
  check(find('Undo')?.[1] === 'Ctrl+Z' && /Ctrl\+Shift\+Z/.test(find('Redo')?.[1] || ''), 'Undo is Ctrl+Z, Redo is Ctrl+Shift+Z');
  check(rowsText.some((r) => r[1] === 'V') && rowsText.some((r) => r[1] === 'H') && rowsText.some((r) => r[1] === 'Z'), 'the tool letters are listed (V, H, Z)');
  const expectRows = await page.evaluate(() => {
    const app = window.jdvector.app;
    const entries = [...app.catalog.entries.values()].filter((e) => e.shortcut).length;
    return entries;
  });
  check(rowsText.length >= expectRows + 3 + 6, `every shortcut of the menus is listed (${rowsText.length} rows for ${expectRows} shortcuts + 3 tools + 6 mouse rows)`);
  check(rowsText.some((r) => /wheel/i.test(r[1])) && rowsText.some((r) => /middle/i.test(r[1])), 'the mouse wheel and the middle button are explained');
  check((await ed.dialog()).buttonsInView, 'OK is in view although the list is long');
  await closeByEscape();

  // ═════════ Preferences ═════════
  await page.keyboard.press('Control+,');
  await ed.waitDialog('PREFERENCES');
  d = await ed.dialog();
  check(same(d.buttons, ['OK', 'Cancel']) && d.primary === 'OK', 'Preferences: OK and Cancel, OK is the main button');
  const strokeHint = await page.evaluate(() => {
    const c = [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('.jdv-dlg .jdv-chk input[type=checkbox]').closest('.jdv-choice');
    const small = c?.querySelector('small');
    return small ? { text: small.textContent, shown: small.getBoundingClientRect().height > 0, title: c.querySelector('label').title || '' } : null;
  });
  check(strokeHint && strokeHint.shown && strokeHint.text === 'Line weights grow and shrink with the shape when an object is scaled' && strokeHint.title === '', `Scale strokes has its sentence under it, in sight and not only in a tooltip (the same words as in the Scale box): "${strokeHint && strokeHint.text}"`);
  const cornersRow = await page.evaluate(() => {
    const boxes = [...[...document.querySelectorAll('.jdv-shade')].at(-1).querySelectorAll('.jdv-dlg .jdv-chk input[type=checkbox]')];
    const c = boxes[1]?.closest('.jdv-choice');
    const small = c?.querySelector('small');
    return c ? { label: c.querySelector('label').textContent.trim(), checked: boxes[1].checked, text: small?.textContent || '', shown: !!small && small.getBoundingClientRect().height > 0, after: boxes[0].closest('.jdv-choice').nextElementSibling === c } : null;
  });
  check(cornersRow && cornersRow.label === 'Scale corners' && cornersRow.after && cornersRow.checked === false && cornersRow.shown && cornersRow.text === 'Rounded corners grow and shrink with the shape', `Scale corners sits right under Scale strokes, off to begin with, with its sentence in sight: ${JSON.stringify(cornersRow)}`);
  const values = {
    units: await labelled('Units').inputValue(),
    coords: await labelled('Coordinates').inputValue(),
    nudge: await field('Nudge distance').inputValue(),
    big: await field('Shift+arrow multiplier').inputValue(),
    strokes: await page.locator('.jdv-dlg .jdv-chk input[type=checkbox]').first().isChecked(),
    grid: await field('Grid size').inputValue(),
    div: await field('Grid subdivisions').inputValue(),
    auto: await field('Autosave minutes').inputValue(),
  };
  check(same(values, { units: 'frac', coords: 'cad', nudge: '1/16"', big: '10', strokes: false, grid: '1"', div: '8', auto: '5' }), `the starting values: ${JSON.stringify(values)}`);
  check(/Lengths look like 3 1\/8"/.test(d.text), 'an example shows what a length looks like in the chosen unit');
  await labelled('Units').selectOption('dec');
  check(/Lengths look like 3\.125"/.test((await ed.dialog()).text), 'Decimal inches: 3.125"');
  await labelled('Units').selectOption('mm');
  check(/Lengths look like 79\.375 mm/.test((await ed.dialog()).text), 'Millimetres: 79.375 mm');
  check((await field('Nudge distance').inputValue()) === '1.5875 mm' && (await field('Grid size').inputValue()) === '25.4 mm', 'the length fields turn into the new unit with it (1/16" is 1.5875 mm)');
  await labelled('Units').selectOption('pt');
  check(/Lengths look like 225 pt/.test((await ed.dialog()).text), 'Points: 225 pt');
  await labelled('Units').selectOption('frac');
  check((await field('Nudge distance').inputValue()) === '1/16"', 'and back to fractions: 1/16"');
  // Cancel and Escape change nothing
  await labelled('Units').selectOption('mm');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  check((await ed.state()).prefs.units === 'frac', 'Cancel throws the changes away');
  await page.keyboard.press('Control+,');
  await ed.waitDialog('PREFERENCES');
  await labelled('Units').selectOption('mm');
  await closeByEscape();
  check((await ed.state()).prefs.units === 'frac', 'so does Escape');

  // what is refused
  await page.keyboard.press('Control+,');
  await ed.waitDialog('PREFERENCES');
  await typeIn(field('Nudge distance'), 'abc');
  check((await ed.dialog()).error === '"abc" is not a length' && (await field('Nudge distance').inputValue()) === 'abc' && (await field('Nudge distance').getAttribute('class')).includes('bad'), 'a nudge of abc: the dialog says why, and the text stays so it can be fixed');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(d !== null && d.error === 'The nudge distance must be a length above zero, like 8-1/2 or 36in', `OK does not close on it: "${d?.error}"`);
  await typeIn(field('Nudge distance'), '0');
  await ed.pressButton('OK');
  check((await ed.dialog())?.error === 'The nudge distance must be a length above zero, like 8-1/2 or 36in', 'a nudge of 0 is refused');
  await typeIn(field('Nudge distance'), '1/16');
  check((await ed.dialog()).error === '' && !(await field('Nudge distance').getAttribute('class')).includes('bad'), 'a good value clears the complaint');
  await typeIn(field('Grid subdivisions'), '0');
  await ed.pressButton('OK');
  check(/whole number from 1 to 100/.test((await ed.dialog())?.error || ''), 'a grid with 0 subdivisions is refused');
  await typeIn(field('Grid subdivisions'), '8');
  await typeIn(field('Autosave minutes'), '-1');
  await ed.pressButton('OK');
  check((await ed.dialog())?.error === 'The autosave time must be a number of minutes, or 0 for off', `a negative autosave time is refused: "${(await ed.dialog())?.error}"`);
  await typeIn(field('Autosave minutes'), '0');
  await typeIn(field('Shift+arrow multiplier'), '5');
  await typeIn(field('Nudge distance'), '1/8');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.prefs.nudge === 0.125 && st.prefs.bigNudge === 5 && st.prefs.autosaveMinutes === 0, 'good values: OK keeps them (nudge 1/8", Shift+arrow 5 times, no autosave)');
  check(st.steps === start && !st.dirty, 'preferences are not part of the drawing: no undo step, not unsaved');
  await ed.click([2, 5.75]);
  const x0 = (await ed.bounds(a))[0];
  await page.keyboard.press('ArrowRight');
  check(near((await ed.bounds(a))[0], x0 + 0.125, 1e-9), 'the arrow key now nudges by 1/8"');
  await page.keyboard.press('Shift+ArrowRight');
  check(near((await ed.bounds(a))[0], x0 + 0.125 + 5 * 0.125, 1e-9), 'and Shift+arrow by 5 times that');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');

  // units and coordinates are kept, and the whole program follows
  await page.keyboard.press('Control+,');
  await ed.waitDialog('PREFERENCES');
  await labelled('Units').selectOption('mm');
  await labelled('Coordinates').selectOption('down');
  await typeIn(field('Nudge distance'), '1/16"');
  await typeIn(field('Shift+arrow multiplier'), '10');
  await typeIn(field('Autosave minutes'), '5');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check((await ed.propText('X')) === '50.8 mm' && (await ed.propText('Y')) === '69.85 mm', `Properties follow: X ${await ed.propText('X')}, Y ${await ed.propText('Y')} (the middle of the rectangle: 2 in across, 8 1/2 - 5 3/4 = 2 3/4 in down)`);
  await ed.moveTo([2, 5.75]);
  await ed.frames();
  check(/^X: 50\.8 mm\s+Y: 69\.85 mm$/.test((await ed.statusText()).coords), `the status bar follows: "${(await ed.statusText()).coords}"`);
  await ed.reload();
  st = await ed.state();
  check(st.prefs.units === 'mm' && st.prefs.coords === 'down' && st.prefs.nudge === 1 / 16, 'Preferences are kept after the program is started again');
  check(st.prefs.gridSize === 1 && st.prefs.bigNudge === 10 && st.prefs.autosaveMinutes === 5, 'and changing the unit did not disturb the other numbers: the grid is exactly 1" (not 0.9999999999999999)');
  await page.keyboard.press('Control+,');
  await ed.waitDialog('PREFERENCES');
  check((await labelled('Units').inputValue()) === 'mm' && (await labelled('Coordinates').inputValue()) === 'down', 'and the dialog shows them');
  await labelled('Units').selectOption('frac');
  await labelled('Coordinates').selectOption('cad');
  await ed.pressButton('OK');
  await ed.waitNoDialog();

  // ═════════ Document Setup ═════════
  const A = async () => (await ed.state()).artboard;
  await ed.addRects([{ x: 1, y: 5, w: 2, h: 1.5, fill: '#e2574a' }]);
  await ed.settle();
  const base = await steps();
  await ed.menu('File', 'file.setup');
  await ed.waitDialog('DOCUMENT SETUP');
  d = await ed.dialog();
  check(same(d.buttons, ['OK', 'Cancel']) && d.primary === 'OK', 'Document Setup: OK and Cancel');
  check((await labelled('Artboard name').inputValue()) === 'Artboard 1' && (await field('Width').inputValue()) === '11"' && (await field('Height').inputValue()) === '8 1/2"', 'it starts with the artboard as it is: Artboard 1, 11" x 8 1/2"');
  check(/^Letter/.test(await sizeText()), `the size list names it: "${await sizeText()}"`);
  const groups = await page.$$eval('.jdv-dlg select[aria-label="Size"] optgroup', (els) => els.map((e) => [e.label, e.children.length]));
  check(same(groups, [['Paper', 5], ['Sheet metal', 5]]), 'the size list: five paper sizes and five sheet sizes');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check((await steps()) === base && !(await ed.state()).dirty, 'OK without a change is no change: no undo step, nothing unsaved');
  await ed.menu('File', 'file.setup');
  await ed.waitDialog('DOCUMENT SETUP');
  await closeByEscape();
  check((await steps()) === base, 'Escape cancels');
  await ed.menu('File', 'file.setup');
  await ed.waitDialog('DOCUMENT SETUP');
  await labelled('Size').selectOption("4' x 8' sheet");
  check((await field('Width').inputValue()) === '48"' && (await field('Height').inputValue()) === '96"', 'picking a sheet fills the size: 48" x 96"');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  check((await A()).w === 11, 'Cancel changes nothing');
  await ed.menu('File', 'file.setup');
  await ed.waitDialog('DOCUMENT SETUP');
  await labelled('Size').selectOption('Tabloid');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  let ab = await A();
  st = await ed.state();
  check(ab.w === 11 && ab.h === 17 && st.undo === 'Change artboard' && st.steps === base + 1 && st.dirty, 'Tabloid: the artboard is 11" x 17", one undo step named Change artboard');
  check(ab.x === 0 && ab.y === 0 && near((await ed.bounds((await ed.state()).layers[0].items[0].id))[0], 1), 'the corner stays at the origin and nothing drawn moves');
  await page.keyboard.press('Control+z');
  check((await A()).h === 8.5, 'Ctrl+Z gives the old size back');
  // shop notation, and a size in the list either way round
  await ed.menu('File', 'file.setup');
  await ed.waitDialog('DOCUMENT SETUP');
  await typeIn(field('Width'), '2\'-6"');
  check((await sizeText()) === 'Custom', 'a size that is not in the list says Custom');
  await typeIn(field('Height'), '4ft');
  check((await field('Height').inputValue()) === '48"' && (await field('Width').inputValue()) === '30"', `2'-6" is 30" and 4ft is 48" (${await field('Width').inputValue()} x ${await field('Height').inputValue()})`);
  await typeIn(field('Width'), '8-1/2');
  await typeIn(field('Height'), '11');
  check(/^Letter/.test(await sizeText()), 'typing 8-1/2 x 11 finds Letter');
  await typeIn(field('Width'), '11');
  await typeIn(field('Height'), '8-1/2');
  check(/^Letter/.test(await sizeText()), 'and 11 x 8-1/2 finds Letter too (either way round)');
  await page.getByRole('button', { name: 'Swap' }).click();
  check((await field('Width').inputValue()) === '8 1/2"' && (await field('Height').inputValue()) === '11"' && /^Letter/.test(await sizeText()), 'Swap turns the page: 8 1/2" x 11"');
  await typeIn(field('Width'), '25mm');
  check(near(await fieldInches('Width'), 25 / 25.4, 1e-3), `25mm is accepted in any unit (${await field('Width').inputValue()})`);
  await typeIn(field('Width'), '36in');
  await typeIn(field('Height'), '96in');
  check(/^3' x 8' sheet/.test(await sizeText()), 'typing 36in x 96in finds the 3\' x 8\' sheet');
  // refusals
  await typeIn(field('Width'), 'abc');
  check((await ed.dialog()).error === '"abc" is not a length' && (await field('Width').getAttribute('class')).includes('bad'), 'a width of abc: the dialog says why and keeps the text');
  await ed.pressButton('OK');
  check((await ed.dialog())?.error === 'The width must be a length above zero, like 8-1/2 or 36in', 'OK does not close on it');
  await typeIn(field('Width'), '-3');
  check(/not allowed here/.test((await ed.dialog()).error), `a negative width: "${(await ed.dialog()).error}"`);
  await typeIn(field('Width'), '30');
  check((await ed.dialog()).error === '', 'a good width clears it');
  await labelled('Artboard name').fill('');
  await ed.pressButton('OK');
  check((await ed.dialog())?.error === 'Give the artboard a name', 'an empty name is refused');
  await labelled('Artboard name').fill('Duct sheet');
  await labelled('Artboard name').press('Enter');
  await ed.waitNoDialog();
  ab = await A();
  st = await ed.state();
  check(ab.name === 'Duct sheet' && ab.w === 30 && ab.h === 96 && st.undo === 'Change artboard', 'Enter in a field is OK: Duct sheet, 30" x 96"');
  await page.keyboard.press('Control+z');
  ab = await A();
  check(ab.name === 'Artboard 1' && ab.w === 11 && ab.h === 8.5, 'one Ctrl+Z gives name and size back together');

  // ═════════ New Document ═════════
  await ed.settle();
  await page.keyboard.press('Control+n');
  await ed.waitDialog('NEW DOCUMENT');
  d = await ed.dialog();
  check(same(d.buttons, ['Create', 'Cancel']) && d.primary === 'Create', 'New Document: Create and Cancel, Create is the main button');
  check((await labelled('Name').inputValue()) === 'Untitled' && /^Letter/.test(await sizeText()), 'it starts as Untitled, Letter');
  await closeByEscape();
  check((await ed.state()).title === 'Untitled - AlmostVector', 'Escape: nothing happened');
  await page.keyboard.press('Control+n');
  await ed.waitDialog('NEW DOCUMENT');
  await labelled('Name').fill('Plenum lid');
  await labelled('Size').selectOption("4' x 8' sheet");
  await ed.pressButton('Create');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.title === 'Plenum lid - AlmostVector' && st.artboard.name === 'Plenum lid' && st.artboard.w === 48 && st.artboard.h === 96 && st.layers.length === 1 && st.layers[0].items.length === 0, `Create makes the new drawing: "${st.title}", ${st.artboard.w}" x ${st.artboard.h}", empty`);
  check(!st.dirty && st.steps === 0, 'a new drawing is not "unsaved" until something changes');
  await page.keyboard.press('Control+n');
  await ed.waitDialog('NEW DOCUMENT');
  await typeIn(field('Width'), 'abc');
  await ed.pressButton('Create');
  check((await ed.dialog())?.title === 'NEW DOCUMENT' && (await ed.dialog()).error === 'The width must be a length above zero, like 8-1/2 or 36in', 'Create does not close on a width that is not a length');
  await closeByEscape();

  // ═════════ every dialog: the title drags, and it works in a short window ═════════
  await page.keyboard.press('Control+,');
  await ed.waitDialog('PREFERENCES');
  const box0 = await page.locator('.jdv-dlg').boundingBox();
  const head = await page.locator('.jdv-dlg-head').boundingBox();
  await page.mouse.move(head.x + 40, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x + 100, head.y + head.height / 2 + 40, { steps: 5 });
  await page.mouse.up();
  const box1 = await page.locator('.jdv-dlg').boundingBox();
  check(near(box1.x - box0.x, 60, 2) && near(box1.y - box0.y, 40, 2), `the title bar drags the dialog (moved ${Math.round(box1.x - box0.x)}, ${Math.round(box1.y - box0.y)})`);
  await closeByEscape();
  await page.setViewportSize({ width: 1500, height: 360 });
  for (const open of [() => page.keyboard.press('Control+,'), () => ed.menu('Help', 'help.shortcuts'), () => ed.menu('File', 'file.setup')]) {
    await open();
    await ed.waitDialog();
    d = await ed.dialog();
    const body = await page.locator('.jdv-dlg-body').evaluate((e) => ({ over: e.scrollHeight > e.clientHeight, top: e.getBoundingClientRect().top }));
    check(d.buttonsInView && d.height <= 360, `${d.title} in a window 360 px high: the buttons stay in view (dialog ${d.height} px high)`);
    if (d.title !== 'DOCUMENT SETUP') check(body.over, `${d.title}: the content scrolls inside the dialog`);
    await closeByEscape();
  }
  await page.setViewportSize({ width: 1500, height: 940 });

  // ═════════ both looks ═════════
  await page.keyboard.press('Control+,');
  await ed.waitDialog('PREFERENCES');
  console.log('shot', await shot(page, 'jdvector-editor-dialogs-dark'));
  await closeByEscape();
  await setTheme(page, 'light');
  await ed.menu('File', 'file.setup');
  await ed.waitDialog('DOCUMENT SETUP');
  console.log('shot', await shot(page, 'jdvector-editor-dialogs-light'));
  await closeByEscape();
  await setTheme(page, 'dark');

  noErrors(errors);
} finally {
  await ed.close();
}
