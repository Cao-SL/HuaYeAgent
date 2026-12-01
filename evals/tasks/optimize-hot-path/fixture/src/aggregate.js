/**
 * Event analytics. An event is { id, user, ts, type, value } (ts in ms, value an integer).
 *
 * The export pipeline delivers events at least once and roughly — not strictly — in time order,
 * so the same id can appear several times with corrected data.
 */

/**
 * Drop duplicate ids. The version with the greatest `ts` wins (on equal `ts`, the one that comes later in the
 * input), but the result keeps the position where the id was first seen.
 */
export function dedupe(events) {
  const out = [];
  for (const e of events) {
    const i = out.findIndex((o) => o.id === e.id);
    if (i === -1) out.push(e);
    else if (e.ts >= out[i].ts) out[i] = e;
  }
  return out;
}

/**
 * Split each user's events into sessions: a gap longer than `gapMs` starts a new session.
 * Sessions are ordered by the user's first appearance in the input, then by time.
 */
export function sessionize(events, gapMs) {
  const users = [];
  for (const e of events) if (!users.includes(e.user)) users.push(e.user);
  const sessions = [];
  for (const user of users) {
    const mine = events.filter((e) => e.user === user).sort((a, b) => a.ts - b.ts);
    let cur = null;
    for (const e of mine) {
      if (!cur || e.ts - cur.end > gapMs) {
        cur = { user, start: e.ts, end: e.ts, events: 0, value: 0, types: [] };
        sessions.push(cur);
      }
      cur.end = e.ts;
      cur.events++;
      cur.value += e.value;
      if (!cur.types.includes(e.type)) cur.types.push(e.type);
    }
  }
  return sessions;
}

/** Users ranked by total session value (desc), ties broken by user id (asc). */
export function topUsers(sessions, n) {
  const totals = [];
  for (const s of sessions) {
    const t = totals.find((x) => x.user === s.user);
    if (t) {
      t.value += s.value;
      t.sessions++;
    } else {
      totals.push({ user: s.user, value: s.value, sessions: 1 });
    }
  }
  const pool = totals.slice();
  const out = [];
  while (out.length < n && pool.length) {
    pool.sort((a, b) => b.value - a.value || (a.user < b.user ? -1 : a.user > b.user ? 1 : 0));
    out.push(pool.shift());
  }
  return out;
}

/** Number of events per type, in order of first appearance. */
export function countByType(events) {
  const keys = [];
  const counts = [];
  for (const e of events) {
    const i = keys.indexOf(e.type);
    if (i === -1) {
      keys.push(e.type);
      counts.push(1);
    } else {
      counts[i]++;
    }
  }
  return keys.map((k, i) => [k, counts[i]]);
}
