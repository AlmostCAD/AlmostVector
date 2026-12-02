/**
 * Autosave and crash recovery. While a drawing is unsaved and `prefs.autosaveMinutes` is above 0, a copy of it is written through
 * host.autosaveWrite every that many minutes (only when it changed since its last copy). Every open drawing has its own copy. A save,
 * closing the drawing and closing the window (desktop) delete the copy; a crash leaves them, and the next start offers each one back
 * (offerRecovery); a recovered drawing comes back as a tab.
 *
 *   const autosave = createAutosave(app);  app.autosave = autosave
 *   autosave.writeNow()        write a copy of every unsaved drawing now (tests use it; the timer calls it)
 *   autosave.forget(entry)     delete the copy of one drawing (an entry of app.drawings)
 *   autosave.clear()           delete every copy this window wrote
 *   autosave.offerRecovery()   the start-up question: newest copy first, Recover / Discard; closing the question keeps the copy
 *   autosave.destroy()
 */
import { serializeDoc, parseJdv } from '../core/io/jdv.js';
import { askRecover } from './dialogs/questions.js';
import { stripJdv } from './format.js';
import { uniqueName } from './drawinglist.js';

export function createAutosave(app) {
  const host = app.host;
  let timer = null;
  // per drawing (an entry of app.drawings): entry.autoDoc is the document its newest copy was made from (documents are immutable:
  // identity is enough), entry.autoName the name the copy is kept under; `written` holds the names this window has written copies under
  const written = new Set();

  const entries = () => app.drawings?.entries?.() || [];
  const isDirty = (e) => !!(e.session.dirty || e.extraDirty);
  const anyDirty = () => entries().some(isDirty);

  /** A copy name no other open drawing's copy uses ("Untitled", "Untitled 2" ...). */
  function nameFor(e) {
    const base = stripJdv(e.file.name) || 'Untitled';
    if (e.autoName && e.autoBase === base) return e.autoName;
    const taken = entries().filter((o) => o !== e && o.autoName).map((o) => o.autoName);
    return uniqueName(base, taken);
  }

  async function writeEntry(e) {
    if (!host?.autosaveWrite || !isDirty(e)) return false;
    const doc = e.session.doc;
    if (doc === e.autoDoc) return false;
    const name = nameFor(e);
    try {
      const r = await host.autosaveWrite({ name, data: serializeDoc(doc) });
      const used = r?.name || name;
      if (e.autoName && e.autoName !== used) await Promise.resolve(host.autosaveClear?.(e.autoName)).catch(() => {});
      e.autoName = used;
      e.autoBase = stripJdv(e.file.name) || 'Untitled';
      written.add(used);
      e.autoDoc = doc;
      return true;
    } catch (err) {
      console.warn('autosave failed', err);
      return false;
    }
  }

  async function writeNow() {
    let any = false;
    for (const e of [...entries()]) if (await writeEntry(e)) any = true;
    return any;
  }

  function stopTimer() {
    clearTimeout(timer);
    timer = null;
  }

  /** Starts the wait for the next copies (once: further changes inside the wait do not postpone it). */
  function arm() {
    const minutes = app.prefs.autosaveMinutes;
    if (timer || !(minutes > 0) || !anyDirty() || !host?.autosaveWrite) return;
    timer = setTimeout(async () => {
      timer = null;
      await writeNow();
      if (entries().some((e) => isDirty(e) && e.session.doc !== e.autoDoc)) arm(); // one changed while the copies were written
    }, Math.max(250, minutes * 60000));
  }

  async function forget(e) {
    if (!e) return;
    e.autoDoc = null;
    const n = e.autoName;
    e.autoName = null;
    if (!n) return;
    written.delete(n);
    try {
      await host?.autosaveClear?.(n);
    } catch {
      /* a copy that cannot be deleted is offered again next time: harmless */
    }
  }

  async function clear() {
    stopTimer();
    for (const e of entries()) {
      e.autoDoc = null;
      e.autoName = null;
    }
    const names = [...written];
    written.clear();
    await Promise.all(names.map(async (n) => {
      try {
        await host?.autosaveClear?.(n);
      } catch {
        /* a copy that cannot be deleted is offered again next time: harmless */
      }
    }));
  }

  const offs = [
    app.on('change', arm),
    app.on('prefs', () => {
      stopTimer();
      arm();
    }),
    app.on('drawings', arm),
  ];

  // closing the window on the desktop means the user said Save or Don't Save: either way the copies are not needed
  const onHide = () => {
    if (host?.isDesktop) clear();
  };
  window.addEventListener('pagehide', onHide);

  async function offerRecovery() {
    if (!host?.autosaveList) return false;
    const recovered = new Set(); // the drawings this question brought back: they are unsaved, but not "work that has started"
    const started = () => entries().some((e) => isDirty(e) && !recovered.has(e));
    let recoveredAny = false;
    let list;
    try {
      list = await host.autosaveList();
    } catch {
      return false;
    }
    for (const entry of Array.isArray(list) ? list : []) {
      if (started()) return false; // work has started already: ask again next time
      let text = null;
      try {
        text = await host.autosaveRead(entry.name);
      } catch {
        text = null;
      }
      const parsed = typeof text === 'string' ? parseJdv(text) : null;
      if (!parsed?.doc) {
        try {
          await host.autosaveClear(entry.name); // nothing readable in it: it can never be recovered
        } catch {
          /* leave it */
        }
        continue;
      }
      const answer = await askRecover(entry);
      if (answer === 'recover') {
        if (started()) return false; // the user began drawing while the question was open
        app.files.openDoc(parsed.doc, { name: entry.name, imported: true });
        const e = app.drawings.current();
        recovered.add(e);
        recoveredAny = true;
        e.autoName = entry.name; // the copy goes when the recovered drawing is saved or closed
        e.autoBase = stripJdv(entry.name) || 'Untitled';
        written.add(entry.name);
        continue; // the next copy comes back as a tab of its own
      }
      if (answer !== 'discard') return recoveredAny; // closed: keep the copy for next time
      try {
        await host.autosaveClear(entry.name);
      } catch {
        /* leave it */
      }
    }
    return recoveredAny;
  }

  return {
    writeNow,
    clear,
    forget,
    offerRecovery,
    destroy() {
      stopTimer();
      offs.forEach((o) => o());
      window.removeEventListener('pagehide', onHide);
    },
  };
}
