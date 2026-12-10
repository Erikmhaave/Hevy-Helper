import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTaxonomy, inferFromTitle, landmarksFor, muscleRegion, normalizeTemplate } from '../lib/taxonomy.js';
import { TEMPLATES, buildTrainingBlock, mkExercise, mkSet, mkWorkout } from './fixtures.js';

test('infers primary muscles for common lifts', () => {
  const cases = [
    ['Bench Press (Barbell)', 'chest'],
    ['Incline Dumbbell Press', 'chest'],
    ['Close Grip Bench Press', 'triceps'],
    ['Squat (Barbell)', 'quadriceps'],
    ['Romanian Deadlift', 'hamstrings'],
    ['Deadlift', 'hamstrings'],
    ['Lat Pulldown (Cable)', 'lats'],
    ['Bent Over Row (Barbell)', 'upper_back'],
    ['Overhead Press (Barbell)', 'shoulders'],
    ['Lateral Raise (Dumbbell)', 'shoulders'],
    ['Bicep Curl (Dumbbell)', 'biceps'],
    ['Triceps Pushdown', 'triceps'],
    ['Leg Extension', 'quadriceps'],
    ['Lying Leg Curl', 'hamstrings'],
    ['Standing Calf Raise', 'calves'],
    ['Hanging Leg Raise', 'abdominals'],
    ['Running', 'cardio'],
    ['Kettlebell Swing', 'full_body'],
  ];
  for (const [title, expected] of cases) {
    assert.equal(inferFromTitle(title).primary, expected, `${title} should be ${expected}`);
  }
});

test('leg curl is not mistaken for a biceps curl', () => {
  assert.equal(inferFromTitle('Lying Leg Curl').primary, 'hamstrings');
  assert.equal(inferFromTitle('Bicep Curl (Dumbbell)').primary, 'biceps');
});

test('normalizeTemplate keeps Hevy metadata and dedupes secondaries', () => {
  const normalized = normalizeTemplate({
    id: 'X',
    title: 'Bench Press',
    type: 'weight_reps',
    primary_muscle_group: 'chest',
    secondary_muscle_groups: ['chest', 'triceps'],
    equipment: 'barbell',
    is_custom: false,
  });
  assert.equal(normalized.primary, 'chest');
  assert.deepEqual(normalized.secondary, ['triceps']);
  assert.equal(normalized.source, 'hevy');
});

test('buildTaxonomy prefers Hevy templates and infers the rest', () => {
  const workouts = [
    ...buildTrainingBlock({ weeks: 2 }),
    mkWorkout('2025-02-01', [mkExercise('Goblet Squat', [mkSet(20, 12)], { templateId: 'CUSTOM-1' })]),
  ];
  const taxonomy = buildTaxonomy(TEMPLATES, workouts);
  assert.equal(taxonomy.hasTemplateData, true);
  assert.equal(taxonomy.resolve(mkExercise('Bench Press (Barbell)', [], { templateId: 'BENCH' })).primary, 'chest');
  assert.equal(taxonomy.resolve(mkExercise('Cable Fly', [])).primary, 'chest');
  assert.equal(taxonomy.resolve(mkExercise('Goblet Squat', [], { templateId: 'CUSTOM-1' })).primary, 'quadriceps');
  assert.ok(taxonomy.coverage.inferred >= 1);
});

test('taxonomy assigns a muscle to every logged exercise', () => {
  const workouts = [
    mkWorkout('2025-01-01', [
      mkExercise('Cable Fly', []),
      mkExercise('Mystery Machine Thing', []),
      mkExercise('Pull Up', [], { templateId: 'PULLUP' }),
    ]),
  ];
  const taxonomy = buildTaxonomy(TEMPLATES, workouts);
  assert.equal(taxonomy.resolve({ title: 'Cable Fly' }).primary, 'chest');
  assert.equal(taxonomy.resolve({ title: 'Mystery Machine Thing' }).primary, 'other');
  assert.equal(taxonomy.resolve({ title: 'Pull Up', exercise_template_id: 'PULLUP' }).primary, 'lats');
});

test('muscleRegion and landmarks are consistent', () => {
  assert.equal(muscleRegion('chest'), 'upper');
  assert.equal(muscleRegion('quadriceps'), 'lower');
  assert.equal(muscleRegion('abdominals'), 'core');
  assert.equal(muscleRegion('cardio'), 'cardio');
  assert.equal(muscleRegion('other'), 'other');
  const chest = landmarksFor('chest');
  assert.ok(chest.mev < chest.mav && chest.mav < chest.mrv);
  assert.equal(landmarksFor('cardio'), null);
});
