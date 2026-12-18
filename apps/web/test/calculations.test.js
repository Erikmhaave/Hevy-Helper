import test from 'node:test';
import assert from 'node:assert/strict';
import { computeOverview, longestRun } from '../lib/analytics.js';
import { muscleBalance, recommendToday } from '../lib/balance.js';
import { createTrainingContext } from '../lib/context.js';
import { buildExerciseIndex, exerciseList, exerciseProgression } from '../lib/exercises.js';
import { sanitizeGoals } from '../lib/goals.js';
import { dataQuality, unitsLookConverted, workoutDuplicates } from '../lib/insights.js';
import { comparePeriods } from '../lib/period.js';
import {
  analyzeComposition,
  analyzeExercises,
  analyzeLoad,
  analyzeMeasurements,
  computeProgress,
  deloadAdvice,
} from '../lib/progress.js';
import { exportCsv, exportJson } from '../lib/report.js';
import { matchWorkoutRoutine, normalizeRoutine, routineAdherence } from '../lib/routines.js';
import { normalizeSet } from '../lib/sets.js';
import {
  classifyRelativeStrength,
  estimate1rm,
  estimate1rmBand,
  estimate1rmRpe,
} from '../lib/strength.js';
import { buildTaxonomy } from '../lib/taxonomy.js';
import { addDays, dayKey, round1, slug, todayKey, weekKey } from '../lib/util.js';
import {
  TEMPLATES,
  buildPplBlock,
  mkExercise,
  mkMeasurement,
  mkSet,
  mkWorkout,
} from './fixtures.js';

function contextFor(workouts, measurements = [mkMeasurement(todayKey(), { weight_kg: 80 })], extra = {}) {
  return createTrainingContext({ workouts, measurements, templates: TEMPLATES, ...extra });
}

function bench(weightKg = 80, reps = 8, extra = {}) {
  return mkExercise('Bench Press (Barbell)', [mkSet(weightKg, reps, extra)], { templateId: 'BENCH', ...extra });
}

test('weekly streaks use seven-day adjacency', () => {
  const monday = weekKey(todayKey());
  const keys = [addDays(monday, -14), addDays(monday, -7), monday];
  assert.equal(longestRun(keys, 7), 3);
  const workouts = keys.map((day, index) => mkWorkout(day, [bench()], { id: `week-${index}` }));
  const overview = computeOverview(contextFor(workouts));
  assert.equal(overview.currentWeekStreak, 3);
  assert.equal(overview.longestWeekStreak, 3);
});

test('relative strength thresholds map to the correct current and next tiers', () => {
  const ratios = [0.5, 0.75, 1.25, 1.6, 2];
  assert.deepEqual(classifyRelativeStrength(0.4, ratios), {
    tier: 'untrained',
    ratio: 0.4,
    nextTier: 'novice',
    toNextKgRatio: 0.1,
  });
  assert.equal(classifyRelativeStrength(0.5, ratios).tier, 'novice');
  assert.equal(classifyRelativeStrength(0.5, ratios).nextTier, 'intermediate');
  assert.equal(classifyRelativeStrength(1.7, ratios).tier, 'elite');
  assert.equal(classifyRelativeStrength(1.7, ratios).nextTier, 'world_class');
  assert.equal(classifyRelativeStrength(2.1, ratios).tier, 'world_class');
  assert.equal(classifyRelativeStrength(2.1, ratios).nextTier, null);
});

test('1RM estimates reject invalid reps and bands use the formula mean', () => {
  assert.ok(estimate1rm(100, 12) > 0);
  assert.equal(estimate1rm(100, 13), null);
  assert.equal(estimate1rm(100, 2.5), null);
  assert.equal(estimate1rmRpe(100, 12, 6), null);
  assert.ok(estimate1rmRpe(100, 12, 10) > 0);
  const band = estimate1rmBand(100, 8, 9);
  assert.equal(band.kg, round1(estimate1rmRpe(100, 8, 9)));
  assert.equal(band.reps, 8);
  assert.equal(band.effectiveReps, 9);
  assert.ok(band.lowKg <= band.kg && band.kg <= band.highKg);
  assert.equal(estimate1rmBand(100, 13), null);
});

