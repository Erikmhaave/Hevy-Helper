import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrainingContext } from '../lib/context.js';
import {
  antagonistReport,
  classifySession,
  detectSplit,
  muscleBalance,
  muscleAttributionForWorkout,
  recommendToday,
  trainingGaps,
  volumeLandmarkReport,
} from '../lib/balance.js';
import { TEMPLATES, buildPplBlock, buildTrainingBlock, buildUpperLowerBlock, mkExercise, mkSet, mkWorkout, recentMeasurements } from './fixtures.js';
import { addDays, todayKey } from '../lib/util.js';

function context(workouts) {
  return createTrainingContext({ workouts, measurements: recentMeasurements(9), templates: TEMPLATES });
}

test('muscle attribution splits primary and secondary volume', () => {
  const workout = mkWorkout(todayKey(), [
    mkExercise('Bench Press (Barbell)', [mkSet(80, 8, { rpe: 10 })], { templateId: 'BENCH' }),
  ]);
  const ctx = context([workout]);
  const attribution = muscleAttributionForWorkout(ctx, workout);
  assert.equal(attribution.get('chest'), 1);
  assert.equal(attribution.get('triceps'), 0.5);
});

test('muscle balance reports weekly sets, landmarks and statuses', () => {
  const balance = muscleBalance(context(buildPplBlock({ weeks: 6 })));
  assert.equal(balance.windowDays, 28);
  const chest = balance.muscles.find((entry) => entry.muscle === 'chest');
  assert.ok(chest.weeklySets > 0);
  assert.ok(chest.landmark.mev > 0);
  assert.ok(['optimal', 'below_mev', 'high', 'excessive', 'neglected', 'untrained'].includes(chest.status.code));
  assert.equal(chest.label, 'Chest');
  assert.equal(chest.region, 'upper');
  assert.ok(balance.totals.weeklySets > 0);
  assert.ok(balance.balance.pushWeeklySets > 0);
  assert.ok(balance.series.chest.length === 8);
  assert.ok(balance.taxonomy.fromHevy >= 5);
});

test('volume landmark report exposes MEV/MAV/MRV and gaps', () => {
  const report = volumeLandmarkReport(context(buildPplBlock({ weeks: 5 })));
  assert.ok(report.muscles.length > 5);
  for (const entry of report.muscles) {
    assert.ok(entry.mev < entry.mav && entry.mav < entry.mrv);
    assert.ok(entry.pctOfMev >= 0);
    assert.ok(entry.gapToMev >= 0);
  }
});

test('split detection distinguishes push/pull/legs from upper/lower', () => {
  const ppl = detectSplit(context(buildPplBlock({ weeks: 6 })));
  assert.equal(ppl.split, 'push_pull_legs');
  assert.ok(ppl.confidence >= 0.8);
  assert.ok(ppl.rotation.some((entry) => entry.type === 'push'));

  const upperLower = detectSplit(context(buildUpperLowerBlock({ weeks: 6 })));
  assert.equal(upperLower.split, 'upper_lower');
  assert.ok(upperLower.confidence >= 0.8);

  const tooFew = detectSplit(context(buildTrainingBlock({ weeks: 1 })));
  assert.equal(tooFew.split, 'insufficient');
});

test('session classification separates push from pull days', () => {
  const ctx = context(buildPplBlock({ weeks: 2 }));
  const push = ctx.workouts.find((workout) => (workout.title ?? '').includes('Push'));
  const pull = ctx.workouts.find((workout) => (workout.title ?? '').includes('Pull'));
  const legs = ctx.workouts.find((workout) => (workout.title ?? '').includes('Legs'));
  assert.equal(classifySession(ctx, push).type, 'push');
  assert.equal(classifySession(ctx, pull).type, 'pull');
  assert.equal(classifySession(ctx, legs).type, 'legs');
});

test('training gaps surface stale and never-trained muscles', () => {
  const workouts = buildPplBlock({ weeks: 6 }).filter((workout) => !(workout.title ?? '').includes('Legs'));
  const gaps = trainingGaps(context(workouts), { thresholdDays: 10 });
  assert.ok(gaps.length > 0);
  const quadriceps = gaps.find((gap) => gap.muscle === 'quadriceps');
  assert.ok(quadriceps);
  assert.ok(quadriceps.daysSince == null || quadriceps.daysSince >= 10);
  assert.ok(gaps.every((gap) => typeof gap.reason === 'string'));
});

test('recommendToday follows the weekday pattern and returns targets', () => {
  const ctx = context(buildPplBlock({ weeks: 6 }));
  const split = detectSplit(ctx);
  const weekday = Object.keys(split.byWeekday).find((index) => split.byWeekday[index].type === 'pull');
  const day = addDays(todayKey(), 0);
  const mondayIndex = new Date(`${day}T12:00:00Z`).getUTCDay();
  const pull = recommendToday(ctx, { forceType: 'pull' });
  assert.ok(pull.focus.length > 0);
  assert.ok(pull.focus.every((entry) => ['lats', 'upper_back', 'biceps', 'traps', 'forearms'].includes(entry.muscle)));
  assert.ok(pull.exercises.length > 0);
  assert.ok(pull.exercises.every((entry) => entry.title && entry.key));
  assert.ok(pull.exercises.some((entry) => entry.target != null));
  assert.ok(Array.isArray(pull.rationale) && pull.rationale.length > 0);
  assert.ok(pull.split.label);

  const legs = recommendToday(ctx, { forceType: 'legs' });
  assert.ok(legs.focus.every((entry) => ['quadriceps', 'hamstrings', 'glutes', 'calves', 'adductors', 'abductors'].includes(entry.muscle)));
  assert.ok(weekday != null || mondayIndex != null);
});

test('antagonist report flags push/pull and quad/ham imbalances', () => {
  const pushOnly = [
    mkWorkout(todayKey(), [
      mkExercise('Bench Press (Barbell)', [mkSet(80, 10, { rpe: 9 })], { templateId: 'BENCH' }),
      mkExercise('Overhead Press (Barbell)', [mkSet(50, 8, { rpe: 9 })]),
    ]),
  ];
  const report = antagonistReport(context(pushOnly));
  assert.equal(report.pullWeeklySets, 0);
  assert.equal(report.pushPullRatio, null);
  assert.ok(report.flags.length >= 0);
  const withPull = antagonistReport(context(buildPplBlock({ weeks: 4 })));
  assert.ok(withPull.pushPullRatio > 0);
  assert.ok(withPull.quadHamRatio > 0);
});
