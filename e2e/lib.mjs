// Shared e2e helpers: serve dist/ on a free port, open it in headless Chromium, collect console errors, take
// screenshots (scratch/), switch the colour scheme. Playwright lives in /opt/npm-tools; one browser at a time (2 CPUs).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveDist } from '../tools/serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The page the flows run against: this repo's dist/, or JDV_DIST (the hub build's dist/jdvector). */
export const DIST = process.env.JDV_DIST ? path.resolve(process.env.JDV_DIST) : path.join(ROOT, 'dist');
export const SHOTS = path.join(ROOT, 'scratch');
fs.mkdirSync(SHOTS, { recursive: true });

// No GPU: the page draws on a 2D canvas and needs no WebGL. With the software GPU (SwiftShader) the browser queued the drawing work
// of every step and a screenshot waited for all of it (19 s after editor-menus' first 200 lines, over 30 s with a second flow running).
const CHROMIUM_ARGS = ['--disable-gpu'];

/**
 * Serves dist/ on a free port and opens it in headless Chromium. Resolves once window.jdvector exists.
 * Every console error, page error, failed request and HTTP status >= 400 lands in `errors` (flows end with noErrors(errors)).
 * `initScripts` are run in every page of the context before the page's own scripts: [{ script: function | string, arg }]
 * (a flow puts a stand-in for the desktop bridge there). `openPage()` opens one more page of the same context (it shares the
 * origin's storage, so a flow can play "the program started again").
 * `deviceScaleFactor` is the screen's scale: 1 = Windows at 100 %, 1.25 / 1.5 / 2 = 125 / 150 / 200 %.
 * @param {{ width?: number, height?: number, deviceScaleFactor?: number, colorScheme?: 'dark'|'light', permissions?: string[], initScripts?: { script: Function|string, arg?: any }[] }} [opts]
 */
export async function start({ width = 1600, height = 950, deviceScaleFactor = 1, colorScheme = 'dark', permissions = [], initScripts = [] } = {}) {
  const srv = await serveDist({ root: DIST, port: 0 });
  const browser = await chromium.launch({ args: CHROMIUM_ARGS });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor, colorScheme, permissions });
  for (const { script, arg } of initScripts) await context.addInitScript(script, arg);
  const errors = [];
  async function openPage() {
    const page = await context.newPage();
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`${m.text()}${m.location()?.url ? ` (${m.location().url})` : ''}`);
    });
    page.on('pageerror', (e) => errors.push(String(e.stack || e)));
    page.on('requestfailed', (r) => errors.push(`request failed: ${r.url()} ${r.failure()?.errorText || ''}`.trim()));
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`);
    });
    await page.goto(srv.url);
    await page.waitForFunction(() => !!window.jdvector, null, { timeout: 20000 });
    return page;
  }
  const page = await openPage();
  return {
    page, context, browser, errors, url: srv.url, openPage,
    async close() {
      await browser.close().catch(() => {});
      await srv.close();
    },
  };
}

/** Makes the page follow `scheme` ('dark' | 'light') the way Windows would (prefers-color-scheme), and waits for it. */
export async function setTheme(page, scheme) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.waitForFunction((s) => document.documentElement.dataset.theme === s, scheme, { timeout: 5000 });
}

/** Screenshot to scratch/<name>.png; resolves the file path. */
export async function shot(page, name) {
  const file = path.join(SHOTS, name.endsWith('.png') ? name : `${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

/**
 * The same screen in both looks: scratch/<name>-dark.png and scratch/<name>-light.png (the page follows prefers-color-scheme, as it
 * does on Windows), then back to the look it had. Resolves the two file paths.
 */
export async function shotBoth(page, name) {
  const was = await page.evaluate(() => document.documentElement.dataset.theme);
  const files = [];
  for (const scheme of ['dark', 'light']) {
    await setTheme(page, scheme);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // the canvas draws again in the new colours
    files.push(await shot(page, `${name}-${scheme}`));
  }
  await setTheme(page, was === 'light' ? 'light' : 'dark');
  return files;
}

/** Puts src/host.js into the page as `JDVHost` (bundled with esbuild), so its browser fallback can be run in a real browser. */
export async function loadHostInPage(page) {
  const esbuild = require('esbuild');
  const out = await esbuild.build({ entryPoints: [path.join(ROOT, 'src/host.js')], bundle: true, format: 'iife', globalName: 'JDVHost', write: false, logLevel: 'silent' });
  await page.evaluate(out.outputFiles[0].text); // evaluate, not a script tag: the page's Content-Security-Policy refuses inline scripts
}

export function check(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`ok - ${msg}`);
}

/** The flow's last line: fails with the list when the page logged anything. */
export function noErrors(errors) {
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
}

/** A file in test/fixtures (made by our own scripts, see test/fixtures/README.md). */
export const fixture = (n) => path.join(ROOT, 'test', 'fixtures', n);
