import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrainingContext } from '../lib/context.js';
import { dataQuality, unitsLookConverted, workoutDuplicates } from '../lib/insights.js';
import { DEFAULT_GOALS, goalProgress, sanitizeGoals } from '../lib/goals.js';
import { matchWorkoutRoutine, normalizeRoutine, routineAdherence } from '../lib/routines.js';
import { buildReportHtml, exportCsv, exportJson } from '../lib/report.js';
import { createDerived, derivedKey, getDerived } from '../lib/derived.js';
import { computeOverview } from '../lib/analytics.js';
import { computeProgress } from '../lib/progress.js';
import { TEMPLATES, buildPplBlock, buildTrainingBlock, mkExercise, mkMeasurement, mkSet, mkWorkout, recentMeasurements } from './fixtures.js';
import { addDays, todayKey } from '../lib/util.js';

function context(workouts, extra = {}) {
  return createTrainingContext({ workouts, measurements: recentMeasurements(9), templates: TEMPLATES, syncedAt: new Date().toISOString(), ...extra });
}

test('data quality scores checks and flags missing RPE', () => {
  const noRpe = [
    mkWorkout(todayKey(), [mkExercise('Bench Press (Barbell)', [mkSet(80, 8)], { templateId: 'BENCH' })]),
  ];
  const qualitative = dataQuality(context(noRpe));
  assert.ok(qualitative.score > 0 && qualitative.score <= 100);
  assert.ok(qualitative.grade);
  const rpeCheck = qualitative.checks.find((entry) => entry.id === 'rpe');
  assert.equal(rpeCheck.code, 'bad');
  assert.ok(qualitative.issues.some((entry) => entry.id === 'rpe'));

  const rated = dataQuality(context(buildTrainingBlock({ weeks: 4 })));
  const ratedCheck = rated.checks.find((entry) => entry.id === 'rpe');
  assert.equal(ratedCheck.code, 'good');
  assert.ok(rated.score > qualitative.score);
  assert.ok(rated.stats.templatesFromHevy > 0);
});

test('duplicate detection finds same-day twin workouts', () => {
  const day = todayKey();
  const twin = () => mkWorkout(day, [mkExercise('Squat (Barbell)', [mkSet(100, 5), mkSet(100, 5)], { templateId: 'SQUAT' })]);
  const duplicates = workoutDuplicates(context([twin(), { ...twin(), id: 'second' }]));
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].ids.length, 2);
});

test('unit heuristic ignores kg-native logs and flags converted ones', () => {
  assert.equal(unitsLookConverted(context(buildTrainingBlock({ weeks: 6 }))).suspicious, false);
  const lbLike = [];
  for (let index = 0; index < 40; index += 1) {
    lbLike.push(
      mkWorkout(addDays(todayKey(), -index), [
        mkExercise('Bench Press (Barbell)', [mkSet(61.23 + index * 2.27, 5)], { templateId: 'BENCH' }),
      ]),
    );
  }
  const verdict = unitsLookConverted(context(lbLike));
  assert.equal(verdict.suspicious, true);
});

test('goals sanitize input and project progress', () => {
  const cleaned = sanitizeGoals({
    heightCm: 400,
    bodyweightGoalKg: 75,
    weeklySessionTarget: 0,
    liftGoals: [
      { exercise: 'Bench Press', targetKg: 120, targetDate: '2030-01-01' },
      { exercise: '', targetKg: 100 },
    ],
  });
  assert.equal(cleaned.heightCm, 250);
  assert.equal(cleaned.weeklySessionTarget, 1);
  assert.equal(cleaned.liftGoals.length, 1);

  const workouts = buildTrainingBlock({ weeks: 10 });
  const ctx = context(workouts);
  const overview = computeOverview(ctx);
  const progress = computeProgress(ctx);
  const derived = createDerived({ workouts, measurements: recentMeasurements(9), templates: TEMPLATES });
  const result = goalProgress({
    goals: cleaned,
    overview,
    weight: progress.weight,
    composition: progress.composition,
    measurements: progress.measurements,
    exercises: derived.exercises(),
  });
  assert.equal(result.hasGoals, true);
  assert.equal(result.lifts.length, 1);
  assert.ok(result.lifts[0].matched);
  assert.ok(['achieved', 'on_track', 'behind'].includes(result.lifts[0].status));
  assert.ok(result.bodyweight.currentKg > 0);
  assert.equal(result.weeklyTarget.progressPct > 0, true);
  assert.equal(result.goals.liftGoals.length, 1);
  assert.equal(DEFAULT_GOALS.weeklySessionTarget, 3);
});

