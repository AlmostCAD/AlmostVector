// L3 · The native file: .jdv = UTF-8 JSON { "format": "jdvector", "version": 1, "doc": Doc } with a 1-space indent
// (the format is written by serializeDoc below).
//
//   serializeDoc(doc)  -> the text to write (the saved state of a session: serializeDoc(session.doc))
//   parseJdv(text)     -> { doc, warnings }   NEVER throws, whatever the text is.
//                         doc = a valid Doc (validateDoc finds nothing) or null when the file cannot be opened;
//                         warnings = plain sentences for the user: why it could not be opened, or what was repaired on the way.
//
// Only the doc id counter is repaired (an old counter below an id in use would hand out an id twice). Everything else that is
// wrong makes the file unreadable, and says why, rather than guessing what the drawing was meant to be.
import { DOC_FORMAT, DOC_VERSION, GUIDE_AXES, validateDoc } from '../doc/model.js';

/** The text of a .jdv file for a document. */
export function serializeDoc(doc) {
  return JSON.stringify({ format: DOC_FORMAT, version: DOC_VERSION, doc }, null, 1);
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The highest number in an id like "p12" or "L3" anywhere in the document (0 when there is none). Tolerates a damaged document. */
function highestIdNumber(doc) {
  let max = 0;
  const see = (id) => {
    const m = typeof id === 'string' ? /^[A-Za-z]+(\d+)$/.exec(id) : null;
    if (m) max = Math.max(max, Number(m[1]));
  };
  const visit = (items, depth) => {
    if (!Array.isArray(items) || depth > 200) return;
    for (const it of items) {
      if (!isObject(it)) continue;
      see(it.id);
      if (it.type === 'group') visit(it.items, depth + 1);
    }
  };
  if (Array.isArray(doc.artboards)) for (const ab of doc.artboards) if (isObject(ab)) see(ab.id);
  if (Array.isArray(doc.guides)) for (const g of doc.guides) if (isObject(g)) see(g.id);
  if (Array.isArray(doc.layers)) {
    for (const layer of doc.layers) {
      if (!isObject(layer)) continue;
      see(layer.id);
      visit(layer.items, 0);
    }
  }
  return max;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Guides and the ruler origin are conveniences, not the drawing: a damaged one is left out (with a sentence for the user) rather than
 * making the whole file unreadable. A file written before guides existed has neither and is left exactly as it is.
 */
function repairGuides(doc, warnings) {
  if (doc.guides !== undefined) {
    const kept = [];
    const seen = new Set();
    let dropped = 0;
    const list = Array.isArray(doc.guides) ? doc.guides : null;
    if (list) {
      for (const g of list) {
        if (isObject(g) && typeof g.id === 'string' && g.id && !seen.has(g.id) && GUIDE_AXES.includes(g.axis) && isNum(g.at)) {
          seen.add(g.id);
          kept.push({ id: g.id, axis: g.axis, at: g.at });
        } else dropped++;
      }
    }
    if (!list || dropped) {
      warnings.push(list ? `${dropped} of the guides could not be read and were left out.` : 'The guides in this file could not be read and were left out.');
      doc.guides = kept;
    }
  }
  if (doc.origin !== undefined && doc.origin !== null && !(Array.isArray(doc.origin) && doc.origin.length === 2 && isNum(doc.origin[0]) && isNum(doc.origin[1]))) {
    warnings.push('The ruler origin in this file could not be read and was reset.');
    delete doc.origin;
  }
}

/** The first few problems as one readable list. */
function problemList(problems) {
  const shown = problems.slice(0, 3).join('; ');
  return problems.length > 3 ? `${shown}; and ${problems.length - 3} more` : shown;
}

/**
 * Reads the text of a .jdv file.
 * @param {string} text
 * @returns {{ doc: object|null, warnings: string[] }}
 */
export function parseJdv(text) {
  const warnings = [];
  const fail = (message) => ({ doc: null, warnings: [message, ...warnings] });
  try {
    if (typeof text !== 'string') return fail('There is no text to read in this file.');
    const body = text.replace(/^﻿/, '');
    if (!body.trim()) return fail('The file is empty.');
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return fail(body.trimStart().startsWith('{')
        ? 'The file is damaged or was cut off before the end, so the drawing cannot be read.'
        : 'This is not a AlmostVector drawing.');
    }
    if (!isObject(data) || data.format !== DOC_FORMAT) return fail('This is not a AlmostVector drawing (it does not say so at the start of the file).');
    if (typeof data.version === 'number' && data.version > DOC_VERSION) {
      return fail(`This drawing was saved by a newer AlmostVector (file version ${data.version}). Update AlmostVector to open it.`);
    }
    if (data.version !== DOC_VERSION) warnings.push('The file has no usable version number; it was read as version 1.');
    const doc = data.doc;
    if (!isObject(doc)) return fail('The file has no drawing in it.');
    if (doc.format === undefined) doc.format = DOC_FORMAT;
    if (doc.version === undefined) doc.version = DOC_VERSION;
    repairGuides(doc, warnings);
    // an old id counter would hand out an id that is already in use: lift it above the highest one
    const high = highestIdNumber(doc);
    if (!Number.isInteger(doc.nextId) || doc.nextId < 1 || doc.nextId <= high) {
      doc.nextId = high + 1;
      warnings.push('The drawing’s id counter was out of date and has been repaired.');
    }
    const problems = validateDoc(doc);
    if (problems.length) return fail(`The drawing is damaged: ${problemList(problems)}.`);
    return { doc, warnings };
  } catch (err) {
    return fail(`The drawing could not be read: ${err && err.message ? err.message : 'unknown problem'}.`);
  }
}
