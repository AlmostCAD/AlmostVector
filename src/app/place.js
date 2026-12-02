/**
 * File > Place…: an SVG or DXF file goes INTO the open drawing as new objects (File > Open makes a drawing of its own instead). It is ONE
 * command (object.add, undo text "Place") and the new objects are selected.
 *
 *   DXF   its (0, 0) is the bottom-left corner of the artboard: a part drawn from (0, 0) in a CAD program lands in the corner of the sheet
 *         where it was drawn. A file with several layers comes in as one group per layer, named after the layer. A file that does not
 *         say its units asks (dialogs/dxfunits.js), as File > Open does.
 *   SVG   the middle of what it holds goes to the middle of the window (an SVG has no sheet of its own to be placed on).
 *
 * What was left out or changed is listed in a dialog afterwards (showProblems); a file that gives nothing is an error message saying why.
 *
 *   placeFile(app)                              the open dialog, then placeBytes
 *   placeBytes(app, bytes, { name, path })      -> true when something was placed
 *   planPlacement(kind, imported, { artboard, viewCenter })    -> { items, bounds }   the pure part (test/app-place.test.mjs)
 */
import { importSVG } from '../core/io/svg-import.js';
import { importDXF } from '../core/io/dxf-import.js';
import { makeGroup } from '../core/doc/model.js';
import { SVG_FILTER, DXF_FILTER, basename } from '../host.js';
import { busyAfter } from './busywork.js';
import { showProblems } from './dialogs/problems.js';
import { readDxfAsking } from './readers.js';
import { boundsOfItems, centeredOn, moveItems } from './placing.js';
import { extOf, folderOf } from './files.js';
import { noStop, errorText } from './format.js';

/** The open dialog's filters for Place: both kinds, then each on its own. */
export const placeFilters = () => [{ name: 'Drawings to place (*.svg, *.dxf)', extensions: ['svg', 'dxf'] }, SVG_FILTER, DXF_FILTER];

/**
 * The items to add and the box they will cover.
 *   kind        'svg' | 'dxf'
 *   imported    what importSVG / importDXF answered ({ items, layers? ... })
 *   artboard    the artboard the DXF's (0, 0) is the corner of: { x, y }
 *   viewCenter  the document point at the middle of the window: where an SVG goes
 */
export function planPlacement(kind, imported, { artboard, viewCenter } = {}) {
  if (kind === 'dxf') {
    const layers = imported.layers || [];
    const plain = ({ layer, ...rest }) => rest; // the layer name was only for sorting
    // several layers: one group per DXF layer, named after it, in the layer order of the file
    const items = layers.length > 1
      ? layers.map((l) => makeGroup(imported.items.filter((it) => it.layer === l.name).map(plain), { name: l.name })).filter((g) => g.items.length)
      : imported.items.map(plain);
    const moved = moveItems(items, artboard?.x ?? 0, artboard?.y ?? 0);
    return { items: moved, bounds: boundsOfItems(moved) };
  }
  return centeredOn(imported.items, viewCenter || [0, 0]);
}

/** Only what File > Open would show: items on a layer that is off or frozen in the DXF stay out. { imported, left } */
export function visibleOnly(imported) {
  const off = new Set((imported.layers || []).filter((l) => l.visible === false).map((l) => l.name));
  if (!off.size) return { imported, left: 0 };
  const items = imported.items.filter((it) => !off.has(it.layer));
  return { imported: { ...imported, items, layers: imported.layers.filter((l) => !off.has(l.name)) }, left: imported.items.length - items.length };
}

export async function placeBytes(app, bytes, { name = '', path = null, askUnits } = {}) {
  const fileName = name || basename(path) || 'drawing';
  const ext = extOf(fileName);
  if (ext !== 'svg' && ext !== 'dxf') {
    app.toast(`Could not place ${fileName}: AlmostVector places .svg and .dxf files. Use File > Open for other drawings`, 'error');
    return false;
  }
  const end = busyAfter(`Reading ${fileName}…`);
  let imported;
  try {
    if (ext === 'svg') {
      imported = importSVG(bytes);
    } else {
      const first = importDXF(bytes);
      imported = first.items.length
        ? await readDxfAsking(app, first, (units) => importDXF(bytes, { units }), { name: fileName, verb: 'Place', ask: end.whileAsking, bounds: first.bounds, askUnits })
        : first;
    }
  } catch (err) {
    imported = { items: [], warnings: [errorText(err)] };
  } finally {
    end();
  }
  if (imported.cancelled) return false;
  const notes = [...(imported.warnings || [])];
  let leftOut = 0;
  if (ext === 'dxf') ({ imported, left: leftOut } = visibleOnly(imported));
  if (leftOut) notes.push(`${leftOut} ${leftOut === 1 ? 'item' : 'items'} on layers that are off or frozen ${leftOut === 1 ? 'was' : 'were'} left out`);
  if (!imported.items.length) {
    const first = notes[0];
    app.toast(`Could not place ${fileName}: ${noStop(typeof first === 'string' ? first : first?.text || 'the file could not be read')}`, 'error');
    return false;
  }
  const v = app.view;
  const plan = planPlacement(ext, imported, { artboard: app.baseArtboard(), viewCenter: v.toDoc([v.w / 2, v.h / 2]) });
  const r = app.run('object.add', { items: plan.items, label: 'Place' });
  if (!r.ok) return false;
  app.setLastDir(folderOf(path));
  showInView(app, plan.bounds);
  if (notes.length) showProblems({ title: 'Placed with warnings', intro: `${fileName} was placed, but:`, items: notes }); // not awaited: the drawing is already changed
  return true;
}

/** A DXF keeps its own coordinates, so it can land far from the window: the window then moves to show what was placed. */
function showInView(app, bounds) {
  if (!bounds) return;
  const v = app.view.visibleBounds();
  const inside = bounds[0] >= v[0] && bounds[1] >= v[1] && bounds[2] <= v[2] && bounds[3] <= v[3];
  if (!inside) app.view.fit(bounds);
}

export async function placeFile(app) {
  const host = app.host;
  if (!host?.importFile) {
    app.toast('Files cannot be opened in this window', 'error');
    return false;
  }
  let file;
  try {
    file = await host.importFile({ filters: placeFilters(), binary: true });
  } catch (err) {
    app.toast(`Could not open the file: ${noStop(errorText(err))}`, 'error');
    return false;
  }
  if (!file) return false;
  return placeBytes(app, file.bytes, { name: file.name, path: file.path });
}
