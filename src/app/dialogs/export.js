/**
 * File > Export: SVG, DXF, PDF and PNG. Each one asks what it needs to ask (the DXF type and accuracy, the PNG resolution and ground, which
 * artboard when there are several), makes the file with the "Exporting…" message up, and hands it to app.files.exportData, which asks
 * where, writes, and says "<Thing> saved: <path>" (or "Export failed: <message>"). An export is not a Save: the drawing stays as it was.
 *
 *   exportSvg(app) · exportDxf(app) · exportPdf(app) · exportPng(app)       -> true when a file was written
 *
 * The DXF is the file for the plasma table (arcs stay true arcs, src/core/io/dxf-export.js) and after writing it a short report (DXF REPORT)
 * says what is in it. The choices of the DXF and PNG dialogs are remembered between runs (app.recall / app.remember). SVG and PDF have
 * nothing to choose but the artboard, so with one artboard they go straight to the Save dialog. A PDF of an artboard over 200 inches
 * (14,400 points) on a side is written all the same, and a message box says that some PDF readers cannot show pages that large.
 * The PNG dialog starts on the largest of 300 / 150 / 72 pixels per inch that can be made for the artboard (or on what was chosen last,
 * when that fits) and says how many pixels the picture will have.
 */
import { h, dialog, row } from '../dom.js';
import { dlgField, readFields, radio } from './fields.js';
import { withBusy } from '../busywork.js';
import { SVG_FILTER, DXF_FILTER, PDF_FILTER, PNG_FILTER } from '../../host.js';
import { exportSVG } from '../../core/io/svg-export.js';
import { exportPDF } from '../../core/io/pdf-export.js';
import { exportDXF, DXF_PROFILES, DXF_DEFAULTS } from '../../core/io/dxf-export.js';
import { artboardsOf, artboardOf, artboardLabel, exportFileName, idsOnArtboard, docOnArtboard, pngSize, pngProblem, defaultPpi, pdfPageProblem, renderPngBytes, PNG_PRESETS, PNG_LIMITS, dxfSummary } from '../exports.js';
import { fmtLen, noStop, errorText, baseName } from '../format.js';
import { showProblems } from './problems.js';

/** The "Exporting…" message stays up at least this long, so that a small drawing does not make it flash. */
const MIN_BUSY_MS = 250;
const BUTTONS = [{ label: 'Export', value: true, primary: true }, { label: 'Cancel', value: null }];

/**
 * The artboard choice: a row with a list when there are several artboards, nothing to show (and nothing to choose) with one.
 * `hint` is the sentence under the list (what the file will hold), for the file types whose content depends on it.
 */
function artboardRow(app, hint) {
  const boards = artboardsOf(app.doc);
  if (boards.length < 2) return { el: null, id: () => boards[0]?.id, select: null };
  const select = h('select.jdv-input', { 'aria-label': 'Artboard' },
    boards.map((a, i) => h('option', { value: a.id, selected: i === 0 }, artboardLabel(a, app.prefs))));
  return { el: row('Artboard', select, hint), id: () => select.value, select };
}

const ON_ARTBOARD = 'Only the objects that touch this artboard are written. Its bottom-left corner is where the drawing starts (0, 0)';

/** Makes the file with the busy message up. Resolves the data, or null after saying why it failed. */
async function make(app, work) {
  try {
    return await withBusy('Exporting…', work, { minMs: MIN_BUSY_MS });
  } catch (err) {
    app.toast(`Export failed: ${noStop(errorText(err))}`, 'error');
    return null;
  }
}

// ───────────────────────────── SVG and PDF: only the artboard to choose ─────────────────────────────

async function artboardOnly(app, title) {
  const ab = artboardRow(app, ON_ARTBOARD);
  if (!ab.el) return { artboardId: ab.id() };
  const ok = await dialog({ title, body: h('div.jdv-form', ab.el), width: 400, buttons: BUTTONS });
  return ok ? { artboardId: ab.id() } : null;
}

/** `afterSaved(artboardId, path)` runs once the file is written (a notice about the file, which is there all the same). */
async function simpleExport(app, { title, what, ext, filters, build, afterSaved }) {
  const choice = await artboardOnly(app, title);
  if (!choice) return false;
  const doc = app.doc;
  const data = await make(app, () => build(doc, choice.artboardId));
  if (data === null) return false;
  const path = await app.files.exportData({ what, defaultName: exportFileName(app.files.exportName(ext), doc, choice.artboardId), data, filters });
  if (path) await afterSaved?.(choice.artboardId, path);
  return !!path;
}

/** A PDF page over 200 inches (14,400 points) on a side is written, and then the person is told that some readers will not show it. */
async function warnLargePage(app, artboardId, path) {
  const problem = pdfPageProblem(artboardOf(app.doc, artboardId), app.prefs);
  if (problem) await showProblems({ title: 'Exported with warnings', intro: `${baseName(path)} was saved, but:`, items: [problem] });
}

