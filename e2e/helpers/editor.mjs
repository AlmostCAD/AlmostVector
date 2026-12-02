// Helpers for the editor flows (e2e/editor-*.mjs): start the page, put a few objects in the drawing, and drive the mouse and the keys
// in DOCUMENT coordinates. Everything the flows assert about behaviour goes through real mouse and keyboard events; only the set-up
// (a few rectangles to work on) uses the command boundary window.jdvector.run. Not a flow itself: it lives in a sub-folder so
// e2e/run_all.sh (which runs e2e/*.mjs) does not run it.
import { start, check, noErrors, shot, shotBoth, setTheme } from '../lib.mjs';
import { fakeHostScript, hostHandle } from './fakehost.mjs';

export { start, check, noErrors, shot, shotBoth, setTheme };

/** A live rectangle item for object.add: x, y = its lower-left corner in inches (Y up), w, h its size. */
export const rect = (x, y, w, h, fill = '#e2574a', extra = {}) => ({
  type: 'path',
  shape: { kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 },
  style: { fill: { color: fill }, stroke: { color: '#222222', width: 1 / 72 } },
  ...extra,
});

/** A plain (not live) path item through `points` ([[x, y], ...] in inches): open, or closed with an explicit closing line. */
export const poly = (points, { closed = false, fill = null, stroke = '#222222', extra = {} } = {}) => {
  const segs = points.slice(1).map((p) => ({ k: 'L', p: [...p] }));
  if (closed) segs.push({ k: 'L', p: [...points[0]] });
  return {
    type: 'path',
    subpaths: [{ closed, start: [...points[0]], segs }],
    style: { fill: fill ? { color: fill } : null, stroke: stroke ? { color: stroke, width: 1 / 72 } : null },
    ...extra,
  };
};

/**
 * Starts the page; resolves what start() does plus the document helpers below, bound to the page.
 *   startEditor({ width, height, colorScheme, fakeHost: { files, recent, prefs } })
 * `fakeHost` puts a desktop-like bridge in the page (fakehost.mjs) and gives the editor a `host` handle.
 */
export async function startEditor(opts = {}) {
  const { fakeHost = null, initScripts = [], ...rest } = opts;
  const t = await start({ width: 1500, height: 940, ...rest, initScripts: [...initScripts, ...(fakeHost ? [fakeHostScript(fakeHost)] : [])] });
  const ed = bind(t, t.page, !!fakeHost);
  /** Another page of the same browser (same storage): the program "started again". Resolves an editor bound to it. */
  ed.another = async () => bind(t, await t.openPage(), !!fakeHost);
  return ed;
}

/** Text inside a quoted part of a selector: backslashes and quotes escaped (a file path in a menu label has both). */
const quote = (text) => String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

