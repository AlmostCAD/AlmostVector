/**
 * The name and size fields New Document and Document Setup share: a name, a size picked from the shop's list
 * (src/data/artboards.json, grouped Paper / Sheet metal) or typed as Width x Height in any shop notation, and a Swap button.
 *
 *   const f = sizeFields(app, { name, w, h, nameLabel, noun });   f.el goes in a dialog body (noun: what is being named, for the message)
 *   f.read() -> { ok: true, name, w, h } | { ok: false, error }     (inches; the dialog's validate shows `error`)
 *
 * Width and Height are dlgFields (dialogs/fields.js) like the fields of every other dialog: the same words for a bad entry, and nothing
 * beyond MAX_LENGTH (10,000 in) is accepted.
 */
import { h, row } from '../dom.js';
import { dlgField, readFields } from './fields.js';
import { formatLength } from '../../core/units.js';
import artboards from '../../data/artboards.json' with { type: 'json' };

const SAME = 1e-6;

export function sizeFields(app, { name = '', w = 11, h: height = 8.5, nameLabel = 'Name', noun = 'drawing' } = {}) {
  const units = () => app.prefs.units;
  const fmt = (v) => formatLength(v, { units: units() });
  const nameIn = h('input.jdv-input', { type: 'text', value: name, spellcheck: false, 'aria-label': nameLabel });
  const preset = h('select.jdv-input', { 'aria-label': 'Size' },
    ['Paper', 'Sheet metal'].map((g) => h('optgroup', { label: g }, artboards.filter((a) => a.group === g).map((a, i) => h('option', { value: a.name }, `${a.name}  (${fmt(a.w)} x ${fmt(a.h)})`)))),
    h('option', { value: '' }, 'Custom'));
  const wf = dlgField(app, { key: 'w', label: 'Width', kind: 'length', value: w, positive: true, units, onCommit: () => syncPreset() });
  const hf = dlgField(app, { key: 'h', label: 'Height', kind: 'length', value: height, positive: true, units, onCommit: () => syncPreset() });
  const swap = h('button.jdv-btn.small', { type: 'button', title: 'Swap width and height', onclick: () => {
    const a = wf.read();
    const b = hf.read();
    if (Number.isFinite(a) && Number.isFinite(b)) {
      wf.set(b);
      hf.set(a);
      syncPreset();
    }
  } }, 'Swap');

  /** The select follows the numbers: a listed size shows its name (either way round: Letter is also 11 x 8 1/2), anything else says Custom. */
  function syncPreset() {
    const a = wf.read();
    const b = hf.read();
    const hit = artboards.find((p) => (Math.abs(p.w - a) < SAME && Math.abs(p.h - b) < SAME) || (Math.abs(p.h - a) < SAME && Math.abs(p.w - b) < SAME));
    preset.value = hit ? hit.name : '';
  }
  preset.addEventListener('change', () => {
    const p = artboards.find((a) => a.name === preset.value);
    if (!p) return;
    wf.set(p.w);
    hf.set(p.h);
  });
  syncPreset();

  const el = h('div.jdv-form',
    row(nameLabel, nameIn),
    row('Size', preset),
    h('div.jdv-field', h('span', 'Width x Height'), h('div.jdv-inline', wf.nf.el, h('span.jdv-times', 'x'), hf.nf.el, swap), h('small', 'Type sizes the shop way: 3-1/8, 2\'-6", 25mm')));

  return {
    el,
    nameInput: nameIn,
    read() {
      const nm = nameIn.value.trim();
      if (!nm) return { ok: false, error: `Give the ${noun} a name` };
      const r = readFields([wf, hf]);
      if (!r.ok) {
        r.field.nf.input.classList.add('bad');
        return { ok: false, error: r.error };
      }
      return { ok: true, name: nm, w: r.values.w, h: r.values.h };
    },
  };
}