test('repeated exercises aggregate once without cache, session, or PR corruption', () => {
  const first = bench(120, 1);
  const second = bench(100, 10);
  const workout = mkWorkout(todayKey(), [first, second], { id: 'repeated' });
  const ctx = contextFor([workout]);
  assert.equal(ctx.exerciseTotals(workout, first).volumeKg, 120);
  assert.equal(ctx.exerciseTotals(workout, second).volumeKg, 1000);
  const entry = buildExerciseIndex(ctx).get('id:BENCH');
  assert.equal(entry.sessions.length, 1);
  assert.equal(entry.sessions[0].sets, 2);
  assert.equal(entry.sessions[0].volumeKg, 1120);
  assert.equal(entry.prs.filter((pr) => pr.kind === 'weight').length, 1);
  assert.equal(entry.prs.find((pr) => pr.kind === 'weight').reps, 1);
  assert.equal(entry.prs.find((pr) => pr.kind === 'reps').weightKg, 100);
  const listed = exerciseList(ctx).find((exercise) => exercise.key === 'id:BENCH');
  assert.equal(listed.sessions, 1);
  assert.equal(listed.volumeKg, 1120);
  assert.equal(listed.bestWeightKg, 120);
  const progress = analyzeExercises(ctx).find((exercise) => exercise.key === 'id:BENCH');
  assert.equal(progress.sessions, 1);
  assert.equal(progress.series.length, 1);
});

test('missing bodyweight stays unknown and assisted e1RM uses effective load', () => {
  const assistedTemplate = {
    id: 'ASSIST',
    title: 'Assisted Pull Up',
    type: 'bodyweight_assisted_reps',
    primary_muscle_group: 'lats',
    secondary_muscle_groups: ['biceps'],
  };
  const exercise = mkExercise('Assisted Pull Up', [mkSet(20, 5)], { templateId: 'ASSIST' });
  const workout = mkWorkout(todayKey(), [exercise], { id: 'assisted' });
  const extra = { templates: [...TEMPLATES, assistedTemplate] };
  const missingCtx = contextFor([workout], [], extra);
  const missing = missingCtx.exerciseTotals(workout, exercise);
  assert.equal(missing.loadComplete, false);
  assert.equal(missing.volumeKg, 0);
  assert.equal(missing.topSet, null);
  assert.equal(missingCtx.totals(workout).bodyweightMissingSets, 1);

  const loadedCtx = contextFor([workout], [mkMeasurement(todayKey(), { weight_kg: 80 })], extra);
  const loaded = loadedCtx.exerciseTotals(workout, exercise);
  assert.equal(loaded.loadComplete, true);
  assert.equal(loaded.volumeKg, 300);
  assert.equal(loaded.topSet.effectiveWeightKg, 60);
  assert.equal(loaded.topSet.e1rmKg, round1(estimate1rmRpe(60, 5)));
  assert.equal(normalizeSet({ weight_kg: 100, reps: 5 }, { kind: 'assisted', bodyweightKg: 80 }).loadComplete, false);
  assert.equal(normalizeSet({ weight_kg: 10, reps: 5 }, { kind: 'bodyweight', bodyweightKg: 0 }).volumeKg, 0);
  assert.equal(normalizeSet({ weight_kg: 10, reps: 5 }, { kind: 'bodyweight', bodyweightKg: 80 }).volumeKg, 450);
});

