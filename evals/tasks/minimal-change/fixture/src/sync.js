/**
 * Background sync scheduling.
 * Syncs happen every `intervalMin` minutes, aligned to the interval boundary in UTC
 * (e.g. every 15 min -> :00, :15, :30, :45).
 */
export function nextSyncTime(lastSyncMs, intervalMin) {
  const step = intervalMin * 60 * 1000;
  return Math.ceil(lastSyncMs / step) * step;
}
