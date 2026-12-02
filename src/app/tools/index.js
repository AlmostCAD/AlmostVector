/**
 * The tools. Importing this file registers them (each file calls registerTool once); the strip, the key letters and the status
 * bar read the registry (registry.js).
 *
 * Adding a tool (part B): write src/app/tools/<name>.js that calls registerTool({ id, key, icon, title, ... }) (the fields are
 * listed at the top of registry.js) and add ONE import line below. Nothing else in the workspace changes: the strip shows the
 * registered tools, the key letter selects the tool, the pointer events reach its handlers, `drawOverlay` is called on every
 * redraw and `options.build(app)` fills the bar above the drawing. A new icon goes in with registerIcons (icons.js).
 */
import '../toolicons.js'; // the pictures of part B's tools and of the Pathfinder buttons
import './select.js';
import './direct.js';
import './groupselect.js';
import './lasso.js';
import './pen.js';
import './anchor.js';
import './pencil.js';
import './line.js';
import './rect.js';
import './ellipse.js';
import './polygon.js';
import './star.js';
import './scissors.js';
import './eyedropper.js';
import './anchorpoints.js';
import './measure.js';
import './rotate.js';
import './reflect.js';
import './scale.js';
import './shear.js';
import './shapebuilder.js';
import './hand.js';
import './zoom.js';
import './ctrlpatch.js'; // last: hands Ctrl to the selection tools in the drawing tools

export * from './registry.js';
