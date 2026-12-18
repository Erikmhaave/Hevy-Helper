import { bodyweightAt, exerciseKind, normalizeSet, workoutLoadKg, workoutTotals } from './sets.js';
import { buildTaxonomy, musclesForExercise } from './taxonomy.js';
import { dayKey, num, round1, sortByDateDesc, todayKey } from './util.js';
import { estimate1rmRpe, estimate1rmBand } from './strength.js';

export const WORKING_TYPES = new Set(['normal', 'dropset', 'failure']);

/**
 * @param {import('../types.js').CachedData} [cached]
 * @returns {import('../types.js').TrainingContext}
 */
export function createTrainingContext(cached = {}) {
  const today = todayKey();
  const rawWorkouts = Array.isArray(cached.workouts) ? cached.workouts : [];
  const rawMeasurements = Array.isArray(cached.measurements) ? cached.measurements : [];
  const workouts = sortByDateDesc(
    rawWorkouts.filter((workout) => {
      const day = dayKey(workout?.start_time);
      return day && day <= today;
    }),
  );
  const measurements = sortByDateDesc(
    rawMeasurements.filter((entry) => {
      const day = dayKey(entry?.date);
      return day && day <= today;
    }),
    'date',
  );
  const taxonomy = buildTaxonomy(Array.isArray(cached.templates) ? cached.templates : [], workouts);
  const workoutCache = new Map();
  const loadCache = new Map();
  const exerciseCache = new WeakMap();
  const attributionCache = new WeakMap();

  const bodyweightFor = (iso) => bodyweightAt(measurements, dayKey(iso));

  const context = {
    workouts,
    measurements,
    taxonomy,
    profile: cached.profile ?? null,
    syncedAt: cached.syncedAt ?? null,
    lastCompleteSyncAt: cached.lastCompleteSyncAt ?? null,
    templatesSyncedAt: cached.templatesSyncedAt ?? null,
    routines: Array.isArray(cached.routines) ? cached.routines : [],
    routinesSyncedAt: cached.routinesSyncedAt ?? null,
    scopeWarnings: Array.isArray(cached.scopeWarnings) ? cached.scopeWarnings : [],
    exclusions: {
      invalidWorkouts: rawWorkouts.length - workouts.length - rawWorkouts.filter((workout) => (dayKey(workout?.start_time) ?? '') > today).length,
      futureWorkouts: rawWorkouts.filter((workout) => (dayKey(workout?.start_time) ?? '') > today).length,
      invalidMeasurements: rawMeasurements.length - measurements.length - rawMeasurements.filter((entry) => (dayKey(entry?.date) ?? '') > today).length,
      futureMeasurements: rawMeasurements.filter((entry) => (dayKey(entry?.date) ?? '') > today).length,
    },
    bodyweightFor,
    bodyweightKg: (iso) => bodyweightFor(iso)?.weightKg ?? null,
    totals(workout) {
      if (!workout?.id) {
        return workoutTotals(workout, { templates: taxonomy, bodyweightKg: context.bodyweightKg(workout?.start_time) });
      }
      if (!workoutCache.has(workout.id)) {
        workoutCache.set(
          workout.id,
          workoutTotals(workout, { templates: taxonomy, bodyweightKg: context.bodyweightKg(workout.start_time) }),
        );
      }
      return workoutCache.get(workout.id);
    },
    load(workout) {
      if (!workout?.id) return workoutLoadKg(workout, { templates: taxonomy, bodyweightKg: context.bodyweightKg(workout?.start_time) });
      if (!loadCache.has(workout.id)) {
        loadCache.set(workout.id, workoutLoadKg(workout, { templates: taxonomy, bodyweightKg: context.bodyweightKg(workout.start_time) }));
      }
      return loadCache.get(workout.id);
    },
    exerciseTotals(workout, exercise) {
      const cacheable = !!exercise && typeof exercise === 'object';
      if (cacheable && exerciseCache.has(exercise)) return exerciseCache.get(exercise);
      const kind = exerciseKind(exercise, taxonomy.get(exercise?.exercise_template_id));
      const bodyweight = context.bodyweightKg(workout?.start_time);
      let sets = 0;
      let volume = 0;
      let reps = 0;
      let seconds = 0;
      let meters = 0;
      let effectiveSets = 0;
      let rpeSum = 0;
      let rpeCount = 0;
      let rpeMissing = 0;
      let heaviest = 0;
      let bodyweightMissingSets = 0;
      let invalidSets = 0;
      /** @type {{ weightKg: number, effectiveWeightKg: number, reps: number, rpe: number | null } | null} */
      let heaviestSet = null;
      /** @type {{ weightKg: number, effectiveWeightKg: number, reps: number, rpe: number | null } | null} */
      let repSet = null;
      let topReps = 0;
      let bestE1rm = 0;
      /** @type {import('../types.js').TopSet | null} */
      let topSet = null;
      for (const raw of exercise?.sets ?? []) {
        const set = normalizeSet(raw, { kind, bodyweightKg: bodyweight });
        if (set.isWarmup || !WORKING_TYPES.has(set.type)) continue;
        sets += 1;
        volume += set.volumeKg;
        reps += set.reps;
        seconds += set.seconds;
        meters += set.meters;
        effectiveSets += set.effectiveSets;
        if (!set.loadComplete) invalidSets += 1;
        if ((kind === 'bodyweight' || kind === 'assisted') && !set.loadComplete) bodyweightMissingSets += 1;
        if (set.rpe != null) {
          rpeSum += set.rpe;
          rpeCount += 1;
        } else {
          rpeMissing += 1;
        }
        if (set.loggedWeightKg > heaviest) {
          heaviest = set.loggedWeightKg;
          heaviestSet = { weightKg: round1(set.loggedWeightKg), effectiveWeightKg: round1(set.weightKg), reps: set.reps, rpe: set.rpe };
        }
        if (set.reps > topReps || (set.reps === topReps && repSet && set.weightKg > repSet.effectiveWeightKg)) {
          topReps = set.reps;
          repSet = { weightKg: round1(set.loggedWeightKg), effectiveWeightKg: round1(set.weightKg), reps: set.reps, rpe: set.rpe };
        }
        const estimateWeight = kind === 'bodyweight' || kind === 'assisted' ? set.weightKg : set.loggedWeightKg;
        const e1rm = set.loadComplete ? estimate1rmRpe(estimateWeight, set.reps, set.rpe) : null;
        const band = set.loadComplete ? estimate1rmBand(estimateWeight, set.reps, set.rpe) : null;
        if (e1rm != null && e1rm > bestE1rm) {
          bestE1rm = e1rm;
          topSet = {
            weightKg: round1(set.loggedWeightKg),
            effectiveWeightKg: round1(set.weightKg),
            reps: set.reps,
            rpe: set.rpe,
            e1rmKg: round1(e1rm),
            band,
          };
        }
      }
      const muscles = musclesForExercise(taxonomy, exercise);
      const totals = {
        title: exercise?.title ?? '',
        templateId: exercise?.exercise_template_id ?? null,
        kind,
        muscles,
        sets,
        effectiveSets: round1(effectiveSets),
        volumeKg: Math.round(volume),
        reps,
        seconds,
        meters,
        heaviestKg: round1(heaviest),
        heaviestSet,
        repSet,
        avgRpe: rpeCount ? round1(rpeSum / rpeCount) : null,
        rpeLogged: rpeCount,
        rpeMissing,
        bodyweightMissingSets,
        invalidSets,
        loadComplete: invalidSets === 0,
        topSet,
        topReps,
        e1rmKg: round1(bestE1rm),
      };
      if (cacheable) exerciseCache.set(exercise, totals);
      return totals;
    },
    muscleAttribution(workout) {
      if (workout && typeof workout === 'object' && attributionCache.has(workout)) return attributionCache.get(workout);
      const map = new Map();
      for (const exercise of workout?.exercises ?? []) {
        const stats = context.exerciseTotals(workout, exercise);
        const add = (muscle, factor) => {
          if (!muscle || muscle === 'other') return;
          map.set(muscle, (map.get(muscle) ?? 0) + stats.effectiveSets * factor);
        };
        add(stats.muscles.primary, 1);
        for (const muscle of stats.muscles.secondary ?? []) add(muscle, 0.5);
      }
      if (workout && typeof workout === 'object') attributionCache.set(workout, map);
      return map;
    },
  };
  context.cached = cached;
  return context;
}

