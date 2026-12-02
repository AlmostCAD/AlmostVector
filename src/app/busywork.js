/**
 * Work that blocks the page for a while (an offset of a big shape, a PNG of a big drawing, a write to disk) with the "busy" message
 * on the screen first: the browser paints only between pieces of script, so the message has to be shown, the page given a moment to
 * draw it, and only then the heavy part started.
 *
 *   const result = await withBusy('Exporting…', async () => { ... })
 *   await painted()                      just the wait
 *   const end = busyAfter('Reading…')    the message only when the wait is longer than 200 ms (a small file never flashes it); end() removes it
 *   await end.whileAsking(() => question())    the message is taken down while a question is on the screen, and comes back after it
 */
import { busy } from './dom.js';

/** Resolves after the browser has drawn a frame (or after 100 ms where it does not draw: a hidden window). */
export const painted = () => new Promise((resolve) => {
  const timer = setTimeout(resolve, 100);
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    clearTimeout(timer);
    resolve();
  }));
});

/**
 * Shows the busy message, lets it be drawn, runs `work()` and removes the message again (also when `work` throws). `minMs` keeps the message
 * up at least that long, so a job that takes a few milliseconds does not flash it.
 */
export async function withBusy(text, work, { minMs = 0 } = {}) {
  const done = busy(text);
  const t0 = Date.now();
  try {
    await painted();
    return await work();
  } finally {
    const left = minMs - (Date.now() - t0);
    if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
    done();
  }
}

/** Shows the busy message only when the work takes longer than `ms`. Returns the function that ends it (see the top of the file for whileAsking). */
export function busyAfter(text, ms = 200) {
  let overlay = null;
  let timer = 0;
  let over = false;
  const arm = () => {
    if (over) return;
    timer = setTimeout(() => {
      overlay = busy(text);
    }, ms);
  };
  const disarm = () => {
    clearTimeout(timer);
    overlay?.();
    overlay = null;
  };
  arm();
  const end = () => {
    over = true;
    disarm();
  };
  end.whileAsking = async (question) => {
    disarm();
    try {
      return await question();
    } finally {
      arm();
    }
  };
  return end;
}
