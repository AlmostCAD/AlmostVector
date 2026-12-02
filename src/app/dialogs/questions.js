/**
 * The question dialogs (titles in sentence case, as every question box in the family): the unsaved-changes question and the
 * start-up recovery question.
 */
import { dialog, h, fmtDate } from '../dom.js';

/** "Save changes to bracket.jdv?" -> 'save' | 'discard' | null (Cancel, Esc or the X). */
export function askUnsavedChanges(name) {
  return dialog({
    title: 'Unsaved changes',
    body: h('div.jdv-dlg-text', `Save changes to ${name}?`),
    buttons: [{ label: 'Save', value: 'save', primary: true }, { label: "Don't Save", value: 'discard' }, { label: 'Cancel', value: null }],
  });
}

/** A copy autosaved before the program stopped: 'recover' | 'discard' | null (closed: ask again next time). */
export function askRecover(entry) {
  const when = fmtDate(entry.time);
  return dialog({
    title: 'Recover unsaved work',
    body: h('div.jdv-dlg-text',
      `AlmostVector found a copy of "${entry.name}" that was not saved${when ? ` (autosaved ${when})` : ''}. Open it?\n\nChoose Discard to delete that copy. Closing this window keeps it for next time.`),
    buttons: [{ label: 'Recover', value: 'recover', primary: true }, { label: 'Discard', value: 'discard', danger: true }],
  });
}
