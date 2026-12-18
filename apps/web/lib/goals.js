import { addDays, clamp, dayKey, daysBetween, round1, todayKey } from './util.js';

export const DEFAULT_GOALS = {
  heightCm: null,
  bodyweightGoalKg: null,
  bodyFatGoalPct: null,
  targetDate: null,
  weeklySessionTarget: 3,
  deloadEveryWeeks: 6,
  liftGoals: [],
  updatedAt: null,
};

function optionalNumber(value, min, max, integer = false) {
  if (value == null || value === '' || typeof value === 'boolean' || typeof value === 'object') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const clamped = clamp(n, min, max);
  return integer ? Math.round(clamped) : clamped;
}

function optionalDate(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : null;
}

function sanitizeLiftGoals(value) {
  if (!Array.isArray(value)) return [];
  const byExercise = new Map();
  for (const goal of value) {
    const exercise = String(goal?.exercise ?? '').trim().slice(0, 80);
    const targetKg = optionalNumber(goal?.targetKg, 1, 500);
    if (!exercise || targetKg == null) continue;
    byExercise.set(exercise.toLowerCase(), {
      exercise,
      targetKg,
      targetDate: optionalDate(goal?.targetDate),
    });
  }
  return [...byExercise.values()].slice(0, 12);
}

export function sanitizeGoals(input = {}, previous = {}) {
  const merged = {
    ...DEFAULT_GOALS,
    heightCm: optionalNumber(previous.heightCm, 100, 250),
    bodyweightGoalKg: optionalNumber(previous.bodyweightGoalKg, 30, 250),
    bodyFatGoalPct: optionalNumber(previous.bodyFatGoalPct, 3, 60),
    targetDate: optionalDate(previous.targetDate),
    weeklySessionTarget: optionalNumber(previous.weeklySessionTarget, 1, 14, true) ?? DEFAULT_GOALS.weeklySessionTarget,
    deloadEveryWeeks: optionalNumber(previous.deloadEveryWeeks, 3, 12, true) ?? DEFAULT_GOALS.deloadEveryWeeks,
    liftGoals: sanitizeLiftGoals(previous.liftGoals),
  };
  return {
    heightCm: input.heightCm === null ? null : optionalNumber(input.heightCm, 100, 250) ?? merged.heightCm,
    bodyweightGoalKg:
      input.bodyweightGoalKg === null ? null : optionalNumber(input.bodyweightGoalKg, 30, 250) ?? merged.bodyweightGoalKg,
    bodyFatGoalPct:
      input.bodyFatGoalPct === null ? null : optionalNumber(input.bodyFatGoalPct, 3, 60) ?? merged.bodyFatGoalPct,
    targetDate: input.targetDate === null ? null : optionalDate(input.targetDate) ?? merged.targetDate,
    weeklySessionTarget: optionalNumber(input.weeklySessionTarget, 1, 14, true) ?? merged.weeklySessionTarget,
    deloadEveryWeeks: optionalNumber(input.deloadEveryWeeks, 3, 12, true) ?? merged.deloadEveryWeeks,
    liftGoals: Array.isArray(input.liftGoals) ? sanitizeLiftGoals(input.liftGoals) : merged.liftGoals,
    updatedAt: new Date().toISOString(),
  };
}

function findExercise(exercises, needle) {
  const text = String(needle ?? '').toLowerCase();
  if (!text) return null;
  const exact = exercises.find((entry) => entry.title.toLowerCase() === text);
  if (exact) return exact;
  const matches = exercises.filter((entry) => entry.title.toLowerCase().includes(text));
  if (!matches.length) return null;
  return matches.reduce((best, entry) => (entry.bestE1rmKg > best.bestE1rmKg ? entry : best), matches[0]);
}

function projection(currentValue, targetValue, slopePerWeek) {
  if (slopePerWeek == null || Math.abs(slopePerWeek) < 0.01) return null;
  const delta = targetValue - currentValue;
  const weeks = delta / slopePerWeek;
  if (!Number.isFinite(weeks) || weeks < 0) return null;
  return { weeks: round1(weeks), date: addDays(todayKey(), Math.round(weeks * 7)) };
}