test('routine normalization and adherence matching', () => {
  const routineRaw = {
    id: 'r1',
    title: 'Push A',
    folder_id: null,
    exercises: [
      { title: 'Bench Press (Barbell)', exercise_template_id: 'BENCH', sets: [{ type: 'warmup', weight_kg: 40, reps: 10 }, { type: 'normal', weight_kg: 80, reps: 8 }, { type: 'normal', weight_kg: 80, reps: 8 }] },
      { title: 'Triceps Pushdown', sets: [{ type: 'normal', weight_kg: 30, reps: 12 }] },
      { title: 'Lateral Raise (Dumbbell)', sets: [{ type: 'normal', weight_kg: 10, reps: 12 }] },
    ],
  };
  const routine = normalizeRoutine(routineRaw);
  assert.equal(routine.exerciseCount, 3);
  assert.equal(routine.plannedSets, 4);
  assert.ok(routine.titleSlugs.has('bench-press-barbell'));

  const workout = mkWorkout(todayKey(), [
    mkExercise('Bench Press (Barbell)', [mkSet(80, 8, { rpe: 8 }), mkSet(80, 8, { rpe: 9 })], { templateId: 'BENCH' }),
    mkExercise('Triceps Pushdown', [mkSet(30, 12, { rpe: 9 })]),
  ]);
  const match = matchWorkoutRoutine(workout, [routine]);
  assert.ok(match);
  assert.ok(match.score >= 0.6);

  const ctx = context([workout], { routines: [routineRaw], routinesSyncedAt: new Date().toISOString() });
  const adherence = routineAdherence(ctx);
  assert.equal(adherence.available, true);
  assert.equal(adherence.sessions.length, 1);
  assert.equal(adherence.sessions[0].plannedExercises, 3);
  assert.equal(adherence.sessions[0].completedExercises, 2);
  assert.ok(adherence.sessions[0].missing.includes('Lateral Raise (Dumbbell)'));
  assert.ok(adherence.summary.mostSkipped.length >= 1);
  assert.ok(adherence.routines[0].adherencePct > 0);
});

test('routine adherence explains missing routines', () => {
  const report = routineAdherence(context(buildTrainingBlock({ weeks: 2 })));
  assert.equal(report.available, false);
  assert.ok(report.reason.includes('read-routine'));
});

test('csv export has one row per set and escapes titles', () => {
  const workout = mkWorkout(todayKey(), [
    mkExercise('Bench Press, "Close" Grip', [mkSet(80, 8, { rpe: 8 }), mkSet(80, 8)], { templateId: 'BENCH' }),
  ]);
  const csv = exportCsv(context([workout]));
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[0].startsWith('date,workout_id'));
  assert.ok(lines[1].includes('"Bench Press, ""Close"" Grip"'));
  assert.ok(exportJson({ workouts: [workout], measurements: [] }).includes('exportedAt'));
});

test('html report includes the expected sections and escapes content', () => {
  const workouts = buildPplBlock({ weeks: 6 });
  const ctx = context(workouts);
  const progress = computeProgress(ctx);
  const html = buildReportHtml({
    overview: computeOverview(ctx),
    progress,
    balance: undefined,
    quality: dataQuality(ctx),
    goals: null,
    routines: null,
    records: [],
    compare: null,
  });
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('Hevy Helper training report'));
  assert.ok(html.includes('Data quality'));
  assert.ok(html.includes('Lifetime'));
  assert.ok(!html.includes('<script'));
});

test('derived service memoizes per cache version', () => {
  const cached = { workouts: buildTrainingBlock({ weeks: 4 }), measurements: recentMeasurements(6), templates: TEMPLATES, syncedAt: '2026-01-01T00:00:00.000Z' };
  const derived = getDerived(cached, 'user-1');
  assert.equal(derived.overview(), derived.overview());
  assert.equal(derived.exercises(), derived.exercises());
  assert.ok(derived.compare(28).windowDays === 28);
  assert.ok(derived.today().focus.length >= 0);
  assert.ok(derivedKey(cached, 'user-1') !== derivedKey({ ...cached, syncedAt: '2026-01-02T00:00:00.000Z' }, 'user-1'));
  assert.ok(derivedKey(cached, 'user-1') !== derivedKey({ ...cached, measurementsSyncedAt: '2026-01-02T00:00:00.000Z' }, 'user-1'));
  const second = getDerived(cached, 'user-1');
  assert.equal(second, derived);
});

test('derived query caches normalize days and evict old entries', () => {
  const derived = createDerived({ workouts: [], measurements: [], templates: [] });
  const first = derived.compare(1);
  for (let days = 2; days <= 40; days += 1) derived.compare(days);
  assert.notEqual(derived.compare(1), first);
  assert.equal(derived.compare('invalid').windowDays, 28);
  assert.equal(derived.compare(100000).windowDays, 3650);
  assert.equal(derived.window(-5).days, 1);
});

test('measurement composition handles missing body fat gracefully', () => {
  const ctx = createTrainingContext({
    workouts: buildTrainingBlock({ weeks: 2 }),
    measurements: [mkMeasurement(todayKey(), { weight_kg: 80 })],
    templates: TEMPLATES,
  });
  const progress = computeProgress(ctx);
  assert.equal(progress.composition.leanMassKg, null);
  assert.ok(progress.composition.note.includes('body-fat'));
});
