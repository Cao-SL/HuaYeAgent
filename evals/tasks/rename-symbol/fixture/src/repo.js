const users = new Map([
  [1, { id: 1, name: 'Ada', role: 'admin', active: true }],
  [2, { id: 2, name: 'Linus', role: 'member', active: true }],
  [3, { id: 3, name: 'Grace', role: 'member', active: false }],
]);

/** Look up a user by id; returns undefined when missing. */
export function getUsr(id) {
  return users.get(Number(id));
}

export function getUsrCount({ activeOnly = false } = {}) {
  return [...users.values()].filter((u) => !activeOnly || u.active).length;
}

export function saveUser(user) {
  users.set(user.id, { ...getUsr(user.id), ...user });
  return getUsr(user.id);
}
