/**
 * The drawing tabs: one tab per open drawing in the bar under the menu bar (AlmostPDF's file tabs, the same look and keys).
 *
 *   const tabs = createDocTabs(app, el)     fills `el` and keeps it in step with app.drawings (events 'drawings' and 'title')
 *
 * A click brings a tab up; its close button, a middle-click and Ctrl+W close it (a drawing with unsaved changes asks Save / Don't Save /
 * Cancel first); the "+" at the end is File > New. A drawing with unsaved changes shows the dirty dot. A long name is cut with an
 * ellipsis; the tab's tooltip holds the full path (or the name when the drawing was never saved).
 */
import { h, ico } from './dom.js';
import { shortcutLabel } from './keys.js';

export function createDocTabs(app, el) {
  el.setAttribute('role', 'tablist');
  el.setAttribute('aria-label', 'Open drawings');
  let queued = false;

  function build() {
    queued = false;
    const rows = app.drawings.rows();
    el.textContent = '';
    for (const r of rows) {
      const tab = h(`div.jdv-doctab${r.active ? '.active' : ''}`, {
        role: 'tab', 'aria-selected': r.active ? 'true' : 'false', tabindex: r.active ? '0' : '-1', title: r.path || r.name, dataset: { id: r.id },
        onclick: () => app.drawings.activate(r.id),
        onkeydown: (e) => {
          if ((e.key === 'Enter' || e.key === ' ') && e.target === tab) {
            e.preventDefault();
            app.drawings.activate(r.id);
          }
        },
      },
      h('span.jdv-doctab-name', r.name),
      r.dirty ? h('span.jdv-doctab-dirty', { title: 'Unsaved changes', 'aria-label': 'Unsaved changes' }, '●') : null,
      h('button.jdv-doctab-x', {
        type: 'button', tabindex: '-1', title: `Close (${shortcutLabel('ctrl+w')})`, 'aria-label': `Close ${r.name}`,
        onclick: (e) => {
          e.stopPropagation();
          app.drawings.close(r.id);
        },
      }, ico('close')));
      tab.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          app.drawings.close(r.id);
        }
      });
      tab.addEventListener('mousedown', (e) => {
        if (e.button === 1) e.preventDefault(); // no autoscroll on a middle-click
      });
      el.append(tab);
    }
    el.append(h('button.jdv-doctab-add', {
      type: 'button', title: `New drawing (${shortcutLabel('ctrl+n')})`, 'aria-label': 'New drawing', onclick: () => app.files.newDocument(),
    }, ico('plus')));
    el.querySelector('.jdv-doctab.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  const queue = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(build);
  };
  const offs = [app.on('drawings', queue), app.on('title', queue)];
  build();
  return { refresh: build, destroy: () => offs.forEach((o) => o()) };
}