test('composition uses same-day pairs and measurement fields cover history', () => {
  const today = todayKey();
  const previous = addDays(today, -7);
  const mismatched = analyzeComposition([
    mkMeasurement(today, { weight_kg: 80 }),
    mkMeasurement(previous, { fat_percent: 20 }),
  ], { heightCm: 175 });
  assert.equal(mismatched.pairedSamples, 0);
  assert.equal(mismatched.leanMassKg, null);
  assert.equal(mismatched.ffmi, null);

  const measurements = [
    mkMeasurement(today, { weight_kg: 80, waist_cm: 85 }),
    mkMeasurement(previous, { weight_kg: 79, fat_percent: 20, left_bicep_cm: 35 }),
    mkMeasurement(addDays(today, 1), { weight_kg: 70, future_only: 123 }),
  ];
  const composition = analyzeComposition(measurements, { heightCm: 175, targetWeightKg: 75 });
  assert.equal(composition.pairedSamples, 1);
  assert.equal(composition.leanMassDate, previous);
  assert.equal(composition.leanMassKg, 63.2);
  assert.ok(composition.ffmi > 0);
  assert.equal(composition.toTargetKg, -5);
  const analyzed = analyzeMeasurements(measurements);
  assert.ok(analyzed.fields.some((field) => field.field === 'waist_cm'));
  assert.ok(analyzed.fields.some((field) => field.field === 'left_bicep_cm'));
  assert.ok(!analyzed.fields.some((field) => field.field === 'future_only'));
  const progress = computeProgress(contextFor([], measurements), { heightCm: 175, targetWeightKg: 75 });
  assert.ok(progress.composition.ffmi > 0);
  assert.equal(progress.composition.toTargetKg, -5);
});

test('balance buckets adapt to the window and future samples are excluded', () => {
  const today = todayKey();
  const workouts = [
    mkWorkout(today, [bench()], { id: 'current' }),
    mkWorkout(addDays(today, -60), [bench()], { id: 'old' }),
    mkWorkout(addDays(today, 1), [bench()], { id: 'future' }),
  ];
  const ctx = contextFor(workouts);
  assert.equal(ctx.exclusions.futureWorkouts, 1);
  const twoWeeks = muscleBalance(ctx, { days: 14 });
  assert.equal(twoWeeks.weeklyBucketCount, 2);
  assert.equal(twoWeeks.muscles.find((entry) => entry.muscle === 'chest').weeklySeries.length, 2);
  const ninetyDays = muscleBalance(ctx, { days: 90 });
  const chest = ninetyDays.muscles.find((entry) => entry.muscle === 'chest');
  assert.equal(ninetyDays.weeklyBucketCount, 13);
  assert.equal(chest.weeklySeries.length, 13);
  assert.ok(Math.abs(chest.weeklySeries.reduce((total, value) => total + value, 0) - chest.effectiveSets) < 0.11);
  assert.equal(chest.lastTrained, today);
});

test('progression targets are coherent and flat plateaus are detected', () => {
  const session = (weightKg, reps, kind = 'weighted') => ({ sets: 1, topSet: { weightKg, reps }, topReps: reps, kind });
  const addRep = exerciseProgression({ sessions: [session(100, 5)] });
  assert.equal(addRep.targetReps, 6);
  assert.match(addRep.message, /target 6 reps/);
  const progressing = exerciseProgression({ sessions: [session(100, 8), session(100, 9), session(100, 10)] });
  assert.equal(progressing.status, 'add_rep');
  assert.equal(progressing.failStreak, 1);
  const smallDeload = exerciseProgression({ sessions: [session(2.5, 8), session(2.5, 8), session(2.5, 8)] });
  assert.equal(smallDeload.status, 'deload');
  assert.ok(smallDeload.targetWeightKg < 2.5);
  const assisted = exerciseProgression({ sessions: [session(20, 12, 'assisted')] });
  assert.equal(assisted.status, 'add_weight');
  assert.equal(assisted.targetWeightKg, 17.5);
  assert.match(assisted.message, /reduce assistance/);

  const workouts = Array.from({ length: 6 }, (_, index) => mkWorkout(addDays(todayKey(), -index * 7), [bench()], { id: `flat-${index}` }));
  const flat = exerciseList(contextFor(workouts)).find((exercise) => exercise.key === 'id:BENCH');
  assert.equal(flat.e1rmPlateau.r2, 1);
  assert.equal(flat.volumePlateau.dropPct, 0);
  assert.equal(flat.stalled, true);
});

