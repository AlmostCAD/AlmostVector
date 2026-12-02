/**
 * Cut, Copy and Paste. Copying puts the items in two places:
 *   - app.clipboard, in memory: the copied items as plain JSON, exact (a live rectangle is still a rectangle), one per window;
 *   - the system clipboard (host.clipboardWrite): the same items as an SVG drawing, so they paste into other programs, with the exact
 *     item data of the first place inside it, in a <metadata id="jdvector-items"> element, so they paste back into this program (this
 *     window, another window, after a restart) without losing anything an SVG cannot say.
 *
 * Paste is async and reads in this order:
 *   1. the system clipboard's SVG with our exact data in it  -> those items, exactly;
 *   2. any other SVG there (image/svg+xml, or SVG source as plain text) -> read like a placed SVG file (arcs stay arcs), with what was left out listed;
 *   3. other text there (a sentence copied from a letter)    -> nothing is pasted, and the message says the clipboard holds text, not a drawing:
 *      what was copied last is the system clipboard's, whatever this window copied before;
 *   4. nothing there (empty), or no way to read it           -> what this window copied (the in-memory items).
 * A copy that could not be written to the system clipboard (the warning says so) makes the window's own copy the one to paste: what is on
 * the system clipboard is older, and the warning told the person that this copy lives inside AlmostVector only.
 * With nothing from any of these a message says so. Paste is ONE command (object.add, undo text "Paste"): the copies are moved to where
 * they should land before the command runs, so there is no second step to undo. They land with their middle at the middle of what the
 * window shows; "in place" keeps their coordinates (an SVG from another program: its page's top left on the artboard's top left).
 * Cut is Copy and then ONE command (object.delete, undo text "Cut").
 */
import { cloneJson, walkItems } from '../core/doc/model.js';
import { itemsToSVG } from '../core/io/svg-export.js';
import { importSVG } from '../core/io/svg-import.js';
import { looksLikeSvg } from '../host.js';
import { centeredOn, moveItems } from './placing.js';
import { showProblems } from './dialogs/problems.js';
import { noStop, errorText } from './format.js';

export const CLIP_ID = 'jdvector-items';
const FORMAT = 1;

const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlUnescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const isBox = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite);

/** The SVG for the system clipboard: the items drawn by itemsToSVG, plus `items` and `bounds` exactly, in a <metadata> element. */
export function clipboardSvg(doc, ids, items, bounds) {
  const data = xmlEscape(JSON.stringify({ jdvector: FORMAT, bounds, items }));
  return itemsToSVG(doc, ids).replace(/<svg\b[^>]*>/, (open) => `${open}\n <metadata id="${CLIP_ID}">${data}</metadata>`);
}

/** The exact items in clipboard SVG text that this program wrote: { items, bounds } or null (anything else, damaged data, a newer format). */
export function itemsFromClipboardSvg(text) {
  if (typeof text !== 'string') return null;
  const m = new RegExp(`<metadata id="${CLIP_ID}">([\\s\\S]*?)</metadata>`).exec(text);
  if (!m) return null;
  try {
    const data = JSON.parse(xmlUnescape(m[1]));
    if (!data || data.jdvector !== FORMAT || !Array.isArray(data.items) || !data.items.length) return null;
    return { items: data.items, bounds: isBox(data.bounds) ? data.bounds : null };
  } catch {
    return null;
  }
}

