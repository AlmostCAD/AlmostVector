/**
 * LAYERS: the layers of the drawing, top layer first (the reverse of paint order), each with the objects on it.
 *
 *   row:  eye (show / hide)  lock  [caret]  [color chip | kind icon]  name
 *   - click on a layer = it becomes the active layer (new drawing goes on it); click on an object = select it (Shift or Ctrl
 *     toggles); double-click on a name = rename (Enter keeps, Escape cancels); the color chip opens the color picker
 *     (the color the layer's outlines and selection are drawn in); right-click = Rename, Hide / Show, Lock / Unlock, Delete.
 *   - drag a row onto another to move it: a layer among layers (layer.move), an object onto a layer, a group or beside another
 *     object (object.reorder). A line shows where it will land; one drag is one command (one undo step).
 *   - New Layer / Delete Layer in the foot, buttons with an icon and their words (layer.add / layer.delete: the active layer).
 *   - The tooltips are Title Case; a fold control says "Show Contents" / "Hide Contents" on a layer row and on a group row alike.
 * Every change is a command; the panel only shows what the document says.
 */
import { registerPanel } from './registry.js';
import { h, ico, popupMenu } from '../dom.js';
import { openColorPicker } from '../colorpicker.js';
import { itemLabel } from '../format.js';
import { effectiveFlags } from '../../core/doc/model.js';
import { findById } from '../docindex.js';