test('Today distinguishes rest, no history, lower body, and recent training', () => {
  const empty = recommendToday(contextFor([], []));
  assert.equal(empty.suggestedSessionType, 'rest');
  assert.equal(empty.isRestDay, true);
  assert.match(empty.restAdvice, /No training history/);

  const recent = recommendToday(contextFor([mkWorkout(todayKey(), [bench()], { id: 'recent' })]));
  assert.equal(recent.suggestedSessionType, 'rest');
  assert.equal(recent.focus.length, 0);

  const lower = recommendToday(contextFor(buildPplBlock({ weeks: 2 })), { forceType: 'lower' });
  assert.ok(lower.focus.length > 0);
  assert.ok(lower.focus.every((entry) => entry.region === 'lower'));
});

test('goal sanitization preserves valid previous values and deduplicates lifts', () => {
  const previous = sanitizeGoals({
    heightCm: 180,
    weeklySessionTarget: 4,
    targetDate: '2030-01-01',
    liftGoals: [{ exercise: 'Bench Press', targetKg: 100 }],
  });
  const cleaned = sanitizeGoals({
    heightCm: true,
    weeklySessionTarget: null,
    deloadEveryWeeks: 5.6,
    targetDate: '2025-02-30',
    liftGoals: [
      { exercise: 'Bench Press', targetKg: 100 },
      { exercise: 'bench press', targetKg: 120 },
    ],
  }, previous);
  assert.equal(cleaned.heightCm, 180);
  assert.equal(cleaned.weeklySessionTarget, 4);
  assert.equal(cleaned.deloadEveryWeeks, 6);
  assert.equal(cleaned.targetDate, '2030-01-01');
  assert.equal(cleaned.liftGoals.length, 1);
  assert.equal(cleaned.liftGoals[0].targetKg, 120);
});

test('training load uses rolling baselines, actual sessions, and Foster windows', () => {
  const today = todayKey();
  const previous = [-34, -27, -20, -13].map((offset, index) => mkWorkout(addDays(today, offset), [bench(100, 10)], { id: `base-${index}` }));
  const current = mkWorkout(today, [bench(200, 10)], { id: 'current-load' });
  const ctx = contextFor([...previous, current]);
  const load = analyzeLoad(ctx);
  assert.equal(load.acuteLoadKg, 2000);
  assert.equal(load.chronicWeeklyKg, 1250);
  assert.equal(load.acwr, 1.6);
  assert.equal(load.fourWeekBaselineKg, 1000);
  assert.equal(load.weekOverBaselinePct, 100);
  assert.equal(load.dailyLoad.length, 28);
  assert.equal(load.weeklySeries.reduce((total, week) => total + week.sessions, 0), 5);
  assert.equal(deloadAdvice(ctx, load).needed, true);
  const singleSignal = deloadAdvice(ctx, { ...load, monotony: null, monotonyMax: false, weekOverBaselinePct: null });
  assert.equal(singleSignal.needed, false);

  const uniformWorkouts = Array.from({ length: 7 }, (_, index) => mkWorkout(addDays(today, -index), [bench(100, 10)], { id: `uniform-${index}` }));
  const uniform = analyzeLoad(contextFor(uniformWorkouts));
  assert.equal(uniform.monotonyMax, true);
  assert.equal(uniform.monotony, null);
});

