import { dayKey, round1, todayKey, addDays, daysBetween, weekKey, weekdayIndex, average } from './util.js';
import { workoutTotals } from './sets.js';
import { exerciseTotalsByKey } from './context.js';

const FREQ_WINDOW_DAYS = 183;
const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function workoutStats(workout, context = {}) {
  return workoutTotals(workout, context);
}

/** @param {import('../types.js').TrainingContext} ctx */
export function workoutPage(ctx, { query = '', from = '', to = '', page = 1, pageSize = 20 } = {}) {
  const needle = String(query).trim().toLowerCase();
  let list = ctx.workouts;
  if (needle) {
    list = list.filter(
      (workout) =>
        String(workout.title ?? '').toLowerCase().includes(needle) ||
        (workout.exercises ?? []).some((exercise) => String(exercise.title ?? '').toLowerCase().includes(needle)),
    );
  }
  if (from) list = list.filter((workout) => (dayKey(workout.start_time) ?? '') >= from);
  if (to) list = list.filter((workout) => (dayKey(workout.start_time) ?? '') <= to);
  const start = (page - 1) * pageSize;
  return {
    total: list.length,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(list.length / pageSize)),
    workouts: list.slice(start, start + pageSize).map((workout) => ({ ...workout, stats: ctx.totals(workout) })),
  };
}

