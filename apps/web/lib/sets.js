import { DAY_MS, dayKey, dayMs, num, round1 } from './util.js';

export const WORKING_SET_TYPES = new Set(['normal', 'dropset', 'failure']);

export const EXERCISE_KINDS = ['weighted', 'bodyweight', 'assisted', 'timed', 'distance', 'unknown'];

const BODYWEIGHT_TYPES = new Set(['reps_only', 'bodyweight_reps', 'bodyweight_assisted_reps']);
const ASSISTED_TYPES = new Set(['bodyweight_assisted_reps']);
const TIMED_TYPES = new Set(['duration', 'weight_duration']);
const DISTANCE_TYPES = new Set(['distance_duration', 'short_distance_weight']);

const BODYWEIGHT_LOOKBACK_DAYS = 90;

export function stimulusCredit(rpe) {
  const value = Number(rpe);
  if (!Number.isFinite(value) || value <= 0) return 0.8;
  if (value >= 10) return 1;
  if (value >= 9) return 0.9;
  if (value >= 8) return 0.7;
  if (value >= 7) return 0.5;
  if (value >= 6) return 0.3;
  return 0.2;
}

export function exerciseKind(exercise, template) {
  const declared = template?.type;
  if (declared && ASSISTED_TYPES.has(declared)) return 'assisted';
  if (declared && BODYWEIGHT_TYPES.has(declared)) return 'bodyweight';
  if (declared && TIMED_TYPES.has(declared)) return 'timed';
  if (declared && DISTANCE_TYPES.has(declared)) return 'distance';
  if (declared === 'weight_reps') return 'weighted';

  const sets = exercise?.sets ?? [];
  let weighted = 0;
  let reps = 0;
  let seconds = 0;
  let meters = 0;
  for (const set of sets) {
    if (num(set.weight_kg) > 0) weighted += 1;
    if (num(set.reps) > 0) reps += 1;
    if (num(set.duration_seconds) > 0) seconds += 1;
    if (num(set.distance_meters) > 0) meters += 1;
  }
  if (weighted > 0 && reps > 0) return 'weighted';
  if (meters > 0) return 'distance';
  if (seconds > 0 && reps === 0) return 'timed';
  if (reps > 0) return 'bodyweight';
  if (seconds > 0) return 'timed';
  return 'unknown';
}

/**
 * @param {import('../types.js').Measurement[]} measurements
 * @param {string | null | undefined} day
 * @returns {{ weightKg: number, distance: number, day: string } | null}
 */
export function bodyweightAt(measurements, day) {
  if (!Array.isArray(measurements) || !measurements.length || !day) return null;
  const targetMs = dayMs(day);
  if (!Number.isFinite(targetMs)) return null;
  /** @type {{ weightKg: number, distance: number, day: string } | null} */
  let best = null;
  for (const entry of measurements) {
    const weight = num(entry?.weight_kg, 0);
    if (!(weight > 0)) continue;
    const entryDay = dayKey(entry.date);
    if (!entryDay) continue;
    const entryMs = dayMs(entryDay);
    if (!Number.isFinite(entryMs)) continue;
    const distance = Math.round(Math.abs(entryMs - targetMs) / DAY_MS);
    if (distance > BODYWEIGHT_LOOKBACK_DAYS) continue;
    if (!best || distance < best.distance) best = { weightKg: weight, distance, day: entryDay };
  }
  return best;
}

export function normalizeSet(set, context = {}) {
  const type = set?.type ?? 'normal';
  const isWarmup = type === 'warmup';
  const reps = num(set?.reps, 0);
  const seconds = num(set?.duration_seconds, 0);
  const meters = num(set?.distance_meters, 0);
  const rpe = num(set?.rpe, 0) > 0 ? num(set.rpe) : null;
  const loggedWeight = num(set?.weight_kg, 0);
  const bodyweightKg = num(context.bodyweightKg, 0);
  const kind = context.kind ?? 'weighted';

  let weightKg = loggedWeight;
  let loadComplete = loggedWeight >= 0 && reps >= 0;
  if (kind === 'bodyweight' || kind === 'assisted') {
    if (bodyweightKg > 0 && loggedWeight >= 0) {
      loadComplete = kind !== 'assisted' || loggedWeight <= bodyweightKg;
      weightKg = loadComplete
        ? kind === 'assisted'
          ? bodyweightKg - loggedWeight
          : bodyweightKg + loggedWeight
        : 0;
    } else {
      weightKg = 0;
      loadComplete = false;
    }
  } else if (!loadComplete) {
    weightKg = 0;
  }

  const volumeKg = kind === 'timed' || kind === 'distance' || !loadComplete ? 0 : weightKg * reps;
  const credited = WORKING_SET_TYPES.has(type);
  const effectiveSets = credited ? stimulusCredit(rpe) : 0;

  return {
    type,
    isWarmup,
    reps,
    seconds,
    meters,
    rpe,
    loggedWeightKg: loggedWeight,
    weightKg,
    bodyweightKg: bodyweightKg > 0 ? bodyweightKg : null,
    loadComplete,
    kind,
    volumeKg,
    credit: credited ? stimulusCredit(rpe) : 0,
    effectiveSets,
    counted: credited,
  };
}

