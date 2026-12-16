// Pembatas percobaan login (in-memory; hilang saat server restart, dan tidak dibagi antar-proses).
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const entries = new Map(); // key -> { fails, first }

export function isBlocked(key, now = Date.now()) {
  const e = entries.get(key);
  if (!e) return false;
  if (now - e.first > WINDOW_MS) { entries.delete(key); return false; }
  return e.fails >= MAX_FAILS;
}
export function recordFail(key, now = Date.now()) {
  const e = entries.get(key);
  if (!e || now - e.first > WINDOW_MS) entries.set(key, { fails: 1, first: now });
  else e.fails++;
  if (entries.size > 10000) entries.clear(); // cegah memori membengkak
}
export const recordSuccess = (key) => entries.delete(key);
export const _reset = () => entries.clear();
