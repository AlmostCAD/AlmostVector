/**
 * Object menu, pass 2 (Pathfinder, Outline Stroke, Expand): the six pathfinders next to the four shape modes in Object > Pathfinder
 * (the panel has the same ten), Outline Stroke in Object > Path, Expand… beside Expand Shape, and the fill rule of a compound path
 * in Object > Compound Path. Merged into the Object menu by catalog/index.js (`menu: 'object'`, the `sub` names repeat the existing ones).
 *
 * Every entry is ONE command: path.boolean { op }, path.outlineStroke, object.expand (through the EXPAND dialog), path.setFillRule.
 */
import { selectedPaths } from './helpers.js';
import { openExpand } from '../dialogs/expand.js';

const pathfinder = (op) => (app) => app.run('path.boolean', { op });

/** Do all the selected paths use this fill rule? (The check mark of the fill rule entries.) */
const usesRule = (rule) => (app) => {
  const paths = selectedPaths(app);
  return paths.length > 0 && paths.every((p) => p.fillRule === rule);
};
const setRule = (rule) => (app) => app.run('path.setFillRule', { fillRule: rule });

export default {
  menu: 'object',
  entries: [
    { id: 'pathfinder.divide', label: 'Divide', command: 'path.boolean', params: { op: 'divide' }, group: 'pathfinders', sub: 'Pathfinder', order: 640, run: pathfinder('divide') },
    { id: 'pathfinder.trim', label: 'Trim', command: 'path.boolean', params: { op: 'trim' }, group: 'pathfinders', sub: 'Pathfinder', order: 650, run: pathfinder('trim') },
    { id: 'pathfinder.merge', label: 'Merge', command: 'path.boolean', params: { op: 'merge' }, group: 'pathfinders', sub: 'Pathfinder', order: 660, run: pathfinder('merge') },
    { id: 'pathfinder.crop', label: 'Crop', command: 'path.boolean', params: { op: 'crop' }, group: 'pathfinders', sub: 'Pathfinder', order: 670, run: pathfinder('crop') },
    { id: 'pathfinder.outline', label: 'Outline', command: 'path.boolean', params: { op: 'outline' }, group: 'pathfinders', sub: 'Pathfinder', order: 680, run: pathfinder('outline') },
    { id: 'pathfinder.minusBack', label: 'Minus Back', command: 'path.boolean', params: { op: 'minusBack' }, group: 'pathfinders', sub: 'Pathfinder', order: 690, run: pathfinder('minusBack') },

    { id: 'path.outlineStroke', label: 'Outline Stroke', command: 'path.outlineStroke', group: 'path', sub: 'Path', order: 440, run: (app) => app.run('path.outlineStroke', {}) },
    { id: 'object.expand', label: 'Expand…', command: 'object.expand', group: 'shape', order: 301, run: openExpand },

    { id: 'path.fillNonzero', label: 'Non-Zero Fill Rule', command: 'path.setFillRule', params: { fillRule: 'nonzero' }, group: 'fillrule', sub: 'Compound Path', order: 520, checked: usesRule('nonzero'), run: setRule('nonzero') },
    { id: 'path.fillEvenodd', label: 'Even-Odd Fill Rule', command: 'path.setFillRule', params: { fillRule: 'evenodd' }, group: 'fillrule', sub: 'Compound Path', order: 530, checked: usesRule('evenodd'), run: setRule('evenodd') },
  ],
};
