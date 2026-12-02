/**
 * The menu bar: one button per menu of the catalog (File, Edit, Object ...). A click opens the menu under its button; while one is
 * open, pointing at another name opens that one. The items are built from the catalog each time a menu opens, so labels
 * ("Undo Move"), greyed-out entries and check marks are always the state of that moment.
 *
 *   const bar = createMenubar(app, topEl, runEntry);   bar.open('file') opens a menu (tests and the keyboard use it); bar.destroy()
 * The keyboard: Alt+<first letter of the name> opens a menu (Alt+F File, Alt+E Edit, Alt+O Object, Alt+S Select, Alt+V View, Alt+W Window,
 * Alt+H Help; two menus with one first letter would share it: the first keeps it), F10 puts the keyboard on the bar (the first name is marked:
 * Left / Right move over the names, Down or Enter opens the marked menu, Esc or a click leaves). With a menu open Left and Right open the
 * neighbouring menu (wrapping), Alt+letter another one. The workspace's one key handler passes every key to `bar.handleKey(e)` first. `menuMnemonics(menus)` answers the letters (the Shortcuts dialog and the tests use it).
 * `runEntry(entry)` is what choosing an entry does (the workspace's: it checks the entry is enabled and turns an error into a message).
 */
import { h, popupMenu, closeMenus, isMenuOpen, dialogOpen } from './dom.js';
import { menuItems } from './catalog/index.js';

/** { letter: menu id } for menus [{ id, title }]: the first letter of the title, lower case; a letter already taken is not given again. */
export function menuMnemonics(menus) {
  const out = {};
  for (const m of menus) {
    const c = String(m.title || '').trim().charAt(0).toLowerCase();
    if (c && !(c in out)) out[c] = m.id;
  }
  return out;
}

export function createMenubar(app, host, runEntry) {
  const bar = h('div.jdv-menubar', { role: 'menubar' });
  const buttons = new Map();
  let openId = null;
  let marked = null; // the menu name the keyboard is on (F10), when no menu is open
  const letters = menuMnemonics(app.catalog.menus);
  const ids = app.catalog.menus.map((m) => m.id);

  function mark(id) {
    marked = id;
    for (const [k, b] of buttons) b.classList.toggle('active', k === id);
  }
  /** Opens the menu next to the open one (dir 1 or -1, wrapping), by the keyboard. */
  const step = (from, dir) => open(ids[(ids.indexOf(from) + dir + ids.length) % ids.length], { byKey: true });

  function open(id, { byKey = false } = {}) {
    const btn = buttons.get(id);
    const menu = app.catalog.menus.find((m) => m.id === id);
    if (!btn || !menu) return;
    const r = btn.getBoundingClientRect();
    openId = id;
    mark(null);
    for (const [k, b] of buttons) {
      b.classList.toggle('open', k === id);
      b.setAttribute('aria-expanded', String(k === id));
    }
    popupMenu(menuItems(menu.nodes, app, runEntry), r.left, r.bottom, {
      minWidth: 220,
      inside: '.jdv-menubar',
      owner: `menu:${id}`,
      markFirst: byKey,
      onEdge: (dir) => step(id, dir),
      onKey: (e) => altLetter(e, id),
      onClose: () => {
        if (openId === id) openId = null;
        btn.classList.remove('open');
        btn.setAttribute('aria-expanded', 'false');
      },
    });
  }

  /** Alt+letter: the menu of that letter. Answers true when the key was one. */
  function altLetter(e) {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    const letter = /^Key([A-Z])$/.exec(e.code || '')?.[1]?.toLowerCase() ?? String(e.key || '').toLowerCase();
    const id = letters[letter];
    if (!id) return false;
    open(id, { byKey: true });
    return true;
  }
  /** The workspace's key handler asks first: true when the menu bar took the key (it has done what the key means). */
  function handleKey(e) {
    if (e.defaultPrevented || e.repeat || dialogOpen()) return false;
    if (e.key === 'F10' && !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
      e.preventDefault();
      mark(marked ? null : ids[0]);
      if (marked) btnFocus();
      return true;
    }
    if (altLetter(e)) {
      e.preventDefault();
      return true;
    }
    if (!marked || isMenuOpen()) return false;
    const bare = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    const k = e.key;
    if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') return false; // a modifier on its own changes nothing
    if (bare && (k === 'ArrowLeft' || k === 'ArrowRight')) mark(ids[(ids.indexOf(marked) + (k === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length]);
    else if (bare && (k === 'ArrowDown' || k === 'Enter' || k === ' ' || k === 'ArrowUp')) open(marked, { byKey: true });
    else if (bare && k.length === 1 && letters[k.toLowerCase()]) open(letters[k.toLowerCase()], { byKey: true });
    else if (k === 'Escape') mark(null);
    else {
      mark(null); // any other key leaves the bar and does what it does anywhere else
      return false;
    }
    e.preventDefault();
    return true;
  }
  const btnFocus = () => {
    // the keys are on the document: nothing is focused, so a focused button (Space, Enter) cannot be pressed twice
    if (document.activeElement && bar.contains(document.activeElement)) document.activeElement.blur();
  };
  const onPointerDown = () => mark(null);
  document.addEventListener('pointerdown', onPointerDown, true);

  for (const m of app.catalog.menus) {
    const btn = h('button.jdv-menubtn', { type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': 'false', dataset: { menu: m.id, cmd: `menu.${m.id}` } }, m.title);
    btn.addEventListener('click', () => {
      if (isMenuOpen(`menu:${m.id}`)) closeMenus();
      else open(m.id);
    });
    btn.addEventListener('pointerenter', () => {
      if (openId && openId !== m.id) open(m.id); // a menu is open: pointing at another name switches to it
    });
    buttons.set(m.id, btn);
    bar.append(btn);
  }
  host.append(bar);

  return {
    el: bar,
    open,
    handleKey,
    /** The menu name the keyboard is on after F10 (null when it is not on the bar). */
    marked: () => marked,
    destroy() {
      document.removeEventListener('pointerdown', onPointerDown, true);
      closeMenus();
      bar.remove();
    },
  };
}
