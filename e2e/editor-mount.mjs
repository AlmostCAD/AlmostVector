// Mounting and unmounting the workspace: what the JDcad hub (and the standalone page) rely on. destroy() leaves nothing behind (no
// listener on the page or the window, no observer, no timer, no animation frame), keys and the mouse do nothing afterwards, a second
// workspace mounted into another element starts from scratch and answers its own keys, and `embedded` / `onTitle` do what the
// documentation says: the title goes to onTitle and never to the window, and the workspace fills whatever root it is given.
import { createRequire } from 'node:module';
import path from 'node:path';
import { startEditor, check, noErrors } from './helpers/editor.mjs';
import { ROOT } from './lib.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

/** The init script: remembers what the page registers on document / window / the theme query, every observer and every timer. */
function watchPage() {
  const W = { listeners: [], observers: new Set(), intervals: new Set(), longTimers: new Set(), frames: 0 };
  window.__watch = W;
  const isPageTarget = (t) => t === document || t === window || t === document.documentElement || t === document.body || (typeof MediaQueryList !== 'undefined' && t instanceof MediaQueryList);
  const tag = (t) => (t === document ? 'document' : t === window ? 'window' : t === document.documentElement ? 'html' : t === document.body ? 'body' : 'mediaquery');
  const capture = (o) => (typeof o === 'boolean' ? o : !!o?.capture);
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    if (isPageTarget(this) && fn) W.listeners.push({ target: this, tag: tag(this), type, fn, capture: capture(opts) });
    return add.call(this, type, fn, opts);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, opts) {
    const i = W.listeners.findIndex((l) => l.target === this && l.type === type && l.fn === fn && l.capture === capture(opts));
    if (i >= 0) W.listeners.splice(i, 1);
    return remove.call(this, type, fn, opts);
  };
  for (const name of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver']) {
    const Native = window[name];
    if (!Native) continue;
    window[name] = class extends Native {
      constructor(...args) {
        super(...args);
        this.__name = name;
        W.observers.add(this);
      }

      observe(target, options) {
        if (name === 'MutationObserver' && options?.attributeFilter?.includes('data-theme')) this.__name = 'MutationObserver(data-theme)';
        return super.observe(target, options);
      }

      disconnect() {
        W.observers.delete(this);
        return super.disconnect();
      }
    };
  }
  const setInterval0 = window.setInterval;
  const clearInterval0 = window.clearInterval;
  window.setInterval = (...a) => { const id = setInterval0(...a); W.intervals.add(id); return id; };
  window.clearInterval = (id) => { W.intervals.delete(id); return clearInterval0(id); };
  const setTimeout0 = window.setTimeout;
  const clearTimeout0 = window.clearTimeout;
  window.setTimeout = (fn, ms, ...rest) => {
    if (!(ms >= 1000)) return setTimeout0(fn, ms, ...rest);
    let id;
    id = setTimeout0((...a) => { W.longTimers.delete(id); return typeof fn === 'function' ? fn(...a) : undefined; }, ms, ...rest);
    W.longTimers.add(id);
    return id;
  };
  window.clearTimeout = (id) => { W.longTimers.delete(id); return clearTimeout0(id); };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => { W.frames++; return raf(cb); };
  /** What is registered now, as plain text. */
  const OWN = /^(document:key(down|up)|window:(blur|pagehide)|mediaquery:change)$/; // what the workspace registers (the test driver registers mouse listeners of its own)
  W.survivors = () => W.listeners.map((l) => `${l.tag}:${l.type}`).filter((k) => OWN.test(k)).sort();
  W.observing = () => [...W.observers].map((o) => o.__name).sort();
}

const ed = await startEditor({ fakeHost: { files: {} }, initScripts: [{ script: watchPage }] });
const { page, errors, host } = ed;

const survivors = () => page.evaluate(() => window.__watch.survivors());
const observing = () => page.evaluate(() => window.__watch.observing());
const timers = () => page.evaluate(() => ({ intervals: window.__watch.intervals.size, long: window.__watch.longTimers.size }));
const frames = () => page.evaluate(() => window.__watch.frames);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const diff = (now, before) => {
  const left = [...now];
  for (const x of before) {
    const i = left.indexOf(x);
    if (i >= 0) left.splice(i, 1);
  }
  return left;
};

