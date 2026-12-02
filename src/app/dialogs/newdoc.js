/**
 * File > New: asks for the drawing's name and size, resolves { name, w, h } (inches) or null when cancelled.
 */
import { dialog } from '../dom.js';
import { sizeFields } from './size.js';

export async function askNewDocument(app) {
  const f = sizeFields(app, { name: 'Untitled', w: 11, h: 8.5, nameLabel: 'Name' });
  const ok = await dialog({
    title: 'NEW DOCUMENT',
    body: f.el,
    width: 440,
    buttons: [{ label: 'Create', value: true, primary: true }, { label: 'Cancel', value: null }],
    validate: () => {
      const r = f.read();
      return r.ok ? '' : r.error;
    },
  });
  if (!ok) return null;
  const r = f.read();
  return r.ok ? { name: r.name, w: r.w, h: r.h } : null;
}