test('frequency denominators survive breaks and weight comparisons separate windows', () => {
  const today = todayKey();
  const workouts = [
    mkWorkout(addDays(today, -400), [bench()], { id: 'ancient' }),
    mkWorkout(today, [bench()], { id: 'recent' }),
  ];
  const overview = computeOverview(contextFor(workouts));
  assert.equal(overview.frequencyWindowDays, 183);
  assert.equal(overview.workoutsPerWeek, 0);

  const measurements = [
    mkMeasurement(addDays(today, -1), { weight_kg: 79 }),
    mkMeasurement(addDays(today, -7), { weight_kg: 80 }),
    mkMeasurement(addDays(today, -35), { weight_kg: 88 }),
    mkMeasurement(addDays(today, -42), { weight_kg: 90 }),
  ];
  const comparison = comparePeriods(contextFor([], measurements), 28);
  assert.equal(comparison.weightTrend.samples, 2);
  assert.equal(comparison.weightTrend.previousSamples, 2);
  assert.equal(comparison.weightTrend.kgPerWeek, -1.2);
  assert.equal(comparison.weightTrend.previousKgPerWeek, -2);
  assert.equal(comparison.weightTrend.kgPerWeekChange, 0.8);
});

test('routine matching uses IDs, title fallback, Unicode, and distinct null IDs', () => {
  const idOnlyRoutine = {
    id: 'ids',
    title: 'ID routine',
    exercises: [
      { exercise_template_id: 'BENCH', sets: [{ type: 'normal', weight_kg: 80, reps: 8 }] },
      { exercise_template_id: 'SQUAT', sets: [{ type: 'normal', weight_kg: 100, reps: 5 }] },
    ],
  };
  const workout = mkWorkout(todayKey(), [
    bench(),
    mkExercise('Squat (Barbell)', [mkSet(100, 5)], { templateId: 'SQUAT' }),
  ]);
  const normalized = normalizeRoutine(idOnlyRoutine);
  assert.equal(matchWorkoutRoutine(workout, [normalized]).score, 1);
  const adherence = routineAdherence(contextFor([workout], undefined, { routines: [idOnlyRoutine] }));
  assert.equal(adherence.sessions[0].completedExercises, 2);
  assert.deepEqual(adherence.sessions[0].missing, []);

  const conflicting = normalizeRoutine({
    id: 'conflict',
    title: 'Conflict',
    exercises: [
      { title: 'Bench Press (Barbell)', exercise_template_id: 'OTHER-BENCH', sets: [{}] },
      { title: 'Squat (Barbell)', exercise_template_id: 'OTHER-SQUAT', sets: [{}] },
    ],
  });
  assert.equal(matchWorkoutRoutine(workout, [conflicting]), null);
  assert.equal(slug('Café × スクワット'), 'cafe-スクワット');

  const nullIdRoutines = [
    { id: null, title: 'A', exercises: [{ title: 'Bench Press (Barbell)', sets: [{}] }] },
    { id: null, title: 'B', exercises: [{ title: 'Squat (Barbell)', sets: [{}] }] },
  ];
  const twoWorkouts = [
    mkWorkout(addDays(todayKey(), -1), [bench()], { id: 'routine-a' }),
    mkWorkout(todayKey(), [mkExercise('Squat (Barbell)', [mkSet(100, 5)], { templateId: 'SQUAT' })], { id: 'routine-b' }),
  ];
  const summaries = routineAdherence(contextFor(twoWorkouts, undefined, { routines: nullIdRoutines }));
  assert.equal(summaries.routines.length, 2);
  assert.equal(summaries.unmatchedRoutines.length, 0);
});