export function goalProgress({ goals, overview, weight, composition, measurements, exercises }) {
  const merged = { ...DEFAULT_GOALS, ...(goals ?? {}) };
  const liftResults = [];
  for (const goal of merged.liftGoals ?? []) {
    const entry = findExercise(exercises ?? [], goal.exercise);
    if (!entry) {
      liftResults.push({
        exercise: goal.exercise,
        targetKg: goal.targetKg,
        targetDate: goal.targetDate ?? null,
        matched: false,
        status: 'unmatched',
        detail: 'No logged exercise matches this goal — log the lift once in Hevy, then set the goal again.',
      });
      continue;
    }
    const current = entry.bestE1rmKg || entry.currentE1rmKg || 0;
    const projectionResult = projection(current, goal.targetKg, entry.trendSlopeKgPerWeek);
    const achieved = current >= goal.targetKg;
    const behind = !achieved && (!projectionResult || (goal.targetDate && projectionResult.date > goal.targetDate));
    liftResults.push({
      exercise: goal.exercise,
      matched: true,
      matchedTitle: entry.title,
      key: entry.key ?? null,
      currentE1rmKg: round1(current),
      targetKg: goal.targetKg,
      progressPct: goal.targetKg > 0 ? round1((current / goal.targetKg) * 100) : null,
      weeksNeeded: projectionResult?.weeks ?? null,
      projectedDate: projectionResult?.date ?? null,
      targetDate: goal.targetDate ?? null,
      slopeKgPerWeek: entry.trendSlopeKgPerWeek ?? null,
      status: achieved ? 'achieved' : behind ? 'behind' : 'on_track',
      detail: achieved
        ? `Estimated 1RM ${round1(current)} kg already exceeds the ${goal.targetKg} kg target.`
        : projectionResult
          ? `At ${entry.trendSlopeKgPerWeek} kg/wk you reach ${goal.targetKg} kg around ${projectionResult.date}.`
          : 'No positive strength trend on this lift yet — build a base before projecting.',
    });
  }

  const latestWeight =
    weight?.series?.length ? weight.series[weight.series.length - 1].weightKg : measurements?.latest?.weight_kg ?? null;
  const weightSlope = weight?.rolling?.kgPerWeek ?? weight?.trend?.slopeKgPerWeek ?? null;
  /** @type {Record<string, unknown> | null} */
  let bodyweight = null;
  if (merged.bodyweightGoalKg != null && latestWeight != null) {
    const projectionResult = projection(latestWeight, merged.bodyweightGoalKg, weightSlope);
    bodyweight = {
      currentKg: round1(latestWeight),
      targetKg: merged.bodyweightGoalKg,
      slopeKgPerWeek: weightSlope,
      toGoKg: round1(merged.bodyweightGoalKg - latestWeight),
      weeksNeeded: projectionResult?.weeks ?? null,
      projectedDate: projectionResult?.date ?? null,
      targetDate: merged.targetDate ?? null,
      status:
        Math.abs(merged.bodyweightGoalKg - latestWeight) < 0.3
          ? 'achieved'
          : !projectionResult || (merged.targetDate && projectionResult.date > merged.targetDate)
            ? 'behind'
            : 'on_track',
    };
  }

  const latestFat = composition?.latestFatPercent ?? null;
  /** @type {Record<string, unknown> | null} */
  let bodyFat = null;
  if (merged.bodyFatGoalPct != null && latestFat != null) {
    bodyFat = {
      currentPercent: latestFat,
      targetPercent: merged.bodyFatGoalPct,
      toGoPercent: round1(merged.bodyFatGoalPct - latestFat),
      status: latestFat <= merged.bodyFatGoalPct ? 'achieved' : 'in_progress',
    };
  }

  const perWeek = overview?.workoutsPerWeek ?? 0;
  return {
    goals: merged,
    bodyweight,
    bodyFat,
    lifts: liftResults,
    weeklyTarget: {
      target: merged.weeklySessionTarget,
      current: perWeek,
      progressPct: merged.weeklySessionTarget > 0 ? round1((perWeek / merged.weeklySessionTarget) * 100) : null,
      status: perWeek >= merged.weeklySessionTarget ? 'achieved' : 'behind',
    },
    deloadCadence: {
      everyWeeks: merged.deloadEveryWeeks,
      note: `Plan a deload every ${merged.deloadEveryWeeks} weeks of hard training.`,
    },
    hasGoals:
      merged.bodyweightGoalKg != null || merged.bodyFatGoalPct != null || (merged.liftGoals ?? []).length > 0,
    updatedAt: merged.updatedAt ?? null,
    measuredAt: dayKey(todayKey()),
    context: {
      weeksSinceFirstWorkout: overview?.firstWorkout ? Math.floor(daysBetween(dayKey(overview.firstWorkout), todayKey()) / 7) : null,
    },
  };
}
