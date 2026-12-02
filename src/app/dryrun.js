/**
 * What a command WOULD make, without making it: the preview of a drag. A tool shows the result on the canvas while the pointer moves
 * (app.setPreview) and runs the command once, on release; asking the very command that will run for the preview means the picture and
 * the result can never differ.
 *
 *   const r = dryRun(app, 'path.moveAnchors', { anchors, dx, dy });      -> { ok: true, doc, result } | { ok: false, error }
 *                                                                          (result: what the command returned, e.g. { selection } with the ids of what it made)
 *   const item = itemIn(app.doc, r.doc, id);                              -> the path as it would be (or null)
 *   app.setPreview({ replace: new Map([[id, item]]) });
 *
 * The document is not touched (commands work on a copy, as in session.execute); no history step, no selection change, no event.
 */
import { produce } from 'immer';
import { getCommand, CommandError } from '../core/commands/registry.js';
import '../core/commands/index.js'; // defines every command
import { cloneJson } from '../core/doc/model.js';
import { findById } from './docindex.js';
import { errorText } from './format.js';

export function dryRun(app, id, params = {}) {
  const cmd = getCommand(id);
  if (!cmd) return { ok: false, error: `There is no command "${String(id)}"` };
  const ctx = Object.freeze({ selection: app.selection, activeLayer: app.session.activeLayer, prefs: app.prefs });
  const p = cloneJson(params);
  try {
    let result;
    const doc = produce(app.doc, (draft) => {
      result = cmd.run(draft, p, ctx);
    });
    return { ok: true, doc, result };
  } catch (e) {
    return { ok: false, error: e instanceof CommandError ? e.message : `${cmd.label} failed: ${errorText(e)}` };
  }
}

/** The item with this id in `newDoc`, looked up where it was in `oldDoc` (layer, groups, place): no walk of the whole document. */
export function itemIn(oldDoc, newDoc, id) {
  const f = findById(oldDoc, id);
  if (!f) return null;
  const layer = newDoc.layers.find((l) => l.id === f.layer.id);
  if (!layer) return null;
  let list = layer.items;
  for (const g of f.chain) {
    const n = list.find((x) => x.id === g.id);
    if (!n || n.type !== 'group') return null;
    list = n.items;
  }
  const same = list[f.index];
  return same && same.id === id ? same : list.find((x) => x.id === id) || null;
}

/** The preview { replace } for these ids after a dry run, or null when the run was refused. */
export function previewOf(app, run, ids) {
  if (!run?.ok) return null;
  const replace = new Map();
  for (const id of ids) {
    const item = itemIn(app.doc, run.doc, id);
    if (item) replace.set(id, item);
  }
  return { replace };
}
