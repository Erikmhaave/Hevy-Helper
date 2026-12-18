import { dayKey, daysBetween, percentage, round1, slug, todayKey } from './util.js';

const WEIGHTS = {
  rpe: 3,
  freshness: 2,
  bodyweight: 2,
  duration: 1,
  templates: 2,
  duplicates: 2,
  units: 1,
  names: 1,
  validity: 2,
};

const CODE_SCORE = { good: 1, warn: 0.6, bad: 0.2, unknown: 0.7 };

/**
 * @param {string} id
 * @param {string} label
 * @param {string} code
 * @param {string} detail
 * @param {string} fix
 * @param {number | null} [value]
 * @param {number | null} [target]
 */
function check(id, label, code, detail, fix, value = null, target = null) {
  return { id, label, code, detail, fix, value, target };
}

function duplicateExerciseKeys(workout) {
  return (workout.exercises ?? [])
    .map((exercise) => exercise.exercise_template_id ?? slug(exercise.title))
    .sort();
}

/** @param {import('../types.js').TrainingContext} ctx */
export function workoutDuplicates(ctx) {
  const byDay = new Map();
  for (const workout of ctx.workouts) {
    const day = dayKey(workout.start_time);
    if (!day) continue;
    const list = byDay.get(day) ?? [];
    list.push(workout);
    byDay.set(day, list);
  }
  const duplicates = [];
  for (const [day, list] of byDay.entries()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];
        const totalsA = ctx.totals(a);
        const totalsB = ctx.totals(b);
        if (totalsA.sets === 0 || totalsB.sets === 0) continue;
        const keysA = duplicateExerciseKeys(a);
        const keysB = duplicateExerciseKeys(b);
        const sameExercises = keysA.length === keysB.length && keysA.every((key, index) => key === keysB[index]);
        const sameSets = totalsA.sets === totalsB.sets && totalsA.reps === totalsB.reps;
        const volumeGap = Math.abs(totalsA.volumeKg - totalsB.volumeKg) / Math.max(1, Math.max(totalsA.volumeKg, totalsB.volumeKg));
        if (sameExercises && sameSets && volumeGap < 0.02) {
          duplicates.push({
            day,
            ids: [a.id, b.id],
            titles: [a.title ?? '(untitled)', b.title ?? '(untitled)'],
            volumeKg: totalsA.volumeKg,
          });
        }
      }
    }
  }
  return duplicates;
}

function fragmentation(ctx) {
  const titles = new Map();
  for (const entry of ctx.workouts) {
    for (const exercise of entry.exercises ?? []) {
      const title = String(exercise.title ?? '').trim();
      if (!title) continue;
      const base = slug(title.replace(/\([^)]*\)/g, ''));
      const list = titles.get(base) ?? new Set();
      list.add(title);
      titles.set(base, list);
    }
  }
  const groups = [];
  for (const [base, variants] of titles.entries()) {
    if (variants.size > 1 && base) groups.push({ base, variants: [...variants] });
  }
  return groups;
}