try {
  // ═════════ the standalone window comes down cleanly ═════════
  check((await page.evaluate(() => document.querySelectorAll('.jdv-root').length)) === 1, 'one workspace is mounted');
  const during = await survivors();
  check(same(during, ['document:keydown', 'document:keydown', 'document:keyup', 'mediaquery:change', 'mediaquery:change', 'mediaquery:change', 'window:blur', 'window:pagehide']), `while it runs it listens on the page (${during.join(', ')}; two keydown (the keys, and the guides' Delete / Esc, pass 2); one colour scheme query is the page's own, the workspace has a colour scheme query and a screen scale query)`);
  const obsDuring = await observing();
  check(obsDuring.includes('ResizeObserver') && obsDuring.includes('MutationObserver(data-theme)'), 'and it watches the size of its window and the colour scheme');
  await ed.addRects([{ x: 1, y: 1, w: 2, h: 2 }]);
  await page.evaluate(() => window.jdvector.destroy());
  await page.waitForTimeout(100);
  check((await page.evaluate(() => document.querySelectorAll('.jdv-root').length)) === 0 && (await page.evaluate(() => document.getElementById('app').children.length)) === 0, 'destroy() takes the whole workspace out of the page');
  const after = await survivors();
  check(same(after, ['mediaquery:change']), `it took its listeners off the page and the window (what is left: ${after.join(', ')}: the page's own colour scheme query)`);
  const obsLeft = await observing();
  check(!obsLeft.includes('ResizeObserver') && !obsLeft.includes('MutationObserver(data-theme)'), 'and stopped its size observer and its colour scheme observer');
  const t = await timers();
  check(t.intervals === 0 && t.long === 0, 'no timer is left running');
  const f1 = await frames();
  await page.waitForTimeout(400);
  check((await frames()) === f1, 'no animation frame is asked for any more');
  await page.evaluate(() => window.jdvector.destroy());
  check(true, 'destroy() a second time is harmless');
  // nothing answers any more
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('v');
  await page.keyboard.press('Space');
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, -120);
  await page.mouse.click(400, 400, { button: 'middle' });
  await page.waitForTimeout(100);
  check(errors.length === 0, 'keys, the wheel and the mouse after destroy() do nothing, and do not fail');
  check((await page.evaluate(() => window.jdvector.session.doc.layers[0].items.length)) === 1 && (await page.evaluate(() => window.jdvector.app.selection.items.length)) === 1, 'the drawing it held is not touched by them');

  // ═════════ a workspace in an element of its own (the hub's way) ═════════
  const bundle = await esbuild.build({ entryPoints: [path.join(ROOT, 'src/index.js')], bundle: true, format: 'iife', globalName: 'JDVEmbed', write: false, logLevel: 'silent' });
  await page.evaluate(bundle.outputFiles[0].text); // evaluate, not a script tag: the page's Content-Security-Policy refuses inline scripts
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.id = 'embed';
    el.style.cssText = 'position:fixed;left:20px;top:20px;width:1000px;height:640px;z-index:5;overflow:hidden';
    document.body.appendChild(el);
    window.__titles = [];
  });
  const baseline = await survivors();
  const baseObservers = await observing();
  await host.clearLog();
  const mount = () => page.evaluate(async () => {
    window.__emb = await JDVEmbed.createVectorWorkspace({ root: document.getElementById('embed'), host: window.jdvectorHost, embedded: true, onTitle: (t) => window.__titles.push(t) });
    return window.__emb.app.tool?.id ?? null;
  });
  let tool = await mount();
  await page.waitForSelector('#embed .jdv-root');
  const box = await page.evaluate(() => {
    const r = document.querySelector('#embed .jdv-root').getBoundingClientRect();
    const c = document.querySelector('#embed canvas.jdv-view').getBoundingClientRect();
    return { root: [r.x, r.y, r.width, r.height], canvas: [c.width, c.height] };
  });
  check(same(box.root, [20, 20, 1000, 640]), 'it fills the element it is given (1000 x 640 at 20, 20), not the window');
  check(box.canvas[0] === 1000 - 44 - 260 - 18 && box.canvas[1] === 640 - 32 - 30 - 24 - 18, `and the drawing is what is left of it after the strip, the panels, the bars (menu, drawing tabs, status) and the rulers (${box.canvas.join(' x ')})`);
  check(tool === 'select', 'it starts with the Selection tool');
  await page.evaluate(() => { document.getElementById('embed').style.width = '800px'; });
  await page.waitForFunction(() => Math.round(document.querySelector('#embed canvas.jdv-view').getBoundingClientRect().width) === 800 - 44 - 260 - 18);
  check(true, 'when the element is made narrower the drawing area follows');
  check(same(await page.evaluate(() => window.__titles), ['Untitled - AlmostVector']), 'onTitle is told the title at once');
  await page.evaluate(() => window.__emb.run('object.add', { items: [{ type: 'path', shape: { kind: 'rect', cx: 2, cy: 2, w: 1, h: 1, r: 0, rot: 0 }, style: { fill: { color: '#e2574a' }, stroke: null } }] }));
  await page.waitForFunction(() => window.__titles.length === 2);
  check(same(await page.evaluate(() => window.__titles), ['Untitled - AlmostVector', '• Untitled - AlmostVector']), 'and again when there is something unsaved: "• Untitled - AlmostVector"');
  const calls = (await host.log()).filter((c) => c.call === 'setTitle' || c.call === 'setDirty');
  check(calls.length === 0, 'embedded: the window\'s own title and unsaved mark are left alone (the hub owns them)');
  await page.keyboard.press('Control+a');
  check((await page.evaluate(() => window.__emb.app.selection.items.length)) === 1, 'it answers the keyboard (Ctrl+A selected its rectangle)');
  await page.evaluate(() => window.__emb.app.setTool('hand'));
  await page.evaluate(() => window.__emb.destroy());
  await page.waitForTimeout(100);
  check((await page.evaluate(() => document.getElementById('embed').children.length)) === 0, 'destroy() leaves its element empty');
  const left = diff(await survivors(), baseline);
  check(left.length === 0, `and nothing it registered is left on the page (${left.join(', ') || 'nothing'})`);
  check(same(await observing(), baseObservers), 'its observers are stopped');
  const t2 = await timers();
  check(t2.intervals === 0 && t2.long === 0, 'and no timer');
  const f2 = await frames();
  await page.waitForTimeout(400);
  check((await frames()) === f2, 'and no frame is asked for');

  // ═════════ the next one starts from scratch ═════════
  tool = await mount();
  await page.waitForSelector('#embed .jdv-root');
  check(tool === 'select' && (await page.evaluate(() => window.__emb.session.doc.layers[0].items.length)) === 0, 'a workspace mounted afterwards starts with Selection and an empty drawing (nothing carries over)');
  check(same(await page.evaluate(() => window.__titles.slice(-1)), ['Untitled - AlmostVector']), 'and its title is the plain one again');
  await page.evaluate(() => window.__emb.run('object.add', { items: [{ type: 'path', shape: { kind: 'rect', cx: 2, cy: 2, w: 1, h: 1, r: 0, rot: 0 }, style: { fill: { color: '#e2574a' }, stroke: null } }] }));
  await page.keyboard.press('Control+a');
  await page.keyboard.press('h');
  check((await page.evaluate(() => [window.__emb.app.selection.items.length, window.__emb.app.tool.id])).join() === '1,hand', 'it answers its own keys (Ctrl+A, H) once, not twice');
  await page.keyboard.press('Control+z');
  check((await page.evaluate(() => window.__emb.session.doc.layers[0].items.length)) === 0, 'Ctrl+Z undoes one step, not two (the first workspace is not listening)');
  await page.evaluate(() => window.__emb.destroy());
  check(diff(await survivors(), baseline).length === 0, 'and it too leaves nothing behind');

  noErrors(errors);
} finally {
  await ed.close();
}