function bind(t, page, withHost) {
  const ed = {
    ...t,
    page,
    host: withHost ? hostHandle(page) : null,
    /** Runs a command through window.jdvector.run; fails the flow when it is refused. */
    async run(id, params) {
      const r = await page.evaluate(([i, p]) => window.jdvector.run(i, p), [id, params]);
      if (!r.ok) throw new Error(`${id} refused: ${r.error}`);
      return r;
    },
    /** Runs a command and resolves what it answers, refusal included: { ok: false, error }. */
    runRaw: (id, params) => page.evaluate(([i, p]) => window.jdvector.run(i, p), [id, params]),
    /** Adds rectangles { x, y, w, h, fill } and resolves their ids (and leaves them selected). */
    async addRects(list) {
      const r = await ed.run('object.add', { items: list.map((s) => rect(s.x, s.y, s.w, s.h, s.fill, s.extra)) });
      return r.selection.items;
    },
    /** Adds finished items (see rect / poly) and resolves their ids (and leaves them selected). */
    async addItems(items) {
      const r = await ed.run('object.add', { items });
      return r.selection.items;
    },
    /** Makes what is in the drawing now the starting point: nothing selected, nothing "unsaved". */
    async settle() {
      await page.evaluate(() => {
        window.jdvector.app.deselect();
        window.jdvector.session.markSaved();
        window.jdvector.app.extraDirty = false;
        window.jdvector.app.emit('title');
      });
    },
    select: (ids) => page.evaluate((i) => window.jdvector.app.select(i), ids),
    /** The state the flows look at: layers with their items and bounds, the selection, dirty flag, undo / redo words. */
    state: () => page.evaluate(() => {
      const a = window.jdvector.app;
      const s = window.jdvector.session;
      const walk = (items) => items.map((it) => ({
        id: it.id, type: it.type, name: it.name, hidden: !!it.hidden, locked: !!it.locked, bounds: a.selectionBounds([it.id]),
        ...(it.type === 'group'
          ? { items: walk(it.items) }
          : {
            fill: it.style.fill?.color ?? null, stroke: it.style.stroke?.color ?? null, strokeWidth: it.style.stroke?.width ?? null, opacity: it.style.opacity,
            shape: it.shape?.kind ?? null, subpaths: it.subpaths.length, closed: it.subpaths.map((sp) => !!sp.closed),
            start: it.subpaths[0]?.start ?? null, end: it.subpaths[0] ? (it.subpaths[0].segs.at(-1)?.p ?? it.subpaths[0].start) : null,
            anchors: it.subpaths.reduce((n, sp) => n + (sp.closed ? sp.segs.length : sp.segs.length + 1), 0),
          }),
      }));
      return {
        layers: s.doc.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, locked: l.locked, color: l.color, items: walk(l.items) })),
        selection: [...s.selection.items],
        dirty: a.isDirty(), // the active drawing's (jdvector.isDirty() is any drawing)
        undo: s.undoLabel(),
        redo: s.redoLabel(),
        steps: s.journal.length,
        artboard: s.doc.artboards[0],
        prefs: { ...s.prefs },
        title: document.title,
        file: { ...a.file },
        zoom: a.view.zoom,
        outline: a.outline,
        rulers: a.rulers,
        tool: a.tool?.id,
      };
    }),
    /** One item of the drawing as plain JSON (a path, or a group with its items), or null. */
    item: (id) => page.evaluate((i) => {
      const find = (items) => {
        for (const it of items) {
          if (it.id === i) return it;
          if (it.items) {
            const r = find(it.items);
            if (r) return r;
          }
        }
        return null;
      };
      for (const l of window.jdvector.session.doc.layers) {
        const r = find(l.items);
        if (r) return JSON.parse(JSON.stringify(r));
      }
      return null;
    }, id),
    /** Every path of the drawing, groups opened, in paint order, as plain JSON. */
    paths: () => page.evaluate(() => {
      const out = [];
      const walk = (items) => items.forEach((it) => (it.type === 'group' ? walk(it.items) : out.push(JSON.parse(JSON.stringify(it)))));
      window.jdvector.session.doc.layers.forEach((l) => walk(l.items));
      return out;
    }),
    /** What the active tool says about itself (its id, hint, cursor) and the anchors selected: for the flows that watch the Pen and the like. */
    tool: () => page.evaluate(() => {
      const a = window.jdvector.app;
      const sel = a.selection;
      return { id: a.tool.id, hint: a.hint, cursor: a.stage.canvas.style.cursor, anchors: JSON.parse(JSON.stringify(sel.anchors)), preview: a.preview ? { replace: a.preview.replace ? a.preview.replace.size : 0, extra: a.preview.extra ? a.preview.extra.length : 0 } : null };
    }),
    /** Bounds [minx, miny, maxx, maxy] of one item. */
    bounds: (id) => page.evaluate((i) => window.jdvector.app.selectionBounds([i]), id),
    /** Client (page) coordinates of a document point (inches). */
    point: (pt) => page.evaluate((p) => {
      const a = window.jdvector.app;
      const [sx, sy] = a.view.toScreen(p);
      const r = a.stage.canvas.getBoundingClientRect();
      return [r.left + sx, r.top + sy];
    }, pt),
    /** The document point (inches) under a client position. */
    docAt: (x, y) => page.evaluate(([cx, cy]) => {
      const a = window.jdvector.app;
      const r = a.stage.canvas.getBoundingClientRect();
      return a.view.toDoc([cx - r.left, cy - r.top]);
    }, [x, y]),
    /** Moves the mouse to a document point. */
    async moveTo(pt, opts) {
      const [x, y] = await ed.point(pt);
      await page.mouse.move(x, y, opts);
    },
    async click(pt, { shift = false, alt = false, ctrl = false } = {}) {
      const [x, y] = await ed.point(pt);
      for (const k of [shift && 'Shift', alt && 'Alt', ctrl && 'Control']) if (k) await page.keyboard.down(k);
      await page.mouse.click(x, y);
      for (const k of [shift && 'Shift', alt && 'Alt', ctrl && 'Control']) if (k) await page.keyboard.up(k);
    },
    /** Presses at `from`, moves in steps to `to`, releases; the modifier keys (shift, alt, ctrl) are held for the whole drag, pressed before the button. */
    async drag(from, to, { shift = false, alt = false, ctrl = false, steps = 8, hold = false } = {}) {
      const [x0, y0] = await ed.point(from);
      const [x1, y1] = await ed.point(to);
      await page.mouse.move(x0, y0);
      if (shift) await page.keyboard.down('Shift');
      if (alt) await page.keyboard.down('Alt');
      if (ctrl) await page.keyboard.down('Control');
      await page.mouse.down();
      for (let i = 1; i <= steps; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
      if (hold) return; // the caller finishes the gesture (Escape, a modifier change ...)
      await page.mouse.up();
      if (ctrl) await page.keyboard.up('Control');
      if (alt) await page.keyboard.up('Alt');
      if (shift) await page.keyboard.up('Shift');
    },
    /** A freehand stroke: presses at the first point, moves through the rest (document points), releases. Alt / Shift are held for the whole stroke. */
    async stroke(points, { alt = false, shift = false, releaseAlt = false } = {}) {
      const px = [];
      for (const p of points) px.push(await ed.point(p));
      await page.mouse.move(px[0][0], px[0][1]);
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.down();
      for (const [x, y] of px.slice(1)) await page.mouse.move(x, y);
      if (alt) await page.keyboard.down('Alt');
      await page.mouse.up();
      if (alt && !releaseAlt) await page.keyboard.up('Alt');
      if (shift) await page.keyboard.up('Shift');
    },
    // ───────────── menus ─────────────
    /** Opens a menu by its title; leaves it open. */
    async openMenu(menuName) {
      await page.click(`.jdv-menubtn:text-is("${quote(menuName)}")`);
      await page.waitForSelector('.jdv-menu');
      await ed.settleUi();
    },
    /** Lets the page finish what it does a moment after something opens (a menu starts listening for Escape on the next tick). */
    settleUi: () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 20)))),
    /** Choose Menu > Item with the mouse. `item` is the entry's id ("edit.undo") or its label; `sub` first when it lives in a submenu. */
    async menu(menuName, item, sub) {
      await ed.openMenu(menuName);
      if (sub) await page.hover(`.jdv-menu-item:has(.jdv-menu-label:text-is("${quote(sub)}"))`);
      const scope = sub ? '.jdv-menu.sub' : '.jdv-menu:not(.sub)';
      const byId = `${scope} [data-id="${quote(item)}"]`;
      const byLabel = `${scope} .jdv-menu-item:has(.jdv-menu-label:text-is("${quote(item)}"))`;
      await page.click((await page.locator(byId).count()) ? byId : byLabel);
    },
    /** The items of a menu as shown, with whether each is greyed out: [{ id, label, keys, disabled, checked, sub }]. Closes it again. */
    async menuItems(menuName, sub) {
      await ed.openMenu(menuName);
      if (sub) await page.hover(`.jdv-menu-item:has(.jdv-menu-label:text-is("${quote(sub)}"))`);
      const items = await page.evaluate((s) => {
        const menus = [...document.querySelectorAll('.jdv-menu')];
        const m = s ? menus.find((x) => x.classList.contains('sub')) : menus[0];
        return [...m.querySelectorAll(':scope > .jdv-menu-item')].map((i) => ({
          id: i.dataset.id || null,
          label: i.querySelector('.jdv-menu-label').textContent,
          keys: i.querySelector('.jdv-menu-keys').textContent,
          disabled: i.classList.contains('disabled'),
          checked: i.getAttribute('aria-checked') === 'true',
          icon: !!i.querySelector('.jdv-menu-ico svg') && i.getAttribute('aria-checked') === null,
          sub: i.classList.contains('has-sub'),
        }));
      }, sub || null);
      await page.keyboard.press('Escape');
      return items;
    },
    /** The titles of the menu bar, in order. */
    menuTitles: () => page.evaluate(() => [...document.querySelectorAll('.jdv-menubtn')].map((b) => b.textContent)),
    // ───────────── dialogs ─────────────
    /** The dialog on top: { title, buttons: [labels], primary, text, error, width, height, buttonsInView, focus } or null. */
    dialog: () => page.evaluate(() => {
      const shade = [...document.querySelectorAll('.jdv-shade')].at(-1);
      if (!shade) return null;
      const box = shade.querySelector('.jdv-dlg');
      const r = box.getBoundingClientRect();
      const btns = [...box.querySelectorAll('.jdv-dlg-btns .jdv-btn')];
      return {
        title: box.querySelector('.jdv-dlg-head span').textContent,
        buttons: btns.map((b) => b.textContent),
        primary: btns.find((b) => b.classList.contains('primary'))?.textContent ?? null,
        text: box.querySelector('.jdv-dlg-body').innerText,
        error: box.querySelector('.jdv-dlg-err').textContent,
        width: Math.round(r.width),
        height: Math.round(r.height),
        buttonsInView: btns.every((b) => {
          const br = b.getBoundingClientRect();
          return br.top >= 0 && br.bottom <= window.innerHeight && br.left >= 0 && br.right <= window.innerWidth;
        }),
        focus: document.activeElement?.className || document.activeElement?.tagName || '',
      };
    }),
    dialogCount: () => page.evaluate(() => document.querySelectorAll('.jdv-shade').length),
    /** Presses a button of the dialog on top. */
    pressButton: (label) => page.locator('.jdv-shade >> nth=-1').locator('.jdv-dlg-btns .jdv-btn', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).click(),
    /** Waits until a dialog (with this title, when given) is on top. */
    waitDialog: (title) => page.waitForFunction((t) => {
      const s = [...document.querySelectorAll('.jdv-shade')].at(-1);
      return !!s && (!t || s.querySelector('.jdv-dlg-head span').textContent === t);
    }, title ?? null, { timeout: 8000 }),
    waitNoDialog: () => page.waitForFunction(() => !document.querySelector('.jdv-shade'), null, { timeout: 8000 }),
    /** The text of the field with this aria-label or title in the dialog on top. */
    dialogField: (label) => page.locator('.jdv-shade').last().locator(`[aria-label="${label}"], [title="${label}"]`).first(),
    /** The field (input, select) of the row with this label text in the dialog on top: dialogs write their rows as `row(label, control)`. */
    dialogInput: (label) => page.locator('.jdv-shade').last().locator(`label.jdv-field:has(> span:text-is("${quote(label)}")) input, label.jdv-field:has(> span:text-is("${quote(label)}")) select`).first(),
    /** Reloads the page ("the program started again", same storage) and waits for the editor. */
    async reload() {
      await page.reload();
      await page.waitForFunction(() => !!window.jdvector, null, { timeout: 20000 });
    },
    // ───────────── panels, fields ─────────────
    /** The Properties row with this label ("X", "W", "Fill" ...). */
    propRow: (label) => page.locator('.jdv-props .jdv-prow', { has: page.locator('.jdv-plabel', { hasText: new RegExp(`^${label}$`) }) }),
    /** The text field of a Properties row. */
    propInput: (label) => ed.propRow(label).locator('input.jdv-input').first(),
    /** Types into a Properties field the way a person does: select it, type, Enter. */
    async setProp(label, text) {
      const f = ed.propInput(label);
      await f.click();
      await f.fill(text);
      await f.press('Enter');
    },
    propText: (label) => ed.propInput(label).inputValue(),
    toasts: () => page.evaluate(() => [...document.querySelectorAll('.jdv-toast')].map((t) => ({ text: t.textContent, kind: t.className.replace('jdv-toast', '').replace('out', '').trim() }))),
    statusText: () => page.evaluate(() => ({
      coords: document.querySelector('.jdv-st-coords').textContent,
      sel: document.querySelector('.jdv-st-sel').textContent,
      hint: document.querySelector('.jdv-st-hint').textContent,
      zoom: document.querySelector('.jdv-st-zoom').textContent,
    })),
    /** Waits for the next animation frame twice (the stage draws on rAF). */
    frames: () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))),
    /** The canvas pixel colour (RGBA) at a document point, to see what was drawn there. */
    pixel: (pt) => page.evaluate((p) => {
      const a = window.jdvector.app;
      a.stage.drawNow();
      const c = a.stage.canvas;
      const [sx, sy] = a.view.toScreen(p);
      const d = window.devicePixelRatio || 1;
      return [...c.getContext('2d').getImageData(Math.round(sx * d), Math.round(sy * d), 1, 1).data];
    }, pt),
  };
  return ed;
}

