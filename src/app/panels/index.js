/**
 * The panels. Importing this file registers them (each file calls registerPanel once).
 *
 * Adding a panel (part B: Pathfinder): write src/app/panels/<name>.js that calls registerPanel({ id, title, order, build }) (the
 * fields are listed at the top of registry.js) and add ONE import line below. The right column, the collapse chevron, the saved
 * open / shown state and the Window menu entry all come from the registry.
 */
import './properties.js';
import './align.js';
import './info.js';
import './pathfinder.js';
import './layers.js';

export * from './registry.js';
export { createPanelColumn } from './panel.js';
