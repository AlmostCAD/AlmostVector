/**
 * Files: New, Open, Open Recent, Save, Save As, the "Unsaved changes" question, and the way a document replaces the one in the
 * window (one document per window). Built once per workspace: `app.files = createFiles(app)`.
 *
 *   files.newDocument()            asks for a name and size, then replaces the drawing           -> true / false (cancelled)
 *   files.open()                   the host's open dialog                                        -> true when a drawing was opened
 *   files.openPath(path)           desktop: read that file (recent files, "open with", drops)    -> true / false
 *   files.openBytes(bytes, { name, path })   the bytes of a file already in hand                 -> true / false
 *   files.openRecent(path)         one entry of File > Open Recent
 *   files.save() / files.saveAs()  -> true when the drawing was written, false when cancelled or it failed
 *   files.confirmDiscard()         -> true when the drawing may be replaced: it is saved, or the user chose Don't Save
 *   files.openDoc(doc, { name, path, imported })   puts a ready document in the window (recovery uses it)
 *   files.refreshRecent() / files.clearRecent()
 *   files.exportData({ what, defaultName, data, filters })   an export through the Save dialog, with the family's messages -> path | null
 *   files.exportName('svg')        the Save dialog's starting name for an export of this drawing ("bracket.svg")
 *
 * Readers (readers.js adds SVG and DXF): `app.readers.set('dxf', async (bytes, { name, path, ask }) => ({ doc, warnings }))`. `doc` is a
 * valid document or null; `warnings` are plain sentences (or { severity: 'Error' | 'Warning' | 'Note', text }) and, when `doc` is
 * null, the first one says why. A reader that asks the person something runs the question through `ask(() => dialog)` (the busy
 * message steps aside meanwhile) and answers `{ cancelled: true }` when the answer was Cancel: nothing opens and nothing is said.
 * Only .jdv is a drawing of its own: any other kind opens as a NEW unsaved drawing (named after the file, no path), so Save asks where
 * to put it. File > Open offers exactly the kinds that have a reader.
 *
 * Opening reads and checks the file FIRST and only then asks to save the drawing in the window, so a file that cannot be read, or a
 * cancelled open dialog, never costs a question.
 */
import { createDoc } from '../core/doc/model.js';
import { createSession } from '../core/engine.js';
import { serializeDoc, parseJdv } from '../core/io/jdv.js';
import { JDV_FILTER, OPEN_FILTERS, basename, safeFileName } from '../host.js';
import { alertBox } from './dom.js';
import { busyAfter } from './busywork.js';
import { installReaders } from './readers.js';
import { askUnsavedChanges } from './dialogs/questions.js';
import { askNewDocument } from './dialogs/newdoc.js';
import { showProblems } from './dialogs/problems.js';
import { stripJdv, listWords, noStop, errorText } from './format.js';
import { createDrawings } from './drawings.js';

const isAbsolutePath = (p) => typeof p === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(p);
/** The folder of an absolute file path, as the host's file dialogs want it ('C:\\a.jdv' -> 'C:\\'); '' when there is none. */
export function folderOf(p) {
  if (!isAbsolutePath(p)) return '';
  const dir = p.replace(/[\\/][^\\/]*$/, '');
  if (/^[A-Za-z]:$/.test(dir)) return `${dir}\\`;
  return dir;
}
export const extOf = (name) => {
  const m = /\.([^./\\]+)$/.exec(String(name ?? ''));
  return m ? m[1].toLowerCase() : '';
};
/** The same for a toast: toasts end without a full stop, and a message that came from outside may carry one. */
const toastText = (err) => noStop(errorText(err));
const withoutExtension = (name) => String(name ?? '').replace(/\.[^./\\]+$/, '');

