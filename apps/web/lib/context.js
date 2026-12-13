import { bodyweightAt, exerciseKind, normalizeSet, workoutLoadKg, workoutTotals } from './sets.js';
import { buildTaxonomy, musclesForExercise } from './taxonomy.js';
import { dayKey, num, round1, sortByDateDesc } from './util.js';
import { estimate1rmRpe, estimate1rmBand } from './strength.js';

export const WORKING_TYPES = new Set(['normal', 'dropset', 'failure']);

/**
 * @param {import('../types.js').CachedData} [cached]
 * @returns {import('../types.js').TrainingContext}
 */
export function createTrainingContext(cached = {}) {
  const workouts = Array.isArray(cached.workouts) ? sortByDateDesc(cached.workouts) : [];
  const measurements = Array.isArray(cached.measurements) ? cached.measurements : [];
  const taxonomy = buildTaxonomy(Array.isArray(cached.templates) ? cached.templates : [], workouts);
  const workoutCache = new Map();
  const exerciseCache = new Map();

  const bodyweightFor = (iso) => bodyweightAt(measurements, dayKey(iso));

  const context = {
    workouts,
    measurements,
    taxonomy,
    profile: cached.profile ?? null,
    syncedAt: cached.syncedAt ?? null,
    templatesSyncedAt: cached.templatesSyncedAt ?? null,
    routines: Array.isArray(cached.routines) ? cached.routines : [],
    routinesSyncedAt: cached.routinesSyncedAt ?? null,
    scopeWarnings: Array.isArray(cached.scopeWarnings) ? cached.scopeWarnings : [],
    bodyweightFor,
    bodyweightKg: (iso) => bodyweightFor(iso)?.weightKg ?? null,
    totals(workout) {
      if (!workout?.id) return workoutTotals(workout, { templates: taxonomy });
      if (!workoutCache.has(workout.id)) {
        workoutCache.set(
          workout.id,
          workoutTotals(workout, { templates: taxonomy, bodyweightKg: context.bodyweightKg(workout.start_time) }),
        );
      }
      return workoutCache.get(workout.id);
    },
    load(workout) {
      return workoutLoadKg(workout, { templates: taxonomy, bodyweightKg: context.bodyweightKg(workout.start_time) });
    },
    exerciseTotals(workout, exercise) {
      const cacheKey = `${workout?.id ?? 'x'}|${exercise?.index ?? 0}|${exercise?.title ?? ''}`;
      if (exerciseCache.has(cacheKey)) return exerciseCache.get(cacheKey);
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
      let heaviest = 0;
      /** @type {import('../types.js').TopSet | null} */
      let topSet = null;
      let topReps = 0;
      let bestE1rm = 0;
      for (const raw of exercise?.sets ?? []) {
        const set = normalizeSet(raw, { kind, bodyweightKg: bodyweight });
        if (set.isWarmup) continue;
        if (!WORKING_TYPES.has(set.type)) continue;
        sets += 1;
        volume += set.volumeKg;
        reps += set.reps;
        seconds += set.seconds;
        meters += set.meters;
        effectiveSets += set.effectiveSets;
        if (set.rpe != null) {
          rpeSum += set.rpe;
          rpeCount += 1;
        }
        heaviest = Math.max(heaviest, set.loggedWeightKg);
        topReps = Math.max(topReps, set.reps);
        const e1rm = estimate1rmRpe(set.loggedWeightKg, set.reps, set.rpe);
        const band = estimate1rmBand(set.loggedWeightKg, set.reps, set.rpe);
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
        avgRpe: rpeCount ? round1(rpeSum / rpeCount) : null,
        topSet,
        topReps,
        e1rmKg: round1(bestE1rm),
      };
      exerciseCache.set(cacheKey, totals);
      return totals;
    },
  };
  context.cached = cached;
  return context;
}

export function exerciseKeyOf(exercise) {
  return exercise?.exercise_template_id ? `id:${exercise.exercise_template_id}` : `title:${exercise?.title ?? ''}`;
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