/** @param {import('../types.js').TrainingContext} ctx */
export function unitsLookConverted(ctx) {
  const sample = [];
  for (const workout of ctx.workouts) {
    for (const exercise of workout.exercises ?? []) {
      for (const set of exercise.sets ?? []) {
        const weight = Number(set.weight_kg);
        if (Number.isFinite(weight) && weight > 20) sample.push(weight);
      }
    }
  }
  if (sample.length < 30) return { suspicious: false, samples: sample.length, oddShare: null };
  const odd = sample.filter((weight) => Math.abs(weight * 4 - Math.round(weight * 4)) > 0.001);
  const oddShare = round1(percentage(odd.length, sample.length));
  return { suspicious: oddShare > 60, samples: sample.length, oddShare };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function dataQuality(ctx) {
  const checks = [];
  const overviewRpe = { logged: 0, missing: 0, duration: 0, workouts: 0 };
  for (const workout of ctx.workouts) {
    const totals = ctx.totals(workout);
    overviewRpe.logged += totals.rpeLogged ?? 0;
    overviewRpe.missing += totals.rpeMissing ?? 0;
    if (totals.durationMin != null) overviewRpe.duration += 1;
    overviewRpe.workouts += 1;
  }
  const totalRated = overviewRpe.logged + overviewRpe.missing;
  const rpeShare = percentage(overviewRpe.logged, totalRated);
  checks.push(
    check(
      'rpe',
      'RPE coverage',
      totalRated === 0 ? 'unknown' : rpeShare >= 80 ? 'good' : rpeShare >= 40 ? 'warn' : 'bad',
      totalRated === 0
        ? 'No working sets logged yet.'
        : `${overviewRpe.logged} of ${totalRated} working sets carry an RPE (${rpeShare}%).`,
      'RPE powers effective-set accounting, fatigue-aware 1RM estimates and deload advice. Log it on top sets at least.',
      rpeShare,
      80,
    ),
  );

  const freshnessAt = ctx.lastCompleteSyncAt ?? ctx.syncedAt;
  const ageHours = freshnessAt ? Math.round((Date.now() - new Date(freshnessAt).getTime()) / 3_600_000) : null;
  const futureSync = ageHours != null && ageHours < 0;
  const invalidSync = ageHours != null && !Number.isFinite(ageHours);
  checks.push(
    check(
      'freshness',
      'Data freshness',
      ageHours == null || futureSync || invalidSync ? 'bad' : ageHours <= 24 ? 'good' : ageHours <= 72 ? 'warn' : 'bad',
      ageHours == null ? 'Never synced.' : invalidSync ? 'The last complete sync timestamp is invalid.' : futureSync ? 'The last complete sync timestamp is in the future.' : `Last complete sync was ${ageHours} hour${ageHours === 1 ? '' : 's'} ago.`,
      'Press Sync after training so the dashboard, coach and recommendations see your latest sessions.',
      ageHours,
      24,
    ),
  );

  const latestMeasurement = ctx.measurements.find((entry) => Number(entry.weight_kg) > 0) ?? null;
  const measurementAge = latestMeasurement ? daysBetween(dayKey(latestMeasurement.date), todayKey()) : null;
  const bodyweightMissingSets = ctx.workouts.reduce((total, workout) => total + (ctx.totals(workout).bodyweightMissingSets ?? 0), 0);
  checks.push(
    check(
      'bodyweight',
      'Body-weight tracking',
      measurementAge == null ? 'bad' : measurementAge <= 14 ? 'good' : measurementAge <= 45 ? 'warn' : 'bad',
      measurementAge == null
        ? 'No body measurements logged.'
        : `Latest body weight is ${measurementAge} day${measurementAge === 1 ? '' : 's'} old.`,
      bodyweightMissingSets > 0
        ? `${bodyweightMissingSets} bodyweight or assisted sets are excluded from tonnage because no valid nearby body weight exists — log your weight weekly.`
        : 'Body weight feeds relative-strength tiers, lean-mass/FFMI tracking and bodyweight exercise volume.',
      measurementAge,
      14,
    ),
  );

  const durationShare = percentage(overviewRpe.duration, overviewRpe.workouts);
  checks.push(
    check(
      'duration',
      'Session duration',
      overviewRpe.workouts === 0 ? 'unknown' : durationShare >= 90 ? 'good' : durationShare >= 60 ? 'warn' : 'bad',
      overviewRpe.workouts === 0 ? 'No workouts yet.' : `${durationShare}% of workouts have start and end times.`,
      'Durations drive density (kg/min) and time-under-load trends. Finish workouts in Hevy rather than leaving them open.',
      durationShare,
      90,
    ),
  );

  const taxonomyCoverage = ctx.taxonomy.coverage;
  const exerciseCoverage = taxonomyCoverage.exerciseCoveragePct;
  checks.push(
    check(
      'templates',
      'Exercise library',
      exerciseCoverage == null ? 'unknown' : exerciseCoverage >= 80 ? 'good' : exerciseCoverage >= 40 ? 'warn' : 'bad',
      taxonomyCoverage.exercises
        ? `${taxonomyCoverage.exercisesFromHevy} of ${taxonomyCoverage.exercises} logged exercises matched Hevy templates; ${taxonomyCoverage.unclassified} remain unclassified.`
        : 'No logged exercises are available to assess template coverage.',
      'Sync with the read-exercise scope enabled and use consistent Hevy templates to get exact primary/secondary muscles and equipment.',
      exerciseCoverage,
      80,
    ),
  );

  const duplicates = workoutDuplicates(ctx);
  checks.push(
    check(
      'duplicates',
      'Duplicate sessions',
      duplicates.length === 0 ? 'good' : 'warn',
      duplicates.length === 0 ? 'No suspicious duplicates found.' : `${duplicates.length} pair(s) of workouts on the same day with near-identical volume.`,
      'Delete accidental duplicates in Hevy, otherwise PRs and volume are double counted.',
      duplicates.length,
      0,
    ),
  );

  const units = unitsLookConverted(ctx);
  checks.push(
    check(
      'units',
      'Weight units',
      units.oddShare == null ? 'unknown' : units.suspicious ? 'warn' : 'good',
      units.oddShare == null
        ? 'Not enough weighted sets to judge units.'
        : `${units.oddShare}% of heavy sets are off quarter-kilogram increments; review whether any were entered in pounds.`,
      'The API always reports kilograms. Use the kg/lb toggle for display rather than converting weights by hand.',
      units.oddShare,
      null,
    ),
  );

  const fragments = fragmentation(ctx);
  checks.push(
    check(
      'names',
      'Exercise naming',
      fragments.length === 0 ? 'good' : 'warn',
      fragments.length === 0
        ? 'Exercise names are consistent.'
        : `${fragments.length} exercise name(s) appear in multiple spellings, splitting their history.`,
      'Log the same variation under one Hevy exercise template so trends and PRs stay in one series.',
      fragments.length,
      0,
    ),
  );

  const exclusions = ctx.exclusions ?? { invalidWorkouts: 0, futureWorkouts: 0, invalidMeasurements: 0, futureMeasurements: 0 };
  const excludedSamples = exclusions.invalidWorkouts + exclusions.futureWorkouts + exclusions.invalidMeasurements + exclusions.futureMeasurements;
  checks.push(
    check(
      'validity',
      'Sample validity',
      excludedSamples === 0 ? 'good' : 'warn',
      excludedSamples === 0
        ? 'All workout and measurement dates are valid and not in the future.'
        : `${exclusions.invalidWorkouts} invalid and ${exclusions.futureWorkouts} future workouts; ${exclusions.invalidMeasurements} invalid and ${exclusions.futureMeasurements} future measurements were excluded.`,
      'Correct invalid or future-dated entries in Hevy; UTC calendar days are used throughout the app.',
      excludedSamples,
      0,
    ),
  );

  const weighted = checks.filter((entry) => CODE_SCORE[entry.code] != null);
  const totalWeight = weighted.reduce((total, entry) => total + (WEIGHTS[entry.id] ?? 1), 0);
  const score = Math.round(
    (weighted.reduce((total, entry) => total + CODE_SCORE[entry.code] * (WEIGHTS[entry.id] ?? 1), 0) / totalWeight) * 100,
  );
  const grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : score >= 40 ? 'D' : 'E';
  return {
    score,
    grade,
    checks,
    issues: checks.filter((entry) => entry.code === 'bad' || entry.code === 'warn'),
    duplicates,
    fragmentation: fragments,
    units,
    stats: {
      workouts: overviewRpe.workouts,
      sets: totalRated,
      rpeCoveragePct: rpeShare,
      durationCoveragePct: durationShare,
      templatesFromHevy: ctx.taxonomy.coverage.fromHevy,
      measurements: ctx.measurements.length,
      excludedSamples,
      syncedAt: ctx.syncedAt,
      lastCompleteSyncAt: ctx.lastCompleteSyncAt ?? null,
    },
  };
}