/** Bytes as a Uint8Array whatever the caller handed over (Uint8Array, ArrayBuffer, a typed array, text); null for anything else. */
function toBytes(b) {
  if (b instanceof Uint8Array) return b;
  if (b instanceof ArrayBuffer) return new Uint8Array(b);
  if (ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  if (typeof b === 'string') return new TextEncoder().encode(b);
  return null;
}

export function createFiles(app) {
  const host = app.host;
  app.drawings ||= createDrawings(app); // the open drawings, a tab each (drawings.js)

  // the native format, then SVG and DXF (src/app/readers.js)
  app.readers.set('jdv', async (bytes) => parseJdv(new TextDecoder('utf-8').decode(bytes)));
  installReaders(app);

  /** The open dialog's filters: every kind with a reader, then each kind on its own. */
  function openFilters() {
    const kinds = OPEN_FILTERS.slice(1).filter((f) => f.extensions.every((e) => app.readers.has(e)));
    if (kinds.length < 2) return kinds.length ? kinds : [JDV_FILTER];
    const exts = kinds.flatMap((f) => f.extensions);
    return [{ name: `All drawings (${exts.map((e) => `*.${e}`).join(', ')})`, extensions: exts }, ...kinds];
  }

  // ───────────────────────────── recent files ─────────────────────────────

  async function refreshRecent() {
    let list = [];
    try {
      list = await host?.getRecent?.();
    } catch {
      list = [];
    }
    app.recent = Array.isArray(list) ? list.filter((r) => r && typeof r.path === 'string') : [];
    app.emit('recent');
  }

  async function clearRecent() {
    try {
      await host?.clearRecent?.();
    } catch (err) {
      app.toast(`Could not clear the list: ${toastText(err)}`, 'error');
    }
    await refreshRecent();
  }

  async function remember(path) {
    if (!isAbsolutePath(path)) return;
    try {
      await host?.addRecent?.(path);
    } catch {
      /* the list is a convenience: the drawing is open anyway */
    }
    await refreshRecent();
  }

  // ───────────────────────────── replacing the drawing ─────────────────────────────

  /**
   * Puts `doc` in a new tab and brings it up (a lone Untitled that was never touched is replaced instead). `imported`: the drawing came
   * from somewhere that is not a .jdv (or was recovered), so it counts as unsaved although no command ran; `source` is the path it was
   * imported from (opening that file again brings this tab up). Throws when the document is not valid (the callers have checked).
   */
  function openDoc(doc, { name = 'Untitled', path = null, imported = false, source = null } = {}) {
    const session = createSession({ doc, prefs: app.prefs });
    app.drawings.add(session, { name, path: isAbsolutePath(path) ? path : null, imported, source: isAbsolutePath(source) ? source : null });
    return true;
  }

  async function confirmDiscard() {
    if (!app.isDirty()) return true;
    const answer = await askUnsavedChanges(app.file.name);
    if (answer === 'save') return save();
    return answer === 'discard';
  }

  async function newDocument() {
    const spec = await askNewDocument(app);
    if (!spec) return false;
    openDoc(createDoc({ w: spec.w, h: spec.h, name: spec.name }), { name: spec.name });
    return true;
  }

  // ───────────────────────────── opening ─────────────────────────────

  async function openBytes(bytes, { name = '', path = null } = {}) {
    const fileName = name || basename(path) || 'drawing.jdv';
    const ext = extOf(fileName);
    if (bringUp(path)) return true; // already open: its tab comes up
    const data = toBytes(bytes);
    if (!data) {
      app.toast(`Could not open ${fileName}: there is nothing to read`, 'error');
      return false;
    }
    const reader = app.readers.get(ext);
    if (!reader) {
      app.toast(`Could not open ${fileName}: AlmostVector opens ${listWords([...app.readers.keys()].map((e) => `.${e}`))} files`, 'error');
      return false;
    }
    const end = busyAfter(`Reading ${fileName}…`);
    let result;
    try {
      // `ask(question)`: a reader that has to ask the person something (the units of a DXF) runs the question through it, so that the busy message does not stand over it
      result = await reader(data, { name: fileName, path: isAbsolutePath(path) ? path : null, ask: end.whileAsking });
    } catch (err) {
      result = { doc: null, warnings: [errorText(err)] };
    } finally {
      end();
    }
    if (result?.cancelled) return false; // the person answered the reader's question with Cancel: nothing opened, nothing to say
    const notes = Array.isArray(result?.warnings) ? result.warnings : [];
    if (!result?.doc) {
      const first = notes[0];
      const reason = typeof first === 'string' ? first : first?.text || 'the file could not be read';
      app.toast(`Could not open ${fileName}: ${noStop(reason)}`, 'error');
      return false;
    }
    if (bringUp(path)) return true; // the same file was opened while this one was being read
    const native = ext === 'jdv';
    try {
      openDoc(result.doc, { name: native ? fileName : withoutExtension(fileName), path: native ? path : null, imported: !native, source: native ? null : path });
    } catch (err) {
      app.toast(`Could not open ${fileName}: ${toastText(err)}`, 'error');
      return false;
    }
    app.setLastDir(folderOf(path));
    if (native && isAbsolutePath(path)) remember(path);
    if (notes.length) showProblems({ title: 'Opened with warnings', intro: `${fileName} was opened, but:`, items: notes }); // not awaited: the drawing is open
    return true;
  }

  /** The drawing that is this file is open already: bring its tab up (true), else false. */
  function bringUp(path) {
    if (!isAbsolutePath(path)) return false;
    const id = app.drawings.findByPath(path);
    if (!id) return false;
    if (extOf(path) === 'jdv') remember(path); // opened again: it heads the recent list again
    return app.drawings.activate(id);
  }

  async function openPath(path) {
    if (bringUp(path)) return true;
    if (!host?.readFile) {
      app.toast('Files cannot be opened in this window', 'error');
      return false;
    }
    const end = busyAfter(`Opening ${basename(path)}…`);
    let file;
    try {
      file = await host.readFile(path);
    } catch (err) {
      end();
      app.toast(`Could not open ${basename(path)}: ${toastText(err)}`, 'error');
      refreshRecent(); // a file that is gone drops out of the list
      return false;
    }
    end();
    return openBytes(file.bytes, { name: file.name || basename(path), path: file.path || path });
  }

  async function open() {
    if (!host?.importFile) {
      app.toast('Files cannot be opened in this window', 'error');
      return false;
    }
    let picked;
    try {
      picked = await host.importFile({ filters: openFilters(), binary: true, multi: true }); // several files at once, a tab each
    } catch (err) {
      app.toast(`Could not open the file: ${toastText(err)}`, 'error');
      return false;
    }
    const files = (Array.isArray(picked) ? picked : picked ? [picked] : []).filter(Boolean);
    let any = false;
    for (const file of files) if (await openBytes(file.bytes, { name: file.name, path: file.path })) any = true;
    return any;
  }

  const openRecent = (path) => openPath(path);

  // ───────────────────────────── saving ─────────────────────────────

  /** The drawing is on disk: mark it, say so, forget the crash copy, remember the file. */
  function finishSave(target, savedDoc) {
    const absolute = isAbsolutePath(target);
    app.file = { name: absolute ? basename(target) : String(target), path: absolute ? target : null };
    if (app.doc === savedDoc) {
      app.session.markSaved();
      app.extraDirty = false;
    } // else: changes were made while it was being written; they are still unsaved
    app.drawings.savedAs();
    app.emit('title');
    app.emit('drawings');
    app.toast(`Drawing saved: ${target}`);
    app.autosave?.forget(app.drawings.current());
    app.setLastDir(folderOf(target));
    if (absolute) remember(target);
  }

  const savingFailed = (err) => alertBox('Saving failed', `${app.file.name} could not be saved: ${errorText(err)}`);

  async function writeTo(path) {
    const doc = app.doc;
    const end = busyAfter(`Saving ${basename(path)}…`);
    try {
      await host.writeFile({ path, data: serializeDoc(doc), overwrite: true });
    } catch (err) {
      end();
      await savingFailed(err);
      return false;
    }
    end();
    finishSave(path, doc);
    return true;
  }

  async function saveAs() {
    if (!host?.exportFile) {
      app.toast('Files cannot be saved in this window', 'error');
      return false;
    }
    const doc = app.doc;
    let target;
    try {
      target = await host.exportFile({
        defaultName: app.file.path || `${safeFileName(stripJdv(app.file.name))}.jdv`, // a known path opens the dialog in its folder
        data: serializeDoc(doc),
        filters: [JDV_FILTER],
      });
    } catch (err) {
      await savingFailed(err);
      return false;
    }
    if (!target) return false; // cancelled
    finishSave(target, doc);
    return true;
  }

  /** Save: writes in place when the drawing has a path; otherwise (new drawing, an imported one, a browser) it is Save As. */
  async function save() {
    if (app.file.path && host?.writeFile) return writeTo(app.file.path);
    return saveAs();
  }

  // ───────────────────────────── exporting ─────────────────────────────

  /** The Save dialog's starting name for an export of this drawing: "bracket.svg" for bracket.jdv ("Untitled.svg" before it has a name). */
  const exportName = (ext) => `${safeFileName(stripJdv(app.file.name))}.${String(ext).replace(/^\./, '')}`;

  /**
   * An export (part B: SVG, DXF, PDF, PNG): asks where through the host's Save dialog, writes, and says so in the family's words.
   *   exportData({ what: 'SVG drawing', defaultName: exportName('svg'), data, filters: [SVG_FILTER] })
   * `what` names the thing in the message ("SVG drawing saved: C:\Jobs\bracket.svg"), `data` is text or bytes, `filters` the Save dialog's
   * (src/host.js has SVG_FILTER, DXF_FILTER, PDF_FILTER, PNG_FILTER). A failure is shown as "Export failed: <message>". An export is not a
   * Save: the drawing stays as it was (still unsaved, still the same file). Resolves the path written, or null (cancelled, or it failed).
   */
  async function exportData({ what = 'File', defaultName, data, filters } = {}) {
    if (!host?.exportFile) {
      app.toast('Files cannot be saved in this window', 'error');
      return null;
    }
    let target;
    try {
      target = await host.exportFile({ defaultName: defaultName || exportName('txt'), data, filters });
    } catch (err) {
      app.toast(`Export failed: ${toastText(err)}`, 'error');
      return null;
    }
    if (!target) return null; // cancelled: nothing was written, so there is nothing to say
    app.setLastDir(folderOf(target));
    app.toast(`${what} saved: ${target}`);
    return target;
  }

  return {
    newDocument, open, openPath, openBytes, openRecent, save, saveAs, confirmDiscard, openDoc, refreshRecent, clearRecent, openFilters, exportData, exportName,
    dirtyName: () => app.file.name,
  };
}
