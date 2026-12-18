import { dayKey, round1, sum, todayKey, addDays, daysBetween } from './util.js';
import { classifyRelativeStrength, STRENGTH_REFERENCE } from './strength.js';
import { exerciseTotalsByKey } from './context.js';
import { LOWER_MUSCLES, UPPER_MUSCLES, musclesForExercise } from './taxonomy.js';

export function inWindow(workout, { startDay, endDay }) {
  const day = dayKey(workout?.start_time);
  if (!day) return false;
  return day >= startDay && day <= endDay;
}

export function windowBounds(days, endDay = todayKey()) {
  const numeric = Number(days);
  const safeDays = Number.isFinite(numeric) ? Math.min(3650, Math.max(1, Math.round(numeric))) : 28;
  return { days: safeDays, startDay: addDays(endDay, -(safeDays - 1)), endDay };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function windowStats(ctx, { days = 28, endDay = todayKey() } = {}) {
  const bounds = windowBounds(days, endDay);
  const workouts = ctx.workouts.filter((workout) => inWindow(workout, bounds));
  const exercises = new Map();
  const muscles = new Map();
  let volume = 0;
  let effectiveSets = 0;
  let sets = 0;
  let reps = 0;
  let minutes = 0;
  let rpeSum = 0;
  let rpeCount = 0;
  let cardioMinutes = 0;
  let meters = 0;
  let bodyweightSets = 0;
  let rpeMissing = 0;

  for (const workout of workouts) {
    const totals = ctx.totals(workout);
    volume += totals.volumeKg;
    effectiveSets += totals.effectiveSets;
    sets += totals.sets;
    reps += totals.reps;
    minutes += totals.durationMin ?? 0;
    cardioMinutes += totals.cardioMinutes ?? 0;
    meters += totals.distanceMeters ?? 0;
    rpeMissing += totals.rpeMissing ?? 0;
    bodyweightSets += totals.bodyweightSets ?? 0;
    if (totals.avgRpe != null) {
      rpeSum += totals.avgRpe * (totals.rpeLogged ?? 1);
      rpeCount += totals.rpeLogged ?? 1;
    }
    for (const [key, stats] of exerciseTotalsByKey(ctx, workout)) {
      const entry = exercises.get(key) ?? {
        key,
        title: stats.title,
        sessions: 0,
        sets: 0,
        effectiveSets: 0,
        volumeKg: 0,
        bestE1rmKg: 0,
        topSet: null,
        lastDone: null,
      };
      entry.sessions += 1;
      entry.sets += stats.sets;
      entry.effectiveSets += stats.effectiveSets;
      entry.volumeKg += stats.volumeKg;
      if (stats.e1rmKg > entry.bestE1rmKg) {
        entry.bestE1rmKg = stats.e1rmKg;
        entry.topSet = stats.topSet;
      }
      const day = dayKey(workout.start_time);
      if (day && (!entry.lastDone || day > entry.lastDone)) entry.lastDone = day;
      exercises.set(key, entry);

      const { primary, secondary } = stats.muscles;
      const addMuscle = (muscle, factor) => {
        if (!muscle || muscle === 'other') return;
        const current = muscles.get(muscle) ?? { muscle, sets: 0, effectiveSets: 0, sessions: 0 };
        current.sets += stats.sets * factor;
        current.effectiveSets += stats.effectiveSets * factor;
        current.sessions += 1;
        muscles.set(muscle, current);
      };
      addMuscle(primary, 1);
      for (const muscle of secondary ?? []) addMuscle(muscle, 0.5);
    }
  }

  for (const muscle of muscles.values()) {
    muscle.sets = round1(muscle.sets);
    muscle.effectiveSets = round1(muscle.effectiveSets);
  }

  const bodyweightEntry = ctx.measurements.find((entry) => {
    const entryDay = dayKey(entry.date);
    return entryDay != null && entryDay >= bounds.startDay && entryDay <= bounds.endDay && Number(entry.weight_kg) > 0;
  });

  return {
    ...bounds,
    sessions: workouts.length,
    volumeKg: Math.round(volume),
    effectiveSets: round1(effectiveSets),
    sets,
    reps,
    minutes: Math.round(minutes),
    avgDurationMin: workouts.length ? Math.round(minutes / workouts.length) : null,
    avgRpe: rpeCount ? round1(rpeSum / rpeCount) : null,
    cardioMinutes: Math.round(cardioMinutes),
    distanceMeters: Math.round(meters),
    bodyweightSets,
    rpeMissing,
    bodyweightKg: bodyweightEntry ? round1(bodyweightEntry.weight_kg) : null,
    muscles: [...muscles.values()].sort((a, b) => b.effectiveSets - a.effectiveSets),
    exercises: [...exercises.values()].sort((a, b) => b.volumeKg - a.volumeKg),
  };
}

function delta(current, previous, field) {
  const a = current[field];
  const b = previous[field];
  if (a == null || b == null) return null;
  const absolute = round1(a - b);
  return {
    absolute,
    pct: b === 0 ? null : Math.round(((a - b) / Math.abs(b)) * 1000) / 10,
    direction: absolute > 0 ? 'up' : absolute < 0 ? 'down' : 'flat',
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function comparePeriods(ctx, days = 28, endDay = todayKey()) {
  const current = windowStats(ctx, { days, endDay });
  const previous = windowStats(ctx, { days, endDay: addDays(current.startDay, -1) });
  const muscleShift = [];
  const muscleKeys = new Set([...current.muscles.map((m) => m.muscle), ...previous.muscles.map((m) => m.muscle)]);
  for (const muscle of muscleKeys) {
    const now = current.muscles.find((m) => m.muscle === muscle)?.effectiveSets ?? 0;
    const before = previous.muscles.find((m) => m.muscle === muscle)?.effectiveSets ?? 0;
    if (now === 0 && before === 0) continue;
    muscleShift.push({
      muscle,
      current: round1(now),
      previous: round1(before),
      change: round1(now - before),
    });
  }
  muscleShift.sort((a, b) => b.change - a.change);

  const liftShift = [];
  const currentByKey = new Map(current.exercises.map((e) => [e.key, e]));
  for (const before of previous.exercises) {
    if (before.sessions < 2 || before.bestE1rmKg <= 0) continue;
    const now = currentByKey.get(before.key);
    if (!now || now.bestE1rmKg <= 0) continue;
    liftShift.push({
      key: before.key,
      title: now.title,
      currentE1rmKg: now.bestE1rmKg,
      previousE1rmKg: before.bestE1rmKg,
      changeKg: round1(now.bestE1rmKg - before.bestE1rmKg),
      sessionsPrevious: before.sessions,
      sessionsCurrent: now.sessions,
    });
  }
  liftShift.sort((a, b) => b.changeKg - a.changeKg);

  const currentWeightTrend = bodyweightSlope(ctx, current);
  const previousWeightTrend = bodyweightSlope(ctx, previous);
  const weightTrend = currentWeightTrend
    ? {
        ...currentWeightTrend,
        currentEpisode: current.bodyweightKg,
        previousKgPerWeek: previousWeightTrend?.kgPerWeek ?? null,
        previousSamples: previousWeightTrend?.samples ?? 0,
        kgPerWeekChange:
          previousWeightTrend ? round1(currentWeightTrend.kgPerWeek - previousWeightTrend.kgPerWeek) : null,
      }
    : null;

  return {
    windowDays: current.days,
    current: summarizeForCompare(current),
    previous: summarizeForCompare(previous),
    deltas: {
      sessions: delta(current, previous, 'sessions'),
      volumeKg: delta(current, previous, 'volumeKg'),
      effectiveSets: delta(current, previous, 'effectiveSets'),
      sets: delta(current, previous, 'sets'),
      minutes: delta(current, previous, 'minutes'),
      avgRpe: delta(current, previous, 'avgRpe'),
    },
    muscleShift,
    liftShift,
    weightTrend,
  };
}

function summarizeForCompare(stats) {
  return {
    startDay: stats.startDay,
    endDay: stats.endDay,
    sessions: stats.sessions,
    volumeKg: stats.volumeKg,
    effectiveSets: stats.effectiveSets,
    sets: stats.sets,
    reps: stats.reps,
    minutes: stats.minutes,
    avgRpe: stats.avgRpe,
    cardioMinutes: stats.cardioMinutes,
    distanceMeters: stats.distanceMeters,
    bodyweightKg: stats.bodyweightKg,
    muscles: stats.muscles.slice(0, 12),
  };
}

function bodyweightSlope(ctx, window) {
  const byDay = new Map();
  for (const entry of ctx.measurements) {
    const day = dayKey(entry.date);
    const kg = Number(entry.weight_kg);
    if (!day || day < window.startDay || day > window.endDay || !(kg > 0) || !Number.isFinite(kg)) continue;
    byDay.set(day, kg);
  }
  const entries = [...byDay.entries()].map(([day, kg]) => ({ day, kg })).sort((a, b) => a.day.localeCompare(b.day));
  if (entries.length < 2) return null;
  const first = entries[0];
  const last = entries[entries.length - 1];
  const span = Math.max(1, daysBetween(first.day, last.day));
  const slope = ((last.kg - first.kg) / span) * 7;
  return {
    samples: entries.length,
    firstKg: round1(first.kg),
    lastKg: round1(last.kg),
    changeKg: round1(last.kg - first.kg),
    kgPerWeek: round1(slope),
    startDay: window.startDay,
    endDay: window.endDay,
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function relativeStrengthReport(ctx, { days = 84, endDay = todayKey() } = {}) {
  const stats = windowStats(ctx, { days, endDay });
  const bodyweight =
    stats.bodyweightKg ??
    ctx.measurements.find((entry) => Number(entry.weight_kg) > 0)?.weight_kg ??
    null;
  const lifts = [];
  for (const [referenceKey, reference] of Object.entries(STRENGTH_REFERENCE)) {
    const matches = stats.exercises.filter((exercise) => reference.patterns.some((pattern) => pattern.test(String(exercise.title).toLowerCase())));
    if (!matches.length) continue;
    const best = matches.reduce((top, exercise) => (exercise.bestE1rmKg > (top?.bestE1rmKg ?? 0) ? exercise : top), null);
    if (!best || best.bestE1rmKg <= 0) continue;
    const ratio = bodyweight && bodyweight > 0 ? best.bestE1rmKg / bodyweight : null;
    lifts.push({
      key: referenceKey,
      label: reference.label,
      exercise: best.title,
      e1rmKg: best.bestE1rmKg,
      sessions: best.sessions,
      ratio: ratio == null ? null : Math.round(ratio * 100) / 100,
      classification: ratio == null ? null : classifyRelativeStrength(ratio, reference.ratios),
    });
  }
  const pushSets = sum(stats.muscles.filter((m) => ['chest', 'shoulders', 'triceps'].includes(m.muscle)).map((m) => m.effectiveSets));
  const pullSets = sum(stats.muscles.filter((m) => ['lats', 'upper_back', 'biceps', 'traps', 'forearms'].includes(m.muscle)).map((m) => m.effectiveSets));
  const upperSets = sum(stats.muscles.filter((m) => UPPER_MUSCLES.has(m.muscle)).map((m) => m.effectiveSets));
  const lowerSets = sum(stats.muscles.filter((m) => LOWER_MUSCLES.has(m.muscle)).map((m) => m.effectiveSets));
  const quads = stats.muscles.find((m) => m.muscle === 'quadriceps')?.effectiveSets ?? 0;
  const hams = stats.muscles.find((m) => m.muscle === 'hamstrings')?.effectiveSets ?? 0;

  return {
    windowDays: stats.days,
    bodyweightKg: bodyweight == null ? null : round1(bodyweight),
    lifts,
    ratios: {
      pushPull: pullSets > 0 ? Math.round((pushSets / pullSets) * 100) / 100 : null,
      upperLower: lowerSets > 0 ? Math.round((upperSets / lowerSets) * 100) / 100 : null,
      quadHam: hams > 0 ? Math.round((quads / hams) * 100) / 100 : null,
      pushEffectiveSets: round1(pushSets),
      pullEffectiveSets: round1(pullSets),
      upperEffectiveSets: round1(upperSets),
      lowerEffectiveSets: round1(lowerSets),
    },
    symmetry: girthSymmetry(ctx),
    note: 'Relative strength tiers are heuristic reference bands (ratio of est. 1RM to body weight); the app does not know age, sex or training age.',
  };
}

const GIRTH_PAIRS = [
  ['bicep', 'left_bicep_cm', 'right_bicep_cm'],
  ['forearm', 'left_forearm_cm', 'right_forearm_cm'],
  ['thigh', 'left_thigh_cm', 'right_thigh_cm'],
  ['calf', 'left_calf_cm', 'right_calf_cm'],
];

/** @param {import('../types.js').TrainingContext} ctx */
export function girthSymmetry(ctx) {
  const latest = ctx.measurements[0];
  if (!latest) return [];
  const out = [];
  for (const [label, leftField, rightField] of GIRTH_PAIRS) {
    const left = Number(latest[leftField]);
    const right = Number(latest[rightField]);
    if (!(left > 0) || !(right > 0)) continue;
    out.push({
      label,
      leftCm: left,
      rightCm: right,
      diffCm: round1(left - right),
      diffPct: round1(((left - right) / Math.max(left, right)) * 100),
      dominant: Math.abs(left - right) < 0.5 ? 'even' : left > right ? 'left' : 'right',
    });
  }
  return out;
}

/** @param {import('../types.js').TrainingContext} ctx */
export function muscleSeriesFor(ctx, muscle, weeks = 12, endDay = todayKey()) {
  const out = [];
  for (let week = weeks - 1; week >= 0; week -= 1) {
    const weekEnd = addDays(endDay, -week * 7);
    const weekStart = addDays(weekEnd, -6);
    let sets = 0;
    for (const workout of ctx.workouts) {
      const day = dayKey(workout.start_time);
      if (!day || day < weekStart || day > weekEnd) continue;
      for (const exercise of workout.exercises ?? []) {
        const stats = ctx.exerciseTotals(workout, exercise);
        const { primary, secondary } = musclesForExercise(ctx.taxonomy, exercise);
        if (primary === muscle) sets += stats.effectiveSets;
        else if (secondary.includes(muscle)) sets += stats.effectiveSets * 0.5;
      }
    }
    out.push({ weekStart, weekEnd, effectiveSets: round1(sets) });
  }
  return out;
}

/** @param {import('../types.js').TrainingContext} ctx */
export function e1rmSeriesForExercise(ctx, key, limit = 30) {
  const points = [];
  for (const workout of [...ctx.workouts].reverse()) {
    for (const [exerciseKey, stats] of exerciseTotalsByKey(ctx, workout)) {
      if (exerciseKey !== key) continue;
      const best = stats.topSet;
      if (best && best.e1rmKg > 0) points.push({ date: dayKey(workout.start_time), e1rmKg: best.e1rmKg, weightKg: best.weightKg, reps: best.reps, rpe: best.rpe });
      else if (stats.topReps > 0) points.push({ date: dayKey(workout.start_time), reps: stats.topReps });
    }
  }
  return points.slice(-limit);
}

/** @param {import('../types.js').TrainingContext} ctx */
export function bestE1rmOf(ctx, exerciseTitle) {
  let best = 0;
  const needle = String(exerciseTitle ?? '').toLowerCase();
  for (const workout of ctx.workouts) {
    for (const stats of exerciseTotalsByKey(ctx, workout).values()) {
      if (!String(stats.title ?? '').toLowerCase().includes(needle)) continue;
      if (stats.e1rmKg > best) best = stats.e1rmKg;
    }
  }
  return best > 0 ? round1(best) : null;
}
