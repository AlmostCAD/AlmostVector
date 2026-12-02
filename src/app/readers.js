/**
 * The readers of the file kinds besides .jdv: SVG and DXF open as a NEW unsaved drawing (File > Open, a drop on the window, "open with").
 * The reading itself is the core's (src/core/io/svg-import.js, dxf-import.js: arcs stay true arcs, plain-words warnings, never throws);
 * this file only adds the one question that needs a person: a DXF that does not say its units. The same question and the same re-reading
 * are used by File > Place (src/app/place.js), through readDxfAsking.
 *
 *   installReaders(app)      app.readers.set('svg', ...) and ('dxf', ...), called by createFiles
 *
 * A reader answers { doc, warnings } (files.js), or { cancelled: true } when the person answered the units question with Cancel.
 */
import { openSVGAsDoc } from '../core/io/svg-import.js';
import { openDXFAsDoc } from '../core/io/dxf-import.js';
import { itemBounds } from '../core/doc/model.js';
import { askDxfUnits } from './dialogs/dxfunits.js';

/** Is the file marked as metric (the reader says so in the sentence about the missing units)? Only used to offer Millimetres first. */
export const isMetricNote = (warnings) => (warnings || []).some((w) => /marked metric/i.test(typeof w === 'string' ? w : w?.text || ''));

/** The box around everything in a document's layers: [minx, miny, maxx, maxy] or null. */
export function docBounds(doc) {
  let box = null;
  for (const layer of doc?.layers || []) {
    for (const item of layer.items) {
      const b = itemBounds(item);
      if (!b) continue;
      box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : [...b];
    }
  }
  return box;
}

/**
 * A DXF reading, and when the file did not say its units the question and a second reading with the answer.
 *   first    the result of reading the file as it is (its `units.assumed` says whether the file was silent)
 *   again    (units) => the result of reading it again in those units
 * Resolves `first` when the file stated its units, the second reading when it did not, or { cancelled: true }.
 *   ask        runs the question while the busy message steps aside (files.js passes it); askUnits: the question itself (a test passes its own)
 */
export async function readDxfAsking(app, first, again, { name, verb, ask, bounds, askUnits = askDxfUnits }) {
  if (!first.units?.assumed) return first;
  const question = () => askUnits(app, { name, verb, bounds, metric: isMetricNote(first.warnings) });
  const units = await (ask ? ask(question) : question());
  if (!units) return { cancelled: true };
  return again(units);
}

export function installReaders(app) {
  app.readers.set('svg', async (bytes) => openSVGAsDoc(bytes));
  app.readers.set('dxf', async (bytes, { name = 'This file', ask } = {}) => {
    const first = openDXFAsDoc(bytes);
    if (!first.doc) return first; // nothing came in: the first warning says why, and there is no point asking about units
    return readDxfAsking(app, first, (units) => openDXFAsDoc(bytes, { units }), { name, verb: 'Open', ask, bounds: docBounds(first.doc) });
  });
}
