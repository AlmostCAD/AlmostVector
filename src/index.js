/**
 * AlmostVector module entry - what the JDcad hub (or any host page) imports.
 *
 *   import { createVectorWorkspace } from 'jdvector/src/index.js';
 *   const vec = await createVectorWorkspace({ root: el, host });
 *   vec.openBytes(bytes, { name, path })   vec.openPath(p)   vec.save()   vec.saveAll()   vec.isDirty()   vec.dirtyNames()   vec.run('object.move', { ... })   vec.destroy()
 *
 * root      element to fill (the workspace takes 100% of it)
 * host      file / prefs / autosave / clipboard bridge (see src/host.js; the hub's host has the same method names)
 * embedded  true inside the hub: the workspace does not set the window title or answer the window's close request
 * onTitle   called with the title the window should show (hosts that own the title)
 * Styles: dist/jdvector.css (scoped under .jdv-root; uses the same theme variables as JDcad: --panel-bg, --accent, ...).
 *
 * Several drawings can be open at once, a tab each (src/app/drawings.js).
 * Resolves { workspace, openPath(p), openBytes(bytes, { name, path }), isDirty(), dirtyName(), dirtyNames(), save(), saveAll(), drawings(), run(commandId, params), destroy() }
 *   openPath / openBytes  open a drawing in a tab (an open file's tab comes up instead); resolve true when one was opened or brought up
 *   isDirty()             any drawing has unsaved changes
 *   dirtyName()           the one unsaved drawing's name, or "3 drawings" (the active drawing's name when all are saved)
 *   dirtyNames()          the names of the unsaved drawings, in tab order
 *   save() / saveAll()    save every unsaved drawing (Save As for an untitled one); false when the user cancelled or a save failed
 *   drawings()            [{ id, name, path, dirty, active }] in tab order
 *   run(commandId, params) -> { ok: true, ... } | { ok: false, error }   the same command boundary the UI uses
 */
import { mountWorkspace } from './app/workspace.js';
import { defaultHost } from './host.js';

export async function createVectorWorkspace({ root, host = defaultHost(), embedded = false, onTitle } = {}) {
  if (!root) throw new TypeError('createVectorWorkspace: root element required');
  return mountWorkspace(root, { host, embedded, onTitle });
}
