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

function cachedByKey(cache, key, compute) {
  if (cache.has(key)) {
    const entry = cache.get(key);
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }
  const entry = compute();
  cache.set(key, entry);
  if (cache.size > MAX_QUERY_ENTRIES) cache.delete(cache.keys().next().value);
  return entry;
}

function dayNumber(value, fallback = 28, min = 1) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.min(3650, Math.max(min, Math.trunc(numeric))) : fallback;
}

function cachedByDays(cache, value, compute, fallback = 28, min = 1) {
  const days = dayNumber(value, fallback, min);
  return cachedByKey(cache, days, () => compute(days));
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
  const split = memoize(() => detectSplit(ctx));
  const records = memoize(() => allTimeRecords(ctx));
  const quality = memoize(() => dataQuality(ctx));
  const routines = memoize(() => routineAdherence(ctx));
  const relative = memoize(() => relativeStrengthReport(ctx));
  const balanceCache = new Map();
  const landmarkCache = new Map();
  const antagonistCache = new Map();
  const gapCache = new Map();
  const todayCache = new Map();
  const timelineCache = new Map();
  const compareCache = new Map();
  const windowCache = new Map();
  const exerciseCache = new Map();
  const exerciseRecordCache = new Map();

  const balance = (days = 28) => cachedByDays(balanceCache, days, (value) => muscleBalance(ctx, { days: value }));

  return {
    userKey,
    ctx,
    overview,
    exercises,
    progress,
    balance,
    split,
    gaps(thresholdDays = 10) {
      return cachedByDays(gapCache, thresholdDays, (value) => trainingGaps(ctx, { thresholdDays: value, balance: balance() }), 10);
    },
    landmarks(days = 28) {
      return cachedByDays(landmarkCache, days, (value) => volumeLandmarkReport(ctx, { days: value, balance: balance(value) }));
    },
    antagonists(days = 28) {
      return cachedByDays(antagonistCache, days, (value) => antagonistReport(ctx, { days: value, balance: balance(value) }));
    },
    records,
    timeline(days = 0, limit = 40) {
      const normalizedDays = dayNumber(days, 0, 0);
      const normalizedLimit = dayNumber(limit, 40);
      return cachedByKey(timelineCache, `${normalizedDays}|${normalizedLimit}`, () =>
        recordTimeline(ctx, { days: normalizedDays, limit: normalizedLimit }),
      );
    },
    quality,
    routines,
    relative,
    today(forceType = null) {
      return cachedByKey(todayCache, forceType ?? 'auto', () =>
        recommendToday(ctx, { forceType, balance: balance(), split: split(), repertoire: exercises() }),
      );
    },
    compare(days = 28) {
      return cachedByDays(compareCache, days, (value) => comparePeriods(ctx, value));
    },
    window(days = 28) {
      return cachedByDays(windowCache, days, (value) => windowStats(ctx, { days: value }));
    },
    exercise(key) {
      return cachedByKey(exerciseCache, key, () => exerciseDetailFor(ctx, key));
    },
    exerciseRecords(key) {
      return cachedByKey(exerciseRecordCache, key, () => personalRecordsFor(ctx, key));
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
