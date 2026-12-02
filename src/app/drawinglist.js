/**
 * The open-drawings list: the pure parts (no DOM, no app). A list is an array of plain rows
 *   { id, name, path, dirty, fresh }
 * `fresh` is true for a drawing that was never edited and never saved (a lone one of these is replaced by what is opened).
 * drawings.js builds the rows from the real drawings; the tab bar, the commands and the tests all go through these.
 */

/** The same file? Windows paths ignore case and the kind of slash; other paths do not. */
export function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const win = (p) => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(p);
  if (win(a) && win(b)) return a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
  return a === b;
}

/** The row of the drawing that is this file, or null. */
export function findByPath(rows, path) {
  return rows.find((r) => samePath(r.path, path)) || null;
}

/** The only drawing, when it is an Untitled nobody touched: opening a file replaces it instead of adding a tab beside it. */
export function loneFresh(rows) {
  return rows.length === 1 && rows[0].fresh && !rows[0].path && !rows[0].dirty ? rows[0] : null;
}

/** The index that is active after the drawing at `index` is closed (the neighbour on the right, else on the left); -1 when none is left. */
export function indexAfterClose(count, index) {
  if (count <= 1) return -1;
  return index < count - 1 ? index : index - 1;
}

/** Next (+1) or previous (-1) index, wrapping round. */
export function cycleIndex(count, index, step) {
  if (count <= 0) return -1;
  return (((index + step) % count) + count) % count;
}

/** The names of the drawings with unsaved changes, in tab order. */
export function dirtyNames(rows) {
  return rows.filter((r) => r.dirty).map((r) => r.name);
}

/** What the "Save changes to ...?" question and the hub call the unsaved work: the one name, or "3 drawings". '' when all is saved. */
export function dirtyLabel(rows) {
  const names = dirtyNames(rows);
  if (!names.length) return '';
  return names.length === 1 ? names[0] : `${names.length} drawings`;
}

/** A name for an autosave copy that no other open drawing uses ("Untitled", "Untitled 2" ...). */
export function uniqueName(name, taken) {
  const set = new Set([...taken].map((n) => String(n).toLowerCase()));
  if (!set.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) {
    const n = `${name} ${i}`;
    if (!set.has(n.toLowerCase())) return n;
  }
}