export function workoutTotals(workout, context = {}) {
  let volume = 0;
  let sets = 0;
  let effectiveSets = 0;
  let reps = 0;
  let heaviest = 0;
  let rpeSum = 0;
  let rpeCount = 0;
  let rpeMissing = 0;
  let seconds = 0;
  let meters = 0;
  let warmupSets = 0;
  let bodyweightSets = 0;
  let bodyweightMissingSets = 0;
  let assistedSets = 0;
  let invalidSets = 0;
  let unweightedSets = 0;
  const bodyweightKg = num(context.bodyweightKg, 0);

  for (const exercise of workout?.exercises ?? []) {
    const kind = exerciseKind(exercise, context.templates?.get?.(exercise.exercise_template_id));
    for (const rawSet of exercise.sets ?? []) {
      const set = normalizeSet(rawSet, { kind, bodyweightKg });
      if (set.isWarmup) {
        warmupSets += 1;
        continue;
      }
      if (!set.counted) continue;
      sets += 1;
      if (!set.loadComplete) invalidSets += 1;
      if (kind === 'bodyweight' || kind === 'assisted') {
        bodyweightSets += 1;
        if (!set.loadComplete) bodyweightMissingSets += 1;
      }
      if (kind === 'assisted') assistedSets += 1;
      volume += set.volumeKg;
      effectiveSets += set.effectiveSets;
      reps += set.reps;
      seconds += set.seconds;
      meters += set.meters;
      if (set.loggedWeightKg > 0) heaviest = Math.max(heaviest, set.loggedWeightKg);
      else if (kind === 'weighted') unweightedSets += 1;
      if (set.rpe != null) {
        rpeSum += set.rpe;
        rpeCount += 1;
      } else {
        rpeMissing += 1;
      }
    }
  }

  const start = new Date(workout?.start_time);
  const end = new Date(workout?.end_time);
  const startMs = start.getTime();
  const endMs = end.getTime();
  const durationMin = Number.isFinite(endMs - startMs) && endMs > startMs ? Math.round((endMs - startMs) / 60000) : null;
  const density = durationMin && durationMin > 0 && volume > 0 ? volume / durationMin : null;

  return {
    volumeKg: Math.round(volume),
    sets,
    effectiveSets: round1(effectiveSets),
    reps,
    heaviestKg: round1(heaviest),
    durationMin,
    avgRpe: rpeCount ? round1(rpeSum / rpeCount) : null,
    densityKgPerMin: density == null ? null : round1(density),
    cardioMinutes: seconds > 0 ? Math.round(seconds / 60) : 0,
    distanceMeters: Math.round(meters),
    warmupSets,
    bodyweightSets,
    bodyweightMissingSets,
    assistedSets,
    invalidSets,
    unweightedSets,
    rpeMissing,
    rpeLogged: rpeCount,
  };
}

export function workoutLoadKg(workout, context = {}) {
  let load = 0;
  const bodyweightKg = num(context.bodyweightKg, 0);
  for (const exercise of workout?.exercises ?? []) {
    const kind = exerciseKind(exercise, context.templates?.get?.(exercise.exercise_template_id));
    for (const rawSet of exercise.sets ?? []) {
      const set = normalizeSet(rawSet, { kind, bodyweightKg });
      if (!set.counted || !set.loadComplete) continue;
      const rpeFactor = set.rpe != null ? 1 + (set.rpe - 7) * 0.05 : 1;
      const base = set.volumeKg + set.seconds * 0.5 + set.meters * 0.05;
      load += base * Math.max(0.7, rpeFactor);
    }
  }
  return load;
}
