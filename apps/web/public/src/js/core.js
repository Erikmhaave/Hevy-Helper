export const $ = (id) => document.getElementById(id);

const KG_PER_LB = 0.45359237;

export const state = {
  currentPage: 'home',
  page: 1,
  query: '',
  from: '',
  to: '',
  unit: localStorage.getItem('hh_unit') === 'lb' ? 'lb' : 'kg',
  exQuery: '',
  exSort: 'volume',
  exMuscle: '',
  exLimit: 60,
  exList: null,
  exTaxonomy: null,
  measureField: 'weight_kg',
  measurements: null,
  recordsDays: 0,
  compareDays: 28,
  balanceDays: 28,
  split: null,
  goals: null,
};

export function unitLabel() {
  return state.unit === 'lb' ? 'lb' : 'kg';
}

export function toDisplay(kg, unit = state.unit) {
  const value = Number(kg);
  if (!Number.isFinite(value)) return 0;
  return unit === 'lb' ? value / KG_PER_LB : value;
}

export function fromDisplay(value, unit = state.unit) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return unit === 'lb' ? number * KG_PER_LB : number;
}

export function convertDisplay(value, fromUnit, toUnit) {
  return toDisplay(fromDisplay(value, fromUnit), toUnit);
}

export function fmtNum(value, digits = 1) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: digits });
}

export function fmtWeight(kg, digits = 1) {
  if (kg == null || !Number.isFinite(Number(kg))) return '—';
  return `${fmtNum(toDisplay(kg), digits)} ${unitLabel()}`;
}

export function fmtInt(value) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('en-US');
}

export function fmtCompact(value) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '—';
  let number = Number(value);
  const sign = number < 0 ? '-' : '';
  number = Math.abs(number);
  if (number >= 1e6) return `${sign}${(number / 1e6).toFixed(number >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (number >= 1e3) return `${sign}${(number / 1e3).toFixed(number >= 1e5 ? 0 : 1).replace(/\.0$/, '')}k`;
  return `${sign}${Math.round(number)}`;
}

export function fmtVolume(kg) {
  if (kg == null || kg === '' || !Number.isFinite(Number(kg))) return '—';
  return `${fmtCompact(toDisplay(kg))} ${unitLabel()}`;
}

export function fmtDate(iso) {
  if (!iso) return '—';
  const date = new Date(String(iso).length <= 10 ? `${iso}T12:00:00Z` : iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function fmtDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function fmtHours(minutes) {
  if (minutes == null || minutes === '' || !Number.isFinite(Number(minutes))) return '—';
  if (Number(minutes) === 0) return '0m';
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return hours ? `${fmtInt(hours)}h ${rest}m` : `${rest}m`;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

export function emptyState(message) {
  return `<p class="empty">${escapeHtml(message)}</p>`;
}

export function showToast(message, kind = 'info') {
  const region = $('toast-region');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 320);
  }, 4200);
}

export function requestHeaders(headers = {}) {
  return { 'Content-Type': 'application/json', 'X-Hevy-Helper-Request': '1', ...headers };
}

export function isAllowedProfileImage(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && /(^|\.)cloudfront\.net$/i.test(url.hostname);
  } catch {
    return false;
  }
}

const pendingRequests = new Map();

function staleRequestError() {
  const error = new Error('Request superseded');
  error.name = 'AbortError';
  return error;
}

export function isStaleRequest(error) {
  return error?.name === 'AbortError';
}

export async function api(path, options = {}) {
  const key = String(options.requestKey ?? String(path).split('?')[0]);
  pendingRequests.get(key)?.abort();
  const controller = new AbortController();
  pendingRequests.set(key, controller);
  const init = { ...options };
  delete init.requestKey;
  if (init.signal) {
    if (init.signal.aborted) controller.abort();
    else init.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  const assertCurrent = () => {
    if (pendingRequests.get(key) !== controller || controller.signal.aborted) throw staleRequestError();
  };
  try {
    const res = await fetch(path, { ...init, signal: controller.signal, headers: requestHeaders(options.headers) });
    assertCurrent();
    if (res.status === 401) {
      showLogin();
      throw new Error('Not logged in');
    }
    const data = await res.json().catch(() => ({}));
    assertCurrent();
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  } finally {
    if (pendingRequests.get(key) === controller) pendingRequests.delete(key);
  }
}

export function showLogin() {
  $('app').classList.add('hidden');
  $('login-view').classList.remove('hidden');
}

export function formatRecord(record) {
  switch (record?.kind) {
    case 'weight':
      return `heaviest set · ${fmtWeight(record.value)}`;
    case 'reps':
      return `most reps · ${record.value} @ ${fmtWeight(record.weightKg)}`;
    case 'e1rm':
      return `est. 1RM · ${fmtWeight(record.value)}`;
    case 'sessionVolume':
      return `session volume · ${fmtVolume(record.value)}`;
    default:
      return `${record?.kind ?? 'record'} · ${record?.value ?? '—'}`;
  }
}

export function deltaChip(label, delta, formatter = (value) => fmtCompact(value)) {
  if (!delta) return `<div class="measure-chip"><div class="m-label">${escapeHtml(label)}</div><div class="m-value">—</div></div>`;
  const direction = delta.direction === 'up' ? '▲' : delta.direction === 'down' ? '▼' : '·';
  const cls = delta.direction === 'up' ? 'delta-up' : delta.direction === 'down' ? 'delta-down' : 'delta-flat';
  const pct = delta.pct == null ? '' : ` <span class="delta-pct">${delta.pct > 0 ? '+' : ''}${delta.pct}%</span>`;
  return `<div class="measure-chip"><div class="m-label">${escapeHtml(label)}</div><div class="m-value ${cls}">${direction} ${formatter(delta.absolute)}${pct}</div></div>`;
}

export function renderUnitButton() {
  const button = $('unit-btn');
  if (!button) return;
  const next = state.unit === 'kg' ? 'lb' : 'kg';
  button.textContent = state.unit;
  button.setAttribute('aria-label', `Weight and volume shown in ${state.unit}. Switch to ${next}.`);
  button.title = `Showing ${state.unit} — click to switch`;
}

export function setUnit(unit, { silent = false } = {}) {
  const previousUnit = state.unit;
  state.unit = unit === 'lb' ? 'lb' : 'kg';
  localStorage.setItem('hh_unit', state.unit);
  renderUnitButton();
  if (!silent && previousUnit !== state.unit) {
    window.dispatchEvent(new CustomEvent('hh:unit-change', { detail: { previousUnit, unit: state.unit } }));
  }
}

export function emptyOverview() {
  return {
    totalWorkouts: 0,
    totalVolumeKg: 0,
    totalSets: 0,
    effectiveSets: 0,
    totalReps: 0,
    totalMinutes: 0,
    avgDurationMin: null,
    avgRpe: null,
    workoutsPerWeek: 0,
    consistencyPct: 0,
    currentWeekStreak: 0,
    longestWeekStreak: 0,
    workoutsThisMonth: 0,
    volumeThisMonthKg: 0,
    currentStreakDays: 0,
    firstWorkout: null,
    lastWorkout: null,
    monthly: [],
    last12Weeks: [],
    topExercises: [],
    weekdays: [],
    cardioMinutes: 0,
    warmupSets: 0,
    bodyweight: null,
  };
}
