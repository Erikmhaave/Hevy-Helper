import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrainingContext } from '../lib/context.js';
import { computeOverview } from '../lib/analytics.js';
import { exerciseDetailFor, exerciseList, exerciseProgression, allTimeRecords, recordTimeline } from '../lib/exercises.js';
import { analyzeComposition, analyzeMeasurementField, analyzeWeight, computeProgress, detraining, deloadAdvice, analyzeLoad } from '../lib/progress.js';
import { comparePeriods, relativeStrengthReport, windowStats } from '../lib/period.js';
import { todayKey, addDays, dayKey } from '../lib/util.js';
import { TEMPLATES, buildTrainingBlock, mkExercise, mkMeasurement, mkSet, mkWorkout, recentMeasurements } from './fixtures.js';

function context(workouts) {
  return createTrainingContext({ workouts, measurements: recentMeasurements(10), templates: TEMPLATES });
}

test('training context attributes bodyweight volume per session date', () => {
  const workouts = [
    mkWorkout(todayKey(), [mkExercise('Pull Up', [mkSet(0, 10)], { templateId: 'PULLUP' })]),
  ];
  const ctx = createTrainingContext({ workouts, measurements: [mkMeasurement(todayKey(), { weight_kg: 80 })], templates: TEMPLATES });
  assert.equal(ctx.totals(workouts[0]).volumeKg, 800);
  assert.equal(ctx.exerciseTotals(workouts[0], workouts[0].exercises[0]).muscles.primary, 'lats');
});

test('overview aggregates cardio, week streaks and weekly buckets', () => {
  const workouts = buildTrainingBlock({ weeks: 8 });
  const overview = computeOverview(context(workouts));
  assert.ok(overview.totalWorkouts >= 20);
  assert.ok(overview.totalVolumeKg > 0);
  assert.ok(overview.cardioMinutes > 0);
  assert.equal(overview.distanceMeters, 4 * 5000);
  assert.ok(overview.currentWeekStreak >= 7);
  assert.equal(overview.last12Weeks.length, 12);
  assert.equal(overview.weekdays.length, 7);
  assert.ok(overview.consistencyPct > 80);
});

test('exercise list exposes muscles, progression targets and PR counts', () => {
  const workouts = buildTrainingBlock({ weeks: 10 });
  const list = exerciseList(context(workouts));
  const bench = list.find((entry) => entry.title === 'Bench Press (Barbell)');
  assert.ok(bench);
  assert.equal(bench.primaryMuscle, 'chest');
  assert.ok(bench.secondaryMuscles.includes('triceps'));
  assert.ok(bench.sessions >= 9);
  assert.ok(bench.bestE1rmKg > 0);
  assert.ok(bench.prCount >= 1);
  assert.ok(['add_weight', 'add_rep', 'deload'].includes(bench.progression.status));
  assert.ok(bench.nextTarget.weightKg > 0);
  const pullup = list.find((entry) => entry.title === 'Pull Up');
  assert.equal(pullup.kind, 'bodyweight');
  assert.ok(pullup.volumeKg > 0, 'bodyweight volume should be attributed from measurements');
});

test('progression state machine: add weight, add rep, deload', () => {
  const session = (weightKg, reps) => ({ sets: 3, topSet: { weightKg, reps }, topReps: reps });
  const addWeight = exerciseProgression({ sessions: [session(100, 8), session(100, 12)] });
  assert.equal(addWeight.status, 'add_weight');
  assert.equal(addWeight.targetWeightKg, 102.5);
  assert.equal(addWeight.targetReps, 8);

  const addRep = exerciseProgression({ sessions: [session(100, 8), session(100, 9)] });
  assert.equal(addRep.status, 'add_rep');
  assert.equal(addRep.targetWeightKg, 100);
  assert.equal(addRep.targetReps, 10);

  const deload = exerciseProgression({ sessions: [session(100, 8), session(100, 8), session(100, 8)] });
  assert.equal(deload.status, 'deload');
  assert.equal(deload.failStreak, 3);
  assert.ok(deload.targetWeightKg < 100);

  const bodyweight = exerciseProgression({ sessions: [{ sets: 3, topSet: null, topReps: 12 }] });
  assert.equal(bodyweight.status, 'add_weight');
  assert.equal(bodyweight.targetWeightKg, 2.5);
});

test('exercise detail includes warm-up ramp and projection', () => {
  const workouts = buildTrainingBlock({ weeks: 12 });
  const ctx = context(workouts);
  const list = exerciseList(ctx);
  const bench = list.find((entry) => entry.title === 'Bench Press (Barbell)');
  const detail = exerciseDetailFor(ctx, bench.key);
  assert.ok(detail.sessions.length >= 10);
  assert.ok(Array.isArray(detail.warmup), 'warmup must stay an array for the API and the UI');
  assert.ok(detail.warmup.length > 0);
  assert.equal(typeof detail.lastWorkingWeightKg, 'number');
  assert.ok(detail.warmup.every((step) => step.weightKg < detail.bestWeightKg));
  assert.ok(detail.projection.length === 3);
  assert.ok(detail.prs.length > 0);
});

test('records: all-time table and PR timeline', () => {
  const ctx = context(buildTrainingBlock({ weeks: 10 }));
  const all = allTimeRecords(ctx);
  assert.ok(all.length >= 3);
  assert.ok(all[0].bestE1rmKg >= all[all.length - 1].bestE1rmKg);
  const timeline = recordTimeline(ctx, { limit: 5 });
  assert.ok(timeline.length === 5);
  assert.ok(timeline[0].date >= timeline[1].date);
});

