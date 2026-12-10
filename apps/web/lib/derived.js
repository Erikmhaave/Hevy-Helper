import { createTrainingContext } from './context.js';
import { computeOverview } from './analytics.js';
import { computeProgress } from './progress.js';
import { allTimeRecords, exerciseDetailFor, exerciseList, personalRecordsFor, recordTimeline, warmupFor } from './exercises.js';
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
    Array.isArray(cached?.templates) ? cached.templates.length : 0,
    Array.isArray(cached?.routines) ? cached.routines.length : 0,
    Array.isArray(cached?.workouts) ? cached.workouts.length : 0,
  ].join('|');
}

export function createDerived(cached, { userKey = 'anon' } = {}) {
  const ctx = createTrainingContext(cached);
  const overview = memoize(() => computeOverview(ctx));
  const exercises = memoize(() => exerciseList(ctx));
  const progress = memoize(() => computeProgress(ctx));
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
      if (!compareCache.has(days)) compareCache.set(days, comparePeriods(ctx, days));
      return compareCache.get(days);
    },
    window(days = 28) {
      if (!windowCache.has(days)) windowCache.set(days, windowStats(ctx, { days }));
      return windowCache.get(days);
    },
    exercise(key) {
      return exerciseDetailFor(ctx, key);
    },
    exerciseRecords(key) {
      return personalRecordsFor(ctx, key);
    },
    warmup(key) {
      return warmupFor(ctx, key);
    },
  };
}

export function getDerived(cached, userKey = 'anon') {
  const key = derivedKey(cached, userKey);
  const cachedEntry = store.get(key);
  if (cachedEntry) return cachedEntry;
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
