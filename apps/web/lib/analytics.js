const WORKING_SET_TYPES = new Set(['normal', 'dropset', 'failure']);

function setVolume(set) {
  const w = Number(set.weight_kg) || 0;
  const r = Number(set.reps) || 0;
  return w * r;
}

export function workoutStats(workout) {
  let volume = 0;
  let sets = 0;
  let reps = 0;
  let heaviest = 0;
  let rpeSum = 0;
  let rpeCount = 0;
  for (const ex of workout.exercises ?? []) {
    for (const set of ex.sets ?? []) {
      if (!WORKING_SET_TYPES.has(set.type)) continue;
      sets += 1;
      volume += setVolume(set);
      reps += Number(set.reps) || 0;
      heaviest = Math.max(heaviest, Number(set.weight_kg) || 0);
      const rpe = Number(set.rpe);
      if (Number.isFinite(rpe) && rpe > 0) {
        rpeSum += rpe;
        rpeCount += 1;
      }
    }
  }
  const start = new Date(workout.start_time);
  const end = new Date(workout.end_time);
  const durationMin = Number.isFinite(end - start) ? Math.round((end - start) / 60000) : null;
  const densityKgPerMin = durationMin && durationMin > 0 ? volume / durationMin : null;
  return {
    volumeKg: Math.round(volume),
    sets,
    reps,
    heaviestKg: heaviest,
    durationMin,
    avgRpe: rpeCount ? Math.round((rpeSum / rpeCount) * 10) / 10 : null,
    densityKgPerMin: densityKgPerMin == null ? null : Math.round(densityKgPerMin * 10) / 10,
  };
}

export function computeOverview(workouts) {
  const sorted = [...workouts].sort((a, b) => new Date(a.start_time) - new Date(b.start_time));
  const totalVolume = sorted.reduce((s, w) => s + workoutStats(w).volumeKg, 0);
  const totalSets = sorted.reduce((s, w) => s + workoutStats(w).sets, 0);
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const thisMonth = sorted.filter((w) => w.start_time?.startsWith(monthKey));
  const monthVolume = thisMonth.reduce((s, w) => s + workoutStats(w).volumeKg, 0);

  const days = new Set(sorted.map((w) => w.start_time?.slice(0, 10)));
  let streak = 0;
  const cursor = new Date(now);
  if (!days.has(cursor.toISOString().slice(0, 10))) cursor.setDate(cursor.getDate() - 1);
  while (days.has(cursor.toISOString().slice(0, 10))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  let longestStreak = 0;
  let run = 0;
  let prev = null;
  for (const d of [...days].sort()) {
    if (prev != null) {
      const gap = (new Date(d + 'T00:00:00Z') - new Date(prev + 'T00:00:00Z')) / 86_400_000;
      run = gap === 1 ? run + 1 : 1;
    } else {
      run = 1;
    }
    longestStreak = Math.max(longestStreak, run);
    prev = d;
  }

  const totalReps = sorted.reduce((s, w) => s + workoutStats(w).reps, 0);
  const durations = sorted.map((w) => workoutStats(w).durationMin).filter((d) => d != null);
  const totalMinutes = durations.reduce((s, d) => s + d, 0);
  const avgDurationMin = durations.length ? Math.round(totalMinutes / durations.length) : null;
  const rpeVals = sorted.flatMap((w) => (w.exercises ?? []).flatMap((ex) => (ex.sets ?? [])
    .filter((s) => WORKING_SET_TYPES.has(s.type) && Number(s.rpe) > 0)
    .map((s) => Number(s.rpe))));
  const avgRpe = rpeVals.length ? Math.round((rpeVals.reduce((s, r) => s + r, 0) / rpeVals.length) * 10) / 10 : null;

  const FREQ_WINDOW_DAYS = 183;
  const nowT = Date.now();
  const recentWorkouts = sorted.filter((w) => nowT - new Date(w.start_time).getTime() <= FREQ_WINDOW_DAYS * 86_400_000);
  const freqSpanDays = recentWorkouts.length
    ? Math.min(
        FREQ_WINDOW_DAYS,
        Math.max(7, (nowT - new Date(recentWorkouts[0].start_time).getTime()) / 86_400_000),
      )
    : FREQ_WINDOW_DAYS;
  const workoutsPerWeek = Math.round((recentWorkouts.length / (freqSpanDays / 7)) * 10) / 10;

  const weekdayCount = new Array(7).fill(0);
  for (const w of sorted) {
    const wd = new Date(w.start_time).getUTCDay();
    if (Number.isFinite(wd)) weekdayCount[wd] += 1;
  }
  const weekdayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const weekdays = weekdayLabels.map((label, i) => ({ label, count: weekdayCount[i] }));

  const weekKey = (iso) => {
    const d = new Date(iso);
    const day = d.getUTCDay() || 7;
    const monday = new Date(d);
    monday.setUTCDate(d.getUTCDate() - (day - 1));
    return monday.toISOString().slice(0, 10);
  };
  const weeksWithTraining = new Set(sorted.map((w) => weekKey(w.start_time)));
  let totalWeeks = 1;
  if (sorted.length > 1) {
    const firstWeek = weekKey(sorted[0].start_time);
    const lastWeek = weekKey(sorted[sorted.length - 1].start_time);
    totalWeeks = Math.max(1, Math.round(((new Date(lastWeek) - new Date(firstWeek)) / 7) / 86_400_000) + 1);
  }
  const consistencyPct = Math.min(100, Math.round((weeksWithTraining.size / totalWeeks) * 100));

  const byMonth = new Map();
  for (const w of sorted) {
    const key = w.start_time?.slice(0, 7) ?? 'unknown';
    const cur = byMonth.get(key) ?? { workouts: 0, volumeKg: 0, minutes: 0 };
    const st = workoutStats(w);
    cur.workouts += 1;
    cur.volumeKg += st.volumeKg;
    cur.minutes += st.durationMin ?? 0;
    byMonth.set(key, cur);
  }
  const monthly = [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, v]) => ({ month, ...v }));

  const exerciseMap = new Map();
  for (const w of sorted) {
    for (const ex of w.exercises ?? []) {
      const key = ex.exercise_template_id || ex.title;
      const cur = exerciseMap.get(key) ?? {
        title: ex.title,
        templateId: ex.exercise_template_id,
        sessions: 0,
        sets: 0,
        volumeKg: 0,
        bestWeightKg: 0,
        bestReps: 0,
        bestE1rmKg: 0,
        lastDone: null,
      };
      cur.sessions += 1;
      for (const set of ex.sets ?? []) {
        if (!WORKING_SET_TYPES.has(set.type)) continue;
        const weight = Number(set.weight_kg) || 0;
        const reps = Number(set.reps) || 0;
        cur.sets += 1;
        cur.volumeKg += weight * reps;
        cur.bestWeightKg = Math.max(cur.bestWeightKg, weight);
        if (weight > 0 && reps > 0) {
          cur.bestReps = Math.max(cur.bestReps, reps);
          const e1rm = weight * (1 + reps / 30);
          cur.bestE1rmKg = Math.max(cur.bestE1rmKg, Math.round(e1rm * 10) / 10);
        }
      }
      if (!cur.lastDone || w.start_time > cur.lastDone) cur.lastDone = w.start_time;
      exerciseMap.set(key, cur);
    }
  }
  const topExercises = [...exerciseMap.values()]
    .sort((a, b) => b.volumeKg - a.volumeKg)
    .slice(0, 12)
    .map((e) => ({ ...e, volumeKg: Math.round(e.volumeKg) }));

  return {
    totalWorkouts: sorted.length,
    totalVolumeKg: Math.round(totalVolume),
    totalSets,
    totalReps,
    totalMinutes,
    avgDurationMin,
    avgRpe,
    workoutsPerWeek,
    consistencyPct,
    longestStreakDays: longestStreak,
    weekdays,
    workoutsThisMonth: thisMonth.length,
    volumeThisMonthKg: Math.round(monthVolume),
    currentStreakDays: streak,
    firstWorkout: sorted[0]?.start_time ?? null,
    lastWorkout: sorted[sorted.length - 1]?.start_time ?? null,
    monthly,
    topExercises,
  };
}

