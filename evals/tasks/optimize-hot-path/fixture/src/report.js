import { countByType, dedupe, sessionize, topUsers } from './aggregate.js';

export const SESSION_GAP_MS = 30 * 60 * 1000;

/** Builds the daily report text from raw events. */
export function buildReport(rawEvents, { top = 10 } = {}) {
  const events = dedupe(rawEvents);
  const sessions = sessionize(events, SESSION_GAP_MS);
  const lines = [];
  lines.push(`events: ${rawEvents.length} raw, ${events.length} unique`);
  lines.push(`sessions: ${sessions.length}`);
  const longest = sessions.reduce((best, s) => (!best || s.end - s.start > best.end - best.start ? s : best), null);
  if (longest) lines.push(`longest: ${longest.user} ${longest.end - longest.start}ms (${longest.events} events)`);
  lines.push('by type:');
  for (const [type, count] of countByType(events)) lines.push(`  ${type} ${count}`);
  lines.push(`top ${top}:`);
  for (const t of topUsers(sessions, top)) lines.push(`  ${t.user} value=${t.value} sessions=${t.sessions}`);
  const mixed = sessions.filter((s) => s.types.length >= 3).length;
  lines.push(`sessions with 3+ event types: ${mixed}`);
  return lines.join('\n');
}
