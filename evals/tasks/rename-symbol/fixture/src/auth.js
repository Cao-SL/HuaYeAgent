import { getUsr } from './repo.js';

export function canEdit(userId, resourceOwnerId) {
  const user = getUsr(userId);
  if (!user || !user.active) return false;
  return user.role === 'admin' || user.id === resourceOwnerId;
}