test('taxonomy and quality checks expose coverage, duplicates, and excluded samples', () => {
  const today = todayKey();
  const valid = mkWorkout(today, [bench(), mkExercise('Mystery Machine Thing', [mkSet(10, 5)])], { id: 'valid' });
  const future = mkWorkout(addDays(today, 1), [bench()], { id: 'future' });
  const ctx = contextFor([valid, future], [mkMeasurement(addDays(today, 1), { weight_kg: 80 })]);
  assert.equal(ctx.taxonomy.coverage.exercises, 2);
  assert.equal(ctx.taxonomy.coverage.exercisesFromHevy, 1);
  assert.equal(ctx.taxonomy.coverage.exercisesInferred, 1);
  assert.equal(ctx.taxonomy.coverage.unclassified, 1);
  assert.equal(ctx.taxonomy.coverage.exerciseCoveragePct, 50);
  assert.equal(buildTaxonomy(TEMPLATES, ctx.workouts).coverage.exercises, 2);
  const quality = dataQuality(ctx);
  assert.equal(quality.checks.find((check) => check.id === 'templates').value, 50);
  assert.equal(quality.checks.find((check) => check.id === 'validity').code, 'warn');
  assert.equal(quality.stats.excludedSamples, 2);

  const other = mkWorkout(today, [mkExercise('Squat (Barbell)', [mkSet(80, 8)], { templateId: 'SQUAT' })], { id: 'other' });
  const first = mkWorkout(today, [bench()], { id: 'first' });
  assert.equal(workoutDuplicates(contextFor([first, other])).length, 0);
  const twin = mkWorkout(today, [bench()], { id: 'twin' });
  assert.equal(workoutDuplicates(contextFor([first, twin])).length, 1);

  const microloading = Array.from({ length: 30 }, (_, index) => mkWorkout(addDays(today, -index), [bench(30 + index * 1.25, 5)], { id: `micro-${index}` }));
  assert.equal(unitsLookConverted(contextFor(microloading)).suspicious, false);
});

test('exports preserve normalized load, missing values, ordering, and schema metadata', () => {
  const assistedTemplate = {
    id: 'ASSIST',
    title: 'Assisted',
    type: 'bodyweight_assisted_reps',
    primary_muscle_group: 'lats',
    secondary_muscle_groups: [],
  };
  const exercise = mkExercise('Assisted', [mkSet(20, 5)], { templateId: 'ASSIST' });
  const workout = mkWorkout(todayKey(), [exercise], { id: 'export-assisted' });
  const extra = { templates: [...TEMPLATES, assistedTemplate] };
  const rowFor = (ctx) => {
    const lines = exportCsv(ctx).trim().split('\n');
    const headers = lines[0].split(',');
    const values = lines[1].split(',');
    return Object.fromEntries(headers.map((header, index) => [header, values[index]]));
  };
  const loaded = rowFor(contextFor([workout], [mkMeasurement(todayKey(), { weight_kg: 80 })], extra));
  assert.equal(loaded.weight_kg, '20');
  assert.equal(loaded.effective_weight_kg, '60');
  assert.equal(loaded.volume_kg, '300');
  assert.equal(loaded.load_complete, 'true');
  const missing = rowFor(contextFor([workout], [], extra));
  assert.equal(missing.volume_kg, '');
  assert.equal(missing.effective_weight_kg, '');
  assert.equal(missing.load_complete, 'false');

  const old = mkWorkout(addDays(todayKey(), -1), [bench()], { id: 'old-export' });
  const recent = mkWorkout(todayKey(), [bench()], { id: 'recent-export' });
  const exported = JSON.parse(exportJson({ workouts: [old, recent], measurements: [], templates: [], routines: [] }));
  assert.equal(exported.schemaVersion, 2);
  assert.equal(exported.timezone, 'UTC');
  assert.equal(exported.units.weight, 'kg');
  assert.deepEqual(exported.workouts.map((entry) => entry.id), ['recent-export', 'old-export']);
});

test('UTC date parsing rejects invalid days and normalizes offset timestamps', () => {
  assert.equal(dayKey('2025-02-30'), null);
  assert.equal(dayKey('2025-01-01'), '2025-01-01');
  assert.equal(dayKey('2025-01-01T23:00:00-05:00'), '2025-01-02');
  assert.equal(dayKey('not-a-date'), null);
});
