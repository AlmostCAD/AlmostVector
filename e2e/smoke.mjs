// Smoke: the page boots in headless Chromium, mounts .jdv-root full-window, exposes window.jdvector, follows the colour
// scheme (dark and light screenshots to scratch/), the browser fallback host works, no console errors.
import { start, check, noErrors, setTheme, shot, loadHostInPage } from './lib.mjs';

const W = 1600;
const H = 950;
const t = await start({ width: W, height: H, permissions: ['clipboard-read', 'clipboard-write'] });
const { page, errors } = t;
try {
  // ---- the page and the frame ----
  check((await page.title()) === 'Untitled - AlmostVector', 'page title is "<drawing> - AlmostVector": Untitled - AlmostVector for a new drawing');
  const frame = await page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    return {
      roots: document.querySelectorAll('.jdv-root').length,
      booting: document.getElementById('app').classList.contains('booting'),
      bootLogo: !!document.getElementById('boot'),
      root: box('.jdv-root'), top: box('.jdv-top'), tabs: box('.jdv-doctabs'), strip: box('.jdv-strip'), canvas: box('.jdv-canvas'), right: box('.jdv-right'), status: box('.jdv-status'),
      font: (({ fontFamily, fontSize, fontWeight }) => ({ fontFamily, fontSize, fontWeight }))(getComputedStyle(document.querySelector('.jdv-root'))),
      scroll: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
    };
  });
  console.log(JSON.stringify(frame));
  check(frame.roots === 1, 'one .jdv-root mounted');
  check(!frame.booting && !frame.bootLogo, 'the boot screen is gone');
  check(JSON.stringify(frame.root) === JSON.stringify({ x: 0, y: 0, w: W, h: H }), '.jdv-root fills the window');
  check(frame.top.h === 32 && frame.top.w === W && frame.top.y === 0, 'top bar: 32 px row across the window');
  check(frame.tabs.h === 30 && frame.tabs.w === W && frame.tabs.y === 32, 'drawing tabs: 30 px row under the top bar');
  check(frame.strip.w === 44 && frame.strip.x === 0 && frame.strip.y === 62 && frame.strip.h === H - 62 - 24, 'tool strip: 44 px column');
  check(frame.right.w === 260 && frame.right.x === W - 260 && frame.right.y === 62 && frame.right.h === H - 62 - 24, 'right panel column: 260 px');
  check(frame.status.h === 24 && frame.status.w === W && frame.status.y === H - 24, 'status bar: 24 px row across the window');
  check(frame.canvas.x === 44 && frame.canvas.y === 62 && frame.canvas.w === W - 44 - 260 && frame.canvas.h === H - 62 - 24, 'canvas area takes the rest');
  check(frame.font.fontFamily.startsWith('"Segoe UI", system-ui') && frame.font.fontSize === '12px' && frame.font.fontWeight === '400', `family font (${frame.font.fontWeight} ${frame.font.fontSize} ${frame.font.fontFamily})`);
  check(frame.scroll[0] <= W && frame.scroll[1] <= H, 'the page itself never scrolls');

  // ---- window.jdvector (what the tests, the hub and the UI use) ----
  const api = await page.evaluate(() => ({
    methods: ['openPath', 'openBytes', 'isDirty', 'dirtyName', 'dirtyNames', 'save', 'saveAll', 'run', 'destroy'].map((m) => typeof window.jdvector[m]),
    workspace: typeof window.jdvector.workspace,
    dirty: window.jdvector.isDirty(),
  }));
  check(api.methods.every((m) => m === 'function') && api.workspace === 'object', 'window.jdvector has workspace, openPath, openBytes, isDirty, dirtyName, dirtyNames, save, saveAll, run, destroy');
  check(api.dirty === false, 'a fresh page is not dirty');

  // ---- colour scheme: follows prefers-color-scheme, both screenshots ----
  const bg = () => page.evaluate(() => getComputedStyle(document.querySelector('.jdv-root')).backgroundColor);
  check((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'dark scheme -> data-theme dark');
  check((await bg()) === 'rgb(6, 8, 13)', 'dark background is the theme --app-bg (#06080d)');
  console.log('shot', await shot(page, 'jdvector-smoke-dark'));
  await setTheme(page, 'light');
  check((await bg()) === 'rgb(223, 227, 232)', 'light background is the theme --app-bg (#dfe3e8)');
  console.log('shot', await shot(page, 'jdvector-smoke-light'));
  await setTheme(page, 'dark');

  // ---- the browser fallback host, in a real browser (localStorage, navigator.clipboard) ----
  await loadHostInPage(page);
  const host = await page.evaluate(async () => {
    const h = window.JDVHost.browserHost;
    const out = {};
    out.isDesktop = h.isDesktop;
    await h.setPrefs({ jdvector: { lastDir: 'C:\\Jobs' }, n: 1 });
    out.prefs = await h.getPrefs();
    out.noPathRecent = (await h.addRecent(null)).length; // a browser has no paths: nothing is remembered
    out.recent = (await h.addRecent('C:\\Jobs\\bracket.jdv')).map((e) => e.name);
    await h.clearRecent();
    out.recentAfterClear = (await h.getRecent()).length;
    const text = '{"format":"jdvector"}\u00e9\u4e2d';
    out.written = await h.autosaveWrite({ name: 'M-101 / Level 1.jdv', data: text });
    out.list = await h.autosaveList();
    out.read = await h.autosaveRead(out.written.name);
    out.readMissing = await h.autosaveRead('nope');
    await h.autosaveClear(out.written.name);
    out.afterClear = (await h.autosaveList()).length;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L5 5"/></svg>';
    await h.clipboardWrite({ text: 'plain words', svg });
    out.clipSvg = await h.clipboardRead();
    await h.clipboardWrite({ text: 'plain words' });
    out.clipText = await h.clipboardRead();
    out.info = await h.appInfo();
    out.def = window.JDVHost.defaultHost() === h;
    localStorage.clear();
    return { ...out, svg, text };
  });
  check(host.isDesktop === false && host.def, 'no desktop bridge in a browser: defaultHost() is the fallback');
  check(host.prefs.n === 1 && host.prefs.jdvector.lastDir === 'C:\\Jobs', 'browser host: prefs round trip');
  check(host.noPathRecent === 0 && host.recent.join() === 'bracket.jdv' && host.recentAfterClear === 0, 'browser host: recent keeps real paths only, clears');
  check(host.written.name === 'M-101 - Level 1' && host.written.size === new TextEncoder().encode(host.text).length, 'browser host: autosave name made safe, size in bytes');
  check(host.list.length === 1 && host.list[0].name === host.written.name, 'browser host: autosave list');
  check(host.read === host.text && host.readMissing === null && host.afterClear === 0, 'browser host: autosave read (UTF-8 intact), missing -> null, clear');
  check(host.clipSvg.svg === host.svg && host.clipSvg.text === host.svg, 'browser host: clipboard carries the svg as text, read gives it back as svg');
  check(host.clipText.text === 'plain words' && host.clipText.svg === null, 'browser host: plain text has no svg');
  check(host.info.platform === 'browser', 'browser host: appInfo');

  noErrors(errors);
} finally {
  await t.close();
}
