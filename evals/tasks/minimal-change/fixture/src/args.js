/**
 * argv -> { command, flags, positionals }
 * `--name value`, `--name=value`, or a bare `--name` (true) when no value follows.
 */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  const positionals = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) {
      positionals.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq !== -1) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (i + 1 < rest.length && !rest[i + 1].startsWith('--')) {
      flags[a.slice(2)] = rest[++i];
    } else {
      flags[a.slice(2)] = true;
    }
  }
  return { command, flags, positionals };
}
