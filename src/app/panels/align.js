/**
 * ALIGN: six align buttons, six distribute buttons and two spacing buttons, with the "Align To" choice (Selection, Artboard, Key
 * Object). Every button is ONE command (object.align / object.distribute). A button is greyed out when the command could not do
 * anything with what is selected (the same counts the commands refuse with).
 *
 * Key Object: pick "Key Object", select two or more objects, then click the one that must stay where it is (the Selection tool
 * marks it with a thick outline). Spacing to a key object needs the Gap.
 */
import { registerPanel } from './registry.js';
import { h, ico, brief, lengthTooLarge } from '../dom.js';
import { parseLength, MAX_LENGTH } from '../../core/units.js';
import { findById } from '../docindex.js';
import { itemLabel } from '../format.js';

const ALIGN = [
  ['left', 'align-left', 'Align Left'], ['hcenter', 'align-hcenter', 'Align Horizontal Centers'], ['right', 'align-right', 'Align Right'],
  ['top', 'align-top', 'Align Top'], ['vcenter', 'align-vcenter', 'Align Vertical Centers'], ['bottom', 'align-bottom', 'Align Bottom'],
];
const DISTRIBUTE = [
  ['left', 'distribute-left', 'Distribute Left Edges'], ['hcenter', 'distribute-hcenter', 'Distribute Horizontal Centers'], ['right', 'distribute-right', 'Distribute Right Edges'],
  ['top', 'distribute-top', 'Distribute Top Edges'], ['vcenter', 'distribute-vcenter', 'Distribute Vertical Centers'], ['bottom', 'distribute-bottom', 'Distribute Bottom Edges'],
];
const SPACING = [['hspace', 'distribute-hspace', 'Distribute Horizontal Spacing'], ['vspace', 'distribute-vspace', 'Distribute Vertical Spacing']];
const TO = [['selection', 'Selection'], ['artboard', 'Artboard'], ['key', 'Key Object']];

registerPanel({
  id: 'align',
  title: 'ALIGN',
  order: 20,
  build(app) {
    const toSel = h('select.jdv-input', { 'aria-label': 'Align To' }, TO.map(([v, label]) => h('option', { value: v }, label)));
    toSel.addEventListener('change', () => app.setAlignTo(toSel.value));
    const gap = h('input.jdv-input', { type: 'text', spellcheck: false, autocomplete: 'off', placeholder: 'Equal', title: 'Space left between objects, typed like any length (blank = equal spacing)', 'aria-label': 'Gap' });
    const note = h('div.jdv-note');

    const buttons = [];
    const mk = (kind, how, name, title) => {
      const b = h('button.jdv-iconbtn', { type: 'button', title, 'aria-label': title, dataset: { kind, how } }, ico(name));
      b.addEventListener('click', () => go(kind, how));
      buttons.push({ b, kind, how });
      return b;
    };
    const group = (list, kind) => h('div.jdv-srow', list.map(([how, name, title]) => mk(kind, how, name, title)));
    const el = h('div.jdv-align',
      h('div.jdv-prow', h('span.jdv-plabel', 'Align To'), toSel),
      h('div.jdv-psec', 'Align Objects'),
      h('div.jdv-align-btns', group(ALIGN.slice(0, 3), 'align'), group(ALIGN.slice(3), 'align')),
      h('div.jdv-psec', 'Distribute Objects'),
      h('div.jdv-align-btns', group(DISTRIBUTE.slice(0, 3), 'distribute'), group(DISTRIBUTE.slice(3), 'distribute')),
      h('div.jdv-psec', 'Distribute Spacing'),
      h('div.jdv-align-btns', group(SPACING, 'distribute'), h('label.jdv-align-gap', h('span.jdv-plabel', 'Gap'), gap)),
      note);

    /** Params shared by both commands for this moment: the ids, and where to align to. */
    function base() {
      return { ids: app.selectedIds(), to: app.alignTo, ...(app.alignTo === 'key' ? { key: app.alignKey } : {}) };
    }

    /** The gap typed in the field, in inches: null = blank, NaN = not usable (gapProblem says why). */
    function gapValue() {
      const raw = gap.value.trim();
      if (raw === '') return null;
      const n = parseLength(raw, { units: app.prefs.units });
      return Number.isFinite(n) && n >= 0 && n <= MAX_LENGTH ? n : NaN;
    }

    /** Why the typed gap cannot be used, in words ('' when it can, or the field is blank). */
    function gapProblem() {
      const raw = gap.value.trim();
      if (raw === '') return '';
      const n = parseLength(raw, { units: app.prefs.units });
      if (Number.isFinite(n) && n > MAX_LENGTH) return `"${brief(raw)}" is too large: ${lengthTooLarge('length', app.prefs.units)}`;
      return Number.isFinite(n) && n >= 0 ? '' : `"${brief(raw)}" is not a length of zero or more`;
    }

    function go(kind, how) {
      const params = { ...base(), how };
      if (kind === 'distribute' && (how === 'hspace' || how === 'vspace')) {
        const g = gapValue();
        if (Number.isNaN(g)) {
          app.toast(gapProblem(), 'error');
          return;
        }
        if (g !== null) params.gap = g;
      }
      app.run(kind === 'align' ? 'object.align' : 'object.distribute', params);
    }

    /** Can this button do something with what is selected right now? Mirrors the counts the commands refuse with. */
    function usable(kind, how) {
      const n = app.selectedIds().length;
      const to = app.alignTo;
      if (to === 'key' && !(app.alignKey && app.selectedIds().includes(app.alignKey))) return false;
      if (kind === 'align') return to === 'artboard' ? n >= 1 : n >= 2;
      const spacing = how === 'hspace' || how === 'vspace';
      const g = gapValue();
      if (to === 'key') return spacing && g !== null && !Number.isNaN(g) && n >= 2;
      if (spacing && g !== null && !Number.isNaN(g)) return n >= 2;
      return n >= 3;
    }

    function refresh() {
      toSel.value = app.alignTo;
      for (const { b, kind, how } of buttons) b.disabled = !usable(kind, how);
      if (app.alignTo === 'key') {
        const f = app.alignKey ? findById(app.doc, app.alignKey) : null;
        const n = app.selectedIds().length;
        note.textContent = f && n >= 2 ? `Key object: ${itemLabel(f.item)}. It stays where it is.` : 'Select two or more objects, then click the one that must stay where it is.';
      } else if (app.alignTo === 'artboard') note.textContent = 'Objects are lined up on the artboard.';
      else note.textContent = 'Objects are lined up with each other.';
    }
    gap.addEventListener('input', refresh);
    gap.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') gap.blur();
    });
    const offs = ['selection', 'change', 'session', 'ui', 'prefs'].map((t) => app.on(t, refresh));
    refresh();
    return { el, refresh, destroy: () => offs.forEach((o) => o()) };
  },
});