export function createClipboard(app) {
  let pending = null; // the write to the system clipboard that a copy started (a paste right after it waits for it)
  let written = ''; // the SVG text that write carried: the same text coming back is our own copy, and the in-memory items are the exact ones
  let stale = false; // the last copy could not be put on the system clipboard: what is there is OLDER than what this window copied

  /** The selected top-level items in paint order (a selected group counts as one). */
  function selectedItems() {
    const ids = new Set(app.selectedIds());
    const out = [];
    walkItems(app.doc, (item) => {
      if (ids.has(item.id)) {
        out.push(item);
        return 'skip';
      }
      return undefined;
    });
    return out;
  }

  /** Puts the copy on the system clipboard as SVG (best effort: the in-memory copy works without it). */
  function writeSystem(ids, items, bounds) {
    stale = false;
    if (!app.host?.clipboardWrite) return;
    let svg;
    try {
      svg = clipboardSvg(app.doc, ids, items, bounds);
    } catch (err) {
      stale = true;
      app.toast(`Copied inside AlmostVector only: ${noStop(errorText(err))}`, 'warn');
      return;
    }
    written = svg;
    pending = Promise.resolve()
      .then(() => app.host.clipboardWrite({ text: svg, svg }))
      .catch((err) => {
        written = '';
        stale = true;
        app.toast(`Copied inside AlmostVector only: the system clipboard could not be written (${noStop(errorText(err))})`, 'warn');
      });
  }

  function copy() {
    const items = selectedItems();
    if (!items.length) return false;
    const bounds = app.selectionBounds();
    const copies = items.map((it) => cloneJson(it));
    app.clipboard = { items: copies, bounds };
    app.emit('clipboard');
    writeSystem(items.map((it) => it.id), copies, bounds);
    return true;
  }

  function cut() {
    if (!copy()) return false;
    return app.run('object.delete', { ids: app.selectedIds(), label: 'Cut' }).ok;
  }

  /**
   * What the system clipboard holds: { svg } (an SVG drawing: image/svg+xml, or SVG source as text), { text } (any other text), or
   * { empty: true }; null when it cannot be read at all (no clipboard in this host, no permission).
   */
  async function readSystem() {
    if (!app.host?.clipboardRead) return null;
    try {
      const got = await app.host.clipboardRead();
      if (typeof got?.svg === 'string' && got.svg) return { svg: got.svg };
      if (looksLikeSvg(got?.text)) return { svg: got.text };
      const text = typeof got?.text === 'string' ? got.text.trim() : '';
      return text ? { text } : { empty: true };
    } catch {
      return null;
    }
  }

  const viewCenter = () => app.view.toDoc([app.view.w / 2, app.view.h / 2]);

  /** Paste: the copies land with their middle at the middle of what the window shows; inPlace keeps their coordinates. Resolves true when something was pasted. */
  async function paste({ inPlace = false } = {}) {
    if (pending) await pending; // a copy a moment ago is on the system clipboard before we look
    const system = stale && app.clipboard ? null : await readSystem(); // a copy that never reached it: whatever is there is older than ours
    if (system?.text) {
      // somebody copied words (in a letter, an e-mail): that is the last thing copied, and it is not a drawing. The copy made here earlier is not it
      app.toast('The clipboard holds text, not a drawing', 'warn');
      return false;
    }
    const svg = system?.svg || null;
    let exact = null; // { items, bounds } this program wrote
    let foreign = null; // importSVG's answer for an SVG from somewhere else
    if (svg) {
      if (svg === written && app.clipboard) exact = app.clipboard;
      else exact = itemsFromClipboardSvg(svg);
      if (!exact) foreign = importSVG(svg);
    } else if (app.clipboard?.items?.length) {
      exact = app.clipboard;
    }
    if (!exact && !foreign) {
      app.toast('There is nothing to paste. Copy or cut something first', 'warn');
      return false;
    }
    if (foreign && !foreign.items.length) {
      const first = foreign.warnings[0];
      app.toast(`Could not paste: ${noStop(typeof first === 'string' ? first : first?.text || 'the drawing on the clipboard has nothing this program draws')}`, 'error');
      return false;
    }
    let items;
    if (exact) {
      items = exact.items.map((it) => cloneJson(it));
      if (!inPlace && exact.bounds) items = centeredOn(items, viewCenter(), exact.bounds).items;
    } else if (inPlace) {
      const ab = app.baseArtboard();
      items = moveItems(foreign.items, ab.x, ab.y + ab.h - foreign.size.h);
    } else {
      items = centeredOn(foreign.items, viewCenter()).items;
    }
    const r = app.run('object.add', { items, label: 'Paste' });
    if (r.ok && foreign?.warnings.length) showProblems({ title: 'Pasted with warnings', intro: 'The drawing on the clipboard was pasted, but:', items: foreign.warnings }); // not awaited: the drawing is already changed
    return r.ok;
  }

  /** Resolves when the last copy has reached the system clipboard (a paste waits for it by itself; this is for whoever else needs to know). */
  const whenWritten = () => pending || Promise.resolve();

  return { copy, cut, paste, selectedItems, whenWritten };
}
