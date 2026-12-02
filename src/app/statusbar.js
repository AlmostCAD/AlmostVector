/**
 * The status bar: where the pointer is (display units, coordinate style of the preferences), what is selected, the words of the
 * active tool, and the zoom: a small field that takes a typed percentage ("250" or "250%": Enter applies it, Escape puts the old one
 * back, something that is not a percentage is refused in words) and, beside it, a button for the list of levels.
 */
import { h, ico, popupMenu, closeMenus, brief } from './dom.js';
import { fmtPointer, selectionSummary } from './format.js';
import { ZOOM_STEPS, zoomText, MIN_ZOOM, MAX_ZOOM } from './view.js';
import { isolatedId } from './isolation.js';

/**
 * What a typed zoom means: { ok: true, zoom } (1 = 100 %), { ok: false, error } in words, or { ok: false, empty: true } for a blank field.
 * "250", "250%", " 12.5 % " are 250 %, 250 %, 12.5 %. Only whole levels between 3 % and 6400 % are allowed.
 */
export function parseZoomText(text) {
  const raw = String(text ?? '').trim();
  if (raw === '') return { ok: false, empty: true };
  const m = /^(\d+(?:\.\d+)?|\.\d+)\s*%?$/.exec(raw);
  if (!m) return { ok: false, error: `"${brief(raw)}" is not a percentage` };
  const pct = Number(m[1]);
  if (pct < MIN_ZOOM * 100 - 1e-9 || pct > MAX_ZOOM * 100 + 1e-9) {
    return { ok: false, error: `${zoomText(pct / 100)} is outside the allowed range: enter a percentage between ${zoomText(MIN_ZOOM)} and ${zoomText(MAX_ZOOM)}` };
  }
  return { ok: true, zoom: pct / 100 };
}

export function createStatusbar(app, host) {
  const coords = h('span.jdv-st-coords', { title: 'Pointer position', 'aria-label': 'Pointer position' });
  const sel = h('span.jdv-st-sel', { 'aria-live': 'polite' });
  const hint = h('span.jdv-st-hint');
  // the zoom: a field to type a percentage into, a button for the list of levels, and (hidden) the readout as plain text
  const zoomInput = h('input.jdv-input', {
    type: 'text', spellcheck: false, autocomplete: 'off', title: 'Zoom level: type a percentage and press Enter', 'aria-label': 'Zoom level',
    style: { width: '58px', minHeight: '20px', height: '20px', padding: '0 6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
  });
  const zoomList = h('button.jdv-iconbtn', { type: 'button', title: 'Zoom levels', 'aria-label': 'Zoom levels' }, ico('chevron-down'));
  const zoomPlain = h('span', { 'aria-hidden': 'true', style: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } });
  const zoom = h('span.jdv-st-zoom', { style: { display: 'inline-flex', alignItems: 'center', gap: '2px', padding: '0', position: 'relative' } }, zoomInput, zoomList, zoomPlain);

  host.append(coords, h('span.jdv-st-sep'), sel, h('span.jdv-st-grow'), hint, h('span.jdv-st-sep'), zoom);

  function showCoords() {
    const p = app.pointer;
    if (!p) {
      coords.textContent = '';
      return;
    }
    const [x, y] = fmtPointer(p.doc, app.activeArtboard(), app.prefs, app.view.zoom);
    coords.textContent = `X: ${x}   Y: ${y}`;
  }
  const showZoom = (force = false) => {
    const text = zoomText(app.view.zoom);
    zoomPlain.textContent = text;
    if (!force && document.activeElement === zoomInput && zoomInput.value !== zoomInput.dataset.shown) return; // somebody is typing here: leave the text alone
    zoomInput.value = text;
    zoomInput.dataset.shown = text; // what the field itself wrote: a different text means somebody typed (the workspace's Undo key looks)
  };
  /** Applies what was typed: the zoom becomes that percentage about the middle of the window, or the old text comes back and the toast says why. */
  const commitZoom = () => {
    const r = parseZoomText(zoomInput.value);
    if (r.ok) app.view.setZoom(r.zoom);
    else if (!r.empty) app.toast(r.error, 'error');
    showZoom(true);
  };
  zoomInput.addEventListener('focus', () => zoomInput.select());
  zoomInput.addEventListener('change', commitZoom);
  zoomInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.stopPropagation();
      commitZoom();
      zoomInput.blur();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      showZoom(true);
      zoomInput.blur();
    }
  });
  const showSelection = () => {
    const summary = selectionSummary(app.doc, app.selection);
    // inside a group the status says so and how to leave (the bar over the drawing has the button)
    sel.textContent = isolatedId(app) ? `${summary ? `${summary}   ` : ''}Isolation: press Esc to leave` : summary;
  };
  const showHint = () => {
    hint.textContent = app.hint;
    hint.title = app.hint;
  };

  zoomList.addEventListener('click', () => {
    const r = zoom.getBoundingClientRect();
    const now = app.view.zoom;
    popupMenu([
      ...[...ZOOM_STEPS].reverse().map((z) => ({ label: zoomText(z), checked: Math.abs(z - now) < z * 0.0005, radio: true, run: () => app.view.setZoom(z) })),
      '-',
      { label: 'Fit Artboard in Window', run: () => app.fitArtboard() },
    ], r.right - 200, r.top, { minWidth: 200, owner: 'zoom' });
    zoomList.blur(); // so Space still pans the drawing
  });

  const offs = [
    app.on('pointer', showCoords),
    app.on('prefs', showCoords),
    app.on('view', () => showZoom()),
    app.on('view', showCoords),
    app.on('selection', showSelection),
    app.on('change', showSelection),
    app.on('session', showSelection),
    app.on('ui', showSelection), // isolation starts and ends with a 'ui' event
    app.on('hint', showHint),
  ];
  showCoords();
  showZoom(true);
  showSelection();
  showHint();
  return {
    destroy() {
      offs.forEach((o) => o());
      for (const c of [...host.children]) c.remove();
    },
  };
}
