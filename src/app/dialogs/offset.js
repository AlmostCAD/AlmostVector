/**
 * Object > Path > Offset Path…: a new outline a set distance from the selected paths (positive grows the shape, negative shrinks it),
 * with the corners Round, Miter or Bevel and, for Miter, a limit. The result is ONE `path.offset` (one undo step) and a circle stays
 * made of true arcs (the geometry is src/core/geom/offset.js).
 *
 * Preview: while the dialog is open the canvas shows what OK would make. It is a dry run of the very command (src/app/dryrun.js), drawn
 * through app.setPreview({ extra }), so the picture can not differ from the result. Offsetting is slow on a shape with thousands of
 * segments (the core's notes: 1,000 segments 0.35 s, 4,000 about 2 s, in the page's thread), so:
 *   - up to BUSY_AT segments the preview follows the typing quickly;
 *   - from there the preview waits for the person to stop typing, and a "busy" message covers the wait;
 *   - above NO_PREVIEW_AT segments there is no preview (Preview is off and says why); OK still does it, with the busy message.
 * A refusal (nothing would be left, a distance of zero ...) is shown in plain words on the dialog's error line and the dialog stays open.
 */
import { h, dialog, row, check, busy, dialogError } from '../dom.js';
import { dlgField, readFields } from './fields.js';
import { dryRun } from '../dryrun.js';
import { findById } from '../docindex.js';
import { selectedPaths } from '../catalog/helpers.js';
import { painted } from '../busywork.js';

export const JOIN_CHOICES = [['round', 'Round'], ['miter', 'Miter'], ['bevel', 'Bevel']];
export const OFFSET_DEFAULTS = Object.freeze({ d: 0.125, join: 'round', miter: 4 });
/** Segments from which the busy message is shown, and above which there is no preview. */
export const BUSY_AT = 300;
export const NO_PREVIEW_AT = 3000;
const MIN_BUSY_MS = 300; // a busy message that is up for a blink looks like a flicker

/** How much work the selected paths are: the number of segments in all of them. */
export function weightOf(app) {
  let n = 0;
  for (const p of selectedPaths(app)) for (const sp of p.subpaths) n += sp.segs.length;
  return n;
}

