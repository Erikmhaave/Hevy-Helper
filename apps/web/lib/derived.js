import { createTrainingContext } from './context.js';
import { computeOverview } from './analytics.js';
import { computeProgress } from './progress.js';
import { allTimeRecords, exerciseDetailFor, exerciseList, personalRecordsFor, recordTimeline } from './exercises.js';
import {
  antagonistReport,
  detectSplit,
  muscleBalance,
  recommendToday,
  trainingGaps,
  volumeLandmarkReport,
} from './balance.js';
import { comparePeriods, relativeStrengthReport, windowStats } from './period.js';
import { dataQuality } from './insights.js';
import { routineAdherence } from './routines.js';

const MAX_ENTRIES = 8;
const MAX_QUERY_ENTRIES = 32;
const store = new Map();

function memoize(fn) {
  let computed = false;
  let value;
  return () => {
    if (!computed) {
      value = fn();
      computed = true;
    }
    return value;
  };
}

export function derivedKey(cached, userKey = 'anon') {
  return [
    userKey,
    cached?.syncedAt ?? 'none',
    cached?.templatesSyncedAt ?? 'none',
    cached?.routinesSyncedAt ?? 'none',
    cached?.measurementsSyncedAt ?? 'none',
    cached?.lastEventSync ?? 'none',
    new Date().toISOString().slice(0, 13),
    Array.isArray(cached?.templates) ? cached.templates.length : 0,
    Array.isArray(cached?.routines) ? cached.routines.length : 0,
    Array.isArray(cached?.workouts) ? cached.workouts.length : 0,
  ].join('|');
}

function cachedByDays(cache, value, compute) {
  const numeric = Number(value);
  const days = Number.isFinite(numeric) ? Math.min(3650, Math.max(1, Math.trunc(numeric))) : 28;
  if (cache.has(days)) {
    const entry = cache.get(days);
    cache.delete(days);
    cache.set(days, entry);
    return entry;
  }
  const entry = compute(days);
  cache.set(days, entry);
  if (cache.size > MAX_QUERY_ENTRIES) cache.delete(cache.keys().next().value);
  return entry;
}

export function createDerived(cached, { userKey = 'anon' } = {}) {
  const ctx = createTrainingContext(cached);
  const overview = memoize(() => computeOverview(ctx));
  const exercises = memoize(() => exerciseList(ctx));
  /** @type {string | null} */
  let progressKey = null;
  /** @type {ReturnType<typeof computeProgress> | null} */
  let progressValue = null;
  const progress = (options = {}) => {
    const key = JSON.stringify([options.heightCm ?? null, options.targetWeightKg ?? null]);
    if (key !== progressKey) {
      progressValue = computeProgress(ctx, options);
      progressKey = key;
    }
    return progressValue;
  };
  const balance = memoize(() => muscleBalance(ctx));
  const split = memoize(() => detectSplit(ctx));
  const gaps = memoize(() => trainingGaps(ctx));
  const landmarks = memoize(() => volumeLandmarkReport(ctx));
  const antagonists = memoize(() => antagonistReport(ctx));
  const records = memoize(() => allTimeRecords(ctx));
  const timeline = memoize(() => recordTimeline(ctx, { limit: 40 }));
  const quality = memoize(() => dataQuality(ctx));
  const routines = memoize(() => routineAdherence(ctx));
  const relative = memoize(() => relativeStrengthReport(ctx));
  const today = memoize(() => recommendToday(ctx));
  const compareCache = new Map();
  const windowCache = new Map();

  return {
    userKey,
    ctx,
    overview,
    exercises,
    progress,
    balance,
    split,
    gaps,
    landmarks,
    antagonists,
    records,
    timeline,
    quality,
    routines,
    relative,
    today,
    compare(days = 28) {
      return cachedByDays(compareCache, days, (value) => comparePeriods(ctx, value));
    },
    window(days = 28) {
      return cachedByDays(windowCache, days, (value) => windowStats(ctx, { days: value }));
    },
    exercise(key) {
      return exerciseDetailFor(ctx, key);
    },
    exerciseRecords(key) {
      return personalRecordsFor(ctx, key);
    },
  };
}

export function getDerived(cached, userKey = 'anon') {
  const key = derivedKey(cached, userKey);
  const cachedEntry = store.get(key);
  if (cachedEntry) {
    store.delete(key);
    store.set(key, cachedEntry);
    return cachedEntry;
  }
  const derived = createDerived(cached, { userKey });
  store.set(key, derived);
  if (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    store.delete(oldest);
  }
  return derived;
}

export function invalidateDerived(userKey) {
  for (const key of [...store.keys()]) {
    if (key.startsWith(`${userKey}|`)) store.delete(key);
  }
}
