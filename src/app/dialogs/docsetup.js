/**
 * File > Document Setup: the artboard's name and size (one command, doc.setArtboard: one undo step). The artboard's bottom-left
 * corner stays where it is; nothing drawn moves.
 */
import { dialog } from '../dom.js';
import { sizeFields } from './size.js';

export async function openDocumentSetup(app) {
  const ab = app.baseArtboard();
  const f = sizeFields(app, { name: ab.name, w: ab.w, h: ab.h, nameLabel: 'Artboard name', noun: 'artboard' });
  const ok = await dialog({
    title: 'DOCUMENT SETUP',
    body: f.el,
    width: 440,
    buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: null }],
    validate: () => {
      const r = f.read();
      return r.ok ? '' : r.error;
    },
  });
  if (!ok) return false;
  const r = f.read();
  if (!r.ok) return false;
  const same = r.name === ab.name && Math.abs(r.w - ab.w) < 1e-9 && Math.abs(r.h - ab.h) < 1e-9;
  if (same) return true; // OK on what is there already is no change: no undo step, nothing unsaved
  return app.run('doc.setArtboard', { id: ab.id, name: r.name, w: r.w, h: r.h }).ok;
}
