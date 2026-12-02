/**
 * A list of what was wrong or odd in a file that still opened. Each line starts with its severity word: Error, Warning or Note.
 * Part B uses it for SVG and DXF files as well: showProblems({ title, intro, items }).
 */
import { dialog, h } from '../dom.js';

/** items: strings (read as Warning) or { severity: 'Error' | 'Warning' | 'Note', text }. */
export function showProblems({ title = 'Opened with warnings', intro = '', items = [] } = {}) {
  const lines = items.map((p) => (typeof p === 'string' ? { severity: 'Warning', text: p } : { severity: p.severity || 'Warning', text: String(p.text ?? '') }));
  const body = h('div.jdv-dlg-text',
    intro ? h('p.jdv-dlg-text', intro) : null,
    h('ul.jdv-sevlist', lines.map((p) => h('li', h('b', `${p.severity}: `), p.text))));
  return dialog({ title, body, width: 520, buttons: [{ label: 'OK', value: true, primary: true }] });
}
