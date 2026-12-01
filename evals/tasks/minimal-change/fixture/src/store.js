import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Notes are markdown files with an optional first line `tags: a, b`.
 * Returns [{ file, title, tags, body }] sorted by file name.
 */
export function loadNotes(dir = 'notes') {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((file) => {
      const text = readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
      const lines = text.split('\n');
      let tags = [];
      if (lines[0]?.startsWith('tags:')) {
        tags = lines
          .shift()
          .slice(5)
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
      }
      const title = (lines.find((l) => l.startsWith('# ')) ?? `# ${file}`).slice(2).trim();
      return { file, title, tags, body: lines.join('\n') };
    });
}
