import test from 'node:test';
import assert from 'node:assert/strict';
import { SYSTEM_PROMPT, TOOL_DEFINITIONS, createToolRunner, estimateTokens } from '../lib/coach.js';
import { sanitizeGoals } from '../lib/goals.js';
import { TEMPLATES, buildPplBlock, recentMeasurements } from './fixtures.js';

const cached = {
  workouts: buildPplBlock({ weeks: 8 }),
  measurements: recentMeasurements(9),
  templates: TEMPLATES,
  templatesSyncedAt: new Date().toISOString(),
  routines: [
    {
      id: 'r1',
      title: 'Push',
      exercises: [
        { title: 'Bench Press (Barbell)', exercise_template_id: 'BENCH', sets: [{ type: 'normal', weight_kg: 80, reps: 8 }] },
        { title: 'Triceps Pushdown', sets: [{ type: 'normal', weight_kg: 30, reps: 12 }] },
      ],
    },
  ],
  routinesSyncedAt: new Date().toISOString(),
  syncedAt: new Date().toISOString(),
};

const goals = sanitizeGoals({
  heightCm: 180,
  bodyweightGoalKg: 77,
  liftGoals: [{ exercise: 'Bench Press', targetKg: 120, targetDate: '2027-06-01' }],
});

const runner = createToolRunner(cached, { userKey: 'eval-user', goals });

test('tool contract is well formed', () => {
  assert.ok(TOOL_DEFINITIONS.length >= 18);
  const names = new Set();
  for (const tool of TOOL_DEFINITIONS) {
    const fn = tool.function;
    assert.equal(tool.type, 'function');
    assert.ok(fn.name && /^[a-z_]+$/.test(fn.name), `bad tool name ${fn.name}`);
    assert.ok(!names.has(fn.name), `duplicate tool ${fn.name}`);
    names.add(fn.name);
    assert.ok(fn.description.length > 40, `${fn.name} needs a useful description`);
    assert.equal(fn.parameters.type, 'object');
    assert.ok(Array.isArray(fn.parameters.required));
  }
  assert.deepEqual(new Set(runner.names()), names);
  const contractTokens = estimateTokens(JSON.stringify({ SYSTEM_PROMPT, TOOL_DEFINITIONS }));
  assert.ok(Number.isFinite(contractTokens));
  assert.ok(contractTokens < 6000, `contract grew to ${contractTokens} tokens`);
});

test('system prompt keeps the grounding and coaching rules', () => {
  for (const phrase of [
    'Every number you state must come from a tool result',
    'say plainly that the data is missing',
    'effective sets',
    'get_train_today',
    'ACWR',
    'get_goals',
    'get_data_quality',
  ]) {
    assert.ok(SYSTEM_PROMPT.includes(phrase), `system prompt lost: ${phrase}`);
  }
});

const goldenQuestions = [
  { question: 'What should I train today?', tool: 'get_train_today', args: {}, expect: ['focus', 'exercises', 'rationale', 'split'] },
  { question: 'Am I training my muscles evenly?', tool: 'get_muscle_balance', args: { days: 28 }, expect: ['muscles', 'ratios', 'totals', 'split'] },
  { question: 'How does the last month compare with the one before?', tool: 'compare_periods', args: { days: 28 }, expect: ['deltas', 'liftShift', 'muscleShift'] },
  { question: 'Why is my bench stuck?', tool: 'get_exercise_history', args: { exercise: 'Bench Press' }, expect: ['progression', 'trend', 'plateaued', 'recommendation'] },
  { question: 'Where am I stalling?', tool: 'get_stalled_exercises', args: {}, expect: ['stalled', 'method', 'count'] },
  { question: 'What are my personal records?', tool: 'get_records', args: { limit: 5 }, expect: ['recent_prs', 'all_time_best'] },
  { question: 'Should I deload?', tool: 'get_training_load', args: {}, expect: ['acwr', 'deload', 'detraining'] },
  { question: 'How is my body weight trending?', tool: 'get_measurements', args: { days: 90 }, expect: ['weight_trend', 'fields', 'composition'] },
  { question: 'What is missing from my training?', tool: 'get_training_gaps', args: { threshold_days: 10 }, expect: ['gaps', 'count'] },
  { question: 'Am I on track for my goals?', tool: 'get_goals', args: {}, expect: ['lifts', 'bodyweight', 'weeklyTarget'] },
  { question: 'Can I trust this data?', tool: 'get_data_quality', args: {}, expect: ['score', 'checks', 'issues'] },
  { question: 'Did I follow my plan?', tool: 'get_routine_adherence', args: {}, expect: ['available', 'summary'] },
  { question: 'What should I add weight on?', tool: 'get_progression_plan', args: {}, expect: ['plan', 'count'] },
  { question: 'Give me a summary of everything', tool: 'get_overview', args: {}, expect: ['totalWorkouts', 'last12Weeks', 'bodyweight'] },
  { question: 'What did I do last week?', tool: 'get_recent_workouts', args: { days: 7, limit: 3 }, expect: ['workouts', 'window_days'] },
  { question: 'Which sessions had squats?', tool: 'search_workouts', args: { query: 'squat' }, expect: ['workouts', 'total_matches'] },
  { question: 'Show me that session', tool: 'get_workout', args: { workout_id: cached.workouts[0].id }, expect: ['workout'] },
  { question: 'Rank my exercises by volume', tool: 'list_exercises', args: { sort: 'volume', limit: 10 }, expect: ['exercises', 'total'] },
];

for (const item of goldenQuestions) {
  test(`golden question routes to ${item.tool}: ${item.question}`, () => {
    const result = runner.call(item.tool, item.args);
    assert.ok(!result.error, `${item.tool} failed: ${JSON.stringify(result).slice(0, 200)}`);
    for (const key of item.expect) {
      assert.ok(key in result, `${item.tool} missing ${key}`);
    }
    assert.ok('data_synced_at' in result, `${item.tool} must stamp the sync date`);
    const size = JSON.stringify(result).length;
    assert.ok(size < 12 * 1024, `${item.tool} returned ${size} bytes, above the per-result cap`);
  });
}

test('unknown tools fail closed with the available list', () => {
  const result = runner.call('drop_all_workouts', {});
  assert.equal(result.error, 'unknown_tool: drop_all_workouts');
  assert.ok(result.available.length >= 18);
});

test('tools degrade gracefully with an empty cache', () => {
  const empty = createToolRunner({ workouts: [], measurements: [], syncedAt: null }, { userKey: 'empty' });
  for (const name of empty.names()) {
    const result = empty.call(name, { exercise: 'Bench Press', query: 'x', workout_id: 'nope', days: 28 });
    assert.ok(JSON.stringify(result).length > 2, `${name} returned nothing on an empty cache`);
    assert.ok(!result.message || result.error !== 'tool_failed', `${name} crashed: ${result.message}`);
  }
});

test('tool arguments are clamped, not trusted', () => {
  const huge = runner.call('get_recent_workouts', { days: 999999, limit: 9999 });
  assert.ok(huge.workouts.length <= 20);
  const clamped = runner.call('compare_periods', { days: 100000 });
  assert.equal(clamped.windowDays, 180);
  const bad = runner.call('get_train_today', { force_type: 'nap' });
  assert.ok(bad.focus);
});