export function exerciseKeyOf(exercise) {
  return exercise?.exercise_template_id ? `id:${exercise.exercise_template_id}` : `title:${exercise?.title ?? ''}`;
}

export function exerciseTotalsByKey(ctx, workout, keyFor = exerciseKeyOf) {
  const grouped = new Map();
  for (const exercise of workout?.exercises ?? []) {
    const key = keyFor(exercise);
    const stats = ctx.exerciseTotals(workout, exercise);
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, { ...stats, key });
      continue;
    }
    for (const field of ['sets', 'effectiveSets', 'volumeKg', 'reps', 'seconds', 'meters', 'bodyweightMissingSets', 'invalidSets']) {
      existing[field] = num(existing[field]) + num(stats[field]);
    }
    const previousRpeLogged = num(existing.rpeLogged);
    const rpeLogged = previousRpeLogged + num(stats.rpeLogged);
    const rpeSum = num(existing.avgRpe) * previousRpeLogged + num(stats.avgRpe) * num(stats.rpeLogged);
    existing.avgRpe = rpeLogged ? round1(rpeSum / rpeLogged) : null;
    existing.rpeLogged = rpeLogged;
    existing.rpeMissing = num(existing.rpeMissing) + num(stats.rpeMissing);
    existing.heaviestKg = Math.max(num(existing.heaviestKg), num(stats.heaviestKg));
    existing.topReps = Math.max(num(existing.topReps), num(stats.topReps));
    existing.e1rmKg = Math.max(num(existing.e1rmKg), num(stats.e1rmKg));
    existing.loadComplete = existing.loadComplete && stats.loadComplete;
    if ((stats.topSet?.e1rmKg ?? 0) > (existing.topSet?.e1rmKg ?? 0)) existing.topSet = stats.topSet;
    if ((stats.heaviestSet?.weightKg ?? 0) > (existing.heaviestSet?.weightKg ?? 0)) existing.heaviestSet = stats.heaviestSet;
    if ((stats.repSet?.reps ?? 0) > (existing.repSet?.reps ?? 0)) existing.repSet = stats.repSet;
    if (!existing.title && stats.title) existing.title = stats.title;
  }
  for (const stats of grouped.values()) {
    stats.effectiveSets = round1(stats.effectiveSets);
    stats.volumeKg = Math.round(stats.volumeKg);
  }
  return grouped;
}

export function workoutExercises(workout) {
  return workout?.exercises ?? [];
}

export function setsOf(exercise) {
  return (exercise?.sets ?? []).filter((set) => WORKING_TYPES.has(set?.type ?? 'normal'));
}

export function totalWeightKg(set) {
  return num(set?.weight_kg) * num(set?.reps);
}