export const exportSvg = (app) => simpleExport(app, { title: 'EXPORT SVG', what: 'SVG drawing', ext: 'svg', filters: [SVG_FILTER], build: (doc, artboardId) => exportSVG(doc, { artboardId, ids: idsOnArtboard(doc, artboardId) }) });
export const exportPdf = (app) => simpleExport(app, { title: 'EXPORT PDF', what: 'PDF file', ext: 'pdf', filters: [PDF_FILTER], build: (doc, artboardId) => exportPDF(docOnArtboard(doc, artboardId), { artboardId }), afterSaved: (artboardId, path) => warnLargePage(app, artboardId, path) });

// ───────────────────────────── DXF ─────────────────────────────

/** The DXF types in the words of the shop; the name is the core's own label (src/data/dxf.json), the sentence under it ours. */
const PROFILE_WORDS = {
  'lines-arcs': 'Every straight piece is a line, every round piece an arc and every whole circle a circle. This is the one most plasma tables want',
  polyline: 'Each outline is one piece with its arcs kept inside it. Whole circles (holes) stay circles',
  lwpolyline: 'The same as Polylines, in the newer DXF 2000 file format. Choose it only if your cutting software asks for it',
};

/** What is in the file (the toast "DXF drawing saved: <path>" already said where it is). */
function dxfReportBody(summary) {
  return h('div.jdv-dlg-text',
    h('div.jdv-reportrows', summary.rows.map(([k, v]) => h('div.jdv-linerow', h('span', k), h('b', v)))),
    summary.notes.length ? h('ul.jdv-sevlist', summary.notes.map((n) => h('li', h('b', `${n.severity}: `), n.text))) : null);
}

export async function exportDxf(app) {
  const mem = app.recall('exportDxf', { profile: DXF_DEFAULTS.profile, tol: DXF_DEFAULTS.tol, gapTol: DXF_DEFAULTS.gapTol });
  const start = DXF_PROFILES.some((p) => p.id === mem.profile) ? mem.profile : DXF_DEFAULTS.profile;
  const types = DXF_PROFILES.map((p) => radio('dxf-type', p.id === start, p.label, p.id, PROFILE_WORDS[p.id] || p.note));
  const tol = dlgField(app, { key: 'tol', label: 'Curve tolerance', noun: 'curve tolerance', kind: 'length', positive: true, value: mem.tol, hint: 'How far a curve may stray from the drawing when it is cut into lines and arcs' });
  const gap = dlgField(app, { key: 'gapTol', label: 'Close gaps under', noun: 'gap limit', kind: 'length', min: 0, value: mem.gapTol, hint: 'An open outline whose two ends are closer than this is closed. Zero leaves every outline as drawn' });
  const ab = artboardRow(app, ON_ARTBOARD);
  const body = h('div.jdv-form',
    h('div.jdv-psec', 'File type'),
    ...types.map((t) => t.el),
    h('div.jdv-psec', 'Accuracy'),
    tol.el,
    gap.el,
    ab.el);

  const ok = await dialog({
    title: 'EXPORT DXF',
    body,
    width: 480,
    buttons: BUTTONS,
    onOpen: (box) => queueMicrotask(() => box.querySelector('input[type=radio]:checked')?.focus()), // the choice, not the first number
    validate: () => {
      const r = readFields([tol, gap]);
      if (!r.ok) {
        r.field.nf.input.classList.add('bad');
        return r.error;
      }
      return '';
    },
  });
  if (!ok) return false;

  const chosen = types.find((t) => t.input.checked)?.input.value || DXF_DEFAULTS.profile;
  const { values } = readFields([tol, gap]);
  app.remember('exportDxf', { profile: chosen, tol: values.tol, gapTol: values.gapTol });
  const doc = app.doc;
  const artboardId = ab.id();
  const out = await make(app, () => exportDXF(doc, { artboardId, profile: chosen, tol: values.tol, gapTol: values.gapTol, ids: idsOnArtboard(doc, artboardId) }));
  if (out === null) return false;
  const path = await app.files.exportData({ what: 'DXF drawing', defaultName: exportFileName(app.files.exportName('dxf'), doc, artboardId), data: out.text, filters: [DXF_FILTER] });
  if (!path) return false;
  await dialog({
    title: 'DXF REPORT',
    body: dxfReportBody(dxfSummary(out.report, { prefs: app.prefs, gapTol: values.gapTol, scoped: artboardsOf(doc).length > 1 })),
    width: 480,
    buttons: [{ label: 'OK', value: true, primary: true }],
  });
  return true;
}

// ───────────────────────────── PNG ─────────────────────────────

