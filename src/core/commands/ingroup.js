// L2 · object.inGroup: run another command while a group is isolated, so that what it draws lands in the group.
// Isolation (src/app/isolation.js) hands every command that makes a NEW top-level object (object.add, path.create, path.fromPoints) to this
// one; the objects the command added to a layer go into the isolated group instead, in the same undo step and with the inner command's own undo text.

import { defineCommand, getCommand, CommandError } from './registry.js';
import { needParams, needString } from './util.js';

/** The group with this id in the draft, found by walking (the inner command may have moved things the index knows). */
function groupNamed(draft, id) {
  const walk = (items) => {
    for (const it of items) {
      if (it.id === id) return it;
      if (it.type === 'group') {
        const r = walk(it.items);
        if (r) return r;
      }
    }
    return null;
  };
  for (const layer of draft.layers) {
    const r = walk(layer.items);
    if (r) return r;
  }
  return null;
}

defineCommand({
  id: 'object.inGroup',
  label: 'Add object',
  describe(p, ctx) {
    const inner = p && typeof p.id === 'string' ? getCommand(p.id) : null;
    if (!inner) return undefined;
    try {
      return (inner.describe && inner.describe(p.params || {}, ctx)) || inner.label;
    } catch {
      return inner.label;
    }
  },
  run(draft, params, ctx) {
    const p = needParams(params);
    const gid = needString(p.group, 'group');
    const inner = getCommand(needString(p.id, 'id'));
    if (!inner) throw new CommandError(`There is no command "${p.id}"`);
    if (inner.id === 'object.inGroup') throw new CommandError('A command cannot be run inside a group twice');
    const target = groupNamed(draft, gid);
    if (!target || target.type !== 'group') throw new CommandError(`There is no group with the id "${gid}"`);
    const flags = { locked: false, hidden: false };
    // the group, a group around it or its layer being locked or hidden refuses (the same words every command uses)
    const guard = (items, layer, chain) => {
      for (const it of items) {
        if (it.id === gid) {
          if (layer.locked || chain.some((g) => g.locked) || it.locked) flags.locked = true;
          if (layer.visible === false || chain.some((g) => g.hidden) || it.hidden) flags.hidden = true;
          return true;
        }
        if (it.type === 'group' && guard(it.items, layer, [...chain, it])) return true;
      }
      return false;
    };
    for (const layer of draft.layers) if (guard(layer.items, layer, [])) break;
    if (flags.locked) throw new CommandError('The group is locked');
    if (flags.hidden) throw new CommandError('The group is hidden');
    const before = draft.layers.map((l) => new Set(l.items.map((it) => it.id)));
    const res = inner.run(draft, p.params === undefined ? {} : p.params, ctx);
    const group = groupNamed(draft, gid);
    if (!group) throw new CommandError('The group is gone');
    draft.layers.forEach((layer, k) => {
      const fresh = [];
      for (let i = layer.items.length - 1; i >= 0; i--) {
        const it = layer.items[i];
        if (!before[k].has(it.id) && it.id !== gid) fresh.unshift(layer.items.splice(i, 1)[0]);
      }
      for (const it of fresh) group.items.push(it);
    });
    return res;
  },
});
