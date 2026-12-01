const LEVELS = ['debug', 'info', 'warn', 'error'];

export function logger({ level, now, log }) {
  const min = LEVELS.indexOf(level);
  return (req, next) => {
    const started = now();
    const res = next();
    const lvl = res.status >= 500 ? 'error' : res.status >= 400 ? 'warn' : 'info';
    if (LEVELS.indexOf(lvl) >= min) log(lvl, `${req.id} ${req.method} ${req.path} ${res.status} ${now() - started}ms`);
    return res;
  };
}
