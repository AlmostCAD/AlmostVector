/**
 * Help's "Show me" and F1 (AlmostCAD suite 0.34.0), for every page of the suite (AlmostPDF, AlmostTakeoff, AlmostCAD):
 * pointAt() rings a real button in orange with a callout beside it (what to do with it) until it is clicked, Esc is
 * pressed or a few seconds pass; hoverTracker() keeps what the pointer is over (a [data-cmd] button, a [data-group]
 * ribbon group), so F1 opens the Help page about it. Self-contained: no kit styles needed (the theme's colours where
 * the page has them).
 */

const RING_MS = 8000;
const ORANGE = 'var(--orange, #f08a24)'; // the theme's orange (the suite's pages all define it)
let current = null;

/** Takes a ring down (the one showing, or none). */
export function clearPoint() {
  if (!current) return;
  const c = current;
  current = null;
  cancelAnimationFrame(c.raf);
  clearTimeout(c.timer);
  c.ring.remove();
  c.tip.remove();
  for (const [t, ev, f, o] of c.off) t.removeEventListener(ev, f, o);
}

const visible = (el) => {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const s = getComputedStyle(el);
  return s.visibility !== 'hidden' && s.display !== 'none';
};

/** The first element of `selector` that shows on screen, or null. */
export function findShown(selector, root = document) {
  for (const el of root.querySelectorAll(selector)) if (visible(el)) return el;
  return null;
}

/**
 * Rings `el` with a callout: { title, text } (text = what to do). -> { ok: true } or { ok: false, reason } when the
 * element is not on screen.
 */
export function pointAt(el, { title = '', text = '', ms = RING_MS } = {}) {
  clearPoint();
  if (!visible(el)) return { ok: false, reason: 'That button is not on screen right now' };
  el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  const doc = el.ownerDocument;
  const ring = doc.createElement('div');
  ring.setAttribute('aria-hidden', 'true');
  Object.assign(ring.style, {
    position: 'fixed', zIndex: '2147483646', pointerEvents: 'none', border: `3px solid ${ORANGE}`, borderRadius: '6px',
    boxShadow: `0 0 0 4px color-mix(in srgb, ${ORANGE} 30%, transparent), 0 0 18px 2px color-mix(in srgb, ${ORANGE} 55%, transparent)`,
    transition: 'opacity .25s', animation: 'almost-showme 1.1s ease-in-out infinite',
  });
  const tip = doc.createElement('div');
  tip.setAttribute('role', 'status');
  Object.assign(tip.style, {
    position: 'fixed', zIndex: '2147483647', maxWidth: '300px', padding: '8px 10px', borderRadius: '5px',
    background: 'var(--panel-solid, #0b0f16)', color: 'var(--text, #e3e9f1)', border: `1px solid ${ORANGE}`,
    borderLeft: `4px solid ${ORANGE}`, boxShadow: 'var(--shadow, 0 6px 24px rgba(0,0,0,.6))',
    font: '400 12px/1.4 "Segoe UI", system-ui, sans-serif', pointerEvents: 'none',
  });
  if (title) { const b = doc.createElement('b'); b.textContent = title; b.style.display = 'block'; tip.append(b); }
  if (text) { const s = doc.createElement('span'); s.textContent = text; tip.append(s); }
  if (!doc.getElementById('almost-showme-kf')) {
    const st = doc.createElement('style');
    st.id = 'almost-showme-kf';
    st.textContent = '@keyframes almost-showme { 50% { transform: scale(1.06); } }';
    doc.head.append(st);
  }
  doc.body.append(ring, tip);
  const c = { el, ring, tip, raf: 0, timer: 0, off: [] };
  current = c;
  const place = () => {
    if (current !== c) return;
    if (!el.isConnected) { clearPoint(); return; }
    const r = el.getBoundingClientRect();
    const pad = 4;
    Object.assign(ring.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    const vw = doc.documentElement.clientWidth, vh = doc.documentElement.clientHeight;
    let x = Math.min(Math.max(8, r.left), vw - tw - 8);
    let y = r.bottom + 12;
    if (y + th > vh - 8) y = Math.max(8, r.top - th - 12);
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
    c.raf = requestAnimationFrame(place);
  };
  place();
  const end = () => clearPoint();
  const onKey = (e) => { if (e.key === 'Escape') end(); };
  for (const [t, ev, f, o] of [[doc, 'pointerdown', end, true], [doc, 'keydown', onKey, true]]) { t.addEventListener(ev, f, o); c.off.push([t, ev, f, o]); }
  c.timer = setTimeout(end, ms);
  return { ok: true };
}

/**
 * Keeps what the pointer is over: -> get() = { id, label } of the [data-cmd] button (or { group } of a [data-group]
 * ribbon group) under it, or null. labelOf(id) names a command (the page's own table).
 */
export function hoverTracker(root = document, labelOf = () => '') {
  let last = null;
  let at = 0;
  root.addEventListener('pointerover', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    const b = t?.closest?.('[data-cmd]');
    const g = !b ? t?.closest?.('[data-group]') : null;
    last = b ? { id: b.dataset.cmd, label: labelOf(b.dataset.cmd) || b.title || '' } : g ? { group: g.dataset.group } : null;
    at = Date.now();
  }, true);
  root.addEventListener('pointerleave', () => { last = null; }, true);
  // (what the pointer left a while ago is not what F1 is about)
  return () => (last && Date.now() - at < 120000 ? last : null);
}

/** The last commands run (walkthrough steps check them): note(id) on every run, list() newest first. */
export function runLog(max = 20) {
  const log = [];
  return {
    note(id) { log.unshift({ id: String(id), t: Date.now() }); if (log.length > max) log.length = max; },
    list: () => log.slice(),
  };
}
