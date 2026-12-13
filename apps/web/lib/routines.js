import { dayKey, round1, percentage, todayKey, daysBetween, slug } from './util.js';

const MATCH_THRESHOLD = 0.6;
const MAX_SESSIONS = 40;

export function normalizeRoutine(routine) {
  if (!routine) return null;
  const exercises = (routine.exercises ?? []).map((exercise) => ({
    title: String(exercise.title ?? '').trim(),
    templateId: exercise.exercise_template_id ?? null,
    notes: exercise.notes ?? '',
    restSeconds: Number(exercise.rest_seconds) || null,
    sets: (exercise.sets ?? []).map((set) => ({
      type: set.type ?? 'normal',
      weightKg: Number(set.weight_kg) || 0,
      reps: Number(set.reps) || null,
      repsRange: set.reps_range ?? null,
      durationSeconds: Number(set.duration_seconds) || null,
      distanceMeters: Number(set.distance_meters) || null,
    })),
  }));
  return {
    id: routine.id ?? null,
    title: String(routine.title ?? 'Routine').trim(),
    folderId: routine.folder_id ?? null,
    updatedAt: routine.updated_at ?? null,
    exercises,
    exerciseCount: exercises.length,
    plannedSets: exercises.reduce((total, exercise) => total + exercise.sets.filter((set) => set.type !== 'warmup').length, 0),
    titleSlugs: new Set(exercises.map((exercise) => slug(exercise.title))),
  };
}

export function routinesFromCache(routines) {
  return (routines ?? []).map(normalizeRoutine).filter(Boolean);
}

export function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const value of a) if (b.has(value)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

export function matchWorkoutRoutine(workout, routines) {
  const performed = new Set(
    (workout.exercises ?? []).map((exercise) => slug(exercise.title)).filter((value) => value),
  );
  /** @type {{ routine: any, score: number } | null} */
  let best = null;
  for (const routine of routines) {
    const score = jaccard(performed, routine.titleSlugs);
    if (score < MATCH_THRESHOLD) continue;
    if (!best || score > best.score) best = { routine, score };
  }
  return best;
}

/** @param {import('../types.js').TrainingContext} ctx */
export function routineAdherence(ctx, { limit = MAX_SESSIONS } = {}) {
  const routines = routinesFromCache(ctx.routines);
  if (!routines.length) {
    return {
      available: false,
      reason: ctx.routinesSyncedAt
        ? 'No routines found in this Hevy account.'
        : 'Routines are not synced yet — the app needs the read-routine scope (already granted at login) and one sync.',
      routines: [],
      sessions: [],
      summary: null,
    };
  }

  const sessions = [];
  const perRoutine = new Map();
  const skippedCounts = new Map();

  for (const workout of ctx.workouts.slice(0, limit)) {
    const match = matchWorkoutRoutine(workout, routines);
    if (!match) continue;
    const performedBySlug = new Map();
    for (const exercise of workout.exercises ?? []) {
      const key = slug(exercise.title);
      if (!key) continue;
      const stats = ctx.exerciseTotals(workout, exercise);
      performedBySlug.set(key, stats);
    }
    const planned = match.routine.exercises;
    const done = [];
    const missing = [];
    let plannedWorkingSets = 0;
    let completedWorkingSets = 0;
    for (const exercise of planned) {
      const key = slug(exercise.title);
      const plannedSets = exercise.sets.filter((set) => set.type !== 'warmup');
      plannedWorkingSets += plannedSets.length;
      const actual = performedBySlug.get(key);
      if (!actual || actual.sets === 0) {
        missing.push(exercise.title);
        const count = skippedCounts.get(exercise.title) ?? 0;
        skippedCounts.set(exercise.title, count + 1);
        continue;
      }
      completedWorkingSets += Math.min(actual.sets, plannedSets.length);
      const plannedTop = plannedSets.reduce((top, set) => Math.max(top, set.weightKg ?? 0), 0);
      done.push({
        title: exercise.title,
        plannedSets: plannedSets.length,
        actualSets: actual.sets,
        plannedTopKg: round1(plannedTop),
        actualTopKg: round1(actual.heaviestKg),
        weightDeltaPct: plannedTop > 0 ? round1(((actual.heaviestKg - plannedTop) / plannedTop) * 100) : null,
        e1rmKg: actual.e1rmKg,
      });
    }
    const extra = [...performedBySlug.entries()]
      .filter(([key]) => !match.routine.titleSlugs.has(key))
      .map(([, stats]) => stats.title);
    const exerciseAdherence = planned.length ? percentage(done.length, planned.length) : 0;
    const setAdherence = plannedWorkingSets ? percentage(completedWorkingSets, plannedWorkingSets) : 0;
    const session = {
      workoutId: workout.id,
      date: dayKey(workout.start_time),
      title: workout.title ?? null,
      routineId: match.routine.id,
      routineTitle: match.routine.title,
      matchScore: round1(match.score),
      plannedExercises: planned.length,
      completedExercises: done.length,
      exerciseAdherence,
      setAdherence,
      adherence: round1(exerciseAdherence * 0.6 + setAdherence * 0.4),
      missing,
      extra,
      done,
    };
    sessions.push(session);
    const bucket = perRoutine.get(match.routine.id) ?? {
      id: match.routine.id,
      title: match.routine.title,
      exerciseCount: match.routine.exerciseCount,
      plannedSets: match.routine.plannedSets,
      sessionsMatched: 0,
      adherenceTotal: 0,
      lastUsed: null,
    };
    bucket.sessionsMatched += 1;
    bucket.adherenceTotal += session.adherence;
    if (session.date && (!bucket.lastUsed || session.date > bucket.lastUsed)) bucket.lastUsed = session.date;
    perRoutine.set(match.routine.id, bucket);
  }

  const routineSummaries = [...perRoutine.values()].map((entry) => ({
    ...entry,
    adherencePct: entry.sessionsMatched ? round1(entry.adherenceTotal / entry.sessionsMatched) : null,
    daysSince: entry.lastUsed ? daysBetween(entry.lastUsed, todayKey()) : null,
  }));

  const avgAdherence = sessions.length
    ? round1(sessions.reduce((total, session) => total + session.adherence, 0) / sessions.length)
    : null;
  const mostSkipped = [...skippedCounts.entries()]
    .map(([title, count]) => ({ title, skipped: count }))
    .sort((a, b) => b.skipped - a.skipped)
    .slice(0, 8);

  return {
    available: true,
    routines: routineSummaries.sort((a, b) => b.sessionsMatched - a.sessionsMatched),
    unmatchedRoutines: routines
      .filter((routine) => !perRoutine.has(routine.id))
      .map((routine) => ({ id: routine.id, title: routine.title, exerciseCount: routine.exerciseCount })),
    sessions: sessions.slice(0, 12),
    summary: {
      averageAdherencePct: avgAdherence,
      matchedSessions: sessions.length,
      workoutsConsidered: Math.min(limit, ctx.workouts.length),
      mostSkipped,
      plansInUse: routineSummaries.length,
    },
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function planExerciseFor(ctx, routineTitle, exerciseTitle) {
  const routines = routinesFromCache(ctx.routines);
  const routine =
    routines.find((entry) => slug(entry.title) === slug(routineTitle)) ??
    routines.find((entry) => slug(entry.title).includes(slug(routineTitle)));
  if (!routine) return null;
  const exercise =
    routine.exercises.find((entry) => slug(entry.title) === slug(exerciseTitle)) ??
    routine.exercises.find((entry) => slug(entry.title).includes(slug(exerciseTitle)));
  return exercise ? { routine: routine.title, ...exercise } : null;
}
