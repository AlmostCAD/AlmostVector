// L2 · The undo / redo stack. Pure bookkeeping: the engine pushes one step per command that changed the document, and
// asks which step to undo or redo. A step is whatever the engine stores in it (the documents before and after, the
// selections, the label, the journal entry); the history only adds the position, the limit and the "saved" mark.

/**
 * A history with room for `limit` steps (default 500; the oldest steps fall off the far end).
 * Positions count applied steps: 0 = nothing done yet, `size` = everything done.
 */
export function createHistory({ limit = 500 } = {}) {
  if (!(Number.isInteger(limit) && limit >= 1)) throw new RangeError('The history limit must be a whole number, 1 or more');
  let steps = [];
  let pos = 0; // number of applied steps
  let saved = 0; // position at the last save; null when that position is no longer reachable
  let base = 0; // how many steps have gone from the old end (limit) or been forgotten (clear): a mark made before that no longer holds

  /** Where a mark sits now (the number of steps applied at the time it was made), or -1 when its place is gone. */
  const placeOf = (mark) => {
    if (!mark || typeof mark !== 'object') return -1;
    if (mark.step === null) return mark.base === base ? 0 : -1; // made before any step: the start, unless steps fell off since
    const i = steps.indexOf(mark.step);
    return i < 0 ? -1 : i + 1;
  };

  return {
    /** Records a new step after the current position; steps that were undone (the redo tail) are discarded. */
    push(step) {
      if (saved !== null && saved > pos) saved = null; // the saved state was in the discarded tail
      steps = steps.slice(0, pos);
      steps.push(step);
      pos = steps.length;
      if (steps.length > limit) {
        const drop = steps.length - limit;
        steps = steps.slice(drop);
        pos -= drop;
        base += drop;
        if (saved !== null) saved = saved - drop >= 0 ? saved - drop : null;
      }
      return step;
    },
    /** Moves one step back and returns the step that was undone, or null when there is none. */
    undo() {
      if (pos === 0) return null;
      pos -= 1;
      return steps[pos];
    },
    /** Moves one step forward and returns the step that was redone, or null when there is none. */
    redo() {
      if (pos >= steps.length) return null;
      pos += 1;
      return steps[pos - 1];
    },
    canUndo: () => pos > 0,
    canRedo: () => pos < steps.length,
    /** The step undo would undo, or null. */
    nextUndo: () => (pos > 0 ? steps[pos - 1] : null),
    /** The step redo would redo, or null. */
    nextRedo: () => (pos < steps.length ? steps[pos] : null),
    /** The applied steps, oldest first (a new array). */
    applied: () => steps.slice(0, pos),
    /** Number of applied steps. */
    get position() {
      return pos;
    },
    /** Number of steps held (applied and undone). */
    get size() {
      return steps.length;
    },
    /** Remembers the current position as the saved one. */
    markSaved() {
      saved = pos;
    },
    /** True when the position is not the saved one (a state that fell off the history can never be saved again by undo). */
    get dirty() {
      return saved === null || saved !== pos;
    },
    /** Forgets every step. The current state becomes position 0, and counts as the saved state only if it was saved. */
    clear() {
      const wasClean = saved !== null && saved === pos;
      base += steps.length + 1;
      steps = [];
      pos = 0;
      saved = wasClean ? 0 : null;
    },
    /** A mark for the current position (an opaque frozen value). since() and rollback() take it back later. */
    mark() {
      return Object.freeze({ step: pos > 0 ? steps[pos - 1] : null, base });
    },
    /** How many applied steps lie after the mark (0 = nothing was done since); -1 when the mark can no longer be reached: it is not one of ours, the steps up to it were undone, or they fell off the history. */
    since(mark) {
      const at = placeOf(mark);
      return at < 0 || at > pos ? -1 : pos - at;
    },
    /**
     * Goes back to the mark and drops every step after it, the undone ones too (nothing can be redone afterwards). Returns the
     * steps that were applied after the mark, newest first (an empty array when there were none), or null, changing nothing,
     * when the mark cannot be reached. A saved state after the mark is gone with them: dirty tells it.
     */
    rollback(mark) {
      const at = placeOf(mark);
      if (at < 0 || at > pos) return null;
      const dropped = steps.slice(at, pos).reverse();
      steps = steps.slice(0, at);
      pos = at;
      if (saved !== null && saved > at) saved = null;
      return dropped;
    },
  };
}
