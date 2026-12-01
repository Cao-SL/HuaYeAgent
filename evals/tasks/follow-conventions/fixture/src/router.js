import { MethodNotAllowedError, NotFoundError, ValidationError } from './errors/index.js';
import { describeErrors } from './errors/registry.js';

const json = (status, body) => ({ status, headers: { 'Content-Type': 'application/json' }, body });

export function createRouter() {
  const users = new Map([
    ['1', { id: '1', name: 'Ada' }],
    ['2', { id: '2', name: 'Linus' }],
  ]);
  let nextId = 3;

  const routes = [
    { pattern: /^\/health$/, methods: { GET: () => json(200, { status: 'ok' }) } },
    { pattern: /^\/_errors$/, methods: { GET: () => json(200, { errors: describeErrors() }) } },
    {
      pattern: /^\/users\/([^/]+)$/,
      methods: {
        GET: (req, [id]) => {
          const u = users.get(id);
          if (!u) throw new NotFoundError(`user ${id} not found`, { details: { id } });
          return json(200, u);
        },
      },
    },
    {
      pattern: /^\/users$/,
      methods: {
        GET: () => json(200, { users: [...users.values()] }),
        POST: (req) => {
          const name = req.body?.name;
          if (typeof name !== 'string' || !name.trim()) {
            throw new ValidationError('invalid user', { details: { fields: { name: 'required' } } });
          }
          const u = { id: String(nextId++), name: name.trim() };
          users.set(u.id, u);
          return json(201, u);
        },
      },
    },
  ];

  return (req) => {
    for (const r of routes) {
      const m = r.pattern.exec(req.path);
      if (!m) continue;
      const fn = r.methods[req.method];
      if (!fn) throw new MethodNotAllowedError(`${req.method} not allowed`, { details: { allow: Object.keys(r.methods) } });
      return fn(req, m.slice(1));
    }
    throw new NotFoundError(`no route for ${req.path}`, { details: { path: req.path } });
  };
}
