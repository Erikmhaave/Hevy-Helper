import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyweightAt, exerciseKind, normalizeSet, stimulusCredit, workoutLoadKg, workoutTotals } from '../lib/sets.js';
import { mkExercise, mkMeasurement, mkSet, mkWorkout } from './fixtures.js';

test('stimulusCredit scales with proximity to failure', () => {
  assert.equal(stimulusCredit(10), 1);
  assert.equal(stimulusCredit(9), 0.9);
  assert.equal(stimulusCredit(8), 0.7);
  assert.equal(stimulusCredit(7), 0.5);
  assert.equal(stimulusCredit(5), 0.2);
  assert.equal(stimulusCredit(null), 0.8);
});

test('weighted sets count volume and ignore warmups', () => {
  const workout = mkWorkout('2025-03-03', [
    mkExercise('Bench Press', [
      mkSet(40, 10, { type: 'warmup' }),
      mkSet(80, 8, { rpe: 8 }),
      mkSet(80, 6, { rpe: 9 }),
    ]),
  ]);
  const totals = workoutTotals(workout);
  assert.equal(totals.sets, 2);
  assert.equal(totals.volumeKg, 640 + 480);
  assert.equal(totals.reps, 14);
  assert.equal(totals.heaviestKg, 80);
  assert.equal(totals.warmupSets, 1);
  assert.equal(totals.avgRpe, 8.5);
  assert.equal(totals.durationMin, 75);
});

test('bodyweight exercises get volume from the bodyweight context', () => {
  const workout = mkWorkout('2025-03-03', [
    mkExercise('Pull Up', [mkSet(0, 8, { rpe: 9 }), mkSet(0, 7, { rpe: 9 })], { templateId: 'PULLUP' }),
  ]);
  const withoutContext = workoutTotals(workout, { templates: { get: () => ({ type: 'bodyweight_reps' }) } });
  assert.equal(withoutContext.volumeKg, 0);
  assert.equal(withoutContext.bodyweightSets, 2);

  const totals = workoutTotals(workout, {
    templates: { get: () => ({ type: 'bodyweight_reps' }) },
    bodyweightKg: 80,
  });
  assert.equal(totals.volumeKg, 80 * 15);
  assert.equal(totals.heaviestKg, 0);
});

test('assisted bodyweight subtracts assistance', () => {
  const set = normalizeSet(mkSet(20, 8), { kind: 'assisted', bodyweightKg: 80 });
  assert.equal(set.weightKg, 60);
  assert.equal(set.volumeKg, 480);
});

test('timed and distance sets contribute time and meters but no tonnage', () => {
  const workout = mkWorkout('2025-03-03', [
    mkExercise('Running', [mkSet(0, 0, { duration_seconds: 1800, distance_meters: 5000 })], { templateId: 'RUN' }),
  ]);
  const totals = workoutTotals(workout, { templates: { get: () => ({ type: 'distance_duration' }) } });
  assert.equal(totals.volumeKg, 0);
  assert.equal(totals.sets, 1);
  assert.equal(totals.distanceMeters, 5000);
  assert.equal(totals.cardioMinutes, 30);
});

test('bodyweightAt picks the nearest measurement inside the window', () => {
  const measurements = [
    mkMeasurement('2025-03-01', { weight_kg: 80 }),
    mkMeasurement('2025-02-01', { weight_kg: 82 }),
  ];
  assert.equal(bodyweightAt(measurements, '2025-03-02').weightKg, 80);
  assert.equal(bodyweightAt(measurements, '2025-01-20').weightKg, 82);
  assert.equal(bodyweightAt(measurements, '2025-06-01'), null);
  assert.equal(bodyweightAt([], '2025-06-01'), null);
});

test('exerciseKind prefers the template type and falls back to set shape', () => {
  assert.equal(exerciseKind({ sets: [] }, { type: 'weight_reps' }), 'weighted');
  assert.equal(exerciseKind({ sets: [] }, { type: 'bodyweight_reps' }), 'bodyweight');
  assert.equal(exerciseKind({ sets: [mkSet(10, 5)] }, null), 'weighted');
  assert.equal(exerciseKind({ sets: [mkSet(0, 10)] }, null), 'bodyweight');
  assert.equal(exerciseKind({ sets: [mkSet(0, 0, { duration_seconds: 60 })] }, null), 'timed');
  assert.equal(exerciseKind({ sets: [mkSet(0, 0, { distance_meters: 100 })] }, null), 'distance');
});

test('workoutLoadKg rewards higher RPE and includes cardio', () => {
  const easy = workoutLoadKg(mkWorkout('2025-03-03', [mkExercise('Bench', [mkSet(100, 5, { rpe: 6 })])]));
  const hard = workoutLoadKg(mkWorkout('2025-03-03', [mkExercise('Bench', [mkSet(100, 5, { rpe: 10 })])]));
  const cardio = workoutLoadKg(
    mkWorkout('2025-03-03', [mkExercise('Run', [mkSet(0, 0, { duration_seconds: 1800 })])]),
  );
  assert.ok(hard > easy);
  assert.ok(cardio > 0);
});
