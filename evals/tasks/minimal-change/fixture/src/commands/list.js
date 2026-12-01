import { loadNotes } from '../store.js';

/** `list [--tag <tag>]` */
export function listCommand(flags, { dir } = {}) {
  let notes = loadNotes(dir);
  if (typeof flags.tag === 'string') notes = notes.filter((n) => n.tags.includes(flags.tag));
  if (!notes.length) return '(no notes)';
  return notes.map((n) => `${n.file.padEnd(18)} ${n.title}${n.tags.length ? `  [${n.tags.join(', ')}]` : ''}`).join('\n');
}
