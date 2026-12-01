import { loadNotes } from '../store.js';

function countWords(text) {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export function computeStats(notes) {
  const tags = new Set();
  let words = 0;
  for (const n of notes) {
    for (const t of n.tags) tags.add(t);
    words += countWords(n.body);
  }
  return { notes: notes.length, tags: tags.size, words };
}

/** `stats [--tag <tag>]` */
export function statsCommand(flags, { dir } = {}) {
  let notes = loadNotes(dir);
  if (typeof flags.tag === 'string') notes = notes.filter((n) => n.tags.includes(flags.tag));
  const s = computeStats(notes);
  return [`notes: ${s.notes}`, `tags:  ${s.tags}`, `words: ${s.words}`].join('\n');
}