export const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
export const nearBox = (a, b, eps = 1e-6) => a.length === b.length && a.every((v, i) => near(v, b[i], eps));
export const fmtBox = (b) => `[${b.map((v) => Math.round(v * 10000) / 10000).join(', ')}]`;

// ───────────────────────────── the grouped tool strip (pass 2 integration, Q14) ─────────────────────────────

/**
 * The strip button that stands for tool `id` right now: its own button when the tool is shown (or in no group), else the button of its
 * group. Playwright locator.
 */
export const stripButton = (page, id) => page.locator(`.jdv-strip .jdv-tool[data-tool="${id}"], .jdv-strip .jdv-tool[data-tools~="${id}"]`).first();

/** Opens the flyout of the group tool `id` is in, by the corner triangle (real click). Resolves the flyout's menu locator. */
export async function openStripFlyout(page, id) {
  const caret = page.locator(`.jdv-strip .jdv-tool[data-tools~="${id}"] .jdv-tool-caret`).first();
  await caret.click();
  const menu = page.locator('.jdv-menu').last();
  await menu.waitFor({ state: 'visible' });
  return menu;
}

/**
 * Picks tool `id` in the strip with the real mouse: a click on its button when that shows it, else the group's flyout (triangle, then the
 * row). Afterwards the tool is active and its group's button shows it, so a test can read the button's title.
 */
export async function pickInStrip(page, id) {
  const own = page.locator(`.jdv-strip .jdv-tool[data-tool="${id}"]`);
  if (await own.count()) {
    await own.click();
    return;
  }
  const menu = await openStripFlyout(page, id);
  await menu.locator(`.jdv-menu-item[data-id="tool.${id}"]`).click();
}
