// L2 · doc.* commands: the artboard (the sheet or paper the drawing is measured on).

import { defineCommand, CommandError } from './registry.js';
import { needParams, needString, needNumber } from './util.js';
import { findArtboard } from '../doc/model.js';

defineCommand({
  id: 'doc.setArtboard',
  label: 'Change artboard',
  run(draft, params) {
    const p = needParams(params);
    const found = typeof p.id === 'string' ? findArtboard(draft, p.id) : null;
    if (!found) throw new CommandError(`There is no artboard with the id "${String(p.id)}"`);
    const patch = {};
    if (p.name !== undefined) patch.name = needString(p.name, 'name');
    for (const k of ['x', 'y']) if (p[k] !== undefined) patch[k] = needNumber(p[k], k);
    for (const k of ['w', 'h']) {
      if (p[k] === undefined) continue;
      const v = needNumber(p[k], k);
      if (!(v > 0)) throw new CommandError(`The artboard ${k === 'w' ? 'width' : 'height'} must be above zero`);
      patch[k] = v;
    }
    if (!Object.keys(patch).length) throw new CommandError('Say what to change: name, x, y, w or h');
    Object.assign(found.artboard, patch);
    return undefined;
  },
});