test('weight analysis tracks slope, projection and rolling window', () => {
  const measurements = [
    mkMeasurement(addDays(todayKey(), -21), { weight_kg: 80, fat_percent: 20 }),
    mkMeasurement(addDays(todayKey(), -14), { weight_kg: 79.5, fat_percent: 19.8 }),
    mkMeasurement(addDays(todayKey(), -7), { weight_kg: 79, fat_percent: 19.5 }),
    mkMeasurement(todayKey(), { weight_kg: 78.5, fat_percent: 19.2 }),
  ];
  const weight = analyzeWeight(measurements);
  assert.equal(weight.entries, 4);
  assert.ok(weight.trend.slopeKgPerWeek < 0);
  assert.equal(weight.classification, 'deficit');
  assert.ok(weight.rolling.kgPerWeek < 0);
  const composition = analyzeComposition(measurements, { heightCm: 180, targetWeightKg: 75 });
  assert.ok(composition.leanMassKg > 60);
  assert.ok(composition.ffmi > 18);
  assert.equal(composition.toTargetKg, -3.5);
});

test('per-field measurement trends cover every numeric field', () => {
  const measurements = [
    mkMeasurement(addDays(todayKey(), -14), { weight_kg: 80, waist_cm: 85, left_bicep_cm: 36, right_bicep_cm: 36.5 }),
    mkMeasurement(todayKey(), { weight_kg: 79, waist_cm: 84, left_bicep_cm: 36.5, right_bicep_cm: 37 }),
  ];
  const waist = analyzeMeasurementField(measurements, 'waist_cm');
  assert.equal(waist.latest, 84);
  assert.equal(waist.change, -1);
  assert.ok(waist.slopePerWeek < 0);
});

test('window stats and period comparison produce deltas', () => {
  const ctx = context(buildTrainingBlock({ weeks: 10 }));
  const current = windowStats(ctx, { days: 28 });
  assert.ok(current.sessions > 0);
  assert.ok(current.muscles.length > 0);
  assert.ok(current.muscles[0].effectiveSets > 0);
  const compare = comparePeriods(ctx, 28);
  assert.ok(compare.current.sessions > 0);
  assert.ok(compare.deltas.volumeKg);
  assert.ok(['up', 'down', 'flat'].includes(compare.deltas.volumeKg.direction));
  assert.ok(compare.liftShift.length > 0);
  assert.ok(compare.weightTrend);
});

test('relative strength uses bodyweight and reports ratios', () => {
  const ctx = context(buildTrainingBlock({ weeks: 10 }));
  const report = relativeStrengthReport(ctx, { days: 84 });
  assert.ok(report.bodyweightKg > 0);
  assert.ok(report.lifts.length >= 2);
  const bench = report.lifts.find((lift) => lift.key === 'bench');
  assert.ok(bench.ratio > 0);
  assert.ok(bench.classification.tier);
  assert.ok(report.ratios.pushPull > 0);
});

test('detraining detects gaps and deload advice reacts to load', () => {
  const workouts = buildTrainingBlock({ weeks: 6 });
  const withGap = [
    ...workouts,
    mkWorkout(addDays(todayKey(), -60), [mkExercise('Bench Press (Barbell)', [mkSet(80, 8)], { templateId: 'BENCH' })]),
  ];
  const info = detraining(context(withGap));
  assert.ok(info.longestBreakDays >= 14);
  assert.ok(info.breaks.length >= 1);

  const heavy = analyzeLoad(context(buildTrainingBlock({ weeks: 4 })));
  const advice = deloadAdvice(context(buildTrainingBlock({ weeks: 4 })), { ...heavy, acwr: 1.6, monotony: 2.4, weekOverBaselinePct: 40 }, { stalls: 3 });
  assert.equal(advice.needed, true);
  assert.ok(advice.reasons.length >= 2);
  assert.ok(advice.prescription.volumeCutPct >= 40);
});

test('computeProgress bundles every section', () => {
  const progress = computeProgress(context(buildTrainingBlock({ weeks: 8 })));
  for (const key of ['weight', 'measurements', 'composition', 'exercises', 'load', 'detraining', 'deload']) {
    assert.ok(key in progress, `${key} missing`);
  }
  assert.ok(progress.measurements.fields.length > 0);
  assert.ok(progress.load.weeklySeries.length === 12);
});

test('workouts on the same day still produce one weekday bucket', () => {
  const day = todayKey();
  const workouts = [
    mkWorkout(day, [mkExercise('Bench Press (Barbell)', [mkSet(80, 8)], { templateId: 'BENCH' })], { id: 'a' }),
    mkWorkout(day, [mkExercise('Squat (Barbell)', [mkSet(100, 5)], { templateId: 'SQUAT' })], { id: 'b' }),
  ];
  const ctx = context(workouts);
  const overview = computeOverview(ctx);
  assert.equal(overview.totalWorkouts, 2);
  assert.equal(overview.currentStreakDays, 1);
  const ordered = overview.weekdays.reduce((total, entry) => total + entry.count, 0);
  assert.equal(ordered, 2);
  assert.equal(dayKey(workouts[0].start_time), day);
});