/** The new paths a dry run made, as the preview's `extra` list. */
function previewOfRun(run) {
  const out = [];
  for (const id of run.result?.selection?.items || []) {
    const f = findById(run.doc, id);
    if (f) out.push({ item: f.item, layer: f.layer });
  }
  return out;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function openOffsetPath(app) {
  if (!selectedPaths(app).length) {
    app.toast('Select the paths to offset first', 'warn');
    return false;
  }
  const mem = app.recall('offset', OFFSET_DEFAULTS);
  const weight = weightOf(app);
  const big = weight > BUSY_AT;
  const noPreview = weight > NO_PREVIEW_AT;

  const df = dlgField(app, { key: 'd', label: 'Offset', noun: 'offset', kind: 'length', value: mem.d, hint: 'A positive distance grows the shape, a negative one shrinks it' });
  const join = h('select.jdv-input', { 'aria-label': 'Joins', title: 'The shape of the corners of the new outline' },
    JOIN_CHOICES.map(([v, label]) => h('option', { value: v, selected: v === mem.join }, label)));
  const mf = dlgField(app, { key: 'miter', label: 'Miter limit', noun: 'miter limit', kind: 'number', value: mem.miter, min: 1, title: 'How far a sharp corner may stick out before it is cut off, in distances', hint: 'Used by Miter joins only' });
  const preview = check('Preview', !noPreview, noPreview ? 'Too many segments to preview' : 'Show the new outline on the drawing while this window is open');
  preview.input.disabled = noPreview;
  const body = h('div.jdv-form',
    df.el,
    row('Joins', join),
    mf.el,
    preview.el,
    noPreview ? h('small', `This shape has ${weight.toLocaleString('en-US')} segments, so there is no preview. OK still offsets it`) : big ? h('small', 'This is a big shape: the preview waits until you stop typing') : null);
  const syncMiter = () => { mf.nf.input.disabled = join.value !== 'miter'; };
  syncMiter();

  let box = null;
  let token = 0; // a preview that was asked for before the last change is dropped
  let timer = 0;
  let closed = false;
  let committed = false;
  let working = false;

  /** The numbers as the command wants them, or a sentence saying what is wrong (`mark`: the field that is wrong gets the red border). */
  function read({ mark = false } = {}) {
    const fields = [df, ...(join.value === 'miter' ? [mf] : [])];
    const r = readFields(fields);
    if (!r.ok) {
      if (mark) r.field.nf.input.classList.add('bad');
      return r;
    }
    const d = r.values.d;
    if (d === 0) return { ok: false, error: 'An offset of zero changes nothing. Give a distance above zero to grow the shape, or below zero to shrink it' };
    return { ok: true, params: { ids: app.selectedIds(), d, join: join.value, ...(join.value === 'miter' ? { miter: r.values.miter } : {}) } };
  }

  const clearPreview = () => {
    app.setPreview(null);
    app.requestRender();
  };

  /** Shows what OK would make (after a short pause in the typing); nothing for numbers that are not there yet. */
  function refreshPreview() {
    clearTimeout(timer);
    const mine = ++token;
    if (closed || !preview.input.checked || noPreview) {
      clearPreview();
      return;
    }
    const r = read();
    if (!r.ok) {
      clearPreview(); // half typed numbers: say nothing until OK, show nothing
      return;
    }
    timer = setTimeout(async () => {
      const done = big ? busy('Working out the offset…') : null;
      try {
        if (big) await painted();
        const run = dryRun(app, 'path.offset', r.params);
        if (mine !== token || closed) return;
        if (!run.ok) {
          clearPreview();
          if (box) dialogError(box, run.error);
          return;
        }
        const extra = previewOfRun(run);
        app.setPreview(extra.length ? { extra } : null);
        app.requestRender();
      } finally {
        done?.();
      }
    }, big ? 400 : 120);
  }

  for (const f of [df, mf]) f.nf.input.addEventListener('input', refreshPreview);
  join.addEventListener('change', () => {
    syncMiter();
    if (box) dialogError(box, '');
    refreshPreview();
  });
  preview.input.addEventListener('change', refreshPreview);

  /**
   * OK: the command runs here, with the busy message for a big shape, before the dialog closes: a refusal then stays on the dialog's
   * error line. The dialog finishes the usual way, by its own button click once the command has run (committed).
   */
  function hookOk(dlg) {
    dlg.addEventListener('click', async (e) => {
      const btn = e.target.closest?.('.jdv-btn.primary');
      if (!btn || committed || working) return;
      e.stopPropagation();
      e.preventDefault();
      const r = read({ mark: true });
      if (!r.ok) {
        dialogError(dlg, r.error);
        return;
      }
      working = true;
      clearTimeout(timer);
      token++;
      const done = big ? busy('Working out the offset…') : null;
      try {
        if (big) await painted();
        const t0 = Date.now();
        const res = app.run('path.offset', r.params, { quiet: true });
        if (big && Date.now() - t0 < MIN_BUSY_MS) await wait(MIN_BUSY_MS - (Date.now() - t0));
        if (!res.ok) {
          dialogError(dlg, res.error);
          return;
        }
        app.remember('offset', { d: r.params.d, join: r.params.join, miter: r.params.miter ?? mem.miter });
        committed = true;
      } finally {
        done?.();
        working = false;
      }
      btn.click();
    }, true);
  }

  const ok = await dialog({
    title: 'OFFSET PATH',
    body,
    width: 400,
    buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: null }],
    validate: () => (committed ? '' : 'Working…'), // the click is answered above (hookOk); this only lets the finished one through
    onOpen: (dlg) => {
      box = dlg;
      hookOk(dlg);
      refreshPreview();
    },
  });
  closed = true;
  clearTimeout(timer);
  token++;
  clearPreview();
  return !!ok;
}
