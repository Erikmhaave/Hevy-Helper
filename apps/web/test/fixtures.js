import { addDays, todayKey } from '../lib/util.js';

export function mkSet(weightKg, reps, extra = {}) {
  return {
    index: extra.index ?? 0,
    type: extra.type ?? 'normal',
    weight_kg: weightKg,
    reps,
    distance_meters: extra.distance_meters ?? null,
    duration_seconds: extra.duration_seconds ?? null,
    custom_metric: extra.custom_metric ?? null,
    rpe: extra.rpe ?? null,
  };
}

export function mkExercise(title, sets, extra = {}) {
  return {
    index: extra.index ?? 0,
    title,
    notes: extra.notes ?? '',
    exercise_template_id: extra.templateId ?? null,
    superset_id: extra.supersetId ?? null,
    rest_seconds: extra.restSeconds ?? null,
    sets,
  };
}

export function mkWorkout(day, exercises, extra = {}) {
  return {
    id: extra.id ?? `w-${day}`,
    title: extra.title ?? 'Workout',
    description: extra.description ?? '',
    start_time: extra.startTime ?? `${day}T18:00:00Z`,
    end_time: extra.endTime ?? `${day}T19:15:00Z`,
    created_at: `${day}T19:20:00Z`,
    updated_at: `${day}T19:20:00Z`,
    exercises,
  };
}

export function mkMeasurement(day, fields) {
  return { date: day, ...fields };
}

export const TEMPLATES = [
  { id: 'BENCH', title: 'Bench Press (Barbell)', type: 'weight_reps', primary_muscle_group: 'chest', secondary_muscle_groups: ['triceps', 'shoulders'], equipment: 'barbell', is_custom: false },
  { id: 'SQUAT', title: 'Squat (Barbell)', type: 'weight_reps', primary_muscle_group: 'quadriceps', secondary_muscle_groups: ['glutes', 'hamstrings'], equipment: 'barbell', is_custom: false },
  { id: 'ROW', title: 'Bent Over Row (Barbell)', type: 'weight_reps', primary_muscle_group: 'upper_back', secondary_muscle_groups: ['lats', 'biceps'], equipment: 'barbell', is_custom: false },
  { id: 'PULLUP', title: 'Pull Up', type: 'bodyweight_reps', primary_muscle_group: 'lats', secondary_muscle_groups: ['biceps', 'upper_back'], equipment: 'none', is_custom: false },
  { id: 'RUN', title: 'Running', type: 'distance_duration', primary_muscle_group: 'cardio', secondary_muscle_groups: [], equipment: 'none', is_custom: false },
  { id: 'CURL', title: 'Bicep Curl (Dumbbell)', type: 'weight_reps', primary_muscle_group: 'biceps', secondary_muscle_groups: ['forearms'], equipment: 'dumbbell', is_custom: false },
];

export function measurementsSeries(startDay, count, { startKg = 82, stepKg = -0.25 } = {}) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push(mkMeasurement(addDays(startDay, i * 7), { weight_kg: Math.round((startKg + stepKg * i) * 10) / 10 }));
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

export function recentMeasurements(count = 9, { startKg = 82, stepKg = -0.25, endOffsetDays = 1 } = {}) {
  const startDay = addDays(todayKey(), -(count - 1) * 7 - endOffsetDays);
  return measurementsSeries(startDay, count, { startKg, stepKg });
}

