export const DAY_MS = 86_400_000;

export function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function round1(n) {
  return Math.round(num(n) * 10) / 10;
}

export function round2(n) {
  return Math.round(num(n) * 100) / 100;
}

export function round3(n) {
  return Math.round(num(n) * 1000) / 1000;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function sum(values) {
  let total = 0;
  for (const v of values) total += num(v);
  return total;
}

export function average(values) {
  return values.length ? sum(values) / values.length : 0;
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function standardDeviation(values) {
  if (!values.length) return 0;
  const mean = average(values);
  return Math.sqrt(average(values.map((v) => (v - mean) ** 2)));
}

export function dayKey(iso) {
  if (!iso) return null;
  const text = String(iso).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return Number.isFinite(dayMs(text)) ? text : null;
  const date = new Date(text);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

const dayMsCache = new Map();

/**
 * @param {string | null | undefined} day
 * @returns {number}
 */
export function dayMs(day) {
  if (!day) return NaN;
  const key = String(day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return NaN;
  const cached = dayMsCache.get(key);
  if (cached !== undefined) return cached;
  const [y, m, d] = key.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d, 12);
  const date = new Date(ms);
  const valid = date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  const result = valid ? ms : NaN;
  dayMsCache.set(key, result);
  return result;
}

export function addDays(day, count) {
  return new Date(dayMs(day) + count * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from, to) {
  return Math.round((dayMs(to) - dayMs(from)) / DAY_MS);
}

export function yearsBetween(from, to) {
  return daysBetween(from, to) / 365.25;
}

export function weekKey(day) {
  if (!day) return null;
  const date = new Date(dayMs(day));
  const dow = date.getUTCDay() || 7;
  return new Date(dayMs(day) - (dow - 1) * DAY_MS).toISOString().slice(0, 10);
}

export function monthKey(day) {
  return day ? String(day).slice(0, 7) : null;
}

export function todayKey(now = new Date()) {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function weekdayIndex(day) {
  return new Date(dayMs(day)).getUTCDay();
}

export function weekdayName(day) {
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][weekdayIndex(day)] ?? null;
}

export function cutoffDay(days, now = new Date()) {
  return addDays(todayKey(now), -Math.max(0, Math.round(days)));
}

export function withinDays(iso, days, now = new Date()) {
  const day = dayKey(iso);
  if (!day) return false;
  return day >= cutoffDay(days, now);
}

export function downsample(series, max) {
  if (series.length <= max) return series;
  const step = series.length / max;
  const out = [];
  for (let i = 0; i < max; i += 1) out.push(series[Math.floor(i * step)]);
  const last = series[series.length - 1];
  if (out[out.length - 1] !== last) out[out.length - 1] = last;
  return out;
}

function compareDates(a, b, field) {
  const aRaw = String(a?.[field] ?? '');
  const bRaw = String(b?.[field] ?? '');
  const aTime = new Date(aRaw).getTime();
  const bTime = new Date(bRaw).getTime();
  if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) return aTime - bTime;
  return aRaw.localeCompare(bRaw);
}

export function sortByDateAsc(list, field = 'start_time') {
  return [...list].sort((a, b) => compareDates(a, b, field));
}

export function sortByDateDesc(list, field = 'start_time') {
  return [...list].sort((a, b) => compareDates(b, a, field));
}

export function unique(list) {
  return [...new Set(list)];
}

export function percentage(part, whole) {
  if (!whole) return 0;
  return Math.round((part / whole) * 1000) / 10;
}

export function slug(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

export function csvEscape(value) {
  const raw = value == null ? '' : String(value);
  const text = typeof value === 'string' && /^\s*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
