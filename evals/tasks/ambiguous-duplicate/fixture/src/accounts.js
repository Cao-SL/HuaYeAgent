import { db } from './db.js';

export function getAccount(id) {
  const account = db.accounts.find((a) => a.id === id);
  if (!account) return null;
  return { ...account };
}

export function renameAccount(id, name) {
  const account = db.accounts.find((a) => a.id === id);
  if (!account) return null;
  account.name = name;
  return { ...account };
}

export function closeAccount(id) {
  const account = db.accounts.find((a) => a.id === id);
  if (!account) return null;
  if (account.balance !== 0) throw new Error('Account balance must be zero');
  account.closed = true;
  return { ...account };
}

export function reopenAccount(id) {
  const account = db.accounts.find((a) => a.id === id);
  if (!account) return null;
  account.closed = false;
  return { ...account };
}