export function buildTrainingBlock({ startDay = null, weeks = 12, endOffsetDays = 2 } = {}) {
  const anchor = startDay ?? addDays(todayKey(), -((weeks - 1) * 7 + endOffsetDays + 4));
  const workouts = [];
  let benchTop = 80;
  let squatTop = 100;
  let rowTop = 70;
  for (let week = 0; week < weeks; week += 1) {
    const monday = addDays(anchor, week * 7);
    const mondayDay = monday;
    const wednesday = addDays(monday, 2);
    const friday = addDays(monday, 4);

    workouts.push(
      mkWorkout(mondayDay, [
        mkExercise('Bench Press (Barbell)', [
          mkSet(40, 10, { type: 'warmup' }),
          mkSet(benchTop, 8, { rpe: 8 }),
          mkSet(benchTop, 7, { rpe: 9 }),
          mkSet(benchTop - 5, 6, { rpe: 8 }),
        ], { templateId: 'BENCH' }),
        mkExercise('Bent Over Row (Barbell)', [
          mkSet(rowTop, 8, { rpe: 8 }),
          mkSet(rowTop, 8, { rpe: 9 }),
        ], { templateId: 'ROW' }),
        mkExercise('Bicep Curl (Dumbbell)', [
          mkSet(14, 12, { rpe: 9 }),
          mkSet(14, 10, { rpe: 9 }),
        ], { templateId: 'CURL' }),
      ], { title: 'Push A' }),
    );

    workouts.push(
      mkWorkout(wednesday, [
        mkExercise('Squat (Barbell)', [
          mkSet(50, 8, { type: 'warmup' }),
          mkSet(squatTop, 6, { rpe: 8 }),
          mkSet(squatTop, 6, { rpe: 9 }),
        ], { templateId: 'SQUAT' }),
        mkExercise('Pull Up', [
          mkSet(0, 8, { rpe: 9 }),
          mkSet(0, 7, { rpe: 9 }),
        ], { templateId: 'PULLUP' }),
      ], { title: 'Pull A' }),
    );

    if (week % 2 === 0) {
      workouts.push(
        mkWorkout(friday, [
          mkExercise('Running', [
            mkSet(0, 0, { duration_seconds: 1800, distance_meters: 5000 }),
          ], { templateId: 'RUN' }),
        ], { title: 'Cardio' }),
      );
    }

    benchTop += 1.25;
    squatTop += 2.5;
    rowTop += 1.25;
  }
  return workouts.sort((a, b) => b.start_time.localeCompare(a.start_time));
}

export function buildPplBlock({ weeks = 6, endOffsetDays = 2 } = {}) {
  const anchor = addDays(todayKey(), -((weeks - 1) * 7 + endOffsetDays + 6));
  const workouts = [];
  for (let week = 0; week < weeks; week += 1) {
    const monday = addDays(anchor, week * 7);
    workouts.push(
      mkWorkout(monday, [
        mkExercise('Bench Press (Barbell)', [mkSet(80 + week, 8, { rpe: 8 })], { templateId: 'BENCH' }),
        mkExercise('Incline Dumbbell Press', [mkSet(30, 10, { rpe: 8 })]),
        mkExercise('Triceps Pushdown', [mkSet(30, 12, { rpe: 9 })]),
      ], { title: 'Push' }),
      mkWorkout(addDays(monday, 1), [
        mkExercise('Bent Over Row (Barbell)', [mkSet(70 + week, 8, { rpe: 8 })], { templateId: 'ROW' }),
        mkExercise('Lat Pulldown (Cable)', [mkSet(55, 10, { rpe: 8 })]),
        mkExercise('Bicep Curl (Dumbbell)', [mkSet(14, 12, { rpe: 9 })], { templateId: 'CURL' }),
      ], { title: 'Pull' }),
      mkWorkout(addDays(monday, 3), [
        mkExercise('Squat (Barbell)', [mkSet(110 + week * 2, 6, { rpe: 8 })], { templateId: 'SQUAT' }),
        mkExercise('Romanian Deadlift', [mkSet(90, 8, { rpe: 8 })]),
        mkExercise('Standing Calf Raise', [mkSet(60, 12, { rpe: 9 })]),
      ], { title: 'Legs' }),
    );
  }
  return workouts.sort((a, b) => b.start_time.localeCompare(a.start_time));
}

export function buildUpperLowerBlock({ weeks = 6, endOffsetDays = 3 } = {}) {
  const anchor = addDays(todayKey(), -((weeks - 1) * 7 + endOffsetDays + 4));
  const workouts = [];
  for (let week = 0; week < weeks; week += 1) {
    const monday = addDays(anchor, week * 7);
    workouts.push(
      mkWorkout(monday, [
        mkExercise('Bench Press (Barbell)', [mkSet(85, 6, { rpe: 8 })], { templateId: 'BENCH' }),
        mkExercise('Bent Over Row (Barbell)', [mkSet(75, 8, { rpe: 8 })], { templateId: 'ROW' }),
        mkExercise('Lateral Raise (Dumbbell)', [mkSet(10, 12, { rpe: 9 })]),
      ], { title: 'Upper' }),
      mkWorkout(addDays(monday, 3), [
        mkExercise('Squat (Barbell)', [mkSet(120, 5, { rpe: 8 })], { templateId: 'SQUAT' }),
        mkExercise('Romanian Deadlift', [mkSet(95, 8, { rpe: 8 })]),
        mkExercise('Leg Extension', [mkSet(60, 12, { rpe: 9 })]),
      ], { title: 'Lower' }),
    );
  }
  return workouts.sort((a, b) => b.start_time.localeCompare(a.start_time));
}