const ROW_BUDGET = 1500; // rows drawn at most; a bigger drawing says how many are not listed
const DRAG_PX = 4;
registerPanel({
  id: 'layers',
  title: 'LAYERS',
  order: 30,
  grow: true,
  dock: 'bottom',
  build(app) {
    let shut = new Set(); // layers whose objects are folded away
    let open = new Set(); // groups that are unfolded (groups start folded)
    let renaming = null; // { id, kind } while a name is being typed
    let drag = null;
    let justDragged = false;
    let queued = false;
    let revealNext = false;
    let firstClickOn = null; // the row the first click of a double-click landed on
    let doubleOnOneRow = true; // both clicks of the double-click were on that row (the list may have moved between them)

    const list = h('div.jdv-list.jdv-layers', { role: 'tree', 'aria-label': 'Layers' });
    const mark = h('div.jdv-dropmark', { hidden: true });
    const newBtn = h('button.jdv-btn.small', { type: 'button', 'aria-label': 'New Layer', onclick: () => app.run('layer.add') }, ico('new-layer'), 'New Layer');
    const delBtn = h('button.jdv-btn.small', { type: 'button', 'aria-label': 'Delete Layer', onclick: () => deleteLayer(app.session.activeLayer) }, ico('delete'), 'Delete Layer');
    const foot = h('div.jdv-panel-foot', newBtn, delBtn);
    const el = h('div.jdv-layerspanel', list, foot);

    const deleteLayer = (id) => app.run('layer.delete', { id });

    // ───────────────────────────── building the rows ─────────────────────────────

    const btn = (name, title, onclick, cls = '') => {
      const b = h(`button.jdv-iconbtn.jdv-lbtn${cls}`, { type: 'button', title, 'aria-label': title, tabindex: -1 }, ico(name));
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onclick(e);
      });
      b.addEventListener('dblclick', (e) => e.stopPropagation());
      return b;
    };

    function nameCell(id, kind, text) {
      if (renaming && renaming.id === id) {
        const input = h('input.jdv-input.jdv-lname-edit', { type: 'text', value: text, spellcheck: false, 'aria-label': 'Name' });
        let done = false;
        const finish = (keep) => {
          if (done) return;
          done = true;
          renaming = null;
          const v = input.value.trim();
          if (keep && v && v !== text) {
            if (kind === 'layer') app.run('layer.setProps', { id, name: v });
            else app.run('object.setProps', { id, name: v });
          }
          refresh();
        };
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') finish(true);
          else if (e.key === 'Escape') finish(false);
        });
        input.addEventListener('blur', () => finish(true));
        input.addEventListener('pointerdown', (e) => e.stopPropagation());
        queueMicrotask(() => {
          input.focus();
          input.select();
        });
        return input;
      }
      return h('span.jdv-lname', { title: text }, text);
    }

    /** A double-click renames only when both clicks were on the same row: if the list moved under the pointer in between, it is not a rename. */
    function noteClick(e, id) {
      if (e.detail <= 1) {
        firstClickOn = id;
        doubleOnOneRow = true;
      } else if (firstClickOn !== id) doubleOnOneRow = false;
    }

    function layerRow(layer) {
      const hidden = !layer.visible;
      const active = app.session.activeLayer === layer.id;
      const folded = shut.has(layer.id);
      const row = h('div.jdv-row.jdv-lrow.layer', { role: 'treeitem', dataset: { kind: 'layer', id: layer.id }, class: `jdv-row jdv-lrow layer${active ? ' active' : ''}${hidden ? ' off' : ''}` },
        btn(hidden ? 'eye-off' : 'eye', hidden ? 'Show Layer' : 'Hide Layer', () => app.run('layer.setProps', { id: layer.id, visible: hidden }), hidden ? '' : ' on'),
        btn(layer.locked ? 'lock' : 'unlock', layer.locked ? 'Unlock Layer' : 'Lock Layer', () => app.run('layer.setProps', { id: layer.id, locked: !layer.locked }), layer.locked ? ' on' : ' faint'),
        layer.items.length
          ? btn(folded ? 'chevron-right' : 'chevron-down', folded ? 'Show Contents' : 'Hide Contents', () => { folded ? shut.delete(layer.id) : shut.add(layer.id); refresh(); }, ' caret')
          : h('span.jdv-lbtn.jdv-caret-gap'),
        h('button.jdv-chip', { type: 'button', tabindex: -1, title: 'Layer Color', 'aria-label': 'Layer Color', style: { background: layer.color }, dataset: { color: layer.color },
          onclick: (e) => {
            e.stopPropagation();
            openColorPicker({ anchor: e.currentTarget, color: layer.color, allowNone: false, onCommit: (c) => c && app.run('layer.setProps', { id: layer.id, color: c }) });
          } }),
        nameCell(layer.id, 'layer', layer.name),
        h('span.jdv-lcount', layer.items.length ? String(layer.items.length) : ''));
      row.addEventListener('click', (e) => {
        noteClick(e, layer.id);
        if (justDragged) return;
        app.session.setActiveLayer(layer.id);
        refresh();
      });
      row.addEventListener('dblclick', () => doubleOnOneRow && startRename(layer.id, 'layer'));
      row.addEventListener('contextmenu', (e) => rowMenu(e, 'layer', layer.id));
      return row;
    }

    function itemRow(item, layer, depth, dimmed) {
      const isGroup = item.type === 'group';
      const selected = app.selection.items.includes(item.id);
      const off = dimmed || item.hidden;
      const folded = isGroup && !open.has(item.id);
      const row = h('div.jdv-row.jdv-lrow.item', { role: 'treeitem', dataset: { kind: isGroup ? 'group' : 'path', id: item.id }, class: `jdv-row jdv-lrow item${selected ? ' selected' : ''}${off ? ' off' : ''}${item.locked ? ' islocked' : ''}` },
        btn(item.hidden ? 'eye-off' : 'eye', item.hidden ? 'Show' : 'Hide', () => app.run('object.setProps', { id: item.id, hidden: !item.hidden }), item.hidden ? '' : ' on'),
        btn(item.locked ? 'lock' : 'unlock', item.locked ? 'Unlock' : 'Lock', () => app.run('object.setProps', { id: item.id, locked: !item.locked }), item.locked ? ' on' : ' faint'),
        h('span.jdv-indent', { style: { width: `${depth * 12}px` } }),
        isGroup
          ? btn(folded ? 'chevron-right' : 'chevron-down', folded ? 'Show Contents' : 'Hide Contents', () => { folded ? open.add(item.id) : open.delete(item.id); refresh(); }, ' caret')
          : h('span.jdv-lbtn.jdv-caret-gap'),
        h('span.jdv-lkind', ico(isGroup ? 'folder-group' : 'path')),
        nameCell(item.id, 'item', itemLabel(item)),
        h('span.jdv-lcount', isGroup ? String(item.items.length) : ''));
      row.addEventListener('click', (e) => {
        noteClick(e, item.id);
        if (justDragged) return;
        const flags = effectiveFlags(app.doc, item.id);
        app.session.setActiveLayer(layer.id);
        if (!flags || flags.hidden || flags.locked) {
          refresh();
          return;
        }
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          const now = app.selection.items;
          app.select(now.includes(item.id) ? now.filter((i) => i !== item.id) : [...now, item.id]);
        } else app.select([item.id]);
      });
      row.addEventListener('dblclick', () => doubleOnOneRow && startRename(item.id, 'item'));
      row.addEventListener('contextmenu', (e) => rowMenu(e, isGroup ? 'group' : 'path', item.id));
      return row;
    }

    function refresh() {
      queued = false;
      if (renaming && list.querySelector('.jdv-lname-edit')) return; // do not take the field away while it is being typed in
      const doc = app.doc;
      const rows = [];
      let budget = ROW_BUDGET;
      let skipped = 0;
      const addItems = (items, layer, depth, dimmed) => {
        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i];
          if (budget <= 0) {
            skipped++;
            continue;
          }
          budget--;
          rows.push(itemRow(it, layer, depth, dimmed));
          if (it.type === 'group' && open.has(it.id)) addItems(it.items, layer, depth + 1, dimmed || it.hidden);
        }
      };
      for (let i = doc.layers.length - 1; i >= 0; i--) {
        const layer = doc.layers[i];
        rows.push(layerRow(layer));
        budget--;
        if (!shut.has(layer.id)) addItems(layer.items, layer, 1, !layer.visible);
      }
      if (skipped) rows.push(h('div.jdv-panel-empty', `${skipped} more ${skipped === 1 ? 'object is' : 'objects are'} not listed here.`));
      list.replaceChildren(...rows, mark);
      delBtn.disabled = doc.layers.length <= 1;
      if (revealNext) {
        revealNext = false;
        revealRow(list.querySelector('.jdv-lrow.selected'));
      }
    }

    /** Scrolls the list (and only the list: the panel column around it stays where it is) so that the row can be seen. */
    function revealRow(row) {
      if (!row) return;
      const lr = list.getBoundingClientRect();
      const rr = row.getBoundingClientRect();
      if (rr.top < lr.top) list.scrollTop -= lr.top - rr.top;
      else if (rr.bottom > lr.bottom) list.scrollTop += rr.bottom - lr.bottom;
    }

    function queueRefresh() {
      if (queued) return;
      queued = true;
      queueMicrotask(refresh);
    }

    function startRename(id, kind) {
      renaming = { id, kind };
      refresh();
    }

    function rowMenu(e, kind, id) {
      e.preventDefault();
      e.stopPropagation();
      const doc = app.doc;
      if (kind === 'layer') {
        const layer = doc.layers.find((l) => l.id === id);
        if (!layer) return;
        popupMenu([
          { label: 'Rename', run: () => startRename(id, 'layer') },
          { label: layer.visible ? 'Hide' : 'Show', run: () => app.run('layer.setProps', { id, visible: !layer.visible }) },
          { label: layer.locked ? 'Unlock' : 'Lock', run: () => app.run('layer.setProps', { id, locked: !layer.locked }) },
          '-',
          { label: 'Delete', disabled: doc.layers.length <= 1, run: () => deleteLayer(id) },
        ], e.clientX, e.clientY);
        return;
      }
      const f = findById(doc, id);
      if (!f) return;
      popupMenu([
        { label: 'Rename', run: () => startRename(id, 'item') },
        { label: f.item.hidden ? 'Show' : 'Hide', run: () => app.run('object.setProps', { id, hidden: !f.item.hidden }) },
        { label: f.item.locked ? 'Unlock' : 'Lock', run: () => app.run('object.setProps', { id, locked: !f.item.locked }) },
        '-',
        { label: 'Delete', run: () => app.run('object.delete', { ids: [id] }) },
      ], e.clientX, e.clientY);
    }

    // ───────────────────────────── drag to reorder ─────────────────────────────

    /** Where would a drop at this pointer land? { kind, ...params for the command, line: { top, into } } or null. */
    function dropAt(x, y, d) {
      const target = document.elementFromPoint(x, y)?.closest?.('.jdv-lrow');
      if (!target || !list.contains(target) || target.dataset.id === d.id) return null;
      const doc = app.doc;
      const rect = target.getBoundingClientRect();
      const rel = (y - rect.top) / rect.height;
      const tid = target.dataset.id;
      const tkind = target.dataset.kind;
      if (d.kind === 'layer') {
        if (tkind !== 'layer') return null;
        const layers = doc.layers.filter((l) => l.id !== d.id);
        const ti = layers.findIndex((l) => l.id === tid);
        if (ti < 0) return null;
        const above = rel < 0.5;
        return { cmd: 'layer.move', params: { id: d.id, to: above ? ti + 1 : ti }, line: { row: target, edge: above ? 'top' : 'bottom' } };
      }
      // an object
      if (tkind === 'layer') {
        const layer = doc.layers.find((l) => l.id === tid);
        if (!layer) return null;
        const count = layer.items.filter((i) => i.id !== d.id).length;
        return { cmd: 'object.reorder', params: { id: d.id, parent: tid, index: count }, line: { row: target, into: true } };
      }
      const tf = findById(doc, tid);
      if (!tf) return null;
      if (d.kind === 'group' && (tid === d.id || insideGroup(findById(doc, d.id)?.item, tid))) return null;
      const parentId = (tf.parent || tf.layer).id;
      const siblings = (tf.parent || tf.layer).items.filter((i) => i.id !== d.id);
      const ti = siblings.findIndex((i) => i.id === tid);
      if (tkind === 'group' && rel > 0.25 && rel < 0.75) {
        const inner = tf.item.items.filter((i) => i.id !== d.id).length;
        return { cmd: 'object.reorder', params: { id: d.id, parent: tid, index: inner }, line: { row: target, into: true } };
      }
      const above = rel < 0.5;
      return { cmd: 'object.reorder', params: { id: d.id, parent: parentId, index: above ? ti + 1 : ti }, line: { row: target, edge: above ? 'top' : 'bottom' } };
    }
    const insideGroup = (group, id) => !!group && group.type === 'group' && group.items.some((c) => c.id === id || insideGroup(c, id));

    function showMark(drop) {
      list.querySelectorAll('.jdv-lrow.drop-into').forEach((r) => r.classList.remove('drop-into'));
      if (!drop) {
        mark.hidden = true;
        return;
      }
      const { row, edge, into } = drop.line;
      if (into) {
        row.classList.add('drop-into');
        mark.hidden = true;
        return;
      }
      const lr = list.getBoundingClientRect();
      const rr = row.getBoundingClientRect();
      mark.hidden = false;
      mark.style.top = `${(edge === 'top' ? rr.top : rr.bottom) - lr.top + list.scrollTop - 1}px`;
    }

    list.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || renaming) return;
      const rowEl = e.target.closest('.jdv-lrow');
      if (!rowEl || e.target.closest('button, input')) return;
      drag = { id: rowEl.dataset.id, kind: rowEl.dataset.kind, x: e.clientX, y: e.clientY, active: false, row: rowEl };
      const move = (ev) => {
        if (!drag) return;
        if (!drag.active) {
          if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < DRAG_PX) return;
          drag.active = true;
          drag.row.classList.add('dragging');
          list.classList.add('is-dragging');
        }
        drag.drop = dropAt(ev.clientX, ev.clientY, drag);
        showMark(drag.drop);
      };
      const up = () => {
        document.removeEventListener('pointermove', move, true);
        document.removeEventListener('pointerup', up, true);
        document.removeEventListener('pointercancel', up, true);
        const d = drag;
        drag = null;
        list.classList.remove('is-dragging');
        d?.row.classList.remove('dragging');
        showMark(null);
        if (d?.active) {
          justDragged = true;
          setTimeout(() => { justDragged = false; }, 0);
          if (d.drop) app.run(d.drop.cmd, d.drop.params);
        }
      };
      document.addEventListener('pointermove', move, true);
      document.addEventListener('pointerup', up, true);
      document.addEventListener('pointercancel', up, true);
    });

    // ───────────────────────────── staying in step ─────────────────────────────

    const offs = [
      app.on('change', queueRefresh),
      app.on('session', queueRefresh),
      app.on('selection', () => {
        // open the groups around the selected objects so their rows can be seen
        for (const id of app.selection.items) {
          const f = findById(app.doc, id);
          for (const g of f?.chain || []) open.add(g.id);
          if (f && shut.has(f.layer.id)) shut.delete(f.layer.id);
        }
        revealNext = true;
        queueRefresh();
      }),
    ];
    // each drawing keeps its own folding (drawings.js asks for it when another tab is brought up)
    app.layersFold = {
      get: () => ({ shut: [...shut], open: [...open] }),
      set: (f) => {
        shut = new Set(f?.shut || []);
        open = new Set(f?.open || []);
        queueRefresh();
      },
    };
    refresh();
    return { el, refresh, destroy: () => { offs.forEach((o) => o()); app.layersFold = null; } };
  },
});
