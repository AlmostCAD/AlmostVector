/**
 * What the program remembers between runs: the preferences (units, coordinate style, nudge ...), the few switches of the
 * window (rulers, which panels are shown and open), the folder the last Open / Save As used and what the dialogs remember (`memo`: the
 * corner radius of the last rectangle, the choices in the export dialogs ...). One key, `jdvector`, inside the
 * object host.getPrefs() / host.setPrefs() keep:
 *
 *     { ...whatever else the host or the hub keeps, jdvector: { prefs: {...}, ui: { rulers, panels }, lastDir, memo } }
 *
 * `lastDir` is the one the desktop shell reads to open its file dialogs in that folder (electron/main.cjs startFolder), so the page
 * keeps it there; other keys the host put inside `jdvector` are kept as they are.
 *
 * host.setPrefs REPLACES the whole object (src/host.js), so every save is: read the whole thing, change the `jdvector` key,
 * write it back. Saves are queued one after the other (two quick changes never write over each other) and a burst of changes
 * costs one write.
 */
import { normalizePrefs } from '../core/engine.js';

export const PREFS_KEY = 'jdvector';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const MAX_MEMO_BYTES = 20000; // a remembered choice is a few numbers; anything bigger is not one

/**
 * The version of what is stored. 1 (or none) = 0.1.x, where Scale Strokes started ON. 2 = Scale Strokes starts OFF (D154): a stored
 * set without version 2 gets scaleStrokes false once and is written again with the version, so a person's own later choice stands.
 */
export const PREFS_VERSION = 2;

/**
 * What was stored: { prefs (complete and valid), ui: { rulers, panels }, lastDir, memo, migrated }. Never throws; a host without prefs
 * gives the defaults. `migrated` is true when stored settings from before version 2 were brought up to date (the caller saves them again).
 */
export async function loadSettings(host) {
  let stored = null;
  try {
    const all = await host?.getPrefs?.();
    stored = isObject(all) && isObject(all[PREFS_KEY]) ? all[PREFS_KEY] : null;
  } catch {
    stored = null; // unreadable: start with the defaults
  }
  const ui = isObject(stored?.ui) ? stored.ui : {};
  const panels = {};
  if (isObject(ui.panels)) {
    for (const [id, st] of Object.entries(ui.panels)) {
      if (isObject(st)) panels[id] = { open: st.open !== false, shown: st.shown !== false };
    }
  }
  let memo = {};
  try {
    if (isObject(stored?.memo) && JSON.stringify(stored.memo).length <= MAX_MEMO_BYTES) memo = JSON.parse(JSON.stringify(stored.memo));
  } catch {
    memo = {};
  }
  const prefs = normalizePrefs(stored?.prefs);
  const migrated = !!stored && stored.prefsVersion !== PREFS_VERSION;
  if (migrated) prefs.scaleStrokes = false; // D154: 0.1.x stored its default (on); this one time it goes off, after that the choice is the person's
  return { prefs, ui: { rulers: ui.rulers !== false, panels }, lastDir: typeof stored?.lastDir === 'string' ? stored.lastDir : '', memo, migrated };
}

/**
 * Hooks `app.persist` to the host. Returns { flush() } (resolves when everything asked for is written).
 */
export function createSettingsSaver(app) {
  let queued = false;
  let chain = Promise.resolve();
  const write = async () => {
    queued = false;
    const host = app.host;
    if (!host?.setPrefs) return;
    try {
      const got = await host.getPrefs?.();
      const all = isObject(got) ? got : {};
      const mine = isObject(all[PREFS_KEY]) ? all[PREFS_KEY] : {};
      all[PREFS_KEY] = { ...mine, prefsVersion: PREFS_VERSION, prefs: { ...app.prefs }, ui: { rulers: app.rulers, panels: JSON.parse(JSON.stringify(app.panelState)) }, ...(app.lastDir ? { lastDir: app.lastDir } : {}), ...(app.memo && Object.keys(app.memo).length ? { memo: JSON.parse(JSON.stringify(app.memo)) } : {}) };
      await host.setPrefs(all);
    } catch (err) {
      console.warn('preferences not saved', err);
    }
  };
  app.persist = () => {
    if (queued) return; // the write that is waiting will see the newest state
    queued = true;
    chain = chain.then(write);
  };
  return { flush: () => chain };
}