export async function exportPng(app) {
  const mem = app.recall('exportPng', { ppi: null, background: 'transparent' });
  const ab = artboardRow(app);
  const boardNow = () => artboardOf(app.doc, ab.id());
  /** What was chosen last time when that picture can be made for this artboard, else the largest of 300 / 150 / 72 that can. */
  const startFor = (board) => (board && Number.isFinite(mem.ppi) && !pngProblem(board, mem.ppi) ? mem.ppi : board ? defaultPpi(board) : 300);
  const isPreset = (ppi) => PNG_PRESETS.some((p) => p.ppi === ppi);
  const start = startFor(boardNow());
  const presets = PNG_PRESETS.map((p) => radio('png-ppi', start === p.ppi, `${p.ppi} pixels per inch (${p.note})`, String(p.ppi)));
  const custom = radio('png-ppi', !isPreset(start), 'Custom', 'custom');
  const ppiField = dlgField(app, { key: 'ppi', label: 'Pixels per inch', noun: 'resolution', kind: 'int', min: 1, max: PNG_LIMITS.ppi, value: isPreset(start) ? 600 : start });
  let chosen = false; // the person picked a resolution: another artboard no longer changes it
  for (const ev of ['pointerdown', 'input']) ppiField.nf.input.addEventListener(ev, () => { custom.input.checked = true; chosen = true; }); // not on focus: see Scale
  for (const r of [...presets, custom]) r.input.addEventListener('change', () => { chosen = true; });
  const clear = radio('png-ground', mem.background !== 'white', 'Transparent', 'transparent');
  const white = radio('png-ground', mem.background === 'white', 'White', 'white');
  const sizeLine = h('small.jdv-sizeline');
  const body = h('div.jdv-form',
    h('div.jdv-psec', 'Resolution'),
    ...presets.map((p) => p.el),
    custom.el,
    h('div.jdv-nested', ppiField.el),
    h('div.jdv-psec', 'Background'),
    clear.el,
    white.el,
    ab.el,
    sizeLine);

  /** The resolution chosen, or NaN while the custom field holds something that is not a number. */
  function currentPpi() {
    const preset = presets.find((p) => p.input.checked);
    if (preset) return Number(preset.input.value);
    const v = ppiField.read();
    return Number.isFinite(v) ? v : NaN;
  }
  const currentBoard = boardNow;
  /** Puts a resolution in the choices: a preset's button, else Custom with the number in its field. */
  function choose(ppi) {
    const preset = presets.find((p) => Number(p.input.value) === ppi);
    if (preset) preset.input.checked = true;
    else {
      custom.input.checked = true;
      ppiField.set(ppi);
    }
  }
  // a different artboard is a different size of picture: until a resolution is picked, the one the dialog starts on follows the artboard
  ab.select?.addEventListener('change', () => {
    if (!chosen) choose(startFor(boardNow()));
  });
  function showSize() {
    const board = currentBoard();
    const ppi = currentPpi();
    if (!board || !Number.isFinite(ppi) || ppi < 1) {
      sizeLine.textContent = '';
      return;
    }
    const { w, h: ht } = pngSize(board, ppi);
    sizeLine.textContent = `The picture will be ${w.toLocaleString('en-US')} x ${ht.toLocaleString('en-US')} pixels (${fmtLen(board.w, app.prefs)} x ${fmtLen(board.h, app.prefs)} at ${ppi} pixels per inch)`;
  }

  const ok = await dialog({
    title: 'EXPORT PNG',
    body,
    width: 480,
    buttons: BUTTONS,
    onOpen: (box) => {
      box.addEventListener('input', showSize);
      box.addEventListener('change', showSize);
      showSize();
      queueMicrotask(() => box.querySelector('input[type=radio]:checked')?.focus());
    },
    validate: () => {
      const preset = presets.find((p) => p.input.checked);
      if (!preset) {
        const r = readFields([ppiField]);
        if (!r.ok) {
          ppiField.nf.input.classList.add('bad');
          return r.error;
        }
      }
      const board = currentBoard();
      return board ? pngProblem(board, currentPpi()) : 'There is no artboard to make a picture of';
    },
  });
  if (!ok) return false;

  const ppi = currentPpi();
  const background = white.input.checked ? 'white' : 'transparent';
  const doc = app.doc;
  const artboardId = ab.id();
  // the resolution is remembered when it is a choice: the one the dialog would have started on anyway follows the artboard next time
  app.remember('exportPng', { ppi: ppi === defaultPpi(artboardOf(doc, artboardId)) ? null : ppi, background });
  const bytes = await make(app, () => renderPngBytes(doc, { artboardId, ppi, background }));
  if (bytes === null) return false;
  const path = await app.files.exportData({ what: 'PNG image', defaultName: exportFileName(app.files.exportName('png'), doc, artboardId), data: bytes, filters: [PNG_FILTER] });
  return !!path;
}
