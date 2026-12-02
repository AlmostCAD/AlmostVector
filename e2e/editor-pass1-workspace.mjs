// Pass 1, workspace (agent E): the wheel (a mouse notch zooms at the pointer, a touchpad swipe pans and never zooms, a pinch zooms, Shift and
// Alt scroll, Ctrl zooms, the Mouse wheel preference), Space as the Hand whatever has the focus (a panel button is not pressed; a tool in
// the middle of a gesture may take Space), Zoom to Selection, double-clicking the Hand and the Zoom button, Up / Down in number fields, and
// Scale Strokes off by default (with the one-time migration of stored settings). Ids in the messages are acceptance-test ids (NAV-xx, PREF-xx).
// Real mouse and keyboard; a touchpad swipe and a pinch can only be dispatched as WheelEvents (page.dispatchEvent), the rest is real input.
import { startEditor, check, noErrors, near } from './helpers/editor.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GAP = 220; // longer than the 150 ms that keeps events in one gesture

async function main() {
  const ed = await startEditor({ width: 1500, height: 940 });
  const { page, errors } = ed;
  const view = () => page.evaluate(() => {
    const v = window.jdvector.app.view;
    return { zoom: v.zoom, ox: v.ox, oy: v.oy, w: v.w, h: v.h };
  });
  const cursor = () => page.evaluate(() => document.querySelector('.jdv-view').style.cursor);
  /** A WheelEvent the page cannot tell from a device's (a swipe and a pinch have no real-input route): at client position [x, y]. */
  const wheelEvent = (x, y, init) => page.dispatchEvent('.jdv-view', 'wheel', { clientX: x, clientY: y, bubbles: true, cancelable: true, deltaMode: 0, ...init });
  const canvasBox = () => page.locator('.jdv-view').boundingBox();
  const docAt = (x, y) => ed.docAt(x, y);
  const setWheelPref = async (value) => {
    await page.keyboard.press('Control+,');
    await ed.waitDialog('PREFERENCES');
    await ed.dialogField('Mouse wheel').selectOption(value);
    await ed.pressButton('OK');
    await ed.waitNoDialog();
    await page.mouse.move(home[0], home[1]); // the dialog's button moved the pointer
  };
  let home = [0, 0];

  try {
    const [aId, bId] = await ed.addRects([{ x: 2, y: 2, w: 4, h: 3, fill: '#e2574a' }, { x: 9, y: 6.5, w: 1, h: 1, fill: '#2f6fe2' }]);
    await ed.settle();
    const setUpSteps = (await ed.state()).steps; // looking must not add to what it took to set the drawing up
    const cb = await canvasBox();
    const cx = cb.x + cb.width / 2 + 120;
    const cy = cb.y + cb.height / 2 + 40;
    home = [cx, cy];
    await page.mouse.move(cx, cy);

    // ═════════ the Mouse wheel preference ═════════
    check((await ed.state()).prefs.wheel === 'zoom', 'PREF-06: the wheel zooms to begin with');
    await page.keyboard.press('Control+,');
    await ed.waitDialog('PREFERENCES');
    const d = await ed.dialog();
    const sel = ed.dialogField('Mouse wheel');
    const opts = await sel.evaluate((s) => [...s.options].map((o) => o.textContent));
    check(opts.join() === 'Zooms,Scrolls' && (await sel.inputValue()) === 'zoom', `PREF-06: Preferences has Mouse wheel: ${opts.join(' | ')}, on Zooms`);
    const secs = await page.locator('.jdv-shade').last().locator('.jdv-psec').allTextContents();
    check(secs.join() === 'Units and coordinates,Navigation,Moving,Grid,Saving' || secs.slice(0, 3).join() === 'Units and coordinates,Navigation,Moving', `PREF-06: the Navigation section sits after Units and coordinates, before Moving: ${secs.join(' | ')}`);
    check(/Shift\+wheel scrolls sideways, Alt\+wheel up and down/.test(d.text) && /A touchpad swipe always scrolls and a pinch zooms/.test(d.text) && !/\.$/.test(d.text.split('\n').find((l) => /touchpad/.test(l)) || ''), 'PREF-06: the sentence under it names the other gestures, with no final stop');
    const strokesOn = await page.locator('.jdv-dlg .jdv-chk input[type=checkbox]').first().isChecked();
    check(strokesOn === false && (await ed.state()).prefs.scaleStrokes === false, 'PREF-05 / D154: Scale strokes is off to begin with, in the preference and in the dialog');
    await ed.pressButton('Cancel');
    await ed.waitNoDialog();
    await page.mouse.move(cx, cy);

    // ═════════ NAV-01, NAV-02: a mouse notch zooms at the pointer ═════════
    let v0 = await view();
    const pt0 = await docAt(cx, cy);
    await page.mouse.wheel(0, -100);
    await ed.frames();
    let v1 = await view();
    const pt1 = await docAt(cx, cy);
    check(v1.zoom > v0.zoom * 1.1 && v1.zoom < v0.zoom * 1.25, `NAV-01: one notch forward zooms in by about 17 %: ${(v0.zoom * 100).toFixed(1)}% -> ${(v1.zoom * 100).toFixed(1)}%`);
    check(Math.hypot(pt1[0] - pt0[0], pt1[1] - pt0[1]) * v1.zoom * 72 < 1, 'NAV-01: the point under the pointer is still within 1 px of it');
    await sleep(GAP);
    await page.mouse.wheel(0, 100);
    await ed.frames();
    const v2 = await view();
    check(near(v2.zoom / v0.zoom, 1, 0.01), `NAV-02: one notch back returns the zoom within 1 %: ${(v2.zoom * 100).toFixed(2)}% (was ${(v0.zoom * 100).toFixed(2)}%)`);
    check((await ed.state()).steps === setUpSteps, 'looking is not an undo step');

    // bug 12 (agent H): real mouse notches in a quick run keep zooming, one step each, at once
    for (const [d, gap] of [[100, 40], [100, 70], [120, 30]]) {
      await sleep(GAP);
      v0 = await view();
      for (let i = 0; i < 3; i++) {
        await page.mouse.wheel(0, -d);
        await sleep(gap);
      }
      await ed.frames();
      v1 = await view();
      check(near(v1.zoom / v0.zoom, Math.pow(1.0016, d * 3), 0.002), `NAV-01: three notches of ${d}, ${gap} ms apart, all zoom: ${(v0.zoom * 100).toFixed(1)}% -> ${(v1.zoom * 100).toFixed(1)}%`);
    }
    await page.mouse.wheel(0, 100);
    await sleep(GAP);
    await page.mouse.wheel(0, 100);
    await sleep(GAP);
    await page.mouse.wheel(0, 100);
    await ed.frames();
    await sleep(GAP);

    // ═════════ NAV-06: a touchpad swipe pans, never zooms (both preferences) ═════════
    for (const pref of ['zoom', 'scroll']) {
      if (pref === 'scroll') await setWheelPref('scroll');
      await sleep(GAP);
      v0 = await view();
      for (let i = 0; i < 5; i++) await wheelEvent(cx, cy, { deltaX: 12.5, deltaY: 7.25 });
      await ed.frames();
      v1 = await view();
      check(v1.zoom === v0.zoom && near(v1.ox - v0.ox, -62.5, 1e-6) && near(v1.oy - v0.oy, -36.25, 1e-6), `NAV-06 (wheel ${pref}): five swipe events pan by the sum of the deltas (${(v1.ox - v0.ox).toFixed(2)}, ${(v1.oy - v0.oy).toFixed(2)}) and the zoom stays ${(v1.zoom * 100).toFixed(1)}%`);
      await sleep(GAP);
      v0 = await view();
      for (const dy of [3, 9, 30, 62, 118, 140, 96, 41, 14, 4]) await wheelEvent(cx, cy, { deltaX: 0, deltaY: -dy });
      await ed.frames();
      v1 = await view();
      check(v1.zoom === v0.zoom && v1.oy - v0.oy > 500, `NAV-06 (wheel ${pref}): a vertical swipe whose peak is over a notch still only pans (${(v1.oy - v0.oy).toFixed(0)} px)`);
      // bug 12 (agent H): a fast flick whose FIRST event is big (96, then shrinking) is a pan: the notch zoom of the first event is taken back
      await sleep(GAP);
      v0 = await view();
      const flick = [96, 70, 52, 38, 27, 19, 13, 9, 6, 4, 2];
      for (const dy of flick) {
        await wheelEvent(cx, cy, { deltaX: 0, deltaY: dy });
        await sleep(16);
      }
      await sleep(250);
      v1 = await view();
      const sum = flick.reduce((a, b) => a + b, 0);
      check(v1.zoom === v0.zoom && near(v1.ox, v0.ox, 1e-6) && near(v1.oy - v0.oy, -sum, 1e-6), `NAV-06d (wheel ${pref}): a flick that starts at 96 and shrinks pans by all of it (${(v1.oy - v0.oy).toFixed(0)} px of ${-sum}) and the zoom stays ${(v1.zoom * 100).toFixed(1)}%`);
    }
    await setWheelPref('zoom');

    // ═════════ NAV-07: a pinch zooms at the pointer ═════════
    await sleep(GAP);
    v0 = await view();
    const pp0 = await docAt(cx, cy);
    for (let i = 0; i < 10; i++) await wheelEvent(cx, cy, { deltaY: -4, ctrlKey: true });
    await ed.frames();
    v1 = await view();
    const pp1 = await docAt(cx, cy);
    check(v1.zoom >= v0.zoom * 1.25, `NAV-07: ten pinch events of -4 grow the zoom by ${((v1.zoom / v0.zoom - 1) * 100).toFixed(0)} % (at least 25 %)`);
    check(Math.hypot(pp1[0] - pp0[0], pp1[1] - pp0[1]) * v1.zoom * 72 <= 1, 'NAV-07: the point under the pointer has not moved more than 1 px');
    for (let i = 0; i < 10; i++) await wheelEvent(cx, cy, { deltaY: 4, ctrlKey: true });
    await ed.frames();
    check(near((await view()).zoom / v0.zoom, 1, 1e-9), 'NAV-07: pinching back in by the same amount returns the zoom');
    await page.keyboard.press('Control+0');

    // ═════════ NAV-03, NAV-04, NAV-05: Shift, Alt, Ctrl with a real wheel ═════════
    for (const pref of ['zoom', 'scroll']) {
      if (pref === 'scroll') await setWheelPref('scroll');
      await page.mouse.move(cx, cy);
      await sleep(GAP);
      v0 = await view();
      await page.keyboard.down('Shift');
      await page.mouse.wheel(0, 100);
      await page.keyboard.up('Shift');
      await ed.frames();
      v1 = await view();
      check(v1.zoom === v0.zoom && v1.oy === v0.oy && near(v1.ox - v0.ox, -100, 1e-6), `NAV-03 (wheel ${pref}): Shift+wheel pans sideways (ox ${(v1.ox - v0.ox).toFixed(1)}), not up and down, not zoom`);
      await sleep(GAP);
      await page.keyboard.down('Alt');
      await page.mouse.wheel(0, -100);
      await ed.frames();
      v0 = v1;
      v1 = await view();
      check(v1.zoom === v0.zoom && v1.ox === v0.ox && near(v1.oy - v0.oy, 100, 1e-6), `NAV-04 (wheel ${pref}): Alt+wheel pans up and down (oy ${(v1.oy - v0.oy).toFixed(1)}), not sideways, not zoom`);
      await page.keyboard.up('Alt');
      await sleep(GAP);
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, -100);
      await page.keyboard.up('Control');
      await ed.frames();
      v0 = v1;
      v1 = await view();
      check(v1.zoom > v0.zoom * 1.1, `NAV-05 (wheel ${pref}): Ctrl+wheel zooms (${(v0.zoom * 100).toFixed(1)}% -> ${(v1.zoom * 100).toFixed(1)}%)`);
      await page.keyboard.press('Control+0');
    }

    // ═════════ PREF-06: wheel set to Scrolls ═════════
    await sleep(GAP);
    v0 = await view();
    await page.mouse.wheel(0, 100);
    await ed.frames();
    v1 = await view();
    check((await ed.state()).prefs.wheel === 'scroll' && v1.zoom === v0.zoom && near(v1.oy - v0.oy, -100, 1e-6), `PREF-06: with Scrolls a notch pans up and down (oy ${(v1.oy - v0.oy).toFixed(1)}) and does not zoom, so NAV-01 no longer holds`);
    await page.keyboard.press('Control+0');
    await setWheelPref('zoom');
    check((await ed.state()).prefs.wheel === 'zoom', 'PREF-06: back to Zooms');
    await sleep(GAP);
    v0 = await view();
    await page.mouse.wheel(0, -100);
    await ed.frames();
    check((await view()).zoom > v0.zoom, 'PREF-06: and the notch zooms again');

    // ═════════ NAV-16: the ends ═════════
    await page.mouse.move(cx, cy);
    for (let i = 0; i < 40; i++) await page.mouse.wheel(0, -1500);
    await ed.frames();
    v0 = await view();
    const endPt = await docAt(cx, cy);
    for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -100);
    await ed.frames();
    v1 = await view();
    const endPt2 = await docAt(cx, cy);
    check(v0.zoom === 64 && v1.zoom === 64 && endPt[0] === endPt2[0] && endPt[1] === endPt2[1], 'NAV-16: at 6400 % ten more notches change nothing and nothing drifts');
    for (let i = 0; i < 60; i++) await page.mouse.wheel(0, 1500);
    await ed.frames();
    check((await view()).zoom === 0.03, 'NAV-16: and the same at 3 %');
    await page.keyboard.press('Control+0');

    // ═════════ Alt+wheel does not leave Alt for the menu bar ═════════
    await page.evaluate(() => {
      window.__altUp = [];
      addEventListener('keyup', (e) => { if (e.key === 'Alt') window.__altUp.push(e.defaultPrevented); });
    });
    await page.keyboard.down('Alt');
    await page.mouse.wheel(0, 100);
    await page.keyboard.up('Alt');
    await page.keyboard.down('Alt');
    await page.keyboard.up('Alt');
    const altUp = await page.evaluate(() => window.__altUp);
    check(altUp.length === 2 && altUp[0] === true && altUp[1] === false, `Alt released after an Alt+wheel is cancelled (so the menu bar does not take it); a plain Alt tap is left alone: ${altUp}`);

    // ═════════ NAV-09: Space pans even when a panel button has the keyboard ═════════
    await page.keyboard.press('Control+0');
    const eyeBtn = () => page.locator('.jdv-layers .jdv-lrow.layer button[title="Hide Layer"]').first();
    const layerVisible = () => page.evaluate(() => window.jdvector.session.doc.layers[0].visible);
    // the reference point button keeps the focus after a click; so does a Layers button when the keyboard put it there (Tab)
    await ed.select([aId]);
    await ed.frames();
    await page.locator('.jdv-refpt').first().click();
    check((await page.evaluate(() => document.activeElement?.className || '')).includes('jdv-refpt'), 'set-up: the reference point button has the keyboard after the click');
    for (const [name, focusIt] of [
      ['a reference point button', async () => {}],
      ['the Layers eye', async () => { await eyeBtn().focus(); }],
    ]) {
      await focusIt();
      const focusedTag = await page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className}`);
      const vis0 = await layerVisible();
      const refBefore = await page.evaluate(() => window.jdvector.app.refPoint);
      const stepsBefore = (await ed.state()).steps;
      v0 = await view();
      await page.keyboard.down('Space');
      check((await cursor()) === 'grab', `NAV-09: Space with ${name} focused (${focusedTag}): the pointer is a hand`);
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      for (let i = 1; i <= 6; i++) await page.mouse.move(cx + i * 20, cy + i * 10);
      await page.mouse.up();
      await page.keyboard.up('Space');
      v1 = await view();
      check(near(v1.ox - v0.ox, 120, 0.5) && near(v1.oy - v0.oy, 60, 0.5), `NAV-09: with ${name} focused, Space + drag pans the view (${(v1.ox - v0.ox).toFixed(1)}, ${(v1.oy - v0.oy).toFixed(1)})`);
      check((await layerVisible()) === vis0 && (await ed.state()).steps === stepsBefore && (await page.evaluate(() => window.jdvector.app.refPoint)) === refBefore, `NAV-09: ${name} was not pressed by the Space (nothing toggled, no undo step)`);
      check((await cursor()) !== 'grab', 'NAV-08: after Space comes up the cursor is the tool\'s');
      await page.keyboard.press('Control+0');
    }

    // ═════════ NAV-09: a text field keeps Space ═════════
    await ed.select([aId]);
    await ed.frames();
    const wField = ed.propInput('W');
    await wField.click();
    v0 = await view();
    await page.keyboard.type(' ');
    check((await wField.inputValue()) === ' ' && (await cursor()) !== 'grab' && !(await page.evaluate(() => window.jdvector.app.spaceDown)), 'NAV-09: Space in a Properties number field types a space and does not start a pan');
    await page.keyboard.press('Escape');

    // ═════════ D155 / PEN-15 / C4: a tool in the middle of a gesture may take Space ═════════
    await page.evaluate(() => {
      const t = window.jdvector.app.tool;
      window.__space = [];
      t.onSpace = (down, e) => { window.__space.push(down); return true; };
    });
    await page.mouse.move(cx, cy);
    v0 = await view();
    await page.keyboard.down('Space');
    const during = { cursor: await cursor(), spaceDown: await page.evaluate(() => window.jdvector.app.spaceDown) };
    await page.mouse.down();
    for (let i = 1; i <= 4; i++) await page.mouse.move(cx + i * 15, cy + i * 15);
    await page.mouse.up();
    await page.keyboard.up('Space');
    v1 = await view();
    const calls = await page.evaluate(() => window.__space);
    check(calls.join() === 'true,false', `D155: the tool's onSpace(true) then onSpace(false) were called: ${calls}`);
    check(during.cursor !== 'grab' && !during.spaceDown && v1.ox === v0.ox && v1.oy === v0.oy, 'D155: when onSpace returns true the view does not pan and the pointer is not a hand');
    await page.evaluate(() => { delete window.jdvector.app.tool.onSpace; });
    await page.keyboard.press('Escape');

    // ═════════ NAV-13: Zoom to Selection ═════════
    await page.keyboard.press('Control+0');
    const items = await ed.menuItems('View');
    const zs = items.find((i) => i.id === 'view.zoomSelection');
    check(zs && zs.label === 'Zoom to Selection' && zs.keys === 'Ctrl+Alt+1' && !zs.disabled, `NAV-13: View > Zoom to Selection is in the menu with its key: ${zs && zs.keys}`);
    await ed.select([aId, bId]);
    await ed.menu('View', 'Zoom to Selection');
    await ed.frames();
    v1 = await view();
    const bb = await page.evaluate(() => window.jdvector.app.selectionBounds());
    const tl = await ed.point([bb[0], bb[3]]);
    const br = await ed.point([bb[2], bb[1]]);
    const cbb = await canvasBox();
    const spaceL = tl[0] - cbb.x;
    const spaceR = cbb.x + cbb.width - br[0];
    const spaceT = tl[1] - cbb.y;
    const spaceB = cbb.y + cbb.height - br[1];
    check(Math.min(spaceL, spaceR, spaceT, spaceB) > 40 && Math.min(spaceL, spaceR, spaceT, spaceB) < 56 && near(spaceL, spaceR, 1) && near(spaceT, spaceB, 1), `NAV-13: the two far apart objects fill the window with the 48 px margin on the tight side (${spaceL.toFixed(0)}, ${spaceR.toFixed(0)}, ${spaceT.toFixed(0)}, ${spaceB.toFixed(0)})`);
    check((await ed.state()).steps === setUpSteps, 'NAV-13: zooming is not an undo step');
    await page.keyboard.press('Control+0');
    const fitV = await view();
    await ed.select([bId]);
    await page.keyboard.press('Control+Alt+1');
    await ed.frames();
    const oneV = await view();
    check(oneV.zoom > fitV.zoom * 3 && oneV.zoom <= 64, `NAV-13: Ctrl+Alt+1 zooms to the one small square (${(oneV.zoom * 100).toFixed(0)}%)`);
    await page.evaluate(() => window.jdvector.app.deselect());
    await page.keyboard.press('Control+Alt+1');
    await ed.frames();
    v1 = await view();
    check(near(v1.zoom, fitV.zoom, 1e-9) && near(v1.ox, fitV.ox, 1e-6) && near(v1.oy, fitV.oy, 1e-6), 'NAV-13: with nothing selected it does Fit Artboard');

    // ═════════ NAV-14: double-click the Hand and the Zoom button ═════════
    await page.mouse.wheel(0, -300);
    await ed.frames();
    check((await view()).zoom !== fitV.zoom, 'set-up: the view is not the fitted one');
    await page.locator('.jdv-tool[data-tool="hand"]').dblclick();
    await ed.frames();
    v1 = await view();
    check(near(v1.zoom, fitV.zoom, 1e-9) && near(v1.ox, fitV.ox, 1e-6) && (await ed.state()).tool === 'hand', 'NAV-14: double-clicking the Hand button fits the artboard (and picks the Hand)');
    await page.locator('.jdv-tool[data-tool="zoom"]').dblclick();
    await ed.frames();
    check((await view()).zoom === 1 && (await ed.state()).tool === 'zoom', 'NAV-14: double-clicking the Zoom button sets 100 %');
    await page.keyboard.press('v');
    check((await ed.state()).steps === setUpSteps, 'NAV-14: no undo step from any of it');

    // ═════════ PROP-06: Up / Down in number fields ═════════
    await page.keyboard.press('Control+0');
    await ed.select([aId]);
    await ed.frames();
    const widthOf = async () => { const b = await ed.bounds(aId); return b[2] - b[0]; };
    const nudge = (await ed.state()).prefs.nudge;
    let steps0 = (await ed.state()).steps;
    const w0 = await widthOf();
    await ed.propInput('W').click();
    await page.keyboard.press('ArrowUp');
    check(near(await widthOf(), w0 + nudge, 1e-9) && (await ed.state()).steps === steps0 + 1, `PROP-06: Up in the W field grows the width by the nudge distance (${w0} -> ${await widthOf()}), one undo step`);
    check((await ed.state()).undo === 'Scale' || /Scale|Transform|Resize/i.test((await ed.state()).undo), `PROP-06: the step is named for what happened: "${(await ed.state()).undo}"`);
    await ed.propInput('W').focus();
    await page.keyboard.press('Shift+ArrowUp');
    check(near(await widthOf(), w0 + 11 * nudge, 1e-9) && (await ed.state()).steps === steps0 + 2, 'PROP-06: Shift+Up steps ten times as far, another single undo step');
    await ed.propInput('W').focus();
    await page.keyboard.press('ArrowDown');
    await ed.propInput('W').focus();
    await page.keyboard.press('Shift+ArrowDown');
    check(near(await widthOf(), w0, 1e-9) && (await ed.state()).steps === steps0 + 4, 'PROP-06: Down and Shift+Down take it back to the start, one undo step each');
    const xText0 = await ed.propText('X');
    const b0 = await ed.bounds(aId);
    await ed.propInput('X').focus();
    await page.keyboard.press('ArrowUp');
    const b1 = await ed.bounds(aId);
    check(near(b1[0] - b0[0], nudge, 1e-9) && near(b1[1], b0[1], 1e-9) && (await ed.propText('X')) !== xText0, `PROP-06: Up in the X field moves the selection right by the nudge distance ("${xText0}" -> "${await ed.propText('X')}")`);
    await ed.propInput('W').focus();
    await page.keyboard.type('abc');
    steps0 = (await ed.state()).steps;
    await page.keyboard.press('ArrowUp');
    check((await ed.state()).steps === steps0 && (await ed.propInput('W').inputValue()) === 'abc', 'PROP-06: a text that is no number does not step');
    await page.keyboard.press('Escape');
    // a count field steps by 1 and stops at its ends
    const [polyId] = await ed.addItems([{ type: 'path', shape: { kind: 'polygon', cx: 7.5, cy: 2.5, r: 1, n: 5, rot: 0 }, style: { fill: { color: '#44aa66' }, stroke: { color: '#222222', width: 1 / 72 } } }]);
    await ed.select([polyId]);
    await ed.frames();
    await ed.propInput('Sides').focus();
    await page.keyboard.press('ArrowUp');
    check((await ed.item(polyId)).shape.n === 6, 'PROP-06: Up in the Sides field makes it 6');
    await ed.propInput('Sides').focus();
    await page.keyboard.press('Shift+ArrowDown');
    check((await ed.item(polyId)).shape.n === 3, 'PROP-06: Shift+Down stops at the lowest allowed (3), no error message');
    check((await ed.toasts()).filter((t) => t.kind.includes('error')).length === 0, 'PROP-06: and shows no error');

    noErrors(errors);
  } finally {
    await ed.close();
  }
}

