/**
 * Object menu, part B: Transform (Move, Rotate, Reflect, Scale, Shear, Transform Again, Transform Each), Offset Path in the Path submenu, and the Pathfinder
 * submenu (the same four commands as the Pathfinder panel). Merged into the Object menu by catalog/index.js; the entries of object.js
 * repeat the `sub` names ('Path') they share.
 *
 * Move, Rotate, Reflect, Scale and Shear open a dialog and run ONE object.transform (src/app/dialogs/transform.js), Transform Each ONE object.transformEach
 * (dialogs/transformeach.js); Enter does what Ctrl+Shift+M does (the Selection tool: something is selected, the Move window opens); Offset Path opens its
 * dialog (dialogs/offset.js) and runs ONE path.offset; the Pathfinder entries run ONE path.boolean each. Average… (dialogs/average.js)
 * and Join and Average sit beside Join in the same Path submenu.
 */
import { hasSelection, openPathSelected, anchorsSelected } from './helpers.js';
import { openMove, openRotate, openReflect, openScale, openShear, transformAgain } from '../dialogs/transform.js';
import { openTransformEach } from '../dialogs/transformeach.js';
import { openOffsetPath } from '../dialogs/offset.js';
import { openAverage, selectedPointCount } from '../dialogs/average.js';

/** Join and Average, like Join, works on the selected end points when there are some, else on the selected open paths. */
const joinAverage = (app) => app.run('path.joinAverage', anchorsSelected(app) ? { anchors: app.selection.anchors } : {});

const pathfinder = (op) => (app) => app.run('path.boolean', { op });

export default {
  menu: 'object',
  entries: [
    { id: 'object.move', label: 'Move…', shortcut: 'Ctrl+Shift+M', alsoKeys: ['Enter'], command: 'object.transform', group: 'transform', sub: 'Transform', order: 250, run: openMove },
    { id: 'object.rotate', label: 'Rotate…', command: 'object.transform', group: 'transform', sub: 'Transform', order: 255, run: openRotate },
    { id: 'object.reflect', label: 'Reflect…', command: 'object.transform', group: 'transform', sub: 'Transform', order: 260, run: openReflect },
    { id: 'object.scale', label: 'Scale…', command: 'object.transform', group: 'transform', sub: 'Transform', order: 265, run: openScale },
    { id: 'object.shear', label: 'Shear…', command: 'object.transform', group: 'transform', sub: 'Transform', order: 267, run: openShear },
    { id: 'object.transformAgain', label: 'Transform Again', shortcut: 'Ctrl+D', group: 'transform-again', sub: 'Transform', order: 270, enabled: (app) => hasSelection(app) && !!app.lastTransform, run: transformAgain },
    { id: 'object.transformEach', label: 'Transform Each…', shortcut: 'Ctrl+Alt+Shift+D', command: 'object.transformEach', group: 'transform-again', sub: 'Transform', order: 275, run: openTransformEach },

    { id: 'path.average', label: 'Average…', shortcut: 'Ctrl+Alt+J', command: 'path.average', group: 'path', sub: 'Path', order: 402, enabled: (app) => selectedPointCount(app) >= 2, run: openAverage },
    { id: 'path.joinAverage', label: 'Join and Average', shortcut: 'Ctrl+Alt+Shift+J', command: 'path.joinAverage', group: 'path', sub: 'Path', order: 404, enabled: openPathSelected, run: joinAverage },

    { id: 'path.offset', label: 'Offset Path…', command: 'path.offset', group: 'path', sub: 'Path', order: 430, run: openOffsetPath },

    { id: 'pathfinder.unite', label: 'Unite', command: 'path.boolean', params: { op: 'unite' }, group: 'pathfinder', sub: 'Pathfinder', order: 600, run: pathfinder('unite') },
    { id: 'pathfinder.minusFront', label: 'Minus Front', command: 'path.boolean', params: { op: 'minusFront' }, group: 'pathfinder', sub: 'Pathfinder', order: 610, run: pathfinder('minusFront') },
    { id: 'pathfinder.intersect', label: 'Intersect', command: 'path.boolean', params: { op: 'intersect' }, group: 'pathfinder', sub: 'Pathfinder', order: 620, run: pathfinder('intersect') },
    { id: 'pathfinder.exclude', label: 'Exclude', command: 'path.boolean', params: { op: 'exclude' }, group: 'pathfinder', sub: 'Pathfinder', order: 630, run: pathfinder('exclude') },
  ],
};