export function streakDays(days, today = todayKey()) {
  const set = new Set(days);
  let cursor = set.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (set.has(cursor)) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

export function weekStreak(weekKeys, today = todayKey()) {
  const set = new Set(weekKeys.filter(Boolean));
  let cursor = weekKey(today);
  if (!set.has(cursor)) cursor = addDays(cursor, -7);
  let streak = 0;
  while (set.has(cursor)) {
    streak += 1;
    cursor = addDays(cursor, -7);
  }
  return streak;
}

export function longestRun(days, gapDays = 1) {
  const sorted = [...new Set(days)].sort();
  let best = 0;
  let run = 0;
  let previous = null;
  for (const day of sorted) {
    if (previous == null) run = 1;
    else run = daysBetween(previous, day) === gapDays ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }
  return best;
}

/** @param {import('../types.js').TrainingContext} ctx */
export function computeOverview(ctx) {
  const workouts = ctx.workouts;
  const chronological = [...workouts].sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
  const days = chronological.map((workout) => dayKey(workout.start_time)).filter(Boolean);
  const daySet = new Set(days);
  const months = new Map();
  const weeks = new Map();
  const weekdays = new Array(7).fill(0);
  let totalVolume = 0;
  let totalSets = 0;
  let effectiveSets = 0;
  let totalReps = 0;
  let totalMinutes = 0;
  let cardioMinutes = 0;
  let distanceMeters = 0;
  let heaviestKg = 0;
  let rpeSum = 0;
  let rpeCount = 0;
  let durationCount = 0;
  let warmupSets = 0;
  let rpeMissing = 0;
  const exerciseMap = new Map();

  for (const workout of chronological) {
    const totals = ctx.totals(workout);
    const day = dayKey(workout.start_time);
    totalVolume += totals.volumeKg;
    totalSets += totals.sets;
    effectiveSets += totals.effectiveSets;
    totalReps += totals.reps;
    totalMinutes += totals.durationMin ?? 0;
    cardioMinutes += totals.cardioMinutes ?? 0;
    distanceMeters += totals.distanceMeters ?? 0;
    warmupSets += totals.warmupSets ?? 0;
    rpeMissing += totals.rpeMissing ?? 0;
    heaviestKg = Math.max(heaviestKg, totals.heaviestKg ?? 0);
    if (totals.durationMin != null) durationCount += 1;
    if (totals.avgRpe != null) {
      rpeSum += totals.avgRpe * (totals.rpeLogged ?? 1);
      rpeCount += totals.rpeLogged ?? 1;
    }

    if (day) {
      const month = day.slice(0, 7);
      const monthEntry = months.get(month) ?? { month, workouts: 0, volumeKg: 0, minutes: 0, cardioMinutes: 0 };
      monthEntry.workouts += 1;
      monthEntry.volumeKg += totals.volumeKg;
      monthEntry.minutes += totals.durationMin ?? 0;
      monthEntry.cardioMinutes += totals.cardioMinutes ?? 0;
      months.set(month, monthEntry);

      const wKey = weekKey(day);
      const weekEntry = weeks.get(wKey) ?? { weekStart: wKey, sessions: 0, volumeKg: 0, effectiveSets: 0, minutes: 0 };
      weekEntry.sessions += 1;
      weekEntry.volumeKg += totals.volumeKg;
      weekEntry.effectiveSets += totals.effectiveSets;
      weekEntry.minutes += totals.durationMin ?? 0;
      weeks.set(wKey, weekEntry);

      const weekday = weekdayIndex(day);
      if (Number.isFinite(weekday)) weekdays[weekday] += 1;
    }

    for (const [key, stats] of exerciseTotalsByKey(ctx, workout)) {
      const entry = exerciseMap.get(key) ?? {
        title: stats.title,
        templateId: stats.templateId,
        primaryMuscle: stats.muscles.primary,
        kind: stats.kind,
        sessions: 0,
        sets: 0,
        effectiveSets: 0,
        volumeKg: 0,
        bestWeightKg: 0,
        bestReps: 0,
        bestE1rmKg: 0,
        lastDone: null,
      };
      entry.sessions += 1;
      entry.sets += stats.sets;
      entry.effectiveSets += stats.effectiveSets;
      entry.volumeKg += stats.volumeKg;
      entry.bestWeightKg = Math.max(entry.bestWeightKg, stats.heaviestKg);
      entry.bestReps = Math.max(entry.bestReps, stats.heaviestKg > 0 ? stats.topReps : 0);
      entry.bestE1rmKg = Math.max(entry.bestE1rmKg, stats.e1rmKg);
      if (day && (!entry.lastDone || day > entry.lastDone)) entry.lastDone = day;
      exerciseMap.set(key, entry);
    }
  }

  const today = todayKey();
  const frequencyCutoff = addDays(today, -(FREQ_WINDOW_DAYS - 1));
  const recentWorkouts = chronological.filter((workout) => {
    const day = dayKey(workout.start_time);
    return day && day >= frequencyCutoff && day <= today;
  });
  const freqSpanDays = days.length
    ? Math.min(FREQ_WINDOW_DAYS, Math.max(7, daysBetween(days[0], today) + 1))
    : FREQ_WINDOW_DAYS;

  const weekEntries = [...weeks.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart));
  const allWeekKeys = weekEntries.map((entry) => entry.weekStart);
  let totalWeeks = 1;
  if (allWeekKeys.length) {
    totalWeeks = Math.max(1, Math.round(daysBetween(allWeekKeys[0], weekKey(today)) / 7) + 1);
  }
  const consistencyPct = Math.min(100, Math.round((allWeekKeys.length / totalWeeks) * 100));
  const last12Weeks = [];
  for (let index = 11; index >= 0; index -= 1) {
    const start = addDays(weekKey(today), -index * 7);
    const entry = weeks.get(start);
    last12Weeks.push({
      weekStart: start,
      sessions: entry?.sessions ?? 0,
      volumeKg: Math.round(entry?.volumeKg ?? 0),
      effectiveSets: round1(entry?.effectiveSets ?? 0),
      minutes: Math.round(entry?.minutes ?? 0),
    });
  }

  const monthKeys = [...months.keys()].sort();
  const thisMonth = months.get(today.slice(0, 7)) ?? { workouts: 0, volumeKg: 0, minutes: 0 };
  const topExercises = [...exerciseMap.values()]
    .sort((a, b) => b.volumeKg - a.volumeKg)
    .slice(0, 12)
    .map((entry) => ({
      ...entry,
      volumeKg: Math.round(entry.volumeKg),
      effectiveSets: round1(entry.effectiveSets),
      bestWeightKg: round1(entry.bestWeightKg),
      bestE1rmKg: round1(entry.bestE1rmKg),
    }));

  const bodyweightSeries = ctx.measurements
    .filter((entry) => Number(entry.weight_kg) > 0)
    .map((entry) => ({ date: dayKey(entry.date) ?? '', weightKg: Number(entry.weight_kg) }))
    .filter((entry) => entry.date)
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    totalWorkouts: chronological.length,
    totalVolumeKg: Math.round(totalVolume),
    totalSets,
    effectiveSets: round1(effectiveSets),
    totalReps,
    totalMinutes: Math.round(totalMinutes),
    avgDurationMin: durationCount ? Math.round(totalMinutes / durationCount) : null,
    avgRpe: rpeCount ? round1(rpeSum / rpeCount) : null,
    workoutsPerWeek: round1(recentWorkouts.length / (freqSpanDays / 7)),
    frequencyWindowDays: freqSpanDays,
    consistencyPct,
    currentStreakDays: streakDays([...daySet], today),
    longestStreakDays: longestRun([...daySet]),
    currentWeekStreak: weekStreak(allWeekKeys, today),
    longestWeekStreak: longestRun(allWeekKeys, 7),
    workoutsThisMonth: thisMonth.workouts,
    volumeThisMonthKg: Math.round(thisMonth.volumeKg),
    firstWorkout: chronological[0]?.start_time ?? null,
    lastWorkout: chronological[chronological.length - 1]?.start_time ?? null,
    lastWorkoutDay: days.length ? days[days.length - 1] : null,
    daysSinceLastWorkout: days.length ? daysBetween(days[days.length - 1], today) : null,
    weekdays: WEEKDAY_LABELS.map((label, index) => ({ label, count: weekdays[index] })),
    monthly: monthKeys.map((month) => ({
      month,
      workouts: months.get(month).workouts,
      volumeKg: Math.round(months.get(month).volumeKg),
      minutes: Math.round(months.get(month).minutes),
      cardioMinutes: Math.round(months.get(month).cardioMinutes ?? 0),
    })),
    last12Weeks,
    topExercises,
    cardioMinutes: Math.round(cardioMinutes),
    distanceMeters: Math.round(distanceMeters),
    heaviestKg: round1(heaviestKg),
    warmupSets,
    rpeMissing,
    bodyweight: bodyweightSeries.length
      ? {
          latestKg: round1(bodyweightSeries[bodyweightSeries.length - 1].weightKg),
          firstKg: round1(bodyweightSeries[0].weightKg),
          samples: bodyweightSeries.length,
          latestDate: bodyweightSeries[bodyweightSeries.length - 1].date,
        }
      : null,
    weeklyAverageKg: last12Weeks.length ? Math.round(average(last12Weeks.slice(-4).map((week) => week.volumeKg))) : 0,
    generatedAt: new Date().toISOString(),
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function weeklyVolume(ctx, { weeks = 12 } = {}) {
  return computeOverview(ctx).last12Weeks.slice(-weeks);
}

/** @param {import('../types.js').TrainingContext} ctx */
export function consistencySeries(ctx, { weeks = 12 } = {}) {
  return computeOverview(ctx).last12Weeks.slice(-weeks);
}