async function migration() {
  // ═════════ D154: stored settings from 0.1.x ═════════
  const old = { jdvector: { prefs: { units: 'mm', scaleStrokes: true, nudge: 0.25 }, ui: { rulers: true, panels: {} }, lastDir: 'C:\\Jobs' }, hub: { keep: 'me' } };
  const ed = await startEditor({ width: 1300, height: 800, fakeHost: { prefs: old } });
  const { page, errors } = ed;
  try {
    await sleep(500);
    let st = await ed.state();
    check(st.prefs.scaleStrokes === false && st.prefs.units === 'mm' && st.prefs.nudge === 0.25, `D154: old stored settings with Scale strokes on start with it off, the rest kept (${st.prefs.scaleStrokes}, ${st.prefs.units}, ${st.prefs.nudge})`);
    let disk = await ed.host.prefs();
    check(disk.jdvector.prefsVersion === 2 && disk.jdvector.prefs.scaleStrokes === false && disk.hub.keep === 'me' && disk.jdvector.lastDir === 'C:\\Jobs', 'D154: and they are written again at once with version 2 (the neighbours\' settings and the folder untouched)');
    // the person turns it on in Preferences: that stays after a restart
    await page.keyboard.press('Control+,');
    await ed.waitDialog('PREFERENCES');
    await page.locator('.jdv-dlg .jdv-chk input[type=checkbox]').first().check();
    await ed.pressButton('OK');
    await ed.waitNoDialog();
    await sleep(300);
    await ed.reload();
    await sleep(300);
    st = await ed.state();
    check(st.prefs.scaleStrokes === true, 'D154: a choice made after the migration stands after a restart');
    disk = await ed.host.prefs();
    check(disk.jdvector.prefsVersion === 2 && disk.jdvector.prefs.scaleStrokes === true, 'D154: version 2 with Scale strokes on is left alone');
    // the Mouse wheel preference is kept like the others
    await page.keyboard.press('Control+,');
    await ed.waitDialog('PREFERENCES');
    await ed.dialogField('Mouse wheel').selectOption('scroll');
    await ed.pressButton('OK');
    await ed.waitNoDialog();
    await sleep(300);
    await ed.reload();
    await sleep(300);
    check((await ed.state()).prefs.wheel === 'scroll', 'PREF-06 / PREF-08: the Mouse wheel choice is kept after the program is started again');
    noErrors(errors);
  } finally {
    await ed.close();
  }
}

await main();
await migration();