export function buildAiContext(workouts, measurements, overview) {
  const recent = workouts.slice(0, 30).map((w) => {
    const st = workoutStats(w);
    return {
      date: w.start_time,
      title: w.title,
      minutes: st.durationMin,
      volumeKg: st.volumeKg,
      sets: st.sets,
      exercises: (w.exercises ?? []).map((ex) => ({
        name: ex.title,
        sets: (ex.sets ?? [])
          .filter((s) => WORKING_SET_TYPES.has(s.type))
          .map((s) => `${s.weight_kg ?? 0}kg x ${s.reps ?? 0}`),
      })),
    };
  });

  const exerciseProgress = overview.topExercises.map((e) => ({
    exercise: e.title,
    sessions: e.sessions,
    totalVolumeKg: e.volumeKg,
    bestWeightKg: e.bestWeightKg,
    estimated1RMKg: e.bestE1rmKg,
    lastDone: e.lastDone?.slice(0, 10),
  }));

  const weightSeries = measurements
    .filter((m) => m.weight_kg != null)
    .slice(0, 60)
    .map((m) => ({ date: m.date, weightKg: m.weight_kg }))
    .reverse();

  const measurementSummary = {
    entries: measurements.length,
    latest: measurements[0] ?? null,
    weightSeries,
  };

  return {
    generatedAt: new Date().toISOString(),
    overview: {
      totalWorkouts: overview.totalWorkouts,
      totalVolumeKg: overview.totalVolumeKg,
      totalSets: overview.totalSets,
      workoutsThisMonth: overview.workoutsThisMonth,
      volumeThisMonthKg: overview.volumeThisMonthKg,
      currentStreakDays: overview.currentStreakDays,
      trainingSince: overview.firstWorkout?.slice(0, 10),
      lastWorkout: overview.lastWorkout?.slice(0, 10),
    },
    monthlyTrend: overview.monthly.slice(-12),
    exerciseProgress,
    recentWorkouts: recent,
    measurements: measurementSummary,
  };
}
