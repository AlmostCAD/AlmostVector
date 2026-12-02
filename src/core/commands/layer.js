// L2 · layer.* commands: adding, deleting, renaming / hiding / locking / recolouring, and stacking layers.
// Layers are in paint order (index 0 is painted first). See registry.js for how a command is defined.

import { defineCommand, CommandError } from './registry.js';
import { needParams, needString, needBool, needInt } from './util.js';
import { findLayer, newId, LAYER_COLORS, walkItems } from '../doc/model.js';
import { parseColor } from '../color.js';

/** The ids of every item on the layer (at any depth). */
function idsOnLayer(layer) {
  const ids = new Set();
  walkItems({ layers: [layer] }, (item) => {
    ids.add(item.id);
  });
  return ids;
}

/** The selection without anything that sits on the layer. */
function selectionWithout(selection, layer) {
  const gone = idsOnLayer(layer);
  return {
    items: selection.items.filter((id) => !gone.has(id)),
    anchors: Object.fromEntries(Object.entries(selection.anchors).filter(([id]) => !gone.has(id))),
  };
}

defineCommand({
  id: 'layer.add',
  label: 'New layer',
  run(draft, params, ctx) {
    const p = needParams(params);
    let name = p.name === undefined ? '' : needString(p.name, 'name').trim();
    if (!name) {
      let k = draft.layers.length + 1;
      const taken = new Set(draft.layers.map((l) => l.name));
      while (taken.has(`Layer ${k}`)) k++;
      name = `Layer ${k}`;
    }
    const used = new Set(draft.layers.map((l) => l.color));
    const color = LAYER_COLORS.find((c) => !used.has(c)) || LAYER_COLORS[draft.layers.length % LAYER_COLORS.length];
    const at = draft.layers.findIndex((l) => l.id === ctx.activeLayer);
    const layer = { id: newId(draft, 'L'), name, color, visible: true, locked: false, items: [] };
    draft.layers.splice(at + 1, 0, layer);
    return { activeLayer: layer.id };
  },
});

defineCommand({
  id: 'layer.delete',
  label: 'Delete layer',
  enabled: (doc) => doc.layers.length > 1,
  run(draft, params, ctx) {
    const p = needParams(params);
    const found = typeof p.id === 'string' ? findLayer(draft, p.id) : null;
    if (!found) throw new CommandError(`There is no layer with the id "${String(p.id)}"`);
    if (draft.layers.length <= 1) throw new CommandError('A drawing needs at least one layer: the last layer cannot be deleted');
    draft.layers.splice(found.index, 1);
    return ctx.activeLayer === p.id ? { activeLayer: draft.layers[Math.max(0, found.index - 1)].id } : undefined;
  },
});

defineCommand({
  id: 'layer.setProps',
  label: 'Change layer',
  describe: (p) => {
    const keys = ['name', 'visible', 'locked', 'color'].filter((k) => p[k] !== undefined);
    if (keys.length !== 1) return undefined;
    if (keys[0] === 'name') return 'Rename layer';
    if (keys[0] === 'color') return 'Change layer color';
    if (keys[0] === 'visible') return p.visible ? 'Show layer' : 'Hide layer';
    return p.locked ? 'Lock layer' : 'Unlock layer';
  },
  run(draft, params, ctx) {
    const p = needParams(params);
    const found = typeof p.id === 'string' ? findLayer(draft, p.id) : null;
    if (!found) throw new CommandError(`There is no layer with the id "${String(p.id)}"`);
    const patch = {};
    if (p.name !== undefined) patch.name = needString(p.name, 'name');
    if (p.visible !== undefined) patch.visible = needBool(p.visible, 'visible');
    if (p.locked !== undefined) patch.locked = needBool(p.locked, 'locked');
    if (p.color !== undefined) {
      const c = parseColor(p.color);
      if (!c) throw new CommandError(`"${String(p.color)}" is not a color (use #rrggbb)`);
      patch.color = c;
    }
    if (!Object.keys(patch).length) throw new CommandError('Say what to change: name, visible, locked or color');
    Object.assign(found.layer, patch);
    return patch.visible === false || patch.locked === true ? { selection: selectionWithout(ctx.selection, found.layer) } : undefined;
  },
});

defineCommand({
  id: 'layer.move',
  label: 'Move layer',
  run(draft, params) {
    const p = needParams(params);
    const found = typeof p.id === 'string' ? findLayer(draft, p.id) : null;
    if (!found) throw new CommandError(`There is no layer with the id "${String(p.id)}"`);
    const to = Math.min(needInt(p.to, 'to', 0), draft.layers.length - 1);
    if (to === found.index) return undefined;
    const [layer] = draft.layers.splice(found.index, 1);
    draft.layers.splice(to, 0, layer);
    return undefined;
  },
});
