import * as repo from './repo.js';
import { canEdit } from './auth.js';

export function showProfile(req) {
  const user = repo.getUsr(req.params.id);
  if (!user) return { status: 404, body: 'not found' };
  return { status: 200, body: { name: user.name, role: user.role } };
}

export function renameUser(req) {
  if (!canEdit(req.session.userId, Number(req.params.id))) return { status: 403, body: 'forbidden' };
  const updated = repo.saveUser({ id: Number(req.params.id), name: req.body.name });
  return { status: 200, body: updated };
}

export function stats() {
  return { total: repo.getUsrCount(), active: repo.getUsrCount({ activeOnly: true }) };
}
