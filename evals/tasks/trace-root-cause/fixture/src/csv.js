/**
 * Minimal CSV reader for warehouse exports (see docs/FORMAT.md).
 * Returns an array of objects keyed by the header names.
 */
export function parseCsv(text) {
  const lines = text.split('\n').filter(Boolean);
  const header = splitLine(lines[0]);
  return lines.slice(1).map((line) => {
    const fields = splitLine(line);
    const row = {};
    header.forEach((name, i) => {
      row[name] = fields[i];
    });
    return row;
  });
}

function splitLine(line) {
  return line.split(',');
}
