// L2 · The command registry: every change to the document is a command defined here (the one place that changes it).
//
//   defineCommand({ id, label, run(draft, params, ctx), enabled?(doc, selection, params), describe?(params, ctx) })
//     id        stable dotted name, 'object.move'
//     label     the undo text, sentence case ("Move", "Change appearance")
//     run       mutates an immer draft of the document; may return { selection?, activeLayer? }; throws CommandError(reason)
//               when it cannot run (the engine then leaves the document, the selection and the history alone)
//     enabled   optional, for menus: false when the command cannot do anything right now (never blocks execute)
//     describe  optional: a more exact undo text for these params ("Change fill"); falls back to label
//   ctx = { selection, activeLayer, prefs }

/** A command that cannot run. `message` is the reason in plain words (it is shown to the user as it stands). */
export class CommandError extends Error {
  constructor(reason) {
    super(String(reason));
    this.name = 'CommandError';
  }
}

const commands = new Map();

/** Registers a command and returns its definition (frozen). Throws Error for a missing field or an id used twice. */
export function defineCommand(def) {
  if (!def || typeof def !== 'object') throw new Error('defineCommand needs an object');
  const { id, label, run, enabled, describe } = def;
  if (typeof id !== 'string' || !/^[a-z]+(\.[A-Za-z]+)+$/.test(id)) throw new Error(`Command id "${String(id)}" must look like "object.move"`);
  if (typeof label !== 'string' || !label) throw new Error(`Command ${id} needs a label`);
  if (typeof run !== 'function') throw new Error(`Command ${id} needs a run function`);
  if (enabled !== undefined && typeof enabled !== 'function') throw new Error(`Command ${id}: enabled must be a function`);
  if (describe !== undefined && typeof describe !== 'function') throw new Error(`Command ${id}: describe must be a function`);
  if (commands.has(id)) throw new Error(`Command ${id} is already defined`);
  const out = Object.freeze({ id, label, run, enabled, describe });
  commands.set(id, out);
  return out;
}

/** The definition for an id, or undefined. */
export function getCommand(id) {
  return commands.get(id);
}

/** Every defined command, in the order they were defined: [{ id, label, run, enabled, describe }]. */
export function listCommands() {
  return [...commands.values()];
}
