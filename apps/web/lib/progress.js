const KCAL_PER_KG_BODYWEIGHT = 7700;
const MAX_1RM_REPS = 12;
const PROJECTION_WEEKS = [4, 8, 12];
const NEXT_MILESTONE_KG = 5;
const MIN_WEIGHT_POINTS = 4;

function epley(w, r) {
  return w * (1 + r / 30);
}

function brzycki(w, r) {
  return (w * 36) / (37 - r);
}

function lombardi(w, r) {
  return w * Math.pow(r, 0.1);
}

export function estimate1rm(weightKg, reps) {
  if (!(weightKg > 0) || !(reps >= 1) || reps > MAX_1RM_REPS) return null;
  return (epley(weightKg, reps) + brzycki(weightKg, reps) + lombardi(weightKg, reps)) / 3;
}

function timeX(iso) {
  return -((Date.now() - new Date(iso).getTime()) / 86_400_000);
}

export function linearRegression(points) {
  const n = points.length;
  if (n < 2) return { slope: 0, intercept: n === 1 ? points[0].y : 0, r2: 0, n };
  const meanX = points.reduce((s, p) => s + p.x, 0) / n;
  const meanY = points.reduce((s, p) => s + p.y, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const p of points) {
    sxy += (p.x - meanX) * (p.y - meanY);
    sxx += (p.x - meanX) ** 2;
    syy += (p.y - meanY) ** 2;
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const intercept = meanY - slope * meanX;
  const r2 = sxx === 0 || syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
  return { slope, intercept, r2, n };
}

export function analyzeWeight(measurements) {
  const series = measurements
    .filter((m) => typeof m.weight_kg === 'number')
    .map((m) => ({ date: m.date, weightKg: m.weight_kg }))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (series.length < 2) {
    return { entries: series.length, series, trend: null, projection: null, calorieDeltaPerDay: null };
  }
  const points = series.map((s) => ({ x: timeX(s.date + "T00:00:00Z"), y: s.weightKg }));
  const reg = linearRegression(points);
  const slopeKgPerWeek = reg.slope * 7;
  const first = series[0];
  const last = series[series.length - 1];
  const spanDays = Math.max(1, (new Date(last.date) - new Date(first.date)) / 86_400_000);
  const changeKg = last.weightKg - first.weightKg;
  const calorieDeltaPerDay = (changeKg / spanDays) * KCAL_PER_KG_BODYWEIGHT;
  const classification =
    calorieDeltaPerDay <= -100 ? 'deficit' : calorieDeltaPerDay >= 100 ? 'surplus' : 'maintenance';
  const projection = PROJECTION_WEEKS.map((weeks) => ({
    weeks,
    weightKg: Math.round((reg.intercept + reg.slope * weeks * 7) * 10) / 10,
  }));
  return {
    entries: series.length,
    series,
    trend: {
      slopeKgPerWeek: Math.round(slopeKgPerWeek * 100) / 100,
      r2: Math.round(reg.r2 * 1000) / 1000,
      changeKg: Math.round(changeKg * 100) / 100,
      spanDays: Math.round(spanDays),
    },
    calorieDeltaPerDay: Math.round(calorieDeltaPerDay),
    classification,
    projection,
  };
}

export function analyzeExercises(workouts) {
  const byExercise = new Map();
  for (const w of workouts) {
    for (const ex of w.exercises ?? []) {
      const key = ex.exercise_template_id || ex.title;
      if (!key) continue;
      const cur = byExercise.get(key) ?? {
        title: ex.title,
        templateId: ex.exercise_template_id ?? null,
        sessions: new Set(),
        points: [],
        weightPoints: [],
        bestSet: null,
        bestE1rm: 0,
        bestWeightKg: 0,
      };
      cur.sessions.add(w.id);
      let dayBest = 0;
      let dayMaxWeight = 0;
      for (const set of ex.sets ?? []) {
        if (set.type === 'warmup') continue;
        const weight = Number(set.weight_kg) || 0;
        const reps = Number(set.reps) || 0;
        if (weight > 0) {
          dayMaxWeight = Math.max(dayMaxWeight, weight);
          cur.bestWeightKg = Math.max(cur.bestWeightKg, weight);
        }
        const e1rm = estimate1rm(weight, reps);
        if (e1rm != null) {
          dayBest = Math.max(dayBest, e1rm);
          cur.bestE1rm = Math.max(cur.bestE1rm, e1rm);
          if (!cur.bestSet || weight > cur.bestSet.weightKg || (weight === cur.bestSet.weightKg && reps > cur.bestSet.reps)) {
            cur.bestSet = { weightKg: weight, reps };
          }
        }
      }
      if (dayBest > 0) cur.points.push({ date: w.start_time, x: timeX(w.start_time), y: dayBest });
      if (dayMaxWeight > 0) cur.weightPoints.push({ date: w.start_time, x: timeX(w.start_time), y: dayMaxWeight });
      byExercise.set(key, cur);
    }
  }

  const result = [];
  for (const ex of byExercise.values()) {
    const points = ex.points.sort((a, b) => a.x - b.x);
    const weightPoints = ex.weightPoints.sort((a, b) => a.x - b.x);
    const wReg = weightPoints.length >= 2 ? linearRegression(weightPoints) : null;
    const weightSlopeKgPerWeek = wReg ? wReg.slope * 7 : null;
    const weightProjection = wReg
      ? PROJECTION_WEEKS.map((weeks) => ({
          weeks,
          weightKg: Math.round((wReg.intercept + wReg.slope * weeks * 7) * 10) / 10,
        }))
      : null;
    const reg = points.length >= MIN_WEIGHT_POINTS ? linearRegression(points) : null;
    const slopeKgPerWeek = reg ? reg.slope * 7 : null;
    const currentE1rm = points.length ? points[points.length - 1].y : ex.bestE1rm;
    const projection = reg
      ? PROJECTION_WEEKS.map((weeks) => ({
          weeks,
          e1rmKg: Math.round((reg.intercept + reg.slope * weeks * 7) * 10) / 10,
        }))
      : null;
    const weeksToMilestone =
      reg && slopeKgPerWeek > 0
        ? Math.round(((currentE1rm + NEXT_MILESTONE_KG - currentE1rm) / slopeKgPerWeek) * 10) / 10
        : null;
    const lastDate = points.length ? points[points.length - 1].date : null;
    const recommendation = ex.bestSet
      ? ex.bestSet.reps >= MAX_1RM_REPS
        ? `Top set reached ${ex.bestSet.reps} reps at ${ex.bestSet.weightKg} kg — add ~2.5 kg next session (double progression).`
        : `Working toward ${MAX_1RM_REPS} reps at ${ex.bestSet.weightKg} kg (currently ${ex.bestSet.reps}); increase weight once reached.`
      : null;
    result.push({
      title: ex.title,
      templateId: ex.templateId,
      sessions: ex.sessions.size,
      currentE1rmKg: Math.round(currentE1rm * 10) / 10,
      bestE1rmKg: Math.round(ex.bestE1rm * 10) / 10,
      bestSet: ex.bestSet,
      slopeKgPerWeek: slopeKgPerWeek == null ? null : Math.round(slopeKgPerWeek * 100) / 100,
      r2: reg ? Math.round(reg.r2 * 1000) / 1000 : null,
      projection,
      weeksToNext5kg: weeksToMilestone,
      lastDone: lastDate ? lastDate.slice(0, 10) : null,
      bestWeightKg: Math.round(ex.bestWeightKg * 10) / 10,
      series: points.map((p) => ({ date: p.date.slice(0, 10), e1rmKg: Math.round(p.y * 10) / 10 })),
      weightSeries: weightPoints.map((p) => ({ date: p.date.slice(0, 10), weightKg: Math.round(p.y * 10) / 10 })),
      weightSlopeKgPerWeek: weightSlopeKgPerWeek == null ? null : Math.round(weightSlopeKgPerWeek * 100) / 100,
      weightProjection,
      recommendation,
    });
  }
  return result
    .sort((a, b) => b.sessions - a.sessions || b.bestE1rmKg - a.bestE1rmKg)
    .slice(0, 12);
}

export function analyzeLoad(workouts) {
  const daily = new Map();
  for (const w of workouts) {
    const date = w.start_time?.slice(0, 10);
    if (!date) continue;
    const stats = workoutLoad(w);
    daily.set(date, (daily.get(date) ?? 0) + stats.loadKg);
  }
  const loadOn = (d) => daily.get(d.toISOString().slice(0, 10)) ?? 0;
  const days = [];
  const today = new Date();
  for (let i = 27; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() - i);
    days.push(loadOn(d));
  }
  const acute = days.slice(-7).reduce((s, v) => s + v, 0);
  const chronic = days.reduce((s, v) => s + v, 0) / 4;
  const acwr = chronic > 0 ? Math.round((acute / chronic) * 100) / 100 : null;
  const acwrZone = acwr == null ? 'no-data' : acwr < 0.8 ? 'undertraining' : acwr <= 1.3 ? 'optimal' : 'spike-risk';
  const meanDaily = days.reduce((s, v) => s + v, 0) / days.length;
  const sd = Math.sqrt(days.reduce((s, v) => s + (v - meanDaily) ** 2, 0) / days.length);
  const monotony = sd > 0 ? Math.round((meanDaily / sd) * 100) / 100 : null;
  const weeklyLoad = days.slice(-7).reduce((s, v) => s + v, 0);
  const strain = monotony != null ? Math.round(weeklyLoad * monotony) : null;

  const weeks = [];
  const monday = new Date(today);
  const dow = monday.getUTCDay() || 7;
  monday.setUTCDate(monday.getUTCDate() - (dow - 1));
  for (let wi = 11; wi >= 0; wi--) {
    const wstart = new Date(monday);
    wstart.setUTCDate(monday.getUTCDate() - wi * 7);
    let volume = 0;
    let sessions = 0;
    for (let di = 0; di < 7; di++) {
      const d = new Date(wstart);
      d.setUTCDate(wstart.getUTCDate() + di);
      const v = loadOn(d);
      if (v > 0) sessions += 1;
      volume += v;
    }
    weeks.push({ weekStart: wstart.toISOString().slice(0, 10), volumeKg: Math.round(volume), sessions });
  }
  return {
    dailyLoad: days.map((v) => Math.round(v)),
    acuteLoadKg: Math.round(acute),
    chronicWeeklyKg: Math.round(chronic),
    acwr,
    acwrZone,
    monotony,
    strain,
    weeklySeries: weeks,
  };
}

function workoutLoad(workout) {
  let load = 0;
  for (const ex of workout.exercises ?? []) {
    for (const set of ex.sets ?? []) {
      const weight = Number(set.weight_kg) || 0;
      const reps = Number(set.reps) || 0;
      const rpe = Number(set.rpe);
      const rpeFactor = Number.isFinite(rpe) && rpe > 0 ? 1 + (rpe - 7) * 0.05 : 1;
      load += weight * reps * Math.max(0.7, rpeFactor);
    }
  }
  return { loadKg: load };
}

export function computeProgress(workouts, measurements) {
  return {
    generatedAt: new Date().toISOString(),
    weight: analyzeWeight(measurements ?? []),
    exercises: analyzeExercises(workouts ?? []),
    load: analyzeLoad(workouts ?? []),
  };
}
